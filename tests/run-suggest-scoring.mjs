// Suggestion scoring (builder/team-suggest.js, the port of the app's suggestion_scoring_v511)
// and the breakdown it feeds (builder/suggest-view.js).
//
//   node tests/run-suggest-scoring.mjs            everything (the measured run takes a few minutes)
//   node tests/run-suggest-scoring.mjs --quick    the arithmetic, the switch and the views only
//
// The complaint this answers, in the owner's words: on a Trick Room team the Suggestions list
// was "every Pokemon with Trick Room". One number started it - `archetypeSpeedControlFit` paid a
// Trick Room carrier a flat +22 on a Trick Room team however many setters the team already had,
// while the Tailwind branch four lines above it damps to +4 once the team has one.
//
// Version 3 answers the owner's second report ("the suggestions still show just Trick Room
// users"). Damping that number was not enough, because the archetype pays for the same move
// twice: its requirement list *is* the speed plan ("Trick Room setters, at least 2, critical"),
// so `v429`'s coverage layer paid a carrier +14.75 more, undamped - more than the damped speed
// plan itself - and every carrier got the identical number, so the list was carriers ranked by
// nothing at all.
//
// What is checked here, and why it is not in tests/run-suggest-vectors.mjs (which replays the
// app's own recorded answers and so can only check what was recorded):
//
//   1. the rule's own arithmetic - the damping table, the coverage correction, the speed
//      direction, the double payment, the verdicts and the sentences they are said in -
//      against the numbers the app's module states, so the two implementations are read off
//      the same spec;
//   2. the switch: production is version 3, an unstamped recording replays with the rule off,
//      and "off"/"0"/"false"/"no"/"none" switch it off;
//   3. the scope: an Auto Build calculation is never re-scored, which is what keeps
//      run-autobuild-vectors replaying against its recording;
//   4. the ratio the complaint was really about: the archetype can pay at most 22 points, the
//      calcs 68, so the archetype is one term among several rather than the whole ranking;
//   5. the measurement, on the site's own meta data, on three real teams: the one the first
//      report was about (Indeedee-F / Hatterene / Incineroar / Gholdengo, one open slot), the
//      owner's own six slots full (three setters, so every suggestion is a swap), and a Trick
//      Room team one setter short, which is the shape the fault really lived in;
//   6. the breakdown the owner called hard to read: the three views each say what they measure
//      and in what unit, the numbers that moved stand out, a trade is never coloured as a win,
//      and one row shows at most one sprite.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const quick = process.argv.includes("--quick");

let checked = 0;
const failures = [];
const notes = [];
function ok(label, condition, detail = "") {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
}
function eq(label, got, want) {
  checked += 1;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) failures.push(`${label}\n     got  ${a}\n     want ${b}`);
}
const near = (label, got, want, tolerance = 1e-9) => ok(label, Math.abs(Number(got) - Number(want)) <= tolerance, `${got} vs ${want}`);

const suggest = await import("../builder/team-suggest.js");
// V549: the shown list is shaped by V517, and one assertion below is about the SHOWN list.
const { SUGGESTION_DIVERSITY } = await import("../builder/suggest-diversity.js");
const TERRAIN_ROLES = ["electric terrain", "grassy terrain", "psychic terrain", "misty terrain"];
const WEATHER_ROLES = ["rain weather", "sun weather", "sand weather", "snow weather"];
const {
  SUGGESTION_SCORING, VERDICT_VALUE, archetypeMoveDoublePayment, coverageAdjustment,
  dampedSpeedPlan, directedSpeedFit, hitsFromLabel, ruleTable, speedPlanRequirement,
  suggestionScoringOption, r1, teamGapThreats, trickRoomReward, verdictFor, verdictLine, verdictSentence,
} = suggest;

// ---------------------------------------------------------------- 1. the arithmetic

// The whole complaint, as arithmetic: another setter is never worth more than the first, and
// once the plan runs the move buys nothing at all - a carrier and a non-carrier start level.
eq("a Trick Room carrier is worth less once the plan runs", [0, 1, 2, 5].map((n) => trickRoomReward(n)), [22, 10, 0, 0]);

// A stamp selects behaviour, not just on or off: every version the app has shipped stays
// available here, so a recording replays exactly as the build that made it scored.
eq("version 2 is still scored the way version 2 scored", [0, 1, 2, 5].map((n) => trickRoomReward(n, 2)), [22, 12, 2, 2]);
eq("and version 3 the way version 3 does", [0, 1, 2, 5].map((n) => trickRoomReward(n, 3)), [22, 10, 0, 0]);
eq("left out, production's table", ruleTable(undefined), ruleTable(SUGGESTION_SCORING));
eq("a recording from a build ahead of this one replays on the newest weights", ruleTable(99), ruleTable(SUGGESTION_SCORING));
ok("and the reason line is the one that version said",
  dampedSpeedPlan({ adjustment: 22, reason: "x", has_trick_room: true }, "trick room", 2, 2)[1].includes("adds little")
  && dampedSpeedPlan({ adjustment: 22, reason: "x", has_trick_room: true }, "trick room", 2, 3)[1].includes("adds nothing"));

// `archetypeSpeedControlFit` is not exported; the rule reads its answer, so the shapes it can
// produce are written out here exactly as that function returns them.
const fitFor = (adjustment, reason, extra = {}) => ({ conflict: false, adjustment, reason, has_trick_room: true, has_tailwind: false, ...extra });
for (const [setters, expected] of [[0, 22], [1, 10], [2, 0], [3, 0]]) {
  const [adjustment, reason] = dampedSpeedPlan(fitFor(22, "Trick Room reinforces the team's primary speed plan."), "trick room", setters);
  near(`the damping matches the Tailwind branch at ${setters} setter(s)`, adjustment, expected);
  ok(`the reason is said at ${setters} setter(s)`, Boolean(reason));
}
ok("the reason changes its tune once the plan is covered",
  dampedSpeedPlan(fitFor(22, "x"), "trick room", 2)[1].includes("already sets Trick Room"));
ok("at one setter it says the plan becomes reliable",
  dampedSpeedPlan(fitFor(22, "x"), "trick room", 1)[1] === "A second Trick Room setter makes the speed plan reliable.");

// --------------------------------------------- 1b. the same move, charged once
//
// The archetype's requirement list *is* the speed plan: one of the requirements `v429` scores
// a candidate against is "Trick Room setters, at least 2, critical". Version 2 damped
// `archetypeSpeedControlFit` and stopped there, so a carrier still collected v429's reward for
// the same move - undamped, and more than the damped speed plan itself.
{
  const minimum = (label, current, target, critical = false) => ({
    label, current, target, display: `${current}/${target}`, met: current >= target, critical,
  });
  const requirements = (setters, protect = 3) => [
    minimum("Trick Room setters", setters, 2, true), minimum("Slow attackers", 4, 3),
    minimum("Protect users", protect, 4), minimum("Spread attackers", 1, 1), minimum("Priority users", 1, 1),
  ];
  const ratio = (req) => (Number(req.target) > 0 ? Math.max(0, Math.min(1, Number(req.current) / Number(req.target))) : (req.met ? 1 : 0));

  // one setter -> two: the critical requirement goes 0.5 -> 1.0 and weighs 2.4 of the 6.4
  // total, so 0.5 * 2.4 / 6.4 * 52 = 9.75, plus v429's flat 5 for a critical requirement met.
  near("the coverage arithmetic is v429's own", coverageAdjustment(requirements(1), requirements(2), ratio), 14.75, 1e-9);
  near("holding it withholds exactly that", coverageAdjustment(requirements(1), requirements(2), ratio, "trick room setters"), 0, 1e-9);
  near("and nothing else it brought", coverageAdjustment(requirements(1), requirements(2, 4), ratio, "trick room setters"), (0.25 / 6.4) * 52, 1e-9);
  near("the archetype move is not charged for twice", archetypeMoveDoublePayment(requirements(1), requirements(2), ratio, "trick room"), -14.75, 1e-9);
  ok("which was more than the damped speed plan pays at one setter", 14.75 > trickRoomReward(1));
  // Version 2 left that payment in place, so a recording stamped 2 still gets it.
  eq("a version 2 replay keeps the payment version 2 made", archetypeMoveDoublePayment(requirements(1), requirements(2), ratio, "trick room", 2), 0);
  near("and a version 3 replay withholds it", archetypeMoveDoublePayment(requirements(1), requirements(2), ratio, "trick room", 3), -14.75, 1e-9);
  // Only the reward is withheld: swapping away a setter the plan needs is a real cost.
  near("a worsening stands", coverageAdjustment(requirements(2), requirements(1), ratio, "trick room setters"),
    coverageAdjustment(requirements(2), requirements(1), ratio), 1e-9);
  ok("and it really is a penalty", coverageAdjustment(requirements(2), requirements(1), ratio) < 0);
  eq("nothing is taken from a team whose plan already runs", archetypeMoveDoublePayment(requirements(2), requirements(3), ratio, "trick room"), 0);
  eq("an archetype whose requirements are not one move is untouched", speedPlanRequirement("balanced"), "");
  eq("and so is its coverage", archetypeMoveDoublePayment(requirements(1), requirements(2), ratio, "balanced"), 0);
  eq("Tailwind has the identical shape, so it gets the identical treatment", speedPlanRequirement("tailwind"), "tailwind setters");
}

// A conflict penalty is a refusal: refusing Trick Room on a fast team was always right.
near("a Trick Room conflict on a fast team is never damped",
  dampedSpeedPlan(fitFor(-54, "conflict", { conflict: true }), "hyper offense", 2)[0], -54);
near("an isolated Tailwind on a room plan is never damped",
  dampedSpeedPlan(fitFor(-28, "conflict", { conflict: true, has_trick_room: false, has_tailwind: true }), "trick room", 2)[0], -28);
for (const archetype of ["trick room", "tailwind", "balanced", "hyper offense"]) {
  const fit = fitFor(7, "flexible", { has_trick_room: false });
  const [adjustment, reason] = dampedSpeedPlan(fit, archetype, 2);
  near(`a candidate with no Trick Room is untouched (${archetype})`, adjustment, 7);
  eq(`its reason is untouched (${archetype})`, reason, "flexible");
}

// Speed fit points the way the team's plan points.
ok("a Trick Room team wants the slow one", directedSpeedFit({ speed: 30 }, "trick room", 2) > directedSpeedFit({ speed: 200 }, "trick room", 2));
ok("every other plan wants the fast one", directedSpeedFit({ speed: 200 }, "balanced", 0) > directedSpeedFit({ speed: 30 }, "balanced", 0));
near("a non-room team gets the original formula", directedSpeedFit({ speed: 200 }, "balanced", 0), 35 + Math.min(30, 200 / 5));
{
  // +22 for the archetype and +24 again for being "speed control" was the same move paid twice.
  const carrier = { speed: 40, speed_control: true, moves: ["Trick Room", "Psychic"] };
  const tailwinder = { speed: 40, speed_control: true, moves: ["Tailwind", "Moonblast"] };
  const covered = directedSpeedFit(carrier, "trick room", 2);
  const first = directedSpeedFit(carrier, "trick room", 0);
  ok("the second credit is only withdrawn once the plan runs", covered < first);
  near("and it is withdrawn by exactly the credit", covered, first - 24 + 8);
  near("a Pokemon whose speed control is not the archetype move keeps it",
    directedSpeedFit(tailwinder, "trick room", 2), directedSpeedFit(tailwinder, "trick room", 0));
}

// The verdicts, read off the Team Evaluation's own labels.
eq("hits are read off the Team Evaluation's labels",
  ["OHKO", "Guaranteed OHKO", "2HKO", "possible 3HKO", "No reliable KO", ""].map(hitsFromLabel), [1, 1, 2, 3, 99, 99]);
eq("a verdict is the app's real-answer rule, graded", [
  verdictFor(1, 1, false, true), verdictFor(1, 3, false, false), verdictFor(2, 2, true, false),
  verdictFor(2, 2, false, true), verdictFor(3, 5, false, false), verdictFor(3, 2, false, false), verdictFor(4, 4, false, false),
], ["loses", "beats", "beats", "trades", "walls", "loses", "trades"]);
eq("the verdicts are valued in that order", Object.entries(VERDICT_VALUE).sort((a, b) => b[1] - a[1]).map(([k]) => k),
  ["beats", "walls", "chips", "trades", "loses"]);
{
  const text = verdictSentence("Rillaboom", "beats", 1, 4, false, false);
  ok("the verdict is said in words before any number", text.startsWith("Beats Rillaboom"), text);
  ok("and the hits are said in words too", text.includes("one hit") && text.includes("4 hits"), text);
  ok("move order is only mentioned where it decides the exchange", !text.includes("moves second"), text);
  ok("where it does decide it, it is said", verdictSentence("Rillaboom", "trades", 2, 2, false, true).includes("moves second"));
  eq("a Pokemon removed before it acts is said plainly",
    verdictSentence("Rillaboom", "loses", 2, 1, false, true), "Loses to Rillaboom: it moves first and removes this in one hit.");
}
{
  const gaps = teamGapThreats([
    { name: "Answered", breakdown: [{ outgoing_label: "OHKO", incoming_label: "3HKO" }, { outgoing_label: "No reliable KO", incoming_label: "OHKO" }] },
    { name: "Unanswered", breakdown: [{ outgoing_label: "3HKO", incoming_label: "2HKO" }, { outgoing_label: "No reliable KO", incoming_label: "OHKO" }] },
    { name: "Walled", breakdown: [{ outgoing_label: "3HKO", incoming_label: "5HKO" }] },
  ]);
  eq("a threat nothing on the team answers is found from the breakdown",
    [...gaps.entries()], [["Answered", false], ["Unanswered", true], ["Walled", false]]);
}
eq("the verdict line names the counts the groups below repeat",
  verdictLine({ threats_measured_v511: 8, gaps_filled_v511: 2, removed_first_v511: 1, threat_answers_v511: [{ verdict: "beats" }, { verdict: "walls" }] }),
  "Answers 2 of the team's 8 worst threats; 2 of those nothing on the team answers today; 1 of them removes it first.");
eq("an unmeasured row says nothing at all", verdictLine({}), "");

// ------------------------------------------------------------------- 2. the switch

eq("production runs version 6", SUGGESTION_SCORING, 6);
eq("left out, the rule is on at production's version", suggestionScoringOption(undefined), SUGGESTION_SCORING);
eq("a recording with no stamp replays with the rule off", suggestionScoringOption(null), 0);
for (const off of ["off", "0", "false", "no", "none", ""]) eq(`"${off}" switches it off`, suggestionScoringOption(off), 0);
eq("a version pins that version", suggestionScoringOption(3), 3);
eq("a stamp read from JSON as a string pins it too", suggestionScoringOption("3"), 3);
eq("and version 4 pins version 4", suggestionScoringOption(4), 4);
eq("and version 5 pins version 5", suggestionScoringOption(5), 5);
// Version 6 scores a swap against the team it would leave behind
// (`PROJECTED_BASIS_FROM_RULE`, asserted in run-swap-basis.mjs).
eq("and version 6 pins version 6", suggestionScoringOption(6), 6);

// ------------------------------- 3. V512: a swap is scored against what it replaces
//
// `outgoing_value_v512.py`. On the owner's six slots the list said "remove Indeedee-F" on 13 of
// the 14 shown rows, because nothing in the ranking could see that Indeedee-F is the team's only
// Follow Me and its only Psychic Terrain while Mega Malamar's Trick Room is one of four. Every
// number below is derived by hand from the same two tables the app derives them from, so the two
// implementations are read off one spec rather than off each other.

{
  const {
    UNPRICED_REQUIREMENT_LABELS, buildCensus, freeSwapTarget,
    outgoingRoleCost, pricedRolesFor, roleSentence, roleTokens, rolePhrase, skippedRoles, outgoingVerdictLine,
  } = suggest;
  const profile = (utility = [], terrain = [], weather = [], name = "", pokemon = "", moves = []) => (
    { utility: new Set(utility), terrain_set: new Set(terrain), weather_set: new Set(weather), name, pokemon, moves });
  // The owner's six, with the groups read off _SIMPLE_UTILITY_GROUPS_V187 and the terrain off
  // _SIMPLE_TERRAIN_SETTERS_V187 (which folds the Ability in, so Psychic Surge counts).
  const OWNER = [
    profile(["Speed Control"], [], [], "Malamar-Mega", "Malamar", ["Superpower", "Protect", "Knock Off", "Trick Room"]),
    profile(["Redirection", "Damage Support", "Speed Control"], ["psychic"], [], "Indeedee-F", "Indeedee", ["Follow Me", "Trick Room", "Helping Hand", "Psychic"]),
    profile(["Speed Control"], [], [], "Milotic", "Milotic", ["Protect", "Scald", "Ice Beam", "Icy Wind"]),
    profile([], [], [], "Sylveon", "Sylveon", ["Hyper Voice", "Hyper Beam", "Quick Attack", "Detect"]),
    profile(["Damage Support", "Speed Control"], [], [], "Farigiraf", "Farigiraf", ["Trick Room", "Helping Hand", "Psychic", "Thunderbolt"]),
    profile(["Fake Out", "Pivoting"], ["grassy"], [], "Rillaboom", "Rillaboom", ["Grassy Glide", "Fake Out", "Wood Hammer", "U-turn"]),
  ];
  const LABELS = OWNER.map((p) => p.name);
  // The Trick Room requirement list, exactly as `_v403_archetype_requirements` builds it.
  const TR_REQUIREMENTS = [
    { label: "Trick Room setters", current: 3, target: 2, critical: true },
    { label: "Slow attackers", current: 6, target: 3 },
    { label: "Protect users", current: 3, target: 4 },
    { label: "Spread attackers", current: 2, target: 1 },
    { label: "Priority users", current: 2, target: 1 },
  ];
  const census = buildCensus(OWNER, "trick room", TR_REQUIREMENTS);

  // ---- the census -----------------------------------------------------------------
  eq("the reopened roles are the six the team covers and the archetype does not price",
    census.roles, ["Damage Support", "Fake Out", "Pivoting", "Redirection", "grassy terrain", "psychic terrain"]);
  eq("Speed Control is never reopened - v511's own speed terms price it three times over",
    census.roles.includes("Speed Control"), false);
  eq("and who provides each of them is an index list, never a name",
    census.providers, { "Damage Support": [1, 4], "Fake Out": [5], Pivoting: [5], Redirection: [1], "grassy terrain": [5], "psychic terrain": [1] });
  near("the archetype's own requirement budget", census.plain_total, 6.4);
  near("what reopening costs on top of it (Redirection weighs 2.4)", census.reopened, 7.4);
  near("so a whole role is 52 / 13.8 points", census.denominator, 13.8);

  // ---- the term -------------------------------------------------------------------
  const cost = (slot, held = []) => outgoingRoleCost(census, slot, new Set(held));
  near("replacing Indeedee-F gives up Follow Me and Psychic Terrain", cost(1)[0], -12.811594202898551, 1e-9);
  eq("and the ledger says -12.8", r1(cost(1)[0]), -12.8);
  eq("the roles are named in table order", cost(1)[1], ["Redirection", "psychic terrain"]);
  near("replacing Rillaboom gives up Fake Out, pivoting and Grassy Terrain", cost(5)[0], -11.304347826086957, 1e-9);
  eq("and the ledger says -11.3", r1(cost(5)[0]), -11.3);
  for (const [slot, name] of [[0, "Mega Malamar"], [2, "Milotic"], [3, "Sylveon"], [4, "Farigiraf"]]) {
    eq(`${name} is the sole provider of nothing, so its slot is free`, cost(slot)[0], 0);
    eq(`and no ledger line is written for ${name}`, cost(slot)[1], []);
  }
  eq("Damage Support has two providers, so neither is charged for it",
    cost(4)[1].includes("Damage Support") || cost(1)[1].includes("Damage Support"), false);

  // ---- the refund ------------------------------------------------------------------
  eq("a candidate carrying Rage Powder keeps redirection closed", r1(cost(1, ["Redirection"])[0]), -3.8);
  eq("Indeedee-M refunds both, so its Indeedee-F row costs nothing", cost(1, ["Redirection", "psychic terrain"])[0], 0);
  near("a candidate carrying neither pays the whole term", cost(1, ["Healing"])[0], -12.811594202898551, 1e-9);

  // ---- sign, clamp, determinism ----------------------------------------------------
  ok("no input can make the term positive", [0, 1, 2, 3, 4, 5].every((slot) => cost(slot)[0] <= 0));
  {
    // Sixteen roles on one slot against a two-requirement archetype: the clamp bites.
    const rich = [profile(["Fake Out", "Redirection", "Setup Denial", "Spread Defense", "Damage Support", "Pivoting", "Healing", "Screens", "Status"],
      ["electric", "grassy", "psychic", "misty"], ["rain", "sun", "sand"], "Hog", "Hog"), profile([], [], [], "Other", "Other")];
    const tiny = buildCensus(rich, "balanced", [{ label: "Bulky members", current: 1, target: 2 }]);
    ok("a slot that provides everything clamps at the coverage span", outgoingRoleCost(tiny, 0, new Set())[0] === -30,
      String(outgoingRoleCost(tiny, 0, new Set())[0]));
  }
  {
    // The token-order parity vector: all four terrains and all four weathers, one sorted list.
    const all = [profile([], ["electric", "grassy", "misty", "psychic"], ["rain", "sand", "snow", "sun"], "A", "A"), profile([], [], [], "B", "B")];
    eq("every terrain and weather token sorts one way on both sides",
      buildCensus(all, "balanced", [{ label: "Bulky members", current: 1, target: 2 }]).roles,
      ["electric terrain", "grassy terrain", "misty terrain", "psychic terrain",
        "rain weather", "sand weather", "snow weather", "sun weather"]);
  }

  // ---- version 5: the same `lost`, charged net of the team ------------------------
  //
  // Version 4 charged `lost` flat, and that was wrong in two separable ways:
  //
  //   * A BLANKET TAX. On an ordinary balanced team where each member happens to be the sole
  //     provider of one utility it charged all six slots the same -3.88. Nothing was ranked;
  //     every swap simply got worse. Only the per-team baseline `typical` fixes this.
  //   * THE INVERSION. On a Trick Room team whose slot 5 was both the thinnest member and the
  //     only Screens user it charged slots 0/2/3/4 exactly 0.00 and slot 5 -3.77, so four
  //     better-integrated members became CHEAPER swap targets than the bad one. Only the
  //     per-slot credit `thin` fixes this.
  //
  // Every number below is the app's (tests/test_outgoing_value_v512.py), derived from the same
  // census, so the two implementations are read off one spec.
  {
    const { outgoingRoleCostV5, costForRule } = suggest;
    const v5 = (c, slot, held = []) => outgoingRoleCostV5(c, slot, new Set(held));
    const r2 = (n) => Math.round(Number(n) * 100) / 100;

    eq("the census carries the two per-slot loads", census.sole, [0, 3.4, 0, 0, 0, 3]);
    eq("... and what each slot carries at all", census.carried, [0, 4.4, 0, 0, 1, 3]);

    // A stamp selects BEHAVIOUR: version 4's recording keeps version 4's number.
    for (const version of [0, 2, 3, 4]) ok(`version ${version} is charged version 4's flat term`, costForRule(version) === suggest.outgoingRoleCost);
    for (const version of [5, 6, 99]) ok(`version ${version} is charged the netted term`, costForRule(version) === outgoingRoleCostV5);
    eq("version 4 still charges the owner's Indeedee-F 12.81", r2(costForRule(4)(census, 1, new Set())[0]), -12.81);
    eq("version 5 charges it 5.41", r2(costForRule(5)(census, 1, new Set())[0]), -5.41);

    eq("the roles it names are unchanged", v5(census, 1)[1], ["Redirection", "psychic terrain"]);
    eq("version 5 still prices the original complaint above the 2.8-point flip threshold",
      Math.abs(v5(census, 1)[0]) > 2.8, true);
    eq("and Rillaboom, well integrated, drops from 11.30 to 1.24", r2(v5(census, 5)[0]), -1.24);
    ok("version 4 could not tell the reported fault from a healthy member (ratio 1.13)",
      Math.abs(r2(cost(1)[0]) / r2(cost(5)[0])) < 1.2);
    ok("version 5 separates them by more than 4x",
      Math.abs(v5(census, 1)[0] / v5(census, 5)[0]) > 4);

    // REVERT-PROOF (the inversion): this fails if `thin` is dropped, and it fails if the weak
    // member stops being the cheapest swap target.
    const CASE_E = [
      profile(["Fake Out", "Damage Support"], [], [], "A", "A"),
      profile(["Redirection", "Fake Out"], [], [], "B", "B"),
      profile(["Healing", "Pivoting"], [], [], "C", "C"),
      profile(["Healing", "Damage Support"], [], [], "D", "D"),
      profile(["Pivoting"], [], [], "E", "E"),
      profile(["Screens"], [], [], "Weak", "Weak"),
    ];
    const caseE = buildCensus(CASE_E, "trick room", TR_REQUIREMENTS);
    const eCosts = CASE_E.map((_p, slot) => v5(caseE, slot)[0]);
    eq("the weak sole Screens user pays nothing", eCosts[5], 0);
    eq("... which is the cheapest price there is", eCosts[5], Math.max(...eCosts));
    ok("the member the team relies on still pays", eCosts[1] < -1e-9);
    eq("and pays 4.25", r2(eCosts[1]), -4.25);
    ok("nothing is clamped on a real shape", Math.min(...eCosts) > -9);
    const eV4 = CASE_E.map((_p, slot) => outgoingRoleCost(caseE, slot, new Set())[0]);
    eq("version 4 charged that weak member 3.77 - unchanged", r2(eV4[5]), -3.77);
    eq("... which made it the 2nd most expensive of six",
      [...eV4.keys()].sort((a, b) => eV4[a] - eV4[b]).indexOf(5), 1);

    // REVERT-PROOF (the blanket tax): this fails if `typical` is dropped.
    const CASE_D = ["Redirection", "Fake Out", "Healing", "Screens", "Status", "Pivoting"]
      .map((role) => profile([role], [], [], role, role));
    const BALANCED = [{ label: "Physical attackers" }, { label: "Special attackers" },
      { label: "Speed-control users", critical: true }, { label: "Utility providers" },
      { label: "Protect / positioning users" }, { label: "Bulky members" }];
    const balanced = buildCensus(CASE_D, "no setters / balanced", BALANCED);
    eq("version 4 taxed all six sole providers identically",
      CASE_D.map((_p, slot) => r2(outgoingRoleCost(balanced, slot, new Set())[0])), [-3.88, -3.88, -3.88, -3.88, -3.88, -3.88]);
    eq("version 5 charges none of them", CASE_D.map((_p, slot) => v5(balanced, slot)[0]), [0, 0, 0, 0, 0, 0]);
    const trShape = buildCensus(CASE_D, "trick room", TR_REQUIREMENTS);
    eq("on Trick Room only the critical role survives the credits",
      CASE_D.map((_p, slot) => r2(v5(trShape, slot)[0])), [-2.71, 0, 0, 0, 0, 0]);

    // REVERT-PROOF (magnitude): this fails if OUTGOING_CAP is removed or raised.
    {
      const hog = [
        profile(["Redirection", "Fake Out", "Healing", "Screens", "Status", "Pivoting",
          "Damage Support", "Spread Defense", "Setup Denial"], ["psychic"], [], "Hog", "Hog"),
        profile([], [], [], "B", "B"), profile([], [], [], "C", "C"),
      ];
      const shape = buildCensus(hog, "trick room", TR_REQUIREMENTS);
      eq("version 4 clamped this row at the coverage span of 30", outgoingRoleCost(shape, 0, new Set())[0], -30);
      eq("version 5 clamps it at 9, exactly", v5(shape, 0)[0], -9);
      const unclamped = 32 * (11.4 - shape.sole.reduce((a, b) => a + b, 0) / 3
        - (Math.max(...shape.carried) - shape.carried[0])) / shape.denominator;
      eq("unclamped the same row is 13.66, so a missing clamp shows here", r2(unclamped), 13.66);
    }

    // `net <= lost` always, so no census and no candidate can make version 5 charge more.
    {
      let worst = 0;
      let positive = 0;
      const ROLES = ["Redirection", "Fake Out", "Healing", "Screens", "Status", "Pivoting",
        "Damage Support", "Spread Defense", "Setup Denial", "Speed Control"];
      let seed = 512;
      const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
      for (let trial = 0; trial < 600; trial += 1) {
        const size = 1 + rand(6);
        const profiles = [];
        for (let i = 0; i < size; i += 1) profiles.push(profile(ROLES.filter(() => rand(3) === 0), [], [], String(i), String(i)));
        for (const [archetype, requirements] of [["trick room", TR_REQUIREMENTS], ["no setters / balanced", BALANCED]]) {
          const shape = buildCensus(profiles, archetype, requirements);
          for (let slot = 0; slot < size; slot += 1) {
            const held = new Set(ROLES.filter(() => rand(4) === 0));
            const old = outgoingRoleCost(shape, slot, held)[0];
            const now = outgoingRoleCostV5(shape, slot, held)[0];
            if (now > 1e-12) positive += 1;
            if (now < old - 1e-9) worst += 1;
          }
        }
      }
      eq("version 5 is a strict reduction of version 4 everywhere", worst, 0);
      eq("and can never be positive", positive, 0);
    }

    // A census from before version 5 must charge nothing, never `lost` at the new weight.
    {
      const legacy = { ...census };
      delete legacy.sole;
      delete legacy.carried;
      eq("a census with no per-slot loads cannot be netted", outgoingRoleCostV5(legacy, 1, new Set()), [0, []]);
    }
  }

  // ---- the skip table, over every archetype ----------------------------------------
  //
  // THE ANTI-DOUBLE-PAY GUARD. Every label `_v403_archetype_requirements` can produce must be
  // classified: either it names roles it already prices (and they are skipped) or it is listed
  // as pricing none. An unclassified label fails here rather than silently charging twice.
  {
    const ALL_LABELS = [
      "Physical attackers", "Special attackers", "Speed-control users", "Utility providers",
      "Protect / positioning users", "Bulky members", "Immediate attackers", "Spread attackers",
      "Fast attackers", "Priority users", "Positioning users", "Attackers", "Protect users",
      "Recovery / pivot users", "Mixed damage modes", "Recovery users", "Disruption users",
      "Speed / board control", "Physical damage", "Special damage", "Utility categories",
      "Trick Room setters", "Slow attackers", "Tailwind setters", "Distinct screens",
      "Screen providers", "Light Clay users", "Setup users", "Redirection / Fake Out",
      "Terrain setters", "Terrain beneficiaries", "Conflicting terrains", "Perish Song users",
      "Trapping sources", "Sustain / pivot users", "Protect / positioning", "Redirection users",
      "Rain setters", "Rain beneficiaries", "Rain ability users", "Competing weather setters",
      "Sun setters", "Sun beneficiaries", "Sun ability users",
      "Sand setters", "Sand beneficiaries", "Sand ability users",
      "Snow setters", "Snow beneficiaries", "Snow ability users",
    ];
    const classified = (label) => pricedRolesFor(label).length > 0
      || UNPRICED_REQUIREMENT_LABELS.includes(label.trim().toLowerCase());
    const unknown = ALL_LABELS.filter((label) => !classified(label));
    eq("every archetype requirement label is classified as pricing some role or none", unknown, []);
    // And the four the term must never reopen, spelled out.
    ok("a setup team does not pay twice for Redirection or Fake Out",
      ["Redirection", "Fake Out"].every((r) => skippedRoles([{ label: "Redirection / Fake Out" }]).has(r)));
    ok("a screens team does not pay twice for screens", skippedRoles([{ label: "Distinct screens" }]).has("Screens"));
    ok("a terrain team does not pay twice for its terrain",
      TERRAIN_ROLES.every((r) => skippedRoles([{ label: "Terrain setters" }]).has(r)));
    ok("a weather team does not pay twice for any weather",
      WEATHER_ROLES.every((r) => skippedRoles([{ label: "Competing weather setters" }]).has(r)));
    ok("a perish trap team does not pay twice for redirection (V494's own requirement)",
      skippedRoles([{ label: "Redirection users" }]).has("Redirection"));
  }

  // ---- the sentence the reader gets -------------------------------------------------
  eq("two roles read as one sentence naming both",
    roleSentence(cost(1)[1], "Indeedee-F", "Arcanine-Hisui", OWNER[1]),
    "Indeedee-F is the team's only Follow Me redirection and its only Psychic Terrain, and Arcanine-Hisui replaces neither.");
  eq("three or more read as a list", roleSentence(cost(5)[1], "Rillaboom", "Ursaluna", OWNER[5]),
    "Rillaboom is the only source of Fake Out, pivoting and Grassy Terrain on this team, and Ursaluna replaces none of it.");
  eq("one role reads as one clause", roleSentence(["Fake Out"], "Rillaboom", "Ursaluna", OWNER[5]),
    "Rillaboom is the team's only Fake Out, and Ursaluna does not replace it.");
  eq("nothing lost says nothing at all", roleSentence([], "Sylveon", "Ursaluna", OWNER[3]), "");
  eq("the sentence names the redirection move the Pokemon actually carries",
    rolePhrase("Redirection", profile([], [], [], "", "", ["Rage Powder"])), "Rage Powder redirection");
  eq("and never an internal token", rolePhrase("psychic terrain"), "Psychic Terrain");
  eq("the line above the ledger names the slot that starts level",
    outgoingVerdictLine(cost(1)[1], "Indeedee-F", cost(1)[0], freeSwapTarget(census, 1, LABELS)),
    "Scored against the Pokemon it replaces: Indeedee-F is the only member that does those jobs, "
    + "so this swap starts 12.8 points behind -- replacing Malamar-Mega starts level.");
  eq("and says nothing where nothing was charged", outgoingVerdictLine([], "Sylveon", 0, ""), "");

  // ---- A WEAK POKEMON MUST STILL BE REPLACEABLE -------------------------------------
  eq("four of the owner's six slots stay completely free",
    [0, 2, 3, 4].filter((slot) => cost(slot)[0] === 0).length, 4);
  {
    // Six disjoint specialists, each the sole provider of exactly one plain-weight role: the
    // term must charge them all the same, so it changes no ordering and freezes nothing.
    const roles = ["Fake Out", "Healing", "Pivoting", "Screens", "Setup Denial", "Status"];
    const six = roles.map((role, i) => profile([role], [], [], `P${i}`, `P${i}`));
    const even = buildCensus(six, "balanced", [{ label: "Bulky members", current: 1, target: 2 }]);
    const terms = six.map((_, slot) => outgoingRoleCost(even, slot, new Set())[0]);
    ok("a team of six specialists is charged evenly, so nothing is frozen",
      Math.max(...terms) - Math.min(...terms) < 1e-9, terms.join(", "));
  }
}

// ------------------------------------------------- 4. the ratio the complaint was about

{
  const answerSpan = 2 * 18;                       // ANSWER_SPAN, both ways
  const calcSpan = answerSpan + 18 + 14;           // + GAP_SPAN + VULNERABLE_SPAN
  ok("the archetype never pays more than the answers alone move", trickRoomReward(0) <= answerSpan);
  ok("one setter short it stays under what the answers alone move", trickRoomReward(1) < 18);
  eq("on a team whose plan already runs it pays nothing at all", trickRoomReward(2), 0);
  ok("and the calcs span at least twice the archetype's best case", calcSpan >= 2 * trickRoomReward(0), `${calcSpan}`);
}

// --------------------------------------------------------------------- 6. the views

// A DOM small enough to render one suggestion row into, and enough of one to see what the
// reader would see: classes, text, tag names and nesting.
class NodeBase {
  constructor() { this.childNodes = []; this.parentNode = null; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
}
class TextNode extends NodeBase {
  constructor(value) { super(); this.value = String(value); }
  get textContent() { return this.value; }
}
class El extends NodeBase {
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.attrs = {};
    this.className = "";
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = { add: () => {}, remove: () => {}, toggle: () => {} };
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  addEventListener() {}
  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.childNodes.push(child);
    }
  }
}
globalThis.Node = NodeBase;
globalThis.document = { createElement: (tag) => new El(tag), createTextNode: (value) => new TextNode(value) };

const all = (node, test) => {
  const found = [];
  const walk = (n) => {
    if (!(n instanceof El)) return;
    if (test(n)) found.push(n);
    n.childNodes.forEach(walk);
  };
  walk(node);
  return found;
};
const withClass = (node, name) => all(node, (n) => String(n.className || "").split(/\s+/).includes(name));
const sectionTitles = (node) => all(node, (n) => n.tagName === "H4").map((n) => n.textContent);

const { suggestionRow } = await import("../builder/suggest-view.js");

/** A shown row as builder/team-suggest.js `suggestionForPage` hands it to the page. */
const shownRow = (overrides = {}) => ({
  key: "Add Mega Dragonite", name: "Mega Dragonite", action: "Add Mega Dragonite", action_kind: "add", slot_index: 4, swap_target: "",
  score: 93.4, score_uncapped: 93.4, position: 61, meta_rank: 61, source: "meta",
  item: "Dragonitite", ability: "Multiscale", moves: ["Dragon Dance", "Extreme Speed", "Earthquake", "Protect"], spread_label: "Adamant",
  answers: ["Rillaboom", "Kingambit"], details: ["Improves Team Building Checks: Speed Control"], severities: {},
  candidate_entry: { pokemon: "Dragonite", item: "Dragonitite", form: "Mega Dragonite", ability: "Multiscale", moves: [] },
  spread: { nature_name: "Adamant", bonuses: [32, 32, 0, 0, 2, 0] }, form: "Mega Dragonite",
  components: { synergy: { current: 60, projected: 64, delta: 4 }, offense: { current: 50, projected: 58, delta: 8 } },
  checks: [], archetype_changes: { archetype: "trick room", gained: [], lost: [] }, answer_calcs: [],
  verdict_line: "Answers 2 of the team's 8 worst threats; 1 of those nothing on the team answers today; 1 of them removes it first.",
  threats_measured: 8, gaps_filled: 1, removed_first: 1,
  threat_answers: [
    { threat: "Rillaboom", verdict: "beats", out_hits: 1, in_hits: 4, ours_first: true, theirs_first: false, fills_a_gap: true, sentence: "Beats Rillaboom: removes it in one hit, and takes 4 hits to be removed." },
    { threat: "Kingambit", verdict: "walls", out_hits: 3, in_hits: 6, ours_first: false, theirs_first: false, fills_a_gap: false, sentence: "Walls Kingambit: it needs 6 hits to remove this, which removes it in 3 hits." },
  ],
  threat_verdicts: [
    { threat: "Rillaboom", verdict: "beats", out_hits: 1, in_hits: 4, ours_first: true, theirs_first: false, fills_a_gap: true, sentence: "Beats Rillaboom." },
    { threat: "Kingambit", verdict: "walls", out_hits: 3, in_hits: 6, ours_first: false, theirs_first: false, fills_a_gap: false, sentence: "Walls Kingambit." },
    { threat: "Incineroar", verdict: "trades", out_hits: 2, in_hits: 2, ours_first: false, theirs_first: false, fills_a_gap: false, sentence: "Even with Incineroar.", type_chart_says_good: true },
    { threat: "Arcanine-Hisui", verdict: "loses", out_hits: 2, in_hits: 1, ours_first: false, theirs_first: true, fills_a_gap: true, sentence: "Loses to Arcanine-Hisui.", type_chart_says_good: true },
  ],
  type_matchup_only: [
    { threat: "Arcanine-Hisui", verdict: "loses", out_hits: 2, in_hits: 1, ours_first: false, theirs_first: true, type_chart_says_good: true },
  ],
  ledger: [
    { key: "team", label: "Team fit (projected scores, checks, meta rank)", value: 78.2 },
    { key: "speed_plan_v511", label: "Fits the speed plan", delta: -20, raw: -20, detail: "The team already sets Trick Room, so another setter adds little to the speed plan; what it does against the threats decides this." },
    { key: "answers_v511", label: "Answers the team's threats", delta: 11.4, raw: 11.4, detail: "Beats or walls 2 of the 8 worst threats, weighted by how bad each one is." },
    { key: "vulnerable_v511", label: "Survives the same threats", delta: -3.1, raw: -3.1, detail: "1 of them removes it first." },
  ],
  projected: {
    member: "Dragonite-Mega", item_changed: "", critical: { before: 9, after: 7 },
    scores: { before: { synergy: 60, offense: 50, defense: 55, speed: 40 }, after: { synergy: 64, offense: 58, defense: 55, speed: 42 } },
    lowered: [{ threat: "Rillaboom", before: 88, after: 61 }, { threat: "Kingambit", before: 78, after: 52 }],
    raised: [{ threat: "Milotic", before: 40, after: 56 }],
    answers: [],
  },
  ...overrides,
});

const helpers = { spriteFor: () => "/sprite.png", onUse: () => {}, ui: { open: new Set(), all: new Set() }, name: (v) => v, text: (v) => v };
const rendered = suggestionRow(shownRow(), helpers, { checking: false, rows: [] });
const titles = sectionTitles(rendered);

ok("the breakdown leads with what it does", titles[0] === "What it does", titles.join(" | "));
ok("view 1 says the true count, not a cap",
  titles.includes("Answers in the full Team Evaluation (2 of the 8 worst threats)"), titles.join(" | "));
ok("view 2 is there under the name the owner used", titles.includes("Threat scores after adding it"), titles.join(" | "));
ok("view 3 is there under the name the owner used", titles.includes("Type matchup only"), titles.join(" | "));
ok("and the score ledger is still last", titles.at(-1) === "How the score is built", titles.join(" | "));

const text = rendered.textContent;
ok("view 1 says what it measures and in what unit",
  /played out both ways with the same calcs the Team Evaluation runs/.test(text) && /hits needed to remove/.test(text), "");
ok("view 2 says what a threat score is and which way is better",
  /out of 100, and lower is better/.test(text), "");
ok("view 3 says the type chart and the calc disagree", /The type chart says this Pokémon is good into these, and the calc disagrees/.test(text));
ok("view 2 splits lowered from raised, each with its own count",
  /Threat scores it lowers — better \(2\)/.test(text) && /Threat scores it raises — worse \(1\)/.test(text), "");
ok("view 2 gives a net figure over everything that moved",
  /Across every threat that moved/.test(text) && text.includes("−37.0"), text.match(/Across every threat that moved[^.]*\./)?.[0] || "");
ok("a threat that stops being critical says so in words", /no longer critical/.test(text));
ok("view 1 marks a threat nothing on the team answers", /Team has no answer/.test(text));
ok("view 3 gives the one clause that explains the disagreement",
  /Arcanine-Hisui.*the typing looks good, but the calc says it moves first and removes this in one hit/.test(text.replace(/\s+/g, " ")),
  text.replace(/\s+/g, " ").match(/Arcanine-Hisui[^.]*\./)?.[0] || "");
ok("the ledger names each calc term in the words the groups above use",
  /Answers the team's threats/.test(text) && /Survives the same threats/.test(text) && /Fits the speed plan/.test(text));
ok("the ledger says what each term measured", /Beats or walls 2 of the 8 worst threats/.test(text));

// Honesty: a trade is a trade. Only a plain win or a plain loss may carry a colour.
const verdictCards = withClass(rendered, "bd-sg-vd");
eq("every measured matchup is shown", verdictCards.length, 4); // the 2 answers, then the 2 it does not answer
const toneOf = (card) => ["good", "bad", "flat"].find((t) => String(card.className).split(/\s+/).includes(t));
const cardTone = new Map(verdictCards.map((card) => [card.textContent.match(/(Beats|Walls|Chips|Even|Loses to)\s*(\S+)/)?.[2] || "?", toneOf(card)]));
ok("a trade is not coloured as a win", [...verdictCards].every((card) => !(/Even with|Even\s/.test(card.textContent) && toneOf(card) === "good")),
  [...cardTone.entries()].map(([k, v]) => `${k}=${v}`).join(" "));
ok("a beat is marked as good and a loss as bad",
  verdictCards.some((c) => /Beats/.test(c.textContent) && toneOf(c) === "good")
  && verdictCards.some((c) => /Loses to/.test(c.textContent) && toneOf(c) === "bad"));
ok("every verdict card carries a tone class, so none is silently unstyled", verdictCards.every((c) => toneOf(c)));

// The hit counts are the numbers that moved the score, so they are the ones set in <b>.
const hitFigures = withClass(rendered, "bd-sg-vd-hits").flatMap((n) => all(n, (x) => x.tagName === "B").map((x) => x.textContent));
ok("the hit counts stand out as the figures", hitFigures.length === 2 * verdictCards.length && hitFigures.includes("1 hit") && hitFigures.includes("3 hits"), hitFigures.join(" | "));
// The engine only counts 1, 2 and 3 exactly; everything slower is one bucket, so it is not
// dressed up as a measurement ("6 hits") that nobody made.
ok("anything slower than a 3HKO is shown as a bucket, not as a count",
  hitFigures.includes("4+ hits") && !hitFigures.some((v) => /^[4-9]\d* hits$/.test(v)), hitFigures.join(" | "));

// At most one sprite per row, at any width.
eq("one row shows one sprite", all(rendered, (n) => n.tagName === "IMG" && String(n.className).includes("bd-sprite")).length, 1);

// A row from before the rule (or with it off) falls back to the earlier view rather than being
// rendered against an empty one.
{
  const old = shownRow({
    verdict_line: "", threats_measured: 0, threat_answers: [], threat_verdicts: [], type_matchup_only: [],
    answer_calcs: [{ threat: "Rillaboom", kept: false, incoming: { attacker: "Rillaboom", move: "Grassy Glide", hits: 1, label: "OHKO", percent: "100-118%" }, outgoing: null }],
    ledger: [{ key: "team", label: "Team fit (projected scores, checks, meta rank)", value: 78.2 }],
  });
  const node = suggestionRow(old, helpers, { checking: false, rows: [] });
  const oldTitles = sectionTitles(node);
  ok("an unmeasured row has no \"What it does\"", !oldTitles.includes("What it does"), oldTitles.join(" | "));
  ok("it still gets the three views by name",
    oldTitles.includes("Answers in the full Team Evaluation") && oldTitles.includes("Threat scores after adding it") && oldTitles.includes("Type matchup only"),
    oldTitles.join(" | "));
  ok("and the struck type matchups it does have are still shown", /Rillaboom/.test(node.textContent));
}

// The CSS the views need, including the 390px column.
{
  const css = readFileSync(join(root, "builder", "suggest.css"), "utf8");
  for (const name of ["bd-sg-verdict", "bd-sg-verdicts", "bd-sg-vd", "bd-sg-vd-hits", "bd-sg-vd-tag", "bd-sg-typeonly", "bd-sg-net", "bd-sg-tsg"]) {
    ok(`suggest.css styles .${name}`, css.includes(`.${name}`));
  }
  ok("the hit counts are larger than the words around them", /\.bd-sg-vd-hits b \{[^}]*font-size: 0\.86rem/.test(css));
  ok("the words around them recede", /\.bd-sg-vd-hits \{[^}]*color: var\(--muted\)/.test(css));
  ok("a neutral verdict gets the plain border, not a green one", /\.bd-sg-vd\.flat \{[^}]*border-left-color: var\(--bd-line\)/.test(css));
  const narrow = css.slice(css.lastIndexOf("@media"));
  ok("the narrow column collapses the threat lists to one column", /grid-template-columns: minmax\(0, 1fr\)/.test(narrow));
  ok("and lets the hit counts and threat rows wrap rather than overflow",
    /\.bd-sg-vd-hits \{/.test(narrow) && /\.bd-sg-threat-moves li \{[^}]*flex-wrap: wrap/.test(narrow), "");
  // Everything the views draw wraps rather than pushing the column wider.
  ok("nothing in the new views is nowrap except the short hit figures",
    !/\.bd-sg-typeonly[^{]*\{[^}]*white-space: nowrap/.test(css));
}

// ------------------------------------------------- 3 and 5: the engine and the measurement

if (quick) {
  notes.push("--quick: the Auto Build scope check and the measured Trick Room run were skipped.");
} else {
  const { DamageEngine, compact } = await import("../builder/engine.js");
  const { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } = await import("../builder/team-eval.js");
  const { TeamEvaluation } = await import("../builder/team-payload.js");
  const { KnownTeams } = await import("../builder/known-teams.js");
  const { makeSet } = await import("../builder/common.js");
  const { TeamSuggestions } = suggest;
  const read = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
  const appData = read("data", "builder", "app-data.json");
  const meta = read("data", "builder", "meta-doubles.json");
  const known = new KnownTeams(read("data", "builder", "known-teams.json"));
  const ranked = (meta.pokemon || []).filter((r) => Number(r.position) < 999999).length;

  // The team the first report was about: a real Trick Room team with two setters and one open slot.
  const TEAM = [
    { species: "Indeedee-F", form: "Indeedee-F", item: "Psychic Seed", ability: "Psychic Surge", nature: "Sassy", moves: ["Follow Me", "Psychic", "Helping Hand", "Trick Room"], bonuses: [32, 0, 2, 0, 32, 0] },
    { species: "Hatterene", form: "Hatterene", item: "Life Orb", ability: "Magic Bounce", nature: "Quiet", moves: ["Expanding Force", "Dazzling Gleam", "Trick Room", "Protect"], bonuses: [32, 0, 2, 32, 0, 0] },
    { species: "Incineroar", form: "Incineroar", item: "Assault Vest", ability: "Intimidate", nature: "Careful", moves: ["Fake Out", "Knock Off", "Flare Blitz", "U-turn"], bonuses: [32, 0, 2, 0, 32, 0] },
    { species: "Gholdengo", form: "Gholdengo", item: "Choice Specs", ability: "Good as Gold", nature: "Quiet", moves: ["Make It Rain", "Shadow Ball", "Power Gem", "Trick"], bonuses: [32, 0, 2, 32, 0, 0] },
  ];
  // The owner's own team when they reported it a second time: six slots full, three of them
  // carrying Trick Room, so every suggestion is a swap rather than a fill.
  const OWNER_TEAM = [
    { species: "Malamar", form: "Mega Malamar", item: "Malamarite", ability: "Contrary", nature: "Relaxed", moves: ["Superpower", "Protect", "Knock Off", "Trick Room"], bonuses: [32, 32, 2, 0, 0, 0] },
    { species: "Indeedee", form: "Indeedee Female", item: "Colbur Berry", ability: "Psychic Surge", nature: "Relaxed", moves: ["Follow Me", "Trick Room", "Helping Hand", "Psychic"], bonuses: [32, 0, 32, 0, 2, 0] },
    { species: "Milotic", form: "Milotic", item: "Leftovers", ability: "Competitive", nature: "Modest", moves: ["Protect", "Scald", "Ice Beam", "Icy Wind"], bonuses: [32, 0, 32, 0, 2, 0] },
    { species: "Sylveon", form: "Sylveon", item: "Fairy Feather", ability: "Pixilate", nature: "Modest", moves: ["Hyper Voice", "Hyper Beam", "Quick Attack", "Detect"], bonuses: [32, 0, 2, 32, 0, 0] },
    { species: "Farigiraf", form: "Farigiraf", item: "Sitrus Berry", ability: "Armor Tail", nature: "Bold", moves: ["Trick Room", "Helping Hand", "Psychic", "Thunderbolt"], bonuses: [27, 0, 20, 0, 19, 0] },
    { species: "Rillaboom", form: "Rillaboom", item: "Miracle Seed", ability: "Grassy Surge", nature: "Adamant", moves: ["Grassy Glide", "Fake Out", "Wood Hammer", "U-turn"], bonuses: [32, 32, 0, 0, 0, 2] },
  ];
  // The shape the complaint really lives in: a Trick Room team one setter short. Here the
  // archetype's own requirement ("Trick Room setters, at least 2, critical") is unmet, so
  // before version 3 the coverage layer paid every carrier +14.75 for closing it on top of
  // the damped speed plan, and the whole list was carriers tied at one number.
  const ONE_SETTER = [OWNER_TEAM[1], OWNER_TEAM[2], OWNER_TEAM[3], OWNER_TEAM[5]];
  // And the same shape with two setters, so "no regression on an open-slot team" is measured on
  // both sides of the damping table's 1 / 2+ boundary.
  const TWO_SETTERS = [OWNER_TEAM[0], OWNER_TEAM[1], OWNER_TEAM[2], OWNER_TEAM[3]];
  const sets = Array.from({ length: 6 }, (_, i) => (TEAM[i] ? makeSet(TEAM[i]) : null));

  const evaluationFor = () => {
    const ev = new TeamEvaluator(null, new DamageEngine(appData), "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }, ranked));
    ev.setMetaRecords(meta.pokemon || []);
    const evaluation = new TeamEvaluation(ev);
    evaluation.knownTeams = known;
    return evaluation;
  };

  /** The whole pool ranked as the tab ranks it, `top` deep, with or without the rule. */
  function rank(scoring, top) {
    const evaluation = evaluationFor();
    const payload = evaluation.evaluate(sets, { checkSelection: null });
    const sg = new TeamSuggestions(evaluation, { suggestionScoring: scoring });
    const teamSlots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
    const teamEntries = teamSlots.map(({ entry }) => entry);
    const activeNames = teamSlots.map(({ entry, mon }) => sg.name(mon.form_name || entry.form || entry.pokemon));
    const context = { payload, teamSlots, teamEntries, activeNames, emptySlot: teamSlots.length, selection: null, selected: sg.checks.selectedIds(null), swapTarget: "" };
    const best = new Map();
    for (const candidate of sg.candidates(payload, activeNames)) {
      const row = sg.evaluateCandidate(structuredClone(candidate), context);
      if (row && row.score > 0) best.set(compact(row.name), row);
    }
    const pool = [...best.values()].sort((a, b) => b.score - a.score || a.position - b.position || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const rows = scoring ? sg.deepRank(pool, payload, top) : pool.slice(0, top);
    // `setters` is the count the damping table is read at, taken off the team rather than
    // assumed, so the withdrawal the assertions below expect is derived and not named.
    return { rows, pool, archetype: String(pool[0]?.strategy_archetype_v466 || ""),
      setters: Number(sg.featuresFor(teamSlots).trick_room_setters) || 0 };
  }

  /**
   * The rows the tab really shows for `team`, through the whole chain the page runs
   * (`TeamSuggestions.run`): every candidate against every swap target, then the calc-backed
   * re-rank. This is the only way to measure a full six-slot team, where a suggestion is a
   * swap rather than a fill.
   */
  /** A TeamSuggestions at one scoring version, on this suite's evaluation. */
  const sgFor = (scoring) => new TeamSuggestions(evaluationFor(), { suggestionScoring: scoring });
  const outgoingRoleCostFor = (census, slot) => suggest.outgoingRoleCost(census, slot, new Set())[0];
  /** The value that occurs most often in a list. */
  const mode = (values) => [...values.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map())]
    .sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  /** The same team through a Singles evaluator: the term must reopen nothing there. */
  function singlesReopensAnything(team) {
    const ev = new TeamEvaluator(null, new DamageEngine(appData), "Singles", normalizeSettings({ ...DEFAULT_SETTINGS }, ranked));
    ev.setMetaRecords(meta.pokemon || []);
    const evaluation = new TeamEvaluation(ev);
    evaluation.knownTeams = known;
    const payload = evaluation.evaluate(Array.from({ length: 6 }, (_, i) => makeSet(team[i])), { checkSelection: null });
    const sg = new TeamSuggestions(evaluation, { suggestionScoring: 4 });
    const slots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
    const row = { action_kind: "swap", swap_target: "Indeedee-F", name: "Zapdos", _candidate_profile: null,
      _before_check_rows: payload.checks?.rows || [] };
    const [term] = sg.outgoingValue(row, { teamSlots: slots, teamEntries: slots.map(({ entry }) => entry) }, "trick room");
    return term !== 0;
  }

  // `diversity` defaults OFF here: every V512 assertion below is about the SCORING term, and
  // the V517 presentation rule would reshape the very list they measure. The rule's own shape is
  // asserted separately at the end of this block, and unit-tested in tests/run-suggest-diversity.mjs.
  function shownRows(team, scoring, diversity = 0) {
    const evaluation = evaluationFor();
    const payload = evaluation.evaluate(Array.from({ length: 6 }, (_, i) => (team[i] ? makeSet(team[i]) : null)), { checkSelection: null });
    const sg = new TeamSuggestions(evaluation, { suggestionScoring: scoring, suggestionDiversity: diversity });
    const out = sg.run(payload, { selection: null });
    const slots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
    return { ...out, setters: Number(sg.featuresFor(slots).trick_room_setters) || 0 };
  }

  const carriesTrickRoom = (row) => (row.moves || []).some((m) => compact(m) === "trickroom");
  const started = Date.now();
  const before = rank(null, 20);
  const after = rank(SUGGESTION_SCORING, 20);
  const seconds = Math.round((Date.now() - started) / 1000);

  ok("the team the complaint was about is detected as Trick Room", before.archetype === "trick room", before.archetype);
  const poolCarriers = before.pool.filter(carriesTrickRoom).length;
  const beforeTop = before.rows.filter(carriesTrickRoom);
  const afterTop = after.rows.filter(carriesTrickRoom);
  notes.push(`Trick Room team, ${before.pool.length} candidates scored (${poolCarriers} carry Trick Room), ${seconds}s:`);
  notes.push(`  top 20 carrying Trick Room: before ${beforeTop.length}/20 (${beforeTop.map((r) => r.name).join(", ") || "none"})`);
  notes.push(`                               after ${afterTop.length}/20 (${afterTop.map((r) => r.name).join(", ") || "none"})`);
  notes.push(`  top 10: before ${before.rows.slice(0, 10).filter(carriesTrickRoom).length}/10, after ${after.rows.slice(0, 10).filter(carriesTrickRoom).length}/10`);
  notes.push(`  before, best 8: ${before.rows.slice(0, 8).map((r) => `${r.name} ${r.score.toFixed(1)}`).join(", ")}`);
  notes.push(`  after,  best 8: ${after.rows.slice(0, 8).map((r) => `${r.name} ${r.score.toFixed(1)} (${(r.threat_answers_v511 || []).length}/${r.threats_measured_v511 || 0})`).join(", ")}`);

  // RE-DERIVED on the 20 Oct meta, which turned the old form of this red at 3/20 with nothing in
  // the site changed.
  //
  // Three checks here used to be counts of one day's list: "the pool holds at least 10 carriers",
  // "at least 5 of the old top 20 carry Trick Room", "the new top 20 holds less than half as
  // many". The middle one is not a fact about the rule at all - whether the OLD weights floated a
  // carrier into the top 20 depends on how strong that week's NON-carriers are. On 20 Oct the old
  // top 20 opens Mega Malamar, Mega Golisopod, Azumarill, Decidueye-Hisui, Grapploct and only
  // 3 of 20 carry the move, while the same rule still empties the list on both teams measured in
  // 5b below (one setter short 14/14 -> 0/13, six slots 6/13 -> 0/14). The third was pinned to the
  // second and could not even be satisfied on a day when the old list holds no carrier at all:
  // 0 * 2 < 0 is false.
  //
  // What the rule promises is per candidate, so that is what is measured, and every number it is
  // measured against is read off the team or off the rule's own table:
  //
  //   * the withdrawal is `trickRoomReward(0) - trickRoomReward(setters)` - the damping table's
  //     own arithmetic - and `setters` is counted off the team by `featuresFor`;
  //   * every carrier the pool still holds has exactly that much taken off, on the ledger line
  //     the breakdown shows the reader, and nothing that does not carry the move is touched;
  //   * a carrier the withdrawal pushes under the pool's own `score > 0` floor has to have been
  //     within the withdrawal of that floor to start with;
  //   * so no carrier rises and the middle of them sinks a long way, measured on ONE stage so the
  //     calc-backed re-rank cannot flatter the result;
  //   * and the list the reader ends up with is no more weighted towards carriers than the pool
  //     they were drawn from, give or take the single row a genuinely good carrier can buy -
  //     because the term is a price and not a veto.
  //
  // None of that can be made vacuous by a quiet week: the unit is a carrier, not a chart position.
  // A changed damping table, a rule that stopped firing, or an archetype that stopped being
  // detected each turn it red.
  const withdrawal = trickRoomReward(0) - trickRoomReward(before.setters);
  const speedPlanDelta = (row) => ((row.score_ledger || []).find((piece) => piece.key === "speed_plan_v511") || {}).delta;
  const afterByName = new Map(after.pool.map((row) => [compact(row.name), row]));
  const priced = [];    // still scored, and the reward withdrawn to the point
  const mispriced = []; // still scored, and it was not
  const dropped = [];   // the withdrawal took it under the pool's own score > 0 floor
  for (const row of before.pool.filter(carriesTrickRoom)) {
    const scored = afterByName.get(compact(row.name));
    if (!scored) dropped.push(row);
    else (speedPlanDelta(scored) === -withdrawal ? priced : mispriced).push(scored);
  }
  const untouched = after.pool.filter((row) => !carriesTrickRoom(row) && speedPlanDelta(row) !== undefined);
  notes.push(`  ${before.setters} setters, so the damping table withdraws ${withdrawal}: ${priced.length} carrier(s) priced, ${mispriced.length} mispriced, ${dropped.length} priced out of the pool, ${untouched.length} non-carrier(s) touched`);

  ok("the pool holds Trick Room carriers to measure the rule on at all", poolCarriers > 0, `${poolCarriers}`);
  eq("and the team it is measured on is the two-setter one the table is read at", before.setters, 2);
  ok("every Trick Room carrier still scored has the flat reward withdrawn, to the point",
    !mispriced.length, mispriced.map((row) => `${row.name} ${speedPlanDelta(row)} (want ${-withdrawal})`).join(", "));
  ok("and the ones the withdrawal priced out of the pool were within it of the floor",
    dropped.every((row) => Number(row.score) <= withdrawal + 1e-9),
    dropped.map((row) => `${row.name} ${row.score}`).join(", "));
  ok("while nothing that does not carry the move is touched by it",
    !untouched.length, untouched.map((row) => `${row.name} ${speedPlanDelta(row)}`).join(", "));

  // The consequence, on the stage-one ordering of the same candidates, so the only difference
  // between the two numbers is the rule itself. A carrier priced out of the pool counts as having
  // sunk past the end of it.
  const positionsOf = (pool) => new Map(pool.map((row, index) => [compact(row.name), index]));
  const wasAt = positionsOf(before.pool);
  const nowAt = positionsOf(after.pool);
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const sankTo = (row) => nowAt.get(compact(row.name)) ?? after.pool.length;
  const carrierMoves = before.pool.filter(carriesTrickRoom)
    .map((row) => ({ name: row.name, from: wasAt.get(compact(row.name)), to: sankTo(row) }));
  const rose = carrierMoves.filter((move) => move.to < move.from);
  // Where the middle carrier ends up, against where the middle Pokemon that does NOT carry the
  // move ends up. Stated as the two medians against each other rather than against yesterday's
  // number: both are read off the same pool on the same day, so the comparison says what the rule
  // is for - carrying Trick Room on a team that already sets it buys nothing, so a carrier ranks
  // behind a Pokemon that does not - and it cannot be satisfied by the pool merely being long.
  const middleCarrier = median(carrierMoves.map((move) => move.to));
  const middleOther = median(after.pool.filter((row) => !carriesTrickRoom(row)).map((row) => nowAt.get(compact(row.name))));
  notes.push(`  median place in the ${before.pool.length}-deep pool: carrier ${median(carrierMoves.map((m) => m.from))} -> ${middleCarrier}, non-carrier ${middleOther}`);
  ok("so the rule lifts no Trick Room carrier up the list",
    !rose.length, rose.map((move) => `${move.name} ${move.from} -> ${move.to}`).join(", "));
  ok("and the middle of them ends up behind the middle Pokemon that does not carry it",
    middleCarrier > middleOther, `carrier ${middleCarrier}, non-carrier ${middleOther}`);
  const windowOf = (pool) => pool.slice(0, after.rows.length).filter(carriesTrickRoom).length;
  ok("the same window of the same stage never holds more of them with the rule on",
    windowOf(after.pool) <= windowOf(before.pool), `off ${windowOf(before.pool)}, on ${windowOf(after.pool)}`);
  ok("and holds strictly fewer wherever the old weights put any there at all",
    !windowOf(before.pool) || windowOf(after.pool) < windowOf(before.pool),
    `off ${windowOf(before.pool)}, on ${windowOf(after.pool)}`);
  // A price, not a veto: a carrier may still earn a row, but the list is not weighted towards
  // them - which is the complaint itself ("every Pokemon with Trick Room") stated as a ratio.
  ok("the shown list is no more weighted towards them than the pool they came from",
    afterTop.length <= (poolCarriers / before.pool.length) * after.rows.length + 1,
    `${afterTop.length}/${after.rows.length} shown vs ${poolCarriers}/${before.pool.length} scored`);
  ok("every shown row was measured against the team's worst threats",
    after.rows.every((row) => Number(row.threats_measured_v511) > 0), `${after.rows.filter((r) => !r.threats_measured_v511).map((r) => r.name).join(", ")}`);
  ok("the shown rows are in score order", after.rows.every((row, i) => i === 0 || after.rows[i - 1].score >= row.score));
  // RESTATED 2 Dec 2026, with the V571 website port. This used to compare the first shown row's
  // score minus the twentieth's with the old list's. The V511 score is clamped at 100 (`clamp` on
  // the answers/gaps/vulnerable line of the V511 scorer, as the app's
  // suggestion_scoring_v511.py:1248), so on this team that difference was "100 minus the
  // twentieth row", and it measured the wrong thing twice over:
  //   * a BETTER twentieth row read as a tighter list. On 1 Dec it went red on the 18:30 data
  //     (11.2 against 12.4, because V571 let Beartic @ Focus Sash in at 88.8 over Grapploct's
  //     84.1) and green on the 22:50 data (13.8 against 12.4), with no code changed in between;
  //   * it read two rows, so it passed with NINE of the twenty on exactly 100.0. Unclamped they
  //     run from 100.8 to 117.7, and the list orders them by meta usage rank (`position`, the
  //     sort's tie-break). That is the complaint's own shape ("seven tied at exactly 90.9"), and
  //     it is there with V571 off as well (eight rows).
  // RESTATED AGAIN 2 Dec 2026, with V575 (`suggestion_cap_order`), on the owner's decision.
  // The owner chose to keep the shown score on its 0-100 scale, so the reader still SEES those
  // nine rows at 100.0 here: the number before the cap is only in the row's hover title
  // ("Capped at 100 (uncapped X)", suggest-view.js) and in the "How the score is built" line.
  // What V575 changed is the ORDER: the deep pass and V517 sort on the score before the cap
  // (`CAP_ORDER_KEY`, which IS the shown score below 100), so those nine come out by what they
  // scored instead of by usage. So "sitting in one point" -- a list ordered by nothing at all,
  // the complaint's own shape ("seven tied at exactly 90.9") -- is now measured on the number
  // the list is SORTED BY, against the same day's old list, and a second check says the rows
  // that do share a shown score come in that number's order rather than by usage.
  // The floor of three is chance: twenty one-decimal scores over a 15-30 point range often
  // share a value two ways, now and then three ways, four ways practically never (birthday
  // arithmetic), so a bare "no more than the old list" would go red on any day the old list
  // happened to hold no pair. On 2 Dec: two rows on one sort value (104.8, a real tie that
  // usage breaks like any tie below 100) against the old list's two. The two checks catch
  // DIFFERENT reverts, and each was shown red by its own mutant in the V575 port
  // (RELEASE_V575_WEB_SUGGESTION_CAP_ORDER.md):
  //   * the sort key clamped back to the shown score: nine rows share 100.0, so the tie count
  //     goes red (9 vs 2) -- and the order check stays green, because nine equal keys are never
  //     out of order;
  //   * the key kept but the list sorted on the shown score again: the order check goes red --
  //     and the tie count stays green, because the keys it reads are still distinct.
  // The note line below prints the count on the shown score every run.
  const sortValue = (row) => Number(row[suggest.CAP_ORDER_KEY] ?? row.score);
  const biggestTie = (rows, value) => {
    const counts = new Map();
    for (const row of rows) {
      const shown = value(row).toFixed(1);
      counts.set(shown, (counts.get(shown) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || Number(b[0]) - Number(a[0]))[0] || ["", 0];
  };
  const [tiedAfterOn, tiedAfter] = biggestTie(after.rows, sortValue);
  const [, tiedBefore] = biggestTie(before.rows, sortValue);
  const [, tiedShown] = biggestTie(after.rows, (row) => Number(row.score));
  const cut = after.rows.filter((row) => sortValue(row) > Number(row.score) + 0.05);
  notes.push(`  most shown rows on one sort value: old ${tiedBefore}, V511 ${tiedAfter} (on ${tiedAfterOn}); on one SHOWN score: ${tiedShown}, of which ${cut.length} cut by the cap; first-to-last: old ${(before.rows[0].score - before.rows.at(-1).score).toFixed(1)}, V511 ${(after.rows[0].score - after.rows.at(-1).score).toFixed(1)}`);
  ok("the list spreads out rather than sitting in one point",
    tiedAfter <= Math.max(tiedBefore, 3),
    `${tiedAfter} of the ${after.rows.length} shown rows share the sort value ${tiedAfterOn}; the old list puts at most ${tiedBefore} on one score`);
  const byUsage = after.rows.filter((row, i) => i > 0 && Number(after.rows[i - 1].score) === Number(row.score)
    && sortValue(after.rows[i - 1]) < sortValue(row));
  ok("rows that show the same score come in the order of their score before the cap, not by usage",
    !byUsage.length, byUsage.map((row) => `${row.name} ${sortValue(row)}`).join(", "));
  ok("the closed row's \"Helps vs\" list is the calc-backed one",
    after.rows.every((row) => !(row.threat_answers_v511 || []).length
      || (row.answers || []).every((name) => (row.threat_answers_v511 || []).some((e) => e.threat === name))));
  ok("a measured row carries the ledger the breakdown reads",
    after.rows.every((row) => (row.score_ledger || []).some((item) => item.key === "answers_v511")));

  // ---- 5b. the owner's own six-slot team, and the shape the complaint lives in ----
  //
  // Six slots full is a different path: every suggestion is a swap, and the setter count the
  // damping reads includes the Pokémon being swapped away.
  for (const [label, team, expectations] of [
    ["the owner's six-slot team (3 setters, swaps)", OWNER_TEAM, { maxShown: 2 }],
    ["a Trick Room team one setter short (fills)", ONE_SETTER, { maxShown: 6, everyCarrierAnswers: true }],
  ]) {
    const plain = shownRows(team, null);
    const scored = shownRows(team, SUGGESTION_SCORING);
    const plainCarriers = plain.rows.filter(carriesTrickRoom);
    const carriers = scored.rows.filter(carriesTrickRoom);
    notes.push(`${label}: ${scored.setters} setters, ${scored.scanned} candidates, ${scored.targets.length} target(s)`);
    notes.push(`  shown rows carrying Trick Room: rule off ${plainCarriers.length}/${plain.rows.length}, on ${carriers.length}/${scored.rows.length}`);
    notes.push(`  best 6: ${scored.rows.slice(0, 6).map((r) => `${carriesTrickRoom(r) ? "[TR]" : ""}${r.name} ${r.score.toFixed(1)} (${(r.threat_answers_v511 || []).length}/${r.threats_measured_v511 || 0})`).join(", ")}`);
    ok(`${label}: the list is no longer mostly Trick Room users`,
      carriers.length <= expectations.maxShown, `${carriers.length}/${scored.rows.length}: ${carriers.map((r) => r.name).join(", ")}`);
    ok(`${label}: the rule really is what moved it`,
      plainCarriers.length > carriers.length, `off ${plainCarriers.length}, on ${carriers.length}`);
    ok(`${label}: every shown row was measured against the worst threats`,
      scored.rows.every((row) => Number(row.threats_measured_v511) > 0));
    if (expectations.everyCarrierAnswers) {
      // The owner's point: a Pokémon may be suggested for what it does, and a setter that
      // answers nothing at all is not doing anything.
      ok(`${label}: no shown Pokémon answers none of the eight worst threats`,
        scored.rows.every((row) => (row.threat_answers_v511 || []).length > 0),
        scored.rows.filter((r) => !(r.threat_answers_v511 || []).length).map((r) => r.name).join(", "));
    }
  }

  // ---- 5c. V512: which slot the list offers, measured ------------------------------
  //
  // The complaint was not that the suggestions were bad Pokemon - it was that they all said
  // "remove Indeedee-F". Two things caused that and both are checked here on the real pool:
  // the resolver sent every target to the last slot, and nothing priced what a slot alone gives
  // the team.
  {
    const evaluation = evaluationFor();
    const payload = evaluation.evaluate(Array.from({ length: 6 }, (_, i) => makeSet(OWNER_TEAM[i])), { checkSelection: null });
    const slots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
    const entries = slots.map(({ entry }) => entry);
    const names = slots.map(({ entry, mon }) => sgFor(4).name(mon.form_name || entry.form || entry.pokemon));
    const resolve = (scoring) => names.map((name) => sgFor(scoring).entryIndexForSwap(entries, name));

    notes.push(`  the six slots offer: ${names.join(", ")}`);
    notes.push(`  entryIndexForSwap  v4: ${resolve(4).join(", ")}   v3: ${resolve(3).join(", ")}`);
    eq("V512: every swap target resolves to its own slot", resolve(4), [0, 1, 2, 3, 4, 5]);
    eq("V512: at version 3 the Showdown-named targets still fall through to the last slot",
      resolve(3), [5, 5, 2, 3, 4, 5]);
    eq("V512: an unknown label still answers the last slot, at either version",
      [3, 4].map((v) => sgFor(v).entryIndexForSwap(entries, "Zapdos")), [5, 5]);

    // The census the term prices, built from the real profiles rather than a fixture.
    const sg = sgFor(4);
    const before = sg.archetypeRow(payload.checks?.rows || []);
    const liveCensus = sg.censusFor(slots, "trick room", before?.archetype_requirements_v403 || []);
    notes.push(`  reopened roles: ${liveCensus.roles.join(", ")} | denominator ${liveCensus.denominator}`);
    notes.push(`  per-slot price: ${names.map((n, i) => `${n} ${r1(outgoingRoleCostFor(liveCensus, i))}`).join(", ")}`);
    eq("V512: the real profiles give the census the unit test asserts",
      liveCensus.roles, ["Damage Support", "Fake Out", "Pivoting", "Redirection", "grassy terrain", "psychic terrain"]);
    near("V512: and the same denominator", liveCensus.denominator, 13.8);
    eq("V512: and the same per-slot prices",
      names.map((_n, i) => r1(outgoingRoleCostFor(liveCensus, i))), [0, -12.8, 0, 0, 0, -11.3]);
    eq("V512: Doubles only - a Singles evaluator reopens nothing",
      singlesReopensAnything(OWNER_TEAM), false);

    // What the reader actually sees.
    const plain = shownRows(OWNER_TEAM, 3);
    const scored = shownRows(OWNER_TEAM, 4);
    // V549: and the list the READER really gets, which is this one shaped by V517. `shownRows`
    // defaults diversity to 0 so the V512 price can be measured on its own, and every
    // comparison below is right to use that -- but "one slot must not take the whole list" is a
    // statement about what is on the screen, and on the screen V517 is on (SUGGESTION_DIVERSITY,
    // analysis-worker.js:363). Measured here: diversity off puts Malamar-Mega on 14 of 14 rows;
    // on, it is Malamar-Mega 7, Rillaboom 6, Indeedee-F 1. The price alone was never the thing
    // holding the share, and asserting the share on the unshaped list made it look as if it was.
    const shipped = shownRows(OWNER_TEAM, 4, SUGGESTION_DIVERSITY);
    const targetsOf = (rows) => rows.map((row) => String(row.swap_target || ""));
    const count = (rows, name) => targetsOf(rows).filter((t) => t === name).length;
    notes.push(`  shown rows' targets, v3: ${targetsOf(plain.rows).join(", ")}`);
    notes.push(`  shown rows' targets, v4: ${targetsOf(scored.rows).join(", ")}`);
    // RE-DERIVED for V514, with the measurement that forced it.
    //
    // Two of the assertions here used to be exact counts ("version 4 offers Indeedee-F at most
    // twice", "the slot offered most costs nothing"), and both were fitted to a check set that
    // contained a FALSE Defensive Switch-ins red on this very team: four members weak to Bug on
    // a board where Bug is 1 of the Top 30's 72 damaging moves. That red paid the Malamar-Mega
    // swap +15.2 check points, which is the only reason a price-0 slot was the mode.
    //
    // V514 removed the false red (its own test says so: tests/test_team_check_rules_v514.py,
    // "TODAY the same team is RED, because Bug reaches weak >= 4"), and the causal chain was
    // measured one behaviour at a time: with every V514 rule on but Shared Weakness put back on
    // the V251 thresholds, the targets return to Malamar-Mega 11/14, Indeedee-F 0/14; with the
    // shipped rule they are Indeedee-F 7/14, Malamar-Mega 7/14. Nothing else in V514 moves them.
    //
    // With a correct check set no slot on this team is a free win: removing Malamar-Mega costs
    // the team's only Mega (V418 charges -22.5), removing Rillaboom costs Grassy Terrain and the
    // team's priority, and removing Indeedee-F costs the redirector (-12.8) but closes two rows.
    // So the invariant is asserted as an invariant instead of as a count that happened to hold:
    // the price must MOVE the list, no one slot may dominate it, and a slot that costs nothing
    // must really be on it rather than only named in a sentence. All three are measured below
    // with margin, and the three assertions that were already properties rather than counts
    // (every offered priced slot is charged, more than one slot is offered, every charged row
    // says what it charged for) are unchanged.
    const share = (rows, name) => count(rows, name) / Math.max(1, rows.length);
    ok("V512: version 3 offers one slot over and over", share(plain.rows, mode(targetsOf(plain.rows))) >= 0.7,
      `${mode(targetsOf(plain.rows))} ${count(plain.rows, mode(targetsOf(plain.rows)))}/${plain.rows.length}`);
    ok("V512: version 4 offers the only redirector strictly less often than version 3 did",
      count(scored.rows, "Indeedee-F") < count(plain.rows, "Indeedee-F"),
      `v4 ${count(scored.rows, "Indeedee-F")}/${scored.rows.length} vs v3 ${count(plain.rows, "Indeedee-F")}/${plain.rows.length}`);
    // One slot may dominate the list only when it costs the team nothing to give up. That is
    // the complaint itself, stated as an invariant: "every suggestion says remove Indeedee-F"
    // is a dominant PRICED slot. It holds at version 4 with the rule on (Indeedee-F 7/14, a
    // priced slot at 50%) and with it off (Malamar-Mega 13/14, a free slot), and it would have
    // failed on the list the owner reported (Indeedee-F 14/14, priced).
    {
      const top = mode(targetsOf(shipped.rows));
      const topCost = r1(outgoingRoleCostFor(liveCensus, names.indexOf(top)));
      ok("a slot may dominate the shown list only when giving it up costs nothing",
        topCost === 0 || share(shipped.rows, top) <= 0.6,
        `${top} costs ${topCost} and is ${count(shipped.rows, top)}/${shipped.rows.length}: ${targetsOf(shipped.rows).join(", ")}`);
      // ...and every target the list offers is really on it, so the share above is a share of a
      // list with more than one slot in it rather than of a list that only had one to give.
      const targets = new Set(targetsOf(shipped.rows));
      ok("and the shown list offers more than one slot", targets.size >= 2,
        [...targets].join(", "));
      notes.push(`  V549 shown list (V517 on): ${[...targets].map((t) => `${t} ${count(shipped.rows, t)}`).join(" · ")}`);
      // The unshaped list is where the price is measured, and it is MORE one-sided -- which is
      // what V517 is for. Pinned so a future change cannot quietly make the two the same list.
      ok("the unshaped list is at least as one-sided as the shown one",
        share(scored.rows, mode(targetsOf(scored.rows))) >= share(shipped.rows, top),
        `unshaped ${count(scored.rows, mode(targetsOf(scored.rows)))}/${scored.rows.length} vs shown ${count(shipped.rows, top)}/${shipped.rows.length}`);
    }
    // The term is a price, not a veto: a candidate good enough at that slot may still pay it
    // and win there. What must never happen is offering the slot without charging for it.
    ok("V512: a row that still offers the only redirector was charged for it",
      scored.rows.filter((r) => r.swap_target === "Indeedee-F")
        .every((r) => Number(r.outgoing_role_cost_v512) < 0 && (r.outgoing_roles_lost_v512 || []).length),
      scored.rows.filter((r) => r.swap_target === "Indeedee-F").map((r) => `${r.name} ${r.outgoing_role_cost_v512} ${JSON.stringify(r.outgoing_roles_lost_v512)}`).join("; "));
    // A free alternative is on the list, not only in the verdict sentence that names one.
    {
      const free = names.filter((_n, i) => r1(outgoingRoleCostFor(liveCensus, i)) === 0);
      const offeredFree = targetsOf(scored.rows).filter((t) => free.includes(t)).length;
      const offeredFreeShown = targetsOf(shipped.rows).filter((t) => free.includes(t)).length;
      notes.push(`  free-slot rows: unshaped ${offeredFree}/${scored.rows.length}, shown ${offeredFreeShown}/${shipped.rows.length} (free: ${free.join(", ")})`);
      // V550: measured on the SHOWN list, for the reason the dominance check above gives --
      // "on the list" means the list the reader is given, and `shownRows` defaults diversity
      // to 0 so the V512 price can be measured on its own while production runs V517.
      //
      // It also stops this being a number the ladder owns. The ratio on the unshaped list is
      // decided by how the day's usage data happens to rank 255 candidates: it was >= 5 of 14
      // this morning and 4 of 14 after the pipeline rewrote app-data.json and known-teams.json
      // at 19:51, with no code change in between -- measured by running this suite against both
      // the old and the new `rawIncoming` argument order and getting 4/14 either way.
      ok("V512: a slot that is the sole source of nothing is really offered, not just named",
        offeredFreeShown >= Math.ceil(shipped.rows.length / 3),
        `${offeredFreeShown}/${shipped.rows.length} shown rows offer one of ${free.join(", ")}`);
      // ...and the price must not veto them off the priced list altogether, which is the thing
      // the term could get wrong on its own. A count, not a ratio: the ratio moves with the data.
      ok("V512: and the price does not keep every free slot off the unshaped list",
        offeredFree > 0, `${offeredFree}/${scored.rows.length} rows offer one of ${free.join(", ")}`);
    }
    ok("V512: and more than one slot is offered at all", new Set(targetsOf(scored.rows)).size >= 2, targetsOf(scored.rows).join(", "));
    ok("V512: every charged row says in one sentence what it charged for",
      scored.rows.filter((r) => r.outgoing_role_cost_v512)
        .every((r) => (r.score_ledger || []).some((p) => p.key === "outgoing_roles_v512" && String(p.detail || "").includes("only"))));

    // NO REGRESSION, measured rather than argued: with one slot open every suggestion is an
    // `add`, so both the resolver and the term are structurally inert and the whole scored row
    // set must be identical at version 4 and version 3.
    for (const [label, team] of [["one setter, one open slot", ONE_SETTER], ["two setters, one open slot", TWO_SETTERS]]) {
      const four = shownRows(team, 4);
      const three = shownRows(team, 3);
      eq(`V512: ${label} - the slot is filled, not swapped`, [four.empty_slot !== null, four.targets], [true, [""]]);
      ok(`V512: ${label} - no row is a swap`, four.rows.every((r) => r.action_kind === "add"));
      ok(`V512: ${label} - no row carries the term`, four.rows.every((r) => r.outgoing_role_cost_v512 === undefined));
      eq(`V512: ${label} - version 4 and version 3 score it identically`,
        four.rows.map((r) => `${r.name} ${r.score}`), three.rows.map((r) => `${r.name} ${r.score}`));
    }
  }

  // --- V517: the SHAPE of the shown list ---------------------------------------------------
  //
  // This replaces the fitted `topCost === 0 || share <= 0.6` guard above as the bound on
  // concentration. It is stated as an invariant over several real teams and checked against the
  // rule's own definition rather than against a count that happened to hold: no swap target may
  // exceed ceil(limit / offered targets) rows UNLESS the cap really gave way, and a yield is only
  // legal when the row it kept was more than ANSWER_SPAN better than the best row it could have
  // shown instead. Both the share and every yield are printed on failure.
  //
  // The 0.6 guard was itself re-derived once, after a false V514 red moved the numbers. This one
  // cannot be satisfied by re-tuning a weight: a per-candidate term cannot see how many rows a
  // target has taken. Version 5 is the proof -- it only re-tuned the outgoing price and the
  // owner's list went from 7/14 to 13/14.
  {
    const ANSWER_SPAN_HERE = 18;
    const targetsOf = (rows) => rows.map((row) => String(row.swap_target || ""));
    const topShare = (rows) => {
      const counts = new Map();
      for (const t of targetsOf(rows)) counts.set(t, (counts.get(t) || 0) + 1);
      const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || ["", 0];
      return { name: best[0], rows: best[1], share: best[1] / Math.max(1, rows.length), counts: [...counts.entries()] };
    };
    for (const [label, team] of [["the owner's Trick Room team", OWNER_TEAM],
                                 ["one setter, one open slot", ONE_SETTER],
                                 ["two setters, one open slot", TWO_SETTERS]]) {
      const off = shownRows(team, SUGGESTION_SCORING, 0);
      const on = shownRows(team, SUGGESTION_SCORING, 1);
      const report = on.diversity_v517 || {};
      const before = topShare(off.rows);
      const after = topShare(on.rows);
      const cap = Math.ceil(on.rows.length / Math.max(1, report.offered || 1));
      notes.push(`  V517 ${label}: ${before.name || "(add)"} ${before.rows}/${off.rows.length} -> ${after.name || "(add)"} ${after.rows}/${on.rows.length}, cap ${cap} over ${report.offered} target(s)`);
      eq(`V517: ${label} - the list is never shortened`, on.rows.length, off.rows.length);
      ok(`V517: ${label} - the list stays ordered by merit`,
        on.rows.every((r, i) => i === 0 || Number(on.rows[i - 1].score) >= Number(r.score)),
        on.rows.map((r) => r.score).join(" "));
      ok(`V517: ${label} - one row per Pokemon`,
        new Set(on.rows.map((r) => compact(r.form || r.name))).size === on.rows.length,
        on.rows.map((r) => r.name).join(", "));
      // One yield buys exactly one row. The old reading excused ANY overrun once a single yield
      // was recorded, so a rule that handed one target the whole list would still have passed.
      eq(`V517: ${label} - every row over the cap is one yield, no more`,
        after.counts.reduce((sum, [, rows]) => sum + Math.max(0, rows - cap), 0), (report.yielded || []).length);
      ok(`V517: ${label} - every yield beat the margin`,
        (report.yielded || []).every(([taken, allowed]) => allowed === null || taken - allowed > ANSWER_SPAN_HERE),
        JSON.stringify(report.yielded));
      ok(`V517: ${label} - the rule never concentrates the list further`,
        after.share <= before.share + 1e-9,
        `${(before.share * 100).toFixed(0)}% -> ${(after.share * 100).toFixed(0)}%`);
      if (off.empty_slot !== null) {
        // An open slot is one bucket, so the rule is inert by construction -- the same reason the
        // two open-slot recordings are unaffected by it.
        eq(`V517: ${label} - an open slot leaves the list untouched`,
          on.rows.map((r) => `${r.name} ${r.score}`), off.rows.map((r) => `${r.name} ${r.score}`));
        eq(`V517: ${label} - with an inert cap`, cap, on.rows.length);
      }
    }
    // A genuinely one-sided team must not be padded: the owner's team is the hard case, and the
    // rule may not push the bottom of its list below what stage two could ever move a row.
    {
      const off = shownRows(OWNER_TEAM, SUGGESTION_SCORING, 0);
      const on = shownRows(OWNER_TEAM, SUGGESTION_SCORING, 1);
      const report = on.diversity_v517 || {};
      const worstOff = Math.min(...off.rows.map((r) => Number(r.score)));
      const worstOn = Math.min(...on.rows.map((r) => Number(r.score)));
      notes.push(`  V517 worst shown row: ${worstOff} -> ${worstOn}`);
      ok("V517: no padding - the worst shown row never falls by more than ANSWER_SPAN",
        worstOff - worstOn <= ANSWER_SPAN_HERE, `${worstOff} -> ${worstOn}`);
      // The share the rule GUARANTEES, as the identity its selection loop produces rather than as
      // a number one data set happened to give. A target only ever passes the cap through the
      // give-way branch, and that branch records exactly one yield -- so the rows above the cap
      // ARE the yields, and each of them had to beat ANSWER_SPAN. With nothing yielded the top
      // share is the cap itself, 5 of 14 on a three-target team, which is where "about a third"
      // came from: the zero-yield case of this identity, not a separate promise. On the 05 Oct
      // meta this team yielded nothing and sat at 5/14; on the 06 Oct meta the alternates at the
      // other two slots fell 18-22 points behind, the cap gave way four times, and the top target
      // is 9/14. Padding to the cap would have shown rows at 62.9 in place of rows at 83-87,
      // which is exactly what the give-way clause exists to refuse.
      const share = topShare(on.rows);
      const yields = (report.yielded || []).length;
      const over = share.counts.reduce((sum, [, rows]) => sum + Math.max(0, rows - report.cap), 0);
      notes.push(`  V517 owner's team: ${share.name} ${share.rows}/${on.rows.length}, cap ${report.cap} over ${report.offered} target(s), ${yields} yield(s)`);
      eq("V517: the cap is the one the list geometry gives", report.cap,
        Math.ceil(on.rows.length / Math.max(1, report.offered || 1)));
      eq("V517: every row a target takes over the cap is one recorded yield", over, yields);
      ok("V517: and every one of those yields beat ANSWER_SPAN",
        (report.yielded || []).every(([taken, allowed]) => allowed === null || taken - allowed > ANSWER_SPAN_HERE),
        JSON.stringify(report.yielded));
      ok("V517: so no target exceeds the cap plus what the margin paid for",
        share.rows <= report.cap + yields,
        `${share.name} ${share.rows}/${on.rows.length}, cap ${report.cap} + ${yields} yield(s)`);
    }
  }

  // The scope: an Auto Build calculation keeps the weights it was tuned with, which is what
  // keeps run-autobuild-vectors replaying against its recording.
  {
    const evaluation = evaluationFor();
    const payload = evaluation.evaluate(sets, { checkSelection: null });
    const teamSlots = (payload.slots || []).map(({ entry, mon }) => ({ entry: { ...entry, form: mon.form_name || entry.form, ability: mon.ability || entry.ability }, mon }));
    const teamEntries = teamSlots.map(({ entry }) => entry);
    const activeNames = teamSlots.map(({ entry, mon }) => entry.pokemon && mon ? String(mon.form_name || entry.form || entry.pokemon) : "");
    const base = { payload, teamSlots, teamEntries, activeNames, emptySlot: teamSlots.length, selection: null, swapTarget: "" };
    const on = new TeamSuggestions(evaluation, { suggestionScoring: SUGGESTION_SCORING });
    const off = new TeamSuggestions(evaluation, { suggestionScoring: null });
    const carrier = on.candidates(payload, activeNames).find((m) => {
      const row = off.evaluateCandidate(structuredClone(m), { ...base, selected: off.checks.selectedIds(null) });
      return row && (row.moves || []).some((move) => compact(move) === "trickroom");
    });
    ok("a Trick Room carrier is in the pool to test the scope with", Boolean(carrier), "");
    if (carrier) {
      const plain = off.evaluateCandidate(structuredClone(carrier), { ...base, selected: off.checks.selectedIds(null) });
      const scored = on.evaluateCandidate(structuredClone(carrier), { ...base, selected: on.checks.selectedIds(null) });
      const auto = on.evaluateCandidate(structuredClone(carrier), { ...base, autoBuild: true, selected: on.checks.selectedIds(null), fieldEntries: teamEntries, payloadTeam: teamEntries });
      ok("the rule really moves a Trick Room carrier on this team", Math.abs(scored.score - plain.score) > 0.05, `${plain.score} -> ${scored.score}`);
      ok("an Auto Build calculation is never re-scored", !auto.stage_one_score_v511, `${auto.stage_one_score_v511}`);
      ok("and it keeps the archetype fit it was tuned with",
        Math.abs(Number(auto.archetype_speed_fit_v466) - Number(plain.archetype_speed_fit_v466)) < 0.05,
        `auto ${auto.archetype_speed_fit_v466} vs old ${plain.archetype_speed_fit_v466}`);
      ok("while plain Suggestions damp it", Number(scored.archetype_speed_fit_v466) < Number(plain.archetype_speed_fit_v466),
        `${plain.archetype_speed_fit_v466} -> ${scored.archetype_speed_fit_v466}`);
    }
  }
}

// ------------------------------------------------------------------------- report

for (const note of notes) console.log(note);
if (failures.length) {
  console.error(`FAIL ${failures.length}/${checked}`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`OK ${checked}/${checked} checks - suggestion scoring (arithmetic, switch, scope${quick ? "" : ", the measured Trick Room run"}) and the three breakdown views`);
