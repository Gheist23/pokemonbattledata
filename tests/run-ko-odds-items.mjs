// V571: a defender's Focus Sash, Sturdy, Sitrus Berry and Leftovers count in the KO odds.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites pass
// `koOddsItemsRule` from the recording's `ko_odds_items` stamp (0 without one) and none of them
// exercises it ON. Section 7 asserts they still do.
//
// What it pins:
//   1. the arithmetic, on constructed results with known answers -- the app's own cases
//      (tests/test_ko_odds_items_v571.py), number for number: each item alone, a miss leaves the
//      Sash where it was, Sturdy stays and the Sash is used up, the first hit's own rolls kept,
//      and the one-pass curve equal to the per-hit answer;
//   2. the label: it names what changed it and nothing else, in V523's words;
//   3. the switch: absent means production, 0/"off" means off;
//   4. live, through the evaluator: a real Mega Salamence Double-Edge into a real Focus Sash
//      Whimsicott is an OHKO switched off and a 2HKO switched on, and the label says why; the
//      Leftovers flag; with nothing in play the odds are the base's to the bit;
//   5. the Speed score keeps the base odds: identical switched on and off with the threat list
//      run first, and shown not to be vacuous -- the threat list read item-aware odds, the Speed
//      score asked for odds inside its scope, and without the scope Speed moves;
//   6. what it reaches: the threat rows move, the deep Optimize's own label does not;
//   7. the recorded suites replay with the rule off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS, chanceForHits, koLineFromChance, percentBounds } from "../builder/team-eval.js";
import { TeamEvaluation, displayResultCopy } from "../builder/team-payload.js";
import { calcTail } from "../builder/calc-format.js";
import { hitsFromLabel } from "../builder/team-suggest.js";
import {
  COUNTS, ENDURE_TEXT, KO_ODDS_ITEMS, KO_ODDS_ITEMS_STAMP, LABEL_KEY, chanceCurve, chanceWithDefences, defences, isEndureLabel,
  itemLabel, koOddsItemsOption, resetCounts,
} from "../builder/ko-odds-items.js";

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
const approx = (a, b, tol = 1e-9) => Math.abs(Number(a) - Number(b)) <= tol;

// --- 1. the arithmetic -------------------------------------------------------------------------

/** The app test's own roll reader: `first_rolls` is the first hit's (a resist berry), else `rolls`. */
const rollsFor = (result, index) => [...((index === 0 && result.first_rolls?.length ? result.first_rolls : result.rolls) || [])];
const chance = (result, hits, acc = 1.0) => chanceWithDefences(result, hits, acc, rollsFor, defences(result));
const fill = (n, value) => new Array(n).fill(value);

{
  const sash = { rolls: fill(16, 150), current_hp: 140, max_hp: 140, focus_sash_active: true };
  ok("1 Focus Sash: no OHKO", chance(sash, 1) === 0, chance(sash, 1));
  ok("1 Focus Sash: a sure 2HKO", approx(chance(sash, 2), 1));

  const full = { rolls: fill(16, 150), current_hp: 140, max_hp: 140, sturdy_active: true };
  ok("1 Sturdy: no OHKO from full HP", chance(full, 1) === 0);
  ok("1 Sturdy: below full HP nothing is endured", approx(chance({ ...full, current_hp: 100 }, 1), 1));

  for (const flag of ["focus_sash_active", "sturdy_active"]) {
    const result = { rolls: fill(16, 150), current_hp: 140, max_hp: 140, [flag]: true };
    // Two LANDED hits are needed: counting the endure on the first ATTACK gave 0.5 here.
    ok(`1 ${flag}: a miss leaves it in place (2 hits at 50%)`, approx(chance(result, 2, 0.5), 0.25), chance(result, 2, 0.5));
    ok(`1 ${flag}: two of three land`, approx(chance(result, 3, 0.5), 0.5), chance(result, 3, 0.5));
  }

  // Back at full HP after enduring (a 2-HP defender whose Sitrus heals 1): only Sturdy holds again.
  const twoHp = { rolls: fill(16, 5), current_hp: 2, max_hp: 2, focus_sash_active: true, sitrus_berry_active: true, sitrus_heal: 1 };
  const sturdy = { ...twoHp, focus_sash_active: false, sturdy_active: true };
  ok("1 defences reads the Sash", defences(twoHp).endure === "focus sash");
  ok("1 defences reads Sturdy", defences(sturdy).endure === "sturdy");
  ok("1 the Sash is used up", approx(chance(twoHp, 2), 1));
  ok("1 Sturdy stays", chance(sturdy, 2) === 0 && approx(chance(sturdy, 3), 1), [chance(sturdy, 2), chance(sturdy, 3)].join(" "));

  const sitrus = { rolls: fill(16, 110), current_hp: 200, max_hp: 200, sitrus_berry_active: true, sitrus_heal: 50 };
  // 200 - 110 = 90 <= 100, heals to 140; 140 - 110 = 30 survives; the third hit ends it.
  ok("1 Sitrus: no 2HKO", chance(sitrus, 2) === 0);
  ok("1 Sitrus: a sure 3HKO", approx(chance(sitrus, 3), 1));

  const leftovers = { rolls: fill(16, 80), current_hp: 160, max_hp: 160, leftovers_active: true, leftovers_heal: 10 };
  // 160 - 80 = 80, +10 = 90; 90 - 80 = 10 survives; the third hit ends it.
  ok("1 Leftovers: no 2HKO", chance(leftovers, 2) === 0);
  ok("1 Leftovers: a sure 3HKO", approx(chance(leftovers, 3), 1));
  ok("1 Leftovers cannot save a one-hit KO", approx(chance({ rolls: fill(16, 170), current_hp: 160, max_hp: 160, leftovers_active: true }, 1), 1));

  const berry = { first_rolls: fill(16, 50), rolls: fill(16, 100), current_hp: 140, max_hp: 140, sitrus_berry_active: true, sitrus_heal: 35 };
  // hit 1: 50 (a resist berry halved it) -> 90 left, above half (70), no Sitrus. hit 2: 100 -> gone.
  ok("1 the first hit's own rolls are kept", approx(chance(berry, 2), 1));
  ok("1 both hits must land", approx(chance(berry, 2, 0.5), 0.25));

  ok("1 nothing in play is nothing to read", Object.keys(defences({ rolls: [10], current_hp: 100, max_hp: 100 })).length === 0);
  ok("1 no HP, no odds", Object.keys(defences({ rolls: [10], focus_sash_active: true })).length === 0);
  ok("1 the item on the row is read too", defences({ current_hp: 160, max_hp: 160, defender_item: "Leftovers" }).leftovers === 10);

  const CASES = [
    { rolls: fill(16, 150), current_hp: 140, max_hp: 140, focus_sash_active: true },
    { rolls: fill(16, 150), current_hp: 140, max_hp: 140, sturdy_active: true },
    { rolls: fill(16, 110), current_hp: 200, max_hp: 200, sitrus_berry_active: true, sitrus_heal: 50 },
    { rolls: Array.from({ length: 16 }, (_, i) => 60 + i), current_hp: 160, max_hp: 160, leftovers_active: true },
    { first_rolls: fill(16, 50), rolls: fill(16, 100), current_hp: 140, max_hp: 140, sitrus_berry_active: true, sitrus_heal: 35, leftovers_active: true },
  ];
  CASES.forEach((result, i) => {
    const found = defences(result);
    for (const acc of [1.0, 0.85, 0.5]) {
      const curve = chanceCurve(result, 5, acc, rollsFor, found);
      ok(`1 case ${i} acc ${acc}: five entries`, curve.length === 5);
      for (let hits = 1; hits <= 5; hits += 1) {
        ok(`1 case ${i} acc ${acc} hits ${hits}: one pass equals the per-hit answer`, curve[hits - 1] === chanceWithDefences(result, hits, acc, rollsFor, found));
      }
    }
  });
}

// --- 2. the label ------------------------------------------------------------------------------

{
  const label = (result, current = null) => itemLabel(result, defences(result), rollsFor, koLineFromChance, { current });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const sash = { rolls: fill(16, 150), current_hp: 140, max_hp: 140, focus_sash_active: true };
  ok("2 the Sash is named", same(label(sash), ["Focus Sash prevents the one-hit KO  ·  Guaranteed 2HKO", ["focus sash"]]), JSON.stringify(label(sash)));
  const sturdy = { rolls: fill(16, 150), current_hp: 140, max_hp: 140, sturdy_active: true };
  ok("2 Sturdy is named", same(label(sturdy), ["Sturdy prevents the one-hit KO  ·  Guaranteed 2HKO", ["sturdy"]]), JSON.stringify(label(sturdy)));
  // The label is READ: Suggestions' gap check takes the hits off it (`hitsFromLabel`), which
  // answers 1 for "OHKO" anywhere. The endure clause must name no KO stage of its own.
  for (const clause of Object.values(ENDURE_TEXT)) {
    ok(`2 "${clause}" names no KO stage`, hitsFromLabel(clause) === 99, hitsFromLabel(clause));
    ok(`2 "${clause}" is recognised as an endure label`, isEndureLabel(`${clause}  ·  Guaranteed 2HKO`));
  }
  ok("2 the Sash line reads back as its own 2 hits", hitsFromLabel(label(sash)[0]) === 2, hitsFromLabel(label(sash)[0]));
  ok("2 the old wording read back as one hit (why it changed)", hitsFromLabel("Focus Sash prevents the OHKO  ·  Guaranteed 2HKO") === 1);
  ok("2 a plain line is not an endure label", !isEndureLabel("Guaranteed OHKO") && !isEndureLabel("Guaranteed 3HKO  ·  Sitrus Berry heals once"));
  const sitrus = { rolls: fill(16, 110), current_hp: 200, max_hp: 200, sitrus_berry_active: true, sitrus_heal: 50 };
  ok("2 the Sitrus is named", same(label(sitrus), ["Guaranteed 3HKO  ·  Sitrus Berry heals once", ["sitrus"]]), JSON.stringify(label(sitrus)));
  // A Leftovers holder taking a clean OHKO: Leftovers changed nothing, so it is not named.
  const clean = { rolls: fill(16, 170), current_hp: 160, max_hp: 160, leftovers_active: true };
  ok("2 Leftovers that changes nothing is not named", same(label(clean), ["Guaranteed OHKO", []]), JSON.stringify(label(clean)));
  ok("2 the row already says it: nothing named", same(label(sash, "Guaranteed 2HKO"), ["Guaranteed 2HKO", []]), JSON.stringify(label(sash, "Guaranteed 2HKO")));
  const leftovers = { rolls: fill(16, 80), current_hp: 160, max_hp: 160, leftovers_active: true, leftovers_heal: 10 };
  ok("2 Leftovers that saves a hit is named", same(label(leftovers), ["Guaranteed 3HKO  ·  Leftovers heals each turn", ["leftovers"]]), JSON.stringify(label(leftovers)));
}

// --- 3. the switch -----------------------------------------------------------------------------

ok("3 absent means production", koOddsItemsOption(undefined) === KO_ODDS_ITEMS && koOddsItemsOption(null) === KO_ODDS_ITEMS);
for (const off of [0, false, "0", "off", "false", "no", "none", ""]) ok(`3 ${JSON.stringify(off)} is off`, koOddsItemsOption(off) === 0);
ok("3 a stamp of 1 is on", koOddsItemsOption(1) === 1 && koOddsItemsOption("1") === 1);
ok("3 the stamp key is the app's", KO_ODDS_ITEMS_STAMP === "ko_odds_items");

// --- 4. live, through the evaluator ------------------------------------------------------------

const data = new BuilderData(appData);
data.ingestMeta("Doubles", metaData);
const engine = new DamageEngine(appData);
const settings = normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30 });
const evaluator = (extra = {}) => {
  const ev = new TeamEvaluator(data, engine, "Doubles", settings, extra);
  ev.setMetaRecords(metaData.pokemon || []);
  return ev;
};
const set = (s, f, i, a, n, b, m) => ({ species: s, form: f || s, item: i, ability: a, nature: n, bonuses: b, moves: m });
const threat = (ev, s) => ({ ...ev.teamMon(s, 0), analysis_side: "threat" });

{
  const on = evaluator();
  const off = evaluator({ koOddsItemsRule: 0 });
  const salamence = set("Salamence", "Salamence-Mega", "Salamencite", "Aerilate", "Adamant", [2, 32, 0, 0, 0, 32], ["Double-Edge", "Hyper Voice", "Protect", "Dragon Dance"]);
  const whimsicott = set("Whimsicott", "", "Focus Sash", "Prankster", "Timid", [2, 0, 0, 32, 0, 32], ["Tailwind", "Encore", "Protect", "Moonblast"]);
  const milotic = set("Milotic", "", "Leftovers", "Competitive", "Bold", [32, 0, 32, 0, 2, 0], ["Protect", "Scald", "Ice Beam", "Icy Wind"]);

  const pick = (ev, attacker, defender, move) => {
    const a = ev.teamMon(attacker, 0);
    const d = threat(ev, defender);
    const result = ev.calculate(a, d, ev.calcContext(a, d, move));
    return { result, summary: ev.koSummary(result), full: ev.fullKoSummary(move, result, 10) };
  };
  const sashOn = pick(on, salamence, whimsicott, "Double-Edge");
  const sashOff = pick(off, salamence, whimsicott, "Double-Edge");
  ok("4 the engine flags the Sash", sashOn.result.focus_sash_active === true);
  ok("4 switched off it is an OHKO", sashOff.summary.hits === 1, JSON.stringify(sashOff.summary));
  ok("4 switched on it is not", sashOn.summary.hits >= 2, JSON.stringify(sashOn.summary));
  ok("4 the full KO count moves too", sashOff.full.hits === 1 && sashOn.full.hits >= 2, `${sashOff.full.hits} -> ${sashOn.full.hits}`);
  ok("4 the label says why", /^Focus Sash prevents the one-hit KO  ·  /.test(sashOn.summary.label), sashOn.summary.label);
  ok("4 and reads back as its own hits", hitsFromLabel(sashOn.summary.label) === sashOn.summary.hits, `${hitsFromLabel(sashOn.summary.label)} vs ${sashOn.summary.hits}`);
  // The display copy writes "Guaranteed OHKO" over any hit whose lowest roll is 100%+; through a
  // Sash that hit is not a KO, so an endure line is handed back as it is.
  const shown = { ...sashOn.result, ...sashOn.summary };
  ok("4 the hit is 100%+ (so the display copy would overwrite it)", percentBounds(shown.percent)[0] >= 100, shown.percent);
  ok("4 the display copy keeps the endure line and its hits", displayResultCopy(shown).label === shown.label && displayResultCopy(shown).hits === shown.hits, JSON.stringify([displayResultCopy(shown).label, displayResultCopy(shown).hits]));
  ok("4 the calc line prints it", calcTail(shown).join(" ").includes("Focus Sash prevents the one-hit KO"), calcTail(shown).join(" / "));
  const offShown = { ...sashOff.result, ...sashOff.summary };
  ok("4 switched off the display copy is V465's (Guaranteed OHKO)", displayResultCopy(offShown).label === "Guaranteed OHKO" && displayResultCopy(offShown).hits === 1, JSON.stringify(displayResultCopy(offShown).label));
  ok("4 the label names its reason", JSON.stringify(sashOn.summary[LABEL_KEY]) === JSON.stringify(["focus sash"]), JSON.stringify(sashOn.summary[LABEL_KEY]));
  ok("4 switched off the label is V523's", !/Focus Sash/.test(sashOff.summary.label) && !(LABEL_KEY in sashOff.summary), sashOff.summary.label);

  const leftOn = pick(on, salamence, milotic, "Hyper Voice");
  const leftOff = pick(off, salamence, milotic, "Hyper Voice");
  ok("4 the Leftovers flag", leftOn.result.leftovers_active === true && leftOn.result.leftovers_heal === Math.max(1, Math.floor(leftOn.result.max_hp / 16)), JSON.stringify([leftOn.result.leftovers_active, leftOn.result.leftovers_heal, leftOn.result.max_hp]));
  ok("4 switched off there is no Leftovers flag", !("leftovers_active" in leftOff.result));

  // With nothing in play the DP is the base's arithmetic: the same numbers, on real results.
  let worst = 0;
  for (const r of [sashOn.result, leftOn.result]) {
    const bare = { max_hp: Math.trunc(r.max_hp || r.current_hp || 0) };
    const rollsOf = (res, i) => {
      const first = i <= 0;
      const field = first ? (res.rolls_with_resist_berry?.length ? "rolls_with_resist_berry" : "rolls") : (res.rolls_without_resist_berry?.length ? "rolls_without_resist_berry" : "rolls");
      return (res[field] || res.rolls || []).map((v) => Math.trunc(v));
    };
    for (const h of [1, 2, 3, 4]) for (const a of [1.0, 0.9, 0.5]) worst = Math.max(worst, Math.abs(chanceWithDefences(r, h, a, rollsOf, bare) - chanceForHits(r, h, a)));
  }
  ok("4 nothing in play: the DP equals the base to 1e-9", worst <= 1e-9, worst);

  // The evaluator reads one curve per result (`itemChance`): exactly the per-hit walk, whatever
  // order the hit counts are asked in -- including past the curve it first built.
  const rollsOfEv = (res, i) => {
    const field = i <= 0 ? (res.rolls_with_resist_berry?.length ? "rolls_with_resist_berry" : "rolls") : (res.rolls_without_resist_berry?.length ? "rolls_without_resist_berry" : "rolls");
    return (res[field] || res.rolls || []).map((v) => Math.trunc(v));
  };
  const fresh = evaluator();
  const memoCase = { ...sashOn.result };
  const asked = [];
  for (const acc of [1, 0.9]) {
    for (const h of [1, 2, 3, 4, 10, 5, 7]) {
      asked.push(fresh.koChance(memoCase, h, acc) === chanceWithDefences(memoCase, h, acc, rollsOfEv, defences(memoCase)));
    }
  }
  ok("4 one curve per result: every hit count exactly the per-hit walk", asked.every(Boolean), asked.join(" "));

  // A result with none of the four is answered by the base, to the bit.
  const none = { rolls: [60, 62, 64, 66], current_hp: 100, max_hp: 100, move_accuracy_factor: 0.9 };
  resetCounts();
  ok("4 none of the four: the base's answer", on.koChance(none, 2, 0.9) === chanceForHits(none, 2, 0.9) && COUNTS.base === 1 && COUNTS.item_aware === 0, JSON.stringify(COUNTS));
  const sitrus = { rolls: fill(16, 110), current_hp: 200, max_hp: 200, sitrus_berry_active: true, sitrus_heal: 50 };
  ok("4 a Sitrus result through the evaluator: on", on.koChance(sitrus, 2, 1) === 0);
  ok("4 a Sitrus result through the evaluator: off", approx(off.koChance(sitrus, 2, 1), 1));
  ok("4 inside the raw scope the base answers", approx(on.rawOdds(() => on.koChance(sitrus, 2, 1)), 1));
  ok("4 the scope lapses after it", on.koChance(sitrus, 2, 1) === 0);
}

// --- 5. the Speed score keeps the base odds ----------------------------------------------------

/** Pelipper and Whimsicott, the meta's two Focus Sash Tailwind setters, are OHKO'd here. */
const SASH_SETTER_ANSWERS = [
  set("Tyranitar", "Tyranitar-Mega", "Tyranitarite", "Sand Stream", "Adamant", [2, 32, 0, 0, 0, 32], ["Rock Slide", "Knock Off", "Low Kick", "Protect"]),
  set("Garchomp", "", "Life Orb", "Rough Skin", "Jolly", [2, 32, 0, 0, 0, 32], ["Earthquake", "Dragon Claw", "Rock Slide", "Protect"]),
  set("Charizard", "Charizard-Mega-Y", "Charizardite Y", "Drought", "Timid", [2, 0, 0, 32, 0, 32], ["Heat Wave", "Air Slash", "Solar Beam", "Protect"]),
  set("Rotom", "Rotom-Wash", "Sitrus Berry", "Levitate", "Modest", [32, 0, 0, 32, 2, 0], ["Hydro Pump", "Thunderbolt", "Will-O-Wisp", "Protect"]),
  set("Incineroar", "", "Sitrus Berry", "Intimidate", "Careful", [32, 0, 0, 0, 32, 2], ["Fake Out", "Flare Blitz", "Parting Shot", "Knock Off"]),
  set("Kingambit", "", "Black Glasses", "Defiant", "Adamant", [2, 32, 0, 0, 0, 32], ["Kowtow Cleave", "Sucker Punch", "Iron Head", "Protect"]),
];

{
  const payload = (extra) => {
    const ev = evaluator(extra);
    return { ev, out: new TeamEvaluation(ev).evaluate(SASH_SETTER_ANSWERS, {}) };
  };
  resetCounts();
  const on = payload({});
  const counted = { ...COUNTS };
  const off = payload({ koOddsItemsRule: 0 });
  ok("5 the threat list read item-aware odds", counted.item_aware > 0, JSON.stringify(counted));
  ok("5 the Speed score asked for odds inside its scope", counted.raw_scope > 0, JSON.stringify(counted));
  ok("5 Speed is identical switched on and off", on.out.speed.score === off.out.speed.score, `${on.out.speed.score} vs ${off.out.speed.score}`);
  ok("5 and so are its lines", JSON.stringify([on.out.speed.tailwind_lines, on.out.speed.trick_lines]) === JSON.stringify([off.out.speed.tailwind_lines, off.out.speed.trick_lines]));
  ok("5 Offense is identical", on.out.offense_score === off.out.offense_score, `${on.out.offense_score} vs ${off.out.offense_score}`);
  ok("5 the threat rows do move", JSON.stringify(on.out.threats.map((t) => [t.name, t.score])) !== JSON.stringify(off.out.threats.map((t) => [t.name, t.score])));

  // NOT VACUOUS: without the scope the Speed score reads the item-aware odds and moves.
  const scope = TeamEvaluator.prototype.rawOdds;
  TeamEvaluator.prototype.rawOdds = function unscoped(fn) { return fn(); };
  let leaked;
  try {
    leaked = payload({});
  } finally {
    TeamEvaluator.prototype.rawOdds = scope;
  }
  ok("5 without the scope Speed moves (so the check above can fail)", leaked.out.speed.score !== off.out.speed.score, `${leaked.out.speed.score} vs ${off.out.speed.score}`);

  // And the cache: the threat list fills `attackCache` before the Speed score runs. Untagged, a
  // Speed lookup could be answered with an item-aware result computed outside its scope.
  const tag = TeamEvaluator.prototype.oddsTag;
  TeamEvaluator.prototype.oddsTag = function untagged() { return ""; };
  let untagged;
  try {
    untagged = payload({});
  } finally {
    TeamEvaluator.prototype.oddsTag = tag;
  }
  console.log(`note: Speed ${off.out.speed.score} off, ${on.out.speed.score} on, ${leaked.out.speed.score} without the scope, ${untagged.out.speed.score} with untagged cache keys`);
}

{
  // The cache key, directly. The same attack asked for outside the scope and then inside it must
  // not be the same cached result: outside it is priced on the item-aware odds, inside on the base.
  const salamence = set("Salamence", "Salamence-Mega", "Salamencite", "Aerilate", "Adamant", [2, 32, 0, 0, 0, 32], ["Double-Edge", "Hyper Voice", "Protect", "Dragon Dance"]);
  const whimsicott = set("Whimsicott", "", "Focus Sash", "Prankster", "Timid", [2, 0, 0, 32, 0, 32], ["Tailwind", "Encore", "Protect", "Moonblast"]);
  const ask = (ev) => {
    const a = ev.teamMon(salamence, 0);
    const d = threat(ev, whimsicott);
    const outside = ev.bestAttack(a, d, ["Double-Edge"]);
    const inside = ev.rawOdds(() => ev.bestAttack(a, d, ["Double-Edge"]));
    const again = ev.bestAttack(a, d, ["Double-Edge"]);
    return { outside, inside, again };
  };
  const tagged = ask(evaluator());
  ok("5 outside the scope the Sash holds (cached item-aware)", tagged.outside.hits >= 2, tagged.outside.hits);
  ok("5 inside the scope the same call is the base's OHKO", tagged.inside.hits === 1, tagged.inside.hits);
  ok("5 and outside again the item-aware result comes back", tagged.again.hits === tagged.outside.hits && tagged.again.label === tagged.outside.label);
  const tag = TeamEvaluator.prototype.oddsTag;
  TeamEvaluator.prototype.oddsTag = function untagged() { return ""; };
  let untagged;
  try {
    untagged = ask(evaluator());
  } finally {
    TeamEvaluator.prototype.oddsTag = tag;
  }
  ok("5 untagged, the scope is served the item-aware result (so the check above can fail)", untagged.inside.hits === untagged.outside.hits && untagged.inside.hits >= 2, `${untagged.inside.hits} vs ${untagged.outside.hits}`);
}

{
  // THE LABEL IS READ. Every endure label a real evaluation carries, read the two ways it is
  // read: by Suggestions' gap check (`hitsFromLabel` off the breakdown labels) and by the display
  // copy under the row. On a team that holds a Focus Sash itself, so the threats' hits into it are
  // endured; an answer is priced on a threat's frailest variant, which is often not its Sash one.
  const SASH_TEAM = [
    set("Kangaskhan", "Kangaskhan-Mega", "Kangaskhanite", "Scrappy", "Adamant", [2, 32, 0, 0, 0, 32], ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]),
    set("Whimsicott", "", "Focus Sash", "Prankster", "Timid", [2, 0, 0, 32, 0, 32], ["Tailwind", "Moonblast", "Encore", "Protect"]),
    set("Incineroar", "", "Sitrus Berry", "Intimidate", "Careful", [32, 0, 0, 0, 32, 2], ["Fake Out", "Flare Blitz", "Parting Shot", "Knock Off"]),
    set("Garchomp", "", "Life Orb", "Rough Skin", "Jolly", [2, 32, 0, 0, 0, 32], ["Earthquake", "Dragon Claw", "Rock Slide", "Protect"]),
    set("Talonflame", "", "Sharp Beak", "Gale Wings", "Adamant", [2, 32, 0, 0, 0, 32], ["Brave Bird", "Flare Blitz", "Tailwind", "Protect"]),
    set("Rotom", "Rotom-Wash", "Sitrus Berry", "Levitate", "Modest", [32, 0, 0, 32, 2, 0], ["Hydro Pump", "Thunderbolt", "Will-O-Wisp", "Protect"]),
  ];
  const out = new TeamEvaluation(evaluator()).evaluate(SASH_TEAM, {});
  const endured = [];
  for (const t of out.threats) {
    for (const b of t.breakdown || []) {
      for (const side of ["incoming", "outgoing"]) {
        if (isEndureLabel(b[`${side}_label`])) endured.push({ label: b[`${side}_label`], hits: Number(b[`${side}_hits`]), result: b[`${side}_result`] || {} });
      }
    }
  }
  const misread = endured.filter((e) => hitsFromLabel(e.label) !== e.hits);
  const overwritten = endured.filter((e) => displayResultCopy(e.result).label !== e.result.label);
  const atFull = endured.filter((e) => percentBounds(e.result.percent)[0] >= 100);
  ok("5 the evaluation carries endure labels", endured.length > 0, endured.length);
  ok("5 some of them are 100%+ hits, which the display copy would overwrite", atFull.length > 0, atFull.length);
  ok("5 every endure label reads back as its own hits", !misread.length, misread.slice(0, 3).map((e) => `${e.label} vs ${e.hits}`).join("; "));
  ok("5 no endure label is overwritten on screen", !overwritten.length, overwritten.slice(0, 3).map((e) => e.result.label).join("; "));
  console.log(`note: ${endured.length} endure labels on the Sash team, ${atFull.length} of them 100%+ hits`);
}

// --- 6. what it reaches ------------------------------------------------------------------------

{
  // The deep Optimize labels a result it builds itself, with no flags on it: the base's words.
  const ev = evaluator();
  const built = { rolls: fill(16, 150), rolls_with_resist_berry: [], rolls_without_resist_berry: [], move_accuracy_factor: 1, current_hp: 140, max_hp: 140 };
  ok("6 a result with no flags keeps the base's odds", ev.koSummary(built).hits === 1);
}

// --- 7. the recorded suites replay with the rule off -------------------------------------------

for (const suite of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs", "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
  const text = readFileSync(join(here, suite), "utf8");
  ok(`7 ${suite} passes the ko_odds_items stamp`, /koOddsItemsRule:\s*testCase\?\.record\?\.rules\?\.ko_odds_items \?\? testCase\?\.rules\?\.ko_odds_items(?: \?\? evalCase\?\.record\?\.rules\?\.ko_odds_items)? \?\? 0/.test(text));
}
// The 25 Nov list it names predates the rule, so it replays with the rule off (its own comment says why).
ok("7 run-item-clause-ranking.mjs replays its named list with the rule off", /koOddsItemsRule: 0/.test(readFileSync(join(here, "run-item-clause-ranking.mjs"), "utf8")));

console.log(`${checked} checked, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
