// V582: Quick Feet never got its Speed in this engine.
//
// The game's text is two sentences, and this engine paid neither:
//
//     "When the Pokemon has a status condition, its Speed stat is boosted by 50%.
//      Being paralyzed does not lower the Pokemon's Speed stat."
//
// `engine.js`'s `effectiveSpeed` knows the Ability and reads `mon.status` -- the STAT side, the
// one `Solver.unitFor` bakes a described board into. So a board that says "burn" is already
// priced correctly. A condition this engine inflicts DURING a run is not on the stat side at
// all; it lives in `m.st`, the turn model's own slots, and `TournamentTest.speed` reads those --
// but only ever to SUBTRACT:
//
//     const par = m.bakedStatus === "par" ? 0 : (m.st?.par || 0);
//     return this.effectsOn && par > 0 ? base * (1 - 0.5 * par) : base;
//
// MEASURED, 4 Dec 2026, before a line of this was written. Jolteon is the ONLY Pokemon in this
// game with Quick Feet; base Speed 200, the same Pokemon one Ability apart:
//
//                                  Quick Feet   control   the Companion   the game
//     clean                            200        200         200           200
//     mid-run burn                     200        200         300           300     <--
//     mid-run poison                   200        200         300           300     <--
//     mid-run paralysis                100        100         300           300
//     board says burn (baked)          300         -          300           300
//
// Every mid-run figure is identical to the control: the Ability is inert. The paralysis row is
// UNREACHABLE and nearly got reported as the headline -- Jolteon is Electric, so `k.paraProof`
// is true and `m.st.par` can never rise for it in a real run. The reachable defect is a burn or
// a poison, and it is worth exactly 1.5x.
//
// HOW FAR IT REACHES, measured and not flattering: Quick Feet is in 0 of the 274 ranked Doubles
// sets and 0 of the 1,945 registered teams, and the three Jolteon sets that exist all run Volt
// Absorb. The only way to meet it is to build Jolteon with Quick Feet by hand, which the Team
// Builder allows -- and then watch the Ability do nothing in the Solver or /play/.
//
// WHY THE DAMAGE HALF IS NOT HERE. Guts, Toxic Boost, Marvel Scale and Facade read the condition
// off the stat side, and V577 measured that a mid-run condition cannot reach it: `moveHit`'s
// cache key carries the attacker's condition only through `att.id`. Widening that key prices
// every damage number on this site and is a release of its own. Speed is arithmetic the turn
// engine owns, which is the whole reason this half is fixable.
//
// NOT A NEW `*_FED` ENTRY. `BURN_FED` and `POISON_FED` (V578) answer "should this engine CHOOSE
// to inflict this?" and V578 settled that question, saying in its own header that adding these
// Abilities "would change which Pokemon the search declines to burn, which is a scoring question
// rather than this defect". That is still true. This is the PRICING question, and it is separate.
//
// THE COMPANION IS THE REFERENCE and needs no change: `mcts/data/ability_effects.json` gives
// `quickfeet` both halves as registry ops -- `{"op": "speed_multiplier", "multiplier": 1.5,
// "condition": "status"}` and `{"op": "ignore_paralysis_speed_drop"}` -- and `_effective_speed`
// reads `side.status[index]`, the live board status. `tests/test_quick_feet_v582.py` pins that so
// the two engines cannot drift back.

/** The rule as a version, so a suite can make it inert. 1: on. */
export const QUICK_FEET = 1;

/** The stamp a recorded result carries when this rule shaped it. */
export const QUICK_FEET_STAMP = "quick_feet";

/** What a status condition is worth to a Quick Feet holder's Speed. */
export const QUICK_FEET_SPEED = 1.5;

/**
 * The Abilities this module names, in the engine's compacted spelling.
 *
 * Exported because a guard that greps for an Ability cannot see a comparison that has moved
 * into a module -- V580 measured that with `blacksludge`, where the fix hid the item from the
 * guard shipping beside it. Any rule module that names an Ability should do the same.
 */
export const ABILITIES_NAMED = Object.freeze(["quickfeet"]);

/**
 * The major conditions, which is what "a status condition" means.
 *
 * Confusion is deliberately absent: it is a volatile, and the game does not count it for Quick
 * Feet. `m.st.cnf` is a slot in the same object, so leaving it out has to be deliberate.
 */
export const MAJOR_SLOTS = Object.freeze(["brn", "psn", "tox", "par", "slp", "frz"]);

const compact = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** V582's rule as a version: absent means `QUICK_FEET`, 0 means off (the world before it). */
export function quickFeetOption(value, fallback = QUICK_FEET) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Does a status condition RAISE this Ability's Speed? */
export function speedFedByStatus(ability, on = true) {
  if (!on) return false;
  return ABILITIES_NAMED.includes(compact(ability));
}

/**
 * Does this Ability ignore the paralysis Speed drop?
 *
 * The same Ability, and the same answer, but asked separately because they are two sentences of
 * the game's text and a future Ability may have one without the other.
 */
export function ignoresParalysisSpeedDrop(ability, on = true) {
  if (!on) return false;
  return ABILITIES_NAMED.includes(compact(ability));
}

/**
 * The share of a major condition the TURN engine owns, which is the share this rule may price.
 *
 * `baked` is excluded because `engine.js` already applied the Ability to it through `mon.status`,
 * and counting it twice would hand a board-burned holder 2.25x. The same split `speed` has
 * always used for paralysis, so the two representations of a condition stay out of each other's
 * way.
 */
export function statusShare(st, baked = "") {
  if (!st) return 0;
  let share = 0;
  for (const slot of MAJOR_SLOTS) {
    if (slot === baked) continue;
    share += Number(st[slot]) || 0;
  }
  return Math.min(1, Math.max(0, share));
}

/**
 * The multiplier `TournamentTest.speed` applies on top of the prepared figure.
 *
 * A probability, not a fact, so the gain is an expectation over the share that is statused --
 * which is how the paralysis term next to it has always worked.
 */
export function speedGain(share, on = true) {
  if (!on || !(share > 0)) return 1;
  return 1 + (QUICK_FEET_SPEED - 1) * share;
}

/** The stamp, in the shape every other rule module on this side publishes it. */
export function quickFeetStamp(on = true) {
  return on ? { [QUICK_FEET_STAMP]: QUICK_FEET } : {};
}
