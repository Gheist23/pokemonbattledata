// The Trick Room Speed score (builder/team-speed.js `trickRoomSpeedMetrics`), against the
// Companion app's V494 rule.
//
//   node tests/run-trick-room-speed.mjs
//
// A team the app classifies as a Trick Room archetype is scored under its own Trick Room
// instead of on raw Speed. v465 built that score as a composite:
//
//     coverage * 78 + setter_reliability * 15 + slow_share * 7
//
// so a team collected up to 22 points for owning the setters and for being slow, whatever
// those slow Pokemon achieved against the meta. V494 (_v494_trick_room_speed_metrics, the
// app's final binding of the name) replaced it: the score is the measured coverage - the
// share of selected Top-X speed matchups the team wins under its own Trick Room, and the
// number the panel's summary line prints beside it - gated by whether the team can reliably
// get Trick Room up at all. `slow_share` is still reported and no longer paid for.
//
// The site was ported before V494 and kept the composite, which made every Trick Room team
// score too high (the recorded team below: 50.55 against the app's 47.5) and, through the
// four-score average, every suggestion on such a team about 0.8 too high.
//
// V512 then made that measured number one part of three rather than the whole score: a Trick
// Room team keeps Standard Speed and Opposing Speed Control beside it, weighted
// 0.46 / 0.27 / 0.27 with Trick Room leading. `trickRoomSpeedMetrics` itself is untouched by
// that - it still answers the measured coverage gated by setter reliability, which is what
// part 1 below checks - and the composition it now feeds is checked in
// tests/run-score-composition.mjs.
//
// Checked here: the rule itself, and the recorded Trick Room team end to end - its whole
// `payload.speed` against what the app recorded for it, replayed under the rules that
// recording carries.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, terrainSeedOption } from "../builder/engine.js";
import { TeamEvaluator } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { KnownTeams } from "../builder/known-teams.js";
import { trickRoomSpeedMetrics } from "../builder/team-speed.js";
import { pokemonRecord } from "../tools/builder-meta.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const failures = [];
let total = 0;

function check(label, want, got) {
  total += 1;
  const same = typeof want === "number" && typeof got === "number"
    ? Math.abs(want - got) < 1e-6 * Math.max(1, Math.abs(want))
    : JSON.stringify(want) === JSON.stringify(got);
  if (!same) failures.push(`${label}\n    app ${JSON.stringify(want)}\n    web ${JSON.stringify(got)}`);
}

// --- 1. the rule -------------------------------------------------------------------
// Two attackers slower than three of the four Top-X rows: coverage 6/8 = 75%.
const OWN = [["Slow A", 50], ["Slow B", 60]];
const META = [["M1", 100], ["M2", 120], ["M3", 90], ["M4", 45]];

const twoSetters = trickRoomSpeedMetrics(OWN, META, 2, 3, 4);
check("coverage is the measured quantity", 75, twoSetters.coverage);
// With the setters secured (reliability 100%) the score IS the coverage: no flat points for
// owning them, and none for `slow_share`, which is reported beside it untouched.
check("two setters: the score is the coverage", twoSetters.coverage, twoSetters.score);
check("slow_share is still reported", 75, twoSetters.slow_share);

const oneSetter = trickRoomSpeedMetrics(OWN, META, 1, 3, 4);
check("one setter gates the coverage to 72%", 54, oneSetter.score);
check("one setter does not change the coverage", 75, oneSetter.coverage);

// No setter: the team cannot turn the turn order around, so nothing it would win counts.
check("no setter scores nothing", 0, trickRoomSpeedMetrics(OWN, META, 0, 3, 4).score);
// And a team fast enough to win nothing under its own Trick Room earns nothing either.
check("a team that wins no matchup scores nothing", 0, trickRoomSpeedMetrics([["Fast", 200]], META, 2, 0, 6).score);

// --- 2. the recorded Trick Room team ----------------------------------------------
// eval-vectors-scoring.json holds the evaluations recorded beside suggest-vectors-scoring.json;
// `trickroom` is Indeedee-F / Hatterene / Incineroar / Gholdengo.
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const siteMeta = JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8"));
const knownTeams = new KnownTeams(JSON.parse(readFileSync(join(root, "data", "builder", "known-teams.json"), "utf8")));
const cases = JSON.parse(readFileSync(join(here, "eval-vectors-scoring.json"), "utf8"));
const testCase = cases.find((entry) => entry.name === "trickroom");
if (!testCase) failures.push("eval-vectors-scoring.json no longer carries the `trickroom` recording");
else {
  const aliases = appData.usageAliases || {};
  const engine = new DamageEngine(appData);
  engine.terrainSeeds = terrainSeedOption(testCase.record?.rules?.terrain_seeds ?? null);
  // The site's meta records are rebuilt from exactly the battle-data rows the app scored.
  const records = new Map();
  for (const row of testCase.record.meta[0]?.rows || []) {
    const stem = String(row.pokemon || row.base_name || row.name);
    if (!records.has(stem) && (row.rows || []).length) records.set(stem, pokemonRecord(stem, row.rows, aliases));
  }
  // The recording supplies the whole Top-X pool it was scored against. Topping that up from
  // today's live meta re-ranks the pool and silently scores a different Top-X than the app did
  // -- today it swaps the recording's Armarouge for Mega Tyranitar -- so the suite goes red
  // whenever the daily data moves, and a real regression would be lost in that noise.
  // `run-autobuild-vectors.mjs` and `run-optimize-vectors.mjs` already guard it this way.
  if (!records.size) for (const record of siteMeta.pokemon) records.set(record.name, record);

  // `lastResortRule: 0` likewise predates the Last Resort rule (tests/run-last-resort-sets.mjs).
  // `speedAnswersRule: 0`: the app recorded this before V565, when Opposing Speed Control counted
  // priority per distinct move and wrote no priority summary line. The rule's own suite is
  // tests/run-speed-answers.mjs, which asserts this flag is still here.
  // `threatItemFloorRule` from the `threat_item_floor` stamp, off without one: these settings carry
  // no `threat_usage_floor`, so the 5% default applies, and the recording predates V568
  // (builder/threat-item-floor.js). tests/run-threat-item-floor.mjs asserts this flag is here.
  // V571 and V570 likewise, from the `ko_odds_items` and `shared_weakness_once` stamps, off when
  // unstamped: a recording made before them priced a Focus Sash, Sturdy, Sitrus or Leftovers
  // holder as if it held nothing, and charged a shared weakness from both sides. Their own suites,
  // tests/run-ko-odds-items.mjs and tests/run-shared-weakness-once.mjs, assert these flags are here.
  // V578 likewise, from the `protected_turn` stamp; tests/run-protected-turn.mjs asserts it is here.
  // V575 likewise, from the `suggestion_cap_order` stamp, off when unstamped: a recording made
  // before it ordered the rows the 0-100 limit put on 100.0 by usage. TeamSuggestions reads it off
  // this evaluator; tests/run-suggest-cap-order.mjs asserts the flag is here.
  const evaluator = new TeamEvaluator(null, engine, "Doubles", testCase.settings, { pairedSpreads: testCase.record?.rules?.paired_spreads ?? null, scoreRules: testCase.record?.rules?.score_composition ?? null, checkRules: testCase.record?.rules?.team_checks ?? null, selfCost: testCase.record?.rules?.self_cost ?? null, speedAnswersRule: testCase?.record?.rules?.speed_answers ?? testCase?.rules?.speed_answers ?? 0, lastResortRule: testCase?.record?.rules?.last_resort ?? testCase?.rules?.last_resort ?? 0, threatItemFloorRule: testCase?.record?.rules?.threat_item_floor ?? testCase?.rules?.threat_item_floor ?? 0, koOddsItemsRule: testCase?.record?.rules?.ko_odds_items ?? testCase?.rules?.ko_odds_items ?? 0, sharedWeaknessOnceRule: testCase?.record?.rules?.shared_weakness_once ?? testCase?.rules?.shared_weakness_once ?? 0, protectedTurnRule: testCase?.record?.rules?.protected_turn ?? testCase?.rules?.protected_turn ?? 0, ownTailwindRule: testCase?.record?.rules?.speed_tiers_own_tailwind ?? testCase?.rules?.speed_tiers_own_tailwind ?? 0, suggestionCapOrderRule: testCase?.record?.rules?.suggestion_cap_order ?? testCase?.rules?.suggestion_cap_order ?? 0, statusItemRule: testCase?.record?.rules?.status_items ?? testCase?.rules?.status_items ?? 0 });
  evaluator.setMetaRecords([...records.values()]);
  const evaluation = new TeamEvaluation(evaluator);
  evaluation.knownTeams = knownTeams;
  const recordedMons = testCase.record.team_mons.at(-1)?.mons || [];
  const sets = (testCase.extra?.simple_profiles || []).map((profile, i) => {
    const [species, item, form, ability, moves] = profile.entry;
    const source = recordedMons[i] || {};
    return { species, item, form, ability, moves, nature: source.nature_name, bonuses: source.bonuses };
  });
  const speed = evaluation.evaluate(sets, { checkSelection: testCase.extra?.selected_checks }).speed;
  const want = testCase.payload.speed || {};
  check("trickroom is still scored under its own Trick Room", "trick_room", speed.archetype_speed_mode_v465);
  for (const key of Object.keys(want)) check(`trickroom payload speed.${key}`, want[key], speed[key]);
}

for (const failure of failures) console.log(failure);
console.log(`\n${total} checked, ${failures.length} failed.`);
process.exitCode = failures.length ? 1 : 0;
