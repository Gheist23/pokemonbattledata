// V565: what a team does about a speed war it would lose, counted the way the game plays it.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites
// pass `speedAnswersRule: 0` and none of them exercises it ON. Section 7 asserts they still do.
//
// What it pins:
//   1. the switch: absent means production;
//   2. Prankster and Gale Wings lift exactly the moves the game lifts, and nothing else;
//   3. the registry still names exactly those two Abilities as priority modifiers, so a third
//      one arriving in the data turns this red instead of being silently ignored;
//   4. the Trick Room terms: knocking out the setter outranks being slow, by construction;
//   5. on a real board, the breakdown names Sand Rush where it decides a Tailwind war, and the
//      priority Abilities appear in all three parts;
//   6. V557's competing-plan count sees a live Speed-doubling Ability (it read a Map with
//      `Object.keys` and always got 0);
//   7. the recorded suites replay with the rule off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import {
  PRIORITY_ABILITIES, SPEED_ANSWERS_RULE, TR_ANSWER_CAP, TR_ANSWERS_PER_SETTER, TR_FIRST_STEP,
  TAILWIND_PRIORITY_STEP, speedAnswersRuleOption, speedAnswersTerms, speedSummarySentence,
} from "../builder/team-speed.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));
const appData = read("data", "builder", "app-data.json");
const metaData = read("data", "builder", "meta-doubles.json");
const registry = read("data", "builder", "move-effects.json");

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const near = (a, b, tol = 0.051) => Math.abs(Number(a) - Number(b)) <= tol;

const data = new BuilderData(appData);
data.ingestMeta("Doubles", metaData);
const engine = new DamageEngine(appData);
const set = (s, f, i, a, n, b, m) => ({ species: s, form: f || s, item: i, ability: a, nature: n, bonuses: b, moves: m });

/** The regional-winning sand team: Excadrill's Sand Rush under Mega Tyranitar's Sand Stream. */
const REGIONAL = [
  set("Salamence", "Salamence-Mega", "Salamencite", "Aerilate", "Timid", [2, 0, 0, 32, 0, 32], ["Hyper Voice", "Draco Meteor", "Flamethrower", "Protect"]),
  set("Tyranitar", "Tyranitar-Mega", "Tyranitarite", "Sand Stream", "Jolly", [2, 32, 0, 0, 0, 32], ["Rock Slide", "Knock Off", "Low Kick", "Protect"]),
  set("Corviknight", "", "Psychic Seed", "Mirror Armor", "Careful", [0, 32, 0, 0, 2, 32], ["Brave Bird", "Power Trip", "Bulk Up", "Roost"]),
  set("Excadrill", "", "Focus Sash", "Sand Rush", "Adamant", [0, 32, 1, 0, 1, 32], ["Iron Head", "Protect", "Rock Slide", "High Horsepower"]),
  set("Indeedee", "", "Choice Scarf", "Psychic Surge", "Modest", [2, 0, 0, 32, 0, 32], ["Expanding Force", "Mystical Fire", "Trick", "Protect"]),
  set("Sneasler", "", "Mental Herb", "Unburden", "Adamant", [2, 32, 0, 0, 0, 32], ["Dire Claw", "Close Combat", "Coaching", "Protect"]),
];

/** Prankster Whimsicott and Gale Wings Talonflame beside two Fake Out users. */
const PRIORITY = [
  set("Kangaskhan", "Kangaskhan-Mega", "Kangaskhanite", "Scrappy", "Adamant", [2, 32, 0, 0, 0, 32], ["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]),
  set("Whimsicott", "", "Focus Sash", "Prankster", "Timid", [2, 0, 0, 32, 0, 32], ["Tailwind", "Moonblast", "Encore", "Protect"]),
  set("Incineroar", "", "Sitrus Berry", "Intimidate", "Careful", [32, 0, 0, 0, 32, 2], ["Fake Out", "Flare Blitz", "Parting Shot", "Knock Off"]),
  set("Garchomp", "", "Life Orb", "Rough Skin", "Jolly", [2, 32, 0, 0, 0, 32], ["Earthquake", "Dragon Claw", "Rock Slide", "Protect"]),
  set("Talonflame", "", "Sharp Beak", "Gale Wings", "Adamant", [2, 32, 0, 0, 0, 32], ["Brave Bird", "Flare Blitz", "Tailwind", "Protect"]),
  set("Rotom", "Rotom-Wash", "Sitrus Berry", "Levitate", "Modest", [32, 0, 0, 32, 2, 0], ["Hydro Pump", "Thunderbolt", "Will-O-Wisp", "Protect"]),
];

function evaluation(extra = {}) {
  const ev = new TeamEvaluator(data, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30 }), extra);
  ev.setMetaRecords(metaData.pokemon || []);
  return new TeamEvaluation(ev);
}

function speedOf(team, extra = {}) {
  const payload = evaluation(extra);
  return { speed: payload.evaluate(team, {}).speed || {}, payload };
}

const has = (lines, pattern) => (lines || []).some((line) => pattern.test(String(line)));

// --- 1. the switch ---------------------------------------------------------------------------
{
  ok("production is on", SPEED_ANSWERS_RULE === 1);
  ok("an absent option means production", speedAnswersRuleOption(undefined) === 1 && speedAnswersRuleOption(null) === 1);
  for (const off of [0, "0", false, "off", "no", ""]) ok(`${JSON.stringify(off)} turns it off`, speedAnswersRuleOption(off) === 0);
  for (const on of [1, "1", true, "on"]) ok(`${JSON.stringify(on)} leaves it on`, speedAnswersRuleOption(on) === 1);
}

// --- 2. which moves an Ability lifts ---------------------------------------------------------
{
  const { payload } = speedOf(PRIORITY.slice(0, 1));
  const speed = payload.speed;
  const answers = (moves, ability) => speed.priorityAnswers(moves, ability);
  ok("Prankster lifts a status move", answers(["Encore"], "Prankster").includes("Encore (Prankster)"), answers(["Encore"], "Prankster").join());
  ok("Prankster lifts Tailwind", answers(["Tailwind"], "Prankster").includes("Tailwind (Prankster)"));
  ok("Prankster does not lift an attack", answers(["Moonblast"], "Prankster").length === 0, answers(["Moonblast"], "Prankster").join());
  ok("a Prankster Trick Room is -6, not priority", answers(["Trick Room"], "Prankster").length === 0, answers(["Trick Room"], "Prankster").join());
  ok("Protect is never counted, as before", answers(["Protect"], "Prankster").length === 0);
  ok("Gale Wings lifts a Flying attack", answers(["Brave Bird"], "Gale Wings").includes("Brave Bird (Gale Wings)"));
  ok("Gale Wings lifts a Flying status move", answers(["Tailwind"], "Gale Wings").includes("Tailwind (Gale Wings)"));
  ok("Gale Wings does not lift a Fire attack", answers(["Flare Blitz"], "Gale Wings").length === 0);
  ok("without the Ability nothing is lifted", answers(["Encore", "Brave Bird", "Tailwind"], "Infiltrator").length === 0);
  ok("a move already priority keeps its plain name", answers(["Fake Out"], "Prankster").join() === "Fake Out", answers(["Fake Out"], "Prankster").join());
  // SUPPORT PRIORITY IS NOT SPEED (the owner's decision, 1 Dec 2026). The old list counted all
  // of these; the new one keeps only the moves that act on an opponent.
  const support = ["Fake Out", "Helping Hand", "Detect", "Wide Guard", "Quick Guard", "Rage Powder", "Protect", "Sucker Punch"];
  const old = speed.priorityMoves(support);
  ok("the old list counted support priority", ["Helping Hand", "Detect", "Wide Guard", "Quick Guard", "Rage Powder"].every((m) => old.includes(m)), old.join());
  ok("the new list keeps only what acts on an opponent", JSON.stringify(answers(support, "")) === JSON.stringify(["Fake Out", "Sucker Punch"]), answers(support, "").join());
  ok("Prankster cannot bring support back", JSON.stringify(answers(["Follow Me", "Ally Switch", "Helping Hand", "Encore"], "Prankster")) === JSON.stringify(["Encore (Prankster)"]),
    answers(["Follow Me", "Ally Switch", "Helping Hand", "Encore"], "Prankster").join());
  ok("Follow Me does not arrive through the table (record says 0, it never counted)", answers(["Follow Me"], "").length === 0);
}

// --- 3. the registry names exactly these Abilities ---------------------------------------------
{
  const modifiers = Object.entries(registry.abilities || {})
    .filter(([, ops]) => (ops || []).some((op) => op?.op === "priority_modifier"))
    .map(([key]) => key).sort();
  ok("the registry's priority modifiers are the two this rule reads", JSON.stringify(modifiers) === JSON.stringify(Object.keys(PRIORITY_ABILITIES).sort()),
    `${modifiers.join(", ")} vs ${Object.keys(PRIORITY_ABILITIES).sort().join(", ")}`);
}

// --- 4. the Trick Room terms ------------------------------------------------------------------
{
  const four = ["A", "B", "C", "D"];
  const none = speedAnswersTerms({ trAnswers: [0, 0, 0, 0], trickUsers: four, slowFlags: [false, false], priorityFlags: [false, false] });
  ok("no answer, no term", none.setterTerm === 0 && none.firstTerm === 0);
  const all = speedAnswersTerms({ trAnswers: [2, 2, 2, 2], trickUsers: four, slowFlags: [], priorityFlags: [] });
  ok("every setter answered twice is the whole cap", near(all.setterTerm, TR_ANSWER_CAP), String(all.setterTerm));
  const many = speedAnswersTerms({ trAnswers: [6, 0, 0, 0], trickUsers: four, slowFlags: [], priorityFlags: [] });
  ok("six answers to ONE setter cover a quarter, not the cap", near(many.setterTerm, TR_ANSWER_CAP / 4), String(many.setterTerm));
  const half = speedAnswersTerms({ trAnswers: [1, 0, 0, 0], trickUsers: four, slowFlags: [], priorityFlags: [] });
  ok(`one answer is half a setter (${TR_ANSWERS_PER_SETTER} needed)`, near(half.setterTerm, TR_ANSWER_CAP / 8), String(half.setterTerm));
  const slowSix = speedAnswersTerms({ trAnswers: [0, 0, 0, 0], trickUsers: four, slowFlags: Array(6).fill(true), priorityFlags: Array(6).fill(false) });
  ok("a whole slow six is worth half of answering every setter", near(slowSix.firstTerm, 6 * TR_FIRST_STEP) && slowSix.firstTerm * 2 === all.setterTerm, `${slowSix.firstTerm} vs ${all.setterTerm}`);
  ok("covering ONE setter outranks one slow member", (TR_ANSWER_CAP / four.length) > TR_FIRST_STEP);
  const mixed = speedAnswersTerms({ trAnswers: [], trickUsers: [], slowFlags: [true, false, true, false], priorityFlags: [true, true, false, false] });
  ok("slow or priority is counted once a member", mixed.first === 3 && mixed.slow === 2 && mixed.viaPriority === 1, JSON.stringify(mixed));
  ok("no setters in the meta, no setter term and no setter line", mixed.setterTerm === 0 && !has(mixed.lines, /setter/));
}

// --- 5. a real board ---------------------------------------------------------------------------
{
  const on = speedOf(REGIONAL).speed;
  const off = speedOf(REGIONAL, { speedAnswersRule: 0 }).speed;
  ok("Opposing Speed Control names Sand Rush on Excadrill's line",
    has(on.tailwind_lines, /^Excadrill: Sand Rush 2× Speed in Sand: SPE 280 · .*outspeeds into opposing Tailwind: \d+\/30/), (on.tailwind_lines || []).join(" | "));
  ok("and carries the setter that turns it on",
    has(on.tailwind_lines, /^Against an opposing Tailwind -- Excadrill: Sand Rush reaches 2× Speed in Sand with Mega Tyranitar's Sand Stream/));
  ok("Standard Speed says which Ability doubled the 280",
    has(on.standard_lines, /^Excadrill: SPE 280 \(Sand Rush 2× in Sand\) · outspeeds/), (on.standard_lines || []).join(" | "));
  ok("with the rule off neither line says so", !has(off.tailwind_lines, /Sand Rush 2× Speed/) && !has(off.standard_lines, /\(Sand Rush/));
  ok("the Trick Room part opens with the setters, one by one",
    has(on.trick_lines, /^Trick Room moves last, so a knockout on its setter lands before it goes up\. The meta's \d+ setters?: /), (on.trick_lines || [])[0]);
  ok("the Speed Abilities did not move this team's Standard Speed", near(on.standard, off.standard), `${on.standard} / ${off.standard}`);
  // The summary line said "Standard Speed uses raw Speed only, no priority moves" over a number
  // that adds both, and "N Trick Room users" for the META's setters.
  ok("the summary says what Standard Speed really adds", String(on.summary).startsWith(speedSummarySentence(30, (on.trick_users || []).length)),
    String(on.summary));
  ok("and no longer claims raw Speed only", !/raw Speed only/.test(String(on.summary)) && /of them run/.test(String(on.summary)));
  ok("rule off: the old sentence, which every recording carries", /Standard Speed uses raw Speed only, no priority moves\./.test(String(off.summary)));
  ok("one setter reads in the singular", /1 of them runs Trick Room/.test(speedSummarySentence(30, 1)));

  const pOn = speedOf(PRIORITY).speed;
  const pOff = speedOf(PRIORITY, { speedAnswersRule: 0 }).speed;
  ok("Standard Speed's priority line names the lifted moves",
    has(pOn.standard_lines, /Whimsicott: Encore \(Prankster\), Tailwind \(Prankster\)/) && has(pOn.standard_lines, /Talonflame: Brave Bird \(Gale Wings\), Tailwind \(Gale Wings\)/), (pOn.standard_lines || []).join(" | "));
  ok("Opposing Speed Control counts four members that move first",
    has(pOn.tailwind_lines, new RegExp(`^Priority moves first into an opposing Tailwind: .* · worth ${(4 * TAILWIND_PRIORITY_STEP).toFixed(1)} here\\.$`)), (pOn.tailwind_lines || [])[0]);
  ok("the Trick Room part says priority still moves first",
    has(pOn.trick_lines, /^Talonflame: .*priority still moves first: Brave Bird \(Gale Wings\)/));
  ok("and counts them among who moves first under the Room",
    has(pOn.trick_lines, /^Moves first under an opposing Trick Room: \d+ slow members?, 3 more with priority/), (pOn.trick_lines || []).join(" | "));
  ok("rule off: no Ability lifts anything", !has(pOff.standard_lines, /\(Prankster\)|\(Gale Wings\)/));
  ok("priority Abilities raise Opposing Speed Control", pOn.opposing_tailwind > pOff.opposing_tailwind, `${pOn.opposing_tailwind} / ${pOff.opposing_tailwind}`);
  ok("and Standard Speed", pOn.standard > pOff.standard, `${pOn.standard} / ${pOff.standard}`);

  // Support priority: the six the owner's decision is about, in miniature.
  const SUPPORT = [
    set("Indeedee", "Indeedee-F", "Psychic Seed", "Psychic Surge", "Bold", [32, 0, 32, 0, 2, 0], ["Helping Hand", "Follow Me", "Psychic", "Protect"]),
    set("Amoonguss", "", "Rocky Helmet", "Regenerator", "Relaxed", [32, 0, 32, 0, 2, 0], ["Rage Powder", "Spore", "Pollen Puff", "Protect"]),
    set("Garchomp", "", "Life Orb", "Rough Skin", "Jolly", [2, 32, 0, 0, 0, 32], ["Earthquake", "Dragon Claw", "Rock Slide", "Detect"]),
    set("Incineroar", "", "Sitrus Berry", "Intimidate", "Careful", [32, 0, 0, 0, 32, 2], ["Fake Out", "Flare Blitz", "Parting Shot", "Knock Off"]),
    set("Rotom", "Rotom-Wash", "Sitrus Berry", "Levitate", "Modest", [32, 0, 0, 32, 2, 0], ["Hydro Pump", "Thunderbolt", "Will-O-Wisp", "Protect"]),
    set("Gholdengo", "", "Choice Specs", "Good as Gold", "Modest", [2, 0, 0, 32, 0, 32], ["Make It Rain", "Shadow Ball", "Nasty Plot", "Protect"]),
  ];
  const sOn = speedOf(SUPPORT).speed;
  const sOff = speedOf(SUPPORT, { speedAnswersRule: 0 }).speed;
  const pressure = (speed) => (speed.standard_lines || []).filter((line) => String(line).startsWith("Priority pressure: "));
  ok("rule off: Helping Hand, Rage Powder and Detect were priority pressure",
    /Helping Hand/.test(pressure(sOff).join()) && /Rage Powder/.test(pressure(sOff).join()) && /Detect/.test(pressure(sOff).join()), pressure(sOff).join());
  ok("rule on: only the Fake Out is", JSON.stringify(pressure(sOn)) === JSON.stringify(["Priority pressure: Incineroar: Fake Out"]), pressure(sOn).join());
  ok("and no part of the breakdown calls them priority",
    !["standard_lines", "tailwind_lines", "trick_lines"].some((k) => (sOn[k] || []).some((line) => /Helping Hand|Rage Powder|Detect/.test(String(line)))));
  ok("support priority no longer pays into Speed", sOn.standard < sOff.standard && sOn.score < sOff.score, `${sOn.score} / ${sOff.score}`);
}

// --- 6. V557 sees a live doubler ------------------------------------------------------------------
{
  // One Trick Room setter on a team whose Sand Rush is live: the doubler is a competing plan, so
  // the Room's own credit is partly withheld. Before the fix `Object.keys(map)` read 0 and the
  // note never appeared for a doubler alone.
  const team = [
    set("Farigiraf", "", "Sitrus Berry", "Armor Tail", "Quiet", [32, 0, 2, 32, 0, 0], ["Trick Room", "Hyper Voice", "Psychic", "Protect"]),
    set("Tyranitar", "Tyranitar-Mega", "Tyranitarite", "Sand Stream", "Jolly", [2, 32, 0, 0, 0, 32], ["Rock Slide", "Knock Off", "Low Kick", "Protect"]),
    set("Excadrill", "", "Focus Sash", "Sand Rush", "Adamant", [0, 32, 1, 0, 1, 32], ["Iron Head", "Protect", "Rock Slide", "High Horsepower"]),
    set("Ursaluna", "", "Flame Orb", "Guts", "Brave", [32, 32, 2, 0, 0, 0], ["Facade", "Headlong Rush", "Protect", "Earthquake"]),
    set("Torkoal", "", "Charcoal", "White Smoke", "Quiet", [32, 0, 2, 32, 0, 0], ["Eruption", "Heat Wave", "Earth Power", "Protect"]),
    set("Sneasler", "", "White Herb", "Unburden", "Adamant", [2, 32, 0, 0, 0, 32], ["Close Combat", "Dire Claw", "Protect", "Fake Out"]),
  ];
  const { speed } = speedOf(team);
  const plan = speed.room_plan || {};
  // Supported, one setter, and NOT a Trick Room archetype (that path replaces the lines), with
  // no Tailwind and no Speed-lowering move: the doubler is the only competing piece.
  if (plan.supported && plan.setters === 1 && speed.archetype_speed_mode_v465 !== "trick_room") {
    ok("a live Sand Rush counts as a competing speed plan",
      has(speed.trick_lines, /^Trick Room shares this team with 1 way of making it FAST instead, so 25% of the credit/), (speed.trick_lines || []).slice(0, 3).join(" | "));
  } else {
    ok("the board for the V557 doubler check still has one supported setter", false, JSON.stringify(plan));
  }
}

// --- 7. the recorded suites replay the world they were recorded in ---------------------------------
{
  for (const name of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-trick-room-speed.mjs", "run-score-composition.mjs"]) {
    const source = readFileSync(join(here, name), "utf8");
    ok(`${name} replays each recording under its own speed_answers stamp, off when unstamped`,
      /speedAnswersRule: testCase\?\.record\?\.rules\?\.speed_answers \?\? testCase\?\.rules\?\.speed_answers \?\? 0[,} ]/.test(source));
  }
}

console.log(`${checked} checked, ${failures.length} failed`);
for (const line of failures) console.log(`  FAIL ${line}`);
process.exit(failures.length ? 1 : 0);
