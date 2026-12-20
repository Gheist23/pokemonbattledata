// The battle rules Pokemon Champions changed from the mainline games.
//
// The turn engine was written to the mainline games' numbers, and a played game (/play/) and
// the Solver page claim to be Pokemon Champions. Measured in a played game on 20 Dec 2026:
//
//   * TAILWIND AND TRICK ROOM WERE ONE TURN SHORT. Both were set to the turns that remain AFTER
//     the turn they go up on (3 and 4) and then counted down at the end of that same turn by
//     `Solver.tickBoard`, so a Tailwind set on turn 1 was gone on turn 4 and a Trick Room set
//     on turn 1 was gone on turn 5. The game gives Tailwind four turns counting the one it is
//     set on (it is up for turns 2, 3 and 4) and Trick Room five. The Companion has it right
//     (`mcts/engine.py`: tailwind = 4, trick_room = 5, ticked at every turn end).
//   * PARALYSIS took one turn in four. Champions takes one in eight; the Speed halving stays.
//   * SLEEP was a fixed two turns. Champions: the first turn is always lost, the Pokemon wakes on
//     its second try one time in three, and it always wakes on its third.
//   * FREEZE thawed one turn in five, at the END of a turn, with no limit. Champions: a frozen
//     Pokemon thaws on a try one time in four and always on its third, and like a waking
//     sleeper it thaws AS IT TRIES TO MOVE and acts on that same turn.
//   * Sleep and freeze are checked BEFORE a flinch, as in the game. A Fake Out into a sleeping
//     Pokemon used to cost it nothing and add a turn to its sleep.
//
// Sources: the Champions changes to paralysis, sleep and freeze were reported at release
// (games.gg, "Pokemon Champions nerfs freeze, sleep and paralysis"; infovgc.com, "paralisis,
// sueno y congelacion en Champions"). Tailwind and Trick Room are unchanged from the mainline
// games; only the engine's count was wrong.
//
// A RULE AND NOT A FIX, because the Tournament Test's numbers are published and compared
// against the Companion: every Tailwind and Trick Room in a scored game would move them. The
// played game and the Solver ask for version 1 through `analysis-worker.js`, the same two
// construction sites every other live rule is turned on at. `evaluation.tournament` is not.
//
// Not deployed as data: this is a builder module like `quick-feet.js` and `mid-run-damage.js`.

/** The rule as a version. **0: OFF.** */
export const CHAMPIONS_RULES = 0;

/** The stamp a recorded result carries when this rule shaped it. */
export const CHAMPIONS_RULES_STAMP = "champions_rules";

/**
 * Tailwind and Trick Room as SET, counting the turn they go up on. The end-of-turn tick runs on
 * that turn too, so these leave 3 and 4 on the board for the next turn -- which is exactly what
 * `FIELD_TURNS` in `solver.js` calls the most a board can carry into a turn.
 */
export const TAILWIND_SET = 4;
export const TRICK_ROOM_SET = 5;

/** The share of its turns a paralysed Pokemon loses: Champions one in eight, the games one in four. */
export const PARALYSIS_LOSS = 0.125;
export const PARALYSIS_LOSS_MAINLINE = 0.25;

/** Sleep: the second try wakes it one time in three; the third always does. */
export const SLEEP_WAKE_ON_SECOND = 1 / 3;
export const SLEEP_MAX_LOST = 2;

/** Freeze: a try thaws it one time in four; the third try always does. */
export const FREEZE_THAW_CHANCE = 0.25;
export const FREEZE_MAX_LOST = 2;

/** `championsRule` as a version: absent means the default, 0/false/"off" means off. */
export function championsRulesOption(value, fallback = CHAMPIONS_RULES) {
  if (value === undefined || value === null) return fallback;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** The share of a paralysed Pokemon's turns that are lost, under the rule or without it. */
export function paralysisLoss(on) {
  return on ? PARALYSIS_LOSS : PARALYSIS_LOSS_MAINLINE;
}

/**
 * How many tries a sleep that has just landed will take, rolled once when it lands: one (it
 * wakes on its second try) a third of the time, two otherwise. Rolling it up front is the same
 * distribution as rolling each try, and it is what `idle` -- the counter the turn loop skips a
 * Pokemon by -- already means.
 */
export function sleepTriesRolled(roll) {
  return roll() < SLEEP_WAKE_ON_SECOND ? 1 : SLEEP_MAX_LOST;
}

/** Does a frozen Pokemon thaw on this try? `tries` counts this one, from 1. */
export function thawsOnTry(tries, roll) {
  if (tries > FREEZE_MAX_LOST) return true;
  return roll() < FREEZE_THAW_CHANCE;
}

/**
 * THE TEAM RULES: Pokemon Champions' Species Clause and Item Clause (both enforced in Ranked
 * and at official tournaments). No two Pokemon of one Pokedex number -- so Heat Rotom beside
 * Wash Rotom is two Rotom, and Indeedee beside Indeedee-F two Indeedee -- and no two Pokemon
 * holding the same item.
 *
 * `baseIds` is app-data.json's `baseSpeciesIds` (a compact species or form name -> its compact
 * base species); a name it does not list is its own base. Null for a legal team, else which
 * clause and the two Pokemon that break it.
 */
export function clauseBreach(sets, baseIds = {}) {
  const key = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const baseOf = (set) => {
    for (const name of [set.form, set.species]) {
      const k = key(name);
      if (k && baseIds[k]) return baseIds[k];
    }
    return key(set.species || set.form);
  };
  const species = new Map();
  const items = new Map();
  for (const set of sets || []) {
    if (!set || !(set.species || set.form)) continue;
    const name = set.form || set.species;
    const id = baseOf(set);
    if (species.has(id)) return { clause: "species", names: [species.get(id), name] };
    species.set(id, name);
    const item = key(set.item);
    if (!item) continue;
    if (items.has(item)) return { clause: "item", item: set.item, names: [items.get(item), name] };
    items.set(item, name);
  }
  return null;
}
