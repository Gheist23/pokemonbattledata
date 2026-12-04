// V579: "The Pokemon takes damage only from attacks" -- in the engine that takes the damage.
//
// V578 named this and scoped it out. `builder/engine.js` has known the Ability all along
// (`if (hazards && ability === "magic guard")` at :1423, `} else if (ability !== "magic guard")`
// at :2162) and so has `optimize-objective.js` (`RECOIL_IMMUNE`, `this.magicGuard`). The TURN
// engine never asked, so the Ability did nothing there at all.
//
// MEASURED, 4 Dec 2026, before a line of this was written. Reuniclus -- Magic Guard in 100% of
// its games and a Life Orb in 100% of them (meta-doubles.json, #241) -- against the same
// Reuniclus with Overcoat, as shares of its own bar:
//
//                                          Magic Guard   without it
//     burn, landed mid-run                   -0.0625       -0.0625
//     burn, the board's own                  -0.0625       -0.0625
//     poison                                 -0.1250       -0.1250
//     bad poison (counter 2)                 -0.1875       -0.1875
//     sandstorm                              -0.0625       -0.0625
//     Leech Seed                             -0.1250       -0.1250
//     Stealth Rock                           -0.1250       -0.1250
//     ITS OWN LIFE ORB                       -0.1000       -0.1000
//     Rocky Helmet + Rough Skin, one hit     -0.2917       -0.2917
//
// Nine channels, nine identical numbers. The live set it costs most is the one that is always
// both: a Life Orb Reuniclus paid a tenth of its bar for every attack it landed and the game
// charges it nothing. Clefable (#79) runs the Ability in 13.4% of its games, Alakazam (#124) in
// 12.6%.
//
// THE APP IS THE REFERENCE FOR MOST OF THIS AND NOT ALL OF IT. `mcts/engine.py` asks
// `magic_guard` in nine places -- recoil and the Life Orb, the three status chips, Salt Cure,
// Curse, the sandstorm, Sticky Barb, Black Sludge, binding damage, Leech Seed and the registry's
// `end_turn_damage` op -- and misses exactly two, which V579 fixes there: hazard damage and the
// defender's contact answer. Afterwards both engines agree on every channel the website has.

/** The rule as a version, so a suite can make it inert. */
export const MAGIC_GUARD = 1;

/** The stamp a recorded result carries when this rule shaped it. */
export const MAGIC_GUARD_STAMP = "magic_guard";

/**
 * WHAT THE ABILITY STOPS, as the list this release implements. Written out because "only from
 * attacks" is a sentence and a model needs an enumeration, and because the next person to add a
 * residual needs to know that the question exists.
 *
 *   * the status chip -- burn, poison, bad poison;
 *   * the weather chip (sand; this site's Snow charges nothing anyway);
 *   * Leech Seed -- and the DRINKER gets nothing, because in the game the move simply does
 *     nothing to a Magic Guard holder rather than hurting nobody and feeding somebody;
 *   * its own Life Orb and its move's recoil;
 *   * hazard damage;
 *   * a defender's contact answer -- Rocky Helmet, Rough Skin, Iron Barbs.
 */
export const STOPS = Object.freeze([
  "burn", "psn", "tox", "weather", "seed", "lifeorb", "recoil", "hazard", "helmet", "roughskin",
]);

/**
 * WHAT IT DOES NOT STOP, which is the half a fix like this gets wrong.
 *
 *   * A MOVE'S OWN HP COST (`hpcost`: Substitute, Belly Drum). The Ability does not stop a
 *     Pokemon spending its own health, and `mcts/engine.py` does not gate it either -- gating it
 *     here would create exactly the drift this release closes.
 *   * Pain Split, which SETS health rather than damaging.
 *   * Direct attack damage, which is the Ability's own text.
 *   * Every GAIN: Leftovers, Aqua Ring, Grassy Terrain, Sitrus, Oran, drain, Shell Bell and
 *     V578's Poison Heal. None of those is damage.
 *
 * STRUGGLE needs no exception here, because this engine has none: "NO STRUGGLE. A Pokemon whose
 * every move is out keeps its switches and otherwise waits" (`tournament-test.js`). The app has
 * Struggle and already exempts its recoil from Magic Guard, so the two still agree.
 */
export const DOES_NOT_STOP = Object.freeze(["hpcost", "painsplit", "heal", "leftovers", "grassy",
  "aquaring", "sitrus", "oran", "drain", "shellbell", "sapped", "poisonheal"]);

/** V579's rule as a version: absent means the fallback, 0 means off (the world before it). */
export function magicGuardOption(value, fallback = MAGIC_GUARD) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Does this Pokemon's Ability stop indirect damage?
 *
 * BY NAME, and by the registry op if it ever arrives. `magic_guard` is **not exported to this
 * site at all** -- `data/builder/move-effects.json` holds zero occurrences of it, and of its 38
 * `abilityOps` entries not one begins with `magic` -- so the name is the only thing available
 * today. That
 * is sound for this Ability in a way it would not be for `status_immunity`: the name IS the whole
 * rule, with no per-entry variation to lose. Asking the op as well means the day the exporter's
 * whitelist gains `magic_guard` this picks it up with no second edit, which is the same shape
 * `poisonProof` uses (`abilityImmunity(...) || POISON_IMMUNE.has(...)`).
 */
export function guardsAgainstResidual(ability, effects = null, on = true) {
  if (!on) return false;
  const key = String(ability || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (key === "magicguard") return true;
  for (const fx of effects?.[key] || []) {
    if (fx?.op === "magic_guard") return true;
  }
  return false;
}

/** The stamp, in the shape every other rule module on this side publishes it. */
export function magicGuardStamp(on = true) {
  return on ? { [MAGIC_GUARD_STAMP]: MAGIC_GUARD } : {};
}
