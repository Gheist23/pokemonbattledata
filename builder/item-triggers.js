// Held items that FIRE, and the Ability that answers them (ITEM_TRIGGERS).
//
// Measured in played games on /play/ on 20 Dec 2026, against Pokemon Champions:
//
//   * UNBURDEN DID NOTHING. 3,019 of the 8,092 known tournament teams carry an Unburden
//     Sneasler, and it holds a White Herb (1,558), a Grassy Seed (909), a Psychic Seed (333) or an
//     Electric Seed (78) -- every one of them there to be spent early and double its Speed for
//     the rest of its stay. `TournamentTest.speed` had no Unburden term at all, so the format's
//     commonest fast attacker played every game at half its real Speed, and the opponent's
//     search planned around a Sneasler its own Pokemon outsped.
//   * A TERRAIN SEED WAS NEVER EATEN. The calculator adds the seed's stage while its terrain is
//     up (`engine.js terrainSeedMon`), which is right for one damage line and wrong for a battle:
//     the game eats the seed the moment the terrain appears, the stage it gave stays when the
//     terrain ends, and a seed that is gone does not come back for a second stay.
//   * A WHITE HERB BLOCKED INTIMIDATE. `engine.js intimidateOffsets` hands a herb holder zero
//     offsets, so the herb was never spent, the log said "was not affected", and the herb a
//     Sneasler carries for Close Combat survived the Intimidate that in the game takes it. A
//     drop from the other side's move (Icy Wind, Snarl, Parting Shot) never spent it either.
//   * A FOCUS SASH and a TYPE-RESIST BERRY worked and said nothing, so a Pokemon left on a
//     sliver, or a super-effective hit that did half, read as a miscalculation.
//
// Off (0) by default, like every rule the played game added: the Tournament Test is published
// and compared with the Companion, and its numbers must not move. The worker turns it on at
// the two live construction sites only (`evaluation.playTournament`, `evaluation.solverTournament`)
// -- the same pair `tests/run-solver.mjs` requires to agree.

export const ITEM_TRIGGERS = 0;
export const ITEM_TRIGGERS_STAMP = "item_triggers";

/** The rule as a number, the way `championsRulesOption` reads its own. */
export function itemTriggersOption(value, fallback = ITEM_TRIGGERS) {
  if (value === undefined || value === null) return fallback;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Unburden: "If the Pokemon's held item is used or lost, its Speed stat is doubled." */
export const UNBURDEN_SPEED = 2;

/**
 * The four terrain seeds: the terrain that eats each one, and the stage it raises by one.
 * The same table as `engine.js TERRAIN_SEEDS`, in the turn engine's stage-field names.
 */
export const TERRAIN_SEED_STAGE = Object.freeze({
  electricseed: { terrain: "Electric", stat: "def" },
  grassyseed: { terrain: "Grassy", stat: "def" },
  mistyseed: { terrain: "Misty", stat: "spd" },
  psychicseed: { terrain: "Psychic", stat: "spd" },
});

/** The stage fields a White Herb puts back to zero when any of them is below it. */
export const HERB_RESTORES = Object.freeze(["atk", "spa", "def", "spd", "spe"]);

const CURE_VERB = Object.freeze({
  slp: "woke it up", par: "cured its paralysis", brn: "healed its burn", psn: "cured its poison",
  tox: "cured its poison", frz: "defrosted it", cnf: "snapped it out of its confusion",
});
const STAT_NAME = Object.freeze({ atk: "Attack", spa: "Sp. Atk", def: "Defense", spd: "Sp. Def", spe: "Speed" });

/**
 * An `item` event in words, the way the game says it. `name` is the holder as the log names it
 * (the played game adds "the opposing" where it does). One function for the played game's
 * stream (`PlayGame.noteFor`) and the written record (`Solver.turnRecord`), so the two can
 * never describe the same moment differently.
 */
export function itemSentence(name, event) {
  const item = String(event?.item || "");
  switch (event?.what) {
    case "sash": return `${name} hung on using its ${item || "Focus Sash"}!`;
    case "rberry": return `The ${item || "berry"} weakened the damage to ${name}!`;
    case "herb": return `${name} returned its stats to normal using its ${item || "White Herb"}!`;
    case "seed": return `The ${item || "seed"} raised ${name}'s ${STAT_NAME[event.stat] || "defenses"}!`;
    // A cure berry answering the condition that just landed, in the game's own verbs.
    case "cure": return `${name}'s ${item || "berry"} ${CURE_VERB[event.field] || "cured its status"}!`;
    // Said by the two stage lines it causes ("...'s Weakness Policy sharply raised its Attack!").
    case "policy": return "";
    default: return item ? `${name} used its ${item}.` : "";
  }
}
