// V570: a weakness two partners share is one fact, so Synergy charges it once.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites pass
// `sharedWeaknessOnceRule` from the recording's `shared_weakness_once` stamp (0 without one) and
// none of them exercises it ON. Section 4 asserts they still do.
//
// What it pins -- the app's own cases (tests/test_shared_weakness_once_v570.py):
//   1. the rule: either order is read, only an exact mirror is dropped, types that disagree are
//      two facts, and the input is not mutated;
//   2. the switch: absent means production, 0/"off" means off;
//   3. the defect and the seam, at their source: the pair walk still charges both directions
//      (when that is fixed upstream this goes red and the rule can go), and the rule runs on
//      V252's sorted list before V402 and V465;
//   4. live: a pair that shares a weakness carries it once switched on and twice switched off,
//      and scores higher on; a pair that shares nothing does not move;
//   5. the recorded suites replay with the rule off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import {
  COUNTS, SHARED_WEAKNESS_ONCE, SHARED_WEAKNESS_ONCE_STAMP, chargeOnce, resetCounts, sharedTypes, sharedWeaknessOnceOption,
} from "../builder/shared-weakness-once.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));
const appData = read("data", "builder", "app-data.json");
const metaData = read("data", "builder", "meta-doubles.json");

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

// --- 1. the rule -------------------------------------------------------------------------------

const conflict = (title, impact = 5.0) => ({ title, detail: `${title}.`, impact });
const A = "Charizard-Mega-Y";
const B = "Milotic";

ok("1 read in one order", sharedTypes(`${A} and ${B} share Electric pressure`, A, B) === "Electric");
ok("1 read in the other", sharedTypes(`${B} and ${A} share Electric, Rock pressure`, A, B) === "Electric, Rock");
ok("1 another pair's title is not this pair's", sharedTypes(`Luxray and ${B} share Electric pressure`, A, B) === null);
ok("1 another conflict is not a shared weakness", sharedTypes(`${B}'s Icy Wind may arrive too late for ${A}`, A, B) === null);

{
  const original = [conflict(`${A} and ${B} share Electric pressure`), conflict(`${B} and ${A} share Electric pressure`), conflict(`${B}'s Icy Wind may arrive too late for ${A}`)];
  const frozen = JSON.stringify(original);
  resetCounts();
  const [kept, dropped] = chargeOnce(original, A, B);
  ok("1 an exact mirror is charged once", dropped === 1, dropped);
  ok("1 the first is kept, the rest untouched", JSON.stringify(kept.map((c) => c.title)) === JSON.stringify([`${A} and ${B} share Electric pressure`, `${B}'s Icy Wind may arrive too late for ${A}`]), JSON.stringify(kept.map((c) => c.title)));
  ok("1 the input is not mutated", JSON.stringify(original) === frozen && original.length === 3);
  ok("1 the counts say so", COUNTS.pairs === 1 && COUNTS.dropped === 1, JSON.stringify(COUNTS));

  const disagree = [conflict(`${A} and ${B} share Electric pressure`), conflict(`${B} and ${A} share Electric, Rock pressure`)];
  const [same, none] = chargeOnce(disagree, A, B);
  ok("1 types that disagree are two facts", none === 0 && same === disagree);

  const lone = [conflict(`${A} and ${B} share Electric pressure`)];
  ok("1 a lone conflict is left alone", chargeOnce(lone, A, B)[0] === lone && chargeOnce(lone, A, B)[1] === 0);
  ok("1 a nameless pair is left alone", chargeOnce(original, "", B)[1] === 0);
  ok("1 an empty list is left alone", chargeOnce([], A, B)[1] === 0);
}

// --- 2. the switch -----------------------------------------------------------------------------

ok("2 absent means production", sharedWeaknessOnceOption(undefined) === SHARED_WEAKNESS_ONCE && sharedWeaknessOnceOption(null) === SHARED_WEAKNESS_ONCE);
for (const off of [0, false, "0", "off", "false", "no", "none", ""]) ok(`2 ${JSON.stringify(off)} is off`, sharedWeaknessOnceOption(off) === 0);
ok("2 a stamp of 1 is on", sharedWeaknessOnceOption(1) === 1);
ok("2 the stamp key is the app's", SHARED_WEAKNESS_ONCE_STAMP === "shared_weakness_once");

// --- 3. the defect and the seam, at their source -----------------------------------------------

{
  const source = readFileSync(join(root, "builder", "team-synergy.js"), "utf8");
  const pair = source.slice(source.indexOf("  pair(a, b, {"), source.indexOf("\n  team(team, options"));
  // When the walk is fixed upstream these go red, and the rule can be removed.
  ok("3 the pair walk still covers both directions", pair.includes("for (const [source, partner] of [[a, b], [b, a]])"));
  ok("3 the conflict is still titled in order", pair.includes("addConflict(`${source.name} and ${partner.name} share ${unique.slice(0, 3).join(\", \")} pressure`"));
  ok("3 conflicts are still de-duplicated by title", pair.includes("const k = norm(title);"));
  const sorted = pair.indexOf("let bad = stableSorted(conflicts, byImpactThenTitle);");
  const rule = pair.indexOf("chargeOnce(bad, a.name, b.name)");
  const v402 = pair.indexOf("// V402:");
  const v465 = pair.indexOf("// V465:");
  ok("3 the rule runs on V252's sorted list, before V402 and V465", sorted > 0 && rule > sorted && rule < v402 && v402 < v465, [sorted, rule, v402, v465].join(" "));
  ok("3 V465 counts the list it is handed", pair.includes("conflict_count: bad.length"));
}

// --- 4. live -----------------------------------------------------------------------------------

{
  const data = new BuilderData(appData);
  data.ingestMeta("Doubles", metaData);
  const engine = new DamageEngine(appData);
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30 });
  const set = (s, f, i, a, n, b, m) => ({ species: s, form: f || s, item: i, ability: a, nature: n, bonuses: b, moves: m });
  const TEAM = [
    set("Charizard", "Charizard-Mega-Y", "Charizardite Y", "Drought", "Timid", [2, 0, 0, 32, 0, 32], ["Heat Wave", "Solar Beam", "Protect", "Weather Ball"]),
    set("Milotic", "", "Leftovers", "Competitive", "Bold", [32, 0, 32, 0, 2, 0], ["Protect", "Scald", "Ice Beam", "Icy Wind"]),
    set("Whimsicott", "", "Fairy Feather", "Prankster", "Timid", [2, 0, 0, 32, 0, 32], ["Tailwind", "Encore", "Protect", "Moonblast"]),
  ];
  const pairs = (extra) => {
    const ev = new TeamEvaluator(data, engine, "Doubles", settings, extra);
    ev.setMetaRecords(metaData.pokemon || []);
    const evaluation = new TeamEvaluation(ev);
    const team = evaluation.slots(TEAM);
    const profiles = team.map(({ entry, mon }) => evaluation.synergy.profile(entry, mon));
    return {
      pair: (i, j) => evaluation.synergy.pair(profiles[i], profiles[j], { threats: [], format: "Doubles" }),
      team: evaluation.synergy.team(team, { threats: [], format: "Doubles" }),
    };
  };
  const on = pairs({});
  const off = pairs({ sharedWeaknessOnceRule: 0 });
  const electric = (p) => p.conflicts.filter((c) => / share .*Electric.* pressure$/.test(String(c.title))).length;
  const both = [on.pair(0, 1), off.pair(0, 1)];
  ok("4 the pair shares Electric", electric(both[1]) > 0, JSON.stringify(both[1].conflicts.map((c) => c.title)));
  ok("4 switched off it is charged twice", electric(both[1]) === 2, electric(both[1]));
  ok("4 switched on it is charged once", electric(both[0]) === 1, electric(both[0]));
  ok("4 the count follows the list", both[0].conflict_count === both[0].conflicts.length && both[0].conflict_count === both[1].conflict_count - 1, `${both[0].conflict_count} vs ${both[1].conflict_count}`);
  ok("4 the cautions follow the list", JSON.stringify(both[0].cautions) === JSON.stringify(both[0].conflicts.slice(0, 5).map((c) => String(c.detail || c.title))));
  ok("4 the pair scores higher", both[0].score > both[1].score, `${both[0].score} vs ${both[1].score}`);
  // Mega Charizard Y and Whimsicott (Fire/Flying, Grass/Fairy) share no weakness: nothing moves.
  const plain = [on.pair(0, 2), off.pair(0, 2)];
  ok("4 a pair sharing nothing has no shared weakness", plain.every((p) => !p.conflicts.some((c) => / share .* pressure$/.test(String(c.title)))), JSON.stringify(plain[1].conflicts.map((c) => c.title)));
  ok("4 a pair sharing nothing does not move", JSON.stringify(plain[0]) === JSON.stringify(plain[1]));
  ok("4 the team's Synergy rises", on.team.score > off.team.score, `${on.team.score} vs ${off.team.score}`);
}

// --- 5. the recorded suites replay with the rule off -------------------------------------------

for (const suite of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs", "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
  const text = readFileSync(join(here, suite), "utf8");
  ok(`5 ${suite} passes the shared_weakness_once stamp`, /sharedWeaknessOnceRule:\s*testCase\?\.record\?\.rules\?\.shared_weakness_once \?\? testCase\?\.rules\?\.shared_weakness_once(?: \?\? evalCase\?\.record\?\.rules\?\.shared_weakness_once)? \?\? 0/.test(text));
}
// The 25 Nov list it names predates the rule, so it replays with the rule off (its own comment says why).
ok("5 run-item-clause-ranking.mjs replays its named list with the rule off", /sharedWeaknessOnceRule: 0/.test(readFileSync(join(here, "run-item-clause-ranking.mjs"), "utf8")));

console.log(`${checked} checked, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
