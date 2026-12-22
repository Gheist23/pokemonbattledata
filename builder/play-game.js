// A game you play against the Solver.
//
// The Solver already is a battle engine: it builds a board, offers both sides every action the
// turn machinery can resolve, plays a turn with both sides' choices and hands back what happened.
// A game is that, with one of the two sides chosen by a person instead of by a search.
//
// WHO KNOWS WHAT, which is the whole point of playing against this particular opponent:
//
//   * the GAME knows everything. There is one true board here and it is the only authority on
//     what is standing, what it is holding and how much HP it has.
//   * the PLAYER sees their own team in full and only what the game has revealed of ours.
//   * the SOLVER sees its own team in full and does NOT see the player's sets. It searches the
//     Closed Team Sheet way -- a pool of possible versions of the player's team, rolled from the
//     usage data -- and it pins what it has actually seen. Every move the player uses is pinned
//     on that Pokemon from then on, so the opponent genuinely learns over the course of a game
//     rather than starting each turn equally ignorant.
//
// That last part is not decoration. A search that samples the hidden team afresh every turn, with
// no memory of what it has been shown, keeps "maybe it has Protect" alive after watching the
// Pokemon fail to Protect four times. Pinning the revealed moves is the only belief-updating this
// model has, and without it the opponent plays worse the longer the game goes on.

import { HiddenSets } from "./hidden-sets.js";
import { ACTION_KINDS, ACTIVE_BY_FORMAT, AIMED_AT_FOE, BRING_BY_FORMAT, TERRAINS, WEATHERS, alive, hazardLayers, hpPercent, screenTurns } from "./tournament-test.js";
import { SOLVER_SLEEP_TURNS, SWITCH } from "./solver.js";
import { sleepTriesRolled } from "./champions-rules.js";
import { itemSentence } from "./item-triggers.js";
import { pointsForNature } from "./nature-spreads.js";
import { makeSet } from "./common.js";
import { compact } from "./engine.js";

/** How many possible versions of the player's team the opponent searches over. */
export const PLAY_POOL = 16;

/**
 * How many ways the player's unrevealed back is allowed to be, on an OPEN team sheet.
 *
 * Two standing out of four brought, from six, is C(4,2) = 6 ways at the start of a game and
 * fewer after that, so the cap is only ever reached on a board where almost nothing has been
 * shown. Each way is a whole board the opponent searches, so this multiplies its thinking.
 */
export const OPEN_BACK_BOARDS = 8;

/** Every way to choose `k` of `sets`, in order, up to `cap`. */
function chooseSets(sets, k, cap) {
  if (k <= 0) return [[]];
  if (sets.length < k) return [];
  const out = [];
  const pick = (start, acc) => {
    if (out.length >= cap) return;
    if (acc.length === k) { out.push([...acc]); return; }
    for (let i = start; i < sets.length && out.length < cap; i += 1) {
      acc.push(sets[i]);
      pick(i + 1, acc);
      acc.pop();
    }
  };
  pick(0, []);
  return out;
}
/** How long the opponent is given to choose, in milliseconds. A game is not a study. */
export const THINK_MS = 2600;

/**
 * The bounds a dynamic search plan may move between (`PlayGame.planSearch`).
 *
 * The opponent used to spend exactly THINK_MS on every turn of every game, whether the position
 * was a forced recapture or a four-way branch with both sides at full health. The budget is the
 * same on average; it is spent where it buys something.
 */
export const THINK_RANGE = [1200, 5200];
/** Turns of look-ahead the plan may ask for. The first two are SEARCHED (solver.js SEARCH_DEPTH);
 *  the rest are played out by the heuristic planner, which is cheap -- so a longer tail costs
 *  little and is worth most when the board is narrow enough for a line to mean something. */
export const LOOKAHEAD_BAND = [6, 12];
/** Turns ahead the opponent looks. */
export const PLAY_LOOKAHEAD = 10;
/**
 * Nobody wants a game that never ends. Past this it is over: a DRAW under the Champions rules, as
 * a Ranked game that runs out of time is, and without them the fuller side's win.
 */
export const TURN_LIMIT = 40;

/**
 * The six conditions, as the model's probability slot, the board's boolean, and a sentence.
 *
 * `applyStatus` decides WHICH slot from the move's own word; this maps that slot to everything
 * else that has to change when the condition becomes a fact.
 */
const STATUS_SLOT = {
  burn: "brn", poison: "psn", badly_poisoned: "tox", toxic: "tox",
  paralysis: "par", sleep: "slp", freeze: "frz",
};
const CONDITIONS = {
  brn: { said: "was burned" },
  psn: { said: "was poisoned" },
  tox: { said: "was badly poisoned" },
  slp: { said: "fell asleep" },
  frz: { said: "was frozen solid" },
  par: { said: "was paralysed" },
};

/**
 * The chance a hit is critical, by critical-hit stage. The game's own table.
 *
 * Only a played game reads it. The Tournament Test prices no crit at all and must not start:
 * its expectations are what keep it even. See the note at the top of this file.
 */
export const CRIT_CHANCE = [1 / 24, 1 / 8, 1 / 2, 1];

/**
 * The engine events that are an Ability doing something a watching opponent would see.
 *
 * Deliberately short. A Pokemon that merely HAS Drought has shown nothing; one that has just put
 * the sun up has shown everything.
 */
const ABILITY_TELLS = new Set(["weather", "terrain", "intimidate", "redirect",
  // V573: a Tatsugiri that has gone into Dondozo's mouth has shown Commander, and a Mega
  // Tatsugiri whose Sp. Atk rose on entry has shown its Ability.
  "commander", "entryboost"]);

/**
 * Held items that sharpen a critical hit by one stage.
 *
 * Checked against this game's own item list rather than copied from the mainline: Razor Claw is
 * not an item here at all, and Leek is -- it is on more than three quarters of recorded
 * Sirfetch'd. A Leek is +2 and only for Farfetch'd and Sirfetch'd, which is why it is a map of
 * stages rather than a set.
 */
const CRIT_ITEMS = new Map([["scopelens", 1], ["leek", 2]]);
/** The only two the Leek sharpens. Anybody else holding one gets nothing from it. */
const LEEK_HOLDERS = new Set(["farfetchd", "sirfetchd", "farfetchdgalar"]);

// --- a turn as a stream of steps --------------------------------------------------------------
//
// `turnRecord` describes a turn as four buckets -- plays, notes, damage, fainted -- with no
// ordering between them, and its damage is the difference between two HP snapshots taken either
// side of the WHOLE turn. That is an honest summary and it cannot be animated: it cannot say
// which attack took which HP, in what order, or that anything missed.
//
// So a turn also comes back as `stream`: the same turn as an ordered list of small plain steps,
// one per thing that happened, in the order it happened. Nothing is taken away -- the four
// buckets are built exactly as before and the page still prints them beside the animation.
//
// HOW THE ORDER IS GUARANTEED, which is the only part that matters:
//
// The engine already pushes its notable events into one array as the turn resolves, so their
// relative order is already right. Hits and misses were simply not among them. Rather than
// collect them separately and try to merge two lists afterwards -- which is guesswork -- the
// watch pushes its own markers INTO THAT SAME ARRAY as the turn runs. A marker between two
// engine events really did happen between them. The stream is then one walk over one array.
//
// WHAT THE ENGINE CANNOT SAY is left out rather than invented. There is no critical hit in this
// model at all, and no discrete flinch outside Fake Out: a chance to flinch, a paralysis and a
// sleep are folded into the damage as a fraction of an action (`TournamentTest.actionScale`), so
// a Pokemon never visibly loses its turn to them. Animating either would be a lie.

/**
 * The marker kinds the watch pushes into the engine's own ordered event array.
 *
 * Namespaced, and deliberately carrying no `actor`: `Solver.turnRecord` walks the very same
 * array to build the log's notes and skips any entry that has no `actor`, so a marker can never
 * turn into a log line or move a recorded parity number.
 */
const ATTEMPT = "play:attempt";
/** A condition that really landed this turn, rolled from the chance the engine would have added. */
const STATUS = "play:status";
// `volatile` is deliberately NOT in that set, which is worth stating because Attract DOES ship
// with its clause intact -- data/builder/move-effects.json carries
// `attract: [{op: "volatile", status: "infatuation", condition: "opposite_gender"}]`, because
// `volatile` has always been on the exporter's WEB_MOVE_OPS list. Four things would each have to
// change before adding it here meant anything, and any one of them alone is fatal:
//   * there is no gender anywhere in the site's data. app-data.json's species carry none, and
//     neither the turn engine, the Solver nor this file has a gender field -- so a ported
//     `opposite_gender` could only answer "unknown" and pass, exactly as the Companion's does;
//   * `runEffectOps` has no `volatile` branch, so the op would run and do nothing;
//   * the per-row condition vector (`tournament-test.js` `st`) has six slots -- brn, psn, tox,
//     par, slp, frz -- and no volatile slot to record infatuation in;
//   * `actionScale` is the only place an action is reduced, and it multiplies flinch, sleep,
//     freeze and paralysis; an infatuation that costs a share of a turn would have to join it.
// Adding the op to this set without those would offer Attract in the move sheet and have it do
// nothing, which is worse than not offering it.

/** What a registry op DID, for the line that reports it. A condition says itself; these do not. */
/**
 * What a registry op's own word becomes in the log.
 *
 * `runEffectOps` pushes a word per op and `noteFor` joins them after the move's name, so a word
 * that is not a phrase reads badly: a Reflect came out as "Grimmsnarl used Reflect, reflect".
 * Anything not listed here is printed as it stands, which is right for the ops whose word
 * already is a phrase ("charged itself", "seeded it", "cleared the hazards").
 */
const EFFECT_SAID = {
  heal: "and regained health",
  flinch: "and made it flinch",
  reflect: "and the Reflect went up",
  "light screen": "and the Light Screen went up",
  "aurora veil": "and the Aurora Veil went up",
};
/** The chance a frozen Pokemon thaws at the end of a turn, as the games have it: one in five. */
const FREEZE_THAW = 0.2;
const ENTERED = "play:entered";
const SETTLED = "play:settled";
/** A stat stage that moved, as it moved (`watchTurn`'s `onStage`). */
const STAGED = "play:staged";

/**
 * The engine events that mean "this Pokemon is taking its action, now".
 *
 * A `move` step is emitted lazily -- the first time a Pokemon is seen doing something -- which
 * is what puts it in the order the turn RESOLVED rather than the order the actions were chosen.
 * So this set matters: `weather`, `terrain` and `intimidate` are entry Abilities and not moves
 * at all, `mega` resolves before anybody acts, `heldback` is pushed for the whole turn before
 * the first action, and `recoil`, `residual` and `burnout` are the end of the turn. Emitting a
 * move step for any of those would put it before moves that really went first.
 *
 * `taunted` is not here either, and that is not an oversight: it is the event for a move that
 * was REFUSED, so there is nothing to animate but the note.
 */
const ACTING = new Set(["protect", "wideguard", "quickguard", "helpinghand", "fakeout",
  "tailwind", "trickroom", "redirect", "speeddrop", "lower", "sleep", "burn", "taunt",
  "encore", "encorefail", "blocked", "fails", "ko"]);

/** The stats an event lowered, when the event does not carry them itself. */
const DROPPED = { speeddrop: ["spe"], intimidate: ["atk"], lower: null };

/* Why a Pokemon lost its turn (TOURNAMENT_ACTION_ROLL's `lostturn`).
 *
 * Confusion says only that it IS confused, which is true of both the game and this model. The
 * game then has it hurt itself and this model does not -- the self-damage is a bespoke 40 BP
 * attack against the Pokemon's own Defense, not a flat share of its HP -- so claiming it here
 * would be putting a number on screen that nothing charged. */
const LOST_TURN_SAID = {
  flinch: "flinched and could not move!",
  paralysis: "is paralysed and could not move!",
  freeze: "is frozen solid!",
  // The Champions rule's sleep (`TournamentTest.conditionHolds`): a turn the sleep takes.
  sleep: "is fast asleep.",
  confusion: "is confused!",
};
const STAT_WORDS = { atk: "Attack", spa: "Sp. Atk", spe: "Speed", def: "Defense", spd: "Sp. Def" };

/** Whole percent, the way `monView` and the page's HP bar read it. */
/**
 * A share of a Pokemon's health as the percentage to SHOW, 0-100.
 *
 * A LIVING POKEMON NEVER READS 0%. `Math.round` alone turned any survivor under half a percent
 * into "0%", and the user met one: a Garchomp that took a Sucker Punch, lived on a sliver, went
 * on attacking and read 0% HP for the rest of the game -- it had not fainted and there was no
 * faint line for it, but every number on screen said it was gone.
 *
 * Only a share of exactly 0 is 0%, and `deal` writes exactly that on a knockout
 * (`if (target.hp <= 1e-9) { target.hp = 0; target.out = true; }`), so a faint still reads 0%
 * and nothing else can.
 *
 * Every HP number the page shows comes through here. Three copies of the old line had been
 * written out by hand -- the board, the bench and the view -- so the floor is applied once.
 *
 * THERE WAS A FOURTH, and it did not have the floor: `Solver.snapshot` rounded. See `hpPercent`,
 * which is where the line now lives -- low enough that the snapshot can reach it too, which is
 * the only way "applied once" can be true of both files.
 */
const percent = hpPercent;
/** One Pokemon, for the sets this walk keeps. `tag` is unique per side, not across both. */
const seatKey = (side, tag) => side * 16 + tag;

/** mulberry32, the same one the search uses, so a game is reproducible from its seed. */
export function randomFrom(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A tournament team as sets that can be played.
 *
 * The recorded teams carry everything but the Stat Points -- a sheet says what it brought, not
 * how it spent its points -- so the points come from the usage data, paired to the Nature the
 * sheet names. Drawing them independently of the Nature is what puts points into the stat a
 * Pokemon's own Nature lowers, which real teams never do.
 */
/** One side's packed hazards, as `buildState` and the page both want to read them. */
function describeHazards(packed) {
  return {
    stealthRock: hazardLayers(packed || 0, "stealth_rock"),
    spikes: hazardLayers(packed || 0, "spikes"),
    toxicSpikes: hazardLayers(packed || 0, "toxic_spikes"),
    stickyWeb: hazardLayers(packed || 0, "sticky_web"),
  };
}

export function teamFromKnown(data, format, team) {
  return (team.members || []).map((member) => {
    const [species, form] = data.resolve(member.species, member.form || member.species);
    const usage = data.usage(format, species, form);
    const nature = member.nature || usage?.set?.nature || "Serious";
    const paired = pointsForNature(usage?.spreads, nature, data.natures);
    const moves = (member.moves || []).filter(Boolean).slice(0, 4);
    return makeSet({
      species,
      form,
      item: member.item || "",
      ability: member.ability || data.abilities(species, form)[0] || "",
      nature,
      bonuses: paired?.[1] || usage?.set?.bonuses || [0, 0, 0, 0, 0, 0],
      moves: moves.length ? moves : [...(usage?.set?.moves || [])],
    });
  });
}

/** One Pokemon as the page draws it. `full` is for the side whose sheet you are allowed to see. */
/**
 * A condition a played turn has pinned to certainty, in the two vocabularies that need it:
 * what the SCREEN says, and the key `STATUS_EFFECTS` in solver.js is indexed by, which is what
 * a board handed to the opponent's search must carry.
 */
const PINNED_SAID = [["slp", "Asleep", "sleep"], ["frz", "Frozen", "freeze"], ["brn", "Burned", "burn"],
  ["tox", "Badly poisoned", "toxic"], ["psn", "Poisoned", "poison"], ["par", "Paralysed", "paralysis"]];
/**
 * The moves this Pokemon's Last Resort is still waiting for, by name: every OTHER move it knows
 * that it has not used since it came in. Empty without a Last Resort, and once it is ready.
 */
function lastResortWaits(m) {
  const lr = m?.u?.lastResortSlot;
  if (!(lr >= 0)) return [];
  return (m.u.moves || []).filter((info, slot) => info?.name && slot !== lr && !((m.used || 0) & (1 << slot)))
    .map((info) => info.name);
}

/** The same condition as the key a row carries into `buildState`. */
function pinnedKey(m) {
  const st = m.st;
  if (!st) return "";
  if ((m.idle || 0) > 0 && (st.slp || 0) > 0) return "sleep";
  for (const [slot, , key] of PINNED_SAID) if ((st[slot] || 0) >= 1) return key;
  return "";
}
function pinned(m) {
  const st = m.st;
  if (!st) return "";
  // A SLEEP IS COUNTED IN TURNS, NOT IN SHARE. `endOfTurn` halves `st.slp` every turn, which is
  // how the expectation layer models a sleep wearing off -- so by the time the turn is over and
  // the screen is drawn, a Pokemon that has just been put to sleep holds 0.5, not 1. What makes
  // it a FACT in a played game is `idle`, the number of turns it will not act for, and that is
  // what the tile has to read. Reading the share alone showed nothing on a sleeping Pokemon.
  if ((m.idle || 0) > 0 && (st.slp || 0) > 0) return "Asleep";
  for (const [slot, said] of PINNED_SAID) if ((st[slot] || 0) >= 1) return said;
  return "";
}

function monView(m, full, record, engine = null) {
  const held = m.mega || m.u;
  // `m.u` is whatever is STANDING THERE: the base form until it Mega Evolves and the Mega
  // afterwards, because `applyMegas` swaps the two over. So the form is the one to draw and the
  // one to name -- the species never changes and naming by it left a Mega Charizard Y labelled
  // "Charizard" on the field while its own move list called it Mega Charizard Y.
  const evolved = !m.mega && /^mega\b/i.test(String(m.u.form || ""));
  return {
    tag: m.tag,
    species: m.u.species,
    form: m.u.form,
    name: m.u.form || m.u.species,
    // Whether it has already used its stone. The page draws the Mega sprite from the FORM, and
    // must not pass the item to `data.sprite` -- that upgrades a stone holder to its Mega before
    // it has evolved.
    mega: evolved,
    item: full ? held.item || "" : "",
    ability: full ? held.mon?.ability || "" : "",
    // Separate from `item`/`ability`/`moves`, which stay empty for a side whose sheet we do not
    // have. This is the part of it the game has SHOWN us, and it is all a tile may reveal.
    revealed: full ? null : {
      moves: [...(record?.moves || [])],
      // After a Trick, what it holds NOW (`holds`); the item it was brought with until then.
      item: record?.holds !== undefined ? record.holds : record?.item || "",
      ability: record?.ability || "",
    },
    hp: percent(m.hp),
    out: Boolean(m.out),
    // EVERY condition is read off the probability slot, because in a played game that is where
    // every condition lives: `applyStatus` pins the slot to 1 and writes no boolean beside it.
    // Reading the booleans first showed nothing at all -- a Pokemon put to sleep by a Sleep
    // Powder had `st.slp === 1` and an empty `status` on its tile. The booleans are still read
    // after, because they are what the engine sets with the effects registry off.
    status: pinned(m) || (m.sleep ? "Asleep" : m.frozen ? "Frozen" : m.burn ? "Burned"
      : m.tox ? "Badly poisoned" : m.psn ? "Poisoned" : ""),
    // Why a move may be refused this turn, so the screen can say so rather than dropping it.
    guardedLast: Boolean(m.guardedLast),
    justIn: Boolean(m.justIn),
    // The moves a Last Resort is still waiting for, by name, so the screen can say which
    // (TOURNAMENT_LAST_RESORT). Empty for every Pokemon without one, and once it is ready.
    lastResortWaits: full ? lastResortWaits(m) : [],
    // Beside `status` and not inside it: a confusion stacks with a major status, so a burned
    // and confused Pokemon has to be able to say both.
    confused: Number(m.st?.cnf) || 0,
    // Inside Dondozo's mouth (TOURNAMENT_COMMANDER): it cannot be hit and does not act, which is
    // the first thing anyone looking at the board needs to know about it.
    commanding: Boolean(m.commanding),
    // Recharging after a Hyper Beam (CHAMPIONS_RULES): its slot asks nothing this turn, and this
    // is what says why. A Throat Chop still running, and -- only for a side whose sheet we have,
    // or it would name a foe's moves -- the sound moves it shuts off, so the move list can say why.
    mustRecharge: Number(m.mustRecharge) > 0,
    throatChop: Number(m.throatChop) > 0,
    chopped: full && Number(m.throatChop) > 0 ? (m.u?.moves || []).filter((info) => info?.sound).map((info) => info.name) : [],
    atk: m.atk || 0,
    spa: m.spa || 0,
    spe: m.spe || 0,
    def: m.def || 0,
    // The Sp. Def stage, which `fresh` has always kept and this has never passed on -- so an
    // Acid Spray or a Calm Mind was invisible on the one screen that lists the stages.
    spd: m.spd || 0,
    // The rest of the sheet, for a side whose sheet we have: the Nature and the Stat Points,
    // which decide every number on the Pokemon and were the one part of "all the info" the
    // panel could not say. `stat_spread_label` is the evaluator's own formatting of the pair.
    nature: full ? held.mon?.nature_name || "" : "",
    spread: full ? held.mon?.stat_spread_label || "" : "",
    // THE SIX NUMBERS THEMSELVES, so the panel can draw the bars the Team Builder draws. Read
    // off `m.u`, which is WHATEVER IS STANDING THERE -- not off `held`:
    //
    //   * `engine.finalStats` runs its argument through `effectiveMegaMon` first, so handing it
    //     a stone holder's set returns the MEGA's stats. For a Pokemon that has not evolved yet
    //     those are not its stats, and the bars would disagree with every number on the field.
    //   * `m.u` is the base unit while the stone is unspent (and `baseFormUnit` blanks its item
    //     for exactly that reason, so nothing re-Megas it here) and the Mega afterwards, which
    //     is the Pokemon the player is looking at in both cases.
    //
    // `bonuses` rides along because the bars show what was PUT IN beside what came out, the
    // same reading order the team slot and the share card use. Behind `full` with the Nature
    // and the spread above: a Stat spread is never revealed by watching a Pokemon battle.
    stats: full && engine && m.u.mon ? engine.finalStats(m.u.mon) : null,
    bonuses: full ? [...(m.u.mon?.bonuses || [])] : [],
    moves: full ? [...(held.mon?.moves || [])] : [],
  };
}

export class PlayGame {
  /**
   * @param {object} solver    a Solver, whose TournamentTest the game plays its turns through
   * @param {object} data      a loaded BuilderData
   * @param {string} format    "Doubles" or "Singles"
   * @param {object|null} library the real-set library, for rolling the player's hidden team
   * @param {object} [options]
   * @param {"open"|"closed"} [options.sheet] whether the opponent is shown the player's sets.
   *   "open" is the default and is what the ladder rates: it is the same game every time, so a
   *   rating means something. "closed" is the harder-to-read opponent, and is not rated.
   */
  constructor(solver, data, format, library = null, { sheet = "open", pickReplacement = false } = {}) {
    this.solver = solver;
    this.data = data;
    this.format = format;
    this.sheet = sheet === "closed" ? "closed" : "open";
    // WHETHER THE PLAYER PICKS who comes in after a knockout. OFF by default, on purpose: a
    // caller that does not look at `view.replacement` would sit on a turn that never finishes,
    // and several already exist (the suites play whole games in a loop). The worker that runs
    // the real game turns it on, which is the only place a person is there to answer.
    this.pickReplacement = Boolean(pickReplacement);
    // The refill a turn is waiting on while the player picks who comes in, or null.
    this.heldRefill = null;
    this.hidden = new HiddenSets(data, format, library);
    this.active = ACTIVE_BY_FORMAT[format];
    this.bring = BRING_BY_FORMAT[format];
    this.turn = 0;
    this.log = [];
    /** What the opponent has actually seen of the player's team, by team position. */
    this.seen = [];
    /**
     * And the mirror: what the PLAYER has seen of the opponent's team, by team position.
     *
     * The same rules in the same direction -- a move is learnt by being used, an item by being
     * spent, an Ability by doing something. This is what "all known info" means on their side,
     * and it is the whole of what their tile and their sheet may show. It is kept whatever sheet
     * is being played, because on an open sheet it is a subset of what is already on the table.
     */
    this.shown = [];
  }

  /**
   * Start a game. `player` and `foe` are lists of sets in the order they were brought: the first
   * `ACTIVE` of each stand, the rest are the back.
   */
  start({ player, foe, seed = 1 }) {
    this.rng = randomFrom(seed);
    this.seed = seed;
    this.turn = 0;
    this.log = [];
    this.seen = player.map(() => ({ moves: [] }));
    // The player's WHOLE six, not just the four they brought. Team preview shows both sides all
    // six, so the Solver legitimately knows them; what it must not know is which of them are
    // sitting in the back (`possibleBoards`).
    this.playerTeam = player.map((set) => set);
    this.shown = foe.map(() => ({ moves: [] }));
    // `commanding: false` on every row: this board is DEALT, not described, so nobody has entered
    // and no Tatsugiri is in any mouth yet. Without it `buildState` would form the pair silently
    // (the rule for a described board) and `enterLeads` below would find it already formed --
    // the boost right, and the opening never saying that Commander happened (TOURNAMENT_COMMANDER).
    this.board = {
      sides: [
        player.slice(0, this.bring).map((set, i) => ({ set, hp: 100, front: i < this.active, justIn: i < this.active, commanding: false })),
        foe.slice(0, this.bring).map((set, i) => ({ set, hp: 100, front: i < this.active, justIn: i < this.active, commanding: false })),
      ],
      field: {},
    };
    this.state = this.solver.buildState(this.board);
    // Turn 1 is the turn the leads came in on, so their entry Abilities have already resolved on
    // a board a person set up -- but this board was not set up, it was dealt, and nothing has
    // entered yet. Running them now is what puts the Intimidate and the weather on the field
    // before the first choice is made.
    const events = [];
    const before = this.solver.snapshot(this.state);
    // Watched like any other turn, so the leads coming out are `send` steps in the order they
    // arrive and each one's Ability is a note where it fired, from the one piece of code that
    // builds a stream rather than a second, nearly-identical one for the opening.
    const watch = this.watchTurn(events);
    try {
      this.enterLeads(events);
    } finally {
      watch.release();
    }
    this.log.push({
      turn: 0,
      plays: [],
      notes: this.noteLines(events),
      damage: [],
      fainted: [],
      stream: this.streamFrom({ events, before }),
    });
    return this.view();
  }

  /** The leads arrive: entry Abilities, fastest first, exactly as a replacement arrives. */
  enterLeads(events) {
    const arriving = [];
    for (let s = 0; s < 2; s += 1) {
      // `buildState` marks whoever is standing as having entered already, because a Solver board
      // describes a game in progress and re-running Intimidate on it would lower an Attack that
      // was lowered before the person described it. A game has not started yet, so here the
      // leads really have NOT entered, and saying so is what puts the first Intimidate, weather
      // and terrain on the board before anybody chooses anything.
      // `entryFired` with them (TOURNAMENT_COMMANDER): Commander forms only once BOTH halves of the
      // pair have come out, which is the order the game says it in.
      for (const m of this.state.active[s]) if (m) { m.entered = false; m.entryDone = false; m.entryFired = false; }
      for (const m of this.state.active[s]) {
        if (!m || m.entryDone) continue;
        m.entryDone = true;
        m.entered = true;
        arriving.push(m);
      }
    }
    // ALL FOUR COME OUT FIRST, and only then does anything they carry happen. Each lead used to
    // be sent and fire its Ability before the next one appeared, so the opening read "Staraptor
    // lowered Rillaboom's Attack / Rillaboom's Attack fell!" and only THEN "Rillaboom comes
    // out" -- an Intimidate landing on a Pokemon that was not there yet. The game sends both
    // sides out and then resolves the entry Abilities fastest first. The ENTERED marks are
    // pushed here, in seat order, and `streamFrom` says each arrival once.
    for (let s = 0; s < 2; s += 1) {
      for (const m of this.state.active[s]) if (m && arriving.includes(m)) events.push({ kind: ENTERED, mon: m });
    }
    arriving.sort((a, b) => this.solver.t.entrySpeedOf(b.u) - this.solver.t.entrySpeedOf(a.u));
    for (const m of arriving) this.solver.t.enter(m, this.state.active, this.state.board, events);
  }

  /**
   * Everything the player's screen needs. Their own sheet in full, and ours too when the sheet
   * is OPEN -- that is what an open sheet means, and it was only ever honoured in one
   * direction: the Solver was handed the player's real sets while the player was still shown
   * "not shown yet" for every one of ours. `revealed` is still filled in for a closed sheet.
   */
  view() {
    const open = this.sheet === "open";
    // The damage engine, for the final stats a row carries. `solver.t.ev` is the TeamEvaluator
    // and `.engine` is the one the whole page's numbers come out of, so the panel's bars and the
    // damage on the field are computed by the same code.
    const engine = this.solver.t.ev?.engine || null;
    const sides = this.state.sides.map((list, s) =>
      list.map((m) => monView(m, s === 0 || open, s === 1 ? this.shown[m.tag] : null, engine)));
    const standing = this.state.active.map((row) => row.map((m) => (m ? m.tag : null)));
    const board = this.state.board;
    return {
      format: this.format,
      turn: this.turn,
      sides,
      standing,
      field: {
        // IN WORDS, not as the index. `board.w` is a position in WEATHERS and this handed it over
        // raw, while the page prints what it is given -- so Pelipper's Drizzle showed the field
        // banner as "2" instead of "Rain". `rowOf`'s board has said it in words all along, which
        // is why the opponent's side of it was right and only the player's was not.
        weather: WEATHERS[board.w] || "None",
        terrain: TERRAINS[board.t] || "None",
        // WITH THE TURNS LEFT. The boolean said a Trick Room was up and not that it ends after
        // this turn, which is the whole question when deciding what to do under one. `rowOf`
        // already carried the counts for the opponent's search, with a comment saying why
        // flattening them was wrong there; it was equally wrong here.
        trickRoom: board.tr > 0,
        trickRoomTurns: Math.max(0, board.tr || 0),
        tailwind: [board.tw[0] > 0, board.tw[1] > 0],
        tailwindTurns: [Math.max(0, board.tw[0] || 0), Math.max(0, board.tw[1] || 0)],
        // ...and the same for weather and terrain, which DO have a count now
        // (TOURNAMENT_FIELD_TURNS): five turns, eight behind a rock or a Terrain Extender. 0 is
        // a field with no timer -- a pinned one, or a game played with the rule off -- and the
        // page draws no number for it rather than claiming it ends this turn.
        weatherTurns: Math.max(0, board.wt || 0),
        terrainTurns: Math.max(0, board.tt || 0),
        hazards: [describeHazards(board.hz?.[0]), describeHazards(board.hz?.[1])],
        // AND THE SCREENS, said the same way. This is the field the PAGE draws, which is a
        // different object from `fieldOf()` -- that one is handed to the opponent's search. Both
        // need them and for different reasons: the search has to know what is halving its
        // damage, and the person playing has to be able to see that the Reflect they just set
        // is up and how long it has left.
        reflect: [screenTurns(board.sc?.[0], "reflect") > 0, screenTurns(board.sc?.[1], "reflect") > 0],
        lightScreen: [screenTurns(board.sc?.[0], "light_screen") > 0,
          screenTurns(board.sc?.[1], "light_screen") > 0],
        auroraVeil: [screenTurns(board.sc?.[0], "aurora_veil") > 0,
          screenTurns(board.sc?.[1], "aurora_veil") > 0],
        screenTurns: [
          {
            reflect: screenTurns(board.sc?.[0], "reflect"),
            lightScreen: screenTurns(board.sc?.[0], "light_screen"),
            auroraVeil: screenTurns(board.sc?.[0], "aurora_veil"),
          },
          {
            reflect: screenTurns(board.sc?.[1], "reflect"),
            lightScreen: screenTurns(board.sc?.[1], "light_screen"),
            auroraVeil: screenTurns(board.sc?.[1], "aurora_veil"),
          },
        ],
      },
      value: Math.round(this.solver.valueOf(this.state) * 10) / 10,
      over: this.over(),
      // WAITING FOR A CHOICE. Non-null means the turn is not finished: one of ours went down
      // and more than one is left on the bench, so who comes in is the player's to say.
      // `chooseReplacement(tag)` answers it; with one or no bench Pokemon this stays null and
      // the turn runs straight through as it always did.
      replacement: this.heldRefill ? { choices: this.replacementChoices() } : null,
      // Who could come in after a pivot move, for the page's "who comes in?" step.
      bench: this.replacementChoices(),
      log: this.log,
    };
  }

  /**
   * Is a replacement OURS to choose this turn?
   *
   * Only when there is a real choice: an empty seat of ours, and more than one Pokemon on
   * the bench still standing. With exactly one there is nothing to decide and the turn runs
   * straight through, which is also what keeps every existing game and every test unchanged.
   */
  replacementNeeded() {
    if (!this.pickReplacement) return false;
    const empty = this.state.active[0].filter((m) => !m || m.out).length;
    // ...OR A SEAT A PIVOT MOVE IS ABOUT TO EMPTY. U-turn, Flip Turn, Volt Switch, Parting
    // Shot, Baton Pass, Teleport and Chilly Reception all send their own user back, and the
    // swap happens in the very same `refill` loop the knockout path already holds -- so the
    // machinery was there and simply never fired, because this test asked for an EMPTY seat
    // and a pivoting Pokemon is alive and still standing in its own. The engine then took the
    // next one off the bench, which means the order the team was typed in decided who came in.
    // Reported as "parting shot switches out the Pokemon that used it, the player needs to
    // have a choice for switch in".
    const pivoting = this.state.active[0].some((m) => m && m.pivoting && !m.out && m.hp > 0);
    if (!empty && !pivoting) return false;
    return this.replacementChoices().length > 1;
  }

  /** The Pokemon that could come in, as the tiles name them. */
  replacementChoices() {
    const standing = this.state.active[0];
    return this.state.sides[0]
      .filter((m) => m && !m.out && m.hp > 0 && !standing.includes(m))
      .map((m) => ({ tag: m.tag, name: this.solver.label(m.u), hp: percent(m.hp) }));
  }

  /**
   * Bring `tag` in, and finish the turn that was waiting for it.
   *
   * The choice is made by REORDERING THE LIST `refill` WILL READ so the chosen Pokemon sits
   * exactly where `next[0]` points, and then letting the held call run: it takes the next one
   * off the bench as it always has, and that one is now the chosen one. Nothing in the engine
   * learns about a choice, which is why seat rule 1 and the arrival order are untouched.
   *
   * THE LIST IS `state.sides[0]` ITSELF, which is what `refill` now reads. It used to be handed
   * a filtered COPY, so this had to reorder that copy instead -- reordering `sides` reached
   * nothing, and choosing Incineroar brought Garchomp in. The copy is gone (see the note on
   * `refill`), and with it the reason `ix` was left alone: `ix` is a row's place in this very
   * list, so a swap here MUST carry it, or every reader of `ix` is given a wrong seat.
   *
   * The target is computed with `refill`'s own pick rule rather than assumed to be `next[0]`:
   * the pick now steps over anyone knocked out or already standing, so the chosen Pokemon has to
   * be put where that pick will actually land.
   */
  chooseReplacement(tag) {
    const held = this.heldRefill;
    if (!held) return false;
    const wanted = Math.trunc(Number(tag));
    const allowed = new Set(this.replacementChoices().map((choice) => choice.tag));
    if (!allowed.has(wanted)) return false;
    const rows = this.state.sides[0];
    if (!Array.isArray(rows)) return false;
    const standing = this.state.active[0];
    const free = (m) => Boolean(m) && !m.out && m.hp > 0 && !standing.includes(m);
    // Where `refill` will look: the first one it can use at or after the watermark, and failing
    // that its last-resort scan from the front.
    let target = -1;
    for (let i = Math.max(0, this.state.next[0]); i < rows.length; i += 1) {
      if (free(rows[i])) { target = i; break; }
    }
    if (target < 0) target = rows.findIndex(free);
    const at = rows.findIndex((m) => m && m.tag === wanted);
    if (at < 0 || target < 0) return false;
    if (at !== target) {
      const other = rows[target];
      rows[target] = rows[at];
      rows[at] = other;
      rows[target].ix = target;
      if (other) other.ix = at;
    }
    this.heldRefill = null;
    // `tickBoard` marks the arrivals `justIn` and `entered` AFTER it calls `refill`, and that
    // pass already ran -- over an empty seat, because the call was held. So it is done here, the
    // same way and for the same reason: `justIn` is what lets a replacement use Fake Out and
    // First Impression (`slotCandidates` refuses both without it), and `entryDone` is what stops
    // its entry Ability firing a second time next turn. Measured: without this the Pokemon the
    // player chose arrived unable to use Fake Out.
    const before = this.state.active[0].map((m) => (m && !m.out ? m.u.id : null));
    // THE ARRIVALS ARE PART OF THE TURN, and they were never written down. The held call ran
    // here, after `resolve` had released its watch, so nothing it did reached a record: the
    // Pokemon the player picked never "came out", neither did the opponent's own replacement
    // when both sides lost one in the same turn, and an Intimidate or a weather they brought
    // with them happened off the page. Measured 20 Dec 2026: a turn that ended with Whimsicott
    // chosen showed no line for it at all. So it runs under a watch of its own, with the same
    // borrowed roll stream and residual reasons `resolve` gives a turn, and what it said is
    // added to that turn's record.
    const snapshot = this.solver.snapshot(this.state);
    const heldBefore = this.state.sides.map((list) =>
      new Map(list.map((m) => [m.tag, { sash: m.sash, berry: m.berry, oran: m.oran, cure: m.cure, leppa: m.leppa, rberry: m.rberry, mega: Boolean(m.mega), busted: Boolean(m.busted) }])));
    const events = [];
    const watch = this.watchTurn(events);
    const borrowed = this.solver.random;
    this.solver.random = randomFrom((this.seed ^ ((this.turn + 1) * 0x27d4eb2f)) >>> 0);
    const explaining = this.solver.t.explainResiduals;
    this.solver.t.explainResiduals = true;
    try {
      held.run();
    } finally {
      this.solver.random = borrowed;
      this.solver.t.explainResiduals = explaining;
      watch.release();
    }
    this.learnFrom(events, heldBefore[0], 0, this.seen);
    this.learnFrom(events, heldBefore[1], 1, this.shown);
    this.frisk();
    const steps = this.streamFrom({ events, before: snapshot });
    const record = this.log[this.log.length - 1];
    if (record && steps.length) {
      record.stream = [...(record.stream || []), ...steps];
      // The written buckets as well, for any reader of the record that is not the page's log.
      const extra = this.solver.turnRecord(record.turn, [], events, snapshot, this.solver.snapshot(this.state));
      record.notes = [...(record.notes || []), ...extra.notes.filter((note) => !(record.notes || []).includes(note))];
      record.damage = [...(record.damage || []), ...extra.damage];
      record.fainted = [...(record.fainted || []), ...extra.fainted];
      record.hp = extra.hp;
    }
    // What the page has to play out before it shows the new board: the arrivals, in order.
    this.lastArrival = { turn: record ? record.turn : this.turn, stream: steps };
    this.state.active[0].forEach((m, i) => {
      if (m && !m.out && before[i] !== m.u.id) {
        m.justIn = true;
        m.entered = true;
        // `entryDone` is the flag that stops the Ability firing a second time next turn;
        // `entered` beside it is "the opponent has seen this one", which is a different fact
        // and is never taken back. See `Solver.applySwitches`.
        m.entryDone = true;
      }
    });
    return true;
  }

  /** null while the game is on, else who won and why. */
  over() {
    const left = this.state.sides.map((list) => list.filter((m) => !m.out).length);
    if (!left[0] && !left[1]) {
      // THE SIDE WHOSE POKEMON FELL LAST WINS (CHAMPIONS_RULES), as in the game: a recoil
      // move, Life Orb or a Rocky Helmet that takes its user down with the last foe wins the
      // game, and an Explosion loses it. The stream lists the faints in the order they
      // happened.
      if (this.solver.t.championsOn) {
        const last = this.lastFaint();
        if (last === 0) return { winner: 0, why: "Both last Pokemon fell -- yours went down last, which wins it." };
        if (last === 1) return { winner: 1, why: "Both last Pokemon fell -- theirs went down last, which wins it." };
      }
      return { winner: "draw", why: "Both sides went down together." };
    }
    if (!left[0]) return { winner: 1, why: "You have nothing left standing." };
    if (!left[1]) return { winner: 0, why: "Their last Pokemon went down." };
    // AND A SIDE THAT CANNOT PUT ANYBODY ON THE FIELD HAS LOST, whatever its bench says.
    //
    // The three rules above ask what is still alive, which is the right question only while
    // everything alive that can stand IS standing. A Pokemon stranded on the bench by a broken
    // replacement kept a side "alive" with an empty field, so the game was neither finishable
    // nor finished: it offered a turn with nothing to choose, for ever. `refill` no longer
    // strands anybody (see the note on it in tournament-test.js) and this should not be
    // reachable -- it is here because a game that cannot end is the worst way to be wrong.
    //
    // Not while a replacement is PENDING: the seats are deliberately empty then, waiting for the
    // player to say who comes in, and that is a turn in progress rather than a lost game.
    if (!this.heldRefill) {
      const standing = this.state.active.map((row) => row.filter((m) => m && !m.out && m.hp > 0).length);
      if (!standing[0] && !standing[1]) return { winner: "draw", why: "Neither side has anybody left to send out." };
      if (!standing[0]) return { winner: 1, why: "You have nobody left to send out." };
      if (!standing[1]) return { winner: 0, why: "They have nobody left to send out." };
    }
    if (this.turn >= TURN_LIMIT && this.solver.t.championsOn) {
      // TIME IS UP, AND THAT IS A DRAW (CHAMPIONS_RULES): a Ranked or Casual battle that runs out
      // of time is drawn whatever is left on either side, with no tiebreak. This page has a turn
      // limit where the game has a clock, and its ladder is the Ranked kind of game, so it copies
      // Ranked. (A Private Battle would count Pokemon left, then HP; the page does not.)
      return { winner: "draw", why: `${TURN_LIMIT} turns are up, and a game that runs out of time is a draw, as in Ranked Battles.` };
    }
    if (this.turn >= TURN_LIMIT) {
      const hp = this.state.sides.map((list) => list.reduce((sum, m) => sum + Math.max(0, m.hp), 0));
      if (Math.abs(hp[0] - hp[1]) < 1e-9) return { winner: "draw", why: `${TURN_LIMIT} turns, and nothing between you.` };
      return { winner: hp[0] > hp[1] ? 0 : 1, why: `${TURN_LIMIT} turns: the fuller side takes it.` };
    }
    return null;
  }

  /** The side of the Pokemon that fainted last, from the newest record that has a faint; -1 if none. */
  lastFaint() {
    for (let r = this.log.length - 1; r >= 0; r -= 1) {
      const stream = this.log[r]?.stream || [];
      for (let i = stream.length - 1; i >= 0; i -= 1) {
        if (stream[i]?.kind === "faint") return stream[i].side;
      }
    }
    return -1;
  }

  /**
   * Every action the player may take this turn, by slot.
   *
   * The whole list, not the search's shortlist: a person is entitled to every move their Pokemon
   * really has, even the one the search would never look at.
   */
  options() {
    return this.state.active[0].map((m, position) => {
      if (!alive(m)) return { position, empty: true, actions: [] };
      const actions = this.solver.slotCandidates(this.state, 0, position, { cap: 0 });
      // INSIDE DONDOZO'S MOUTH (TOURNAMENT_COMMANDER): nothing to choose, so the slot is skipped
      // exactly like an empty one -- `turnReady` waits on every slot that is not `empty`, and a
      // slot whose only action is a wait would hold the turn forever.
      if (actions.length && actions.every((a) => a.wait && a.commanding)) {
        return { position, empty: true, commanding: true, name: this.solver.label(m.u), tag: m.tag, actions: [] };
      }
      // RECHARGING (CHAMPIONS_RULES): the same -- nothing to choose, and the turn plays its
      // "must recharge" in this Pokemon's place (`Solver.planFor`).
      if (actions.length && actions.every((a) => a.wait && a.recharge)) {
        return { position, empty: true, recharge: true, name: this.solver.label(m.u), tag: m.tag, actions: [] };
      }
      return {
        position,
        empty: false,
        name: this.solver.label(m.u),
        tag: m.tag,
        actions: actions.filter((a) => !a.wait).map((a, i) => ({
          id: `${position}:${i}`,
          kind: a.kind,
          move: a.move,
          ops: a.ops || null,
          slot: a.slot ?? null,
          target: a.target ?? -1,
          targetName: a.target >= 0 && this.state.active[1][a.target]
            ? this.solver.label(this.state.active[1][a.target].u) : "",
          into: a.into ?? null,
          intoName: a.into !== undefined && a.into !== null && this.state.sides[0][a.into]
            ? this.solver.label(this.state.sides[0][a.into].u) : "",
          partner: a.partner ?? null,
          // AIMED AT THE PARTNER (CHAMPIONS_RULES): After You, Quash or Instruct on our own side.
          partnerName: a.ops && Number.isInteger(a.partner) && this.state.active[0][a.partner]
            ? this.solver.label(this.state.active[0][a.partner].u) : "",
          pr: a.pr ?? 0,
          // A choice that only sometimes works says how often (a Protect straight after one).
          odds: a.odds || "",
          spread: Boolean(a.spread),
          mega: Boolean(a.mega),
          // A move that sends its user back (CHAMPIONS_RULES): the page asks who comes in when
          // the move is picked, because in a played turn the swap is made the moment it lands.
          pivot: Boolean(this.solver.t.championsOn && a.slot >= 0 && this.solver.t.pivotOf?.(m.u.moves[a.slot])),
        })),
      };
    });
  }

  /**
   * The search's candidates, plus one for every move on the sheet the search has no bid for.
   *
   * The search generates actions for the kinds it can PRICE. Measured over ten turns, that left
   * a Thunder Wave, a Toxic and a Nasty Plot with no action at all -- so the slot offered three
   * moves and the fourth could not be chosen, which is the whole of the "only three moves" bug.
   * Each of those gets an `EFFECT` action here, which the turn machinery runs off the registry.
   * One per live foe for a move aimed at a foe, one for a move aimed at its user.
   */


  /**
   * Whether the opponent has SEEN this Pokemon of the player's.
   *
   * `entered` is set when a Pokemon first stands on the field and is never cleared, so it is
   * exactly "has this been shown". A Pokemon that came in and went back out stays revealed,
   * which is right -- the opponent watched it.
   */
  revealed(m) {
    return Boolean(m && (m.entered || this.state.active[0].includes(m)));
  }

  /** The pool of possible boards the opponent searches: our team as it is, theirs as it might be. */
  possibleBoards(pool = PLAY_POOL) {
    const boards = [];
    // In SEAT order, not sides order: `buildState` re-seats its rows as [standing..., bench...]
    // and the live board does not, so handing over the sides order built a board whose seats were
    // in a different order from the real one. See `seatOrder`.
    const playerRows = this.seatOrder(0);
    const foeRows = this.seatOrder(1);
    // An open sheet is the closed search with nothing hidden: one board, the true one, and no
    // sampling. Rolling a pool of sixteen identical boards would only make the opponent think
    // sixteen times as slowly for the same answer.
    if (this.sheet === "open") {
      // An open sheet means the SETS are open, not the bring. Team preview shows all six of
      // each side and never says which four came or which two are waiting, so a Pokemon that
      // has not stood on the field yet is still a question -- and handing the opponent the
      // real one let it play around a Pokemon it had no way of knowing was there.
      //
      // So: everything it has seen is true, and each Pokemon it has NOT seen is one of the
      // player's six that is still unaccounted for. One board per way that could be, capped.
      const seenRows = playerRows.filter((m) => this.revealed(m));
      const unseen = playerRows.filter((m) => !this.revealed(m));
      const used = new Set(seenRows.map((m) => compact(m.u.species)));
      const spare = (this.playerTeam || [])
        .filter((set) => !used.has(compact(set.species)))
        .slice(0, 6);
      const ours = foeRows.map((m) => this.rowOf(m, 1, this.setOf(m)));
      const known = seenRows.map((m) => this.rowOf(m, 0, this.setOf(m)));
      const ways = chooseSets(spare, unseen.length, OPEN_BACK_BOARDS);
      if (!unseen.length || !ways.length) {
        return [{ sides: [ours, playerRows.map((m) => this.rowOf(m, 0, this.setOf(m)))], field: this.fieldOf() }];
      }
      return ways.map((sets) => ({
        sides: [ours, [...known, ...unseen.map((m, i) => this.rowOf(m, 0, sets[i]))]],
        field: this.fieldOf(),
      }));
    }
    for (let d = 0; d < pool; d += 1) {
      const rolled = this.hidden.rollSide(playerRows.map((m) => ({
        species: m.u.species,
        form: m.u.form,
        // Everything the opponent has watched this Pokemon do. Not what it IS -- what it has
        // SHOWN. `HiddenSets.honours` pins each of these, so a Pokemon that has Mega Evolved is
        // no longer sampled with some other item.
        fixed: {
          moves: [...(this.seen[m.tag]?.moves || [])],
          item: this.seen[m.tag]?.item || "",
          ability: this.seen[m.tag]?.ability || "",
        },
      })), this.rng);
      boards.push({
        // Side 0 is the opponent in its own search, because the Solver scores side 0.
        sides: [
          foeRows.map((m) => this.rowOf(m, 1, this.setOf(m))),
          // A Pokemon a Trick has handed an item holds THAT (`learnFrom`), whatever was rolled.
          playerRows.map((m, i) => this.rowOf(m, 0, this.seen[m.tag]?.holds !== undefined
            ? { ...rolled[i].set, item: this.seen[m.tag].holds } : rolled[i].set)),
        ],
        field: this.fieldOf(),
      });
    }
    return boards;
  }

  /** One live Pokemon as a board row the Solver can rebuild from. */
  rowOf(m, side, set) {
    const held = set || this.setOf(m);
    return {
      // AN ITEM THAT IS GONE IS GONE FROM THE ROW (ITEM_TRIGGERS). Every one of them is announced
      // as it goes, so the opponent knows -- and a rolled or rebuilt set that still held it would
      // eat a seed a second time, or hand a broken Sash back.
      set: m.itemGone && held?.item ? { ...held, item: "" } : held,
      itemGone: Boolean(m.itemGone),
      unburden: Boolean(m.unburden),
      hp: percent(m.hp),
      front: this.state.active[side].includes(m),
      justIn: Boolean(m.justIn),
      // THE PINNED SLOT FIRST, and paralysis at all.
      //
      // This is the one bridge from the live board to the boards the opponent searches
      // (`possibleBoards` -> `searchClosed` -> `buildState`, which rebuilds every row from
      // `row.status`). It read only the legacy booleans, and a played game sets none of them --
      // every condition lives in the probability slot -- so a Pokemon the player had just put
      // to sleep was handed to the opponent wide awake. It searched every line with its own
      // paralysed Pokemon at full Speed, and with the player's burned Pokemon dealing full
      // physical damage and taking no end-of-turn chip.
      status: pinnedKey(m) || (m.sleep ? "sleep" : m.frozen ? "freeze" : m.burn ? "burn"
        : m.tox ? "toxic" : m.psn ? "poison" : ""),
      atk: m.atk || 0, spa: m.spa || 0, spe: m.spe || 0, def: m.def || 0,
      // The Sp. Def stage too, which `buildState` has always read (`unitFor`) and this never
      // sent -- so a Calm Mind, or the +2 a Dondozo takes from Commander, was gone from every
      // board the opponent searched while the Defense beside it was not.
      spd: m.spd || 0,
      // Inside Dondozo's mouth (TOURNAMENT_COMMANDER). Always a boolean, so `buildState` takes
      // the board as it is and never forms the pair again -- the stages above already carry
      // Dondozo's boost, and forming it twice would hand it +4.
      commanding: Boolean(m.commanding),
      // Protected on the turn just ended, so it cannot protect on this one. Without this every
      // board the opponent searched said it had not, and it protected every turn of the game
      // while the player -- whose options come off the real board -- correctly could not.
      guardedLast: Boolean(m.guardedLast),
      // ...and how many protecting moves in a row (CHAMPIONS_RULES), which is what the next
      // Protect's one-in-three is measured against.
      guardChain: m.guardChain || 0,
      // A Taunt's turns still to run (CHAMPIONS_RULES).
      tauntTurns: m.tauntTurns || 0,
      // The move a Choice item has locked it into, and the two counters Last Respects,
      // Supreme Overlord and Rage Fist read (CHAMPIONS_RULES): the search builds its units
      // from these, and without them it priced every Last Respects at 50.
      choiceLock: typeof m.choiceLock === "string" ? m.choiceLock : "",
      lastMove: typeof m.lastMove === "string" ? m.lastMove : "",
      encoreMove: m.encoreTurns > 0 && typeof m.encoreMove === "string" ? m.encoreMove : "",
      encoreTurns: m.encoreTurns > 0 ? m.encoreTurns : 0,
      faintedAllies: this.faintedOn(side),
      timesHit: m.timesHit || 0,
      // THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES), each a scalar on the Pokemon: a
      // Perish Song's count, a Yawn's drowsiness, a Substitute's health (a share of max HP), a
      // move shut off by Disable or Cursed Body -- by NAME, as `choiceLock` is -- and its turns,
      // Ally Switch's run, and how the last move was used (Instruct repeats it). Without them
      // the opponent searched a board with no Substitute up and no count running.
      perish: m.perish || 0,
      drowsy: m.drowsy || 0,
      // A recharge still owed after a Hyper Beam, and a Throat Chop still running: without them
      // the opponent searched a board where the player's Hyper Beam user could act again at once.
      mustRecharge: m.mustRecharge || 0,
      throatChop: m.throatChop || 0,
      subHp: Math.max(0, Number(m.subHp) || 0),
      disabledMove: m.disabledTurns > 0 ? (m.u?.moves?.[m.disabledSlot]?.name || "") : "",
      disabledTurns: m.disabledTurns > 0 ? m.disabledTurns : 0,
      allySwitchChain: m.allySwitchChain || 0,
      lastKind: m.lastKind || 0,
      lastAimS: Number.isInteger(m.lastAimS) ? m.lastAimS : -1,
      lastAimSeat: Number.isInteger(m.lastAimSeat) ? m.lastAimSeat : -1,
      // The moves it has used since it came in, by NAME (TOURNAMENT_LAST_RESORT): a rolled set's
      // slots are not the live set's, and a name it does not carry simply matches nothing.
      // Without this every board the opponent searched handed its Last Resort back to waiting,
      // or -- for the player's Pokemon -- never knew the Fake Out had been used.
      used: (m.u?.moves || []).filter((info, slot) => info?.name && ((m.used || 0) & (1 << slot))).map((info) => info.name),
      // A Focus Sash is used once and a Sitrus Berry is eaten once. `fresh` reads both off the
      // KIT, which is a fact about the set rather than about this battle, so every board the
      // opponent searched handed them back -- and it planned around a Sash that had already
      // broken turns ago.
      sash: Boolean(m.sash),
      berry: Boolean(m.berry),
      // An Oran still uneaten, and how much of a cure berry is left (a share, not a flag: a
      // condition here is a probability and the berry is spent in proportion). Without these
      // the opponent searched every board as though a Lum Berry that cured a Spore three turns
      // ago were still in hand -- the same defect `sash` and `berry` above were given.
      oran: Boolean(m.oran),
      cure: Math.min(1, Math.max(0, Number(m.cure) || 0)),
      // How confused it is (TOURNAMENT_CONFUSION). A SHARE, like `cure`: in this model a
      // condition is a probability. It needs a field of its own rather than riding on
      // `status`, because a confusion is a VOLATILE and stacks with a major status -- a
      // Pokemon can be burned and confused at once, and one string cannot say both.
      confused: Math.min(1, Math.max(0, Number(m.st?.cnf) || 0)),
      // PP left per move slot, and whether the Leppa Berry is still in hand. Without these
      // every board the opponent searched handed its moves back full -- it would plan around
      // an attack that has not been available for ten turns.
      pp: Array.isArray(m.pp) ? m.pp.map((n) => Math.max(0, Math.trunc(Number(n) || 0))) : [],
      leppa: Boolean(m.leppa),
      // Whether the type resistance berry is still uneaten (TOURNAMENT_RBERRY). Without it
      // every board the opponent searched handed a Chople Berry back whole and planned
      // around a halving that was spent on turn one.
      rberry: Boolean(m.rberry),
      // How long the bad poison has been on, because that damage grows. A board that cannot say
      // starts it at one turn, which is wrong for a Pokemon six turns in.
      toxTurns: Math.max(0, Math.trunc(Number(m.toxTurns) || 0)),
      // Focus Energy and Dragon Cheer, which raise the crit stage for the rest of the battle.
      critStage: Math.max(0, Math.trunc(Number(m.critStage) || 0)),
      // Part-way through a two-turn move, as a move KEY. Without it every board the opponent
      // searches has a Pokemon that is free to act -- and one that is away on Fly standing there
      // to be hit. `buildState` finds the slot again from the key.
      charging: m.charging || "",
      // The seat the charge was aimed at, so the opponent searching a rebuilt board sees the
      // same lock the player does: a charging Pokemon attacks the slot it chose.
      chargeTarget: m.chargeTarget ?? -1,
      // Carrying Charge's Electric Boost, restored by `buildState` (builder/solver.js). Without
      // it the one bridge from the live board to the boards the opponent searches dropped the
      // flag, so the opponent planned against an Electric move priced at half what it will do --
      // and the restore on the other side was dead code in production.
      charged: Boolean(m.charged),
      // Already Mega Evolved. The set above is always the base one, so this is the only thing
      // saying the stone has been spent and the Pokemon is standing there in its Mega form.
      mega: this.alreadyMega(m),
    };
  }

  /**
   * One side's rows in the order `buildState` will seat them: standing first, then the bench.
   *
   * `buildState` re-seats whatever it is given as [standing..., bench...]. The live board does
   * NOT: `refill` puts a replacement in whichever seat fell empty and leaves its place in the
   * sides list alone. Handing over the sides order therefore produced a board whose seats were
   * in a different order from the real one, and the search's answer -- which names a SEAT -- was
   * then applied to the wrong Pokemon.
   */
  seatOrder(side) {
    const standing = this.state.active[side].filter(Boolean);
    return [...standing, ...this.state.sides[side].filter((m) => !standing.includes(m))];
  }

  /** The set a standing Pokemon really has, read back off its unit. */
  /**
   * A live battler, as the set it was built from.
   *
   * It has to ROUND-TRIP: `buildState` turns this straight back into a unit, and a set that
   * describes a Pokemon which cannot exist produces a board that is not the game. Before a Mega
   * Evolution `m.u` is the base and `m.mega` is the Mega; after one they have swapped, and
   * reading the species off `m.u` while reading everything else off the Mega emitted the base
   * species with the MEGA form name and the stone still held -- a Pokemon in its Mega form that
   * has not used its stone. Rebuilt, it came back un-evolved, with base stats, the wrong
   * Ability, and its one Mega Evolution still to spend.
   *
   * So the set is always the BASE one, which is what a team sheet holds, and whether it has
   * already evolved travels separately (`rowOf`'s `mega`).
   */
  setOf(m) {
    const held = m.mega || m.u;
    return makeSet({
      species: m.u.species,
      // `baseForm` and `baseAbility` are what the team SHEET said, and they are correct on both
      // units of a stone holder -- the base one and the Mega one are built from the same set.
      // `m.u.form` is not: after a Mega Evolution it is the Mega's form name, which paired with
      // the base species described a Pokemon that cannot exist. And `held.mon.ability` is the
      // MEGA's Ability, which became the un-evolved Pokemon's `baseAbility` when rebuilt.
      form: m.u.baseForm || m.u.form,
      ability: m.u.baseAbility || held.mon?.ability || "",
      // Whichever of the two is holding it; a Mega unit's item is the stone it used.
      item: held.item || m.u.item || "",
      nature: held.mon?.nature_name || "Serious",
      bonuses: [...(held.mon?.bonuses || [0, 0, 0, 0, 0, 0])],
      moves: [...(held.mon?.moves || [])],
    });
  }

  /**
   * Record what our side SHOWED the opponent this turn: an item that was spent, an Ability that
   * did something visible. See the note at the top of this file for what counts.
   */
  learnFrom(events, heldBefore, side, into) {
    const show = (m, key, value) => {
      if (!m || !value) return;
      const seen = (into[m.tag] ||= { moves: [] });
      if (!seen[key]) seen[key] = value;
    };

    // TRICK AND SWITCHEROO (CHAMPIONS_RULES) change a Pokemon's Sash and berry flags without
    // anything being used, so a Pokemon that swapped this turn is left to the `trick` event below.
    const swapped = new Set();
    for (const event of events || []) {
      if (event?.kind !== "trick") continue;
      if (event.s === side) swapped.add(event.tag);
      if (event.targetS === side) swapped.add(event.targetTag);
    }
    for (const m of this.state.sides[side]) {
      if (swapped.has(m.tag)) continue;
      const was = heldBefore.get(m.tag);
      if (!was) continue;
      // A Mega Evolution shows the stone and the Mega's own Ability at once.
      if (was.mega && !m.mega) {
        show(m, "item", m.u.item || "");
        show(m, "ability", m.u.mon?.ability || "");
      }
      // A Focus Sash that broke, or a berry that was eaten, shows which it was -- an Oran and
      // a cure berry as much as a Sitrus. `cure` is compared as a share: any of it spent is
      // the berry showing itself, which is what the player sees happen.
      if ((was.sash && !m.sash) || (was.berry && !m.berry) || (was.oran && !m.oran)
        || ((was.cure || 0) > (m.cure || 0))
        || (was.leppa && !m.leppa)
        || (was.rberry && !m.rberry)) show(m, "item", m.u.item || "");
    }

    // Abilities that DID something: the weather, the terrain, an Intimidate, a redirection. The
    // engine attributes each of those to the unit that caused it.
    for (const event of events || []) {
      if (!event || !event.actor) continue;
      // AN ITEM THAT FIRED names itself (ITEM_TRIGGERS) -- a seed, a herb, a Sash -- by its seat,
      // because the herb and the seed rebuilt the unit as they went and `m.u.item` is now "".
      // Unburden is an Ability that says nothing in the game, and so shows nothing here.
      if (event.kind === "item") {
        if (event.s !== side) continue;
        const m = this.state.sides[side].find((x) => x.tag === event.tag);
        // An item a Trick handed it is not the one it was brought with: it is simply gone now.
        if (m && into[m.tag]?.holds !== undefined) into[m.tag].holds = "";
        else show(m, "item", event.item);
        continue;
      }
      // TRICK AND SWITCHEROO (CHAMPIONS_RULES): "X obtained one Y" tells both sides what each
      // Pokemon holds now (`holds`) -- and, the first time, what it was brought with (`item`,
      // which the rolled sets are pinned on), because that is what it handed over.
      if (event.kind === "trick") {
        const swap = [[event.s, event.tag, event.got, event.gave], [event.targetS, event.targetTag, event.gave, event.got]];
        for (const [s, tag, got, gave] of swap) {
          if (s !== side) continue;
          const m = this.state.sides[side].find((x) => x.tag === tag);
          if (!m) continue;
          const seen = (into[m.tag] ||= { moves: [] });
          if (seen.holds === undefined && gave && !seen.item) seen.item = gave;
          seen.holds = got || "";
        }
        continue;
      }
      if (!ABILITY_TELLS.has(event.kind)) continue;
      const m = this.monFor(event.actor.u || event.actor, side);
      if (m) show(m, "ability", m.u.mon?.ability || "");
    }
  }

  /**
   * A condition is still a FACT at the end of the turn, or it is over.
   *
   * `endOfTurn` wears a sleep off by decaying it -- `st.slp *= 0.5`, `st.frz *= 0.8` -- which is
   * how the expectation layer prices "it will wake up soon" without ever deciding when. In a
   * played game that leaves a Pokemon neither asleep nor awake: the tile stopped saying
   * "Asleep" while `actionScale` still took a quarter of its turn away, and the half-free
   * status slot read as a 50% chance that the next Thunder Wave would land and wipe the sleep.
   *
   * So the two that decay are decided here instead, once a turn, the way the game decides them:
   * a sleep lasts the turns `idle` counts and then ends; a freeze thaws one turn in five.
   * Everything else is permanent and is simply held at the certainty it was pinned to.
   */
  settleConditions() {
    // UNDER THE CHAMPIONS RULE NEITHER ENDS HERE. A sleeper wakes and a frozen Pokemon thaws as
    // it tries to move (`TournamentTest.conditionHolds`), and acts on that turn -- so at the end
    // of a turn both are still simply what they are, and the decay `endOfTurn` applied is undone.
    const champions = Boolean(this.solver.t.championsOn);
    for (const side of this.state.sides) {
      for (const m of side) {
        const st = m.st;
        if (!st) continue;
        if (st.slp > 0) {
          if (champions || (m.idle || 0) > 0) st.slp = 1;
          else st.slp = 0;
        }
        if (st.frz > 0 && st.frz < 1) {
          if (champions) st.frz = 1;
          else if (this.rng() < FREEZE_THAW) { st.frz = 0; m.frozen = false; } else st.frz = 1;
        }
      }
    }
  }

  /** Has this one already Mega Evolved? True once `applyMegas` has swapped it over. */
  alreadyMega(m) {
    return !m.mega && /^mega\b/i.test(String(m.u?.form || ""));
  }

  fieldOf() {
    const board = this.state.board;
    // The engine's OWN lists, imported and never retyped. `board.w` and `board.t` are indices
    // into them, so a copy of the same words in a different order is a different list: this had
    // Psychic and Misty the other way round, which did not merely mislabel the field -- this
    // field goes into the boards the opponent searches, so a game under Psychic Terrain was
    // being played out by the opponent under Misty.
    // The COUNTS, not whether they are up. `buildState` takes a number of turns for each of
    // these; flattening them to booleans handed the opponent a board where a Trick Room with one
    // turn left had its full four, so it searched lines that outlast a Trick Room which is about
    // to end -- and planned around a Tailwind it was going to lose.
    return {
      weather: WEATHERS[board.w] || "None",
      terrain: TERRAINS[board.t] || "None",
      trickRoom: board.tr > 0,
      trickRoomTurns: Math.max(0, board.tr || 0),
      tailwind: [Math.max(0, board.tw[0] || 0), Math.max(0, board.tw[1] || 0)],
      // The weather and terrain counts for the same reason as the two above: without them the
      // opponent searches a board whose Rain has five turns left when it has one, and plans
      // a line that outlasts weather it is about to lose.
      weatherTurns: Math.max(0, board.wt || 0),
      terrainTurns: Math.max(0, board.tt || 0),
      // The hazards go with them, for the same reason: without these the opponent searches a
      // field with nothing on it and switches freely into a Stealth Rock it cannot see.
      hazards: [describeHazards(board.hz?.[0]), describeHazards(board.hz?.[1])],
      // AND THE SCREENS, for exactly the reason the hazards and the counts above are here: this
      // field is handed back into `buildState` for the opponent's own search, and without them
      // the opponent searches a board with no Reflect on it while a Reflect is halving every
      // physical move it throws. Both the switch and the count, because `screensFrom` reads
      // both and a Reflect with one turn left is not a Reflect with five.
      reflect: [screenTurns(board.sc?.[0], "reflect") > 0, screenTurns(board.sc?.[1], "reflect") > 0],
      lightScreen: [screenTurns(board.sc?.[0], "light_screen") > 0,
        screenTurns(board.sc?.[1], "light_screen") > 0],
      auroraVeil: [screenTurns(board.sc?.[0], "aurora_veil") > 0,
        screenTurns(board.sc?.[1], "aurora_veil") > 0],
      reflectTurns: [screenTurns(board.sc?.[0], "reflect"), screenTurns(board.sc?.[1], "reflect")],
      lightScreenTurns: [screenTurns(board.sc?.[0], "light_screen"),
        screenTurns(board.sc?.[1], "light_screen")],
      auroraVeilTurns: [screenTurns(board.sc?.[0], "aurora_veil"),
        screenTurns(board.sc?.[1], "aurora_veil")],
    };
  }

  /**
   * What the opponent plays this turn.
   *
   * It searches its own side of a pool of possible boards and takes the row it played most, which
   * is the same rule the Solver's own answer uses.
   */
  /**
   * The search's answer, in the game's own terms.
   *
   * The search names a SEAT (`position`, `target`, `partner`) and a place in its own side list
   * (`into`). Neither is the live board's own numbering:
   *
   *   * `into` indexes the re-ordered list `seatOrder` handed over, while the live `sides[1]` is
   *     in its original order. Applying it untranslated switched in whichever Pokemon happened
   *     to sit at that index.
   *   * AND A SEAT IS NOT A SEAT EITHER, once a side has an empty one. `buildState` seats the
   *     ones standing at the FRONT and pads with null, while the live board leaves the hole
   *     where it fell: `refill` puts null in the seat of a Pokemon it cannot replace. So with
   *     the opponent's first seat empty and its survivor in the second, the search answered
   *     `position: 0` -- and that is the live board's EMPTY seat, so `planFor` found nothing
   *     there and the Pokemon did nothing at all. Measured in a real game: the last Pokemon of
   *     a side stood in the sandstorm for the rest of the match without moving.
   *
   * Both are translated here by asking WHICH POKEMON the index named on the board that was
   * searched, and then where that Pokemon really stands.
   */
  readJoint(joint) {
    const order = this.seatOrder(1);
    // What `buildState` did with those rows: the standing ones, in order, at the front.
    const ourSeats = this.state.active[1].filter(Boolean);
    const theirSeats = this.state.active[0].filter(Boolean);
    const live = (row, who) => (who ? row.indexOf(who) : -1);
    return (joint || []).map((action) => {
      if (!action) return action;
      let out = action;
      // OUR OWN SEAT. Nothing can be done with an action whose Pokemon is not on the field, so
      // it waits rather than being aimed at seat zero.
      if (out.position !== null && out.position !== undefined) {
        const seat = live(this.state.active[1], ourSeats[out.position]);
        if (seat < 0) return { ...out, wait: true };
        if (seat !== out.position) out = { ...out, position: seat };
      }
      // AN EFFECT ACTION WITHOUT ITS OPS DOES NOTHING. `statusMove` runs the registry ops it is
      // handed, and the search's report used to drop them (`Solver.reportPooled`), so every
      // Roost, Swords Dance and Leech Seed the Solver chose was inert. The report carries them
      // now; this is the floor under it, read off the move the Pokemon really has.
      if (out.kind === ACTION_KINDS.EFFECT && !Array.isArray(out.ops) && !out.wait) {
        const user = this.state.active[1][out.position];
        const fx = user?.u?.moves?.[out.slot]?.fx;
        if (Array.isArray(fx) && fx.length) out = { ...out, ops: fx };
      }
      // THE FOE IT IS AIMED AT, which has the same hole in it for the same reason -- our side
      // can be down to one with an empty seat too, and then the opponent's attack was aimed at
      // the empty one. `-1` is "no single target" (a spread move) and is left alone.
      if (Number.isInteger(out.target) && out.target >= 0) {
        const seat = live(this.state.active[0], theirSeats[out.target]);
        if (seat < 0) return { ...out, wait: true };
        if (seat !== out.target) out = { ...out, target: seat };
      }
      // ITS PARTNER, for a Helping Hand. `planFor` drops the action when the partner is not
      // alive, so an untranslated seat quietly cost the turn.
      if (Number.isInteger(out.partner) && out.partner >= 0) {
        const seat = live(this.state.active[1], ourSeats[out.partner]);
        if (seat < 0) return { ...out, wait: true };
        if (seat !== out.partner) out = { ...out, partner: seat };
      }
      if (out.into === null || out.into === undefined) return out;
      const target = order[out.into];
      const at = target ? this.state.sides[1].indexOf(target) : -1;
      // A switch we cannot place is dropped rather than aimed at Pokemon zero.
      if (at < 0) return { ...out, wait: true, into: null };
      return { ...out, into: at };
    });
  }

  /**
   * How hard to think about THIS turn, and how far ahead to look.
   *
   * Three things about the position are read, all of them already computed for other reasons:
   *
   *   `width`  -- how many distinct actions the opponent actually has here, summed over the
   *               Pokemon it has standing. This is the branching factor, and it is what decides
   *               whether a fixed number of lines is a thorough search or a glance.
   *   `boards` -- how many possible versions of the player's team it is searching at once. Every
   *               line has to be played on one of them, so the work is width x boards.
   *   `alive`  -- how much game is left. A 1v1 endgame is a different question from a full board.
   *
   * The plan: spend the time where the branching is, and look further ahead when the board is
   * narrow enough for a long line to still mean something. A settle window is passed as well, so
   * a position with one obvious answer stops early instead of burning the whole deadline -- the
   * player gets the turn back, and the answer is the same one.
   *
   * The caller's values are CEILINGS, never floors: the tests drive this with thinkMs 100-400.
   */
  planSearch({ thinkMs = THINK_MS, lookahead = PLAY_LOOKAHEAD, pool = PLAY_POOL } = {}) {
    const boards = this.possibleBoards(pool);
    const state = this.state;
    let width = 0;
    state.active[1].forEach((m, position) => {
      if (!alive(m)) return;
      try {
        width += this.solver.slotCandidates(state, 1, position, { cap: 0 }).length;
      } catch { width += 1; }
    });
    const alive0 = state.sides[0].filter(alive).length;
    const alive1 = state.sides[1].filter(alive).length;
    const left = alive0 + alive1;
    // The work one line costs, relative to a plain board: wide positions and big pools both
    // mean the same fixed number of lines says less about any one action.
    const load = Math.max(0.5, (width / 12) * Math.max(1, boards.length / 3));
    // Time goes UP with the load and DOWN as the game empties out: an endgame is narrow, and the
    // same budget settles it several times over. The multiplier is deliberately capped well
    // short of double, so a busy board is a little slower rather than a wait -- measured, a full
    // Doubles board comes out near 3.5s and a 1v1 endgame at the floor, against the flat 2.6s
    // every turn of every game used to get.
    const wanted = THINK_MS * Math.min(1.35, Math.max(0.55, load * 0.45)) * (left <= 3 ? 0.55 : left <= 5 ? 0.8 : 1);
    const ms = Math.round(Math.max(THINK_RANGE[0], Math.min(THINK_RANGE[1], Math.min(wanted, thinkMs * 2))));
    // A narrow board can afford a longer tail; a wide one should buy more lines instead.
    const depth = width <= 10 ? LOOKAHEAD_BAND[1] : width <= 20 ? lookahead : LOOKAHEAD_BAND[0];
    return {
      boards,
      thinkMs: Math.min(ms, Math.max(200, thinkMs * 2)),
      lookahead: Math.max(LOOKAHEAD_BAND[0], Math.min(LOOKAHEAD_BAND[1], depth)),
      // Stop once the leading action has held for this many lines. Scaled to the load so a wide
      // board is not called settled on the strength of a few hundred lines.
      settleLines: Math.round(Math.max(400, 900 * load)),
      why: { width, boards: boards.length, alive: [alive1, alive0], load: Number(load.toFixed(2)) },
    };
  }

  async chooseFoe({ thinkMs = THINK_MS, lookahead = PLAY_LOOKAHEAD, pool = PLAY_POOL } = {}) {
    const plan = this.planSearch({ thinkMs, lookahead, pool });
    const result = await this.solver.searchClosed(plan.boards, {
      lookahead: plan.lookahead,
      iterations: 100000000,
      seed: (this.seed ^ ((this.turn + 1) * 0x9e3779b1)) >>> 0,
      deadline: Date.now() + Math.max(200, plan.thinkMs),
      settleLines: plan.settleLines,
    });
    if (result.error || !result.ours?.length) return { joint: [], thinking: { ...result, plan } };
    return { joint: this.readJoint(result.ours[0].raw || []), thinking: { ...result, plan } };
  }

  /**
   * FRISK: its holder knows what the other side is holding, at once.
   *
   * The mechanical half of an information Ability, and in this game it is a real one: the
   * opponent plays against a POOL of rolled versions of the player's team, and `seen` is the
   * only thing that pins a member of it. A Frisk holder on the opponent's side therefore
   * stops it guessing the item and makes it play against the Focus Sash that is really there.
   *
   * `shown` is the same record kept the other way round, for what the player has been shown.
   */
  frisk() {
    const holder = (side) => (this.state.active[side] || [])
      .some((m) => m && !m.out && compact(m.u.mon?.ability || "") === "frisk");
    const reveal = (from, into) => {
      for (const m of this.state.active[from] || []) {
        if (!m || m.out) continue;
        const row = into[m.tag] || (into[m.tag] = { moves: [] });
        row.item = m.u.mon?.item || "";
      }
    };
    // The opponent frisking US fills `seen`; us frisking THEM fills `shown`.
    if (holder(1)) reveal(0, this.seen);
    if (holder(0)) reveal(1, this.shown);
  }

  /** The player's chosen action ids, back into the actions they name. */
  /**
   * The player's chosen ids, as a joint action the turn can be played with.
   *
   * It also has to REFUSE what the game cannot do, because the screen offers each seat its own
   * list and neither list knows what the other chose:
   *   * one Mega Evolution a side. Both seats could be armed, and `applyMegas` then evolved the
   *     first and silently ignored the second;
   *   * one Pokemon cannot be switched into twice. Both seats could name the same one on the
   *     bench, and the engine then switched it in and straight back out again -- a wasted turn
   *     that looked like a bug in the game rather than in the choice.
   * Both are dropped to a plain wait, which is what the engine does with an action it cannot
   * carry out, rather than being silently mangled into something else.
   */
  jointFrom(options, chosen, pivotInto = []) {
    const joint = [];
    const taken = new Set();
    let megaSpent = false;
    options.forEach((slot, position) => {
      if (slot.empty) { joint.push({ position, kind: 0, wait: true }); return; }
      const pick = slot.actions.find((a) => a.id === chosen[position]) || slot.actions[0];
      if (!pick) { joint.push({ position, kind: 0, wait: true }); return; }
      // Two seats cannot bring the same Pokemon in.
      if (pick.into !== null && pick.into !== undefined) {
        if (taken.has(pick.into)) { joint.push({ position, kind: 0, wait: true }); return; }
        taken.add(pick.into);
      }
      const mega = Boolean(pick.mega) && !megaSpent;
      if (mega) megaSpent = true;
      joint.push({
        position, kind: pick.kind, slot: pick.slot, target: pick.target,
        into: pick.into, partner: pick.partner, pr: pick.pr, move: pick.move,
        // The registry ops an EFFECT action runs. They travel with the action because
        // `statusMove` reads them off it rather than looking the move up again.
        ops: pick.ops || null,
        spread: pick.spread, mega,
        // Who comes in after a pivot move, by tag (CHAMPIONS_RULES; `TournamentTest.pivotNow`).
        pivotInto: pick.pivot && Number.isInteger(Number(pivotInto?.[position])) ? Number(pivotInto[position]) : null,
      });
    });
    return joint;
  }

  /** Resolve one turn with both sides' choices, and write down what happened. */
  /**
   * Give this board's Pokemon fresh engine ids.
   *
   * `searchClosed` begins by resetting the engine's caches, which bumps its generation, restarts
   * the unit numbering at zero and empties the damage cache. The search then files thousands of
   * damage numbers under ids 1..N for ITS OWN units -- and the live board, whose units still
   * carry ids from the previous generation, reads those entries for whichever of its Pokemon
   * happens to share a number. Measured before this: the same Rock Slide was 28.9% before the
   * opponent thought and 39.3% after.
   *
   * `prepare` renumbers exactly the units whose generation is stale, continuing from where the
   * search stopped, so nothing collides afterwards.
   */
  renumber() {
    const t = this.solver.t;
    this.syncCounters();
    for (const side of this.state.sides) {
      for (const m of side) {
        if (m.u) t.prepare(m.u);
        if (m.mega) t.prepare(m.mega);
      }
    }
  }

  /** How many of side `s`'s Pokemon have fainted (Last Respects, Supreme Overlord). */
  faintedOn(s) {
    return (this.state.sides[s] || []).filter((m) => m && m.out).length;
  }

  /**
   * THE COUNTS THE ENGINE READS OFF A UNIT (CHAMPIONS_RULES): fainted team-mates and hits
   * taken. Written onto the live units at the turn's edge; a unit whose counts changed takes a
   * new id, so nothing priced under the old counts is read back from the damage cache.
   */
  syncCounters() {
    if (!this.solver.t.championsOn) return;
    const t = this.solver.t;
    for (let s = 0; s < 2; s += 1) {
      const fainted = this.faintedOn(s);
      for (const m of this.state.sides[s] || []) {
        for (const unit of [m.u, m.mega]) {
          if (!unit) continue;
          const hits = m.timesHit || 0;
          if ((unit.faintedAllies || 0) === fainted && (unit.timesHit || 0) === hits) continue;
          unit.faintedAllies = fainted;
          unit.timesHit = hits;
          unit.gen = -1;
          t.prepare(unit);
        }
      }
    }
  }

  resolve(ourJoint, theirJoint) {
    // The opponent has just searched, and a search resets the engine's caches. See `renumber`.
    this.renumber();
    this.turn += 1;
    const before = this.solver.snapshot(this.state);
    const chosen = [
      ...this.solver.describe(ourJoint, this.state, 0),
      ...this.solver.describe(theirJoint, this.state, 1),
    ];
    // Focus Energy and Dragon Cheer: a `crit_stage` op that names a target raises somebody's
    // crit stage for the rest of the battle rather than describing the move's own ratio. Applied
    // here, where the move has just been used, and cleared by `refill` when a Pokemon leaves.
    for (const side of [ourJoint, theirJoint]) {
      const s = side === ourJoint ? 0 : 1;
      for (const action of side || []) {
        if (!action || action.wait || !action.move || action.kind === SWITCH) continue;
        const m = this.state.active[s][action.position];
        if (!m) continue;
        for (const op of this.solver.t.effectsOf(action.move) || []) {
          if (!op || op.op !== "crit_stage" || !op.target) continue;
          const amount = Number(op.target === "ally_side" ? (op.dragon_amount ?? op.amount) : op.amount) || 0;
          if (op.target === "user") m.critStage = (m.critStage || 0) + amount;
          else if (op.target === "ally_side") {
            for (const mate of this.state.active[s]) if (mate) mate.critStage = (mate.critStage || 0) + amount;
          }
        }
      }
    }
    // What each side showed the other this turn. A move is only revealed by being used, which is
    // exactly the information a real opponent gets -- and exactly what a real player gets back.
    const showMoves = (joint, side, into) => {
      for (const action of joint) {
        if (!action || action.wait || !action.move || action.kind === -1) continue;
        const m = this.state.active[side][action.position];
        if (!m) continue;
        const list = (into[m.tag] ||= { moves: [] }).moves;
        if (!list.some((move) => compact(move) === compact(action.move))) list.push(action.move);
      }
    };
    showMoves(ourJoint, 0, this.seen);
    showMoves(theirJoint, 1, this.shown);
    // What each side is carrying into this turn, so an item that is spent during it can be told
    // apart from one that was already gone.
    const heldBefore = this.state.sides.map((list) =>
      new Map(list.map((m) => [m.tag, { sash: m.sash, berry: m.berry, oran: m.oran, cure: m.cure, leppa: m.leppa, rberry: m.rberry, mega: Boolean(m.mega), busted: Boolean(m.busted) }])));
    // Read BEFORE the turn, because this is the only moment it survives: a joint action's
    // `position` means what it says until `applySwitches` moves Pokemon between the field and
    // the bench.
    const declared = [this.declare(ourJoint, 0), this.declare(theirJoint, 1)];
    const events = [];
    const watch = this.watchTurn(events);
    // THE TURN GETS ITS OWN ROLL STREAM. The hit and damage rolls do not come from `this.rng` --
    // they come from `Solver.random` through `t.rollHit` -- and `searchClosed` re-seeds that at
    // the start of every one of the opponent's turns. So a game replayed from its seed, with the
    // same choices, did NOT play out the same way: the rolls depended on how long the opponent
    // had been given to think. Derived from the game's seed and the turn number instead, it is
    // the same every time, and the search's own stream is handed back untouched.
    const borrowed = this.solver.random;
    this.solver.random = randomFrom((this.seed ^ ((this.turn + 1) * 0x85ebca6b)) >>> 0);
    // AND THE REASONS A POKEMON'S HEALTH MOVES AT THE END OF THE TURN, for this one turn only.
    // `chargeWhy` records them at the sites that charge them, which is the only place a Life Orb
    // or a Rocky Helmet exists at all; left on, the opponent's own search would pay for a record
    // of millions of turns nobody reads. Borrowed and given back exactly like the roll stream
    // above, and for the same reason.
    const explaining = this.solver.t.explainResiduals;
    this.solver.t.explainResiduals = true;
    try {
      for (const action of ourJoint || []) {
        const m = action && this.state.active[0][action.position];
        if (!m) continue;
        m.pivotInto = action.pivotInto !== null && action.pivotInto !== undefined
          ? this.state.sides[0].find((x) => x && x.tag === action.pivotInto) || null
          : null;
      }
      this.solver.applyChosenTurn(this.state, ourJoint, theirJoint, this.turn, events);
      if (this.solver.t.championsOn) this.noteFailures(events);
    } finally {
      for (const side of this.state.sides) for (const m of side) if (m) m.pivotInto = null;
      // Whatever happens, the engine goes back exactly as it was found. A turn that left
      // `onHit` wrapped would be a game that quietly stops Stamina working after turn one.
      this.solver.random = borrowed;
      this.solver.t.explainResiduals = explaining;
      watch.release();
    }
    this.settleConditions();
    this.learnFrom(events, heldBefore[0], 0, this.seen);
    this.learnFrom(events, heldBefore[1], 1, this.shown);
    this.frisk();
    // Focus Energy is lost the moment its user leaves the field. Kept on the row, which follows
    // a Pokemon onto the bench, it would still be there when it came back.
    for (let s = 0; s < 2; s += 1) {
      for (const m of this.state.sides[s]) {
        if (m.critStage && !this.state.active[s].includes(m)) m.critStage = 0;
      }
    }
    const record = this.solver.turnRecord(this.turn, chosen, events, before, this.solver.snapshot(this.state));
    // Additive, and last: the four buckets above are built from the same events and the same
    // snapshots they always were.
    record.stream = this.streamFrom({ events, before, declared });
    this.log.push(record);
    return record;
  }

  /**
   * What each of one side's Pokemon declared this turn, by `tag`.
   *
   * A switch is not in here. It is not a move, the stream says it with a `switch` step of its
   * own, and a Pokemon that switched in does not act on the turn it arrives.
   */
  declare(joint, s) {
    const map = new Map();
    for (const action of joint || []) {
      if (!action || action.wait || !action.kind || action.kind === SWITCH) continue;
      const m = this.state.active[s][action.position];
      if (!m) continue;
      // A numeric seat is the only thing that counts as aimed: `action.target >= 0` is true for
      // the `null` a self-aimed action carries, because null coerces to 0 (see `aimedSeat` in
      // builder/solver.js, where the same coercion dropped the action outright). Harmless here
      // -- an out-of-range read gives undefined and the line below turns that into null -- and
      // written out so the next reader does not have to work that out.
      const seat = typeof action.target === "number" && action.target >= 0 ? action.target : -1;
      const aim = seat >= 0 ? this.state.active[1 - s][seat] : null;
      // Whether the move actually strikes something, which the page needs to animate it: a
      // Pokemon using Protect must not charge across the field. It cannot be inferred from the
      // step -- a spread move carries no target either, and an attack stopped by Protect lands
      // no hit to read backwards from -- so it is taken from the engine's own classification.
      // `varPower` is in it because those moves are listed at 0 power and get their power from
      // the board, so `damaging` alone calls Eruption a status move.
      const info = action.move ? this.solver.t.moveInfo(action.move) : null;
      map.set(m.tag, {
        move: action.move || "",
        attack: Boolean(info && (info.damaging || info.varPower)),
        // A spread move has no one target, so the step says none rather than naming whichever
        // of the two or three it happened to resolve against first.
        spread: Boolean(action.spread),
        // A move that shares its hits out has no ONE target either, even though it is not a
        // spread move: Dragon Darts into two foes was declared as a single-target attack, so
        // the page named one of them and lunged at it while both were being hit. `seat < 0` is
        // the test and not `splitsHits` alone, because with one foe left the solver aims the
        // move normally and that one really is its target.
        // KNOWN AND ACCEPTED: this is decided BEFORE the turn resolves, so if a foe Protects
        // and the darts collapse onto the survivor, the caption still reads as shared and the
        // lunge still has no one target. It is cosmetic -- the `hit` steps below say which
        // Pokemon lost how much -- and naming a foe here instead would name one of the two in
        // the genuinely split case, which is the thing this flag exists to stop.
        shared: Boolean(seat < 0 && this.solver.t.splitsHits(info)),
        target: aim ? { side: 1 - s, tag: aim.tag } : null,
      });
    }
    return map;
  }

  /**
   * Watch one turn resolve, and put the engine back exactly as it was found.
   *
   * Four properties of the shared TournamentTest are decorated for the length of ONE
   * synchronous turn. Nothing is replaced: every one of them calls through to what was there,
   * with the same arguments, and returns what it returned.
   *
   *   * `deal` is the one place every hit in the game passes through, so it is where a hit can
   *     be SEEN and attributed. The hit object itself comes out of a cache keyed on ids and
   *     knows neither attacker nor target; `deal` is handed both. It also knows the three ways
   *     a hit comes to nothing that nothing else records at all -- a Protect, a target already
   *     down, a move that does nothing to it -- because it turns them away at the door and says
   *     so only by returning false. A move stopped by Protect pushes NO event anywhere, which
   *     is why the attack a Protect stopped could not be animated before this.
   *   * `rollHit` is the Solver's roll-to-hit, and the only place a miss can be seen: a hit that
   *     does not land never reaches the damage. Called exactly once, because rolling it twice
   *     would take two numbers out of the game's own random stream.
   *   * `enter` is observed, and given somewhere to put its events: `refill` calls it with no
   *     array at all, so a replacement arriving -- and its Intimidate -- was invisible.
   *   * `refill` marks the boundary between "all HP settled" and "replacements arrive", which is
   *     where the end-of-turn chip belongs.
   *
   * `onHit` IS NOT TOUCHED. It is the Solver's own and it is Stamina, and a game that quietly
   * dropped it would stop Archaludon's Defense going up for the rest of the game with nothing
   * looking wrong about any single turn. `deal`'s own return value says whether a hit landed and
   * its target says what it took, so there was nothing left for `onHit` to add.
   *
   * `deal`, `enter` and `refill` are prototype methods rather than designed seams, so the
   * restore DELETES the shadow it put on the instance; `rollHit` is a property the Solver's own
   * constructor set, so that one is assigned back. Getting the two the wrong way round would
   * leave a game either without its damage rolls or with a decoration on the class.
   */
  watchTurn(events) {
    const t = this.solver.t;
    // The decorated functions are called with `this` bound to the TournamentTest, so the game
    // itself is captured by name here -- the critical-hit roll belongs to the game (it is the
    // game's seeded RNG that decides it), not to the engine it is decorating.
    const game = this;
    const watch = { last: null };
    const undo = [];
    const decorate = (name, make) => {
      const own = Object.prototype.hasOwnProperty.call(t, name);
      const was = t[name];
      t[name] = make(was);
      undo.push(() => { if (own) t[name] = was; else delete t[name]; });
    };

    // Every `deal` is preceded by the `hitOn` that produced its hit, at every call site. The
    // arguments are kept so the same hit can be asked for again, priced as a critical one --
    // `deal` itself is handed the finished number and has no idea what produced it.
    let lastAsked = null;
    let rawHitOn = null;
    let rawDart = null;
    decorate("hitOn", (was) => {
      rawHitOn = was;
      return function hitOn(...args) {
        const hit = was.apply(this, args);
        lastAsked = { args, hit, halved: false };
        return hit;
      };
    });

    // A split move (Dragon Darts) halves the hit `hitOn` returned, and `dart` returns a COPY --
    // so the identity check below stopped matching and every critical dart was silently dropped
    // back to its ordinary damage. The record follows the copy, and remembers that it was
    // halved so the re-priced critical hit can be halved the same way: `rawHitOn` prices BOTH
    // darts into one target, so re-pricing without halving would make a critical dart land at
    // full two-dart strength, which is further wrong than dropping the crit was.
    decorate("dart", (was) => {
      rawDart = was;
      return function dart(hit) {
        const half = was.call(this, hit);
        if (lastAsked && lastAsked.hit === hit && half !== hit) {
          lastAsked = { args: lastAsked.args, hit: half, halved: true };
        }
        return half;
      };
    });

    decorate("deal", (was) => function deal(...args) {
      const target = args[1];
      let hit = args[2];
      // A critical hit. Rolled only when the hit is actually going to land -- a Protected or
      // already-fainted target is turned away below without the roll being spent, so the game's
      // random stream does not depend on how many hits were refused.
      let crit = false;
      const info = args[0]?.u?.moves?.[hit?.slot];
      const landing = target && !target.out && !target.guard && hit && hit.frac > 0;
      if (landing && info && game.rollCrit(args[0], target, info)) {
        // Priced AGAIN as a critical hit rather than multiplied: a crit also ignores a Reflect
        // and the defender's Defense boosts, which a multiplier cannot express. `lastAsked` is
        // checked by identity -- if the hit did not come from the call we recorded, we do not
        // know how to re-price it and the crit is dropped rather than guessed.
        if (lastAsked && lastAsked.hit === hit && rawHitOn) {
          const full = rawHitOn.apply(this, [...lastAsked.args.slice(0, 6), true]);
          const priced = lastAsked.halved && full && rawDart ? rawDart.call(this, full) : full;
          if (priced && priced.frac > 0) {
            crit = true;
            hit = priced;
            args[2] = priced;
          }
        }
      }
      // Pushed BEFORE the engine looks at it, so the step sits in the array exactly where the
      // hit happened -- before the knockout event that may follow it, and before the next
      // Pokemon acts. What it did is written into this same object on the way back out.
      const step = {
        kind: ATTEMPT,
        att: args[0],
        target,
        from: target ? target.hp : 0,
        // Why nothing will happen, if nothing will: `deal`'s own door, asked in `deal`'s own
        // order, while the answers are still true. "" means the hit goes through to the roll.
        refused: !target ? "gone" : target.out ? "gone" : target.guard ? "guarded"
          // Part-way through Fly, Dig, Dive, Bounce or Phantom Force: it is not there to be
          // hit, which is a different sentence from "it had no effect on it".
          : target.hidden ? "away"
          // Inside Dondozo's mouth (TOURNAMENT_COMMANDER): `deal` turns it away by the same door.
          // `this` is the TournamentTest here -- this wrapper replaces its `deal` -- so the rule
          // is read off it directly. `this.solver` does not exist on it and threw on the first
          // spread move that reached a commanding Tatsugiri, which is how the browser found it.
          : target.commanding && this.commanderOn ? "commanding"
          : !hit || hit.frac <= 0 ? "nothing" : "",
        roll: undefined,
        crit,
        landed: false,
        to: target ? target.hp : 0,
      };
      watch.last = step;
      events.push(step);
      const landed = was.apply(this, args);
      if (target && landed === "sub") {
        // INTO A SUBSTITUTE (CHAMPIONS_RULES): the move landed, on the substitute. No hit on
        // the Pokemon -- its bar does not move -- and the `subhit` or `subbroke` event the
        // engine pushed next says it.
        step.landed = false;
        step.refused = "substitute";
        step.to = target.hp;
        return landed;
      }
      if (target) {
        step.landed = Boolean(landed);
        step.to = target.hp;
        // A HIT TAKEN, for Rage Fist (CHAMPIONS_RULES): any damage from a move.
        if (this.championsOn && target.hp < step.from) target.timesHit = (target.timesHit || 0) + 1;
        // TAKEN IN BY AN ABILITY (CHAMPIONS_RULES): its own line says so, not "had no effect".
        if (target.absorbedNow) {
          step.refused = "absorbed";
          target.absorbedNow = false;
        }
      }
      return landed;
    });

    // A CONDITION IS ROLLED, ONCE, AND THEN IT IS A FACT. `applyStatus` is called first and does
    // all the work that is not the chance -- the move's word to a slot, the Ability immunities,
    // the "already has one" check -- and returns how much room it took. That number IS the
    // chance this turn, so it is what gets rolled; on a miss the room is handed straight back.
    // THE ROLL AN EFFECT MOVE USES. `runEffectOps` has no randomness of its own -- it lives in
    // the engine, which prices rather than rolls -- so a played turn lends it this one and takes
    // it back in `release`, exactly as it does with the decorated methods.
    const hadRoll = Object.prototype.hasOwnProperty.call(t, "effectRoll");
    const wasRoll = t.effectRoll;
    t.effectRoll = () => game.rng();
    undo.push(() => { if (hadRoll) t.effectRoll = wasRoll; else delete t.effectRoll; });

    // `source` is passed STRAIGHT THROUGH, and the signature says so. The engine's own
    // `applyStatus` grew a fourth argument for Corrosion and Synchronize
    // (TOURNAMENT_ABILITY_OPS); a three-argument decorator here would have swallowed it and
    // those two Abilities would have worked everywhere EXCEPT in a played game -- which is
    // the one place they are for.
    decorate("applyStatus", (was) => function applyStatus(target, status, chance, source = null) {
      // ONE CONDITION AT A TIME, and a Pokemon that has one cannot take another.
      //
      // `statusFree` cannot be asked this, because the expectation layer WEARS A SLEEP OFF by
      // decaying it -- `endOfTurn` does `st.slp *= 0.5` -- so a Pokemon this game pinned asleep
      // reads as half free the next turn. That leftover room was being rolled as the chance a
      // new status lands: a Thunder Wave on a sleeping Pokemon succeeded about half the time,
      // wiped the sleep, and handed the opponent back the turns it was going to lose.
      if (target?.st && Object.keys(target.st).some((key) => (target.st[key] || 0) >= 1)) return 0;
      const field = STATUS_SLOT[String(status || "").toLowerCase()] || "";
      // A CURE BERRY ANSWERS THE CONDITION THAT LANDED, NOT ITS CHANCE. The engine spends a Lum
      // Berry in proportion to the chance (the right expectation for a search), and here that
      // ate three quarters of it on every Sleep Powder -- before the roll -- so the move read
      // "failed" on every seed, a phantom quarter of the berry stayed in hand, and a Sleep
      // Powder that should have missed one time in four never did. Kept from the engine while
      // it prices the chance, and spent below on the roll that lands.
      const berry = target?.cure || 0;
      const curable = Boolean(field) && berry > 0 && Boolean(this.berryOn)
        && (target.k?.cures || []).includes(field);
      const unitBefore = target?.u;
      const kitBefore = target?.k;
      if (curable) target.cure = 0;
      let room;
      try {
        room = was.call(this, target, status, chance, source);
      } finally {
        if (curable) target.cure = berry;
      }
      if (!(room > 0) || !target || !target.st) return room;
      if (!field) return room;
      if (game.rng() >= room) {
        // It did not happen. Give the room back so nothing downstream prices a chance that was
        // already resolved.
        target.st[field] = Math.max(0, (target.st[field] || 0) - room);
        // ...and say it MISSED, where the caller asks (`TournamentTest.rolledMiss`).
        this.statusRollMissed = target;
        return 0;
      }
      for (const key of Object.keys(target.st)) target.st[key] = 0;
      target.st[field] = 1;
      // NO BOOLEAN IS SET BESIDE IT. `m.burn` and `m.sleep` are the representation the engine
      // uses with the effects registry OFF, and writing both counts the condition twice: a burn
      // chipped a sixteenth for `st.brn` and another sixteenth for `m.burn`, so a burned Pokemon
      // lost an eighth a turn, and `statusFree` went negative. The slot is the whole of it --
      // `speed()`, the end-of-turn chip, the burn's halving of a physical attack and the damage
      // cache's `conditionOf` all read it, and at 1 every one of them prices a fact.
      // A new bad poison has not ticked yet: 1/16 at the end of this turn (CHAMPIONS_RULES).
      if (field === "tox") target.toxTurns = this.championsOn ? 0 : Math.max(1, target.toxTurns || 1);
      // HOW LONG A SLEEP LASTS. Pokemon Champions: one try lost a third of the time, two
      // otherwise (champions-rules.js), rolled once here. Without the rule, the fixed two.
      if (field === "slp") {
        target.idle = Math.max(target.idle || 0,
          this.championsOn ? sleepTriesRolled(() => game.rng()) : SOLVER_SLEEP_TURNS);
      }
      // A NEW FREEZE STARTS ITS TRIES FROM ONE. A freeze can end by a Fire move or Scald as
      // well as by a try, and none of those know about the count.
      if (field === "frz") target.frzTries = 0;
      if (curable) {
        // It landed, and the berry takes it straight off again -- all of it, and the berry with
        // it. The status twin the engine may have handed the damage side goes back too.
        target.st[field] = 0;
        if (field === "slp") target.idle = 0;
        if (field === "frz") target.frzTries = 0;
        if (field === "tox") target.toxTurns = 0;
        target.cure = 0;
        if (target.u !== unitBefore && unitBefore) { target.u = unitBefore; target.k = kitBefore; }
        // Named BEFORE it is spent: under CHAMPIONS_RULES `itemSpent` takes it off the unit.
        const berryName = target.u?.mon?.item || "Lum Berry";
        this.itemSpent(target);
        events.push({ kind: STATUS, mon: target, field, cured: berryName });
        return room;
      }
      // NOW IT IS A FACT, so the damage side is told (CHAMPIONS_RULES): Guts, Facade, Toxic
      // Boost and Flare Boost read the condition off the Pokemon, and `applyStatus` asked
      // with the CHANCE -- 0.85 for a Will-O-Wisp -- so a burned Facade was halved, not doubled.
      if (this.championsOn) this.tellTheDamageSide(target, field);
      events.push({ kind: STATUS, mon: target, field });
      return room;
    });

    // EVERY STAGE THAT MOVES, AT THE MOMENT IT MOVES (CHAMPIONS_RULES). Only Intimidate, an
    // entry boost and a White Herb carried their stages, so a Fire Lash's Defense drop, a Swords
    // Dance, a Close Combat's own drops and a Defiant answer moved the chips only when the turn
    // was over -- and the log named few of them. `acting` is whoever's move it is, so the stream
    // can put the stage after that move's own line; outside a move (a Speed Boost at the end of
    // the turn, a Sticky Web on entry) it is the Pokemon itself.
    let acting = null;
    if (t.championsOn) {
      const hadHook = Object.prototype.hasOwnProperty.call(t, "onStage");
      const wasHook = t.onStage;
      t.onStage = (unit, stat, from, to, cause) => {
        const who = acting || unit;
        events.push({
          kind: STAGED, actor: who.u, s: who.s, by: acting, mon: unit, cause: cause || "",
          stages: [{ s: unit.s, tag: unit.tag, moved: [{ stat, by: to - from, to, cause: cause || "" }] }],
        });
      };
      undo.push(() => { if (hadHook) t.onStage = wasHook; else delete t.onStage; });
      // The live counts for a hit priced in this turn (`calc`'s `liveCounts`).
      const hadCounts = Object.prototype.hasOwnProperty.call(t, "liveCounts");
      const wasCounts = t.liveCounts;
      t.liveCounts = (unit) => {
        for (let s = 0; s < 2; s += 1) {
          const m = game.state.sides[s].find((x) => x && (x.u === unit || x.mega === unit));
          if (m) return { fainted: game.faintedOn(s), hits: m.timesHit || 0, failed: Boolean(m.failedLast) };
        }
        return null;
      };
      undo.push(() => { if (hadCounts) t.liveCounts = wasCounts; else delete t.liveCounts; });
      // An Encore that lands before its target moved (`plannedTurn`): the target's action
      // becomes the move it must repeat, at a target drawn as the game draws one -- any of the
      // ones the search would offer for that move -- and keeps its place in the order.
      const hadEncore = Object.prototype.hasOwnProperty.call(t, "encoreOverride");
      const wasEncore = t.encoreOverride;
      t.encoreOverride = (m, a) => {
        const position = (game.state.active[m.s] || []).indexOf(m);
        if (position < 0) return false;
        const list = game.solver.slotCandidates(game.state, m.s, position, { cap: 0 })
          .filter((c) => c && !c.wait && !c.mega && c.move === m.encoreMove);
        if (!list.length) return false;
        const chosen = list[Math.min(list.length - 1, Math.floor(game.rng() * list.length))];
        const [entry] = game.solver.planFor(game.state, [{ ...chosen, position }], m.s);
        if (!entry) return false;
        delete a.ops;
        delete a.partner;
        Object.assign(a, { kind: entry.kind, slot: entry.slot, move: entry.move, target: entry.target, hit: entry.hit, value: entry.value },
          entry.ops ? { ops: entry.ops } : {}, entry.partner ? { partner: entry.partner } : {});
        return true;
      };
      undo.push(() => { if (hadEncore) t.encoreOverride = wasEncore; else delete t.encoreOverride; });
      const during = (name) => decorate(name, (was) => function during(first, ...rest) {
        const before = acting;
        acting = (name === "statusMove" ? first?.m : first) || before;
        try { return was.call(this, first, ...rest); } finally { acting = before; }
      });
      during("statusMove");
      during("attack");
    }

    decorate("rollHit", (was) => function rollHit(...args) {
      const roll = was.apply(this, args);
      if (watch.last) watch.last.roll = roll;
      return roll;
    });

    decorate("enter", (was) => function enter(m, active, board, evs) {
      events.push({ kind: ENTERED, mon: m });
      // A caller that brought its own array keeps it, so nothing it does is changed; one that
      // brought none -- `refill` -- gets ours, which it cannot tell apart from a real one.
      return was.call(this, m, active, board, evs === null || evs === undefined ? events : evs);
    });

    decorate("refill", (was) => function refill(...args) {
      events.push({ kind: SETTLED });
      // THE PLAYER CHOOSES WHO COMES IN, when there is anything to choose. `refill` takes the
      // next one off the bench, so the order a team was typed in decided it. Held here and
      // run once the choice is made -- the WHOLE step, both sides together, because seat
      // rule 1 says everyone replaced this turn is on the field before any of them triggers.
      // Filling only the opponent first would send its Intimidate at an empty seat.
      if (game.replacementNeeded()) {
        // The ARGUMENTS travel with it, so the call that eventually runs is the same call.
        // `refill` is handed `state.sides` itself now, so `chooseReplacement` reorders that --
        // it was once handed a filtered copy built before the hold, and reordering `state.sides`
        // then reached nothing at all. Measured: choosing Incineroar brought Garchomp in.
        game.heldRefill = { args, run: () => was.apply(this, args) };
        return undefined;
      }
      return was.apply(this, args);
    });

    return { release: () => { for (const back of [...undo].reverse()) back(); } };
  }

  /**
   * The Pokemon an event names, as a row of the board.
   *
   * An event carries the unit (`m.u`), which is what the damage calculator reads, and the stream
   * needs the row, which is what has a `tag`. The standing one is preferred because two rows of
   * one side share a cached unit when their sets are identical -- the same species with the same
   * item, Ability, Nature, points and moves, which the format's own clauses rule out, but the
   * preference costs nothing.
   */
  monFor(unit, side) {
    if (!unit) return null;
    const rows = this.state.sides[side] || [];
    const standing = this.state.active[side] || [];
    return rows.find((m) => m.u === unit && standing.includes(m)) || rows.find((m) => m.u === unit)
      // A UNIT REBUILT SINCE the event was written. `setItem` hands a Pokemon a new unit when its
      // White Herb or seed is used (and `typedUnit`, `stanceUnit` for a Soak or a stance), and
      // the rebuilt unit's key extends the old one's -- so an event that named the Pokemon before
      // the rebuild still finds it, rather than losing its move or its hit from the stream.
      || (unit.key ? rows.find((m) => m.u?.key && m.u.key.startsWith(`${unit.key}|`)) : null)
      || null;
  }

  /**
   * One turn as an ordered list of steps: one walk, over one array, in order.
   *
   * `before` is the HP snapshot the turn started from and `declared` what each side chose. The
   * opening has neither. Switches are NOT derived from the board here -- they are events; see
   * the note on them below.
   */
  streamFrom({ events, before, declared = [null, null] }) {
    const steps = [];
    const moved = new Set();
    const gone = new Set();
    const arrived = new Set();
    const replaced = new Map();
    // What the stream has last SAID about each Pokemon's HP, which is what the next step has to
    // carry on from if the page is to animate one bar moving rather than a set of numbers.
    const hp = new Map();
    for (let s = 0; s < 2; s += 1) {
      for (const row of (before && before[s]) || []) {
        hp.set(seatKey(s, row.tag), row.hp);
        // Whoever was already down before this turn started. Without this the end-of-turn pass
        // knocked out every Pokemon that had EVER gone down, once more every turn, because
        // being out is a lasting fact about a board and going down is an event.
        if (row.out) gone.add(seatKey(s, row.tag));
      }
    }

    // THE CHOSEN SWITCHES, first, because `applySwitches` is the first thing a turn does.
    //
    // Taken from the engine's own `switchout` events. This used to be WORKED OUT afterwards from
    // the `ix` each row ended the turn with -- the arriver being whichever of a swapped pair came
    // out with the lower index -- and that derivation cannot be made to work, for two reasons
    // that each produced a wrong line in a real game:
    //
    //   * two switches on one side in one turn swap two pairs of indices at once, and the
    //     `find` for "who ended up where the arriver was" then lands on the OTHER switch's
    //     arriver. One step named the wrong Pokemon as the one that had left;
    //   * a bail-out (Emergency Exit) and a pivot move move a Pokemon off the field at the END
    //     of the turn, inside `refill`, and swap `ix` in exactly the same way. Read off the
    //     board there is nothing to tell the two apart, so those were announced at the TOP of
    //     the turn as well -- which is how a log came to read "Golisopod went back, and out came
    //     Rillaboom" and then show Golisopod taking both of that turn's Rock Slides.
    //
    // Events are still only emitted for switches that HAPPENED: `applySwitches` refuses what the
    // board cannot do, and pushes nothing when it does. The late ones are handled in the walk
    // below, where they belong.
    for (const event of events || []) {
      if (!event || event.kind !== "switchout") continue;
      steps.push({ kind: "switch", side: event.s, outTag: event.outTag, inTag: event.inTag });
      arrived.add(seatKey(event.s, event.inTag));
      replaced.set(seatKey(event.s, event.outTag), event.inTag);
    }

    const faint = (m) => {
      if (!m || gone.has(seatKey(m.s, m.tag))) return;
      gone.add(seatKey(m.s, m.tag));
      steps.push({ kind: "faint", side: m.s, tag: m.tag });
    };

    /** The move a Pokemon chose this turn, for the lines that name it. */
    const moveNameOf = (m) => (m && declared[m.s] ? declared[m.s].get(m.tag)?.move || "its attack" : "its attack");

    /**
     * "X used Y", once per Pokemon per turn, the first time that Pokemon is seen doing anything.
     *
     * `aim` is where the move actually went, which is the truth and not always what was aimed
     * at: a target that switched out is replaced before the move resolves, and a redirector
     * takes it instead. Without one, the declared target is carried through this turn's switches
     * so the step names whoever is standing in that seat now rather than a Pokemon on the bench.
     */
    const ensureMove = (m, aim = null) => {
      if (!m || moved.has(seatKey(m.s, m.tag))) return;
      const decl = declared[m.s] ? declared[m.s].get(m.tag) : null;
      moved.add(seatKey(m.s, m.tag));
      if (!decl || !decl.move) return;
      let target = decl.spread || decl.shared ? null : aim || decl.target;
      if (target && !aim && replaced.has(seatKey(target.side, target.tag))) {
        target = { side: target.side, tag: replaced.get(seatKey(target.side, target.tag)) };
      }
      steps.push({
        kind: "move",
        side: m.s,
        tag: m.tag,
        move: decl.move,
        attack: Boolean(decl.attack),
        targetSide: target ? target.side : null,
        targetTag: target ? target.tag : null,
      });
    };

    /**
     * The end of the turn, for everybody.
     *
     * The engine events a chip only when it KNOCKS OUT, and `Solver.residual` does not event
     * even that, so what the conditions took and what Leftovers gave back is read as the
     * difference between the last thing the stream said about a Pokemon and where the turn
     * actually left it. Run at the one moment that is true for everyone: `refill`, which is
     * after every drop of HP has been settled and before the first replacement arrives.
     */
    // Steps waiting for the action that caused them to be announced first. See the STATUS
    // branch above; flushed by `release` after any event that pushes a step of its own.
    const pending = [];
    // Each remembers how long the list was when it was held, so it waits for a step of its own
    // action to be pushed and no longer.
    const release = () => {
      while (pending.length && pending[0].at < steps.length) {
        const { step } = pending.shift();
        steps.push(step);
      }
    };
    const releaseAll = () => { while (pending.length) steps.push(pending.shift().step); };

    /**
     * WHY a Pokemon's health moved at the end of the turn -- THE FALLBACK.
     *
     * This used to be the whole answer: `endOfTurn` settled everything owed into one number and
     * kept none of the reasons, so the questions it had asked were asked again here, against the
     * same board. That cannot be made to work and a player found both halves of why:
     *
     *   * HALF THE REASONS ARE NOT ON A BOARD. A Life Orb and a Rocky Helmet are carried by a
     *     Pokemon, not set on a field, so a Gholdengo paying its Life Orb and a Sneasler killed
     *     by a Rocky Helmet both came out as the bare "was worn down" over an empty field --
     *     "there was no field condition at all", which was exactly right;
     *   * ONE NUMBER CAN HAVE SEVERAL REASONS. The order below is a priority list, so a Pokemon
     *     with Leftovers and a burn was announced as a burn whichever way its health went.
     *
     * The engine records them now, at the sites that charge them (`TournamentTest.chargeWhy`),
     * and `whyOf` below reads them. This is what is left: a board whose turn was settled with
     * the recording off, which is every board the search ever built.
     */
    const causeOf = (m) => {
      const st = m.st || {};
      if ((st.brn || 0) >= 1) return "burn";
      if ((st.tox || 0) >= 1) return "tox";
      if ((st.psn || 0) >= 1) return "psn";
      const field = this.state.board;
      if (m.k?.chippedBy && field.w === m.k.chippedBy) return WEATHERS[field.w] || "";
      if (field.t === TERRAINS.indexOf("Grassy") && m.u?.grounded) return "grassy";
      if (m.k?.leftovers) return "leftovers";
      // V580: both halves here too. This is the fallback for a board settled with the
      // recording off, so leaving the Sludge out would send a real health move to the bare
      // "was worn down" -- V578 measured that exact silence over a bar going UP.
      if (m.k?.sludgeHeals) return "sludgeheal";
      if (m.k?.sludgeHurts) return "blacksludge";
      return "";
    };

    /**
     * EVERY reason the engine recorded, biggest first.
     *
     * `[{cause, amount}]` with the amounts signed as `resid` is -- positive took health, negative
     * gave it back -- so the sentence can name all of them and the animation can still pick one
     * word out of `cause` for its chip or its mend. Same-cause entries are merged because a
     * condition can be charged from two places in one turn (a burn from the status slot and a
     * burn the board arrived with are both "burn", and `baked` is what keeps only one of them
     * firing).
     */
    const whyOf = (m, fallback = "") => {
      const totals = new Map();
      for (const one of m?.paid || []) {
        const amount = Number(one?.amount) || 0;
        if (!one?.cause || !amount) continue;
        totals.set(one.cause, (totals.get(one.cause) || 0) + amount);
      }
      const causes = [...totals.entries()]
        .filter(([, amount]) => Math.abs(amount) > 1e-9)
        .map(([cause, amount]) => ({ cause, amount }))
        .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
      if (causes.length) return { cause: causes[0].cause, causes };
      // Nothing recorded. The board is all there is, which is where this started.
      return { cause: fallback || causeOf(m), causes: [] };
    };

    let settled = false;
    const settle = () => {
      settled = true;
      // EVERYTHING HELD COMES OUT FIRST. A condition from a move's secondary has no event of
      // its own to release it -- `secondaries` calls `applyStatus` and pushes nothing -- so a
      // burn from the turn's LAST attack stayed held, and the end-of-turn chip was drawn before
      // the line saying it had been burned. The end of the turn is the last moment at which
      // "after the thing that caused it" still means anything.
      releaseAll();
      for (let s = 0; s < 2; s += 1) {
        for (const m of this.state.sides[s]) {
          const key = seatKey(s, m.tag);
          if (!hp.has(key)) continue;
          const now = percent(m.hp);
          if (now !== hp.get(key)) {
            const why = whyOf(m);
            steps.push({ kind: "residual", side: s, tag: m.tag, from: hp.get(key), to: now, ...why });
            hp.set(key, now);
          }
          // SPENT, whether it was read or not. `endOfTurn` hands the record over for the Pokemon
          // on the FIELD, and only those; a bench Pokemon can still be charged -- an op aimed at
          // the `party` heals one -- and would otherwise carry that reason until the turn it came
          // in and have it read against the wrong turn. This walk is the one place that sees both
          // sides whole, so it is where the record ends.
          m.paid = null;
          m.why = null;
          if (m.out) faint(m);
        }
      }
    };

    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      // A held status goes out as soon as the action that caused it has said anything of its
      // own. `release` is called before each event rather than after, so the step that triggers
      // it -- the "X used Y" or the note -- is already on the list.
      release();
      if (event.kind === ATTEMPT) {
        const target = event.target;
        if (!target) continue;
        const who = { side: target.s, tag: target.tag };
        ensureMove(event.att, who);
        const move = moveNameOf(event.att);
        if (event.landed) {
          // `deal` returns true for a knockout as well, and leaves the target on 0. The faint
          // step comes from the knockout event in the next slot of this array.
          const to = percent(event.to);
          steps.push({ kind: "hit", ...who, from: percent(event.from), to, crit: Boolean(event.crit) });
          hp.set(seatKey(target.s, target.tag), to);
        } else if (event.refused === "guarded") {
          // Nothing anywhere records this. `deal` turns a hit away for a Protect without a word,
          // so the attack a Protect stopped was simply missing from the turn.
          steps.push({ kind: "note", ...who, text: `${this.solver.label(target.u)} blocked ${move}` });
        } else if (event.refused === "away") {
          steps.push({ kind: "note", ...who, text: `${this.solver.label(target.u)} is out of reach` });
        } else if (event.refused === "commanding") {
          steps.push({ kind: "note", ...who, text: `${this.solver.label(target.u)} is inside Dondozo's mouth and cannot be hit` });
        } else if (event.refused === "nothing") {
          steps.push({ kind: "note", ...who, text: `${move} had no effect on ${this.solver.label(target.u)}` });
        } else if (!event.refused && event.roll !== undefined && event.roll <= 0) {
          // The roll to hit came up short. `odds` is the move's accuracy folded with its
          // cooldown, so this is "it did not happen" rather than strictly "it missed".
          steps.push({ kind: "miss", ...who });
        }
        continue;
      }
      // A STATUS MOVE THAT MISSED. `runEffectOps` rolls the move's accuracy once for the whole
      // move, and a miss has to be shown -- it is the same thing a missed attack is, and
      // without a step for it the move simply did nothing on screen with nothing said.
      if (event.kind === "missed") {
        const actor = this.monFor(event.actor, event.s);
        const victim = event.target ? this.monFor(event.target, 1 - event.s) : null;
        if (actor) ensureMove(actor);
        // Keyed on whoever it missed, exactly as the attack path keys it: `sentenceFor` reads
        // the step's side and tag to say "It missed X". A move aimed at its own user that
        // missed has nobody to name, so it is keyed on the user.
        const at = victim || actor;
        if (at) steps.push({ kind: "miss", side: at.s, tag: at.tag });
        continue;
      }
      if (event.kind === STATUS) {
        // HELD, not pushed. A status move deals no damage, so nothing has triggered the "X used
        // Y" step yet -- `ensureMove` is lazy and fires on a consequence. Pushing here put the
        // sleep on screen before the Sleep Powder that caused it. It goes out as soon as
        // anything else about this action does.
        if (event.mon) {
          pending.push({
            at: steps.length,
            step: { kind: "status", side: event.mon.s, tag: event.mon.tag, condition: event.field },
          });
          // ...and the berry that took it straight off again, right behind it.
          if (event.cured) {
            const text = this.noteFor({ kind: "item", actor: event.mon.u, what: "cure", item: event.cured, field: event.field });
            if (text) pending.push({ at: steps.length, step: { kind: "note", text, side: event.mon.s, tag: event.mon.tag } });
          }
        }
        continue;
      }
      // A BAIL-OUT or a PIVOT, in its place: the leaver is alive and has gone to the bench, so
      // this is a switch and not a knockout's replacement. Pushed here, which is after the moves
      // and the end-of-turn chip -- where it happened -- and `arrived` is marked so the ENTERED
      // event that follows does not also announce the arriver as a fresh send.
      if (event.kind === "bailout" || event.kind === "pivotout") {
        steps.push({ kind: "switch", side: event.s, outTag: event.outTag, inTag: event.inTag,
                     why: event.kind, ability: event.ability || "" });
        arrived.add(seatKey(event.s, event.inTag));
        continue;
      }
      if (event.kind === ENTERED) {
        const m = event.mon;
        // A Pokemon that switched in already has a step that says where it came from. One that
        // did not is a replacement for something that went down, or a lead.
        if (m && !arrived.has(seatKey(m.s, m.tag))) {
          steps.push({ kind: "send", side: m.s, tag: m.tag });
          // Said once. The opening announces every lead before any of them acts, and the
          // `enter` each one then goes through marks it again.
          arrived.add(seatKey(m.s, m.tag));
        }
        continue;
      }
      if (event.kind === SETTLED) {
        settle();
        continue;
      }
      if (event.kind === "ko" || event.kind === "partnerko") {
        const was = events[i - 1];
        // The hit that did it is the step immediately before, which names the row rather than
        // the unit; the lookup is only there for a knockout that arrives another way.
        const victim = was && was.kind === ATTEMPT && was.target.u === event.target
          ? was.target
          : this.monFor(event.target, event.kind === "partnerko" ? event.s : 1 - event.s);
        ensureMove(this.monFor(event.actor, event.s));
        if (victim) hp.set(seatKey(victim.s, victim.tag), 0);
        faint(victim);
        continue;
      }
      // A SUBSTITUTE is paid for at once (CHAMPIONS_RULES): the move's line, then the bar.
      if (event.kind === "substitute") {
        const m = this.monFor(event.actor, event.s);
        ensureMove(m);
        if (m) {
          const key = seatKey(m.s, m.tag);
          const to = percent(event.to);
          const from = hp.has(key) ? hp.get(key) : percent(event.from);
          steps.push({ kind: "residual", side: m.s, tag: m.tag, from, to, cause: "substitute", causes: [] });
          hp.set(key, to);
        }
        continue;
      }
      // EXPLOSION, MEMENTO (CHAMPIONS_RULES): the user faints, before the Pokemon it took down
      // (the engine puts this event in front of their knockouts).
      if (event.kind === "selfko") {
        const m = this.monFor(event.actor, event.s);
        ensureMove(m);
        if (m) hp.set(seatKey(m.s, m.tag), 0);
        faint(m);
        continue;
      }
      // A PERISH COUNT (CHAMPIONS_RULES): said every turn, and at 0 its Pokemon faints.
      if (event.kind === "perish") {
        const m = this.monFor(event.actor, event.s);
        const text = this.noteFor(event);
        if (text) steps.push(m ? { kind: "note", text, side: m.s, tag: m.tag } : { kind: "note", text });
        if (m && !(Number(event.value) > 0)) {
          hp.set(seatKey(m.s, m.tag), 0);
          faint(m);
        }
        continue;
      }
      if (event.kind === "recoil" || event.kind === "residual" || event.kind === "burnout") {
        const victim = this.monFor(event.actor, event.s);
        if (victim) {
          const key = seatKey(victim.s, victim.tag);
          // NAMED, like any other residual. A Pokemon knocked out at the end of a turn is the one
          // case where the player most needs the reason and the one that said least: this step
          // carried no cause at all, so losing a Sneasler to a Rocky Helmet read "Sneasler was
          // worn down" and then "Sneasler fainted". The fallback is for `burnout` -- the burn the
          // board arrived with -- so that it still names itself on a board settled with the
          // recording off, which is every board the search builds.
          const why = whyOf(victim, event.kind === "burnout" ? "burn" : "");
          if (hp.get(key) > 0) {
            steps.push({ kind: "residual", side: victim.s, tag: victim.tag, from: hp.get(key), to: 0, ...why });
          }
          hp.set(key, 0);
        }
        faint(victim);
        continue;
      }
      // CONTACT DAMAGE, PAID AT THE HIT (CHAMPIONS_RULES): a residual-style step said there
      // and then, and a faint if it was the last of the attacker's health.
      if (event.kind === "contacthurt" || event.kind === "abilityhp") {
        const victim = this.monFor(event.actor, event.s);
        if (victim) {
          const key = seatKey(victim.s, victim.tag);
          const to = percent(event.to);
          const from = hp.has(key) ? hp.get(key) : percent(event.from);
          steps.push({ kind: "residual", side: victim.s, tag: victim.tag, from, to, cause: event.cause, causes: [] });
          hp.set(key, to);
          if (event.to <= 0) faint(victim);
        }
        continue;
      }
      // DRAWN BY LIGHTNING ROD OR STORM DRAIN: the move is used -- at the holder -- and THEN
      // the Ability takes it, which is the order the game says it in.
      if (event.kind === "drawn") {
        const holder = this.monFor(event.actor, event.s);
        const user = event.user ? this.monFor(event.user, event.userS) : null;
        if (user) ensureMove(user, holder ? { side: holder.s, tag: holder.tag } : null);
        const text = this.noteFor(event);
        if (text) steps.push(holder ? { kind: "note", text, side: holder.s, tag: holder.tag } : { kind: "note", text });
        continue;
      }
      // A STAGE THAT MOVED: after the line of the move that moved it, then the stage itself.
      if (event.kind === STAGED) {
        if (event.by) ensureMove(event.by);
        for (const change of event.stages || []) {
          for (const one of change.moved || []) {
            steps.push({
              kind: "stage", side: change.s, tag: change.tag, stat: String(one.stat || ""),
              by: Number(one.by) || 0, to: Number(one.to) || 0, ...(one.cause ? { cause: one.cause } : {}),
            });
          }
        }
        continue;
      }
      if (event.kind === "protect") {
        const m = this.monFor(event.actor, event.s);
        ensureMove(m);
        if (m) steps.push({ kind: "protect", side: m.s, tag: m.tag });
        continue;
      }
      // A LOST TURN (TOURNAMENT_ACTION_ROLL). Not in ACTING -- it used no move, so no "used X"
      // step -- and it reuses the flinch step because that is already the one that means "this
      // Pokemon did nothing and here is why", animation and all.
      // AN ENCORE CHANGED THE MOVE before its Pokemon acted (CHAMPIONS_RULES): what it will be
      // announced as using is the move it must repeat, at the target the game drew.
      // A SECOND MOVE IN ONE TURN (CHAMPIONS_RULES): Instruct, or the Pokemon's own move after
      // an instructed one. Announced afresh, as the move it now is.
      if (event.kind === "again") {
        const m = this.monFor(event.actor, event.s);
        if (m && declared?.[m.s]) {
          const aim = event.target && event.targetS >= 0 ? this.monFor(event.target, event.targetS) : null;
          const info = this.solver.t.moveInfo(event.move);
          declared[m.s].set(m.tag, {
            move: event.move,
            attack: Boolean(info && (info.damaging || info.varPower)),
            spread: Boolean(event.spread),
            shared: Boolean(!aim && this.solver.t.splitsHits(info)),
            target: aim ? { side: aim.s, tag: aim.tag } : null,
          });
          moved.delete(seatKey(m.s, m.tag));
        }
        continue;
      }
      if (event.kind === "encored") {
        const m = this.monFor(event.actor, event.s);
        if (m && declared?.[m.s]) {
          const aim = event.target ? this.monFor(event.target, 1 - m.s) : null;
          const info = this.solver.t.moveInfo(event.move);
          declared[m.s].set(m.tag, {
            move: event.move,
            attack: Boolean(info && (info.damaging || info.varPower)),
            spread: Boolean(event.spread),
            shared: Boolean(!aim && this.solver.t.splitsHits(info)),
            target: aim ? { side: aim.s, tag: aim.tag } : null,
          });
        }
        continue;
      }
      if (event.kind === "lostturn") {
        const m = this.monFor(event.actor, event.s);
        if (m) {
          steps.push({ kind: "flinch", side: m.s, tag: m.tag,
            text: `${this.solver.label(m.u)} ${LOST_TURN_SAID[event.why] || "could not move!"}` });
        }
        continue;
      }
      // THE TURN AFTER A HYPER BEAM (CHAMPIONS_RULES): the same step, said where its move would
      // have come. Not a `lostturn`: a recharge is not a failed move, so Stomping Tantrum is not
      // doubled by it (`noteFailures`).
      if (event.kind === "recharge") {
        const m = this.monFor(event.actor, event.s);
        if (m) steps.push({ kind: "flinch", side: m.s, tag: m.tag, text: this.noteFor(event) });
        continue;
      }
      if (event.kind === "fakeout") {
        ensureMove(this.monFor(event.actor, event.s));
        // Under CHAMPIONS_RULES the flinch is told at the flinched Pokemon's own turn (a
        // `lostturn` event), and not at all if it fainted first.
        if (this.solver.t.championsOn) continue;
        // The one flinch this model has as a fact rather than a share of an action. The hit is
        // the step before this: `deal` runs before the flinch is set.
        const victim = this.monFor(event.target, 1 - event.s);
        if (victim) steps.push({ kind: "flinch", side: victim.s, tag: victim.tag });
        continue;
      }
      // A Mega Evolution gets a step of its own as well as its line, because the sprite has to
      // change on screen at that moment rather than when the turn is over.
      //
      // NOT by `monFor(event.actor)`: the event's actor is the unit as it was BEFORE evolving,
      // and by the time this runs the board holds the Mega -- so matching on the unit found
      // nothing and no step was ever emitted. The event carries its own side and the Mega's
      // label, which between them name exactly one standing Pokemon.
      if (event.kind === "mega" && event.s !== undefined) {
        // THE EVENT CARRIES ITS OWN SEAT NOW. Matching `value` against the standing rows'
        // labels was the one thing between a Mega Evolution and its animation, and when it
        // missed it missed quietly: no row, no step, no sprite swap, no flash -- and the
        // turn read as though nothing had happened. `tag` is the row's index, so it cannot
        // be ambiguous and cannot miss. The label match stays only as a fallback for a
        // recorded stream made before the event carried a tag.
        const rows = this.state.active[event.s] || [];
        const m = (event.tag !== undefined ? rows.find((x) => x && x.tag === event.tag) : null)
          || rows.find((x) => x && this.solver.label(x.u) === event.value);
        // THE MEGA'S NAME AND ITS FORM TRAVEL ON THE STEP. The animation would otherwise read
        // them off whichever board the page is holding, and during a playout that is the board
        // the turn STARTED from -- where this Pokemon has not evolved. Asking it for a sprite
        // returned the base artwork, which is what was already on the tile, so the swap was a
        // no-op for the opponent and only looked right for us by accident of timing.
        if (m) {
          pending.push({
            at: steps.length,
            step: {
              kind: "mega",
              side: m.s,
              tag: m.tag,
              name: event.value || this.solver.label(m.u),
              // From the EVENT first: it was written at the moment of evolution, while the
              // row is whatever the board holds by the time this runs.
              species: event.species || m.u.species,
              form: event.form !== undefined ? event.form : (m.u.form || ""),
            },
          });
        }
      }
      // A STAGE THAT MOVED GETS A STEP OF ITS OWN as well as its line, for the reason the Mega
      // above does: it has to appear on screen AT THAT MOMENT rather than when the turn is
      // over. Reported from a played game -- "Play still doesn't show instant attack drop when
      // an Intimidate user enters, otherwise players think it's applied once the turn is over"
      // -- and the report is exactly right about the cause: the animation's whole vocabulary
      // was send / move / hit / residual / status / mega / miss / protect / flinch / faint /
      // switch, with no stat change anywhere in it. The chips on the tile therefore did not
      // move until the final view replaced the board.
      //
      // `stages` is carried by the ENGINE (`intimidateFrom`), seat by seat and with the real
      // offsets, because Contrary and Simple change them and -1 would be an assumption.
      //
      // CAUSE FIRST, THEN EFFECT. The stage steps used to be pushed before the move step and the
      // note, so a log read "the opposing Garchomp's Attack fell!" and only then "Incineroar
      // lowered Garchomp's Attack" -- the effect announced before anyone had done anything. The
      // game says who did it first ("Incineroar's Intimidate") and then what moved.
      const actor = this.monFor(event.actor, event.s);
      // THE `move` STEP FIRST, AND WHETHER OR NOT THERE IS A NOTE BESIDE IT. An ACTING event is
      // a Pokemon using a move, and the step that says so must not depend on the note: this used
      // to sit below `if (!text) continue`, so the moment Wide Guard's note was removed as a
      // duplicate its move step went with it and the move vanished from the log entirely.
      if (ACTING.has(event.kind)) ensureMove(actor);
      // AN EFFECT MOVE ALREADY ANNOUNCED by a stage it moved (Haze, CHAMPIONS_RULES): the step
      // "X used Haze" is out, so a note with nothing more to say would only repeat it.
      if (event.kind === "effect" && actor && moved.has(seatKey(actor.s, actor.tag)) && !(event.did || []).length) continue;
      const text = this.noteFor(event);
      if (text) steps.push(actor ? { kind: "note", text, side: actor.s, tag: actor.tag } : { kind: "note", text });
      // An effect move's note IS its "X used Y" (CHAMPIONS_RULES): what the move then did -- a
      // Substitute's bar, Memento's faint -- must not announce the move a second time.
      if (event.kind === "effect" && text && actor) moved.add(seatKey(actor.s, actor.tag));
      for (const change of event.stages || []) {
        for (const one of change.moved || []) {
          steps.push({
            kind: "stage", side: change.s, tag: change.tag,
            stat: String(one.stat || ""), by: Number(one.by) || 0, to: Number(one.to) || 0,
            // The Ability that moved it, when it was not the Intimidate itself (Defiant).
            ...(one.cause ? { cause: one.cause } : {}),
          });
        }
      }
    }
    if (!settled) settle();
    releaseAll();
    return steps;
  }

  /**
   * One engine event in words, or "" for the ones the stream says with a step of its own.
   *
   * `turnRecord` has its own, de-duplicated, for the log that is printed beside the animation.
   * This one is positional: it is said where it happened.
   */
  /**
   * Whether each Pokemon's move this turn FAILED, for Stomping Tantrum and Temper Flare next turn
   * (CHAMPIONS_RULES). The game's rule: a move that missed, was refused, met an immunity or an
   * Ability that took it in, or was never made because its user flinched, slept, froze or was
   * fully paralysed, failed. One a Protect, Wide Guard or Quick Guard turned away did not, nor
   * did a turn spent switching -- and a spread move that hit anything at all succeeded.
   */
  noteFailures(events) {
    const failed = new Set();
    const worked = new Set();
    const GUARDS = new Set(["protect", "detect", "wideguard", "quickguard", "spikyshield", "kingsshield",
      "banefulbunker", "silktrap", "burningbulwark", "obstruct"]);
    for (const event of events || []) {
      if (!event) continue;
      if (event.kind === ATTEMPT) {
        const m = event.att;
        if (!m) continue;
        if (event.landed || (event.target && event.target.hp < event.from)) worked.add(m);
        else if (event.refused === "nothing" || event.refused === "absorbed" || event.refused === "away") failed.add(m);
        continue;
      }
      const m = event.actor ? this.monFor(event.actor, event.s) : null;
      if (!m) continue;
      if (event.kind === "missed" || event.kind === "fails" || event.kind === "encorefail" || event.kind === "taunted"
        || event.kind === "lostturn" || event.kind === "disabled" || event.kind === "throatchopped") failed.add(m);
      else if (event.kind === "blocked") { if (!GUARDS.has(compact(event.by || ""))) failed.add(m); }
      else if (ACTING.has(event.kind)) worked.add(m);
    }
    for (const side of this.state.sides) {
      for (const m of side) {
        if (!m) continue;
        const standing = this.state.active.some((row) => row.includes(m));
        m.failedLast = Boolean(standing && failed.has(m) && !worked.has(m));
      }
    }
  }

  noteFor(event) {
    if (!event || !event.actor) return "";
    // THE PAGE'S OWN NAMING RULE (`play-page.js nameFor`): a name both sides have is "the
    // opposing X" on the opponent's side. A note is text made here, so the page cannot apply it
    // afterwards -- and a mirror match read "Incineroar lowered Incineroar's Attack", which does
    // not say whose Intimidate it was.
    const name = (unit) => {
      const label = this.solver.label(unit);
      // A caller with no game behind it (a suite asking for one sentence) gets the plain name.
      if (typeof this.monFor !== "function" || !this.state) return label;
      if (!this.monFor(unit, 1) || this.monFor(unit, 0)) return label;
      const mirrored = (this.state.sides[0] || []).some((m) => m && this.solver.label(m.u) === label);
      return mirrored ? `the opposing ${label}` : label;
    };
    const list = (units) => (units || []).map(name).join(" and ");
    const by = name(event.actor);
    switch (event.kind) {
      case "weather": return `${by} set ${event.value}`;
      case "terrain": return `${by} set ${event.value} Terrain`;
      case "mega": return `${by} Mega Evolved`;
      // THE SWITCH NOBODY ANNOUNCED. A pivot move takes its own user off the field at the end
      // of the turn, and this had no case at all -- so Parting Shot read as a stat drop and
      // then the board quietly held a different Pokemon, with nothing in the log between the
      // two. Reported from a played game.
      // Said by the switch itself when the pivot happens mid-move (CHAMPIONS_RULES): "went back,
      // and out came X" straight after -- and with nobody left to come in, nothing went back.
      case "pivot": return this.solver.t.championsOn ? "" : `${by} went back after ${event.move || "a pivot move"}`;
      case "intimidate": return `${by} lowered ${list(event.targets)}'s Attack`;
      // V573. COMMANDER: Tatsugiri goes into an allied Dondozo's mouth and Dondozo's stats rise
      // sharply; it comes back out the moment Dondozo is gone (TOURNAMENT_COMMANDER).
      case "commander": return `${by} went into ${name(event.target)}'s mouth, and ${name(event.target)}'s stats rose sharply`;
      case "commanderend": return `${by} came out of Dondozo's mouth`;
      // Mega Tatsugiri's +1 Sp. Atk on entry (`TournamentTest.raiseOnEntry`).
      case "entryboost": {
        const moved = event.stages?.[0]?.moved?.[0];
        const stat = { atk: "Attack", def: "Defense", spa: "Sp. Atk", spd: "Sp. Def", spe: "Speed" }[moved?.stat] || "stat";
        return `${by}'s ${stat} rose`;
      }
      // The other two outcomes of the same Ability. The silence here is what made a correct
      // Inner Focus look like a missing Intimidate; see intimidateFrom in tournament-test.js.
      case "intimidateblocked": return `${list(event.targets)} was not affected`;
      case "intimidateraised": return `${list(event.targets)}'s Attack rose instead`;
      case "flinchproof": return `${name(event.target)} did not flinch`;
      // STAMINA, which answers every hit that lands on its holder. A critical hit ignores the
      // Defense it has built up, which is the game's rule, so the line can be followed by a crit
      // that looks as though the stage were never there.
      case "stamina": return `${by}'s Stamina raised its Defense`;
      // A MOVE THAT LOWERS ITS OWN USER (TOURNAMENT_SELF_STAT). Said out loud for the same
      // reason Stamina is: the stage really moved and the log claimed nothing, so from the
      // outside a Make It Rain looked like a free 120 BP spread move. Scale Shot raises one
      // stat and lowers another in the same breath, so both halves are carried.
      case "selfstat": {
        // Each stage that moved has its own line now (`STAGED`), as the game says it.
        if (this.solver.t.championsOn) return "";
        const said = (keys) => keys.map((key) => STAT_WORDS[key] || key).join(" and ");
        const lines = [];
        if ((event.lowered || []).length) lines.push(`${by}'s ${event.move} lowered its own ${said(event.lowered)}`);
        if ((event.raised || []).length) lines.push(`${by}'s ${event.move} raised its own ${said(event.raised)}`);
        return lines.join("; ");
      }
      case "speeddrop":
      case "lower": {
        // The same: "The opposing Garchomp's Speed fell!" is the stage's own line (`STAGED`).
        if (this.solver.t.championsOn) return "";
        const stats = (DROPPED[event.kind] || event.stats || []).map((key) => STAT_WORDS[key] || key);
        const said = stats.length ? stats.join(" and ") : "stats";
        const lines = [];
        if ((event.targets || []).length) lines.push(`${by} dropped ${list(event.targets)}'s ${said}`);
        if ((event.own || []).length) lines.push(`${by} also dropped ${list(event.own)}'s ${said}`);
        return lines.join("; ");
      }
      // A move run straight off the registry. The CONDITION it inflicts gets its own step and
      // says itself, so this line is about the move being used -- and it has to exist, because
      // it is the step the pending condition waits for. Without it the poison was announced
      // after the poison damage had already been shown.
      case "effect": {
        // A stage the move moved is said by its own line (`STAGED`): "+2 attack" goes.
        const staged = Boolean(this.solver.t.championsOn);
        const did = (event.did || []).filter((word) => !STATUS_SLOT[String(word).toLowerCase()]
          && !(staged && /^[+-]?\d/.test(String(word))));
        // Nothing left to say but the stages: their own lines follow the move's, so this line
        // would only say "X used Swords Dance" a second time.
        if (staged && !did.length && (event.did || []).some((word) => /^[+-]?\d/.test(String(word)))) return "";
        const said = did.map((word) => EFFECT_SAID[word] || word).join(" and ");
        if (event.target) return `${by} used ${event.move} on ${name(event.target)}`;
        return said ? `${by} used ${event.move}, ${said}` : `${by} used ${event.move}`;
      }
      case "lostturn": return `${by} ${LOST_TURN_SAID[event.why] || "could not move!"}`;
      // The Champions rule's wake-up and thaw, said where they happen: before the move.
      case "woke": return `${by} woke up!`;
      // A held item that fired (ITEM_TRIGGERS): a Sash, a resist berry, a White Herb, a seed.
      case "item": return itemSentence(by, event);
      case "thawed": return `${by} thawed out!`;
      case "blocked": return `${by}'s ${event.move} was blocked${event.by ? ` by ${event.by}` : ""}`;
      // An item taken by a move (CHAMPIONS_RULES): the game's own two lines.
      case "knockoff": return `${by} knocked off ${name(event.target)}'s ${event.item}!`;
      // The Abilities that take a move in or draw it (CHAMPIONS_RULES).
      case "drawn": return `${by}'s ${event.ability} took the attack!`;
      case "flashfire": return `the power of ${by}'s Fire-type moves rose!`;
      case "absorbed": return `${by}'s ${event.ability} took in ${event.move}`;
      case "stole": return `${by} stole ${name(event.target)}'s ${event.item}!`;
      // A type that cannot be affected at all: the game's own "It doesn't affect..." line.
      case "fails": return event.immune && event.target
        ? `it doesn't affect ${name(event.target)}`
        : `${by}'s ${event.move} failed`;
      case "taunted": return `${by} is taunted and could not use ${event.move}`;
      case "heldback": return `${by} held back ${event.move}`;
      // SAID BY THE STATUS STEP. A played turn pins the condition and the stream carries it as
      // its own step ("X fell asleep!", "X was burned!"), so a note beside it said the same
      // thing twice. The move step is still ensured: both kinds are in ACTING.
      case "sleep": return "";
      case "burn": return "";
      case "taunt": return `${by} taunted ${name(event.target)}`;
      // The game's own lines, when the Encore says which move it holds (CHAMPIONS_RULES).
      case "encore": return event.move ? `${name(event.target)} must do an encore!` : `${by} locked ${name(event.target)} with Encore`;
      case "encoreend": return `${by}'s encore ended!`;
      case "encorefail": return `${by}'s Encore failed`;
      case "helpinghand": return `${by} helped ${name(event.target)}`;
      // SAID TWICE, in a real game's log: "Pelipper used Wide Guard / Pelipper used Wide Guard".
      //
      // These three are in `ACTING`, so the stream already gives them a `move` step -- and
      // `sentenceFor` renders that as "X used <move>", which is word for word what the note
      // below used to add. `renderLog` prints every step, so the reader saw both. This is the
      // "" this method's own docstring describes: "or "" for the ones the stream says with a
      // step of its own".
      //
      // Protect never had the fault because it has a step of its own and never reaches here.
      // Tailwind is included: its event is UNCONDITIONAL (`board.tw[s] = TAILWIND_TURNS` and
      // then push), so "set Tailwind" after "used Tailwind" is a synonym and not a confirmation.
      //
      // Trick Room and Rage Powder stay, and the difference is that they say something the move
      // name does not: Trick Room TOGGLES, so whether it went on or off is the whole point, and
      // "drew the attacks in" is what Rage Powder does rather than what it is called.
      //
      // The log the page falls back to when a turn has no stream is unaffected: those notes are
      // the Solver's own (`turnRecord`), not these, and there is no `move` step there to repeat.
      case "tailwind":
      case "wideguard":
      case "quickguard": return "";
      case "trickroom": return `${by} turned Trick Room ${event.on ? "on" : "off"}`;
      case "redirect": return `${by} drew the attacks in`;
      // THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES), in the game's own words. Each comes
      // after the move's own line ("X used Haze"), which the `effect` event says.
      case "haze": return "All stat changes were eliminated!";
      case "perishsong": return "All Pokémon that heard the song will faint in three turns!";
      case "perish": return `${by}'s perish count fell to ${Math.max(0, Number(event.value) || 0)}.`;
      case "yawn": return `${by} made ${name(event.target)} drowsy!`;
      case "disable": return `${name(event.target)}'s ${event.move} was disabled!`;
      case "disabled": return `${by}'s ${event.move} is disabled!`;
      case "disableend": return `${by} is no longer disabled!`;
      case "subfail": return event.why === "has"
        ? `${by} already has a substitute!`
        : `${by} does not have enough HP left to make a substitute!`;
      case "subhit": return `The substitute took damage for ${by}!`;
      case "subbroke": return `${by}'s substitute faded!`;
      case "allyswitch": return `${by} and ${name(event.target)} switched places!`;
      case "quashed": return `${name(event.target)}'s move was postponed!`;
      case "afteryou": return `${name(event.target)} took the kind offer!`;
      case "instruct": return `${name(event.target)} followed ${by}'s instructions!`;
      // The four of 21 Dec 2026 (`champions-moves.js`), in the game's own words.
      case "recharge": return `${by} must recharge!`;
      case "throatchopped": return `The effects of Throat Chop prevent ${by} from using certain moves!`;
      case "trick": return `${by} switched items with its target!`;
      case "obtained": return `${by} obtained one ${event.item}.`;
      default: return "";
    }
  }

  /**
   * Does this hit crit?
   *
   * Everything is read from the compiled registry (`crit_stage`, `guaranteed_crit`,
   * `critical_stage`, `crit_if_target_status`, `critical_immunity`) rather than from a list
   * written out here, so the website and the Companion cannot disagree about which moves have a
   * high ratio or which Abilities answer a crit.
   *
   * @param {object} att    the attacking row
   * @param {object} target the defending row
   * @param {object} info   the move, as `moveInfo` describes it
   */
  rollCrit(att, target, info) {
    if (!info || !att?.u || !target?.u) return false;
    const t = this.solver.t;
    const abilityOps = (name) => (t.abilityEffects?.[compact(String(name || ""))] || []);
    const has = (ops, op) => ops.some((entry) => entry && entry.op === op);

    // Nothing crits through Battle Armor or Shell Armor -- unless the attacker is a Mold
    // Breaker, which ignores the Ability as it ignores every other one. `moldBreaker` is set on
    // every unit by `prepare`, so this is the same answer the damage engine gives.
    if (!att.u.moldBreaker && has(abilityOps(target.u.mon?.ability), "critical_immunity")) return false;

    const moveOps = t.effectsOf(info.name) || [];
    if (has(moveOps, "guaranteed_crit")) return true;

    // Merciless. The model carries a status as the PROBABILITY of carrying it, so the question
    // "is this target poisoned" is itself a roll -- and answering it any other way would make
    // Merciless either always or never fire against a target that is 40% poisoned.
    const attackOps = abilityOps(att.u.mon?.ability);
    const merciless = attackOps.find((entry) => entry && entry.op === "crit_if_target_status");
    if (merciless) {
      const wanted = new Set((merciless.statuses || []).map((s) => String(s).toLowerCase()));
      const st = target.st || {};
      let chance = 0;
      if (wanted.has("poison")) chance += st.psn || 0;
      if (wanted.has("toxic")) chance += st.tox || 0;
      if (chance > 0 && this.rng() < chance) return true;
    }

    let stage = Math.max(0, Math.trunc(Number(att.critStage) || 0));
    // The move's OWN ratio. A `crit_stage` op that names a target is not that -- it is Focus
    // Energy or Dragon Cheer raising somebody's stage for the rest of the battle, which is
    // counted on the row above and applied when the move is used, not when it is read.
    for (const op of moveOps) {
      if (op && op.op === "crit_stage" && !op.target) stage += Number(op.amount) || 0;
    }
    for (const op of attackOps) if (op && op.op === "critical_stage") stage += Number(op.amount) || 0;
    const item = compact(String(att.u.mon?.item || ""));
    if (CRIT_ITEMS.has(item)) {
      const species = compact(String(att.u.mon?.pokemon_name || ""));
      if (item !== "leek" || LEEK_HOLDERS.has(species)) stage += CRIT_ITEMS.get(item);
    }
    return this.rng() < CRIT_CHANCE[Math.min(CRIT_CHANCE.length - 1, Math.max(0, stage))];
  }

  /** `turnRecord` builds its own notes; this is for the opening, which has no actions.
   *
   * THE LIST IS THE OPENING'S WHOLE VOCABULARY. It was three kinds -- weather, terrain,
   * intimidate -- so an entry event of any other kind was dropped here even though `noteFor`
   * had a sentence ready for it. That is how "Dragonite was not affected" went missing while
   * the same event rendered correctly everywhere else: two lists, one updated.
   */
  noteLines(events) {
    const ENTRY_KINDS = new Set([
      "weather", "terrain", "intimidate",
      // The other two ends of Intimidate. Silence here is what made a correct Inner Focus look
      // like an engine that had forgotten the second foe.
      "intimidateblocked", "intimidateraised",
      // V573: Commander and Mega Tatsugiri's entry boost are entry Abilities too, and a list
      // that does not name them drops them from the opening, as it once dropped the two above.
      "commander", "entryboost",
    ]);
    const out = [];
    for (const event of events || []) {
      if (!ENTRY_KINDS.has(event.kind)) continue;
      const line = this.noteFor(event);
      if (line) out.push(line);
    }
    return out;
  }
}
