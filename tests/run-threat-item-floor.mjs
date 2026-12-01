// V568: a threat is not priced on an item or move the usage floor already ruled out.
//
// Reported by the 1 Dec 2026 audit of Team Evaluation (the Companion's
// TEAM_EVALUATION_AUDIT_2026-12-01.md, section 2.1): the owner's #1 threat was Mega Excadrill
// holding Excadrite -- 1.1% of Excadrill -- under a row header that said Focus Sash. V549 floors a
// threat's meta entry; `commonItems` / `commonMoves` then padded both lists back up from unfloored
// usage, so every item the floor had removed came back as a variant of its own
// (builder/threat-item-floor.js).
//
// What is checked here:
//   1. the switch: production is on, 0 / false / "off" is off;
//   2. the pure rule on hand-made variants: what is dropped, and what never is -- the threat's own
//      items and moves (even under the floor) and a name whose usage cannot be read; nothing is
//      emptied, and the builder's own objects are not mutated;
//   3. the live seam on today's Top 30, captured from a real Team Evaluation as it calls it:
//      switched on, no variant holds a sub-floor item or move it was not given; switched off, the
//      answer is the builder's own byte for byte, and the padding shows up wherever the usage data
//      offers any; a floor of 0 leaves the rule nothing to do;
//   4. Suggestions' threat variants, which Optimize's board reads too, go through the same seam;
//   5. no threat row, nor any matchup behind one, is priced on a padded sub-floor item;
//   5b. the same end to end on two made-up records, so the effect does not hang on the day's data:
//      a 1% Choice Specs and a 2% Thunderbolt priced only when switched off, and a Pokemon whose
//      whole item spread is under the floor keeping its most used item;
//   6. the recorded suites replay with the rule off unless the recording is stamped;
//   7. one rule in two languages: the Companion's module, when it is beside this checkout.
//
// No species, item or percentage is pinned: the data is regenerated several times a day.
//
//   node tests/run-threat-item-floor.mjs
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, compact } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import {
  COUNTS, THREAT_ITEM_FLOOR, THREAT_ITEM_FLOOR_STAMP, USAGE_ROWS, floorVariants, resetCounts,
  threatItemFloorOn, threatItemFloorOption, usageMap,
} from "../builder/threat-item-floor.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));
const appData = read("data", "builder", "app-data.json");
const meta = read("data", "builder", "meta-doubles.json");

let checked = 0;
const failures = [];
const notes = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

const data = new BuilderData(appData);
data.ingestMeta("Doubles", meta);
const engine = new DamageEngine(appData);

function evaluator(extra = {}, settings = {}) {
  const ev = new TeamEvaluator(data, engine, "Doubles",
    normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30, ...settings }), extra);
  ev.setMetaRecords(meta.pokemon || []);
  return ev;
}

/** The team tests/test_web_engine_equivalence_v552.py evaluates in the Companion. */
const TEAM = [
  { species: "Incineroar", form: "Incineroar", item: "Sitrus Berry", ability: "Intimidate", nature: "Careful", bonuses: [32, 0, 2, 0, 32, 0], moves: ["Fake Out", "Flare Blitz", "Parting Shot", "Knock Off"] },
  { species: "Rillaboom", form: "Rillaboom", item: "Assault Vest", ability: "Grassy Surge", nature: "Adamant", bonuses: [32, 32, 0, 0, 2, 0], moves: ["Grassy Glide", "Wood Hammer", "Fake Out", "U-turn"] },
  { species: "Gholdengo", form: "Gholdengo", item: "Choice Specs", ability: "Good as Gold", nature: "Modest", bonuses: [32, 0, 0, 32, 2, 0], moves: ["Make It Rain", "Shadow Ball", "Nasty Plot", "Protect"] },
  { species: "Garchomp", form: "Garchomp", item: "Life Orb", ability: "Rough Skin", nature: "Jolly", bonuses: [2, 32, 0, 0, 0, 32], moves: ["Earthquake", "Dragon Claw", "Protect", "Rock Slide"] },
];

/**
 * Every call made to the seam while `run` runs, with what it was given (copied at call time)
 * and what it answered. The instance property shadows the class method for the duration only.
 */
function capture(ev, run) {
  const calls = [];
  const seam = ev.threatVariants;
  ev.threatVariants = function capturedThreatVariants(base, topItems, threatMoves) {
    const given = { ...base, bonuses: [...(base?.bonuses || [])], moves: [...(base?.moves || [])] };
    const out = seam.call(this, base, topItems, threatMoves);
    calls.push({ base: given, topItems: [...(topItems || [])], threatMoves: [...(threatMoves || [])], out });
    return out;
  };
  let result;
  try {
    result = run();
  } finally {
    delete ev.threatVariants;
  }
  return { calls, result };
}

const teamThreats = (ev) => ev.teamThreats(TEAM.map((set, slot) => ev.teamMon(set, slot))).threats;

/** What the rule calls "given" for one call, and the species' usage tables. */
function context(ev, call) {
  const species = call.base.pokemon_name;
  return {
    species,
    floor: Number(ev.settings.threat_usage_floor) || 0,
    ownItems: new Set([...call.topItems, call.base.item].map(compact).filter(Boolean)),
    ownMoves: new Set([...call.threatMoves, ...call.base.moves].map(compact).filter(Boolean)),
    itemUse: usageMap(ev.usagePairs(species, "held_item", USAGE_ROWS)),
    moveUse: usageMap(ev.usagePairs(species, "move", USAGE_ROWS)),
  };
}

const shareOf = (use, name) => use.get(compact(name));
const isSubFloor = (use, name, floor) => shareOf(use, name) !== undefined && shareOf(use, name) < floor;
/** Items on these variants that were padded in from under the floor. */
const subFloorItems = (ctx, variants) => variants
  .map((v) => v.item)
  .filter((item) => compact(item) && !ctx.ownItems.has(compact(item)) && isSubFloor(ctx.itemUse, item, ctx.floor));
/** Move slots on these variants that were padded in from under the floor. */
const subFloorMoves = (ctx, variants) => variants
  .flatMap((v) => v.moves || [])
  .filter((move) => !ctx.ownMoves.has(compact(move)) && isSubFloor(ctx.moveUse, move, ctx.floor));
/** Usage rows inside the padding window (the first `limit`) that are under the floor and not given. */
const offered = (use, own, limit, floor) => [...use.entries()].slice(0, limit)
  .filter(([k, share]) => !own.has(k) && share < floor).length;

const json = (value) => JSON.stringify(value);

// --- 1. the switch ---------------------------------------------------------------------------
{
  ok("production is on", THREAT_ITEM_FLOOR === 1 && threatItemFloorOption(undefined) === 1 && threatItemFloorOption(null) === 1);
  for (const off of [0, "0", false, "off", "OFF", "false", "no", "none", "", -1]) {
    ok(`${JSON.stringify(off)} turns it off`, threatItemFloorOption(off) === 0);
  }
  for (const on of [1, "1", true, 2, "on"]) ok(`${JSON.stringify(on)} leaves it on`, threatItemFloorOption(on) === 1);
  ok("an evaluator built with no option has it on", threatItemFloorOn(evaluator()));
  ok("threatItemFloorRule: 0 switches it off", !threatItemFloorOn(evaluator({ threatItemFloorRule: 0 })));
  ok("the stamp is filed under the app's key", THREAT_ITEM_FLOOR_STAMP === "threat_item_floor");
  // The page's evaluator is built with no rule options at all, which is what makes it production.
  const worker = readFileSync(join(root, "builder", "analysis-worker.js"), "utf8");
  ok("the analysis worker does not override it, so the page runs the rule", !/threatItemFloorRule/.test(worker));
}

// --- 2. the pure rule --------------------------------------------------------------------------
{
  const items = usageMap([["Focus Sash", 88.4], ["Life Orb", 5.2], ["Excadrite", 1.5], ["Choice Scarf", "1.1%"]]);
  const moves = usageMap([["Iron Head", 97.6], ["Protect", 95.7], ["Swords Dance", 2.7], ["Horn Drill", 1.1]]);
  const v = (item, list) => ({ pokemon_name: "Excadrill", form_name: "Excadrill", item, moves: [...list] });
  const three = ["Iron Head", "Protect", "Swords Dance"];
  const builder = [v("Focus Sash", three), v("Life Orb", three), v("Excadrite", three)];
  const frozen = json(builder);
  const given = { ownItems: ["Focus Sash", "Life Orb"], ownMoves: ["Iron Head", "Protect"], itemUsage: items, moveUsage: moves };

  const { variants, report } = floorVariants(builder, 5, given);
  ok("a padded item under the floor is dropped", variants.length === 2 && !variants.some((x) => x.item === "Excadrite"),
    variants.map((x) => x.item).join(", "));
  ok("a padded move under the floor is taken off every variant",
    variants.every((x) => !x.moves.includes("Swords Dance") && x.moves.length === 2), json(variants.map((x) => x.moves)));
  ok("the report counts both", report.variants_dropped === 1 && report.moves_dropped === 2, json(report));
  ok("the builder's own objects are not mutated", json(builder) === frozen);
  ok("the order of what is kept is the builder's", variants.map((x) => x.item).join() === "Focus Sash,Life Orb");

  // Two variants, so "nothing is emptied" cannot be what keeps the own one.
  const own = floorVariants([v("Focus Sash", ["Iron Head"]), v("Excadrite", ["Horn Drill", "Iron Head"])], 5,
    { ownItems: ["Focus Sash", "Excadrite"], ownMoves: ["Horn Drill"], itemUsage: items, moveUsage: moves });
  ok("the threat's own item is never dropped, even under the floor", own.variants.length === 2 && own.variants[1].item === "Excadrite",
    own.variants.map((x) => x.item).join(", "));
  ok("nor its own move", Boolean(own.variants[1]?.moves.includes("Horn Drill")));

  const unknown = floorVariants([v("Focus Sash", ["Iron Head"]), v("Mystery Orb", ["Iron Head", "Unheard Move"])], 5,
    { ownItems: ["Focus Sash"], ownMoves: ["Iron Head"], itemUsage: items, moveUsage: moves });
  ok("an item whose usage cannot be read is kept", unknown.variants.some((x) => x.item === "Mystery Orb"));
  ok("and so is such a move", Boolean(unknown.variants.find((x) => x.item === "Mystery Orb")?.moves.includes("Unheard Move")));

  const emptied = floorVariants([v("Excadrite", ["Iron Head"]), v("Choice Scarf", ["Iron Head"])], 5,
    { ownItems: ["Focus Sash"], ownMoves: [], itemUsage: items, moveUsage: moves });
  ok("a cut that would leave no variant returns what the builder gave",
    emptied.variants.length === 2 && emptied.report.variants_dropped === 0, json(emptied));
  ok("a share written \"1.1%\" is read as 1.1", items.get("choicescarf") === 1.1);
  const bare = floorVariants([v("Focus Sash", ["Swords Dance", "Horn Drill"])], 5,
    { ownItems: ["Focus Sash"], ownMoves: [], itemUsage: items, moveUsage: moves });
  ok("a variant whose every move is under the floor keeps them all", bare.variants[0].moves.length === 2);
  ok("a floor of 0 changes nothing", json(floorVariants(builder, 0, given).variants) === frozen);
  const edge = floorVariants([v("Focus Sash", ["Iron Head"]), v("Life Orb", ["Iron Head"])], 5.2,
    { ownItems: ["Focus Sash"], ownMoves: ["Iron Head"], itemUsage: items, moveUsage: moves });
  ok("a share exactly AT the floor is not under it", edge.variants.length === 2);
}

// --- 3. the live seam on today's Top 30 ------------------------------------------------------
const on = evaluator();
const off = evaluator({ threatItemFloorRule: 0 });
resetCounts();
const live = capture(on, () => teamThreats(on));
const countsOn = { ...COUNTS };
const dead = capture(off, () => teamThreats(off));
{
  const floor = Number(on.settings.threat_usage_floor) || 0;
  ok("production runs a floor", floor > 0, String(floor));
  ok("Team Evaluation priced the whole Top 30 through the seam", live.calls.length >= 30 && dead.calls.length === live.calls.length,
    `${live.calls.length} on / ${dead.calls.length} off`);
  ok("the rule ran on every call", countsOn.calls === live.calls.length, `${countsOn.calls} of ${live.calls.length}`);

  let paddedItems = 0;
  let paddedMoves = 0;
  let offeredItems = 0;
  let offeredMoves = 0;
  let threatsPadded = 0;
  const leftOn = [];
  const notTheBuilders = [];
  const lostOwn = [];
  const emptied = [];
  for (const [index, call] of live.calls.entries()) {
    const ctx = context(on, call);
    const padded = on.paddedThreatVariants(call.base, call.topItems, call.threatMoves);
    const label = call.base.form_name || ctx.species;
    // On: nothing it was not given and the floor ruled out.
    const items = subFloorItems(ctx, call.out);
    const movesLeft = call.out.filter((v) => {
      const twin = padded.find((p) => p.item === v.item && p.stat_spread_label === v.stat_spread_label);
      // A variant left with its sub-floor moves is allowed only when trimming them would empty it.
      return subFloorMoves(ctx, [v]).length && (twin?.moves || []).some((m) => !isSubFloor(ctx.moveUse, m, ctx.floor) || ctx.ownMoves.has(compact(m)));
    });
    if (items.length || movesLeft.length) leftOn.push(`${label}: ${[...items, ...movesLeft.flatMap((v) => subFloorMoves(ctx, [v]))].join(", ")}`);
    // On: only ever a subset of the builder's own answer, in its order.
    const keys = (list) => list.map((v) => `${v.item}|${v.stat_spread_label}`);
    const builderKeys = keys(padded);
    let cursor = -1;
    const inOrder = keys(call.out).every((k) => (cursor = builderKeys.indexOf(k, cursor + 1)) >= 0);
    if (!inOrder) notTheBuilders.push(label);
    // On: a variant on one of its own items is never dropped.
    const ownLost = padded.filter((p) => ctx.ownItems.has(compact(p.item)) && !call.out.some((v) => v.item === p.item));
    if (ownLost.length) lostOwn.push(`${label}: ${ownLost.map((p) => p.item).join(", ")}`);
    if (!call.out.length || call.out.some((v) => !(v.moves || []).length && padded.some((p) => p.item === v.item && p.moves.length))) emptied.push(label);
    // Off: the builder's own answer, byte for byte.
    const offCall = dead.calls[index];
    ok(`${label}: switched off, the answer is the builder's own`, json(offCall?.out) === json(padded));
    const offCtx = offCall ? context(off, offCall) : ctx;
    const nItems = subFloorItems(offCtx, offCall?.out || []).length;
    const nMoves = subFloorMoves(offCtx, offCall?.out || []).length;
    paddedItems += nItems;
    paddedMoves += nMoves;
    if (nItems || nMoves) threatsPadded += 1;
    offeredItems += offered(ctx.itemUse, ctx.ownItems, on.settings.calc_item_limit, ctx.floor);
    offeredMoves += offered(ctx.moveUse, ctx.ownMoves, on.settings.calc_move_limit, ctx.floor);
  }
  ok("switched on, no variant holds a sub-floor item or move it was not given", !leftOn.length, leftOn.slice(0, 6).join(" | "));
  ok("switched on, the answer is the builder's own variants, in its order, and nothing invented", !notTheBuilders.length, notTheBuilders.join(", "));
  ok("switched on, a variant on one of the threat's own items is never dropped", !lostOwn.length, lostOwn.join(" | "));
  ok("switched on, nothing is emptied", !emptied.length, emptied.join(", "));
  // The data decides how much padding there is to remove, so this is held to what it offers.
  ok("switched off, the padding shows up wherever the usage data offers it",
    offeredItems === 0 || paddedItems > 0, `${offeredItems} sub-floor items in the padding window, ${paddedItems} priced`);
  // Moves are a note, not a check: whether a sub-floor move lands inside `commonMoves`' window
  // depends on where the common set's moves rank that day. 5b pins the move rule on its own record.
  notes.push(`moves: ${offeredMoves} sub-floor moves in the usage window, ${paddedMoves} padded slots priced switched off`);
  ok("what the rule dropped is what the padding added",
    countsOn.variants_dropped === dead.calls.reduce((n, call) => n + subFloorItems(context(off, call), call.out).length, 0),
    `${countsOn.variants_dropped} dropped against ${paddedItems} padded`);
  notes.push(`today, floor ${floor}%: ${paddedItems} padded sub-floor item variants and ${paddedMoves} move slots across ${threatsPadded} of ${dead.calls.length} threats switched off; ${countsOn.variants_dropped} variants and ${countsOn.moves_dropped} move slots dropped switched on`);

  // A floor of 0 is no floor: the rule has nothing to hold the variants to.
  const flat = evaluator({}, { threat_usage_floor: 0 });
  const zero = capture(flat, () => teamThreats(flat));
  const moved = zero.calls.filter((call) => json(call.out) !== json(flat.paddedThreatVariants(call.base, call.topItems, call.threatMoves)));
  ok("with threat_usage_floor 0 the rule steps aside", zero.calls.length >= 30 && !moved.length,
    moved.map((call) => call.base.form_name).join(", "));
}

// --- 4. Suggestions' threat variants, and Optimize's board, go through the same seam ------------
{
  const evaluation = new TeamEvaluation(on);
  const sg = new TeamSuggestions(evaluation);
  const rows = live.result;
  // Suggestions answers the payload's threat rows; Optimize's board hands in the Top-X meta rows.
  const fromRows = capture(on, () => rows.map((row) => sg.threatVariantsForSuggestion(row)));
  const fromMeta = capture(on, () => on.topMeta(30).map((row) => sg.threatVariantsForSuggestion(row)));
  for (const [label, seen] of [["Suggestions' threat rows", fromRows], ["Optimize's board (Top-X meta rows)", fromMeta]]) {
    ok(`${label} reach the seam`, seen.calls.length >= 30, String(seen.calls.length));
    const left = seen.calls.flatMap((call) => subFloorItems(context(on, call), call.out).map((item) => `${call.base.form_name} @ ${item}`));
    ok(`${label}: no variant holds a sub-floor item it was not given`, !left.length, left.slice(0, 6).join(", "));
    const answered = seen.result.flat();
    ok(`${label}: what Suggestions returns is what the seam answered`,
      answered.length === seen.calls.reduce((n, call) => n + call.out.length, 0));
  }
  const offSg = new TeamSuggestions(new TeamEvaluation(off));
  const offSeen = capture(off, () => on.topMeta(30).map((row) => offSg.threatVariantsForSuggestion(row)));
  const offPadded = offSeen.calls.reduce((n, call) => n + subFloorItems(context(off, call), call.out).length, 0);
  ok("switched off, Optimize's board still holds the padded items whenever the data offers them",
    offPadded > 0 || !offSeen.calls.some((call) => {
      const ctx = context(off, call);
      return offered(ctx.itemUse, ctx.ownItems, off.settings.calc_item_limit, ctx.floor) > 0;
    }), String(offPadded));
}

// --- 5. no threat row is priced on a padded sub-floor item ------------------------------------
{
  const floor = Number(on.settings.threat_usage_floor) || 0;
  const pricedOn = (ev, row) => {
    const base = String(row.base_name || row.name);
    const own = new Set([...(row.top_items || []), ev.commonSet(base).item].map(compact).filter(Boolean));
    const use = usageMap(ev.usagePairs(base, "held_item", USAGE_ROWS));
    // `bestBetween` stamps the ATTACKER's item on a result as `item`, so the threat's item is
    // readable wherever it hits us: the row's headline and every member's matchup behind it (a
    // padded variant can price one member's matchup without being the headline). Where we hit
    // it, the result carries only our own item; section 3 covers that side at the variant level.
    const items = [row.their_best?.item,
      ...(row.breakdown || []).flatMap((pair) => [pair.incoming_result?.item, pair.raw_incoming_result?.item])];
    return items.map((item) => String(item || ""))
      .filter((item) => compact(item) && !own.has(compact(item)) && isSubFloor(use, item, floor));
  };
  const rowsOn = live.result;
  const rowsOff = dead.result;
  const uniq = (list) => [...new Set(list)];
  const bad = uniq(rowsOn.flatMap((row) => pricedOn(on, row).map((item) => `${row.name} @ ${item}`)));
  ok("switched on, no threat row or matchup is priced on a padded sub-floor item", !bad.length, bad.join(", "));
  ok("both runs list the same threats", json(rowsOn.map((r) => r.base_name).sort()) === json(rowsOff.map((r) => r.base_name).sort()));
  const wasPadded = uniq(rowsOff.flatMap((row) => pricedOn(off, row).map((item) => `${row.name} @ ${item}`)));
  // Whether a padded variant WINS a matchup on a given day is the data's business, so today's
  // count is a note; the control that the check can see padding at all is 5b's made-up record.
  const offBy = new Map(rowsOff.map((r) => [r.base_name, r]));
  const movedRows = rowsOn.filter((r) => offBy.get(r.base_name) && (offBy.get(r.base_name).score !== r.score || offBy.get(r.base_name).name !== r.name));
  notes.push(`switched off, ${wasPadded.length} row(s) priced on padding (${wasPadded.join(", ") || "none"}); ${movedRows.length} of ${rowsOn.length} rows move: `
    + movedRows.map((r) => `${offBy.get(r.base_name).name} ${offBy.get(r.base_name).score} -> ${r.name} ${r.score}`).join("; "));
}

// --- 5b. the same, end to end, on a made-up record ---------------------------------------------
// The day's data decides whether a padded variant wins any matchup, so the effect is also shown
// on a record written here: a Gholdengo whose 1% Choice Specs and 2% Thunderbolt are exactly what
// the floor rules out and the padding put back. Only app-data (stats, moves, items) is read.
{
  const made = {
    name: "Gholdengo", species: "Gholdengo", form: "Gholdengo", position: 1,
    set: { moves: ["Make It Rain", "Shadow Ball", "Protect", "Nasty Plot"], item: "Leftovers", ability: "Good as Gold", nature: "Modest", bonuses: [2, 0, 0, 32, 0, 32] },
    moves: [["Make It Rain", 95], ["Shadow Ball", 90], ["Protect", 85], ["Nasty Plot", 60], ["Thunderbolt", 2]],
    items: [["Leftovers", 80], ["Sitrus Berry", 15], ["Choice Specs", 1]],
    abilities: [["Good as Gold", 100]],
    natures: [["Modest", 100]],
    spreads: [[100, [2, 0, 0, 32, 0, 32]]],
    teammates: [],
  };
  // Incineroar resists both of Gholdengo's own attacks, so a neutral Thunderbolt or a Choice
  // Specs is what decides the matchup, and nothing is knocked out in one hit to tie them.
  const target = [TEAM[0]];
  const row = (rule) => {
    const ev = new TeamEvaluator(data, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 1 }), { threatItemFloorRule: rule });
    ev.setMetaRecords([made]);
    return ev.teamThreats(target.map((set, slot) => ev.teamMon(set, slot))).threats[0];
  };
  // Real results only: `their_best` stays the "No damage" placeholder until a KO band is reached.
  const pricedWith = (r) => [r?.their_best, ...(r?.breakdown || []).flatMap((pair) => [pair.incoming_result, pair.raw_incoming_result])]
    .filter((result) => result && result.move && result.move !== "—");
  const offRow = row(0);
  const onRow = row(undefined);
  ok("made-up record, switched off: the padding adds the 1% Choice Specs as a third variant", offRow?.calc_threat_variants_v451 === 3,
    String(offRow?.calc_threat_variants_v451));
  ok("and the row is priced on it", pricedWith(offRow).some((r) => r.item === "Choice Specs"), pricedWith(offRow).map((r) => r.item).join(", "));
  ok("and on the 2% Thunderbolt", pricedWith(offRow).some((r) => r.move === "Thunderbolt"), pricedWith(offRow).map((r) => r.move).join(", "));
  ok("switched on: the Choice Specs variant is gone", onRow?.calc_threat_variants_v451 === 2 && !pricedWith(onRow).some((r) => r.item === "Choice Specs"),
    `${onRow?.calc_threat_variants_v451} variants; ${pricedWith(onRow).map((r) => r.item).join(", ")}`);
  ok("and so is the Thunderbolt", !pricedWith(onRow).some((r) => r.move === "Thunderbolt"), pricedWith(onRow).map((r) => r.move).join(", "));
  ok("the row's own items and moves are still priced", pricedWith(onRow).every((r) => ["Leftovers", "Sitrus Berry"].includes(r.item))
    && pricedWith(onRow).every((r) => made.set.moves.includes(r.move)), pricedWith(onRow).map((r) => `${r.item}/${r.move}`).join(", "));
  // The row's score counts KO bands, which this matchup need not cross; the hit itself is lighter.
  const hardest = (r) => Math.max(0, ...pricedWith(r).map((result) => Number(result.score) || 0));
  ok("and the threat hits softer without what nobody brings", hardest(onRow) < hardest(offRow), `${hardest(offRow)} -> ${hardest(onRow)}`);
  ok("its row is never scored as MORE dangerous for losing it", Number(onRow?.score) <= Number(offRow?.score), `${offRow?.score} -> ${onRow?.score}`);

  // A Pokemon whose WHOLE item spread is under the floor: V549 keeps its most used item anyway
  // (`metaEntries`), so that item is the threat's own and the rule must keep it while it drops
  // the two padded ones beside it.
  const thin = { ...made, items: [["Leftovers", 4], ["Sitrus Berry", 3], ["Choice Specs", 1]] };
  const thinRow = (rule) => {
    const ev = new TeamEvaluator(data, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 1 }), { threatItemFloorRule: rule });
    ev.setMetaRecords([thin]);
    return ev.teamThreats(target.map((set, slot) => ev.teamMon(set, slot))).threats[0];
  };
  const thinOff = thinRow(0);
  const thinOn = thinRow(undefined);
  ok("a spread wholly under the floor: switched off, all three are priced", thinOff?.calc_threat_variants_v451 === 3,
    String(thinOff?.calc_threat_variants_v451));
  ok("switched on, the most used item is kept and only it", thinOn?.calc_threat_variants_v451 === 1
    && pricedWith(thinOn).every((r) => r.item === "Leftovers"), `${thinOn?.calc_threat_variants_v451} variants; ${pricedWith(thinOn).map((r) => r.item).join(", ")}`);
}

// --- 6. the recorded suites replay with the rule off unless stamped ---------------------------
{
  const stampRead = /threatItemFloorRule: testCase\?\.record\?\.rules\?\.threat_item_floor \?\? testCase\?\.rules\?\.threat_item_floor \?\? (?:evalCase\?\.record\?\.rules\?\.threat_item_floor \?\? )?0[,} ]/;
  for (const name of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs",
    "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
    const source = readFileSync(join(here, name), "utf8");
    ok(`${name} replays each recording under its own threat_item_floor stamp, off when unstamped`, stampRead.test(source));
  }
}

// --- 7. one rule in two languages -------------------------------------------------------------
{
  const appModule = join(root, "..", "..", "pct_tool94", "pokemon_champions_tool", "threat_item_floor_v568.py");
  let app = "";
  try { app = readFileSync(appModule, "utf8"); } catch { /* a checkout without the app beside it */ }
  if (app) {
    ok("the Companion runs the same version", new RegExp(`^RULE_VERSION = ${THREAT_ITEM_FLOOR}$`, "m").test(app));
    ok("and stamps it under the same key", new RegExp(`^STAMP_KEY = "${THREAT_ITEM_FLOOR_STAMP}"$`, "m").test(app));
    ok("and reads as many usage rows", new RegExp(`^USAGE_ROWS = ${USAGE_ROWS}$`, "m").test(app));
    ok("at the same seam", /^SEAM = "_v40_threat_variants_with_two_spreads"$/m.test(app));
  } else {
    notes.push("the Companion's threat_item_floor_v568.py is not beside this checkout; section 7 skipped");
  }
}

for (const line of notes) console.log(`note: ${line}`);
console.log(`${checked} checked, ${failures.length} failed`);
for (const line of failures) console.log(`  FAIL ${line}`);
process.exit(failures.length ? 1 : 0);
