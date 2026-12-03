// V577: the turn engine self-inflicts its holder's orb, once it can price what that costs
// and what it buys.
//
// V576 put the orb's status on every Pokemon the four Team Evaluation scores are measured on,
// and stopped there on purpose -- "nor does it model the turn of delay or the residual damage;
// the four scores are steady-state measures of a set". The turn engine was left out, on the
// reasoning that writing a status under a board somebody described is the Calculator problem.
//
// A ROLLOUT IS NOT A DESCRIBED BOARD. It simulates turns, and in the game a Toxic Orb badly
// poisons its holder at the END of the turn it is first held -- turn one clean, turn two onwards
// not. So the question had to be asked of the turn engine on its own terms.
//
// THE RULE THE ANSWER TURNS ON. A rollout should self-inflict exactly where it can price BOTH
// halves. A model that charges the residual and withholds the boost is as dishonest as one that
// grants the boost and withholds the residual -- the same thumb on the scale, pressing the other
// way. V576 held itself to that bar (`tests/run-status-items.mjs` asserts the Flame Orb LOSS as
// well as the gain) and so does this.
//
// MEASURED FIRST, 3 Dec 2026, before a line of this was written. A status landed MID-RUN could
// not change a single damage number, while the same status on the BOARD changed all of them:
//
//     Zangoose @ Toxic Orb (Toxic Boost + Facade)   clean    board            landed mid-run
//       Facade                                      0.1693   0.6717 (3.968x)  0.1693 (1.000x)
//       Close Combat                                0.1924   0.3833 (1.992x)  0.1924 (1.000x)
//       Quick Attack                                0.0992   0.1960 (1.975x)  0.0992 (1.000x)
//     Conkeldurr @ Flame Orb (Guts)
//       Drain Punch                                 0.2130   0.3093 (1.452x)  0.2130 (1.000x)
//       Mach Punch                                  0.1150   0.1693 (1.471x)  0.1150 (1.000x)
//       Knock Off                                   0.1201   0.1812 (1.508x)  0.1201 (1.000x)
//
// (shares of a Dondozo's bar.) WHY: `TournamentTest.moveHit`'s damage-cache key carries the
// DEFENDER's live condition -- `conditionOf(target)` -> `defCond` -> `defender.status =
// LIVE_STATUS[defCond]` inside `calc` -- and carries the ATTACKER's status only through
// `att.id`, the id of a unit `Solver.unitFor` built once out of `mon.status`. `calc` does
// `const attacker = { ...att.mon }` and never writes a status onto it. The attacker's half of
// the mechanic is frozen before the run starts.
//
// The COST, meanwhile, was always charged mid-run: `deal` halves a physical move by `st.brn`
// for a non-baked burn, and `endOfTurn` chips `own("psn"|"tox"|"brn")` -- as a share of a bar
// per turn, toxic 0.0625 / 0.125 / 0.1875 / 0.25 / 0.3125 as `toxTurns` ramps, burn a flat
// 0.0625. So simply inflicting the orb would have charged Zangoose up to 31% of a bar a turn
// and withheld 1.98x-3.97x. That is not the game's rule, it is a penalty, and it is the reason
// this release is two changes and not one.
//
// WHAT THIS DOES, in `tournament-test.js`:
//
//   1. `statusUnit(unit, status)` -- a STATUS TWIN. The same Pokemon as a different unit whose
//      `mon.status` is the orb's, cached on the base unit and `prepare`d, so it gets an id of
//      its own and therefore a damage-cache slot of its own. Modelled line for line on
//      `itemUnit` and `typedUnit`, which do exactly this for an item and for a type; the engine
//      already swaps a unit under a standing Pokemon in five places (`setItem`, `setAbility`,
//      the Mega swap, `solver.js:1531`). NO cache key widens -- the key's own comment says it
//      cannot ("already past the integer range a double holds exactly"), which is why a twin
//      and not another factor.
//
//   2. `inflictItemStatus(m)` -- at the end of a turn, beside Leftovers, the one place the
//      residual is settled. It writes the three things `Solver.buildState` writes for a board
//      condition, together and for the same reason: `st[slot] = 1` (the probability slot every
//      live reader looks at), the legacy boolean (what the board's own per-turn path pays), and
//      `bakedStatus = slot` (which stands `deal`'s halving and `endOfTurn`'s own chip down, so
//      the condition is paid ONCE). Writing the slot without `bakedStatus` is how a burn came
//      to take an eighth a turn instead of a sixteenth; writing the twin without the slot would
//      give the boost and charge nothing.
//
// THE ORB ASKS ITS OWN IMMUNITY QUESTION, and does not reuse `BURN_PROOF` / `POISON_PROOF`.
// Those sets answer "can a MOVE land this?" and they conflate "immune" with "it would not hurt
// them": `BURN_PROOF` contains `guts` and `POISON_PROOF` contains `poisonheal`. Neither is an
// immunity in the game -- Guts profits from a burn and Poison Heal is fed by poison, and a
// Toxic Orb Breloom and a Flame Orb Conkeldurr are the two most-played orb sets there are. (Both
// of those are live defects of their own: a board-burned Guts holder today gets the 1.45x and
// pays no sixteenth, because the slot was refused while `mon.status` was set anyway. Fixing
// them globally moves published Tournament Test numbers and changes what Will-O-Wisp and Toxic
// can do across the site, so they are named here and left for their own release.)
//
// THE TOURNAMENT TEST OPTS OUT BY CONSTANT: `TOURNAMENT_STATUS_ITEMS = 0`, beside
// `TOURNAMENT_LAST_RESORT = 0` and twenty others. Its numbers are published and compared
// against the Companion, and the rule moves them. The Solver page and `/play/` ask for 1.
//
// THE COMPANION'S HALF is `pokemon_champions_tool/rollout_status_items_v577.py`. Its rollout has
// self-inflicted both orbs since its first commit, at this same timing, and priced seven of the
// eight orb-holder shapes correctly -- Guts 1.500x, Flare Boost 1.500x, Facade 2.000x, a bare
// Flame Orb 0.500x. The one it got wrong was Toxic Boost at 1.000x, absent from
// `mcts/data/ability_effects.json` entirely, so its half of this release is that multiplier. The
// two must stay together or the app and the site search the same Zangoose differently.

import { ITEM_STATUS } from "./status-items.js";

/** The rule version; the Solver and `/play/` ask for this, the Tournament Test for 0. */
export const ROLLOUT_STATUS_ITEMS = 1;

/** The recording key the stamp is filed under, for a replay that must not move. */
export const ROLLOUT_STATUS_ITEMS_STAMP = "rollout_status_items";

/**
 * What the turn model calls each of the Damage Calculator's conditions.
 *
 * `STATUS_EFFECTS` in `solver.js` is the three-way table (`mon` / `slot` / `turn`) and this is
 * its `mon` -> `slot` column, said here because `solver.js` imports this file's siblings and not
 * the other way round. The `turn` column is the legacy boolean's name, which `inflictItemStatus`
 * needs for the same reason `buildState` does.
 */
const SLOT_BY_LABEL = Object.freeze({
  burned: { slot: "brn", flag: "burn" },
  poisoned: { slot: "psn", flag: "psn" },
  "badly poisoned": { slot: "tox", flag: "tox" },
  paralyzed: { slot: "par", flag: "" },
  asleep: { slot: "slp", flag: "sleep" },
  frozen: { slot: "frz", flag: "frozen" },
});

/** An item name as `ROLLOUT_ITEM_STATUS` keys it -- V576's own spelling, so the two tables
 *  are looked up the same way and a key cannot drift between them. */
export function rolloutItemKey(item) {
  return String(item ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const itemKey = rolloutItemKey;

/**
 * `{item key: {status, slot, flag}}` -- the whole rule's table, DERIVED from V576's.
 *
 * Not a second copy: `ITEM_STATUS` is the one place the project says which items status their
 * holder, and this is that table said in the turn model's words. Adding an item is a change to
 * V576 and nothing else.
 */
export const ROLLOUT_ITEM_STATUS = Object.freeze(Object.fromEntries(
  Object.entries(ITEM_STATUS).map(([item, status]) => {
    const seat = SLOT_BY_LABEL[String(status).trim().toLowerCase()];
    return [itemKey(item), Object.freeze({ status, slot: seat?.slot || "", flag: seat?.flag || "" })];
  }).filter(([, seat]) => seat.slot),
));

/** `rollout` as a version: absent means the caller's default, 0/false/"off" means off. */
export function rolloutStatusItemsOption(value, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** What the item on this Pokemon inflicts on it, or null when it inflicts nothing. */
export function orbStatusOf(item) {
  return ROLLOUT_ITEM_STATUS[itemKey(item)] || null;
}

/**
 * What the orb's status cannot be laid on, by slot: the game's TYPE immunities, the registry
 * `status_immunity` kind to ask the Ability about, and the Abilities that genuinely refuse it.
 *
 * THE ORB'S QUESTION, NOT A MOVE'S, which is why this table exists at all rather than reusing
 * the engine's `burnProof` / `poisonProof` kit flags. Those are built from `BURN_PROOF` and
 * `POISON_PROOF`, and those two lists contain `guts` and `poisonheal` -- not immunities, but the
 * two Abilities orbs exist to feed. A Flame Orb Conkeldurr and a Toxic Orb Breloom are the two
 * most-played orb sets in the game and both lists refuse them.
 *
 * `ability` is short on purpose and every member says so in its own text: Comatose is
 * permanently asleep so nothing else lands, Purifying Salt refuses every condition, and Water
 * Veil, Water Bubble and Thermal Exchange say "cannot be burned". `immunity` and the rest come
 * from the registry through `kind`, which is where the two codebases already agree. GUTS AND
 * POISON HEAL ARE NOT HERE.
 *
 * `TournamentTest.orbStatusLands` asks the question, because only it can reach the registry.
 */
export const ORB_IMMUNITY = Object.freeze({
  brn: Object.freeze({
    types: Object.freeze(["Fire"]),
    kind: "burn",
    ability: new Set(["waterveil", "waterbubble", "thermalexchange", "comatose", "purifyingsalt"]),
  }),
  psn: Object.freeze({
    types: Object.freeze(["Poison", "Steel"]),
    kind: "poison",
    ability: new Set(["comatose", "purifyingsalt"]),
  }),
  tox: Object.freeze({
    types: Object.freeze(["Poison", "Steel"]),
    kind: "poison",
    ability: new Set(["comatose", "purifyingsalt"]),
  }),
});
