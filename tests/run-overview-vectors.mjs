// Checks the Team Overview against the Companion app (tests/overview-vectors.json):
// the ranked Speed list (SpeedTiers.rows, _v409_prepare_speed_rows) under several
// conditions, and the Offense/Defense charts (teamOverview, _v300_dashboard_overview).
//
//   node tests/run-overview-vectors.mjs [speed|overview|all] [limit]

// Terrain seeds (builder/engine.js): a recording made with the rule carries
// record.rules.terrain_seeds and replays with it; one without the stamp was made before
// the rule and replays with it off, so a held Electric/Grassy/Misty/Psychic Seed adds no
// stage. TERRAIN_SEEDS=1 / =0 replays every recording either way.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, fieldRequirementOption, koLabelOption, ateDragonizeOption, formTypeOption, gravityPowerOption, auraGuardOption, fairyAuraOption, guardDogOption, moveFlagsOption, movePriorityOption, balancePatchOption, roomPlanOption, selfStatChangeOption, terrainSeedOption } from "../builder/engine.js";
import { SpeedTiers } from "../builder/speed-tiers.js";
import { TeamEvaluator } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { teamOverview } from "../builder/team-overview.js";
import { pokemonRecord } from "../tools/builder-meta.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const cases = JSON.parse(readFileSync(join(here, "overview-vectors.json"), "utf8"));
const evalCases = Object.fromEntries(JSON.parse(readFileSync(join(here, "eval-vectors.json"), "utf8")).map((c) => [c.name, c]));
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

const aliases = appData.usageAliases || {};
const stage = process.argv[2] || "all";
const limit = Number(process.argv[3]) || 30;
const near = (a, b, tol = 1e-6) => Math.abs(Number(a) - Number(b)) <= tol * Math.max(1, Math.abs(Number(a)));

// One known label difference: the app's Speed list and Team Overview keep a form
// holding its own Mega Stone under the form's name (Floette-Eternal @ Floettite,
// Flower Veil) while computing the Mega's Speed; the web names the Mega, as both
// Team Evaluations do. Same Speed, item and position; only the label differs.
const megaLabelOnly = (app, web) => app && web && engine.isMegaStone(app.item) && !/mega/i.test(app.form || app.name || "") && /mega/i.test(web.form || web.name || "")
  && app.speed === web.speed && app.item === web.item && app.position === web.position && (app.variant || "") === (web.variant || "");
let labelOnly = 0;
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
  const records = testCase.ranked.map((entry) => pokemonRecord(String(entry.rows[0]?.pokemon || entry.name), entry.rows, aliases));
  // The pairing rule (builder/nature-spreads.js) as the recording ran it: without the
  // `paired_spreads` stamp, with the usage file's index zip.
  const stamp = testCase.record?.rules?.paired_spreads ?? testCase.rules?.paired_spreads ?? evalCase?.record?.rules?.paired_spreads ?? null;
  const scoreStamp = testCase.record?.rules?.score_composition ?? testCase.rules?.score_composition ?? evalCase?.record?.rules?.score_composition ?? null;
  // V568 (builder/threat-item-floor.js) from the recording's `threat_item_floor` stamp, off when
  // there is none: these settings carry no `threat_usage_floor`, so the site's default 5% floor
  // applies, and a recording made before the rule priced the sub-floor variants it now drops.
  // tests/run-threat-item-floor.mjs asserts this flag is here.
  // V571 and V570 likewise, from the `ko_odds_items` and `shared_weakness_once` stamps, off when
  // unstamped: a recording made before them priced a Focus Sash, Sturdy, Sitrus or Leftovers
  // holder as if it held nothing, and charged a shared weakness from both sides. Their own suites,
  // tests/run-ko-odds-items.mjs and tests/run-shared-weakness-once.mjs, assert these flags are here.
  // V578 likewise, from the `protected_turn` stamp; tests/run-protected-turn.mjs asserts it is here.
  // V575 likewise, from the `suggestion_cap_order` stamp, off when unstamped: a recording made
  // before it ordered the rows the 0-100 limit put on 100.0 by usage. TeamSuggestions reads it off
  // this evaluator; tests/run-suggest-cap-order.mjs asserts the flag is here.
  const ev = new TeamEvaluator(null, engine, "Doubles", evalCase?.settings || {}, { threatItemFloorRule: testCase?.record?.rules?.threat_item_floor ?? testCase?.rules?.threat_item_floor ?? evalCase?.record?.rules?.threat_item_floor ?? 0, koOddsItemsRule: testCase?.record?.rules?.ko_odds_items ?? testCase?.rules?.ko_odds_items ?? evalCase?.record?.rules?.ko_odds_items ?? 0, sharedWeaknessOnceRule: testCase?.record?.rules?.shared_weakness_once ?? testCase?.rules?.shared_weakness_once ?? evalCase?.record?.rules?.shared_weakness_once ?? 0, protectedTurnRule: testCase?.record?.rules?.protected_turn ?? testCase?.rules?.protected_turn ?? evalCase?.record?.rules?.protected_turn ?? 0, ownTailwindRule: testCase?.record?.rules?.speed_tiers_own_tailwind ?? testCase?.rules?.speed_tiers_own_tailwind ?? evalCase?.record?.rules?.speed_tiers_own_tailwind ?? 0, suggestionCapOrderRule: testCase?.record?.rules?.suggestion_cap_order ?? testCase?.rules?.suggestion_cap_order ?? evalCase?.record?.rules?.suggestion_cap_order ?? 0, statusItemRule: testCase?.record?.rules?.status_items ?? testCase?.rules?.status_items ?? evalCase?.record?.rules?.status_items ?? 0, pairedSpreads: stamp, scoreRules: scoreStamp, checkRules: testCase.record?.rules?.team_checks ?? evalCase?.record?.rules?.team_checks ?? null, selfCost: testCase.record?.rules?.self_cost ?? evalCase?.record?.rules?.self_cost ?? null });
  ev.setMetaRecords(records);
  // V562 (builder/speed-tiers.js): a species that holds a Mega Stone in at least 95% of its
  // usage is shown only as its Mega, so the Choice Scarf rows of Salamence, Charizard and
  // Floette are gone from the live Speed list. These recordings are the APP's rows, made
  // before the rule: measured with it on, 36 of this suite's 66 comparisons move and the list
  // is 32 rows against the app's 36. SpeedTiers reads the flag off the evaluator, which is
  // what every one of its six construction sites is built from.
  ev.megaOnlyRule = 0;
  const entries = evalCase ? evalCase.record.team_mons.at(-1).mons : [];
  const sets = entries.map((m) => ({ species: m.pokemon_name, form: m.form_name, item: m.item, ability: m.ability, moves: m.moves, nature: m.nature_name, bonuses: m.bonuses }));

  if (stage === "speed" || stage === "all") {
    const tiers = new SpeedTiers(ev);
    for (const want of testCase.speed) {
      // The recorded teams had no saved Stat Points, so the app's Speed list read
      // Serious / 0 for our side; give the web the spreads the app used.
      const ours = new Map(want.rows.filter((r) => r.source === "our").map((r) => [r.position - 1, r]));
      const speedSets = sets.map((set, i) => (ours.has(i) ? { ...set, nature: ours.get(i).nature, bonuses: [...ours.get(i).bonuses] } : set));
      const got = tiers.rows(speedSets, want.state).rows;
      const label = `${testCase.name} Top ${want.state.top_x} ${JSON.stringify(want.state)}`;
      total += 1;
      const key = (r) => `${r.speed} ${r.source === "our" || r.ours ? "our" : "meta"}#${r.position} ${r.item || "-"} / ${r.ability || "-"}${r.variant ? ` [${r.variant}]` : ""}`;
      const webRows = got.map((r) => ({ speed: r.speed, ours: r.ours, position: r.info.position, item: r.mon.item, ability: r.mon.ability, variant: r.info.variant_label, form: r.mon.form_name }));
      const w = want.rows.map(key);
      const g = webRows.map(key);
      const first = w.findIndex((row, i) => {
        if (row === g[i]) return false;
        if (megaLabelOnly(want.rows[i], webRows[i])) {
          labelOnly += 1;
          return false;
        }
        return true;
      });
      if (first >= 0 || w.length !== g.length) {
        const i = first >= 0 ? first : Math.min(w.length, g.length);
        failures.push(`${label}: ${w.length} app rows, ${g.length} web rows; first difference at #${i}
    app ${w.slice(i, i + 3).join(" | ")}
    web ${g.slice(i, i + 3).join(" | ")}`);
      }
    }
  }

  if (stage === "overview" || stage === "all") {
    const evaluation = new TeamEvaluation(ev);
    for (const [topX, want] of Object.entries(testCase.overview)) {
      const got = teamOverview(evaluation, sets, Number(topX));
      const label = `${testCase.name} Top ${topX}`;
      for (const side of ["offense_chart", "defense_chart"]) {
        total += 1;
        const bad = Object.entries(want[side]).filter(([type, v]) => (v === null) !== (got[side][type] === null) || (v !== null && !near(v, got[side][type])));
        if (bad.length) failures.push(`${label} ${side}: ${bad.slice(0, 4).map(([t, v]) => `${t} app ${v} web ${got[side][t]}`).join("; ")}`);
      }
      for (const direction of ["team_to_meta", "meta_to_team"]) {
        total += 1;
        const w = want[direction];
        const g = got[direction];
        const diffs = [];
        if (!near(w.score, g.score, 1e-6)) diffs.push(`score app ${w.score} web ${g.score}`);
        for (const [type, row] of Object.entries(w.type_summary)) {
          const other = g.type_summary[type] || {};
          if (!near(row.count, other.count) || !near(row.pressure, other.pressure, 1e-6) || !near(row.multiplier, other.multiplier)) diffs.push(`${type} app ${row.count}/${row.pressure.toFixed(4)}/${row.multiplier} web ${other.count}/${Number(other.pressure).toFixed(4)}/${other.multiplier}`);
        }
        if (diffs.length) failures.push(`${label} ${direction}: ${diffs.slice(0, 4).join("; ")}`);
      }
      total += 1;
      const names = (profile) => profile.records.map((r) => `${r.name}:${r.mon?.item || r.item || ""}:${(r.moves || []).join("+")}`);
      const wm = names(want.meta);
      const gm = names(got.meta);
      const i = wm.findIndex((row, k) => {
        if (row === gm[k]) return false;
        const a = want.meta.records[k];
        const b = got.meta.records[k];
        const item = a?.mon?.item || "";
        if (b && engine.isMegaStone(item) && !/mega/i.test(a.name) && /mega/i.test(b.name) && item === b.item && (a.moves || []).join() === (b.moves || []).join()) {
          labelOnly += 1;
          return false;
        }
        return true;
      });
      if (i >= 0 || wm.length !== gm.length) failures.push(`${label} meta records differ at #${i}: app ${wm[i]} | web ${gm[i]} (${wm.length} vs ${gm.length})`);
    }
  }
}
for (const failure of failures.slice(0, limit)) console.log(failure);
console.log(`\n${total} checked, ${failures.length} mismatched${labelOnly ? ` (${labelOnly} rows differ only in the known Mega label)` : ""}.`);
process.exitCode = failures.length ? 1 : 0;
