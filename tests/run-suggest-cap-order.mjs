// V575: Suggestions rows the 0-100 limit cut are ordered by what they scored, not by usage.
// The port of the app's suggestion_cap_order_v575.py; the app's tests/test_suggestion_cap_order_v575.py
// asserts the same cases, number for number, and the same digest literal.
//
//   node tests/run-suggest-cap-order.mjs
//
// THE DEFECT. Stage two clamps the score it shows to 0..100 (`scoreOnCalcs`) and `deepRank`
// sorted on score and then `position`, the meta usage rank. So every row the cap put on 100.0
// came out in usage order: on 2 Dec 2026 the Trick Room team of run-suggest-scoring.mjs had 9 of
// its 20 rows on 100.0, 100.8 to 117.7 before the cut, and Rillaboom (108.3) led Mega Golisopod
// (117.7). The shown score does not change; stage two keeps the sum it cut, and the deep pass and
// V517's ORDER read that (V517's 18-point test keeps the shown score).
//
// What is checked here, quickly and with no team evaluated:
//   1. the option, and that a TeamSuggestions left without one follows its evaluator, which is
//      how the seven replay runners gate it;
//   2. stage two: the shown score is unchanged, the sum is kept, at the cap and at the floor;
//   3. the deep pass orders the cut rows by the sum, and with the rule off by usage;
//   4. V517 orders by the sum and yields on the shown score; the constructed case where its greedy
//      pick moves a row below 100; and a 200-case digest over rows that reach the cap and the
//      floor -- run-suggest-diversity.mjs's digest cannot see this path (its rows stay under 100);
//   5. the page shows the exact sort key as "before the cap", and the sentence says how capped
//      rows are ordered;
//   6. every replay runner passes the stamp.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { selectDiverse, SUGGESTION_DIVERSITY } from "../builder/suggest-diversity.js";
import {
  CAP_ORDER_KEY, SUGGESTION_CAP_ORDER, SUGGESTION_CAP_ORDER_STAMP, SUGGESTION_SCORING,
  suggestionCapOrderOption, suggestionForPage, TeamSuggestions,
} from "../builder/team-suggest.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const eq = (label, got, want) => {
  checked += 1;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) failures.push(`${label}\n     got  ${a}\n     want ${b}`);
};

const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const evaluationWith = (options = {}) => new TeamEvaluation(
  new TeamEvaluator(null, new DamageEngine(appData), "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }, 100), options));
const MARGIN = 18; // ANSWER_SPAN
const keyOf = (row) => row.key;
/** A synthetic stage-two row: `before` is the sum, the shown score is it clamped. */
const row = (key, target, position, before, extra = {}) => ({
  key, name: key, position, swap_target: target, score: Math.max(0, Math.min(100, before)), [CAP_ORDER_KEY]: before, ...extra,
});

// ---------------------------------------------------------------- 1. the option

eq("1 the stamp key is the app's", SUGGESTION_CAP_ORDER_STAMP, "suggestion_cap_order");
eq("1 the row field is the app's", CAP_ORDER_KEY, "score_before_cap_v575");
eq("1 production is version 1", SUGGESTION_CAP_ORDER, 1);
eq("1 left out, production", suggestionCapOrderOption(undefined), 1);
eq("1 null, 0, false and the off words switch it off",
  [null, 0, false, "", "off", "0", "false", "no", "none"].map(suggestionCapOrderOption), [0, 0, 0, 0, 0, 0, 0, 0, 0]);
eq("1 true and a version switch it on", [true, "1", 1].map(suggestionCapOrderOption), [1, 1, 1]);

const on = new TeamSuggestions(evaluationWith());
const off = new TeamSuggestions(evaluationWith({ suggestionCapOrderRule: 0 }));
eq("1 a TeamSuggestions with no option, on an evaluator with none, is production", on.suggestionCapOrder, 1);
eq("1 left without an option it follows its evaluator: a replay's 0 switches it off", off.suggestionCapOrder, 0);
eq("1 an explicit option wins over the evaluator",
  new TeamSuggestions(evaluationWith({ suggestionCapOrderRule: 0 }), { suggestionCapOrder: 1 }).suggestionCapOrder, 1);
// analysis-worker.js builds the production TeamSuggestions with these two options only.
eq("1 the worker's own construction runs the rule",
  new TeamSuggestions(evaluationWith(), { suggestionScoring: SUGGESTION_SCORING, suggestionDiversity: SUGGESTION_DIVERSITY }).suggestionCapOrder, 1);
eq("1 rankOf reads the sum with the rule on", on.rankOf({ score: 100, [CAP_ORDER_KEY]: 117.7 }), 117.7);
eq("1 and the shown score with it off", off.rankOf({ score: 100, [CAP_ORDER_KEY]: 117.7 }), 100);
eq("1 a row without the field reads as its score", on.rankOf({ score: 87.4 }), 87.4);

// ---------------------------------------------------------------- 2. stage two

/**
 * `scoreOnCalcs` against two threats of equal weight the candidate beats (1 hit against 3, moving
 * first) and walls (3 against 5), both gaps on the team: answered share 92.5, so answers +14.25
 * and gaps +18 (33.3, clamped at its span). The same fixture as the app's test.
 */
function measured(sg, stageOne) {
  const verdicts = {
    Rillaboom: { outHits: 1, inHits: 3, oursFirst: true, theirsFirst: false },
    Kingambit: { outHits: 3, inHits: 5, oursFirst: false, theirsFirst: false },
  };
  sg.matchupEvidence = (_profile, threat) => verdicts[threat.name];
  sg.typeChartSaysGood = () => false;
  const out = { name: "Candidate", score: stageOne, _candidate_profile: {}, score_ledger: [] };
  sg.scoreOnCalcs(out, [{ name: "Rillaboom", score: 50 }, { name: "Kingambit", score: 50 }], 100,
    new Map([["Rillaboom", true], ["Kingambit", true]]));
  return out;
}
{
  const capped = measured(on, 95);
  eq("2 the cap still shows 100.0", capped.score, 100);
  // 95 + 14.25 + 18 = 127.25, rounded the way the score is (Python's round): to the even neighbour.
  eq("2 and the sum it cut is kept, rounded as the app rounds it", capped[CAP_ORDER_KEY], 127.2);
  const below = measured(on, 60);
  eq("2 below the cap the two are one number", [below.score, below[CAP_ORDER_KEY]], [92.2, 92.2]);
  const unruled = measured(off, 95);
  eq("2 with the rule off the shown score is the same", unruled.score, 100);
  ok("2 and nothing is written", !(CAP_ORDER_KEY in unruled));

  on.matchupEvidence = () => ({ outHits: 4, inHits: 1, oursFirst: false, theirsFirst: true });
  on.typeChartSaysGood = () => false;
  const floor = { name: "Candidate", score: 10, _candidate_profile: {}, score_ledger: [] };
  on.scoreOnCalcs(floor, [{ name: "Incineroar", score: 50 }], 50, new Map([["Incineroar", false]]));
  // loses outright: answers -13.5 (share 0), vulnerable -14
  eq("2 the floor is kept too", [floor.score, floor[CAP_ORDER_KEY]], [0, -17.5]);
  delete on.matchupEvidence;
  delete on.typeChartSaysGood;
}

// ---------------------------------------------------------------- 3. the deep pass

const SUMS = { Rillaboom: 108.3, "Mega Staraptor": 104.3, "Mega Golisopod": 117.7, "Mega Scizor": 100.8,
  "Mega Blastoise": 98.4, "Mega Drampa": 97.5, Sylveon: 94.4 };
const USAGE = { Rillaboom: 2, "Mega Staraptor": 13, "Mega Golisopod": 20, "Mega Scizor": 75,
  "Mega Blastoise": 47, "Mega Drampa": 53, Sylveon: 21 };
function deep(sg) {
  sg.scoreOnCalcs = (r) => {
    const before = SUMS[r.name];
    r.score = Math.round(Math.max(0, Math.min(100, before)) * 10) / 10;
    if (sg.suggestionCapOrder) r[CAP_ORDER_KEY] = before;
    return r;
  };
  const pool = Object.keys(SUMS).map((name) => ({ name, action: `Add ${name}`, score: 80, position: USAGE[name] }));
  const out = sg.deepRank(pool, { threats: [{ name: "Rillaboom", score: 60, breakdown: [] }] }, pool.length);
  delete sg.scoreOnCalcs;
  return out;
}
{
  const ruled = deep(on);
  eq("3 the deep pass orders the cut rows by what they scored", ruled.map((r) => r.name),
    ["Mega Golisopod", "Rillaboom", "Mega Staraptor", "Mega Scizor", "Mega Blastoise", "Mega Drampa", "Sylveon"]);
  eq("3 every one of them still SHOWS 100.0", ruled.slice(0, 4).map((r) => r.score), [100, 100, 100, 100]);
  const unruled = deep(off);
  eq("3 with the rule off they come in usage order, as before", unruled.map((r) => r.name),
    ["Rillaboom", "Mega Staraptor", "Mega Golisopod", "Mega Scizor", "Mega Blastoise", "Mega Drampa", "Sylveon"]);
  eq("3 the rows below the cap keep their order", ruled.slice(4).map((r) => r.name), unruled.slice(4).map((r) => r.name));
}

// ---------------------------------------------------------------- 4. V517

const rankOf = (r) => on.rankOf(r);
{
  // Two targets and two rows: one row each. c2 at A is forbidden once c1 takes A; it is 120 before
  // the cap, more than 18 above c3's 95 -- but it SHOWS 100, which is not, so the cap holds.
  const rows = [row("c1", "A", 3, 130), row("c2", "A", 2, 120), row("c3", "B", 1, 95)];
  const report = {};
  eq("4 V517 orders by the sum and yields on the shown score",
    selectDiverse(rows, new Map(), 2, MARGIN, keyOf, report, rankOf).map((r) => r.key), ["c1", "c3"]);
  eq("4 so the cap did not give way", report.yielded, []);
  eq("4 without a rank V517 is exactly what it was (usage decides the tie at 100)",
    selectDiverse(rows, new Map(), 2, MARGIN, keyOf).map((r) => r.key), ["c2", "c3"]);
}
{
  // The constructed case: X is 117 at T1 (shows 100) or 90 at T2; Y is 105 at T1 (shows 100) or 80
  // at T2, with the better usage rank. Before: Y takes T1 on usage, X is offered at T2 (90), and 100
  // is not 18 above 90. After: X takes T1 on its 117, Y's open row is T2 at 80, and 100 IS more than
  // 18 above 80 -- the cap yields, and a second 100.0 replaces the 90. This is why the release note
  // says "on the teams measured" and no check here says rows below 100 never move.
  const x = [row("X", "T1", 2, 117), row("X", "T2", 2, 90)];
  const y = [row("Y", "T1", 1, 105), row("Y", "T2", 1, 80)];
  const alternates = new Map([["X", [x[1]]], ["Y", [y[1]]]]);
  const shape = (list) => list.map((r) => [r.key, r.swap_target, r.score]);
  eq("4 the greedy pick: before, usage takes T1 and X shows its 90",
    shape(selectDiverse([y[0], x[0]], alternates, 2, MARGIN, keyOf)), [["Y", "T1", 100], ["X", "T2", 90]]);
  const report = {};
  eq("4 after, X takes T1 and the cap yields to Y's other 100",
    shape(selectDiverse([y[0], x[0]], alternates, 2, MARGIN, keyOf, report, rankOf)), [["X", "T1", 100], ["Y", "T1", 100]]);
  eq("4 one yield, read on the shown scores", report.yielded, [[100, 80]]);
}
// 200 randomised cases whose rows reach the cap and the floor, from the same 32-bit xorshift as
// run-suggest-diversity.mjs's digest with its own seed. A row's sum is (floor(rnd * 1400) - 100) / 10,
// -10.0 to 129.9, and it shows that clamped to 0..100. Ordered the way the deep pass orders them,
// shaped with the rank V575 hands V517, hashed with FNV-1a over
// "cap/offered/yields|key@target:score/sum,..." per case. The APP asserts the SAME literal in
// tests/test_suggestion_cap_order_v575.py, so a change to either port's ordering fails on both sides.
const CAP_DIGEST = "1631da06";
{
  let s32 = 0x575;
  const rnd = () => {
    s32 ^= (s32 << 13) >>> 0; s32 >>>= 0;
    s32 ^= s32 >>> 17;
    s32 ^= (s32 << 5) >>> 0; s32 >>>= 0;
    return s32 / 4294967296;
  };
  const order = (a, b) => rankOf(b) - rankOf(a) || a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const parts = [];
  for (let c = 0; c < 200; c += 1) {
    const targets = ["A", "B", "C"].slice(0, 1 + Math.floor(rnd() * 3));
    if (rnd() < 0.15) targets[0] = "";
    const n = 1 + Math.floor(rnd() * 30);
    const limit = 1 + Math.floor(rnd() * 16);
    const rows = [];
    const alts = new Map();
    for (let i = 0; i < n; i += 1) {
      const key = `k${i}`;
      const group = [];
      for (const t of targets) if (rnd() < 0.8) group.push(row(key, t, i + 1, (Math.floor(rnd() * 1400) - 100) / 10));
      if (!group.length) group.push(row(key, targets[0], i + 1, (Math.floor(rnd() * 1400) - 100) / 10));
      group.sort(order);
      rows.push(group[0]);
      if (group.length > 1) alts.set(key, group.slice(1));
    }
    rows.sort(order);
    const report = {};
    const shaped = selectDiverse(rows, alts, limit, MARGIN, keyOf, report, rankOf);
    parts.push(`${report.cap}/${report.offered}/${report.yielded.length}|`
      + shaped.map((r) => `${r.key}@${r.swap_target}:${r.score}/${r[CAP_ORDER_KEY]}`).join(","));
  }
  const text = parts.join(";");
  ok("4 the cases reach the cap and the floor", text.includes(":100/") && text.includes(":0/-"));
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  eq("4 the 200-case cap digest the app asserts too", [h.toString(16), text.length], [CAP_DIGEST, 22048]);
}

// ---------------------------------------------------------------- 5. the page

{
  const measuredRow = { name: "Mega Golisopod", action: "Add Mega Golisopod", score: 100, score_uncapped: 117.8,
    [CAP_ORDER_KEY]: 117.7, position: 20, threats_measured_v511: 8, candidate_entry: { pokemon: "Golisopod", form: "Mega Golisopod", moves: [] } };
  const page = suggestionForPage(on, measuredRow);
  eq("5 the page's \"before the cap\" is the number the list is sorted by, not the ledger's rounded sum",
    [page.score, page.score_uncapped, page.cap_order], [100, 117.7, 1]);
  const old = suggestionForPage(off, measuredRow);
  eq("5 with the rule off it is the ledger's sum, as before", [old.score_uncapped, old.cap_order], [117.8, 0]);
  eq("5 a row stage two never measured keeps the ledger's sum",
    suggestionForPage(on, { ...measuredRow, [CAP_ORDER_KEY]: undefined }).score_uncapped, 117.8);

  // The view, rendered into a DOM just big enough to read its text back.
  class Node0 { constructor() { this.childNodes = []; } get textContent() { return this.childNodes.map((c) => c.textContent).join(""); } }
  class Text0 extends Node0 { constructor(v) { super(); this.v = String(v); } get textContent() { return this.v; } }
  class El0 extends Node0 {
    constructor(tag) { super(); this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.className = ""; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { add() {}, remove() {}, toggle() {} }; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    addEventListener() {}
    append(...children) { for (const c of children) this.childNodes.push(c); }
  }
  globalThis.Node = Node0;
  globalThis.document = { createElement: (t) => new El0(t), createTextNode: (v) => new Text0(v) };
  const { suggestionRow } = await import("../builder/suggest-view.js");
  const shown = (extra) => ({
    key: "Add Mega Golisopod", name: "Mega Golisopod", action: "Add Mega Golisopod", action_kind: "add", swap_target: "",
    score: 100, score_uncapped: 117.7, position: 20, meta_rank: 20, source: "meta", moves: [], answers: [], details: [], severities: {},
    candidate_entry: { pokemon: "Golisopod", form: "Mega Golisopod", moves: [] }, spread: {}, checks: [], answer_calcs: [],
    archetype_changes: { archetype: "", gained: [], lost: [] }, threats_measured: 8, threat_answers: [], threat_verdicts: [], type_matchup_only: [],
    ledger: [{ key: "team", label: "Team fit (projected scores, checks, meta rank)", value: 93.8 },
      { key: "answers_v511", label: "Answers the team's threats", delta: 9.2, raw: 9.2 }],
    ...extra,
  });
  const helpers = { spriteFor: () => "/sprite.png", onUse: () => {}, ui: { open: new Set(), all: new Set() }, name: (v) => v, text: (v) => v };
  const text = (node) => node.textContent;
  const all = (node, test, found = []) => { if (node instanceof El0) { if (test(node)) found.push(node); node.childNodes.forEach((c) => all(c, test, found)); } return found; };
  const ruledView = suggestionRow(shown({ cap_order: 1 }), helpers, { checking: false, rows: [] });
  ok("5 the hover title names the sum the list is sorted by",
    all(ruledView, (n) => n.getAttribute("title") === "Capped at 100 (uncapped 117.7)").length === 1);
  ok("5 the breakdown says a capped score is ordered by its score before the cap",
    text(ruledView).includes("Equal scores are ordered by meta rank, and scores capped at 100 by their score before the cap."));
  ok("5 and still names the cut", text(ruledView).includes("Score 100.0, capped at 100 (117.7 before the cap)."));
  const oldView = suggestionRow(shown({ cap_order: 0 }), helpers, { checking: false, rows: [] });
  ok("5 without the rule the sentence is the old one",
    text(oldView).includes("Equal scores are ordered by meta rank. The last three terms") && !text(oldView).includes("by their score before the cap"));
}

// ---------------------------------------------------------------- 6. the replay runners

// The stamp is read off the recording in every replay runner, exactly where the V570/V571 stamps
// are, and handed to the evaluator every TeamSuggestions of that replay reads it from.
for (const suite of ["run-autobuild-vectors", "run-eval-vectors", "run-optimize-vectors", "run-overview-vectors",
  "run-score-composition", "run-suggest-vectors", "run-trick-room-speed"]) {
  const source = readFileSync(join(here, `${suite}.mjs`), "utf8");
  ok(`6 ${suite} passes the suggestion_cap_order stamp`,
    /suggestionCapOrderRule:\s*testCase\?\.record\?\.rules\?\.suggestion_cap_order \?\? testCase\?\.rules\?\.suggestion_cap_order(?: \?\? evalCase\?\.record\?\.rules\?\.suggestion_cap_order)? \?\? 0/.test(source));
}
ok("6 the production worker does not switch it off",
  !/suggestionCapOrder\s*:\s*(0|null|false)/.test(readFileSync(join(root, "builder", "analysis-worker.js"), "utf8")));

console.log(`${checked} checked, ${failures.length} failed.`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
