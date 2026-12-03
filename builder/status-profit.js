// V578: an immunity and a gift are not the same fact.
//
// `tournament-test.js` carried one list per condition and asked it two different questions:
//
//     const BURN_PROOF   = new Set([..., "guts"]);
//     /** Beyond the registry's own `status_immunity`: Poison Heal is fed by poison rather than
//      *  hurt by it, and Comatose is permanently asleep so nothing else can land. */
//     const POISON_PROOF = new Set(["poisonheal", "comatose"]);
//
// The docstring says it outright, so nobody mistook the game's rule. The two questions are:
//
//   * CAN THIS LAND? -- the game's immunity. A Fire type cannot be burned; a Guts holder can,
//     and profits from it.
//   * SHOULD THIS ENGINE PUT IT THERE? -- which for a Guts or Poison Heal holder really is
//     "no" wherever a move is CHOSEN, because handing it the condition is a gift.
//
// One list answering both is harmless in every caller that chooses. It is not harmless in the
// one caller that takes a condition from OUTSIDE a run.
//
// MEASURED, 3 Dec 2026, before a line of this was written. `Solver.unitFor` sets the stat side
// straight off the row with no immunity check at all (`mon.status = STATUS_EFFECTS[...].mon`),
// while `Solver.buildState` twenty lines later refuses the probability SLOT when the proof flag
// is set. The two representations of a condition disagreed, and the half refused was the half
// that costs. Conkeldurr, Drain Punch into a Dondozo, one Solver turn:
//
//                                    Drain Punch   mon.status  bakedStatus  st.brn  paid/turn
//     Guts, clean                       0.2130      -            -            0      0.0000
//     Guts, board says burned           0.3093      Burned       -            0      0.0000   <--
//     Sheer Force, clean                0.2130      -            -            0      0.0000
//     Sheer Force, board says burned    0.1055      Burned       brn          1      0.0625
//
// The same Pokemon on the same board, one Ability apart: Guts took +45.2% damage and paid
// NOTHING, while the one without it correctly lost half its damage and paid a sixteenth a turn.
//
// AND POISON HEAL WAS WORSE, because V577 had already made it reachable. V577's orb asks
// `ORB_IMMUNITY`, not `poisonProof`, so a Toxic Orb Breloom is poisoned in the Solver and
// /play/ today -- and Poison Heal is modelled NOWHERE on this site (`engine.js` has Guts,
// Toxic Boost, Flare Boost, Quick Feet and Marvel Scale; it has no `poisonheal`), so:
//
//     Toxic Orb Breloom, Solver, statusItemsRule: 1
//       turn 1   hp 1.0000 -> 1.0000   (the orb's landing turn, free)
//       turn 2   hp 1.0000 -> 0.8750   (paid 0.1250)
//       turn 3   hp 0.8750 -> 0.6875   (paid 0.1875)
//       turn 4   hp 0.6875 -> 0.4375   (paid 0.2500)
//
// 43.75% of its bar gone by turn four for nothing at all -- V577's own thumb on the scale,
// pressing the way V577 exists to prevent. Which is why the healing is half of this release:
// fixing the gate without it would only change the shape of the penalty.
//
// THE COMPANION HAS NEITHER DEFECT, and is the reference here. `mcts/engine.py`'s
// `_inflict_status` asks only real immunities -- Fire / Water Veil / Water Bubble for a burn,
// Poison / Steel / Immunity for a poison, plus the registry's `status_immunity` ops -- and its
// `_end_turn` pays Poison Heal `+12.5` instead of the chip, for `poison` and for `toxic`. So
// this release is one-sided on purpose: it brings the website up to the app, and the app's
// correctness is pinned by `tests/test_status_profit_v578.py` so the two cannot drift back.
//
// WHY THE ENTRIES ARE NOT SIMPLY DELETED. Removing `guts` from `BURN_PROOF` would also change
// every caller that chooses -- `burnPlan`, the Solver's `k.wisp` bid, the legacy burn path --
// and would let a Fire move's secondary burn land on a Guts holder through `applyStatus`. A
// condition landed MID-RUN cannot reach the stat side at all (V577 measured it: `moveHit`'s key
// carries the attacker's condition only through `att.id`), so that burn would charge the
// sixteenth and withhold the 1.5x. A penalty again. So the two questions get two flags, and the
// proof sets are DERIVED from these two facts rather than written out a second time.

/** The rule as a version, so a suite can make it inert. 1: on. */
export const STATUS_PROFIT = 1;

/** The stamp a recorded result carries when this rule shaped it. */
export const STATUS_PROFIT_STAMP = "status_profit";

/**
 * THE GAME'S OWN BURN IMMUNITIES, ability side. `BURN_PROOF` minus Guts, and nothing else moved:
 * the Fire type is added by the kit and the registry's `status_immunity` is deliberately NOT
 * consulted for a burn here, because it never was -- these five are hand-listed and widening
 * the question would move numbers this release has no business moving.
 */
export const BURN_IMMUNE = Object.freeze(new Set([
  "waterveil", "waterbubble", "thermalexchange", "comatose", "purifyingsalt",
]));

/**
 * THE GAME'S OWN POISON IMMUNITIES, ability side. `POISON_PROOF` minus Poison Heal. Comatose is
 * permanently asleep, so nothing else can land on it; the Steel and Poison types, Immunity and
 * the rest of the registry's `status_immunity` are added by the kit as they always were.
 */
export const POISON_IMMUNE = Object.freeze(new Set(["comatose"]));

/**
 * A BURN IS A GIFT TO THESE. Exactly the one entry being moved out of `BURN_PROOF`.
 *
 * Flare Boost, Quick Feet and Marvel Scale are real gains in `engine.js` and are deliberately
 * NOT here: putting them in would change which Pokemon the search declines to burn, which is a
 * scoring question rather than this defect. For a BOARD condition they are already priced
 * correctly, because `unitFor` tells the calculator and the calculator knows all three.
 */
export const BURN_FED = Object.freeze(new Set(["guts"]));

/** POISON IS A GIFT TO THESE. Exactly the one entry being moved out of `POISON_PROOF`. */
export const POISON_FED = Object.freeze(new Set(["poisonheal"]));

/**
 * What a Poison Heal holder GAINS each turn instead of the chip: an eighth of its max HP, flat,
 * whatever the bad-poison counter says. The Companion's `_end_turn` is the same number
 * (`+12.5`), which is what keeps the two engines on one answer.
 */
export const POISON_HEAL_SHARE = 1 / 8;

/**
 * "This engine will not put this condition on this Pokemon" -- the union, which is what the two
 * proof sets have always meant and what every chooser and `applyStatus` keep asking. Built here
 * so the two facts are stated once each.
 */
export function proofSet(immune, fed) {
  return Object.freeze(new Set([...immune, ...fed]));
}

/** V578's rule as a version: absent means `STATUS_PROFIT`, 0 means off (the world before it). */
export function statusProfitOption(value, fallback = STATUS_PROFIT) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Does poison FEED this Ability rather than hurt it? Asked by the two residual payers. */
export function poisonFeeds(ability, on = true) {
  if (!on) return false;
  return POISON_FED.has(String(ability || "").toLowerCase().replace(/[^a-z0-9]+/g, ""));
}

/** The stamp, in the shape every other rule module on this side publishes it. */
export function statusProfitStamp(on = true) {
  return on ? { [STATUS_PROFIT_STAMP]: STATUS_PROFIT } : {};
}
