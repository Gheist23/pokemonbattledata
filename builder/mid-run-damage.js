// V583: a condition THIS ENGINE inflicts is invisible to the damage side.
//
// Three doors put a condition on a Pokemon and only one of them was broken:
//
//   * the board declares it -- `Solver.unitFor` writes `mon.status`, which `calc` reads. Right.
//   * V577's orb -- `inflictItemStatus` swaps the unit for a `statusUnit` twin. Right.
//   * a move or a hazard -- `applyStatus` writes `st[slot]` and NOTHING ELSE LEARNS OF IT.
//
// So Guts, Toxic Boost, Flare Boost and Facade were unpaid for exactly the conditions this
// engine inflicts itself, while the burn's halving in `deal` was charged in full. MEASURED
// 7 Dec 2026, the share of a target's bar actually lost, so `deal` is included:
//
//                                             clean    mid-run    board    the game
//     Guts (Conkeldurr, Drain Punch), burn     0.2218    0.1109    0.3204    0.3204
//       control: Sheer Force                   0.2218    0.1109    0.1102    right
//     Toxic Boost (Zangoose, Facade), poison   0.1764    0.1764    0.6913    0.6913
//       control: no Ability, Facade only       0.1764    0.1764    0.3463    0.3463
//
// A GUTS HOLDER DID 0.50x ITS CLEAN DAMAGE WHERE THE GAME GIVES IT 1.50x -- a factor of three,
// in the wrong direction: it got the halving Guts exists to be spared and lost the gain. An
// ordinary attacker's mid-run burn is correct, because `deal` halves it there; that line's own
// comment says it "knows the two exceptions this line does not, Guts and Facade."
//
// A TWIN AND NOT A CACHE FACTOR, which V577 settled and this module only applies: `moveHit`'s
// key is "already past the integer range a double holds exactly", and three later factors --
// the Electric Boost, the eaten resistance berry, the defender's screens -- each took a
// SEPARATE STORE rather than a place in the key for that reason. A sixth factor would lose
// precision in every cached damage number on the site. The twin carries its own `id`, and the
// id is already a factor, so nothing in the key moves at all.
//
// AT CERTAINTY, AND NOT IN PROPORTION. `conditionOf` -- the function that puts the DEFENDER's
// condition in the same key -- answers only when the slot is `>= 1`, so this follows the
// engine's own convention rather than inventing a second one. A partial share keeps the number
// it has today. Toxic Spikes reaches certainty in ONE step (`applyStatus(m, ..., 1)`), and a
// move's own status arrives at 0.85-0.9 and reaches 1 on a second application.
//
// WHAT THIS MODULE DELIBERATELY DOES NOT DO: set `bakedStatus`. Measured, because it looked
// like the obvious fourth write and it is a trap -- with it set, `endOfTurn` charged a poison
// 0.0000 instead of 0.1250, since `bakedStatus` stands the per-turn payer down in favour of
// `Solver.residual`, and a Tournament Test has no residual. So the chip would simply go unpaid.
// `deal` is told the other way instead, by the question it actually means to ask.
//
// Not deployed as data: this is a builder module like `quick-feet.js` and `black-sludge.js`.

/**
 * The rule as a version. **0: OFF.**
 *
 * Unlike V578, V580, V581 and V582 and exactly like V577 and V579, this one CAN move a
 * published number. Measured live on 7 Dec 2026: Guts has 6 holders in the game, **2 ranked
 * sets** and **4 of the 1,945 registered teams**, and Toxic Spikes puts a certain poison on a
 * grounded non-Poison holder in one step. So a Tournament Test figure moves, and the Tournament
 * Test's figures are published and compared against the Companion. The Solver and `/play/` ask
 * for version 1 through `analysis-worker.js`, as they do for `TOURNAMENT_STATUS_ITEMS` and
 * `TOURNAMENT_MAGIC_GUARD`.
 *
 * (V582 measured Guts at ZERO ranked sets three days earlier. Counted live, never pinned.)
 */
export const MID_RUN_DAMAGE = 0;

/** The stamp a recorded result carries when this rule shaped it. */
export const MID_RUN_DAMAGE_STAMP = "mid_run_damage";

/**
 * The Abilities whose own damage a condition changes, for a guard to find. Marvel Scale is
 * NOT here and that is the measurement's doing: it reads the DEFENDER's condition, which has
 * always been in the key (`defCond`), and it is already right mid-run -- 0.1073 against the
 * board's 0.1073, where a clean Milotic takes 0.1601.
 *
 * Flare Boost is here for symmetry and cannot fire: no Pokemon in this game has it (measured
 * three releases running). Leaving it out would be a second list to keep in step with
 * `engine.js`'s.
 */
export const ABILITIES_NAMED = Object.freeze(["guts", "toxicboost", "flareboost"]);

/** The same for moves, by `info.key`. Facade is the only one in this game. */
export const MOVES_NAMED = Object.freeze(["facade"]);

/**
 * WHICH condition feeds which, by slot -- so a twin is never built for a condition that would
 * not change the number. Guts takes any of them; the other two are specific, and Facade's four
 * are the four the game's text names.
 */
export const FED_BY_ABILITY = Object.freeze({
  guts: Object.freeze(["brn", "psn", "tox", "par", "slp", "frz"]),
  toxicboost: Object.freeze(["psn", "tox"]),
  flareboost: Object.freeze(["brn"]),
});

/** Facade is as strong again when its user is burned, poisoned or paralysed. */
export const FED_BY_MOVE = Object.freeze({
  facade: Object.freeze(["brn", "psn", "tox", "par"]),
});

/**
 * THE CALCULATOR'S OWN SPELLING of each slot, which is what `statusUnit` writes onto
 * `mon.status`.
 *
 * A SECOND COPY, and it is on purpose: the authority is `STATUS_EFFECTS` in `solver.js`, and
 * `solver.js` imports from `tournament-test.js`, so a module `tournament-test.js` imports
 * cannot import it back without a cycle. `tests/run-mid-run-damage.mjs` imports both and
 * asserts they are identical, so drift between them is a red suite rather than a silent
 * mismatch that would hand `statusUnit` a spelling the calculator ignores.
 */
export const MON_STATUS = Object.freeze({
  brn: "Burned", psn: "Poisoned", tox: "Badly Poisoned",
  par: "Paralyzed", slp: "Asleep", frz: "Frozen",
});

const compact = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** `midRunDamage` as a version: absent means the default, 0/false/"off" means off. */
export function midRunDamageOption(value, fallback = MID_RUN_DAMAGE) {
  if (value === undefined || value === null) return fallback;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/**
 * Does THIS condition change what THIS attacker's damage is?
 *
 * `moves` is the unit's own move list (`unit.moves`), read by `info.key` -- the same spelling
 * `tournament-test.js` uses everywhere else for a move.
 */
export function damageFedBy(slot, ability, moves = [], on = true) {
  if (!on) return false;
  const field = String(slot || "");
  if (!field || !MON_STATUS[field]) return false;
  const key = compact(ability);
  if ((FED_BY_ABILITY[key] || []).includes(field)) return true;
  for (const info of moves || []) {
    const move = compact(info?.key || info?.name);
    if ((FED_BY_MOVE[move] || []).includes(field)) return true;
  }
  return false;
}

/**
 * HAS THE DAMAGE CALCULATOR ALREADY SEEN THIS BURN? -- which is the question `deal` means to
 * ask and could not, so it asked `bakedStatus === "brn"` instead: a proxy that was exactly
 * right while a board was the only way a calculator-visible burn could arrive.
 *
 * With a twin in place it is no longer the same question, and the difference is measured.
 * Facade user, mid-run burn, the share of a bar its target loses:
 *
 *     clean                            0.1764
 *     today, no twin                   0.0882   <- halved, Facade's doubling withheld
 *     twin, and `deal` still halving   0.1732   <- HALVED TWICE
 *     the board's answer, right        0.3463
 *
 * So the second half of this rule is as necessary as the first, and without it the release
 * would be two fixes that undo each other.
 */
export function burnWasHandedToTheCalculator(unit, on = true) {
  if (!on) return false;
  return String(unit?.mon?.status || "").trim() === MON_STATUS.brn;
}

/** What a recorded result carries, so a reader can tell which rule shaped it. */
export function midRunDamageStamp(on = true, version = MID_RUN_DAMAGE) {
  return on ? { [MID_RUN_DAMAGE_STAMP]: version } : {};
}
