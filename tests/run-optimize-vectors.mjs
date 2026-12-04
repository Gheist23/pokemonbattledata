// Checks builder/team-optimize.js against Optimize runs recorded from the Companion
// app (tests/optimize-vectors.json): the single-move calcs it rests on, every
// spread the search evaluated with its score, and the result.
//
//   node tests/run-optimize-vectors.mjs [limit]
//
// Nature / Stat Point pairing (builder/nature-spreads.js): a recording made with the rule
// carries record.rules.paired_spreads and replays with it; one without the stamp was made
// before the rule and replays with each Nature on the distribution at its own place in the
// usage file's other list. PAIRED_SPREADS=0 / =1 replays every recording either way.

// Terrain seeds (builder/engine.js): a recording made with the rule carries
// record.rules.terrain_seeds and replays with it; one without the stamp was made before
// the rule and replays with it off, so a held Electric/Grassy/Misty/Psychic Seed adds no
// stage. TERRAIN_SEEDS=1 / =0 replays every recording either way.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, fieldRequirementOption, koLabelOption, makeMon, ateDragonizeOption, formTypeOption, gravityPowerOption, auraGuardOption, fairyAuraOption, guardDogOption, moveFlagsOption, movePriorityOption, balancePatchOption, roomPlanOption, selfStatChangeOption, terrainSeedOption, chargeKoOption} from "../builder/engine.js";
import { TeamEvaluator } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamOptimizer } from "../builder/team-optimize.js";
import { pokemonRecord } from "../tools/builder-meta.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
/** The recording's `self_cost` stamp (null: recorded before the rule, so a move that faints its
 *  own user is still counted as a clean answer and the engine's recoil is still free).
 *  SELF_COST=0 / =1 replays every recording either way. */
const selfCostRule = (testCase) => (process.env.SELF_COST === undefined
  ? (testCase?.record?.rules?.self_cost ?? testCase?.rules?.self_cost ?? null)
  : process.env.SELF_COST);

const cases = JSON.parse(readFileSync(join(here, "optimize-vectors.json"), "utf8"));
const siteMeta = JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8"));
const evalCases = Object.fromEntries(JSON.parse(readFileSync(join(here, "eval-vectors.json"), "utf8")).map((c) => [c.name, c]));
let suggestCases = [];
try {
  suggestCases = JSON.parse(readFileSync(join(here, "suggest-vectors.json"), "utf8"));
} catch {
  suggestCases = [];
}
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

const aliases = appData.usageAliases || {};
const limit = Number(process.argv[2]) || 30;
const near = (a, b, tol = 1e-6) => Math.abs(Number(a) - Number(b)) <= tol * Math.max(1, Math.abs(Number(a)));
/** The recording's Nature / Stat Point pairing stamp (null: recorded before the rule, replayed
 *  with the usage file's index zip). PAIRED_SPREADS=0 / =1 replays every recording either way. */
const pairedStamp = (testCase) => testCase.record?.rules?.paired_spreads ?? testCase.rules?.paired_spreads ?? null;
const pairedRule = (testCase) => (process.env.PAIRED_SPREADS === undefined ? pairedStamp(testCase) : process.env.PAIRED_SPREADS);

const failures = [];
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
  const evalCase = evalCases[testCase.name];
  const records = new Map();
  for (const row of evalCase?.record.meta[0]?.rows || []) {
    const stem = String(row.pokemon || row.base_name || row.name);
    if (!records.has(stem) && (row.rows || []).length) records.set(stem, pokemonRecord(stem, row.rows, aliases));
  }
  // The app's whole ranked list, from the Suggestions recording of the same team.
  const appPool = suggestCases.find((c) => c.name === testCase.name)?.record.rows || [];
  for (const call of appPool) {
    const stem = String(call.meta.base_name || call.meta.pokemon || call.meta.name);
    if (!records.has(stem) && (call.meta.rows || []).length) records.set(stem, pokemonRecord(stem, call.meta.rows, aliases));
  }
  if (!appPool.length) for (const record of siteMeta.pokemon) if (!records.has(record.name)) records.set(record.name, record);
  // V568 (builder/threat-item-floor.js) from the recording's `threat_item_floor` stamp, off when
  // there is none. These settings carry no `threat_usage_floor`, so the site's default 5% floor
  // applies, and with the rule on Optimize's board would drop the sub-floor threat variants the
  // app was still pricing when it recorded them. tests/run-threat-item-floor.mjs asserts this.
  // V571 and V570 likewise, from the `ko_odds_items` and `shared_weakness_once` stamps, off when
  // unstamped: a recording made before them priced a Focus Sash, Sturdy, Sitrus or Leftovers
  // holder as if it held nothing, and charged a shared weakness from both sides. Their own suites,
  // tests/run-ko-odds-items.mjs and tests/run-shared-weakness-once.mjs, assert these flags are here.
  // V578 likewise, from the `protected_turn` stamp; tests/run-protected-turn.mjs asserts it is here.
  // V575 likewise, from the `suggestion_cap_order` stamp, off when unstamped: a recording made
  // before it ordered the rows the 0-100 limit put on 100.0 by usage. TeamSuggestions reads it off
  // this evaluator; tests/run-suggest-cap-order.mjs asserts the flag is here.
  const ev = new TeamEvaluator(null, engine, "Doubles", testCase.settings, { threatItemFloorRule: testCase?.record?.rules?.threat_item_floor ?? testCase?.rules?.threat_item_floor ?? 0, koOddsItemsRule: testCase?.record?.rules?.ko_odds_items ?? testCase?.rules?.ko_odds_items ?? 0, sharedWeaknessOnceRule: testCase?.record?.rules?.shared_weakness_once ?? testCase?.rules?.shared_weakness_once ?? 0, protectedTurnRule: testCase?.record?.rules?.protected_turn ?? testCase?.rules?.protected_turn ?? 0, ownTailwindRule: testCase?.record?.rules?.speed_tiers_own_tailwind ?? testCase?.rules?.speed_tiers_own_tailwind ?? 0, suggestionCapOrderRule: testCase?.record?.rules?.suggestion_cap_order ?? testCase?.rules?.suggestion_cap_order ?? 0, statusItemRule: testCase?.record?.rules?.status_items ?? testCase?.rules?.status_items ?? 0, pairedSpreads: pairedRule(testCase), scoreRules: testCase.record?.rules?.score_composition ?? testCase.rules?.score_composition ?? null, checkRules: testCase.record?.rules?.team_checks ?? testCase.rules?.team_checks ?? null, selfCost: selfCostRule(testCase), koLabel: koLabelRule(testCase), chargeKo: chargeKoRule(testCase) });
  ev.setMetaRecords([...records.values()]);
  const optimizer = new TeamOptimizer(new TeamEvaluation(ev));
  const label = `${testCase.name} slot ${testCase.slot} ${testCase.entry[0]}`;

  // 1. the single-move calcs
  for (const [i, calc] of testCase.calcs.entries()) {
    total += 1;
    const got = optimizer.calcOne(makeMon(calc.attacker), makeMon(calc.defender), calc.move);
    const want = calc.result;
    const diffs = ["hits", "chance", "score", "move_priority", "current_hp"].filter((k) => want[k] !== undefined && want[k] !== null && !near(want[k], got[k] ?? 0));
    if (JSON.stringify(want.rolls) !== JSON.stringify(got.rolls || [])) diffs.push("rolls");
    if (diffs.length) failures.push(`${label} calc #${i} ${calc.attacker.form_name} ${calc.move} -> ${calc.defender.form_name}: ${diffs.map((k) => `${k} app ${JSON.stringify(want[k])} | web ${JSON.stringify(got[k])}`).join("; ")}`);
  }

  // 2. the search and the result, from the team as the app held it
  const entries = evalCase ? evalCase.record.team_mons.at(-1).mons : [];
  const builderSets = entries.map((m) => ({ species: m.pokemon_name, form: m.form_name, item: m.item, ability: m.ability, moves: m.moves, nature: m.nature_name, bonuses: m.bonuses }));
  if (testCase.start_spread && builderSets[testCase.slot]) {
    builderSets[testCase.slot] = { ...builderSets[testCase.slot], nature: testCase.start_spread.nature_name, bonuses: [...testCase.start_spread.bonuses] };
  }
  const trail = [];
  const original = optimizer.evaluateSpread.bind(optimizer);
  optimizer.evaluateSpread = (...args) => {
    const out = original(...args);
    if (!args[8]) trail.push({ nature: args[3].nature_name, bonuses: [...args[3].bonuses], score: out.score });
    return out;
  };
  const result = optimizer.optimize(builderSets, testCase.slot, { optimizeNature: testCase.optimize_nature });
  // the Top-X rows the search scores against
  (testCase.rows || []).forEach((want, i) => {
    total += 1;
    const got = optimizer.lastRows?.[i];
    const pick = (r) => r && `${r.move}:${r.hits}:${Number(r.chance || 0).toFixed(4)}`;
    const w = `${want.threat.form_name}@${want.threat.item}/${want.threat.ability}/${(want.threat.moves || []).join("+")}/${want.threat.nature_name} in ${pick(want.incoming)} out ${pick(want.outgoing)}`;
    const g = got ? `${got.threat.form_name}@${got.threat.item}/${got.threat.ability}/${(got.threat.moves || []).join("+")}/${got.threat.nature_name} in ${pick(got.incoming)} out ${pick(got.outgoing)}` : "none";
    if (w !== g) failures.push(`${label} row ${i} (#${want.rank})
    app ${w}
    web ${g}`);
  });
  total += 1;
  const wantTrail = testCase.evaluations;
  const firstDiff = wantTrail.findIndex((e, i) => !trail[i] || e.nature !== trail[i].nature || JSON.stringify(e.bonuses) !== JSON.stringify(trail[i].bonuses) || !near(e.score, trail[i].score, 1e-4));
  if (firstDiff >= 0) {
    const w = wantTrail[firstDiff];
    const g = trail[firstDiff];
    failures.push(`${label} search diverges at evaluation ${firstDiff}/${wantTrail.length}: app ${w.nature} ${w.bonuses} = ${w.score} | web ${g ? `${g.nature} ${g.bonuses} = ${g.score}` : "none"}`);
  }
  total += 1;
  const want = testCase.result;
  const same = want.ok === result.ok && JSON.stringify(want.spread?.bonuses) === JSON.stringify(result.spread?.bonuses) && (want.spread?.nature_name || "") === (result.spread?.nature_name || "") && near(want.score, result.score, 1e-4);
  if (!same) failures.push(`${label} result: app ok ${want.ok} ${want.spread?.nature_name} ${want.spread?.bonuses} score ${want.score} | web ok ${result.ok} ${result.spread?.nature_name} ${result.spread?.bonuses} score ${result.score}`);
}
for (const failure of failures.slice(0, limit)) console.log(failure);
console.log(`\n${total} checked, ${failures.length} mismatched.`);
process.exitCode = failures.length ? 1 : 0;
