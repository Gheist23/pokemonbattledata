// The Solver: recreate any position and search it.
//
// This is not "an AI suggests a move". The board is played out thousands of times, with both
// sides choosing at the same time and neither seeing the other's choice, and the answer is
// whatever comes out ahead across those lines -- which is why it gets better the longer it runs.
//
// THE SEARCH
// ----------
// Both sides have a set of joint actions at the root (what each Pokemon on the field does this
// turn, plus the switches). One iteration:
//
//   1. each side picks one of its own joint actions by UCB1 over its OWN statistics, and
//      independently of the other -- *decoupled* UCB. Read as a reply to the other side it would
//      be one-sided, and a board would stop scoring 50 against itself;
//   2. the turn is played with those two joint actions, through the very turn machinery the
//      Tournament Test plays its games with (`plannedTurn`, given the plans rather than deciding
//      them). Switches resolve first, as they do in the game;
//   3. the rest of the look-ahead is played by the planner, which is the same machinery again;
//   4. the line's value is 50 + 50 x (our HP left - their HP left), each side's HP as a share of
//      what it brought, and it is backed up to both sides' statistics -- ours as it stands,
//      theirs as 100 minus it.
//
// So every number the Solver prints is a count of real played lines: an action's share is the
// share of the lines it was played in, and its score is the mean those lines came out at. UCB
// spends the iterations on the actions that keep looking good, which is what makes the ranking
// sharpen as the search runs rather than just getting noisier.
//
// WHAT IT SHARES WITH THE TOURNAMENT TEST
// ---------------------------------------
// Everything that resolves a turn. Damage is the calc engine's expected damage for the board's
// weather, terrain, stages, burn and Helping Hand; Protect, the guards, redirection, Fake Out,
// sleep, Taunt, Encore, Helping Hand, Tailwind, Trick Room, Intimidate, Focus Sash, Sitrus Berry
// and the Speed order are the Tournament Test's own (builder/tournament-test.js). The Solver adds
// the action space, the switches and the search over them, and nothing else -- so the two can
// never disagree about what a turn does.
//
// Not shared: the Tournament Test starts every game from a fresh board with both sides leading.
// The Solver starts from the board you give it, at any point in a game.

import {
  ACTION_KINDS, ACTIVE_BY_FORMAT, AIMED_AT_FOE, BRING_BY_FORMAT, RUNNABLE_OPS, TURN_CAP_BY_FORMAT,
  alive, clampStage, WEATHERS as BOARD_WEATHERS, TERRAINS as BOARD_TERRAINS, setHazardLayers,
  statusField, STATUS_SLOTS, stageField, SCREEN_KINDS, screenTurns, setScreenTurns, hpPercent,
} from "./tournament-test.js";
import { compact } from "./engine.js";
import { POISON_HEAL_SHARE, poisonFeeds } from "./status-profit.js";
import { itemSentence } from "./item-triggers.js";

// What a hit makes an Ability do (`afterBeingHit`, CHAMPIONS_RULES): the move types (or
// category) it answers, and the stages it moves.
const HIT_ANSWERS = {
  justified: { types: ["Dark"], raise: [["atk", 1]] },
  rattled: { types: ["Bug", "Dark", "Ghost"], raise: [["spe", 1]] },
  weakarmor: { physical: true, raise: [["def", -1], ["spe", 2]] },
  watercompaction: { types: ["Water"], raise: [["def", 2]] },
  steamengine: { types: ["Fire", "Water"], raise: [["spe", 6]] },
  thermalexchange: { types: ["Fire"], raise: [["atk", 1]] },
};
const { FAKE_OUT, TAILWIND, TRICK_ROOM, REDIRECT, ATTACK, PROTECT, HELPING_HAND,
  WIDE_GUARD, QUICK_GUARD, SLEEP, TAUNT, ENCORE, LOWER, BURN, EFFECT, RECHARGE } = ACTION_KINDS;

// TRICK AND SWITCHEROO (CHAMPIONS_RULES), for `swapValue`: the items a Pokemon carries in order
// to hand them over, and the Abilities that want an orb's condition rather than suffer it.
const SWAP_CHOICE = new Set(["choicescarf", "choiceband", "choicespecs"]);
const ORB_FANS = Object.freeze({
  flameorb: new Set(["guts", "flareboost", "quickfeet", "marvelscale", "magicguard"]),
  toxicorb: new Set(["guts", "poisonheal", "toxicboost", "quickfeet", "marvelscale", "magicguard"]),
});

/** A switch is not one of the turn's actions: it resolves before all of them. */
export const SWITCH = -1;

/**
 * Which foe seat an action is aimed at, or -1 when it is aimed at its own user.
 *
 * `action.target >= 0` is NOT that test, and the difference was a silent bug: a self-aimed
 * action carries `target: null` (builder/play-game.js builds its EFFECT actions that way) and
 * `null >= 0` is TRUE, because null coerces to 0. So a self-aimed action read as "aimed at the
 * foe standing in seat 0", and `planFor` then dropped it for having no live target there --
 * which is why Charge, Moonlight, Morning Sun and Synthesis could be chosen in the played game
 * and did nothing at all, reporting nothing. A numeric seat is the only thing that counts as
 * aimed, so -1, null and undefined all mean "at itself".
 */
const aimedSeat = (action) => (typeof action.target === "number" && action.target >= 0 ? action.target : -1);
/** The free-run feature name this shares with Team Evaluation, Auto Build and the Tournament Test. */
export const SOLVER_FEATURE = "solver";
/** Turns of the game the search looks at, including the one it is choosing. */
export const DEFAULT_LOOKAHEAD = 4;
/** How long a Pokemon a board calls Asleep stays asleep. Two, as a Spore gives. */
export const SOLVER_SLEEP_TURNS = 2;
export const LOOKAHEAD_RANGE = [2, 12];
/** How many of a Pokemon's own actions are kept, best first, so the statistics stay meaningful. */
export const TOP_PER_SLOT = 8;
/**
 * What each condition is worth as a shortlist prior, on the scale the action kinds use.
 * Will-O-Wisp's burn is 3 and a sleep is 4 plus its turns, so these sit beside them.
 */
const STATUS_WORTH = {
  burn: 3, paralysis: 3, poison: 2.5, toxic: 3.5, badly_poisoned: 3.5, sleep: 4, freeze: 4,
};
/** The cap on one side's joint actions, after the per-slot cut. */
export const MAX_JOINTS = 72;
/**
 * How many turns are SEARCHED rather than played by the planner.
 *
 * Every searched turn multiplies the tree: the root already offers up to 72 x 72 pairs, and a
 * second searched turn gives each of those its own node. Past two the statistics are spread so
 * thin that the planner -- which is a strong policy, not a random one -- gives the better
 * answer for the same budget. So the search goes two turns deep and the planner takes the tail.
 */
export const SEARCH_DEPTH = 2;
/** The joint-action cap below the root, where the visits per node are far fewer. */
export const MAX_JOINTS_DEEP = 16;
/** A damage roll is one of sixteen, evenly spaced from the lowest to the highest. */
const DAMAGE_ROLLS = 16;
/**
 * UCB1's exploration weight. Values run 0..100, so this is on that scale: at 14 an action two
 * points worse than the best is still revisited for a long time, which is what a board where two
 * lines are nearly equal needs -- and nearly equal is the normal case.
 */
export const EXPLORATION = 14;
/** How long one slice of the search may hold the thread before the page is given back. */
export const SLICE_MS = 55;
/**
 * How many lines the leading move on BOTH sides must hold before the answer counts as settled.
 *
 * It is a count of lines and not a number of seconds on purpose: settling is a property of how
 * much the search has seen, so a slower machine should take longer to get there rather than
 * answer from less work. The search may not stop before twice this many lines in total.
 *
 * 150,000 was measured, not guessed: over 15 runs (four Doubles boards -- even, mirror, one side
 * nearly dead, and a wide one -- plus a Singles board, each on three seeds) the leader on one
 * board last changed 207,000 lines in, so a shorter window would have answered early there. At
 * this window every one of the 15 agreed with a full 30-second run; the next window down
 * (100,000) disagreed on one of them.
 *
 * 300,000 is twice that, and it was asked for rather than measured into: a longer window is a
 * stricter test of "the order has stopped changing". What WAS measured is the cost, over 27 runs
 * on six boards -- even, wide, nearly decided, the widest the page can build, a Singles board
 * and a Doubles board with one Pokemon standing alone -- at both the default look-ahead and the
 * deepest the page offers. Every one of them still settles, and the time roughly doubles: a
 * Doubles board that answered in 8 or 9 seconds answers in 15 to 24. On most runs it is the
 * FLOOR that ends them rather than the window -- the leader stopped moving long before 600,000
 * lines and the rest is waiting the floor out.
 *
 * SEARCH_CAP_SECONDS moved with it, 90 seconds to 180. The floor is a count of LINES, so how
 * much slower than this desktop a client may be and still reach it is arithmetic: emulating
 * slower clients by shrinking the budget, 150,000 settled at 5x slower and first failed at 6x,
 * while 300,000 fails at 4x. Headroom of about 3x is a phone, and what that client lost was not
 * the answer -- it is the same search stopped later -- but the right to be told its answer had
 * settled. Doubling the wall puts the headroom back where the old window had it. The wall is
 * only ever reached by a board that is NOT settling, which is the board worth more search.
 *
 * What the longer window buys: on 3 of 11 board-and-seed pairs the leading line changed after
 * 300,000 lines, which the shorter window was structurally unable to see. Be honest about what
 * that is worth. On an even board the board value barely moved with the name (49.94 to 49.95),
 * so there it is a steadier choice between near-ties rather than a different verdict about the
 * position; on the board with one side standing alone the two lines differed in kind -- switch
 * out and attack, against Protect and Tailwind.
 */
export const SETTLE_LINES = 300000;

/**
 * Has the answer stood still long enough to stop?
 *
 * Two conditions, and both matter. The window is the real test: the leading line on both sides
 * has not changed for `settleLines` lines. The floor -- twice that in total -- is what stops a
 * board answering off its first few thousand lines just because nothing had moved yet; early on,
 * nothing having moved means almost nothing has been tried.
 *
 * It is a function rather than two terms inside the loop so that it can be read directly: the
 * loop only consults it when a slice hands the thread back, so a suite watching from outside
 * cannot tell the two conditions apart.
 */
export function hasSettled(played, heldSince, settleLines) {
  if (!(settleLines > 0)) return false;
  return played >= 2 * settleLines && played - heldSince >= settleLines;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));

/**
 * mulberry32: a small, fast, seeded generator.
 *
 * The search is stochastic now, so it needs a source of randomness -- and a seeded one, or the
 * same board would give a different answer every time with no way to tell a real difference
 * from noise. A run carries its seed, so a result can be reproduced exactly.
 */
function randomFrom(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/** A Pokemon as the result names it. */
const who = (unit) => ({ species: unit.species, form: unit.form, item: unit.item });

/**
 * One board to search.
 *
 * `sides[s]` is what that side BROUGHT -- the page sends only the Pokemon in the simulation, not
 * the whole team of six. `front` marks the ones standing on the field (the format's count) and
 * the rest are in the back. `justIn` lets a Pokemon use Fake Out and First Impression, which
 * only work on the turn their user came in.
 *
 * `status` is any of the game's conditions, not only the two the turn model tracks itself: burn
 * and sleep change what happens DURING the turn, and the rest change the damage, so they are
 * put on the Pokemon the calculator reads instead.
 *
 * `guardedLast` says the Pokemon protected on the turn just ended, so it cannot protect on this
 * one; `mega` says it has ALREADY Mega-Evolved, so it stands in its Mega form and that side's one
 * Mega Evolution is spent; `sash` and `berry` say whether a Focus Sash is still unbroken and a
 * Sitrus Berry still uneaten, `oran` and `cure` the same for an Oran and for a cure berry;
 * `critStage` is what Focus Energy has added. All default to what a
 * fresh Pokemon of that set would have, which is exactly what every caller that does not set them
 * used to get.
 *
 * @typedef {{set: object, hp: number, front: boolean, justIn?: boolean, status?: string,
 *            atk?: number, def?: number, spa?: number, spd?: number, spe?: number}} SolverRow
 * `tailwind` is a COUNT per side -- how many turns of it are left, 0 for a side that has none --
 * and `trickRoomTurns` is the same number for Trick Room, which `trickRoom` switches on. Both go
 * through `fieldTurns`, so a caller that only knows whether the thing is up (`true`, or no count
 * at all) still gets the board it has always got.
 *
 * @typedef {{weather?: string, terrain?: string, trickRoom?: boolean, trickRoomTurns?: number,
 *            tailwind?: number[], reflect?: boolean[], lightScreen?: boolean[],
 *            auroraVeil?: boolean[],
 *            friendGuard?: boolean[], faintedAllies?: number[], timesHit?: number[],
 *            items?: boolean, abilities?: boolean, weatherAbilities?: boolean}} SolverField
 * @typedef {{sides: SolverRow[][], field: SolverField}} SolverSetup
 */

/**
 * The field conditions that are COUNTED, and what their counts may be.
 *
 * These are the only two: Trick Room, as `board.tr`, and each side's Tailwind, as `board.tw[s]`.
 * The weather, the terrain and the screens are not counted anywhere in the turn model -- the
 * weather and terrain are an index into an ordered list and the screens are booleans handed to
 * the damage calculation -- so there is no remaining-turn number for them to carry, and giving
 * them one would mean teaching the turn model to expire them.
 *
 * The number is turns remaining INCLUDING the turn about to be played, which is exactly what
 * `tickBoard` counts down: a 1 is an effect that works this turn and is gone next.
 *
 * `max` is both the range's top and the default, and the two are the same number on purpose. It
 * is the most the game can leave on a board at the start of a turn -- Trick Room lasts five turns
 * counting the one it is set on, so four remain once that turn has ended, and Tailwind four, so
 * three remain -- and it is the value this page has always put on the board for an effect
 * switched on. So a board nobody touches is the board it was before this existed.
 */
export const FIELD_TURNS = Object.freeze({
  trickRoom: Object.freeze({ label: "Trick Room", min: 1, max: 4 }),
  tailwind: Object.freeze({ label: "Tailwind", min: 1, max: 3 }),
  // Weather and terrain last five turns, or eight when whoever set them holds the matching
  // rock or a Terrain Extender -- so `max` and the default are DIFFERENT numbers here, which
  // is why `def` exists. Eight is the most a board can be shown carrying; five is what a
  // board that says only "it is raining" gets (TOURNAMENT_FIELD_TURNS).
  weather: Object.freeze({ label: "Weather", min: 1, max: 8, def: 5 }),
  terrain: Object.freeze({ label: "Terrain", min: 1, max: 8, def: 5 }),
});

/**
 * One field condition's remaining turns, as the board must carry it.
 *
 * `on` says whether the effect is up when that is held apart from the count (Trick Room, which
 * has a flag of its own); left out, the count itself says it, which is how Tailwind is described.
 * Anything up with no usable count gets the default, so `tailwind: [true, false]` and
 * `trickRoom: true` -- all a caller older than this could say -- still mean what they meant.
 */
/**
 * One side's hazards, as the board packs them.
 *
 * Takes what a described board says -- `{ stealthRock: true, spikes: 2 }` -- and nothing is
 * the same as none, so a caller older than this gets an empty side.
 */
/**
 * The three screens a described board says are up, packed the way `board.sc` carries them.
 *
 * TURNS AND NOT FLAGS. The page has only switches today, so a switch that is on means a full
 * five turns -- which is what "Reflect is up" has always meant to the number it changed. A
 * caller that knows better can say so (`reflectTurns` and the two beside it), exactly as
 * `weatherTurns` and `trickRoomTurns` already work, and then the board is believed.
 */
const SCREEN_FIELD_KEYS = Object.freeze({
  reflect: "reflect", light_screen: "lightScreen", aurora_veil: "auroraVeil",
});
const SCREEN_TURN_KEYS = Object.freeze({
  reflect: "reflectTurns", light_screen: "lightScreenTurns", aurora_veil: "auroraVeilTurns",
});
const SCREEN_FIELD_TURNS = 5;

function screensFrom(field, side) {
  let packed = 0;
  for (const kind of SCREEN_KINDS) {
    const up = Boolean((field || {})[SCREEN_FIELD_KEYS[kind]]?.[side]);
    if (!up) continue;
    const said = Number((field || {})[SCREEN_TURN_KEYS[kind]]?.[side]);
    const turns = Number.isFinite(said) && said > 0 ? Math.trunc(said) : SCREEN_FIELD_TURNS;
    packed = setScreenTurns(packed, kind, turns);
  }
  return packed;
}

export function hazardsFrom(described) {
  if (!described) return 0;
  let packed = 0;
  const layers = (value) => (value === true ? 1 : Math.max(0, Math.trunc(Number(value) || 0)));
  packed = setHazardLayers(packed, "stealth_rock", layers(described.stealthRock));
  packed = setHazardLayers(packed, "spikes", layers(described.spikes));
  packed = setHazardLayers(packed, "toxic_spikes", layers(described.toxicSpikes));
  packed = setHazardLayers(packed, "sticky_web", layers(described.stickyWeb));
  return packed;
}

export function fieldTurns(key, value, on) {
  const spec = FIELD_TURNS[key];
  if (!spec) return 0;
  if (!(on === undefined ? Number(value) > 0 : on)) return 0;
  const turns = Math.trunc(Number(value));
  if (!Number.isFinite(turns) || turns <= 0) return spec.def ?? spec.max;
  return Math.max(spec.min, Math.min(spec.max, turns));
}

/** The game's conditions, and what each one is to the two readers that care.
 *  `turn` is what the turn model carries itself; `mon` is what the damage calculator reads. */
/**
 * A board's condition, in the three places it has to be said.
 *
 *   `mon`  what the damage CALCULATOR is told (`unitFor` -> `mon.status`). This is the stat side:
 *          a burned Pokemon's physical attack halved, a paralysed one's Speed halved, and the
 *          moves and Abilities that read a condition -- Facade, Hex, Venoshock, Guts, Quick
 *          Feet, Toxic Boost, Flare Boost.
 *   `slot` which slot of the turn model's `st` it pins. This is the per-TURN side: the poison
 *          chip, the one turn in four paralysis takes, the turn a freeze takes, the slot a
 *          second condition cannot fill, and the position score's own `drag`.
 *   `turn` the legacy booleans, which the engine reads with the effects registry off.
 *
 * `slot` was missing, and so was everything that reads it: `buildState` set the booleans only,
 * and nothing chips `m.psn`, nothing loses a turn to `m.frozen`, and `drag` cannot see either.
 * A board that said "badly poisoned" cost that Pokemon nothing across the whole search, a
 * frozen Pokemon acted every turn, and a paralysed one never lost one.
 */
export const STATUS_EFFECTS = Object.freeze({
  "": { turn: "", mon: "", slot: "" },
  burn: { turn: "burn", mon: "Burned", slot: "brn" },
  sleep: { turn: "sleep", mon: "Asleep", slot: "slp" },
  poison: { turn: "poison", mon: "Poisoned", slot: "psn" },
  toxic: { turn: "toxic", mon: "Badly Poisoned", slot: "tox" },
  paralysis: { turn: "", mon: "Paralyzed", slot: "par" },
  freeze: { turn: "freeze", mon: "Frozen", slot: "frz" },
});

/**
 * "This engine will not put this condition on this Pokemon", by slot -- which is NOT the same
 * as the game's immunity, and under V578 is no longer what a described board is asked. Kept
 * because `statusProfitRule: 0` replays the world before that release.
 */
const STATUS_PROOF = Object.freeze({
  brn: "burnProof", psn: "poisonProof", tox: "poisonProof",
  par: "paraProof", slp: "sleepProof", frz: "freezeProof",
});

/**
 * THE GAME'S OWN IMMUNITY, by slot (V578), which is what a BOARD is asked.
 *
 * The two differ for exactly two Abilities: `burnProof` also holds Guts and `poisonProof` also
 * holds Poison Heal, because a burn and a poison are gifts to those and every caller that
 * CHOOSES a move should decline them. A described board chooses nothing -- and `unitFor` has
 * already told the calculator (`mon.status`), so refusing the slot here could only drop the
 * condition's COST. A Guts Conkeldurr a board called burned took +45.2% damage and paid
 * nothing. `builder/status-profit.js` carries the measurement.
 *
 * The other four slots point at the same flags, because no Ability profits from paralysis,
 * sleep or a freeze: for them the two questions have the same answer and always did.
 */
const STATUS_IMMUNE = Object.freeze({
  brn: "burnImmune", psn: "poisonImmune", tox: "poisonImmune",
  par: "paraProof", slp: "sleepProof", frz: "freezeProof",
});

export class Solver {
  /**
   * @param {import("./tournament-test.js").TournamentTest} tournament  every calculation is its own
   */
  constructor(tournament) {
    this.t = tournament;
    this.ev = tournament.ev;
    this.format = tournament.format;
    this.activeCount = ACTIVE_BY_FORMAT[this.format];
    this.bring = BRING_BY_FORMAT[this.format];
    this.turnCap = TURN_CAP_BY_FORMAT[this.format];
    this.unitCache = new Map();
    this.random = randomFrom(1);
    // The turn machinery asks this for every hit it lands. The Tournament Test's own answer is
    // the expected share; the Solver's rolls to hit and then rolls the damage, which is what
    // decides whether a line actually works.
    this.t.rollHit = (hit) => this.rollDamage(hit);
    // And this is what a Pokemon does about being hit. The Tournament Test leaves it unset.
    // ALL FOUR ARGUMENTS. This forwarded only the target, so `events` never arrived and the
    // Stamina line was written nowhere -- the stage went up, the damage came down, and the log
    // said nothing about why.
    this.t.onHit = (target, att, hit, events) => this.afterBeingHit(target, att, hit, events);
  }

  /**
   * An Ability that answers a hit.
   *
   * Stamina is the one that matters on a board: Archaludon's Defense goes up a stage every time
   * something lands on it, which is most of what makes it worth bringing. Nothing modelled it --
   * the turn state carries Attack, Sp. Atk and Speed and no Defense, and the Defense stage the
   * board starts with is frozen on the cached unit -- so a line that hit Archaludon four times
   * priced the fourth hit exactly like the first.
   *
   * `m.def` is a DELTA on top of the stage the board was set up with, which is why it starts at
   * zero and why `hitOn` adds the two together rather than replacing one with the other.
   */
  afterBeingHit(target, att, hit, events = null) {
    if (!target || target.out) return;
    const ability = compact(target.u.mon.ability || "");
    // THE OTHER ABILITIES THAT ANSWER A HIT (CHAMPIONS_RULES): Justified, Rattled, Weak Armor,
    // Water Compaction, Steam Engine and Thermal Exchange each move a stage when a move of the
    // kind they answer lands -- and did nothing at all here. Reported with their cause.
    const answer = this.t.championsOn ? HIT_ANSWERS[ability] : null;
    if (answer) {
      const info = att?.u?.moves?.[hit?.slot >= 0 ? hit.slot : hit?.moveSlot];
      if (!info || (answer.types && !answer.types.includes(info.type)) || (answer.physical && !info.physical)) return;
      for (const [field, by] of answer.raise) this.t.raiseFor(target, field, by, target.u.mon.ability);
      return;
    }
    if (ability !== "stamina") return;
    // +6 is the ceiling the game has, and the stage the board was set up with counts towards it.
    const base = target.u.mon.defense_stage || 0;
    const was = target.def || 0;
    target.def = clampStage(base + was + 1) - base;
    // Said only when the stage actually moved, so a holder already at +6 does not announce a
    // raise that did not happen. Nothing used to be said at all, and a player watching the
    // damage come down had no way to tell this from a bad roll.
    if (target.def !== was) events?.push({ s: target.s, kind: "stamina", actor: target.u });
  }

  /**
   * One hit, played the way the game plays it.
   *
   * Two rolls, in the order the game makes them. `odds` is the move's accuracy folded with its
   * cooldown -- a move that fires every other turn is modelled as firing half the time -- and
   * the damage is one of sixteen evenly spaced rolls between the lowest and the highest, which
   * is the spread the calculator returns.
   *
   * This is the whole difference between an average and a line. On expectation a move that
   * takes 94% of a Pokemon never knocks it out; across real rolls it does, better than half the
   * time, and whether it does is usually the entire question.
   */
  rollDamage(hit) {
    if (hit.odds === undefined) return hit.frac;
    if (hit.odds < 1 && this.random() >= hit.odds) return 0;
    const low = Number(hit.rollLo) || 0;
    const high = Number(hit.rollHigh) || 0;
    if (high <= low) return high;
    const step = Math.floor(this.random() * DAMAGE_ROLLS);
    return low + ((high - low) * step) / (DAMAGE_ROLLS - 1);
  }

  // --- the board -------------------------------------------------------------------------

  /**
   * One row as a unit. Not `TournamentTest.ourUnit`, because that caches on the set alone and the
   * board's Defense and Sp. Def stages have to be part of the key: they live on the Pokemon the
   * calculator reads (the turn model carries only Attack, Sp. Atk and Speed itself), so two rows
   * of the same set with different stages are different Pokemon to the damage cache.
   */
  unitFor(row, index, side) {
    // Switching an item or an Ability off blanks it on the set BEFORE the Pokemon is built, so
    // it is gone from the turn model as well: no Focus Sash, no Sitrus Berry, no Intimidate, no
    // weather setter. Blanking it only in the damage context would have left all of those alive,
    // which is not what "off" means to the person who clicked it.
    const off = row.itemOff || row.abilityOff;
    const set = off
      ? { ...row.set, item: row.itemOff ? "" : row.set.item, ability: row.abilityOff ? "" : row.set.ability }
      : row.set;
    const mon = this.ev.teamMon(set, index);
    mon.defense_stage = clampStage(Math.trunc(Number(row.def) || 0));
    mon.sp_defense_stage = clampStage(Math.trunc(Number(row.spd) || 0));
    mon.attack_stage = 0;
    mon.sp_attack_stage = 0;
    mon.speed_stage = 0;
    mon.status = (STATUS_EFFECTS[String(row.status || "")] || STATUS_EFFECTS[""]).mon;
    const baseForm = set.form || set.species;
    // The side is part of the key: `TournamentTest.calc` reads `unit.side` for the Solver's own
    // per-side field (screens, Friend Guard, the two counters), so a mirror board must not share
    // one unit between the two sides.
    // Everything that changes a damage number has to be in this key. The damage cache is keyed
    // on unit ids, so two rows that differ only in a counter would otherwise share one answer.
    const faintedAllies = Math.max(0, Math.min(5, Math.trunc(Number(row.faintedAllies) || 0)));
    const timesHit = Math.max(0, Math.min(6, Math.trunc(Number(row.timesHit) || 0)));
    const key = ["solver", side, mon.pokemon_name, mon.form_name, mon.item, mon.ability, baseForm,
      set.ability || "", mon.nature_name, (mon.bonuses || []).join(","), (mon.moves || []).join("+"),
      mon.defense_stage, mon.sp_defense_stage, mon.status,
      row.itemOff ? "i-" : "i+", row.abilityOff ? "a-" : "a+", faintedAllies, timesHit].join("|");
    let unit = this.unitCache.get(key);
    if (!unit) {
      unit = {
        key, mon, side, species: set.species, form: mon.form_name, item: set.item || "",
        display: `${compact(set.species)}|${compact(mon.form_name)}`,
        baseForm, baseAbility: set.ability || "",
        faintedAllies, timesHit,
      };
      this.unitCache.set(key, unit);
    }
    return this.t.prepare(unit);
  }

  /**
   * The same Pokemon before its stone is used.
   *
   * `prepare` already builds `unit.base` -- the Tournament Test has always known that a stone
   * holder walks in as its base form -- and `baseFormUnit` wraps it. What that wrapper does not
   * carry is the three fields the Solver's own damage branch reads off a unit, so they are added
   * here: without `side` the screens of side 0 would protect both sides, and without the two
   * counters Last Respects and Rage Fist would price at nothing.
   */
  baseUnitFor(unit, side) {
    const bare = this.t.baseFormUnit(unit);
    if (bare === unit) return unit;
    bare.side = side;
    bare.faintedAllies = unit.faintedAllies;
    bare.timesHit = unit.timesHit;
    return this.t.prepare(bare);
  }

  /** Whether this Pokemon is holding a stone its side has not used yet. */
  canMega(state, s, position) {
    const m = state.active[s][position];
    return Boolean(m && !m.out && m.mega && !state.megaUsed[s]);
  }

  /**
   * The board as the turn machinery wants it: `sides[s]` with the ones on the field first (which
   * is what `refill` assumes), `active[s]` pointing into it, and `next[s]` past them.
   *
   * A side may stand with FEWER than the format's count -- a Doubles board where somebody is
   * down to their last Pokemon -- and then the other seat is empty. Empty, not "whoever is next
   * on the bench": seating the first `activeCount` of the list put a BENCH Pokemon on the field,
   * which is a board the game cannot be in, and the report then named a move for a Pokemon the
   * person had left in the back.
   *
   * `next` counted seats the same way, which is why the two errors hid each other: the Pokemon
   * the pointer skipped was the one that had been wrongly seated. They have to move together.
   * Pad the seats without moving the pointer and the first Pokemon on the bench can never be
   * sent out as a replacement at all.
   *
   * Padded with null rather than left short, because `refill` walks `active[s]` by its CURRENT
   * length: a seat that is not there cannot be filled later, so a side standing alone with a
   * Pokemon still on the bench would never get it onto the field.
   */
  buildState(setup) {
    const sides = [];
    const active = [];
    const next = [];
    const megaUsed = [false, false];
    for (let s = 0; s < 2; s += 1) {
      const rows = (setup.sides[s] || []).filter((row) => row && row.set && row.set.species).slice(0, this.bring);
      const onField = rows.filter((row) => row.front).slice(0, this.activeCount);
      const back = rows.filter((row) => !onField.includes(row));
      const ordered = [...onField, ...back];
      const list = ordered.map((row, i) => {
        const mega = this.unitFor(row, i, s);
        // Everything stands in its base form: a stone does nothing until its owner chooses to
        // use it, and choosing is what the search now does. Unless the row says this one has
        // already used it, in which case it stands as the Mega and the side's stone is spent --
        // which is how a game in progress describes a Pokemon that Mega-Evolved on an earlier
        // turn. Without that the opponent searched every line believing it still had its Mega
        // Evolution to come, as a Pokemon with the base form's stats and the wrong Ability.
        const alreadyMega = Boolean(row.mega) && mega !== null && mega !== undefined;
        const unit = alreadyMega ? mega : this.baseUnitFor(mega, s);
        // A board can also be described with a Pokemon ALREADY in its Mega form -- someone
        // recreating the middle of a game -- and then that side's one Mega Evolution is gone.
        if (unit === mega && /^mega\b/i.test(String(mega.form || ""))) megaUsed[s] = true;
        const m = this.t.fresh(unit, s, i < onField.length);
        m.mega = unit === mega ? null : mega;
        m.ix = i;
        m.hp = clamp01(Number(row.hp === undefined ? 100 : row.hp) / 100);
        m.out = m.hp <= 0;
        m.atk = clampStage(Math.trunc(Number(row.atk) || 0));
        m.spa = clampStage(Math.trunc(Number(row.spa) || 0));
        m.spe = clampStage(Math.trunc(Number(row.spe) || 0));
        // THE BOARD'S CONDITION GOES IN THE PROBABILITY SLOT, which is where every live reader
        // looks, and NO BOOLEAN IS SET BESIDE IT -- the convention `play-game.js` already
        // records paying for once: writing both counts the condition twice, so a burn chipped a
        // sixteenth for `st.brn` and another sixteenth for `m.burn` and `statusFree` went
        // negative. At 1 the slot is a fact, and `conditionOf`, `statusFree`, `actionScale`,
        // `actionLost`, the end-of-turn chip and `Solver.drag` all price it from there.
        //
        // The stat side is NOT done here and must not be done twice either: `unitFor` already
        // told the calculator (`mon.status`), which is what halves a burned physical attack and
        // a paralysed Pokemon's Speed. `bakedStatus` is how the engine knows to leave those two
        // alone (`TournamentTest.deal`, `.speed`), and it is also the honest record of what a
        // cure cannot give back.
        const entry = STATUS_EFFECTS[String(row.status || "")] || STATUS_EFFECTS[""];
        // THE GAME'S IMMUNITY AND NOT THE ENGINE'S RELUCTANCE (V578). See `STATUS_IMMUNE`.
        const proof = (this.t.statusProfitOn ? STATUS_IMMUNE : STATUS_PROOF)[entry.slot];
        // A Fire type a board says is burned is not burned, and the same for the other five. The
        // immunity was already asked for the burn and nowhere else.
        const slot = entry.slot && !(proof && m.k[proof]) ? entry.slot : "";
        // THE BOOLEANS, which are not legacy here however much they look it: they are what the
        // board's OWN per-turn path reads, and that path is in this file. `residual` chips
        // `m.psn` and `m.tox`, `thaw` runs `m.frozen`, `TournamentTest.endOfTurn` pays `m.burn`,
        // and `m.idle` is the counter a sleep spends. All of that works and keeps working.
        m.burn = slot === "brn";
        m.sleep = slot === "slp";
        m.psn = slot === "psn";
        m.tox = slot === "tox";
        m.frozen = slot === "frz";
        // ...AND THE PROBABILITY SLOT BESIDE THEM, which four readers of a condition look at and
        // which was left empty: `statusFree` (so a second condition could always be laid on a
        // poisoned Pokemon), `Solver.drag` (so the position score could not see any condition
        // the board arrived with), `actionScale` (so a paralysed Pokemon never lost the one turn
        // in four -- the one mechanic that was missing outright) and `cure_status`, which has
        // nothing to cure if the slot is empty.
        //
        // Writing both is only safe because every PER-TURN reader of the slot stands down for a
        // board condition: `bakedStatus` says so, and `TournamentTest.baked` is the one place
        // that asks. Without that the condition is paid twice -- a burn took an eighth a turn.
        if (slot) m.st[slot] = 1;
        m.bakedStatus = slot;
        // Not `m.k.sleepTurns`: that is how long THIS Pokemon's own sleep move puts somebody
        // ELSE out -- Spore two turns, the rest one -- which is a fact about its moveset and has
        // nothing to do with how long it has been asleep. An Amoonguss carrying Sleep Powder woke
        // a full turn earlier than the identical Amoonguss carrying Spore. A board does not say
        // how many turns are left, so it gets the model's own sleep, which is also what every
        // Pokemon with no sleep move was already getting.
        m.idle = slot === "slp" ? SOLVER_SLEEP_TURNS : 0;
        // A badly poisoned Pokemon has been poisoned for some number of turns already. A board
        // that says how many is believed; one that does not starts where the game starts.
        m.toxTurns = slot === "tox"
          ? (this.t.championsOn ? Math.max(0, Math.trunc(Number(row.toxTurns) || 0)) : Math.max(1, Math.trunc(Number(row.toxTurns) || 1)))
          : 0;
        m.justIn = Boolean(row.justIn);
        // WHICH MOVES IT HAS USED SINCE IT CAME IN (TOURNAMENT_LAST_RESORT). A row that says so --
        // the played game's rebuilt boards, by move NAME because a rolled set's slots differ -- is
        // believed. A described board does not say, so a Pokemon that has been in counts as
        // having spent its first-turn moves: Fake Out and First Impression can only ever be used
        // on its first turn, so anything that has stood a turn has either used them or lost them.
        // That is what makes Fake Out + Last Resort ready from a board, and leaves a Last Resort
        // beside three other moves waiting, as the game does.
        m.used = 0;
        const usedNames = Array.isArray(row.used) ? new Set(row.used.map((n) => String(n))) : null;
        m.u.moves.forEach((info, slot) => {
          if (!info?.name) return;
          const spent = usedNames ? usedNames.has(info.name) : (!m.justIn && (info.key === "fakeout" || info.key === "firstimpression"));
          if (spent) m.used |= 1 << slot;
        });
        // Protected on the turn just ended, so it cannot protect on this one (TOURNAMENT_GUARD).
        // `slotCandidates` reads this; without it every searched board offered Protect again.
        m.guardedLast = Boolean(row.guardedLast);
        // A Taunt still running (CHAMPIONS_RULES), and how many turns of it are left.
        m.tauntTurns = Math.max(0, Math.trunc(Number(row.tauntTurns) || 0));
        m.taunted = m.tauntTurns > 0;
        // A Choice item's lock, by move name (CHAMPIONS_RULES).
        if (typeof row.choiceLock === "string" && row.choiceLock) m.choiceLock = row.choiceLock;
        if (typeof row.lastMove === "string") m.lastMove = row.lastMove;
        if (typeof row.encoreMove === "string" && row.encoreMove && Number(row.encoreTurns) > 0) {
          m.encoreMove = row.encoreMove;
          m.encoreTurns = Math.trunc(Number(row.encoreTurns));
        }
        // How many protecting moves in a row, ending last turn (CHAMPIONS_RULES). A row that
        // only says it protected last turn is a run of one.
        m.guardChain = Math.max(0, Math.trunc(Number(row.guardChain) || (row.guardedLast ? 1 : 0)));
        // THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES): `PlayGame.rowOf` says why each.
        // A disabled move is named, and found again here by name, as the Choice lock is.
        m.perish = Math.max(0, Math.trunc(Number(row.perish) || 0));
        m.drowsy = Math.max(0, Math.trunc(Number(row.drowsy) || 0));
        m.subHp = Math.max(0, Math.min(1, Number(row.subHp) || 0));
        m.allySwitchChain = Math.max(0, Math.trunc(Number(row.allySwitchChain) || 0));
        // A recharge still owed after a Hyper Beam, and a Throat Chop still running: end-of-turn
        // ticks, as the engine counts them (`champions-moves.js`).
        m.mustRecharge = Math.max(0, Math.min(2, Math.trunc(Number(row.mustRecharge) || 0)));
        m.throatChop = Math.max(0, Math.min(2, Math.trunc(Number(row.throatChop) || 0)));
        if (typeof row.disabledMove === "string" && row.disabledMove && Number(row.disabledTurns) > 0) {
          const slot = m.u.moves.findIndex((info) => info?.name === row.disabledMove);
          if (slot >= 0) {
            m.disabledSlot = slot;
            m.disabledTurns = Math.trunc(Number(row.disabledTurns));
          }
        }
        if (Number(row.lastKind) > 0) m.lastKind = Math.trunc(Number(row.lastKind));
        if (Number.isInteger(row.lastAimS) && Number.isInteger(row.lastAimSeat)) {
          m.lastAimS = row.lastAimS;
          m.lastAimSeat = row.lastAimSeat;
        }
        // A Focus Sash breaks once and a Sitrus Berry is eaten once. `fresh` sets both from the
        // KIT -- a fact about the set, not about this battle -- so a board describing a game in
        // progress has to be able to say they are gone.
        if (row.sash !== undefined) m.sash = Boolean(row.sash);
        if (row.berry !== undefined) m.berry = Boolean(row.berry);
        // The same for an Oran Berry and for a cure berry (Lum, Chesto, Cheri, Pecha, Rawst,
        // Aspear). `cure` is clamped to 0..1 rather than coerced to a boolean because it is a
        // SHARE -- a condition is a probability and the berry is spent in proportion -- and a
        // boolean would hand a half-spent berry back whole.
        if (row.oran !== undefined) m.oran = Boolean(row.oran);
        if (row.cure !== undefined) m.cure = Math.min(1, Math.max(0, Number(row.cure) || 0));
        // A board describing a game in progress can say a Pokemon is confused. There is no
        // boolean for it beside `m.burn` and the rest, because a confusion is a volatile and
        // the share IS the state -- so it goes straight into the probability slot.
        if (row.confused !== undefined && m.st) m.st.cnf = clamp01(Number(row.confused) || 0);
        // PP as the board left them, and the Leppa Berry if it is still in hand. Clamped to
        // each move's own maximum, so a board cannot describe a move with more PP than it has.
        if (Array.isArray(row.pp) && Array.isArray(m.pp)) {
          for (let i = 0; i < m.pp.length; i += 1) {
            if (row.pp[i] === undefined) continue;
            m.pp[i] = Math.max(0, Math.min(m.pp[i], Math.trunc(Number(row.pp[i]) || 0)));
          }
        }
        if (row.leppa !== undefined) m.leppa = Boolean(row.leppa);
        if (row.rberry !== undefined) m.rberry = Boolean(row.rberry);
        // An item already used up, and the Speed Unburden is giving for it (ITEM_TRIGGERS).
        // Without these every board the opponent searched handed a Sneasler its seed back and
        // planned against it at half the Speed it really had.
        if (row.itemGone !== undefined) m.itemGone = Boolean(row.itemGone);
        if (row.unburden !== undefined) m.unburden = Boolean(row.unburden);
        if (row.critStage !== undefined) m.critStage = Math.max(0, Math.trunc(Number(row.critStage) || 0));
        // Already on the field, so already entered: the board describes a game in progress and
        // its entry Abilities resolved before the person described it. Without this the first
        // searched turn re-ran every one of them, which re-applied Intimidate and let a Drought
        // or Drizzle holder overwrite the Weather chosen in the Field popup.
        //
        // TWO FLAGS, because the sentence above is only true of THIS stay on the field, while
        // `entered` is also read as "the opponent has seen this Pokemon" (`PlayGame.revealed`)
        // and must never be taken back. `entryDone` is the one that means "its entry Ability has
        // already fired where it is standing now", and `applySwitches` clears it on the way out
        // -- so a Pokemon that goes back and later returns sets its weather again, which is what
        // the game does and what a single never-cleared flag made impossible.
        if (i < onField.length) { m.entered = true; m.entryDone = true; m.entryFired = true; }
        // Part-way through a two-turn move. The live board can be in the middle of one, and a
        // rebuilt board that cannot say so hands the opponent a Pokemon that is free to do
        // anything -- and a Fly user that is standing there to be hit. `hidden` is not carried
        // because it follows from the move: only `charge_then` stays on the field.
        if (row.charging) {
          const slot = (m.u.moves || []).findIndex((info) => info && info.key === String(row.charging));
          if (slot >= 0) {
            m.charging = String(row.charging);
            m.chargeSlot = slot;
            // The seat it was aimed at, so a rebuilt board keeps the lock. A board that does
            // not say leaves it at -1, which reads as "no single target" and gives back the
            // free choice -- the old behaviour, for a board that cannot say better.
            if (row.chargeTarget !== undefined) {
              const seat = Math.trunc(Number(row.chargeTarget));
              m.chargeTarget = Number.isFinite(seat) && seat >= 0 ? seat : -1;
            }
            m.hidden = String(m.u.moves[slot].charge?.op || "") !== "charge_then";
          }
        }
        // Carrying the Electric Boost (Charge). Same reason as `charging` above: a live board
        // can be in the middle of one, and a rebuilt board that cannot say so prices the
        // opponent's next Electric move at half what it will really do.
        if (row.charged) m.charged = true;
        // Inside Dondozo's mouth (TOURNAMENT_COMMANDER), when the row says so. A played game's
        // rebuilt board always says, either way; a described board never does, and is settled
        // below once both seats are known.
        if (row.commanding === true && this.t.commanderOn) m.commanding = true;
        // The Defense stage this line has added, on top of the one the board was set up with.
        m.def = 0;
        // Which Pokemon this is, for the whole line. `ix` is where it is STANDING and a switch
        // changes it; this never changes, so the trace can tell what happened to whom.
        m.tag = i;
        return m;
      });
      sides.push(list);
      // The seats, in order, and an empty one is null. `list` is the ones on the field followed
      // by the bench, so the first `onField.length` of it are exactly the ones standing.
      active.push(Array.from({ length: this.activeCount }, (_, i) => (i < onField.length ? list[i] : null)));
      // COMMANDER ON A DESCRIBED BOARD (TOURNAMENT_COMMANDER). A Tatsugiri and a Dondozo standing
      // together are a pair in any position the game can reach: Commander fires the moment the
      // two meet, and nothing ends it but Dondozo leaving. A board that cannot say so -- the
      // Solver page has no switch for it -- is given the pair AND Dondozo's +2 on top of the
      // stages it describes. A row that does say (`commanding`, true or false: the played game's
      // rebuilt boards always do, and their stages already include the boost) is taken as it is.
      if (!rows.some((row) => typeof row.commanding === "boolean")) this.t.formCommand?.(active, s, null);
      // The bench begins where the field ends -- the number of Pokemon STANDING, not the number
      // of seats the format has.
      next.push(onField.length);
    }
    const field = setup.field || {};
    // Everything the board itself does not carry -- screens, Friend Guard, the rule switches and
    // the two conditional counters -- is handed to the damage calculation instead, which is the
    // only reader that can honour it (`TournamentTest.solverField`).
    // THE BENCH, for the two things that need it and are handed only the field: Revival
    // Blessing (who is down) and a pivot move (is there anybody to switch to). Set here beside
    // `solverField`, which is the same kind of side-channel and is set in the same place.
    this.t.benchPool = sides;
    // FRIEND GUARD ONLY, now. It is an ABILITY and not a screen: it cannot be set, broken or
    // run out, so it is a fact about the board for the whole run and belongs here. The three
    // screens moved to `board.sc`, because every one of those three things happens to them.
    this.t.solverField = {
      friendGuard: [Boolean(field.friendGuard?.[0]), Boolean(field.friendGuard?.[1])],
    };
    const board = {
      // BOARD_WEATHERS and BOARD_TERRAINS are the engine's own order. A list of the same words in
      // a different order is not the same list: these are indices.
      w: Math.max(0, BOARD_WEATHERS.indexOf(String(field.weather || "None"))),
      t: Math.max(0, BOARD_TERRAINS.indexOf(String(field.terrain || "None"))),
      // Turns remaining, not flags: a board recreated from the middle of a game is as likely to
      // have one turn of Trick Room left as a full four, and which of the two it is decides
      // whether a line can outlast it. `fieldTurns` is what keeps an older caller -- one that
      // only ever said whether the thing was up -- on the board it used to get.
      tw: [fieldTurns("tailwind", field.tailwind?.[0]), fieldTurns("tailwind", field.tailwind?.[1])],
      tr: fieldTurns("trickRoom", field.trickRoomTurns, Boolean(field.trickRoom)),
      // Weather and terrain, the same way (TOURNAMENT_FIELD_TURNS). ZERO MEANS NO TIMER, not
      // "gone": a Tournament Test board with a PINNED field must not have it rained off after
      // five turns, and under rule 0 every count stays 0 so nothing expires anywhere -- which
      // is exactly the board every caller older than this rule was getting.
      wt: this.t.fieldTurnsOn ? fieldTurns("weather", field.weatherTurns,
        String(field.weather || "None") !== "None") : 0,
      tt: this.t.fieldTurnsOn ? fieldTurns("terrain", field.terrainTurns,
        String(field.terrain || "None") !== "None") : 0,
      // Entry hazards, packed one integer a side (TOURNAMENT_HAZARDS). A described board can
      // say what is already down -- that is what the Solver page's own hazard switches mean --
      // and a game that has not laid any starts at nothing.
      hz: [hazardsFrom(field.hazards?.[0]), hazardsFrom(field.hazards?.[1])],
      // THE SCREENS, packed one integer a side the way the hazards are (turns, not flags). They
      // used to live on `solverField`, which is set once for a whole run -- so the board could
      // not change them, `screen` and `clear_screen` could not be runnable, and Reflect could
      // not be clicked at all. The page's own three switches are what seeds them, and a board
      // that says how many turns are left is believed.
      sc: [screensFrom(field, 0), screensFrom(field, 1)],
      trBy: field.trickRoom ? 0 : -1,
      wide: 0,
      quick: 0,
    };
    // `entrySpeedOf`, not `u.entrySpeed`: that field is null for everything that is not a stone
    // holder, so this read 0 for an ordinary side and judged whichever side happened to carry a
    // stone the faster one. Now that nothing stands in its Mega form it would have been 0 for
    // both sides always, and `planSide` reads it for its Trick Room and setup decisions.
    const mean = (list) => {
      const live = list.filter(alive);
      return live.length ? live.reduce((sum, m) => sum + this.t.entrySpeedOf(m.u), 0) / live.length : 0;
    };
    const slower = [mean(sides[0]) < mean(sides[1]), mean(sides[1]) < mean(sides[0])];
    return { sides, active, next, board, slower, megaUsed };
  }

  /** A copy that a line can be played on without touching the board it came from. */
  cloneState(base) {
    // `st` AND `pp` ARE MUTABLE AND WERE SHARED BY EVERY CLONE. A spread copies the reference,
    // so the seven condition slots and the four PP counters were one object between a board and
    // every board searched from it: a Thunder Wave landed in one line paralysed the same Pokemon
    // on every other line, a Spore put it to sleep on all of them, a Toxic's counter ran on all
    // of them at once, and the PP one line spent was spent on all the rest. Measured by setting
    // `brn` on a clone and reading it back off the original -- it came back 1.
    //
    // The two mutable fields are named rather than deep-copied, because `u`, `k` and `mega` are
    // the prepared unit, its kit and its Mega form: read-only, and shared on purpose. A deep
    // copy would rebuild those on every clone, and the search makes millions.
    //
    // `why` and `paid` are DROPPED rather than copied. They are the third mutable field
    // (`TournamentTest.chargeWhy`) and the only one a clone has no use for: nothing in a search
    // reads why a board's health moved, and a shared array would let a searched line push onto
    // the real game's record. Nothing clones inside a played turn today, which is the only
    // window in which they are written at all -- dropped here so that stays true if something
    // does.
    const sides = base.sides.map((list) => list.map((m) => ({
      ...m,
      st: m.st ? { ...m.st } : m.st,
      pp: Array.isArray(m.pp) ? [...m.pp] : m.pp,
      why: null,
      paid: null,
    })));
    const active = base.active.map((row, s) => row.map((m) => (m ? sides[s][m.ix] : null)));
    return {
      sides,
      active,
      next: [...base.next],
      // `hz` copies the way `tw` does, and for the same reason: a shared reference would
      // put one searched line's Stealth Rock on every other board (TOURNAMENT_HAZARDS).
      // `sc` copies the way `hz` and `tw` do, and for the same reason: a shared array would put
      // one searched line's Reflect on every other board.
      board: {
        ...base.board,
        tw: [...base.board.tw],
        hz: [...(base.board.hz || [0, 0])],
        sc: [...(base.board.sc || [0, 0])],
      },
      slower: [...base.slower],
      // Copied, not shared: one line's Mega Evolution must not be spent for every other line.
      megaUsed: [...base.megaUsed],
    };
  }

  // --- the action space ------------------------------------------------------------------

  label(unit) {
    return this.ev.displayName
      ? this.ev.displayName(unit.species, unit.form) || unit.form || unit.species
      : unit.form || unit.species;
  }

  /**
   * Everything one Pokemon on the field could do this turn, best first.
   *
   * Only the actions the turn machinery knows how to resolve are offered: a move it cannot model
   * is not in the list rather than in the list doing nothing. `value` is a rough ordering, used
   * only to decide which actions survive the per-slot cut -- the search itself ignores it.
   */
  slotCandidates(state, s, position, { cap = TOP_PER_SLOT } = {}) {
    const m = state.active[s][position];
    if (!alive(m)) return [{ kind: 0, label: "", value: 0, wait: true }];
    const t = this.t;
    // INSIDE DONDOZO'S MOUTH (TOURNAMENT_COMMANDER): no move, no switch, nothing to choose. The
    // wait carries `commanding` so the played game can tell the player why the slot is empty.
    // Feature-tested for the reason `lastResortReady` is: this file and tournament-test.js are
    // cached apart.
    if (m.commanding && t.commanderOn) return [{ position, kind: 0, label: "", value: 0, wait: true, commanding: true }];
    // RECHARGING after a Hyper Beam landed (CHAMPIONS_RULES): nothing is asked -- no move and no
    // switch. The wait carries `recharge`, so the played game can say why, and `planFor` makes
    // it the turn it loses.
    if (t.championsOn && m.mustRecharge > 0) return [{ position, kind: 0, label: "", value: 0, wait: true, recharge: true }];
    const u = m.u;
    const k = m.k;
    const foes = state.active[1 - s];
    const mine = state.active[s];
    // A Tatsugiri inside Dondozo's mouth is not a foe anybody can aim at.
    const liveFoes = foes.map((f, i) => [f, i]).filter(([f]) => alive(f) && !(f.commanding && t.commanderOn));
    const out = [];
    const add = (entry) => out.push({ position, ...entry });

    // Part-way through a two-turn move (TOURNAMENT_CHARGE): the only thing on offer is landing
    // it. A charge cannot be abandoned for something else, so every other action -- including
    // Protect and switching out -- is off the list, and this returns BEFORE they are built.
    // WHICH foe it lands on is still a real choice, so a spread move offers one action and a
    // single-target one offers a target apiece, exactly as the ordinary attack path below does.
    if (m.charging && m.chargeSlot >= 0 && u.moves[m.chargeSlot]) {
      const info = u.moves[m.chargeSlot];
      const slot = m.chargeSlot;
      if (info.spread) {
        const frac = liveFoes.reduce((sum, [foe]) => sum + t.hitOn(m, foe, slot, state.board).frac, 0);
        add({ kind: ATTACK, slot, target: -1, move: info.name, spread: true, value: frac * 10 });
      } else {
        // LOCKED TO THE SEAT IT WAS AIMED AT. A charging Pokemon attacks the slot it chose;
        // offering a target apiece let the target be moved between starting the move and
        // landing it, which the game does not allow. The one exception is the original
        // target being GONE -- the game picks a new one then, so the free choice comes back
        // and only then.
        const locked = m.chargeTarget >= 0 && alive(foes[m.chargeTarget])
          ? liveFoes.filter(([, fp]) => fp === m.chargeTarget)
          : liveFoes;
        for (const [foe, fp] of locked) {
          add({ kind: ATTACK, slot, target: fp, move: info.name, value: t.hitOn(m, foe, slot, state.board).frac * 10 });
        }
      }
      return out.length ? out : [{ kind: 0, label: "", value: 0, wait: true }];
    }

    const lockedTo = typeof t.choiceLockOf === "function" ? t.choiceLockOf(m) : "";
    // THROAT CHOPPED (CHAMPIONS_RULES): no sound move can be chosen while it lasts.
    const chopped = (info) => Boolean(t.championsOn && m.throatChop > 0 && info?.sound);
    const lockHolds = lockedTo && u.moves.some((info, slot) => info?.name === lockedTo && t.hasPp(m, slot) && !t.slotDisabled(m, slot)
      && !(t.championsOn && (m.taunted || m.k.assaultVest) && !info.physical && !info.special) && !chopped(info));
    if (lockedTo && !lockHolds) m.choiceLock = -1;
    // HELD BY AN ENCORE (CHAMPIONS_RULES): the move it must repeat, and switching -- while that
    // move can still be chosen. One that cannot (out of PP, or a status move under a Taunt)
    // lets go of the list, as the Choice lock does; the Encore itself still runs out its turns.
    const encoredTo = t.championsOn && m.encoreTurns > 0 && typeof m.encoreMove === "string" ? m.encoreMove : "";
    const encoreHolds = encoredTo && u.moves.some((info, slot) => info?.name === encoredTo && t.hasPp(m, slot) && !t.slotDisabled(m, slot)
      && !((m.taunted || m.k.assaultVest) && !info.physical && !info.special) && !chopped(info));
    u.moves.forEach((info, slot) => {
      if (!info || !info.name) return;
      // Out of PP, out of the list (TOURNAMENT_PP). With the rule off this is always true,
      // so the list is exactly the one every caller had.
      if (!t.hasPp(m, slot)) return;
      // Shut off by a Cursed Body (TOURNAMENT_ABILITY_OPS), the same way and in the same place.
      if (t.slotDisabled(m, slot)) return;
      // Last Resort before every other move has been used since it came in
      // (TOURNAMENT_LAST_RESORT). Always true for every other move and with the rule off.
      // Feature-tested: this file and tournament-test.js are cached apart for up to four hours,
      // and a fresh solver.js meeting a stale engine must not throw on every move.
      if (typeof t.lastResortReady === "function" && !t.lastResortReady(m, slot)) return;
      // TAUNTED, OR HOLDING AN ASSAULT VEST: no status move can be chosen at all
      // (CHAMPIONS_RULES). The game greys them out; this offered them and the move then failed,
      // or -- for the Vest -- simply worked.
      // The game's test is the CATEGORY, not "the engine prices it as an attack": Fake Out and
      // Explosion are physical, so a Taunt or a Vest leaves them alone.
      if (t.championsOn && (m.taunted || m.k.assaultVest) && !info.physical && !info.special) return;
      if (chopped(info)) return;
      // LOCKED BY A CHOICE ITEM (CHAMPIONS_RULES): the one move it has been using, and switching.
      // Only while that move can still be chosen -- the game would make it Struggle, which this
      // engine has no move for, so a lock that has nothing left to offer lets go instead.
      if (lockedTo && info.name !== lockedTo) return;
      if (encoreHolds && info.name !== encoredTo) return;
      // An Encore into a Fake Out after its first turn: the game has it use the move and fail.
      if (encoreHolds && info.key === "fakeout" && !m.justIn) {
        add({ kind: FAKE_OUT, slot, target: liveFoes[0]?.[1] ?? 0, move: info.name, pr: 3, value: 0, spent: true });
        return;
      }
      const key = info.key;
      if (key === "fakeout") {
        if (!m.justIn) return;
        for (const [foe, fp] of liveFoes) {
          // FLINCH-PROOF IS NOT UNTARGETABLE. Inner Focus, Own Tempo, Shield Dust and Covert
          // Cloak stop the flinch and nothing else: Fake Out is a 40 BP priority attack and it
          // still lands. This used to `continue`, which deleted the action entirely -- the
          // player picked the move, was offered one of the two foes and had no way to learn
          // why. Reported as "why can't I target Dragonite with Fake Out?"; that Dragonite had
          // Inner Focus. The flinch is now refused in tournament-test.js, where it belongs,
          // instead of by refusing to let the move be chosen at all.
          const frac = t.hitOn(m, foe, slot, state.board, false).frac;
          const proof = foe.k.flinchProof;
          if (frac <= 0) {
            // Same rule as the ordinary attacks below: a Fake Out a Ghost is immune to still
            // flinches whatever is switched into that slot, so the player keeps the option.
            if (cap === 0) add({ kind: FAKE_OUT, slot, target: fp, move: info.name, value: 0, noEffect: true });
            continue;
          }
          // Priced as the plain priority attack it is when the flinch cannot happen, so the
          // search stops valuing a flinch-proof foe as a free turn of denial.
          add({ kind: FAKE_OUT, slot, target: fp, move: info.name,
            value: proof ? frac * 10 : 6 + t.threatTo(foe, mine, state.board) });
        }
        return;
      }
      // EXPLOSION, SELF-DESTRUCT, MISTY EXPLOSION (CHAMPIONS_RULES): an attack the planner never
      // takes (`info.attack` leaves them out), offered here with their price. The user is gone
      // whatever happens and the partner is hit as well, so the shortlist value is what it does
      // to the foes less what it does to the partner and what the user was still worth. The
      // search then plays it out like any other attack; the person playing always has it.
      if (t.championsOn && info.selfKo === "always") {
        const hits = liveFoes.reduce((sum, [foe]) => sum + t.hitScore(t.hitOn(m, foe, slot, state.board).frac, foe), 0);
        const partner = info.allyHit ? t.partnerOf(m, mine) : null;
        const friendly = partner ? t.hitScore(t.hitOn(m, partner, slot, state.board).frac, partner) : 0;
        const value = hits - friendly - (2 + 8 * Math.max(0, m.hp));
        if (value > 0 || cap === 0) {
          add({ kind: ATTACK, slot, target: info.spread ? -1 : (liveFoes[0]?.[1] ?? 0), move: info.name,
            spread: Boolean(info.spread), value: Math.max(0, value) });
        }
        return;
      }
      if (info.attack || key === "firstimpression") {
        if (key === "firstimpression" && !m.justIn) return;
        if (info.spread) {
          const frac = liveFoes.reduce((sum, [foe]) => sum + t.hitOn(m, foe, slot, state.board).frac, 0);
          if (frac > 0) add({ kind: ATTACK, slot, target: -1, move: info.name, spread: true, value: frac * 10 });
          // Every foe standing is immune to it -- an Earthquake into two Flying types. It still
          // hits whatever comes down into either slot, so the player keeps the option.
          else if (cap === 0) add({ kind: ATTACK, slot, target: -1, move: info.name, spread: true, value: 0, noEffect: true });
          return;
        }
        // A move that shares its hits out has no target to CHOOSE: both foes are hit whichever
        // one is named, so it is one option worth both halves rather than two identical options
        // worth half each. (Dragon Darts; `splitsHits` is false in Singles and with one foe
        // standing, where both darts go into the one target and the loop below is right.)
        // `dartLands` is the basis resolution uses: a foe that cannot take a dart (immune,
        // behind a Protect, away mid-Fly) does not get one, and the other foe takes both --
        // which is the ordinary per-foe loop below, not this branch.
        const takers = t.splitsHits(info)
          ? liveFoes.filter(([foe]) => t.dartLands(m, foe, slot, state.board, info))
          : [];
        if (takers.length > 1) {
          let shared = 0;
          for (const [foe] of takers) shared += t.hitScore(t.dart(t.hitOn(m, foe, slot, state.board)).frac, foe);
          if (shared > 0) add({ kind: ATTACK, slot, target: -1, move: info.name, value: shared });
          else if (cap === 0) add({ kind: ATTACK, slot, target: -1, move: info.name, value: 0, noEffect: true });
          return;
        }
        for (const [foe, fp] of liveFoes) {
          const hit = t.hitOn(m, foe, slot, state.board);
          if (hit.frac <= 0) {
            // A move the Pokemon standing there is immune to is still a legal choice, and
            // sometimes the right one: the opponent may switch something into that slot before
            // it lands, and a Normal move aimed at a Ghost becomes a Normal move aimed at
            // whatever replaced it. Offered on the UNCUT list only -- that is the player's own
            // (`PlayGame.options`), where every legal action belongs. The search keeps pruning
            // it, because for the search the board is fixed and the damage really is zero.
            if (cap === 0) {
              add({ kind: ATTACK, slot, target: fp, move: info.name, value: 0, noEffect: true });
            }
            continue;
          }
          add({ kind: ATTACK, slot, target: fp, move: info.name, value: t.hitScore(hit.frac, foe) });
        }
        return;
      }
      // --- the status moves the turn machinery resolves ---------------------------------
      if (t.protectMoves.has(key)) {
        // CHAMPIONS_RULES: a Protect straight after a protecting move is a legal choice that
        // works one time in three (one in nine after two...), and `plannedTurn` rolls it. The
        // person playing is offered it (`cap === 0` is their own uncut list); the search is not,
        // because a board with no roll to hand counts it as failing.
        const chained = t.championsOn ? (m.guardChain || 0) > 0 : t.guardRule >= 1 && m.guardedLast;
        if (chained) {
          if (t.championsOn && cap === 0) {
            const odds = 3 ** (m.guardChain || 1);
            add({ kind: PROTECT, slot, move: info.name, value: 4 / odds, odds: `1 in ${odds}` });
          }
          return;
        }
        add({ kind: PROTECT, slot, move: info.name, value: 4 });
        return;
      }
      if (key === "wideguard" && this.activeCount > 1) { add({ kind: WIDE_GUARD, slot, move: info.name, value: 2 }); return; }
      if (key === "quickguard") { add({ kind: QUICK_GUARD, slot, move: info.name, value: 1.5 }); return; }
      if (key === "helpinghand" && this.activeCount > 1) {
        const partner = t.partnerOf(m, mine);
        if (partner) add({ kind: HELPING_HAND, slot, move: info.name, partner: mine.indexOf(partner), value: 3 });
        return;
      }
      if (key === "tailwind") { add({ kind: TAILWIND, slot, move: info.name, pr: k.prankster ? 1 : 0, value: state.board.tw[s] > 0 ? 0.2 : 5 }); return; }
      if (key === "trickroom") { add({ kind: TRICK_ROOM, slot, move: info.name, pr: k.prankster ? -6 : -7, value: 5 }); return; }
      // +2, ON THE ACTION. Every copy a played game makes of an action (`PlayGame.options`,
      // `reportPooled`) writes a priority it does not find as 0, so a Follow Me or a Rage Powder
      // with none of its own resolved at 0 in /play/ and a fast attacker hit the partner first.
      if (t.redirectMoves.has(key) && this.activeCount > 1) { add({ kind: REDIRECT, slot, move: info.name, pr: (info.priority || 2) + (k.prankster ? 1 : 0), value: 2.5 }); return; }
      if (k.sleep === slot) {
        for (const [foe, fp] of liveFoes) {
          // The person playing may still aim it there (`cap === 0`): the slot can change hands
          // before it lands, and finding out it fails is theirs to do (CHAMPIONS_RULES).
          if ((foe.k.sleepProof || (k.powder && foe.k.powderProof)) && !(t.championsOn && cap === 0)) continue;
          add({ kind: SLEEP, slot, target: fp, move: info.name, value: 4 + (k.sleepTurns || 0) });
        }
        return;
      }
      if (k.taunt === slot) {
        for (const [foe, fp] of liveFoes) {
          if (foe.k.tauntProof) continue;
          add({ kind: TAUNT, slot, target: fp, move: info.name, pr: k.prankster ? 1 : 0, value: 3 });
        }
        return;
      }
      if (k.encore === slot) {
        for (const [foe, fp] of liveFoes) add({ kind: ENCORE, slot, target: fp, move: info.name, pr: k.prankster ? 1 : 0, value: 2.5 });
        return;
      }
      if (k.wisp === slot) {
        for (const [foe, fp] of liveFoes) {
          // A Guts holder CAN be burned under CHAMPIONS_RULES, and a person may want to; the
          // search keeps declining it, because the burn is a gift there.
          if (foe.k.burnProof && !(t.championsOn && cap === 0)) continue;
          add({ kind: BURN, slot, target: fp, move: info.name, pr: k.prankster ? 1 : 0, value: 3 });
        }
        return;
      }
      if (k.lowers.includes(slot)) {
        if (info.spread) add({ kind: LOWER, slot, target: -1, move: info.name, spread: true, value: 2.5 });
        else for (const [, fp] of liveFoes) add({ kind: LOWER, slot, target: fp, move: info.name, pr: k.prankster && !info.damaging ? 1 : 0, value: 2 });
        return;
      }
      // --- EVERY OTHER STATUS MOVE, STRAIGHT OFF THE EFFECTS REGISTRY --------------------
      //
      // Reaching here means none of the kinds above claimed this move, so the search has no
      // bid for it -- a Thunder Wave, a Toxic, a Nasty Plot, a Recover, a Stealth Rock. These
      // used to be generated for the PLAYER only, in `PlayGame.slotActions`, which left the
      // opponent unable to choose a move the player could: it never paralysed, never poisoned,
      // never set up and never healed.
      //
      // It belongs here because this is the one action generator the search and the player
      // share. It is NOT in `TournamentTest.planSide`, which is the planner the recorded parity
      // vectors and the published scores run through, and which this method never touches.
      for (const entry of this.effectActions(m, slot, info, state, s, cap)) add(entry);
    });

    // Switches resolve before every move, so they are offered whatever else this Pokemon has.
    //
    // "On the bench" is asked of the field, not of the index. `sides` is NOT kept with the ones
    // standing at the front of it: `refill` takes the next unused Pokemon and advances a pointer
    // rather than moving it up, so after a replacement comes in, a Pokemon that is standing can
    // still be sitting at a high index -- and it was then offered as something to switch TO. The
    // line that followed had the same Pokemon on the field twice, which is not a board the game
    // can reach, and the report of it read the same name in both of a side's slots.
    //
    // Walking the whole list rather than from `activeCount` also fixes the mirror of that: a
    // Pokemon really on the bench can sit at a low index after a switch swapped it down, and
    // those were never offered at all.
    // A Dondozo with a Tatsugiri in its mouth cannot switch out (TOURNAMENT_COMMANDER).
    const locked = typeof t.commandLocked === "function" && t.commandLocked(m, state.active);
    for (let i = 0; i < state.sides[s].length && !locked; i += 1) {
      const back = state.sides[s][i];
      if (!alive(back)) continue;
      if (state.active[s].includes(back)) continue;
      add({ kind: SWITCH, into: i, move: `→ ${this.label(back.u)}`, value: 1 });
    }

    if (!out.length) out.push({ position, kind: 0, value: 0, wait: true });
    out.sort((a, b) => b.value - a.value);
    // The search keeps a shortlist; a person playing the game is entitled to every move their
    // Pokemon really has, so the caller can ask for the whole list.
    const kept = cap > 0 ? out.slice(0, cap) : out;
    // Mega Evolution does not take the turn, so it is not an action of its own: it is a flag on
    // whatever this Pokemon was going to do anyway. Added AFTER the cut so that offering the
    // choice never pushes a real move off the list -- the Pokemon keeps every option it had, and
    // gains the same options again with the stone used.
    //
    // Not on a switch: a Pokemon that is leaving the field does not Mega Evolve on its way out.
    if (!this.canMega(state, s, position)) return kept;
    const evolving = kept
      .filter((a) => a.kind !== SWITCH && !a.wait)
      .map((a) => ({ ...a, mega: true }));
    if (!evolving.length) return kept;
    // ...AND IT IS NORMALLY NOT A CHOICE AT ALL. A Mega form is the same Pokemon with a hundred
    // more base stat points, so for the search "hold the stone back" is an arm that cannot win:
    // searching it spends half of this slot's budget proving that twice over, and on a close
    // board the noise of the losing half is what decides between two real moves. Measured, the
    // base-form arms were still being named on boards where the Mega was plainly better.
    //
    // THE ONE REAL DECISION IS TIMING, AND ONLY A FIELD-SETTING MEGA HAS IT. `megaEnter` sets
    // weather and terrain again, so when and whether to evolve decides whose weather is on the
    // board -- Mega Charizard Y's Drought over a Drizzle, Mega Tyranitar's Sand refreshed to
    // five turns -- and that is worth both arms and the depth the forced ones give back. Terrain
    // is asked beside weather because `megaEnter` treats the two the same; nothing in the game
    // currently gains a terrain Ability from a stone, and the rule should not have to be found
    // again if something does.
    //
    // The other exception is WHICH of two stone holders gets the one stone. That is a genuine
    // choice between the two seats, and forcing both would leave `jointsFor` -- which refuses a
    // joint holding two Mega Evolutions -- with no joint at all for this side.
    const megaKit = m.mega?.kit;
    const setsField = Boolean(megaKit?.weather || megaKit?.terrain);
    const rival = state.active[s].some((other, seat) =>
      seat !== position && other && !other.out && other.mega);
    // Only the base-form MOVES go; the switches stay, because a Pokemon leaving the field does
    // not use its stone and "go back instead" is not the same decision as "evolve or not". The
    // first version of this returned `evolving` alone and quietly took switching out away from
    // every stone holder.
    if (cap > 0 && !setsField && !rival) {
      return [...kept.filter((a) => a.kind === SWITCH || a.wait), ...evolving];
    }
    return [...kept, ...evolving];
  }

  /**
   * A move the search has no kind for, as an action it can actually choose.
   *
   * Three gates, each of which was a real bug before it was there:
   *   * an ATTACK already has a kind, so a damaging move is never missing for want of one.
   *     Without this, Fake Out came back as a free certain flinch with no damage and none of
   *     the gates that go with it, and a Thunderbolt aimed at a Ground type still paralysed it.
   *   * a move the kit records IS priced, so its absence is a rule of the game -- Protect
   *     cannot be used twice running -- and handing it back hands back the rule.
   *   * every one of its ops has to be runnable, not merely one of them. Rest is
   *     cure_status + heal + sleep: running the two we have would heal it to full and then
   *     fail to sleep, which is the opposite of what Rest is for.
   */
  effectActions(m, slot, info, state, s, cap) {
    if (info.damaging || info.attack) return [];
    if (!this.t.hasPp(m, slot) || this.t.slotDisabled(m, slot)) return [];
    const ops = info.fx || [];
    if (!ops.length || !ops.every((fx) => RUNNABLE_OPS.has(String(fx.op || "")))) return [];
    const value = this.effectValue(m, info, ops, state, s);
    // AFTER YOU, QUASH, INSTRUCT (CHAMPIONS_RULES) are priced per target below.
    const either = this.t.championsOn && ops.some((fx) => fx.target === "any");
    // Worth nothing on this board -- a Recover at full health, a weather already up. The person
    // playing keeps the option anyway (`cap === 0` is their own uncut list, where every legal
    // move belongs); the search drops it, because for the search the board is fixed.
    if (value <= 0 && cap > 0 && !either) return [];
    const pr = (info.priority || 0) + (m.k.prankster ? 1 : 0);
    const aimed = ops.some((fx) => AIMED_AT_FOE.has(String(fx.target || "")));
    if (!aimed) return [{ kind: EFFECT, slot, ops, move: info.name, target: null, pr, value }];
    const out = [];
    // AFTER YOU, QUASH, INSTRUCT (CHAMPIONS_RULES): aimed at a foe or at the partner, and worth a
    // different thing at each -- so each target is priced on its own (`aimedValue`), and the
    // partner is an action of its own, `partner` its seat (`planFor` reads it).
    state.active[1 - s].forEach((foe, i) => {
      if (!alive(foe)) return;
      const worth = either ? this.aimedValue(m, ops, state, s, foe, false) * this.t.accuracyOf(info, m) : value;
      if (either && worth <= 0 && cap > 0) return;
      out.push({ kind: EFFECT, slot, ops, move: info.name, target: i, pr, value: worth });
    });
    if (either && this.activeCount > 1) {
      const partner = this.t.partnerOf(m, state.active[s]);
      if (partner) {
        const worth = this.aimedValue(m, ops, state, s, partner, true);
        if (worth > 0 || cap === 0) {
          out.push({ kind: EFFECT, slot, ops, move: info.name, target: -1, partner: state.active[s].indexOf(partner), pr, value: worth });
        }
      }
    }
    return out;
  }

  /**
   * What After You, Quash or Instruct is worth aimed at `at` -- a foe, or the user's partner
   * (`ally`). A shortlist prior like `effectValue`; the search plays the turn out to find what
   * it is really worth. After You and Instruct help a partner and do nothing for a foe; Quash
   * holds a foe back and holds nobody of ours back usefully.
   */
  aimedValue(m, ops, state, s, at, ally) {
    const t = this.t;
    let value = 0;
    for (const fx of ops) {
      if (fx.op === "quash") {
        // Worth something when the foe would move before the partner it holds up.
        if (ally) continue;
        const partner = t.partnerOf(m, state.active[s]);
        value += partner && t.speed(at, state.board) > t.speed(partner, state.board) ? 2 : 0.5;
      } else if (fx.op === "after_you") {
        // Worth something when a foe would otherwise move before the partner.
        if (!ally) continue;
        const ahead = state.active[1 - s].some((foe) => alive(foe) && t.speed(foe, state.board) > t.speed(at, state.board));
        value += ahead ? 2 : 0.5;
      } else if (fx.op === "instruct") {
        // The partner's last move again: an attack is worth a lot, a status move a little.
        if (!ally || !at.lastMove) continue;
        const info = at.u.moves.find((x) => x?.name === at.lastMove);
        if (!info) continue;
        value += info.attack || info.varPower ? (info.spread ? 4 : 3) : 1;
      } else if (fx.op === "swap_items") {
        value += this.swapValue(m, at, ally);
      }
    }
    return value;
  }

  /**
   * What Trick or Switcheroo is worth aimed at `at` (CHAMPIONS_RULES). A shortlist prior, like
   * `aimedValue`: a foe handed a Choice item is held to one move from its next -- the worse for it
   * the more status moves it has -- and one handed an orb whose condition it does not want is
   * burned or poisoned by the end of the turn; what a foe loses counts, and so does a Choice item
   * or an orb the user is handed back. A partner is worth handing only an orb it wants (Guts).
   * Nothing where the game refuses the swap: no item on either side, a Mega Stone, Sticky Hold.
   */
  swapValue(m, at, ally) {
    const t = this.t;
    if (t.swapRefused(m, at)) return 0;
    const mine = compact(m.u.mon.item || "");
    const theirs = compact(at.u.mon.item || "");
    const fan = (x, item) => Boolean(ORB_FANS[item]?.has(compact(x.u.mon.ability || "")));
    if (ally) return ORB_FANS[mine] && fan(at, mine) && !fan(at, theirs) ? 2 : 0;
    let value = 0;
    if (SWAP_CHOICE.has(mine)) value += at.u.moves.some((info) => info && !info.physical && !info.special) ? 3 : 1.5;
    else if (ORB_FANS[mine]) value += fan(at, mine) ? -2 : ((mine === "flameorb" ? at.k.burnImmune : at.k.poisonImmune) ? 0 : 2);
    else if (mine === "ironball" || (mine === "blacksludge" && !(at.k.types || []).includes("Poison"))) value += 1;
    if (theirs && !SWAP_CHOICE.has(theirs) && !ORB_FANS[theirs]) value += 1;
    if (SWAP_CHOICE.has(theirs) && !SWAP_CHOICE.has(mine)) value -= 1;
    if (ORB_FANS[theirs] && !fan(m, theirs)) value -= 2;
    return value;
  }

  /**
   * Roughly what such a move is worth, on the same scale the kinds above are scored on.
   *
   * This is a SHORTLIST PRIOR and nothing more. `slotCandidates` sorts by it and keeps the top
   * few; what the move is actually worth is then found the way everything else is found -- by
   * playing it and scoring the board it leaves, where a halved Speed, a burn's chip, a poison
   * that grows and a +2 Sp. Atk are all already modelled. So this only has to be good enough to
   * earn a place on the list, which is why it is a handful of readable rules rather than a
   * table of tuned constants.
   */
  effectValue(m, info, ops, state, s) {
    const t = this.t;
    const foes = state.active[1 - s].filter(alive);
    // A MOVE PAID FOR IN HP IS WORTH NOTHING WHEN THE USER CANNOT PAY, because
    // `TournamentTest.runEffectOps` refuses it outright -- Belly Drum's own text says "This move
    // fails if the user doesn't have enough remaining HP". Netting the cost against the boost
    // instead left Belly Drum positive at 40% health (a 4-point cost against a 7.5-point +6) and
    // the search spent a turn on a move that does nothing at all. `after_damage` is the damaging
    // holders' spelling and those are never refused.
    for (const fx of ops) {
      if (fx.op !== "hp_cost" || fx.after_damage) continue;
      const need = Math.max(0, Math.min(1, Number(fx.fraction) || 0));
      if (need > 0 && m.hp <= need) return 0;
    }
    let value = 0;
    for (const fx of ops) {
      const at = String(fx.target || "user");
      const onFoe = AIMED_AT_FOE.has(at);
      if (fx.op === "status") {
        // The same scale as the kinds above: Will-O-Wisp's burn is 3, a sleep is 4 plus the
        // turns it lasts. Worth nothing against a side that cannot take it.
        const kind = String(fx.status || "").toLowerCase();
        const takers = onFoe ? foes.filter((f) => t.statusFree(f) > 0) : [];
        if (onFoe && !takers.length) continue;
        // A CONDITION LAID ON OUR OWN SIDE IS A COST. Rest is the only move in the registry that
        // does it, and counting its sleep as a gain made Rest look worth taking on a healthy
        // Pokemon -- which is the one board the real move refuses outright. The cure and the heal
        // below have to outweigh the sleep for Rest to be offered, which is what Rest is.
        value += (onFoe ? 1 : -1) * (STATUS_WORTH[kind] || 2.5);
      } else if (fx.op === "stage") {
        // A stage is a stage whichever way it points: the existing LOWER entries are 2 for one
        // foe and 2.5 spread, so one step is worth about one and a quarter.
        const amount = Math.abs(Number(fx.amount) || 0);
        const stats = (fx.stats || []).length || 1;
        value += amount * stats * 1.25;
      } else if (fx.op === "heal" || fx.op === "weather_heal") {
        // On the ATTACK scale, which is the fraction of a health bar times ten. Healing is
        // worth what it actually restores, so a Recover at full health is worth nothing.
        const share = Math.max(0, Math.min(1, Number(fx.fraction) || 0.5));
        value += Math.min(share, 1 - m.hp) * 10;
      } else if (fx.op === "hp_cost") {
        // ON THE ATTACK SCALE, like the heal above and with the same sign flipped: a fraction of
        // a health bar is worth ten times that fraction. So Belly Drum's half costs 5 and the +6
        // Attack beside it has to be worth more than that for the search to take it, which is
        // the question Belly Drum actually is. And a user that cannot pay is refused outright by
        // `TournamentTest.runEffectOps`, so the move is worth nothing rather than negative there.
        const share = Math.max(0, Math.min(1, Number(fx.fraction) || 0));
        value -= share * 10;
      } else if (fx.op === "set_stage") {
        // Worth the STEP it actually takes, not the stage it names: Belly Drum on a Pokemon
        // already at +4 is worth two stages and not six. Same 1.25 a stage as `stage` above.
        const field = stageField(fx.stat);
        if (!field) continue;
        const step = Math.abs(clampStage(Math.trunc(Number(fx.value) || 0)) - (Number(m[field]) || 0));
        value += step * 1.25;
      } else if (fx.op === "cure_status") {
        // WORTH WHAT IT ACTUALLY TAKES OFF, the same rule the heal above follows: a Recover at
        // full health is worth nothing, and so is a Heal Bell over a clean party. Without this
        // the fallback at the bottom gave every cure a flat 2 and the search would spend a turn
        // on Aromatherapy with nothing to cure -- and Rest would still have come out positive on
        // a healthy Pokemon.
        //
        // The person playing keeps the move either way: `effectActions` only drops a worthless
        // action below the root (`cap > 0`), and their own sheet is the uncut list.
        const slots = (fx.statuses || []).map((entry) => statusField(entry)).filter(Boolean);
        const want = slots.length ? slots : STATUS_SLOTS;
        // `party` reaches the bench, which is most of what Heal Bell is for; everything else
        // reaches the field.
        const pool = at === "party"
          ? (state.sides[s] || []).filter(alive)
          : (onFoe ? foes : state.active[s].filter(alive));
        let carried = 0;
        for (const one of pool) for (const slot of want) carried += Number(one.st?.[slot]) || 0;
        // Curing a FOE is a cost and not a gain. Purify and Smelling Salts aim there.
        value += (onFoe ? -1 : 1) * Math.min(carried, 2) * 2.5;
      } else if (fx.op === "flinch") {
        value += 2;
      } else if (fx.op === "hazard") {
        // Only while there is something left to walk into them.
        value += state.sides[1 - s].filter(alive).length > state.active[1 - s].filter(alive).length ? 3 : 0;
      } else if (fx.op === "screen") {
        // ON THE SAME SCALE AS THE WEATHER AND THE TERRAIN -- a field condition is worth 3 --
        // and worth nothing when it is already up or when the snow an Aurora Veil needs is not.
        // Without that a searched line would spend every one of its four turns on Reflect.
        const kind = String(fx.screen || "");
        const needs = String(fx.requires_weather || "");
        if (needs && BOARD_WEATHERS[state.board.w] !== needs) continue;
        if (!SCREEN_KINDS.includes(kind)) continue;
        value += screenTurns(state.board.sc?.[s] || 0, kind) > 0 ? 0 : 3;
      } else if (fx.op === "clear_screen") {
        // Breaking one is worth what the other side has up, and nothing when they have none.
        const kind = String(fx.screen || "");
        if (!SCREEN_KINDS.includes(kind)) continue;
        value += screenTurns(state.board.sc?.[1 - s] || 0, kind) > 0 ? 3 : 0;
      } else if (fx.op === "weather" || fx.op === "terrain") {
        const already = fx.op === "weather"
          ? BOARD_WEATHERS[state.board.w] === fx.weather
          : BOARD_TERRAINS[state.board.t] === fx.terrain;
        value += already ? 0 : 3;
      } else if (fx.op === "haze") {
        // THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES). Haze: the stages it wipes, theirs
        // up and ours down counting for it, at the 1.25 a stage `stage` above uses.
        let net = 0;
        for (let side = 0; side < 2; side += 1) {
          for (const x of state.active[side]) {
            if (!alive(x)) continue;
            for (const field of ["atk", "spa", "def", "spd", "spe"]) {
              const stage = Number(x[field]) || 0;
              net += side === s ? -stage : stage;
            }
          }
        }
        value += Math.max(0, net) * 1.25;
      } else if (fx.op === "perish_song") {
        // A count on everything that hears it, the singer too. Worth most against a side with
        // nothing left to switch to (no trapping on this site: a Pokemon can always leave) --
        // and, where it can leave, against one with boosts to lose: leaving is the only way out,
        // and it leaves its stages behind. Counted 0.6 a stage, half Haze's 1.25, because the
        // boosts still have up to two turns to work. Without the stages two full benches came
        // out at nothing, and the search never looked at Perish Song against two +6 attackers.
        const hears = (x) => alive(x) && !(x.perish > 0) && !x.k.soundProof;
        const benched = (side) => state.sides[side].some((x) => alive(x) && !state.active[side].includes(x));
        const stake = (x, side) => {
          if (!benched(side)) return 5;
          let up = 0;
          for (const field of ["atk", "spa", "def", "spd", "spe"]) up += Math.max(0, Number(x[field]) || 0);
          return 1 + up * 0.6;
        };
        const sum = (side) => state.active[side].filter(hears).reduce((total, x) => total + stake(x, side), 0);
        value += sum(1 - s) - sum(s);
      } else if (fx.op === "yawn") {
        // A sleep a turn late, on a foe that can still fall asleep.
        const takers = foes.filter((f) => !(f.drowsy > 0) && t.statusFree(f) > 0 && !f.k.sleepProof);
        value += takers.length ? STATUS_WORTH.sleep * 0.6 : 0;
      } else if (fx.op === "disable") {
        // The move a foe last used, while there is one and nothing is disabled yet.
        value += foes.some((f) => f.lastMove && !(f.disabledTurns > 0)) ? 2 : 0;
      } else if (fx.op === "substitute") {
        // A quarter of the bar to buy a shield as big, while there is the quarter to pay.
        if (m.subHp > 0 || m.hp <= 0.25) return 0;
        value += 3;
      } else if (fx.op === "ally_switch") {
        // Its worth is where the foes' moves land, which only playing the turn out can say. A
        // second one in a row works one time in three, and a board with no roll to hand counts
        // it as failing -- so, as for Protect, the search leaves it out and the player keeps it.
        value += t.partnerOf(m, state.active[s]) && !((m.allySwitchChain || 0) > 0) ? 1 : 0;
      } else if (fx.op === "quash" || fx.op === "after_you" || fx.op === "instruct") {
        // Priced per target in `aimedValue`.
        value += 0;
      } else {
        // Everything else the registry can run -- Leech Seed, Pain Split, Psych Up, a pivot,
        // sweeping hazards away. Enough to be looked at, not enough to crowd out an attack.
        value += 2;
      }
    }
    // MEMENTO (CHAMPIONS_RULES): its user faints once it lands, and was still worth something.
    if (t.championsOn && info.selfKo === "ifHit") value -= 2 + 8 * Math.max(0, m.hp);
    return value * t.accuracyOf(info, m);
  }

  /** Every combination of what the Pokemon on the field could do, capped.
   *  `cap` is lower below the root, where each node sees far fewer visits and a wide list would
   *  only spread them until none of it meant anything. */
  jointsFor(state, s, cap = MAX_JOINTS) {
    const perSlot = state.active[s].map((m, position) => this.slotCandidates(state, s, position));
    let joints = [[]];
    for (const options of perSlot) {
      const next = [];
      for (const prefix of joints) for (const option of options) next.push([...prefix, option]);
      joints = next;
    }
    // A pair of switches that would both take the same Pokemon off the back is not a turn.
    joints = joints.filter((joint) => {
      const taken = joint.filter((a) => a.kind === SWITCH).map((a) => a.into);
      return new Set(taken).size === taken.length;
    });
    // One Mega Evolution a side, for the whole battle. Both Pokemon reaching for the stone in the
    // same turn is not a turn either.
    joints = joints.filter((joint) => joint.filter((a) => a.mega).length <= 1);
    joints.sort((a, b) => b.reduce((sum, x) => sum + x.value, 0) - a.reduce((sum, x) => sum + x.value, 0));
    return joints.slice(0, Math.max(1, cap));
  }

  // --- playing one line ------------------------------------------------------------------

  /**
   * The switches of a joint action, which resolve before anything else on the turn.
   *
   * `events` is optional, as everywhere else: the search runs millions of these and wants none of
   * it. With an array to hand, each switch that actually HAPPENS says so, naming both Pokemon by
   * tag. The stream used to work them out afterwards from the `ix` each row ended the turn with,
   * and that cannot be done: two switches on one side in one turn swap two pairs of indices at
   * once, and the pairing then came out crossed -- one step named the other switch's arriver as
   * the Pokemon that had left. A log said "Golisopod went back, and out came Rillaboom" when it
   * was Salamence that left.
   */
  applySwitches(state, joint, s, events = null) {
    // WHO IS LEAVING, before any of them has. Both seats can switch on the same turn, and the
    // game gives them two DIFFERENT Pokemon off the bench. Without this, the second seat was
    // allowed to name the Pokemon the first seat was sending away -- the guard below only asks
    // whether it is standing, and by then it had already been taken off -- so one Pokemon left
    // one seat and walked straight into the other. Measured over 120 games: 21 turns.
    const leaving = new Set();
    for (const action of joint) {
      if (action.kind !== SWITCH) continue;
      const m = state.active[s][action.position];
      if (m) leaving.add(m);
    }
    for (const action of joint) {
      if (action.kind !== SWITCH) continue;
      const out = state.active[s][action.position];
      const into = state.sides[s][action.into];
      if (into && leaving.has(into)) continue;
      // `out` is never empty for an action that was offered (a slot with nothing in it offers
      // no switch), but the swap below would put a hole in `sides` if it ever were, and
      // `valueOf` reduces over that list.
      // A cached action list can reach a board where the Pokemon it names has since come back
      // on, so this is checked again at the moment of play rather than only when offered.
      if (!out || !into || !alive(into) || state.active[s].includes(into)) continue;
      // Swap the two in `sides` so the one that left sits on the back and `refill` still works:
      // everything before `next[s]` is in play, and that is exactly what the swap preserves.
      const outIx = out.ix;
      state.sides[s][outIx] = into;
      state.sides[s][action.into] = out;
      out.ix = action.into;
      into.ix = outIx;
      into.justIn = true;
      // Its first turn on the field is the NEXT one, so `tickBoard` at the end of this one must
      // leave `justIn` alone (CHAMPIONS_RULES): Fake Out works on the turn after a switch-in.
      into.switchedIn = Boolean(this.t.championsOn);
      // Nothing used since it came in (TOURNAMENT_LAST_RESORT); `enter` says so too, but a
      // replacement that is not entered this turn would otherwise carry its old bits.
      into.used = 0;
      // Stat stages are lost the moment a Pokemon leaves the field. Nothing cleared them, so a
      // Pokemon that had been lowered or boosted kept it on the bench and brought it back in.
      // The stage the BOARD was set up with stays on the unit: that is the person's description
      // of the position, not something this line did, and it is in the damage cache key.
      out.atk = 0;
      out.spa = 0;
      out.spe = 0;
      out.def = 0;
      // Charge's Electric Boost is a volatile and goes with them. `refill` clears it on the
      // faint path; this is the other way off the field, and it is the one both the search and
      // the played game take for a CHOSEN switch.
      out.charged = false;
      // Neither half of a Commander pair is offered a switch (`slotCandidates`), so this is only
      // ever a board that described something the game cannot reach -- and then it is out of
      // the mouth it was in (TOURNAMENT_COMMANDER).
      out.commanding = false;
      out.entryFired = false;
      // A confusion is a volatile too, and goes with them. The major status does NOT -- that
      // follows a Pokemon to the bench and back, which is why only this one field is wiped.
      if (out.st) out.st.cnf = 0;
      // IT HAS LEFT THE FIELD, so its entry Ability has not fired where it is going to stand
      // NEXT. `entered` is deliberately left alone beside this: that flag is also "the opponent
      // has seen this Pokemon", which is true for the rest of the game however often it goes
      // back (`PlayGame.revealed`). Without the line below, the one flag meant both things and
      // the second won: a Tyranitar that had already stood once came back in and set no Sand.
      out.entryDone = false;
      // ZERO TO HERO: Palafin leaves as Zero and will come back as Hero.
      this.t.leaveField(out);
      // Said at the moment it happens, by the only code that knows both halves of the pair.
      events?.push({ s, kind: "switchout", actor: out.u, into: into.u, outTag: out.tag, inTag: into.tag });
      // NATURAL CURE: the condition goes with the stages, which is the one Ability for which
      // the line above is not the whole truth (TOURNAMENT_ABILITY_OPS).
      if (this.t.abilityOpsOn && out.k.cureOnSwitchOut && out.st) {
        for (const key of Object.keys(out.st)) out.st[key] = 0;
        out.burn = false;
        out.sleep = false;
        out.idle = 0;
      }
      state.active[s][action.position] = into;
    }
  }

  /** A joint action as the plan `plannedTurn` executes (the switches already gone). */
  planFor(state, joint, s) {
    const plan = [];
    for (const action of joint) {
      if (action.kind === SWITCH) continue;
      if (action.wait || !action.kind) {
        // RECHARGING (CHAMPIONS_RULES): the wait it was given is its turn, spent in its place in
        // the order -- where the game says "X must recharge!" (`TournamentTest.plannedTurn`).
        const m = Number.isInteger(action.position) ? state.active[s][action.position] : null;
        if (this.t.championsOn && alive(m) && m.mustRecharge === 1) {
          plan.push({ m, s, kind: RECHARGE, slot: -1, move: "", target: null, hit: null, value: 0, pr: 0,
            sp: this.t.speed(m, state.board) });
        }
        continue;
      }
      const m = state.active[s][action.position];
      if (!alive(m)) continue;
      const info = m.u.moves[action.slot];
      if (!info) continue;
      const foes = state.active[1 - s];
      const seat = aimedSeat(action);
      const target = seat >= 0 ? foes[seat] : null;
      if (seat >= 0 && !alive(target)) continue;
      const entry = {
        m,
        s,
        kind: action.kind,
        slot: action.slot,
        move: info.name,
        target,
        hit: null,
        value: action.value,
        pr: action.pr === undefined ? info.priority : action.pr,
        sp: this.t.speed(m, state.board),
      };
      // An EFFECT action's registry ops travel ON the action -- this is the only field in the
      // entry the move table cannot supply -- so a plan built without them ran a Thunder Wave
      // that did nothing and reported it as a move that failed.
      if (action.kind === EFFECT) entry.ops = action.ops || [];
      // AIMED AT THE PARTNER (CHAMPIONS_RULES): After You, Quash or Instruct on our own side.
      if (action.kind === EFFECT && Number.isInteger(action.partner) && action.partner >= 0) {
        entry.target = state.active[s][action.partner];
        if (!alive(entry.target) || entry.target === m) continue;
      }
      if (action.kind === PROTECT) entry.pr = 4;
      if (action.kind === FAKE_OUT) entry.pr = 3;
      if (action.kind === WIDE_GUARD || action.kind === QUICK_GUARD) entry.pr = 3;
      if (action.kind === HELPING_HAND) {
        entry.pr = 5;
        entry.partner = state.active[s][action.partner];
        if (!alive(entry.partner)) continue;
      }
      if (action.kind === ATTACK) {
        entry.hit = { slot: action.slot, spread: Boolean(info.spread) };
        // Priority the static move table does not list. Grassy Glide is +1 in Grassy Terrain for
        // a grounded user, and only the computed hit knows it -- the planner's own entries read
        // `pick.hit.priority`, so a PLANNED Grassy Glide moved first and a SEARCHED one moved
        // last on the very same board. A spread move has no single target, so it is priced
        // against the first live foe, which is where `plannedTurn` aims it anyway; the terrain
        // bonus does not depend on which foe it is.
        const aim = target || foes.find(alive) || null;
        if (aim) {
          const hit = this.t.hitOn(m, aim, action.slot, state.board, m.helped);
          if (hit && hit.priority !== undefined) entry.pr = hit.priority;
        }
      }
      plan.push(entry);
    }
    return plan;
  }

  /** The value of a board, from our side: 50 is even. */
  valueOf(state) {
    // ONE denominator for both sides. A mean over each side's OWN bring made a knockout worth a
    // different number of points to each of them: with two brought against four, losing one of
    // ours cost 25 and losing one of theirs gained 12.5, and the board still opened at an even
    // 50 -- which said a two-against-four board was level. Now a knockout is worth 50/n whoever
    // loses it, and a short side starts behind, which is what being short means.
    // A CONDITION IS WORTH SOMETHING, AND THIS IS WHERE IT HAS TO SAY SO.
    //
    // The score was the health left on each side and nothing else, so at the end of a line a
    // paralysed, poisoned or burned Pokemon was worth exactly as much as a clean one. That is
    // not an opinion about status, it is a blind spot: a Thunder Wave moves no health, so every
    // line that contained one scored the same as the line without it and the search could never
    // prefer it. The moves were on offer (`effectActions`) and never chosen.
    //
    // Each condition is priced as a share of the health it stands on, because that is the unit
    // this function already counts in. The shares are what the engine elsewhere says they are
    // worth: poison takes an eighth of a bar every turn and a bad poison more each turn after;
    // a burn takes a sixteenth AND halves a physical attack; paralysis costs a quarter of the
    // Pokemon's turns (`actionScale`) and half its Speed; sleep costs whole turns while it
    // lasts. `st` holds a PROBABILITY, so a one-in-ten chance of a burn is worth a tenth of a
    // burn -- the same way every other effect is weighed in a search.
    const drag = (m) => {
      const st = m.st;
      if (!st) return 0;
      return Math.min(0.6, (st.brn || 0) * 0.18 + (st.psn || 0) * 0.2 + (st.tox || 0) * 0.28
        + (st.par || 0) * 0.2 + (st.slp || 0) * 0.3 + (st.frz || 0) * 0.3);
    };
    // THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES), on the same footing. A Perish count
    // is a knockout coming: close to certain with nowhere to switch to, a tempo cost with
    // somewhere (there is no trapping on this site). Drowsy is most of a sleep. A Substitute is
    // a shield worth about what it has left. All three are 0 on every board without them.
    const URGENCY = [0, 0.9, 0.6, 0.35, 0.2];
    const doom = (m, benched) => {
      const p = Math.trunc(Number(m.perish) || 0);
      if (!(p > 0)) return 0;
      const u = URGENCY[Math.min(4, p)];
      return benched ? u * 0.3 : u;
    };
    const total = (list, s) => {
      const benched = list.some((m) => alive(m) && !state.active[s].includes(m));
      return list.reduce((sum, m) => {
        const hp = Math.max(0, m.hp);
        const sleepy = m.drowsy > 0 && !(m.st?.slp > 0) ? 0.2 : 0;
        const shield = alive(m) ? Math.max(0, Number(m.subHp) || 0) * 0.8 : 0;
        return sum + hp * (1 - Math.min(0.9, drag(m) + sleepy)) * (1 - doom(m, benched)) + shield;
      }, 0);
    };
    const n = Math.max(1, state.sides[0].length, state.sides[1].length);
    return Math.max(0, Math.min(100, 50 + (50 * (total(state.sides[0], 0) - total(state.sides[1], 1))) / n));
  }

  /**
   * One line: the chosen turn, then `lookahead - 1` turns the planner decides, then the value.
   *
   * The whole turn goes through `plannedTurn`, which is the Tournament Test's own, so a searched
   * turn and a played turn resolve through one piece of code.
   */
  /** What each side is about to do, in words, for the trace. */
  describe(joint, state, s) {
    const out = [];
    for (const action of joint) {
      if (action.wait || !action.kind) continue;
      const m = state.active[s][action.position];
      if (!alive(m)) continue;
      const foes = state.active[1 - s];
      const target = action.target >= 0 && foes[action.target] ? this.label(foes[action.target].u) : "";
      out.push({
        side: s,
        name: this.label(m.u),
        move: action.kind === SWITCH ? action.move : action.move,
        target,
        // Which side the target is on. A mirror match puts the same name on both sides, and
        // "Rillaboom: Wood Hammer -> Rillaboom" does not say whose: it reads as a Pokemon
        // hitting itself. The line that prints it needs to know.
        targetSide: target ? 1 - s : undefined,
        kind: action.kind,
      });
    }
    return out;
  }

  /** Everyone's HP, as whole percentages, for a before-and-after. */
  snapshot(state) {
    return state.sides.map((list) => list.map((m) => ({
      // `hpPercent`, not a round of its own: see the note on it. A survivor under half a percent
      // was rounded to 0 here, and this snapshot is what the log and the opponent both read.
      tag: m.tag, name: this.label(m.u), hp: hpPercent(m.hp), out: Boolean(m.out),
    })));
  }

  /**
   * One turn played with both sides' actions already chosen, on a state that is carried on.
   *
   * Pulled out of `playLine` so the tree can apply a turn, look at where it got to, and choose
   * the next one from there -- which is what searching a turn means, as against letting the
   * planner decide it.
   */
  applyChosenTurn(state, ourJoint, theirJoint, turn, events) {
    const { active, sides, next, board, slower } = state;
    // The board the switches happen on: an arrival's Toxic Spikes asks it about Misty Terrain.
    this.t.currentBoard = state.board;
    // THE BENCH OF THIS BOARD (CHAMPIONS_RULES). `benchPool` was only ever set by
    // `buildState`, so after the opponent had searched it named the LAST board the search
    // built -- and a played turn's pivot and Revival Blessing read that board's bench, not the
    // game's.
    if (this.t.championsOn) this.t.benchPool = sides;
    this.applySwitches(state, ourJoint, 0, events);
    this.applySwitches(state, theirJoint, 1, events);
    // A Pokemon that came in this turn gets its entry Ability, exactly as a replacement does --
    // and in the same order `refill` uses, fastest first, so that the SLOWER one's weather is the
    // one left on the board. Walking the seats instead meant side 1 always won a weather war.
    const arriving = [];
    for (let s = 0; s < 2; s += 1) {
      // `entryDone`, not `entered`: the second of those also means "the opponent has seen this
      // Pokemon" and is never taken back, so asking it here meant a Pokemon that had stood on
      // the field once could never trigger its Ability again. A Tyranitar switched back in put
      // up no Sand, a returning Intimidate holder lowered nothing, and a Drizzle holder coming
      // back out left whatever weather was already there -- none of which is the game.
      for (const m of active[s]) {
        if (!m || !m.justIn || m.entryDone) continue;
        m.entryDone = true;
        m.entered = true;
        arriving.push(m);
      }
    }
    arriving.sort((a, b) => this.t.entrySpeedOf(b.u) - this.t.entrySpeedOf(a.u));
    for (const m of arriving) this.t.enter(m, active, board, events);
    this.applyMegas(state, [ourJoint, theirJoint], events);
    this.applyStances(state, [ourJoint, theirJoint], events);
    this.thaw(state);
    const plans = [this.planFor(state, ourJoint, 0), this.planFor(state, theirJoint, 1)];
    this.t.plannedTurn(active, board, slower, turn, events, null, plans);
    this.tickBoard(state, events);
  }

  /**
   * The Mega Evolutions chosen this turn, in the order the game resolves them.
   *
   * After the switches and after the entry Abilities, before any move: that is where the game
   * puts it, and it is what makes the user's example come out right. Pelipper is standing with
   * Drizzle, so the board is already Rain; Charizard then Mega-Evolves and Drought replaces it
   * with Sun. Running it any earlier would have let the Rain overwrite the Sun.
   *
   * The faster Pokemon evolves first when both sides do it at once, so the slower one's weather
   * is the one left standing -- the same rule `refill` uses for two replacements arriving
   * together.
   */
  applyMegas(state, joints, events) {
    const { active, board } = state;
    const going = [];
    for (let s = 0; s < 2; s += 1) {
      for (const action of joints[s] || []) {
        if (!action || !action.mega) continue;
        const m = active[s][action.position];
        if (!m || m.out || !m.mega || state.megaUsed[s]) continue;
        state.megaUsed[s] = true;
        going.push(m);
        break;
      }
    }
    if (!going.length) return;
    going.sort((a, b) => this.t.entrySpeedOf(b.u) - this.t.entrySpeedOf(a.u));
    for (const m of going) {
      const was = m.u;
      const hadIntimidate = Boolean(m.k.intimidate);
      m.u = this.t.prepare(m.mega);
      m.k = m.u.kit;
      m.mega = null;
      // THE SEAT TRAVELS WITH IT, and so do the species and form. The animation needs to
      // know which tile to swap and what to draw there, and play-game.js used to work that
      // out by matching `value` against `label(row.u)` over the standing rows -- a lookup
      // that can miss (two rows with the same label, a label that is spelled differently by
      // the time it is compared) and that FAILED SILENTLY when it did: no row, no step, no
      // animation, and nothing anywhere saying so. `tag` is the row's own index and cannot
      // be ambiguous, so with these on the event the step needs no lookup at all.
      events?.push({
        s: m.s, kind: "mega", actor: was, value: this.label(m.u),
        tag: m.tag, species: m.u.species, form: m.u.form || "",
      });
      this.t.megaEnter(m, active, board, events, hadIntimidate);
    }
  }

  /**
   * STANCE CHANGE, before anybody acts.
   *
   * Here and not when the move lands, for the reason `applyMegas` is here: the form decides
   * the stats the hit is computed from, and `planFor` below builds every hit AFTER this runs.
   * Swapping later would price a Blade Forme attack with Shield Forme's Attack.
   *
   * With no joints -- the planner's own turns, below the searched depth -- a holder is put in
   * its attacking form, which is what a Pokemon that is attacking every turn would be in.
   */
  applyStances(state, joints, events) {
    if (!this.t.abilityOpsOn) return;
    for (let s = 0; s < 2; s += 1) {
      state.active[s].forEach((m, position) => {
        if (!m || m.out) return;
        const stance = m.k.stanceChange;
        if (!stance) return;
        const action = joints ? (joints[s] || []).find((a) => a && a.position === position) : null;
        const move = action && action.slot !== undefined && action.slot !== null
          ? m.u.moves[action.slot] : null;
        // The shield move puts it back; anything that deals damage draws the blade. A switch,
        // a wait or a status move that is not the shield move leaves it exactly as it stands.
        let want = null;
        if (move && stance.shieldMove && move.key === stance.shieldMove) want = stance.shieldForm;
        else if (move && move.damaging) want = stance.attackForm;
        else if (!joints) want = stance.attackForm;
        if (!want) return;
        const next = this.t.stanceUnit(m.u, want);
        if (!next || next === m.u) return;
        const was = m.u;
        m.u = next;
        m.k = next.kit;
        events?.push({ s: m.s, kind: "stance", actor: was, value: this.label(next),
          tag: m.tag, species: next.species, form: next.form || "" });
      });
    }
  }

  /**
   * The planner's own Mega Evolution, for the turns below the searched depth.
   *
   * The planner has no opinion about a stone, so without this a line would stay in its base form
   * for ever after the second turn -- which would make the base form look better than it is. It
   * takes the one on the field with the most to gain, which is what a player does by default.
   */
  autoMega(state, events) {
    const { active, board } = state;
    for (let s = 0; s < 2; s += 1) {
      if (state.megaUsed[s]) continue;
      let best = null;
      for (const m of active[s]) {
        if (!m || m.out || !m.mega) continue;
        if (!best || this.t.megaValue(m.mega) > this.t.megaValue(best.mega)) best = m;
      }
      if (!best) continue;
      state.megaUsed[s] = true;
      const was = best.u;
      const hadIntimidate = Boolean(best.k.intimidate);
      best.u = this.t.prepare(best.mega);
      best.k = best.u.kit;
      best.mega = null;
      // Same shape as `applyMegas` above, for the same reason: the step must not depend on
      // a name lookup that can come up empty.
      events?.push({
        s: best.s, kind: "mega", actor: was, value: this.label(best.u),
        tag: best.tag, species: best.u.species, form: best.u.form || "",
      });
      this.t.megaEnter(best, active, board, events, hadIntimidate);
    }
  }

  /** The planner's turn, for the tail below the searched depth. Returns what it chose. */
  applyPlannedTurn(state, turn, events) {
    const { active, board, slower } = state;
    this.autoMega(state, events);
    this.applyStances(state, null, events);
    this.thaw(state);
    const plans = this.t.plannedTurn(active, board, slower, turn, events, null);
    this.tickBoard(state, events);
    return plans;
  }

  /**
   * The planner's own plans, in the shape `describe` returns for a searched turn.
   *
   * A planner entry names the Pokemon and the target as objects rather than as positions, which
   * is why `describe` cannot read one: it indexes into `state.active`. Both have to come out as
   * the same `{side, name, move, target, kind}` because `turnRecord` formats them into the plain
   * strings the worker can post back -- a plan entry itself holds live unit and trait objects
   * and would not survive a structured clone.
   */
  tell(plans) {
    const out = [];
    for (let s = 0; s < 2; s += 1) {
      for (const a of (plans && plans[s]) || []) {
        if (!a || !a.kind || !a.m || !a.m.u) continue;
        const aim = a.target || a.partner || null;
        out.push({
          side: s,
          name: this.label(a.m.u),
          move: a.move || "",
          target: aim && aim.u ? this.label(aim.u) : "",
          kind: a.kind,
        });
      }
    }
    return out;
  }

  /** The counters that run down at the end of every turn, and the empty slots filled. */
  /**
   * The conditions that take HP at the end of a turn.
   *
   * Burn is paid by `TournamentTest.endOfTurn`, which is the Tournament Test's own and must not
   * learn anything new. Poison and bad poison are the Solver's, so they are paid here -- an
   * eighth, and a sixteenth more each turn to a ceiling of fifteen sixteenths, which is where the
   * game stops counting.
   */
  residual(state) {
    for (const row of state.active) {
      for (const m of row) {
        if (!m || m.out) continue;
        // AN ORB'S POISON LANDED THIS VERY TURN (V577), at the foot of `TournamentTest.endOfTurn`
        // which runs before this. The game charges a bad poison from the turn AFTER the orb
        // fires, so the landing turn is let go here and the flag is spent doing it. Nothing else
        // ever sets it, so no other Pokemon's residual moves.
        if (m.orbFresh) {
          m.orbFresh = false;
          continue;
        }
        // POISON HEAL IS FED BY IT (V578): an eighth GAINED instead of the chip, flat whatever
        // the counter says. This is the payer for a board's poison and for V577's orb -- both
        // set the boolean -- so it is the one that decides whether a Toxic Orb Breloom is a set
        // or a slow suicide. `TournamentTest.endOfTurn` does the same for a poison landed
        // mid-run, which is the half of the residual it owns.
        if (m.psn || m.tox) {
          if (poisonFeeds(m.u?.mon?.ability, this.t.statusProfitOn)) {
            if (m.tox) m.toxTurns = Math.min(15, (m.toxTurns || 1) + 1);
            m.hp = Math.min(1, m.hp + POISON_HEAL_SHARE);
            // THE REASON GOES STRAIGHT ONTO `paid`, not through `chargeWhy`.
            // `TournamentTest.endOfTurn` runs BEFORE this and ends by handing the turn's record
            // over (`m.paid = m.why; m.why = null`), so a `chargeWhy` here would be read against
            // the NEXT turn -- measured: the mend showed up a turn late, and the turn it really
            // happened on fell through to the bare "was worn down" over a health bar going UP.
            // Negative is this channel's sign for a gain.
            if (this.t.explainResiduals) {
              (m.paid || (m.paid = [])).push({ cause: "poisonheal", amount: -POISON_HEAL_SHARE });
            }
            continue;
          }
        }
        // MAGIC GUARD (V579): the board's own poison takes nothing from it either. The HEAL
        // above is deliberately before this, because a Poison Heal holder that also has Magic
        // Guard still gains -- the Ability stops damage, not health.
        if (m.k?.magicGuard) continue;
        let cost = 0;
        if (m.psn) cost = 1 / 8;
        else if (m.tox) {
          // A bad poison takes 1/16, then 2/16... (CHAMPIONS_RULES): a counter at 0 is one that
          // has not ticked yet. `|| 1` made the first tick 2/16.
          m.toxTurns = Math.min(15, (m.toxTurns || (this.t.championsOn ? 0 : 1)) + 1);
          cost = Math.min(15, m.toxTurns) / 16;
        }
        if (!cost) continue;
        m.hp -= cost;
        if (m.hp <= 1e-9) {
          m.hp = 0;
          m.out = true;
        } else {
          this.t.berry(m);
        }
      }
    }
  }

  /**
   * Thawing, before anything is chosen.
   *
   * A frozen Pokemon does not act, and has one chance in five of thawing each turn. The turn
   * machinery already knows how to skip a Pokemon that cannot act -- it is the counter sleep
   * uses -- so freezing borrows it rather than growing a second one.
   */
  thaw(state) {
    for (const row of state.active) {
      for (const m of row) {
        if (!m || m.out || !m.frozen) continue;
        if (this.random() < 0.2) {
          m.frozen = false;
          continue;
        }
        m.idle = Math.max(m.idle, 1);
      }
    }
  }

  tickBoard(state, events = null) {
    // `sides` is deliberately not destructured here: `refill` is reached through the call below,
    // which names `state.sides` where it is needed.
    const { active, next, board } = state;
    // Before the empty slots are filled, so a Pokemon that goes down to its own poison is
    // replaced on the same turn as one that was knocked out by a move.
    this.residual(state);
    if (board.tw[0]) board.tw[0] -= 1;
    if (board.tw[1]) board.tw[1] -= 1;
    if (board.tr) board.tr -= 1;
    this.t.tickField(board);
    // ...and one turn off any move a Cursed Body shut off (TOURNAMENT_ABILITY_OPS).
    for (const side of active) for (const m of side) this.t.tickDisable(m, events);
    for (const side of active) for (const m of side) this.t.tickVolatiles(m);
    // Standing through a turn spends "just switched in". Nothing used to clear it -- not
    // `refill`, not `fresh` -- so a Pokemon marked just-in was offered Fake Out and First
    // Impression at EVERY searched turn, and one that switched in during the search kept the
    // flag for the rest of the line.
    const before = active.map((row) => row.map((m) => (m && !m.out ? m.u.id : null)));
    for (const row of active) {
      for (const m of row) {
        if (!m) continue;
        // A Pokemon that switched in by choice THIS turn spent it switching: it has not had a
        // turn on the field yet, so it keeps `justIn` for the next one and can Fake Out then
        // (CHAMPIONS_RULES). The flag was cleared here for everyone, so after a chosen switch
        // Fake Out and First Impression were never offered again.
        if (m.switchedIn) { m.switchedIn = false; continue; }
        m.justIn = false;
      }
    }
    // THE LIVE LIST, with the filtering done at the moment of the pick (`skipSpent`). This used
    // to hand over `benchFor(state)`, a copy with the fainted and the standing already removed,
    // and a copy cannot work here: `refill` writes to the list as well as reading it. See the
    // note on `refill` for the three defects that came out of it.
    this.t.refill(active, state.sides, next, board, { events, skipSpent: true });
    // A replacement sent out to fill a gap has only just arrived, so it gets what the game gives
    // a Pokemon that has only just arrived: Fake Out and First Impression on the turn it acts.
    //
    // `entryDone` is set with it, because `refill` has ALREADY run its entry Ability (it calls
    // `enter` on everything it brings in). Without this the next turn would see `justIn` with no
    // entry recorded and fire that Ability a second time -- a second Intimidate, a second
    // weather set. `entered` goes on beside it and is the other fact: this Pokemon has now been
    // seen, which stays true for the rest of the game.
    active.forEach((row, s) => row.forEach((m, i) => {
      if (m && !m.out && before[s][i] !== m.u.id) {
        m.justIn = true;
        m.entered = true;
        m.entryDone = true;
      }
    }));
  }

  /** Whether there is anything left to play. */
  stillPlaying(state) {
    return state.active[0].some(alive) && state.active[1].some(alive);
  }

  playLine(base, ourJoint, theirJoint, lookahead, { trace = false } = {}) {
    const state = this.cloneState(base);
    const turns = trace ? [] : null;
    const before = trace ? this.snapshot(state) : null;
    const chosen = trace
      ? [...this.describe(ourJoint, state, 0), ...this.describe(theirJoint, state, 1)]
      : null;
    const events = trace ? [] : null;
    this.applyChosenTurn(state, ourJoint, theirJoint, 1, events);
    if (trace) turns.push(this.turnRecord(1, chosen, events, before, this.snapshot(state)));
    for (let turn = 2; turn <= lookahead; turn += 1) {
      if (!this.stillPlaying(state)) break;
      const was = trace ? this.snapshot(state) : null;
      const later = trace ? [] : null;
      const plans = this.applyPlannedTurn(state, turn, later);
      if (trace) turns.push(this.turnRecord(turn, this.tell(plans), later, was, this.snapshot(state)));
    }
    const value = this.valueOf(state);
    return trace ? { value, turns } : value;
  }

  /**
   * Play out a whole path of chosen turns, then let the planner finish it.
   *
   * `path` is one joint pair per searched turn. Everything after it is the planner's, which is
   * the tail of the search: a strong default policy rather than a random playout, which is why
   * a shallow tree over it beats a deep tree with nothing in the leaves.
   */
  playPath(base, path, lookahead, { trace = false } = {}) {
    const state = this.cloneState(base);
    const turns = trace ? [] : null;
    let turn = 1;
    for (const [ourJoint, theirJoint] of path) {
      if (!this.stillPlaying(state)) break;
      const before = trace ? this.snapshot(state) : null;
      const chosen = trace
        ? [...this.describe(ourJoint, state, 0), ...this.describe(theirJoint, state, 1)]
        : null;
      const events = trace ? [] : null;
      this.applyChosenTurn(state, ourJoint, theirJoint, turn, events);
      if (trace) turns.push(this.turnRecord(turn, chosen, events, before, this.snapshot(state)));
      turn += 1;
    }
    for (; turn <= lookahead; turn += 1) {
      if (!this.stillPlaying(state)) break;
      const before = trace ? this.snapshot(state) : null;
      const events = trace ? [] : null;
      const plans = this.applyPlannedTurn(state, turn, events);
      if (trace) turns.push(this.turnRecord(turn, this.tell(plans), events, before, this.snapshot(state)));
    }
    const value = this.valueOf(state);
    return trace ? { value, turns } : value;
  }

  /**
   * One turn of the trace: what was played, what it cost, and who went down.
   *
   * The turn machinery has no "attacked" event -- only the notable plays are evented -- so the
   * damage is read from the HP either side of the turn instead. That is the honest reading
   * anyway: it is what the turn did, whoever did it.
   */
  turnRecord(turn, chosen, events, before, after) {
    // A name on BOTH sides is ambiguous the moment it is printed on its own. In a mirror match
    // every line read as a Pokemon attacking itself, so a shared name is said as "the opposing
    // one"; an unshared one is left alone, because saying it of every target would be noise on
    // the boards where there is nothing to tell apart.
    const sideNames = (side) => new Set((before?.[side] || []).map((m) => m.name));
    const mine = sideNames(0);
    const yours = sideNames(1);
    const shared = new Set([...mine].filter((name) => yours.has(name)));
    const aim = (play) => {
      if (!play.target) return "";
      const across = play.targetSide !== undefined && play.targetSide !== play.side;
      return ` \u2192 ${across && shared.has(play.target) ? `the opposing ${play.target}` : play.target}`;
    };
    const plays = (chosen || []).map((play) => ({
      side: play.side,
      // A switch is said in words. In a list of things that happened it was "Sneasler \u2192
      // Rillaboom", which is the same shape an attack takes -- and next to "Garchomp: Earthquake
      // \u2192 Golisopod" it reads as Sneasler hitting Rillaboom. The ranked answer on the Solver
      // page keeps the arrow, where there is nothing to confuse it with.
      text: play.kind === SWITCH
        ? `${play.name} switched out for ${String(play.move || "").replace(/^\s*\u2192\s*/, "")}`
        : `${play.name}: ${play.move}${aim(play)}`,
    }));
    const NOTABLE = {
      protect: "protected", wideguard: "used Wide Guard", quickguard: "used Quick Guard",
      helpinghand: "used Helping Hand", fakeout: "flinched the target with Fake Out",
      tailwind: "set Tailwind", trickroom: "turned Trick Room", redirect: "drew the attacks in",
      sleep: "put the target to sleep", taunt: "taunted the target",
      // A pivot move's user leaves at the end of the turn; without this the written record had
      // the move and never the switch it caused.
      pivot: "went back",
      flinchproof: "could not flinch the target",
      encore: "locked the target with Encore", burn: "burned the target", blocked: "was blocked",
      // The Champions rule's sleep and freeze ending on a try (`TournamentTest.conditionHolds`).
      woke: "woke up", thawed: "thawed out",
    };
    /**
     * The events that lower a stat, and whose stat it is.
     *
     * These three name the Pokemon that went DOWN in `targets` (the other side) and `own` (this
     * side, when a spread move catches the partner) -- never in `actor`, which is the one that
     * used the move. Rendering them as "actor + verb" like the rest produced "Milotic dropped
     * Speed" for an Icy Wind, which reads as Milotic dropping its own: Icy Wind drops the Speed
     * of what it hits. `null` means the stats are on the event itself.
     */
    const DROPS = { speeddrop: ["spe"], intimidate: ["atk"], lower: null };
    const STAT_WORDS = { atk: "Attack", spa: "Sp. Atk", spe: "Speed", def: "Defense", spd: "Sp. Def" };
    const notes = [];
    const add = (line) => { if (line && !notes.includes(line)) notes.push(line); };
    /** "Garchomp's", "Garchomp's and Amoonguss's". */
    const whose = (names) => names.map((name) => `${name}${name.endsWith("s") ? "'" : "'s"}`)
      .join(" and ");
    for (const event of events || []) {
      if (!event.actor) continue;
      // Mega Evolution, and the weather or terrain it brings with it. Worth saying out loud now
      // that it is a choice the search makes rather than something true from the first turn.
      if (event.kind === "mega") {
        add(`${this.label(event.actor)} Mega Evolved`);
        continue;
      }
      if (event.kind === "weather" || event.kind === "terrain") {
        add(`${this.label(event.actor)} set ${event.value}`);
        continue;
      }
      // A held item that fired (ITEM_TRIGGERS), in the same words the played game's stream uses.
      if (event.kind === "item") {
        add(itemSentence(this.label(event.actor), event));
        continue;
      }
      // What Intimidate did NOT do, named rather than left as a silence that reads as a bug.
      if (event.kind === "intimidateblocked" || event.kind === "intimidateraised") {
        const who = (event.targets || []).map((unit) => this.label(unit));
        if (who.length) {
          add(event.kind === "intimidateblocked"
            ? `${whose(who)} Attack was not lowered`
            : `${whose(who)} Attack rose instead`);
        }
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(DROPS, event.kind)) {
        const stats = (DROPS[event.kind] || event.stats || []).map((key) => STAT_WORDS[key] || key);
        const said = stats.length ? stats.join(" and ") : "stats";
        const by = this.label(event.actor);
        const hit = (event.targets || []).map((unit) => this.label(unit));
        const mine = (event.own || []).map((unit) => this.label(unit));
        if (hit.length) add(`${by} dropped ${whose(hit)} ${said}`);
        // A spread move catches the partner too, and that drop is worth saying out loud.
        if (mine.length) add(`${by} also dropped ${whose(mine)} ${said}`);
        continue;
      }
      const what = NOTABLE[event.kind];
      if (!what) continue;
      add(`${this.label(event.actor)} ${what}`);
    }
    const damage = [];
    const fainted = [];
    // Matched by Pokemon, not by position. A switch swaps two entries of `sides`, so comparing
    // position i before the turn with position i after it compared two DIFFERENT Pokemon and
    // printed the difference as damage -- a turn where nobody healed reported "Sneasler 75% ->
    // 100%", and the Pokemon that really took the hit was never mentioned.
    for (let s = 0; s < 2; s += 1) {
      const was = new Map(before[s].map((m) => [m.tag, m]));
      for (const now of after[s]) {
        const then = was.get(now.tag);
        if (!then) continue;
        if (now.out && !then.out) fainted.push({ side: s, name: now.name });
        else if (then.hp !== now.hp) damage.push({ side: s, name: now.name, from: then.hp, to: now.hp });
      }
    }
    return { turn, plays, notes, damage, fainted, hp: after };
  }

  // --- the search ------------------------------------------------------------------------

  /**
   * Which action one side is leading with, by the same key `report` ranks by: lines played
   * first, mean second.
   *
   * -1 while any action is still unplayed, because `select` hands the first visit out one action
   * at a time -- until every one has a line the order is an artefact of that walk, not an answer,
   * and a settle test that trusted it would stop on the first slice.
   */
  leaderOf(stats) {
    let best = -1;
    let bestPlayed = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < stats.length; i += 1) {
      const entry = stats[i];
      if (!entry.n) return -1;
      const score = entry.sum / entry.n;
      if (entry.n > bestPlayed || (entry.n === bestPlayed && score > bestScore)) {
        bestPlayed = entry.n;
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  /** UCB1 over one side's own statistics. Unvisited actions come first, in their own order. */
  select(stats, total) {
    let best = -1;
    let bestScore = -Infinity;
    const logTotal = Math.log(Math.max(2, total));
    for (let i = 0; i < stats.length; i += 1) {
      const entry = stats[i];
      if (!entry.n) return i;
      const score = entry.sum / entry.n + EXPLORATION * Math.sqrt(logTotal / entry.n);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best < 0 ? 0 : best;
  }

  /**
   * What one action IS, independently of which possible board it was read off.
   *
   * `keyOf` is an index key: it says "slot 0's action number 3", which is a different move on a
   * different board. Under a Closed Team Sheet that is not an identity, so this names the move
   * itself. A switch is named by the place on the bench, which IS stable -- who is on the bench
   * is known, only what they are carrying is not.
   */
  nameOf(action) {
    if (!action || action.wait || !action.kind) return `${action?.position ?? 0}:wait`;
    if (action.kind === SWITCH) return `${action.position}:switch:${action.into}`;
    return `${action.position}:${action.kind}:${compact(action.move || "")}:${action.target ?? -1}:${action.mega ? "M" : ""}`;
  }

  /** The same, for a whole side's turn. */
  jointName(joint) {
    return (joint || []).map((action) => this.nameOf(action)).join("|");
  }

  /** A joint action's identity, so a reported row can be matched back to the action it came from. */
  /** Two lines that differ only in whether the stone was used are two different lines. */
  keyOf(joint) {
    // The stone is part of the identity, not only of the display: the comment above has always
    // said so and the key did not carry it, so a line and the same line with the stone used --
    // two rows with two different scores -- came out with one key between them.
    return joint.map((a) => `${a.position}:${a.kind}:${a.slot ?? ""}:${a.target ?? ""}:${a.into ?? ""}:${a.mega ? "M" : ""}`).join("|");
  }

  /** What one side's statistics say, best first. */
  report(joints, stats, state, s, total) {
    const rows = joints.map((joint, i) => ({
      key: this.keyOf(joint),
      actions: joint.filter((a) => !a.wait).map((a) => ({
        who: who(state.active[s][a.position].u),
        name: this.label(state.active[s][a.position].u),
        move: a.kind === SWITCH ? a.move : a.move,
        target: a.target >= 0 && state.active[1 - s][a.target]
          ? this.label(state.active[1 - s][a.target].u)
          // The partner, for a Helping Hand and for After You, Quash and Instruct (CHAMPIONS_RULES).
          : Number.isInteger(a.partner) && a.partner >= 0 && state.active[s][a.partner]
            ? this.label(state.active[s][a.partner].u)
            : "",
        kind: a.kind,
        // Whether this line spends the stone. Two joints that differ only in that are two
        // different lines with two different scores, so the page has to be able to tell them
        // apart -- without it the answer showed the same row twice.
        mega: Boolean(a.mega),
      })),
      played: stats[i].n,
      share: total ? stats[i].n / total : 0,
      score: stats[i].n ? stats[i].sum / stats[i].n : 0,
    }));
    rows.sort((a, b) => b.played - a.played || b.score - a.score);
    return rows;
  }

  /**
   * What a node's action list depends on: who is standing where, who is still in, who is on the
   * bench to switch to, and the two flags that decide whether Fake Out and Protect are offered.
   *
   * This has to be part of the node's key, and the reason is the whole point of the change that
   * introduced it. While every hit did its average damage, the path of chosen actions decided
   * the board completely, so a path was a safe name for a node. Now that hits roll, the same
   * path reaches a DIFFERENT board on different iterations -- someone survives on one roll and
   * faints on another -- and a node's cached actions would then name slots belonging to a
   * Pokemon that is no longer in that position. It does not read across as a subtle bias; it
   * throws.
   *
   * HP is deliberately NOT in the signature. Two boards that differ only in how much damage was
   * dealt offer the same actions, and sharing their statistics is exactly the transposition
   * worth having.
   */
  shapeOf(state) {
    const parts = [];
    for (let s = 0; s < 2; s += 1) {
      parts.push(state.active[s].map((m) => (m
        // `charging` joins the key because a Pokemon locked into landing Fly has a different
        // action space from the same Pokemon standing free, and the tree would otherwise reuse
        // one node's statistics for both.
        // `charged` joins it for the same reason: the same Pokemon with and without the boost
        // prices its Electric moves differently, so the two are not one node.
        // `r`: a Last Resort that is ready offers an action the same Pokemon without it does not
        // (TOURNAMENT_LAST_RESORT). Only a carrier ever writes it, so no other key moves.
        // `k`: inside Dondozo's mouth (TOURNAMENT_COMMANDER) -- no action and no target, which is
        // a different node from the same Pokemon standing free.
        ? `${m.u.id}${m.out ? "x" : ""}${m.justIn ? "j" : ""}${m.guardedLast ? "g" : ""}${m.charging ? `c${m.charging}` : ""}${m.charged ? "e" : ""}${m.u.lastResortSlot >= 0 && this.t.lastResortReadyFor?.(m) ? "r" : ""}${m.commanding ? "k" : ""}${m.subHp > 0 ? "s" : ""}${m.disabledTurns > 0 ? `d${m.disabledSlot}` : ""}`
        : "-")).join("."));
      parts.push(state.sides[s].map((m) => `${m.u.id}${m.out ? "x" : ""}`).join("."));
    }
    return parts.join("/");
  }

  /**
   * A node of the tree: the actions each side has here, and what each one has been worth.
   *
   * Keyed by the path of chosen action indices AND the shape of the board it reached, for the
   * reason `shapeOf` gives.
   */
  nodeAt(nodes, key, state, depth) {
    let node = nodes.get(key);
    if (node) return node;
    const cap = depth === 0 ? MAX_JOINTS : MAX_JOINTS_DEEP;
    const joints = [this.jointsFor(state, 0, cap), this.jointsFor(state, 1, cap)];
    if (!joints[0].length || !joints[1].length) return null;
    node = {
      joints,
      stats: joints.map((list) => list.map(() => ({ n: 0, sum: 0 }))),
      total: 0,
    };
    nodes.set(key, node);
    return node;
  }

  /**
   * Search one board.
   *
   * One iteration walks down the tree choosing a joint action for each side at each searched
   * turn by UCB over that node's own statistics, plays those turns out, lets the planner finish
   * the look-ahead, and backs the value up every node it passed through. Both sides choose
   * independently at every node -- decoupled UCB -- because they choose at the same time in the
   * game, and a search that read one as a reply to the other would stop a board scoring 50
   * against itself.
   *
   * The playout is stochastic: every hit rolls to land and then rolls its damage. So an
   * iteration is a SAMPLE, not a measurement, and the answer is the average over samples. That
   * costs iterations -- an average needs none -- and buys the thing an average cannot give: a
   * line is scored by how often it works, not by what it does on a roll nobody gets.
   *
   * @param {SolverSetup} setup
   * `settleLines` turns on the settle test: 0 (the default) leaves the search exactly as it was,
   * bounded by `iterations`, `deadline` and `shouldStop` and nothing else.
   *
   * @param {{lookahead?:number, iterations?:number, deadline?:number, seed?:number,
   *          settleLines?:number,
   *          onProgress?:(progress:object)=>void, shouldStop?:()=>boolean}} options
   */
  async search(setup, { lookahead = DEFAULT_LOOKAHEAD, iterations = 4000, deadline = 0, seed = 1,
    settleLines = 0, onProgress = null, shouldStop = null } = {}) {
    this.t.resetCaches();
    this.unitCache.clear();
    this.random = randomFrom(seed);
    const base = this.buildState(setup);
    const depthWanted = Math.max(LOOKAHEAD_RANGE[0], Math.min(LOOKAHEAD_RANGE[1], Math.trunc(lookahead) || DEFAULT_LOOKAHEAD));
    if (!base.active[0].some(alive) || !base.active[1].some(alive)) {
      return { error: "Both sides need at least one Pokemon on the field." };
    }
    const searched = Math.min(SEARCH_DEPTH, depthWanted);
    const nodes = new Map();
    const root = this.nodeAt(nodes, "", base, 0);
    if (!root) return { error: "Neither side has an action on this board." };

    let played = 0;
    let total = 0;
    const started = Date.now();
    let sliceStart = started;
    // What is watched is the ORDER of the top lines -- the row the page prints first for each
    // side -- not the board value beside it. The value is a running mean over every line played,
    // so its step shrinks as 1/played whatever the search is doing: it goes quiet early on a
    // board that is still changing its mind, which would stop the run on the wrong thing.
    let leading = [-1, -1];
    let heldSince = 0;
    let settled = false;
    while (played < iterations) {
      const state = this.cloneState(base);
      const walked = [];
      let key = "";
      let node = root;
      for (let depth = 0; depth < searched && node; depth += 1) {
        const a = this.select(node.stats[0], node.total);
        const b = this.select(node.stats[1], node.total);
        walked.push([node, a, b]);
        this.applyChosenTurn(state, node.joints[0][a], node.joints[1][b], depth + 1, null);
        key = `${key}${a},${b}|`;
        node = this.stillPlaying(state) && depth + 1 < searched
          ? this.nodeAt(nodes, `${key}${this.shapeOf(state)}`, state, depth + 1)
          : null;
      }
      for (let turn = walked.length + 1; turn <= depthWanted; turn += 1) {
        if (!this.stillPlaying(state)) break;
        this.applyPlannedTurn(state, turn, null);
      }
      const value = this.valueOf(state);
      for (const [visited, a, b] of walked) {
        visited.stats[0][a].n += 1;
        visited.stats[0][a].sum += value;
        visited.stats[1][b].n += 1;
        visited.stats[1][b].sum += 100 - value;
        visited.total += 1;
      }
      total += value;
      played += 1;
      if (Date.now() - sliceStart >= SLICE_MS) {
        let holding = false;
        let settling = 0;
        if (settleLines > 0) {
          const ourLead = this.leaderOf(root.stats[0]);
          const theirLead = this.leaderOf(root.stats[1]);
          if (ourLead < 0 || theirLead < 0 || ourLead !== leading[0] || theirLead !== leading[1]) {
            // Both -1 tests are needed. Without them a slice where one side is still handing out
            // first visits matches the starting [-1, -1] and the hold begins before the order
            // means anything.
            leading = [ourLead, theirLead];
            heldSince = played;
          } else {
            // Both conditions, not just the window: this is 1 exactly when `hasSettled` is
            // true, so the page can never show a finished number on a run that continues.
            settling = Math.min(1, (played - heldSince) / settleLines, played / (2 * settleLines));
            holding = hasSettled(played, heldSince, settleLines);
          }
        }
        if (onProgress) {
          onProgress({
            played, iterations, value: total / played,
            elapsed: (Date.now() - started) / 1000,
            calcs: this.t.calcs,
            nodes: nodes.size,
            settling,
          });
        }
        await tick();
        sliceStart = Date.now();
        // Order matters: a run the person ended, or one that hit its wall, is never reported as
        // settled.
        if (shouldStop && shouldStop()) break;
        if (deadline && Date.now() >= deadline) break;
        if (holding) {
          settled = true;
          break;
        }
      }
    }

    const ours = this.report(root.joints[0], root.stats[0], base, 0, played);
    const theirs = this.report(root.joints[1], root.stats[1], base, 1, played);
    // The best line, played out once with a trace, so the answer can show how the game goes on
    // from here. The path follows the best action at each searched turn, then the planner.
    let story = null;
    if (ours.length && theirs.length) {
      try {
        story = this.bestLine(nodes, base, searched, depthWanted);
      } catch {
        story = null;
      }
    }
    return {
      format: this.format,
      lookahead: depthWanted,
      searchedTurns: searched,
      nodes: nodes.size,
      seed,
      story,
      played,
      seconds: (Date.now() - started) / 1000,
      calcs: this.t.calcs,
      settled,
      value: played ? total / played : 50,
      ours,
      theirs,
      space: [root.joints[0].length, root.joints[1].length],
    };
  }

  /**
   * Search a board whose sets are not known: one bandit over a pool of possible boards.
   *
   * `boards` is the pool -- the same Pokemon, the same HP, the same field, each with a different
   * roll of what they are carrying. Every line picks one and plays it out. The root's statistics
   * are pooled across the pool by action NAME, so "Garchomp: Earthquake at Incineroar" is one arm
   * whether or not this line's Garchomp is the Choice Scarf one.
   *
   * The arm an action is pulled against is its AVAILABILITY, not the whole run. A move only half
   * the possible sets have is offered on half the lines, and judging it by the run's total would
   * make it look unexplored for ever. This is the one correction that separates Information Set
   * MCTS from running the same bandit on a board that keeps changing underneath it.
   *
   * Everything below the root is per-board and exactly as it is in `search`: the node key carries
   * the board's index, so two possible boards never share a node.
   */
  async searchClosed(boards, { lookahead = DEFAULT_LOOKAHEAD, iterations = 4000, deadline = 0,
    seed = 1, settleLines = 0, onProgress = null, shouldStop = null } = {}) {
    this.t.resetCaches();
    this.unitCache.clear();
    this.random = randomFrom(seed);
    const bases = boards.map((board) => this.buildState(board));
    const usable = bases.filter((base) => base.active[0].some(alive) && base.active[1].some(alive));
    if (!usable.length) return { error: "Both sides need at least one Pokemon on the field." };
    const depthWanted = Math.max(LOOKAHEAD_RANGE[0], Math.min(LOOKAHEAD_RANGE[1], Math.trunc(lookahead) || DEFAULT_LOOKAHEAD));
    const searched = Math.min(SEARCH_DEPTH, depthWanted);
    const pool = usable.length;

    // One joint list per possible board, and one pooled arm per distinct action name.
    const joints = usable.map((base) => [this.jointsFor(base, 0), this.jointsFor(base, 1)]);
    const arms = [new Map(), new Map()];
    const index = usable.map(() => [new Map(), new Map()]);
    for (let d = 0; d < pool; d += 1) {
      for (let s = 0; s < 2; s += 1) {
        joints[d][s].forEach((joint, i) => {
          const name = this.jointName(joint);
          index[d][s].set(name, i);
          if (!arms[s].has(name)) arms[s].set(name, { name, n: 0, sum: 0, avail: 0, rolls: 0, shown: [d, i] });
        });
      }
    }
    if (!arms[0].size || !arms[1].size) return { error: "Neither side has an action on this board." };
    for (let s = 0; s < 2; s += 1) {
      for (const [name, arm] of arms[s]) arm.rolls = index.reduce((sum, row) => sum + (row[s].has(name) ? 1 : 0), 0);
    }

    const nodes = new Map();
    let played = 0;
    let total = 0;
    const started = Date.now();
    let sliceStart = started;
    let leading = ["", ""];
    let heldSince = 0;
    let settled = false;

    /** UCB over the arms this board offers, counted against how often each was offered. */
    const choose = (s, d) => {
      let best = null;
      let bestScore = -Infinity;
      for (const [name, at] of index[d][s]) {
        const arm = arms[s].get(name);
        if (!arm.n) return { name, at };
        const score = arm.sum / arm.n + EXPLORATION * Math.sqrt(Math.log(Math.max(2, arm.avail)) / arm.n);
        if (score > bestScore) {
          bestScore = score;
          best = { name, at };
        }
      }
      return best || { name: [...index[d][s].keys()][0], at: 0 };
    };

    while (played < iterations) {
      const d = Math.min(pool - 1, Math.floor(this.random() * pool));
      const base = usable[d];
      const state = this.cloneState(base);
      const walked = [];
      const ours = choose(0, d);
      const theirs = choose(1, d);
      // Every arm this board offered was a real choice on this line, so every one of them is
      // charged an appearance. Only the two that were taken are charged a result.
      for (let s = 0; s < 2; s += 1) for (const name of index[d][s].keys()) arms[s].get(name).avail += 1;
      let key = `${d}|`;
      let node = null;
      this.applyChosenTurn(state, joints[d][0][ours.at], joints[d][1][theirs.at], 1, null);
      key = `${key}${ours.at},${theirs.at}|`;
      node = this.stillPlaying(state) && searched > 1
        ? this.nodeAt(nodes, `${key}${this.shapeOf(state)}`, state, 1)
        : null;
      for (let depth = 1; depth < searched && node; depth += 1) {
        const a = this.select(node.stats[0], node.total);
        const b = this.select(node.stats[1], node.total);
        walked.push([node, a, b]);
        this.applyChosenTurn(state, node.joints[0][a], node.joints[1][b], depth + 1, null);
        key = `${key}${a},${b}|`;
        node = this.stillPlaying(state) && depth + 1 < searched
          ? this.nodeAt(nodes, `${key}${this.shapeOf(state)}`, state, depth + 1)
          : null;
      }
      for (let turn = walked.length + 2; turn <= depthWanted; turn += 1) {
        if (!this.stillPlaying(state)) break;
        this.applyPlannedTurn(state, turn, null);
      }
      const value = this.valueOf(state);
      const ourArm = arms[0].get(ours.name);
      const theirArm = arms[1].get(theirs.name);
      ourArm.n += 1;
      ourArm.sum += value;
      theirArm.n += 1;
      theirArm.sum += 100 - value;
      for (const [visited, a, b] of walked) {
        visited.stats[0][a].n += 1;
        visited.stats[0][a].sum += value;
        visited.stats[1][b].n += 1;
        visited.stats[1][b].sum += 100 - value;
        visited.total += 1;
      }
      total += value;
      played += 1;
      if (Date.now() - sliceStart >= SLICE_MS) {
        let holding = false;
        let settling = 0;
        if (settleLines > 0) {
          // The leader is a NAME here, not an index: under a pool of boards an index is not an
          // identity, so watching one would watch a different move from slice to slice.
          const ourLead = this.poolLeader(arms[0]);
          const theirLead = this.poolLeader(arms[1]);
          if (!ourLead || !theirLead || ourLead !== leading[0] || theirLead !== leading[1]) {
            leading = [ourLead, theirLead];
            heldSince = played;
          } else {
            settling = Math.min(1, (played - heldSince) / settleLines, played / (2 * settleLines));
            holding = hasSettled(played, heldSince, settleLines);
          }
        }
        if (onProgress) {
          onProgress({
            played, iterations, value: total / played,
            elapsed: (Date.now() - started) / 1000,
            calcs: this.t.calcs, nodes: nodes.size, settling, pool,
          });
        }
        await tick();
        sliceStart = Date.now();
        if (shouldStop && shouldStop()) break;
        if (deadline && Date.now() >= deadline) break;
        if (holding) {
          settled = true;
          break;
        }
      }
    }

    const ours = this.reportPooled(arms[0], joints, usable, 0, played, pool);
    const theirs = this.reportPooled(arms[1], joints, usable, 1, played, pool);
    // The story is one possible board played out, and it says which: a trace that showed the
    // hidden side using moves the tiles call unknown, with nothing to say where they came from,
    // would read as a bug.
    let story = null;
    if (ours.length && theirs.length) {
      try {
        // One board where BOTH leading answers exist, so the trace is a turn that could really
        // have been played; our own board if no single one offers both.
        let d = index.findIndex((row) => row[0].has(ours[0].key) && row[1].has(theirs[0].key));
        if (d < 0) d = ours[0].shown[0];
        const ourAt = index[d][0].get(ours[0].key) ?? ours[0].shown[1];
        const theirAt = index[d][1].get(theirs[0].key) ?? 0;
        story = this.playLine(usable[d], joints[d][0][ourAt], joints[d][1][theirAt], depthWanted, { trace: true });
        if (story) story.sets = this.rollShown(usable[d]);
      } catch {
        story = null;
      }
    }
    return {
      format: this.format,
      lookahead: depthWanted,
      searchedTurns: searched,
      nodes: nodes.size,
      seed, story, played, pool,
      seconds: (Date.now() - started) / 1000,
      calcs: this.t.calcs,
      settled,
      value: played ? total / played : 50,
      ours, theirs,
      space: [arms[0].size, arms[1].size],
    };
  }

  /** The arm the answer is read off: most played, ties to the better score. The settle test
   *  watches this, so it has to be the same rule the report's first row uses. */
  poolLeader(arms) {
    let best = "";
    let bestPlayed = -1;
    let bestScore = -Infinity;
    for (const [name, arm] of arms) {
      if (!arm.n) return "";
      const score = arm.sum / arm.n;
      if (arm.n > bestPlayed || (arm.n === bestPlayed && score > bestScore)) {
        bestPlayed = arm.n;
        bestScore = score;
        best = name;
      }
    }
    return best;
  }

  /** What the hidden sides were rolled as on one possible board, so the story can show them. */
  rollShown(base) {
    // `m.u` is the BASE unit: a stone holder stands in its base form until it chooses to evolve,
    // and `baseUnitFor` blanks the item to stop the stone re-evolving it. So the set this rolled
    // Pokemon really holds is on `m.mega` when there is one, and showing `m.u` would tell the
    // person their opponent came in with no item at all.
    return base.sides.map((list) => list.map((m) => {
      const held = m.mega || m.u;
      return { name: this.label(held), item: held.item || "", moves: [...(held.mon?.moves || [])] };
    }));
  }

  /**
   * One side's pooled arms as rows the page can print.
   *
   * Three numbers, not one. `rolls` is in how many of the possible boards this action existed at
   * all -- which IS the chance the hidden Pokemon has that move, and the honest reading of the
   * usage data. `score` is what the line was worth on the boards where it was played, which is a
   * conditional statement and not a promise. `played` is how much search went into it.
   */
  reportPooled(arms, joints, bases, s, total, pool) {
    const rows = [];
    for (const [name, arm] of arms) {
      const [d, at] = arm.shown;
      const joint = joints[d][s][at];
      const state = bases[d];
      rows.push({
        key: name,
        shown: arm.shown,
        actions: joint.filter((a) => !a.wait).map((a) => ({
          who: who(state.active[s][a.position].u),
          name: this.label(state.active[s][a.position].u),
          move: a.move,
          target: a.target >= 0 && state.active[1 - s][a.target]
            ? this.label(state.active[1 - s][a.target].u)
            // The partner, for a Helping Hand -- and for After You, Quash and Instruct
            // (CHAMPIONS_RULES), whose EFFECT action carries the partner's seat the same way.
            : Number.isInteger(a.partner) && a.partner >= 0 && state.active[s][a.partner]
              ? this.label(state.active[s][a.partner].u)
              : "",
          kind: a.kind,
          mega: Boolean(a.mega),
        })),
        // The actions themselves, so a caller that has to PLAY this row -- the game against the
        // Solver does -- can hand them straight to `applyChosenTurn` rather than trying to match
        // a printed line back to the action it came from.
        // `ops` TRAVELS TOO. An EFFECT action's registry ops ride on the action (`planFor` copies
        // them into the plan entry, and `statusMove` reads them from there), and this copy left
        // them behind -- so every status move the Solver chose in a played game resolved with
        // no ops at all. Measured 20 Dec 2026 in /play/: Mega Staraptor used Roost at 42% and
        // stayed at 42%, and the Solver's Swords Dance, Leech Seed and Rain Dance were the same.
        raw: joint.map((a) => ({
          position: a.position, kind: a.kind, slot: a.slot ?? null, target: a.target ?? -1,
          into: a.into ?? null, partner: a.partner ?? null, pr: a.pr ?? 0,
          move: a.move || "", spread: Boolean(a.spread), mega: Boolean(a.mega), wait: Boolean(a.wait),
          ops: Array.isArray(a.ops) ? a.ops : null,
        })),
        played: arm.n,
        share: total ? arm.n / total : 0,
        score: arm.n ? arm.sum / arm.n : 0,
        rolls: arm.rolls,
        pool,
      });
    }
    rows.sort((a, b) => b.played - a.played || b.score - a.score);
    return rows;
  }

  /**
   * The line the search settled on, played out once and written down as it goes.
   *
   * Chosen and played in ONE pass, which is the whole point. It used to collect the most played
   * joint at each turn and then replay that list from the start -- and a replay is a different
   * game: the playouts roll to hit and roll their damage, so the second pass reached a different
   * board, and a turn-2 action chosen for the first board was applied to the second. An action
   * names its Pokemon by position and its switch by a place on the bench, so on the wrong board
   * those indices point at whoever happens to be standing there. The report could then show one
   * Pokemon twice -- both of our slots reading "Sneasler: Protect" -- which is not a board the
   * game can reach.
   *
   * Walking and tracing together, every action is applied to the board it was chosen for, and
   * the node is found by `key + shapeOf(state)`, so its cached actions are indices into exactly
   * this arrangement of Pokemon.
   */
  bestLine(nodes, base, searched, lookahead) {
    const state = this.cloneState(base);
    const turns = [];
    const pick = (stats) => {
      let best = 0;
      for (let i = 1; i < stats.length; i += 1) {
        if (stats[i].n > stats[best].n
          || (stats[i].n === stats[best].n && stats[i].n && stats[i].sum / stats[i].n > stats[best].sum / stats[best].n)) best = i;
      }
      return best;
    };
    let key = "";
    let node = nodes.get("");
    let turn = 1;
    for (let depth = 0; depth < searched && node; depth += 1, turn += 1) {
      const a = pick(node.stats[0]);
      const b = pick(node.stats[1]);
      const before = this.snapshot(state);
      const chosen = [...this.describe(node.joints[0][a], state, 0), ...this.describe(node.joints[1][b], state, 1)];
      const events = [];
      this.applyChosenTurn(state, node.joints[0][a], node.joints[1][b], turn, events);
      turns.push(this.turnRecord(turn, chosen, events, before, this.snapshot(state)));
      key = `${key}${a},${b}|`;
      node = this.stillPlaying(state) ? nodes.get(`${key}${this.shapeOf(state)}`) : null;
    }
    for (; turn <= lookahead; turn += 1) {
      if (!this.stillPlaying(state)) break;
      const before = this.snapshot(state);
      const events = [];
      const plans = this.applyPlannedTurn(state, turn, events);
      turns.push(this.turnRecord(turn, this.tell(plans), events, before, this.snapshot(state)));
    }
    return { value: this.valueOf(state), turns };
  }

}
