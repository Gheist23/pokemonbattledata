// Last Resort as a SET: how Suggestions, Auto Build and the evaluation treat it.
//
// Reported: Suggestions showed Mega Kangaskhan with Fake Out / Double-Edge / Last Resort / Sucker
// Punch -- Kangaskhan's top four moves by usage, which are two different sets averaged into one.
// Beside three other moves Last Resort cannot be used before turn four, and the evaluation priced
// it as the Pokemon's best attack from turn one. It is run alone, or beside Fake Out with the two
// other slots empty (builder/last-resort.js).
//
// What is checked here:
//   1. the pure rule: reachable alone or beside one move; the reshape keeps Fake Out, else the
//      most used other move; two moves that must stay drop Last Resort instead;
//   2. the switch;
//   3. Suggestions put Kangaskhan forward as Fake Out + Last Resort, two slots empty -- and with
//      the rule off as the four moves they always did;
//   4. the evaluation prices Last Resort on Fake Out + Last Resort and not beside three moves,
//      and does not top a Last Resort set up with usage moves;
//   5. Auto Build keeps a Last Resort set's empty slots and reshapes one it put forward with four;
//   6. the recorded suites replay with the rule off.
//
//   node tests/run-last-resort-sets.mjs
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { TeamAutoBuild } from "../builder/team-autobuild.js";
import {
  LAST_RESORT_RULE, describeLastResort, holdsLastResort, lastResortReachable, lastResortRuleOption,
  lastResortSet, pricedMoves,
} from "../builder/last-resort.js";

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const data = new BuilderData(appData);
data.ingestMeta("Doubles", metaData);
const engine = new DamageEngine(appData);

function evaluator(extra = {}) {
  const ev = new TeamEvaluator(data, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30 }), extra);
  ev.setMetaRecords(metaData.pokemon || []);
  return ev;
}

// --- 1. the pure rule ------------------------------------------------------------------------------
{
  ok("alone is reachable", lastResortReachable(["Last Resort"]));
  ok("beside Fake Out is reachable", lastResortReachable(["Fake Out", "Last Resort"]));
  ok("beside two moves is not", !lastResortReachable(["Fake Out", "Protect", "Last Resort"]));
  ok("a set without it is always fine", lastResortReachable(["Fake Out", "Double-Edge", "Sucker Punch", "Ice Punch"]));
  ok("holds it", holdsLastResort(["Fake Out", "Last Resort"]) && !holdsLastResort(["Fake Out"]));
  const four = ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"];
  ok("pricing drops it beside three moves", same(pricedMoves(four, four), ["Fake Out", "Double-Edge", "Sucker Punch"]));
  ok("pricing keeps it on Fake Out + Last Resort, even from a padded list",
    same(pricedMoves([...four, "Ice Punch"], ["Fake Out", "Last Resort"]), [...four, "Ice Punch"]));
  const shares = new Map([["fakeout", 91.8], ["doubleedge", 46.3], ["lastresort", 37.7], ["suckerpunch", 24.5]]);
  const shaped = lastResortSet(four, shares);
  ok("the reshape keeps Fake Out and Last Resort, in place", shaped.changed && same(shaped.moves, ["Fake Out", "Last Resort"]), JSON.stringify(shaped));
  ok("and says what it left out", same(shaped.dropped, ["Double-Edge", "Sucker Punch"]));
  ok("the log line names the partner", /Last Resort is run with Fake Out and the other slots empty/.test(describeLastResort("Kangaskhan", shaped)));
  const noFakeOut = lastResortSet(["Double-Edge", "Last Resort", "Sucker Punch", "Ice Punch"], shares);
  ok("without Fake Out the partner is the most used other move", same(noFakeOut.moves, ["Double-Edge", "Last Resort"]), JSON.stringify(noFakeOut.moves));
  const kept = lastResortSet(four, shares, ["Sucker Punch"]);
  ok("a move that must stay is the partner", same(kept.moves, ["Last Resort", "Sucker Punch"]), JSON.stringify(kept.moves));
  const two = lastResortSet(four, shares, ["Double-Edge", "Sucker Punch"]);
  ok("two moves that must stay drop Last Resort instead", same(two.moves, ["Fake Out", "Double-Edge", "Sucker Punch"]) && !two.partner, JSON.stringify(two));
  const fine = ["Fake Out", "Last Resort"];
  ok("a reachable set is returned untouched", lastResortSet(fine, shares).moves === fine);
}

// --- 2. the switch ------------------------------------------------------------------------------------
{
  ok("production is on", LAST_RESORT_RULE === 1 && lastResortRuleOption(undefined) === 1);
  for (const off of [0, "0", false, "off"]) ok(`${JSON.stringify(off)} turns it off`, lastResortRuleOption(off) === 0);
}

// --- 3. Suggestions -----------------------------------------------------------------------------------
{
  for (const [label, extra, expectShaped] of [["on", {}, true], ["off", { lastResortRule: 0 }, false]]) {
    const evaluation = new TeamEvaluation(evaluator(extra));
    const sg = new TeamSuggestions(evaluation);
    // Named "Mega Kangaskhan": its top item is the stone, so the meta row carries the Mega.
    const meta = sg.allMeta().find((row) => /kangaskhan/i.test(String(row.name)));
    ok(`rule ${label}: Kangaskhan is in the meta`, Boolean(meta));
    if (!meta) continue;
    const set = sg.commonCandidateSet(meta, []);
    const moves = set.moves || [];
    if (expectShaped) {
      ok("rule on: Suggestions put it forward as Fake Out + Last Resort", same(moves, ["Fake Out", "Last Resort"]), moves.join(", "));
    } else {
      ok("rule off: the four usage moves, Last Resort among them, as before",
        moves.length === 4 && moves.includes("Last Resort"), moves.join(", "));
    }
    // The candidate-list path (v449/v113 sets) ends in the same place.
    const sets = sg.guaranteeSets("Kangaskhan", [{ rank: 1, moves: ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"], item: "Kangaskhanite", ability: "Scrappy" }], []);
    if (expectShaped) ok("rule on: a candidate list is reshaped too", same(sets[0]?.moves, ["Fake Out", "Last Resort"]), JSON.stringify(sets[0]?.moves));
  }
}

// --- 4. the evaluation prices it as the set allows ----------------------------------------------------
{
  const mon = (ev, moves) => {
    const m = ev.commonMon("Kangaskhan", "Kangaskhan");
    m.item = "Kangaskhanite";
    m.form_name = ev.megaFormForItem(m.pokemon_name, m.item);
    m.ability = ev.megaAbility(m.pokemon_name, m.form_name, m.ability);
    m.moves = moves;
    return m;
  };
  const target = (ev) => ev.commonMon("Incineroar", "Incineroar");
  const on = evaluator();
  const off = evaluator({ lastResortRule: 0 });
  const four = ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"];
  const pair = ["Fake Out", "Last Resort"];
  const offFour = off.bestAttack(mon(off, four), target(off), four);
  ok("rule off: beside three moves it is still priced as the best attack", offFour.move === "Last Resort", offFour.move);
  const onFour = on.bestAttack(mon(on, four), target(on), four);
  ok("rule on: beside three moves it is not", onFour.move !== "Last Resort" && onFour.move !== "—", onFour.move);
  const onPair = on.bestAttack(mon(on, pair), target(on), pair);
  ok("rule on: Fake Out + Last Resort leads with it", onPair.move === "Last Resort", onPair.move);
  const alone = on.bestAttack(mon(on, four), target(on), ["Last Resort"]);
  ok("rule on: asked about Last Resort alone on a four-move set, no damage", alone.move === "—" && alone.hits === 99, JSON.stringify(alone));
  ok("rule on: a Last Resort set is not topped up with usage moves",
    same(on.commonMoves("Kangaskhan", pair, 6), pair), on.commonMoves("Kangaskhan", pair, 6).join(", "));
  ok("rule off: it is, as before", off.commonMoves("Kangaskhan", pair, 6).length > 2);
}

// --- 5. Auto Build --------------------------------------------------------------------------------------
{
  const evaluation = new TeamEvaluation(evaluator());
  const ab = new TeamAutoBuild(evaluation);
  const [clean] = ab.completeSet({ pokemon: "Kangaskhan", item: "Kangaskhanite", ability: "Scrappy", moves: ["Fake Out", "Last Resort"] }, {});
  ok("completion keeps a Last Resort set's empty slots", same(clean.moves, ["Fake Out", "Last Resort"]), clean.moves.join(", "));
  const offAb = new TeamAutoBuild(new TeamEvaluation(evaluator({ lastResortRule: 0 })));
  const [padded] = offAb.completeSet({ pokemon: "Kangaskhan", item: "Kangaskhanite", ability: "Scrappy", moves: ["Fake Out", "Last Resort"] }, {});
  ok("rule off: completion fills it to four, as before", padded.moves.length === 4, padded.moves.join(", "));
  const entries = [
    { pokemon: "Incineroar", form: "Incineroar", item: "Sitrus Berry", ability: "Intimidate", moves: ["Fake Out", "Flare Blitz", "Knock Off", "Parting Shot"] },
    { pokemon: "Kangaskhan", form: "Kangaskhan", item: "Kangaskhanite", ability: "Scrappy", moves: ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"] },
  ];
  const before = [{ pokemon: "Incineroar", moves: [...entries[0].moves] }, null];
  const log = [];
  ab.lastResortFinished(entries, before, [0], log);
  ok("a member the build added with four moves is reshaped", same(entries[1].moves, ["Fake Out", "Last Resort"]), entries[1].moves.join(", "));
  ok("and the log says so", log.some((line) => /Kangaskhan: Last Resort is run with Fake Out/.test(line)), log.join(" | "));
  const user = [{ pokemon: "Kangaskhan", form: "Kangaskhan", item: "Kangaskhanite", ability: "Scrappy", moves: ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"] }];
  ab.lastResortFinished(user, [{ pokemon: "Kangaskhan", moves: [...user[0].moves] }], [0], []);
  ok("a set the user wrote is never reshaped", user[0].moves.length === 4);
}

// --- 6. the recorded suites replay with the rule off -------------------------------------------------
{
  for (const name of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-trick-room-speed.mjs", "run-score-composition.mjs"]) {
    const source = readFileSync(join(here, name), "utf8");
    ok(`${name} replays each recording under its own last_resort stamp, off when unstamped`,
      /lastResortRule: testCase\?\.record\?\.rules\?\.last_resort \?\? testCase\?\.rules\?\.last_resort \?\? 0[,} ]/.test(source));
  }
}

console.log(`${checked} checked, ${failures.length} failed`);
for (const line of failures) console.log(`  FAIL ${line}`);
process.exit(failures.length ? 1 : 0);
