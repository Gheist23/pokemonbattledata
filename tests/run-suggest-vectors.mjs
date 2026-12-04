// Checks builder/team-suggest.js against Suggested Pokemon runs recorded from the
// Companion app (tests/suggest-vectors.json, written by the app-side recorder).
//
//   node tests/run-suggest-vectors.mjs [case] [limit]
//
// Every candidate the app scored carries its raw battle-data rows, so the site's
// meta records are rebuilt from exactly those; the team's evaluation payload is
// recomputed by the site and compared first.
//
// Guaranteed moves (builder/guaranteed-moves.js): a recording made with the rule carries
// record.rules.guaranteed_move_share and replays with it; one without the stamp was made
// before the rule and replays with it off. For a stamped recording every row the app
// showed must also carry its guaranteed moves (from the recording's rows).
// GUARANTEED_MOVE_SHARE=95 replays every recording with the rule on (diagnostic).
//
// Nature / Stat Point pairing (builder/nature-spreads.js): a recording made with the rule
// carries record.rules.paired_spreads and replays with it; one without the stamp was made
// before the rule and replays with each Nature on the distribution at its own place in the
// usage file's other list. PAIRED_SPREADS=0 / =1 replays every recording either way.

// Terrain seeds (builder/engine.js): a recording made with the rule carries
// record.rules.terrain_seeds and replays with it; one without the stamp was made before
// the rule and replays with it off, so a held Electric/Grassy/Misty/Psychic Seed adds no
// stage. TERRAIN_SEEDS=1 / =0 replays every recording either way.

// Suggestion scoring (builder/team-suggest.js, the app's suggestion_scoring_v511): a recording made
// with the rule carries record.rules.suggestion_scoring and replays with that version; one without the
// stamp was made before the rule and replays with the old weights, which is what keeps the 2097 rows of
// suggest-vectors.json and suggest-vectors-guaranteed.json at 0 mismatches. SUGGESTION_SCORING=off / =3
// replays every recording either way (forcing it off on a stamped recording must mismatch).
// The stamped recording is remade from the app whenever the scoring changes, so both sides agree:
// suggest-vectors-scoring.json carries `suggestion_scoring: 3` since version 3 stopped the archetype's
// own setter requirement being paid for twice.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compact, DamageEngine, fieldRequirementOption, koLabelOption, ateDragonizeOption, formTypeOption, gravityPowerOption, auraGuardOption, fairyAuraOption, guardDogOption, moveFlagsOption, movePriorityOption, balancePatchOption, roomPlanOption, selfStatChangeOption, terrainSeedOption, chargeKoOption} from "../builder/engine.js";
import { TeamEvaluator } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { missingLocked } from "../builder/guaranteed-moves.js";
import { pokemonRecord } from "../tools/builder-meta.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
// suggest-vectors-guaranteed.json: the same runs recorded again after the guaranteed-move
// rule, so they carry the stamp and replay with the rule on.
// suggest-vectors-scoring.json: recorded again after the V511 suggestion scoring, so those runs
// carry `suggestion_scoring` and replay on the damped archetype reward and the calc-backed
// ranking terms. One of its cases is a real Trick Room team, which is where the rule bites.
// Every stamped recording beside the main file is replayed too, the same way
// tests/run-eval-vectors.mjs discovers its own: suggest-vectors-v5.json is the version-5
// recording, and a recording added later is picked up without editing this line.
const SUGGEST_FILES = ["suggest-vectors.json",
  ...readdirSync(here).filter((file) => /^suggest-vectors-.+\.json$/.test(file)).sort()];
const cases = SUGGEST_FILES
  .filter((file) => existsSync(join(here, file)))
  .flatMap((file) => JSON.parse(readFileSync(join(here, file), "utf8")));
const siteMeta = JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8"));
// The team's saved spreads are in the evaluation recording of the same team, and so are the Top-X
// rows the site rebuilds its meta records from. Those rows are the app's bundled battle-data
// snapshot, and the snapshot moves: between the V510 and the V511 recordings Kingambit went from
// meta position 5 to 6 and Arcanine-Hisui from 23 to 18. So an evaluation recording only pairs with
// a suggestion recording from the same app run - eval-vectors-scoring.json holds the evaluations
// made beside suggest-vectors-scoring.json, and its entries win where a name appears in both.
const evalByFile = (file) => (existsSync(join(here, file))
  ? Object.fromEntries(JSON.parse(readFileSync(join(here, file), "utf8")).map((c) => [c.name, c]))
  : {});
const evalCases = evalByFile("eval-vectors.json");
/** Every stamped evaluation recording, by case name; names never collide across app runs. */
const stampedEvalCases = Object.assign({}, ...readdirSync(here)
  .filter((file) => /^eval-vectors-.+\.json$/.test(file)).sort().map(evalByFile));
/** The evaluation recorded beside this suggestion recording (never one from another app run). */
const evalFor = (testCase) => (scoringStamp(testCase) ? stampedEvalCases[testCase.name] : null) ?? evalCases[testCase.name];
const engine = new DamageEngine(appData);
/** The recording's terrain-seed stamp (null: recorded before the rule, replayed with it off).
 *  TERRAIN_SEEDS=0 / =1 replays every recording either way. */
const seedStamp = (testCase) => testCase.record?.rules?.terrain_seeds ?? testCase.rules?.terrain_seeds ?? null;
const seedRule = (testCase) => terrainSeedOption(process.env.TERRAIN_SEEDS === undefined ? seedStamp(testCase) : process.env.TERRAIN_SEEDS);
// V521: Steel Roller fails with no terrain up. A recording made before the rule carries
// no `field_requirements` stamp and replays with it off, so recorded answers stay the
// answers the app gave when they were made.
const fieldStamp = (testCase) => testCase.record?.rules?.field_requirements ?? testCase.rules?.field_requirements ?? null;
const fieldRule = (testCase) => fieldRequirementOption(
  process.env.FIELD_REQUIREMENTS === undefined ? fieldStamp(testCase) : process.env.FIELD_REQUIREMENTS);
/** V525: a move changes its user's own stats before the answer lands. A recording made
    before the rule carries no `self_stat_change` stamp and replays with it off. */
/** V527: every move learned the flags the game's archive does not publish -- contact,
    punch, bite, slicing, pulse -- so Tough Claws, Iron Fist, Strong Jaw, Sharpness,
    Reckless, Mega Launcher, Fluffy and Punk Rock stopped being inert. A vector recorded
    before the rule carries no `move_flags` stamp and replays with it off. */
/** V528: Dragonize joined the `-ate` table, so a Mega Feraligatr's Normal moves became
    Dragon moves at 1.2x. A vector recorded before the rule carries no `ate_dragonize`
    stamp and replays with the four-entry table. */
const ateDragonizeStamp = (testCase) => testCase.record?.rules?.ate_dragonize ?? testCase.rules?.ate_dragonize ?? null;
/** Raging Bull takes its user's form's type (Paldean Tauros: Combat/Blaze/Aqua Breed become
    Fighting/Fire/Water). A vector recorded before the rule carries no `form_type` stamp and
    replays with the move's listed Normal, which is what it was recorded at. */
/** Gravity raises Grav Apple's power by half. A vector recorded before the rule carries no
    `gravity_power` stamp and replays with the flat power. */
/** Aura Guard halves the contact damage its holder takes. A vector recorded before the rule
    carries no `aura_guard` stamp and replays un-halved. */
/** Guard Dog turns Intimidate round instead of taking the drop. A vector recorded before the
    rule carries no `guard_dog` stamp and replays with the -1. */
const guardDogRule = (testCase) => guardDogOption(
  process.env.GUARD_DOG === undefined
    ? (testCase.rules?.guard_dog ?? testCase.record?.rules?.guard_dog ?? null)
    : process.env.GUARD_DOG);
/** Fairy Aura lifts every Fairy-type attack on the field by a third. A test case recorded
    before the rule carries no `fairy_aura` stamp and replays with the un-boosted
    number -- in both directions, because either side's aura counts. */
const fairyAuraRule = (testCase) => fairyAuraOption(
  process.env.FAIRY_AURA === undefined
    ? (testCase.record?.rules?.fairy_aura ?? testCase.rules?.fairy_aura ?? null)
    : process.env.FAIRY_AURA);
const auraGuardRule = (testCase) => auraGuardOption(
  process.env.AURA_GUARD === undefined
    ? (testCase.rules?.aura_guard ?? testCase.record?.rules?.aura_guard ?? null)
    : process.env.AURA_GUARD);
const gravityPowerRule = (testCase) => gravityPowerOption(
  process.env.GRAVITY_POWER === undefined
    ? (testCase.rules?.gravity_power ?? testCase.record?.rules?.gravity_power ?? null)
    : process.env.GRAVITY_POWER);
const formTypeRule = (testCase) => formTypeOption(
  process.env.FORM_TYPE === undefined
    ? (testCase.rules?.form_type ?? testCase.record?.rules?.form_type ?? null)
    : process.env.FORM_TYPE);
const ateDragonizeRule = (testCase) => ateDragonizeOption(
  process.env.ATE_DRAGONIZE === undefined ? ateDragonizeStamp(testCase) : process.env.ATE_DRAGONIZE);
/** V529: 33 moves learned the turn-order priority they really have, so Roar, Dragon Tail,
    Teleport (-6), Counter (-5), Focus Punch (-3), Helping Hand (+5), Quick Guard (+3) and
    Follow Me (+2) stopped resolving at 0. Turn order decides who acts, so a vector recorded
    before the rule carries no `move_priority` stamp and replays with the 23 hand-written
    values. */
/** V530: a Trick Room plan has to outweigh the attackers the Room turns round, so an
    ordinary Tailwind team is no longer scored under the Trick Room regime. `supported`
    picks the whole speed scoring regime, so a vector recorded before the rule carries no
    `room_plan` stamp and replays with the two older clauses. */
const roomPlanStamp = (testCase) => testCase.record?.rules?.room_plan ?? testCase.rules?.room_plan ?? null;
const roomPlanRule = (testCase) => roomPlanOption(
  process.env.ROOM_PLAN === undefined ? roomPlanStamp(testCase) : process.env.ROOM_PLAN);
const movePriorityStamp = (testCase) => testCase.record?.rules?.move_priority ?? testCase.rules?.move_priority ?? null;
const movePriorityRule = (testCase) => movePriorityOption(
  process.env.MOVE_PRIORITY === undefined ? movePriorityStamp(testCase) : process.env.MOVE_PRIORITY);
// V572: the 2 Dec 2026 balance patch moved five accuracies (Rock Slide 95, Screech, Metal
// Sound, Steel Wing and Frost Breath 100). A recording made before it carries no
// `balance_patch` stamp and replays with the old ones (builder/engine.js balancePatchOption).
const balancePatchStamp = (testCase) => testCase.record?.rules?.balance_patch ?? testCase.rules?.balance_patch ?? null;
const balancePatchRule = (testCase) => balancePatchOption(
  process.env.BALANCE_PATCH === undefined ? balancePatchStamp(testCase) : process.env.BALANCE_PATCH);
const moveFlagsStamp = (testCase) => testCase.record?.rules?.move_flags ?? testCase.rules?.move_flags ?? null;
const moveFlagsRule = (testCase) => moveFlagsOption(
  process.env.MOVE_FLAGS === undefined ? moveFlagsStamp(testCase) : process.env.MOVE_FLAGS);
const selfStatStamp = (testCase) => testCase.record?.rules?.self_stat_change ?? testCase.rules?.self_stat_change ?? null;
const selfStatRule = (testCase) => selfStatChangeOption(
  process.env.SELF_STAT_CHANGE === undefined ? selfStatStamp(testCase) : process.env.SELF_STAT_CHANGE);
// V523: the threat KO line reads like the Damage Calculator's. A recording made
// before the rule carries no `ko_label` stamp and replays with the old tier label.
const koLabelStamp = (testCase) => testCase.record?.rules?.ko_label ?? testCase.rules?.ko_label ?? null;
const koLabelRule = (testCase) => koLabelOption(
  process.env.KO_LABEL === undefined ? koLabelStamp(testCase) : process.env.KO_LABEL);
// V535: a charging move spends its charging turn in the KO count. A recording made before the
// rule carries no `charge_ko` stamp and replays with the old count, so an older recording keeps
// replaying as the app that made it. CHARGE_KO=0 / =1 replays every recording either way.
const chargeKoStamp = (testCase) => testCase.record?.rules?.charge_ko ?? testCase.rules?.charge_ko ?? null;
const chargeKoRule = (testCase) => chargeKoOption(
  process.env.CHARGE_KO === undefined ? chargeKoStamp(testCase) : process.env.CHARGE_KO);

// The tournament library the recordings were MADE with, not the one the site ships today.
//
// A recording is a statement about what the app computed from a set of inputs, and this suite
// proves the port computes the same thing from the same inputs. Every other input is already
// frozen inside the recording -- "every candidate the app scored carries its raw battle-data
// rows" -- and the library was the one that leaked: it was read live, so replacing the
// tournament teams made 18 rows disagree about `found_in_team_v496`, which is the NAME of the
// team a suggested set came from. Nothing was wrong with the port or the app; they both moved
// on and the recording could not. Frozen here, the library may be replaced as often as the
// tournaments are, and this suite keeps proving the one thing it is for.
const knownTeams = new KnownTeams(JSON.parse(readFileSync(join(root, "tests", "known-teams-recorded.json"), "utf8")));
const aliases = appData.usageAliases || {};
const only = process.argv[2] && process.argv[2] !== "all" ? process.argv[2] : null;
const limit = Number(process.argv[3] || 15);

function same(a, b) {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a));
  return JSON.stringify(a) === JSON.stringify(b);
}
/** The recording's guaranteed-moves stamp (null: recorded before the rule, replayed without it). */
const stampOf = (testCase) => testCase.record?.rules?.guaranteed_move_share ?? testCase.rules?.guaranteed_move_share ?? null;
const ruleShare = (testCase) => (process.env.GUARANTEED_MOVE_SHARE ? Number(process.env.GUARANTEED_MOVE_SHARE) : stampOf(testCase));
/** The recording's Nature / Stat Point pairing stamp (null: recorded before the rule, replayed
 *  with the usage file's index zip). PAIRED_SPREADS=0 / =1 replays every recording either way. */
const pairedStamp = (testCase) => testCase.record?.rules?.paired_spreads ?? testCase.rules?.paired_spreads ?? null;
const pairedRule = (testCase) => (process.env.PAIRED_SPREADS === undefined ? pairedStamp(testCase) : process.env.PAIRED_SPREADS);
/** The recording's V511 suggestion-scoring stamp (null: recorded before the rule, replayed with the
 *  old weights). SUGGESTION_SCORING=off / =2 replays every recording either way. */
const scoringStamp = (testCase) => testCase.record?.rules?.suggestion_scoring ?? testCase.rules?.suggestion_scoring ?? null;
/** The V512 scoring stamp (null: recorded before the rule, replayed with it off). */
const scoreRule = (testCase) => (process.env.SCORE_RULES === undefined
  ? (testCase.record?.rules?.score_composition ?? testCase.rules?.score_composition ?? null)
  : process.env.SCORE_RULES);
const scoringRule = (testCase) => (process.env.SUGGESTION_SCORING === undefined ? scoringStamp(testCase) : process.env.SUGGESTION_SCORING);
/** The recording's V517 diversity stamp (null: recorded before the rule, so the shown list keeps
 *  the shape it was recorded with). SUGGESTION_DIVERSITY=0 / =1 replays every recording either way. */
const diversityRule = (testCase) => (process.env.SUGGESTION_DIVERSITY === undefined
  ? (testCase?.record?.rules?.suggestion_diversity ?? testCase?.rules?.suggestion_diversity ?? null)
  : process.env.SUGGESTION_DIVERSITY);
/** The recording's V514 Team Building Checks stamp (null: recorded before the rule, so the ten
 *  pre-V514 ids, the label "Defensive Switch-ins" and the V251 thresholds replay).
 *  TEAM_CHECK_RULES=0 / =1 replays every recording either way. */
/** The recording's `self_cost` stamp (null: recorded before the rule, so a move that faints its
 *  own user is still counted as a clean answer and the engine's recoil is still free).
 *  SELF_COST=0 / =1 replays every recording either way. */
const selfCostRule = (testCase) => (process.env.SELF_COST === undefined
  ? (testCase?.record?.rules?.self_cost ?? testCase?.rules?.self_cost ?? null)
  : process.env.SELF_COST);
const checkRule = (testCase) => (process.env.TEAM_CHECK_RULES === undefined
  ? (testCase?.record?.rules?.team_checks ?? testCase?.rules?.team_checks ?? null)
  : process.env.TEAM_CHECK_RULES);

const asEntry = (e) => (Array.isArray(e) ? { pokemon: e[0], item: e[1], form: e[2], ability: e[3], moves: e[4] || [] } : e);

const failures = [];
/**
 * Differences that belong to another suite (the Team Evaluation's own scores), reported in full.
 *
 * THIS IS A ROUTING DEVICE, NEVER A VERDICT. A note is only legal when the difference really is
 * checked somewhere that can fail on it - tests/run-eval-vectors.mjs, which has no hatch of its
 * own - so every note names that suite and the assertion below refuses a note on a recording the
 * eval suite does not replay. The budget is checked in: the count may not grow without a reviewer
 * seeing this number change in the diff. It is 0 today, and 0 is the honest value - the suite
 * emits no notes at all, because eval-vectors-scoring.json is now replayed by the eval suite.
 *
 * Two suppressors that lived here until version 5 are why this is spelled out. One rerouted
 * "the app scored a row, the website returned none" whenever the candidate's base species matched
 * the swap target's; the other rerouted any difference confined to the type-fit sentence. Neither
 * consulted a stamp, and together they hid 26 real divergences - including a live parity break
 * where the app offered "Swap Indeedee-F -> Indeedee" at 49.8 and the website refused the row.
 * Both were labelled "upstream Team Evaluation", and the type-fit one demonstrably was not:
 * typeFit lives in the suggestion layer and no eval recording checks it, so the label sent a real
 * website bug to a suite structurally unable to fail on it.
 */
const upstream = [];
const UPSTREAM_BUDGET = 0;
const byField = new Map();
let total = 0;
for (const testCase of cases) {
  engine.terrainSeeds = seedRule(testCase);
  engine.fieldRequirements = fieldRule(testCase);
  engine.selfStatChange = selfStatRule(testCase);
  engine.moveFlags = moveFlagsRule(testCase);
  engine.movePriority = movePriorityRule(testCase);
  engine.balancePatch = balancePatchRule(testCase);
  engine.roomPlan = roomPlanRule(testCase);
  engine.ateDragonize = ateDragonizeRule(testCase);
  engine.formType = formTypeRule(testCase);
  engine.gravityPower = gravityPowerRule(testCase);
  engine.auraGuard = auraGuardRule(testCase);
  engine.fairyAura = fairyAuraRule(testCase);
  engine.guardDog = guardDogRule(testCase);
  if (only && testCase.name !== only) continue;
  // A recording made with the guaranteed-move rule says so in its label.
  const label = `${testCase.name}${stampOf(testCase) ? " guaranteed" : ""}${scoringStamp(testCase) ? ` scoring v${scoringStamp(testCase)}` : ""}`;
  const calls = testCase.record.rows;
  const records = new Map();
  // The evaluation recording of the same team carries the full Top-X rows (and their meta
  // positions); candidates outside it come from the candidate rows.
  for (const row of evalFor(testCase)?.record.meta[0]?.rows || []) {
    const stem = String(row.pokemon || row.base_name || row.name);
    if (!records.has(stem) && (row.rows || []).length) records.set(stem, pokemonRecord(stem, row.rows, aliases));
  }
  for (const call of calls) {
    const meta = call.meta;
    const stem = String(meta.base_name || meta.pokemon || meta.name);
    if (!records.has(stem) && (meta.rows || []).length) records.set(stem, pokemonRecord(stem, meta.rows, aliases));
  }
  // Today's meta file fills in a record the recording never captured, BEHIND every recorded
  // position. The MERGE here used to keep each live record's own rank, and the rank was the
  // second input to leak into a replay, exactly like the tournament library above.
  //
  // A team member is never a candidate, so no candidate row carries one, and the recording's
  // Top-X holds only the members that were already ranked inside it. `sun` has Whimsicott on the
  // team: when these runs were recorded (21 Sep) it sat at meta rank 21, one place outside the
  // replayed Top-20, so the live file's copy of it landed outside the Top-X and changed nothing.
  // The real ladder then carried it to rank 14, and from there the live file walked it INTO the
  // replay's Top-20, pushed the recorded Sylveon (rank 20) out of it, and moved the team's threat
  // list, its four evaluation scores and every candidate's projected scores: 2309 mismatches over
  // the three `sun` recordings, every one of them about today's ladder and none about the port.
  // Ranked behind the recording the same replay is 0 mismatched on the 21 Sep file and on today's.
  //
  // The live record may still SUPPLY a Pokemon the recording has nothing for (an uncaptured team
  // member's usage sets); it may not say where anything stands. Ranking is the recording's.
  const recordedFloor = Math.max(0, ...[...records.values()].map((r) => Number(r.position) || 0));
  for (const record of siteMeta.pokemon) {
    if (records.has(record.name)) continue;
    records.set(record.name, { ...record, position: recordedFloor + (Number(record.position) || 0) + 1 });
  }
  // V549: these are the Companion's own numbers, so they replay under the Companion's rules as
  // they were when it produced them -- `threat_usage_floor: 0` (no usage floor on a threat's
  // items and moves) and `speedAbilityRule: 0` (no Ability counted as Speed control). Both are
  // ON in production on both sides; a recording made before a rule must not be judged by it.
  const replaySettings = { ...testCase.settings, threat_usage_floor: Number(testCase.settings?.threat_usage_floor) || 0 };
  // ...and `statProfileRule: 0`: not one of the nine recordings carries a `stat_profile`
  // stamp, so every one of them was made before a candidate's own stats and the team's stat
  // shape were priced. tests/run-stat-profile.mjs asserts this flag is still here, and is the
  // only suite that exercises the rule ON.
  // ...and `megaExclusivityRule: 0`, for the same reason: no recording carries a
  // `mega_exclusivity` stamp, so every one of them was made while Suggestions would hand a
  // team a third Mega Stone and the Mega Options check was invisible to the checks layer.
  // ...and `fieldDependencyRule: 0`: no recording carries a `field_dependency` stamp, so every
  // one of them was made before a field was worth what it switches on. tests/run-field-dependency.mjs
  // is the only suite that exercises the rule ON.
  // ...and `lastResortRule: 0`: recorded while Last Resort was priced beside any number of other
  // moves and a suggested set could hold it with three of them. tests/run-last-resort-sets.mjs
  // exercises it ON and asserts this flag is here.
  // ...and `speedAnswersRule: 0`: these were recorded while Prankster and Gale Wings lifted
  // nothing in the Speed score and Trick Room paid being slow above knocking out its setter.
  // V565 changes both; tests/run-speed-answers.mjs exercises it ON and asserts this flag is here.
  // ...and `speedPlanRule: 0`: the flat credit for OWNING Trick Room was paid
  // unconditionally when these were recorded, so they replay under that. V557 withholds
  // part of it from a team hedging between two speed plans; tests/run-speed-plan.mjs is the
  // only suite that exercises it ON, and asserts this flag is still here.
  // ...and `fieldSetterRule: 0`, for the same reason as the Auto Build vectors: a chosen
  // weather or terrain archetype did not yet demand the Ability when these were recorded.
  // Suggestions reads the same `archetypeRequirements`, so 484 of these 5,430 comparisons
  // move with the rule on -- it is NOT an Auto-Build-only rule, which is easy to assume.
  // ...and `itemClauseRankingRule: 0`: no recording carries an `item_clause_ranking`
  // stamp, so every one of them was made while a Suggestions row could be ranked on an
  // item a remaining teammate already holds -- 28.8% of the rows a scan produces on the
  // owner's own team. tests/run-item-clause-ranking.mjs is the only suite that exercises
  // the rule ON.
  // ...and `threatItemFloorRule` from the recording's `threat_item_floor` stamp, off when there
  // is none: a recording made before the app's V568 priced its threats -- the ones Suggestions
  // answers -- on the sub-floor items and moves `commonItems` / `commonMoves` padded back in.
  // tests/run-threat-item-floor.mjs exercises it ON and asserts this flag is here.
  // V571 and V570 likewise, from the `ko_odds_items` and `shared_weakness_once` stamps, off when
  // unstamped: a recording made before them priced a Focus Sash, Sturdy, Sitrus or Leftovers
  // holder as if it held nothing, and charged a shared weakness from both sides. Their own suites,
  // tests/run-ko-odds-items.mjs and tests/run-shared-weakness-once.mjs, assert these flags are here.
  // V578 likewise, from the `protected_turn` stamp; tests/run-protected-turn.mjs asserts it is here.
  // V575 likewise, from the `suggestion_cap_order` stamp, off when unstamped: a recording made
  // before it ordered the rows the 0-100 limit put on 100.0 by usage. TeamSuggestions reads it off
  // this evaluator; tests/run-suggest-cap-order.mjs asserts the flag is here.
  const evaluator = new TeamEvaluator(null, engine, "Doubles", replaySettings, { speedAbilityRule: 0, duplicateMegaRule: 0, statProfileRule: 0, fieldDependencyRule: 0, megaExclusivityRule: 0, itemClauseRankingRule: 0, speedPlanRule: 0, speedAnswersRule: testCase?.record?.rules?.speed_answers ?? testCase?.rules?.speed_answers ?? 0, lastResortRule: testCase?.record?.rules?.last_resort ?? testCase?.rules?.last_resort ?? 0, threatItemFloorRule: testCase?.record?.rules?.threat_item_floor ?? testCase?.rules?.threat_item_floor ?? 0, koOddsItemsRule: testCase?.record?.rules?.ko_odds_items ?? testCase?.rules?.ko_odds_items ?? 0, sharedWeaknessOnceRule: testCase?.record?.rules?.shared_weakness_once ?? testCase?.rules?.shared_weakness_once ?? 0, protectedTurnRule: testCase?.record?.rules?.protected_turn ?? testCase?.rules?.protected_turn ?? 0, ownTailwindRule: testCase?.record?.rules?.speed_tiers_own_tailwind ?? testCase?.rules?.speed_tiers_own_tailwind ?? 0, suggestionCapOrderRule: testCase?.record?.rules?.suggestion_cap_order ?? testCase?.rules?.suggestion_cap_order ?? 0, statusItemRule: testCase?.record?.rules?.status_items ?? testCase?.rules?.status_items ?? 0, fieldSetterRule: 0, pairedSpreads: pairedRule(testCase), scoreRules: scoreRule(testCase), checkRules: checkRule(testCase), selfCost: selfCostRule(testCase), koLabel: koLabelRule(testCase), chargeKo: chargeKoRule(testCase) });
  evaluator.setMetaRecords([...records.values()]);
  // Derived from the recording, not named here: the Top-X the site replays must be the Top-X the
  // app recorded, in its order. Everything below is measured against that list, so when a live
  // record reaches it again this says so in one line instead of several thousand score diffs.
  const recordedTopX = (evalFor(testCase)?.record.meta[0]?.rows || []).map((row) => String(row.pokemon || row.base_name || row.name));
  if (recordedTopX.length) {
    total += 1;
    // `base_name` is the record's own stem; `name` is the Mega form when the top item is a stone.
    const replayedTopX = evaluator.topMeta(recordedTopX.length).map((entry) => String(entry.base_name || entry.name));
    if (replayedTopX.join("|") !== recordedTopX.join("|")) {
      failures.push(`${label} replayed Top-X is not the recording's (a live meta record entered the replay's ranking)\n    app ${recordedTopX.join(",")}\n    web ${replayedTopX.join(",")}`);
    }
  }
  const evaluation = new TeamEvaluation(evaluator);
  evaluation.knownTeams = knownTeams;
  const recordedMons = evalFor(testCase)?.record.team_mons.at(-1)?.mons || [];
  const sets = testCase.team.filter((e) => e[0]).map(([species, item, form, ability, moves], i) => (
    { species, item, form, ability, moves, nature: recordedMons[i]?.nature_name, bonuses: recordedMons[i]?.bonuses }));
  const payload = evaluation.evaluate(sets, { checkSelection: null });
  const names = (rows) => (rows || []).map((r) => r.name).join(",");
  if (names(payload.threats) !== names(testCase.payload.threats)) failures.push(`${label} payload threats differ\n    app ${names(testCase.payload.threats)}\n    web ${names(payload.threats)}`);
  // The four team scores are a precondition for everything below: every candidate's score is
  // the average of the four projected ones, so a difference here moves every row by the same
  // amount and says nothing about the suggestion layer. They belong to the Team Evaluation
  // (tests/run-eval-vectors.mjs). On a recording that carries a rule this suite is here to
  // check, a difference is reported as an upstream note and the app's own value is used, so
  // the rows below still measure the rule. Without such a stamp it is a plain mismatch.
  for (const [k, appValue, webValue] of [
    ["synergy_score", testCase.payload.synergy_score, payload.synergy_score],
    ["offense_score", testCase.payload.offense_score, payload.offense_score],
    ["defense_score", testCase.payload.defense_score, payload.defense_score],
    ["speed", testCase.payload.speed.score, payload.speed.score],
  ]) {
    if (same(appValue, webValue)) continue;
    if (!scoringStamp(testCase)) {
      failures.push(`${label} payload ${k}: app ${appValue} | web ${webValue}`);
      continue;
    }
    upstream.push(`${label} payload ${k}: app ${appValue} | web ${webValue} - the Team Evaluation's own number, upstream of the suggestion scoring; the app's value is used below. Fails in tests/run-eval-vectors.mjs over ${scoringStamp(testCase) ? "eval-vectors-scoring.json" : "eval-vectors.json"}`);
    // A hand-off is only legal when it has somewhere to land.
    if (!evalFor(testCase)) failures.push(`${label} payload ${k}: handed off to the Team Evaluation suite, but no evaluation of this team is recorded for it to replay`);
    if (k === "speed") payload.speed = { ...payload.speed, score: appValue };
    else payload[k] = appValue;
  }

  const suggest = new TeamSuggestions(evaluation, { guaranteedMoveShare: ruleShare(testCase), suggestionScoring: scoringRule(testCase), suggestionDiversity: diversityRule(testCase) });
  const teamSlots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
  const teamEntries = teamSlots.map(({ entry }) => entry);
  const activeNames = calls[0]?.active || [];
  const context = { payload, teamSlots, teamEntries, activeNames, emptySlot: teamSlots.length < 6 ? teamSlots.length : null, selection: null, selected: suggest.checks.selectedIds(null), swapTarget: calls[0]?.swap || "" };

  const pool = suggest.candidates(payload, activeNames);
  total += 1;
  const appPool = [...new Set(calls.map((c) => c.meta.name))];
  const webPool = pool.map((m) => m.name);
  if (appPool.join("|") !== webPool.join("|")) {
    const missing = appPool.filter((n) => !webPool.includes(n));
    const extra = webPool.filter((n) => !appPool.includes(n));
    failures.push(`${label} candidate pool: app ${appPool.length} | web ${webPool.length}; missing ${missing.slice(0, 8)}; extra ${extra.slice(0, 8)}`);
  }
  // V512 adds `slot_index` and the reopened-roles term: the resolver decides which slot a swap
  // target names, so a recording made before version 4 pins the old answer (every Showdown-named
  // target on the last slot) and one made at version 4 pins the new one. Both must replay.
  const FIELDS = ["name", "action", "score", "item", "ability", "moves", "answers", "checks_component", "threat_component", "synergy_component", "speed_component",
    "archetype_component_v429", "team_check_delta_v433", "archetype_speed_fit_v466", "role_fixes_v466", "details",
    "found_in_team_v496", "nature", "slot_index",
    // Recorded on every row and in no suite's field list until version 5, which is why the
    // type-fit offense number a suppressor called cosmetic was in fact simply unchecked.
    "projected_offense_score", "projected_defense_score", "projected_synergy_score", "projected_total",
    "outgoing_role_cost_v512", "outgoing_roles_lost_v512", "outgoing_unresolved_v512"];
  calls.forEach((call, index) => {
    total += 1;
    const want = call.row;
    // A full team is screened against up to three swap targets; each call names its own.
    const got = suggest.evaluateCandidate(structuredClone(call.meta), { ...context, swapTarget: call.swap || "" });
    if (!want && !got) return;
    if (!want || !got) {
      // "The app scored a row, the website returned none" is a mismatch. It used to be excused
      // whenever the candidate's base species equalled the swap target's, which is exactly the
      // legitimate form-for-form swap the site now offers (`sameFormAs`).
      failures.push(`${label} #${index} ${call.meta.name}: app ${want ? want.score : "none"} | web ${got ? got.score : "none"}`);
      return;
    }
    const diffs = [];
    const setWant = want._candidate_set_v113 || {};
    const setGot = got._candidate_set_v113 || {};
    for (const f of ["item", "ability", "moves"]) if (!same(setWant[f], setGot[f])) diffs.push(`set.${f}: app ${JSON.stringify(setWant[f])} | web ${JSON.stringify(setGot[f])}`);
    for (const f of FIELDS) {
      if (want[f] === undefined && got[f] === undefined) continue;
      if (!same(want[f], got[f])) {
        diffs.push(`${f}: app ${JSON.stringify(want[f])} | web ${JSON.stringify(got[f])}`);
        byField.set(f, (byField.get(f) || 0) + 1);
      }
    }
    // A difference in the "Adds type-based counterplay into ..." sentence is a difference. It
    // used to be excused as upstream; it was in fact the site failing to resolve the app's game
    // form name ("Indeedee Female") to its meta record, so the outgoing member's every calc read
    // "No damaging move" and V494 struck a threat off its type-fit answers.
    if (diffs.length) failures.push(`${label} #${index} ${call.meta.name}\n    ${diffs.join("\n    ")}`);
  });
  total += 1;
  const run = suggest.run(payload, {});
  const final = (rows) => rows.map((r) => `${r.name} ${r.score}`).join(" | ");
  if (final(run.rows) !== final(testCase.finished.rows)) failures.push(`${label} final ranking\n    app ${final(testCase.finished.rows)}\n    web ${final(run.rows)}`);
  // V511, on a recording made with the rule: every shown row's verdict on each of the team's worst
  // threats (the three terms that decide the order are read straight off these).
  if (Number(scoringStamp(testCase)) > 0) {
    const byName = new Map(run.rows.map((row) => [String(row.name), row]));
    const verdicts = (row) => (row.threat_verdicts_v511 || []).map((e) => `${e.threat} ${e.verdict} ${e.out_hits}/${e.in_hits}${e.fills_a_gap ? " gap" : ""}${e.type_chart_says_good ? " type" : ""}`).join(" | ");
    for (const want of testCase.finished.rows || []) {
      total += 1;
      const got = byName.get(String(want.name));
      if (!got) {
        failures.push(`${label} ${want.name}: shown by the app, not by the site`);
        continue;
      }
      if (verdicts(want) !== verdicts(got)) failures.push(`${label} ${want.name} threat verdicts\n    app ${verdicts(want)}\n    web ${verdicts(got)}`);
      total += 1;
      if (!same(want.answers, got.answers)) failures.push(`${label} ${want.name} answers: app ${JSON.stringify(want.answers)} | web ${JSON.stringify(got.answers)}`);
      for (const f of ["threats_measured_v511", "gaps_filled_v511", "removed_first_v511", "answered_share_v511"]) {
        total += 1;
        if (!same(want[f], got[f])) failures.push(`${label} ${want.name} ${f}: app ${JSON.stringify(want[f])} | web ${JSON.stringify(got[f])}`);
      }
    }
  }
  // Guaranteed moves, on a recording made with the rule: every shown row's set (what "Use" adds) carries them.
  if (Number(stampOf(testCase)) > 0) {
    for (const row of testCase.finished.rows || []) {
      total += 1;
      const entry = asEntry(row.candidate_entry) || { pokemon: row.name, item: row.item, ability: row.ability, moves: row.moves };
      const missing = missingLocked(suggest, entry, teamEntries).map((l) => `${l.move} ${l.share}%`);
      if (missing.length) failures.push(`${label} guaranteed moves: shown ${row.action} [${(entry.moves || []).join(", ")}] lacks ${missing.join(", ")}`);
    }
  }
}
for (const failure of failures.slice(0, limit)) console.log(failure);
for (const note of upstream) console.log(`UPSTREAM ${note}`);
// Counted, printed with its own number, and asserted: a class handed off to another suite may
// not grow silently. Raising UPSTREAM_BUDGET in the same commit as the change that needed it
// reproduces exactly the failure the suppressors above caused.
if (upstream.length > UPSTREAM_BUDGET) {
  failures.push(`upstream Team Evaluation differences: ${upstream.length}, budget ${UPSTREAM_BUDGET} (listed above). Fix them in tests/run-eval-vectors.mjs, or change UPSTREAM_BUDGET in this file and say why.`);
}
console.log(`\n${total} checked, ${failures.length} mismatched, ${upstream.length} upstream Team Evaluation difference${upstream.length === 1 ? "" : "s"} handed to tests/run-eval-vectors.mjs (budget ${UPSTREAM_BUDGET}).`);
const fields = [...byField.entries()].sort((a, b) => b[1] - a[1]);
if (fields.length) console.log("by field:", Object.fromEntries(fields));
process.exitCode = failures.length ? 1 : 0;
