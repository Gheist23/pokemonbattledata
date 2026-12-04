// V582: QUICK FEET NEVER GOT ITS SPEED IN THIS ENGINE.
//
//   node tests/run-quick-feet.mjs
//
// `builder/quick-feet.js` carries the whole reasoning and the measurement. What this suite pins
// is the part easy to undo by accident:
//
//   * the gain reaches a condition this engine inflicts MID-RUN, which is the defect;
//   * it does NOT reach a condition the board arrived with a second time -- that one is already
//     in `base`, and counting it twice would hand a board-burned holder 2.25x;
//   * a Quick Feet holder is never slowed by paralysis, and everybody else still is;
//   * confusion is not a status condition for this purpose;
//   * and no other Ability moves at all.
//
// MEASURED BEFORE ANY OF IT WAS WRITTEN (4 Dec 2026), Jolteon -- the game's ONLY Quick Feet
// holder -- base Speed 200, the same Pokemon one Ability apart:
//
//                              Quick Feet   control   the Companion
//     clean                        200        200         200
//     mid-run burn                 200        200         300          <-- inert
//     mid-run poison               200        200         300          <-- inert
//     mid-run paralysis            100        100         300          <-- backwards
//     board says burn (baked)      300         -          300
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TournamentTest } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import {
  ABILITIES_NAMED, MAJOR_SLOTS, QUICK_FEET, QUICK_FEET_SPEED, QUICK_FEET_STAMP,
  ignoresParalysisSpeedDrop, quickFeetOption, quickFeetStamp, speedFedByStatus, speedGain, statusShare,
} from "../builder/quick-feet.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const near = (label, got, want, tol, detail = "") =>
  ok(label, Math.abs(got - want) <= tol, `${got} vs ${want} +-${tol}${detail ? ` (${detail})` : ""}`);

const appData = read("data", "builder", "app-data.json");
const effects = read("data", "builder", "move-effects.json");
const metaDoubles = read("data", "builder", "meta-doubles.json");
const knownRaw = read("data", "builder", "known-teams.json");

const LIVE_RULES = {
  effects, liveHpRule: 1, chargeRule: 1, berryRule: 1, stagesRule: 1, confusionRule: 1, ppRule: 1,
  rberryRule: 1, bailRule: 1, shieldRule: 1, fieldTurnsRule: 1, abilityOpsRule: 1, hazardsRule: 1,
  pivotRule: 1, selfRollRule: 1, actionRollRule: 1, selfStatRule: 1, lastResortRule: 1,
  commanderRule: 1, statusItemsRule: 1,
};

function makeSolver(extra = {}) {
  const engine = new DamageEngine(appData);
  const ev = new TeamEvaluator(null, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }));
  ev.setMetaRecords(metaDoubles.pokemon || []);
  const evaluation = new TeamEvaluation(ev);
  const t = new TournamentTest(evaluation, new KnownTeams(knownRaw), new TeamSuggestions(evaluation),
    { ...LIVE_RULES, ...extra });
  t.explainResiduals = true;
  return new Solver(t);
}

const set = (species, item, ability, nature, moves, bonuses) => ({
  species, form: species, item, ability, nature, moves, bonuses: [...bonuses],
});

const BOLTS = ["Thunderbolt", "Volt Switch", "Shadow Ball", "Protect"];
/** The game's ONLY Quick Feet holder. Electric, so it cannot be paralysed -- which matters below. */
const JOLTEON = set("Jolteon", "", "Quick Feet", "Timid", BOLTS, [0, 0, 0, 32, 2, 32]);
/** THE SAME POKEMON, one Ability apart, so the Ability's own doing can be told from the set's. */
const CONTROL = set("Jolteon", "", "Volt Absorb", "Timid", BOLTS, [0, 0, 0, 32, 2, 32]);
/** Paralysable, so "everybody else is still slowed" can be shown at all. */
const TANK = set("Dondozo", "", "Unaware", "Impish", ["Wave Crash", "Earthquake", "Protect", "Curse"], [32, 0, 32, 0, 2, 0]);
const WALL = set("Roserade", "", "Natural Cure", "Calm", ["Sludge Bomb", "Giga Drain", "Protect", "Sleep Powder"], [32, 0, 2, 0, 32, 0]);

const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });

function boardWith(attacker, extra = {}, rules = {}) {
  const s = makeSolver(rules);
  const state = s.buildState({
    sides: [
      [row(attacker, { front: true, ...extra }), row(WALL, { front: true })],
      [row(TANK, { front: true }), row(WALL, { front: true })],
    ],
    field: {},
  });
  return { s, state, m: state.active[0][0], foe: state.active[1][0] };
}

/** The Speed the turn engine gives this Pokemon with `mutate` applied to its condition slots. */
function speedWith(attacker, mutate = () => {}, rules = {}, extra = {}) {
  const { s, state, m } = boardWith(attacker, extra, rules);
  mutate(m);
  return s.t.speed(m, state.board);
}

// --------------------------------------------------------------------------------------- //
console.log("1. the module's own answers");
// --------------------------------------------------------------------------------------- //

ok("the rule ships on", QUICK_FEET === 1, String(QUICK_FEET));
ok("the gain is half again", QUICK_FEET_SPEED === 1.5, String(QUICK_FEET_SPEED));
ok("the stamp is named", QUICK_FEET_STAMP === "quick_feet", QUICK_FEET_STAMP);
ok("the stamp is published on", JSON.stringify(quickFeetStamp(true)) === JSON.stringify({ quick_feet: 1 }));
ok("and empty off", JSON.stringify(quickFeetStamp(false)) === "{}");

ok("the option reader keeps a version", quickFeetOption(0) === 0 && quickFeetOption(2) === 2);
ok("and falls back on nonsense", quickFeetOption(undefined) === QUICK_FEET && quickFeetOption("x") === QUICK_FEET
  && quickFeetOption(-1) === QUICK_FEET);

ok("the Ability is named for a guard to find", ABILITIES_NAMED.includes("quickfeet"));
ok("spelling is ignored", speedFedByStatus("Quick Feet") && speedFedByStatus("quickfeet")
  && speedFedByStatus("QUICK-FEET"));
ok("another Ability is not fed", !speedFedByStatus("Volt Absorb") && !speedFedByStatus("Guts")
  && !speedFedByStatus(""));
ok("off means nothing is fed", !speedFedByStatus("Quick Feet", false));
ok("the paralysis half asks separately", ignoresParalysisSpeedDrop("Quick Feet")
  && !ignoresParalysisSpeedDrop("Unaware") && !ignoresParalysisSpeedDrop("Quick Feet", false));

ok("confusion is NOT a status condition here", !MAJOR_SLOTS.includes("cnf"), MAJOR_SLOTS.join(","));
ok("the six majors are", MAJOR_SLOTS.join(",") === "brn,psn,tox,par,slp,frz", MAJOR_SLOTS.join(","));

near("a certain condition is the whole share", statusShare({ brn: 1 }), 1, 1e-9);
near("a probability is the share", statusShare({ brn: 0.5 }), 0.5, 1e-9);
near("the baked slot is excluded", statusShare({ brn: 1 }, "brn"), 0, 1e-9);
near("another slot is not", statusShare({ brn: 1, psn: 0.25 }, "brn"), 0.25, 1e-9);
near("confusion adds nothing", statusShare({ cnf: 1 }), 0, 1e-9);
near("the share is clamped", statusShare({ brn: 1, psn: 1, tox: 1 }), 1, 1e-9);
near("nothing is nothing", statusShare(null), 0, 1e-9);

near("a certain condition is worth 1.5x", speedGain(1), 1.5, 1e-9);
near("half a condition is worth 1.25x", speedGain(0.5), 1.25, 1e-9);
near("no condition is worth nothing", speedGain(0), 1, 1e-9);
near("off is worth nothing", speedGain(1, false), 1, 1e-9);

// --------------------------------------------------------------------------------------- //
console.log("2. the measurement, on the game's only Quick Feet holder");
// --------------------------------------------------------------------------------------- //

const clean = speedWith(JOLTEON);
near("clean is the prepared figure", clean, 200, 1);

for (const [label, slot] of [["burn", "brn"], ["poison", "psn"], ["bad poison", "tox"], ["sleep", "slp"], ["freeze", "frz"]]) {
  near(`a mid-run ${label} is worth 1.5x`, speedWith(JOLTEON, (m) => { m.st[slot] = 1; }), clean * 1.5, 1);
  near(`and leaves the control alone (${label})`, speedWith(CONTROL, (m) => { m.st[slot] = 1; }), clean, 1);
}

near("a mid-run confusion is worth nothing", speedWith(JOLTEON, (m) => { m.st.cnf = 1; }), clean, 1);
near("half a burn is worth 1.25x", speedWith(JOLTEON, (m) => { m.st.brn = 0.5; }), clean * 1.25, 1);

// --------------------------------------------------------------------------------------- //
console.log("3. paralysis, both sentences of the game's text");
// --------------------------------------------------------------------------------------- //

near("a Quick Feet holder is not slowed by paralysis", speedWith(JOLTEON, (m) => { m.st.par = 1; }), clean * 1.5, 1);
near("the control still is", speedWith(CONTROL, (m) => { m.st.par = 1; }), clean * 0.5, 1);

{
  // Dondozo is paralysable, so this is the rule for everybody else, measured not assumed.
  const base = speedWith(TANK);
  near("a paralysable Pokemon is halved", speedWith(TANK, (m) => { m.st.par = 1; }), base * 0.5, 1);
  near("and half-paralysed is three quarters", speedWith(TANK, (m) => { m.st.par = 0.5; }), base * 0.75, 1);
}

// --------------------------------------------------------------------------------------- //
console.log("4. a board condition is not counted twice");
// --------------------------------------------------------------------------------------- //

{
  const baked = speedWith(JOLTEON, () => {}, {}, { status: "burn" });
  near("a board burn is 1.5x, from the prepared unit", baked, clean * 1.5, 1);
  ok("and NOT 2.25x", Math.abs(baked - clean * 2.25) > 1, `${baked} vs ${clean * 2.25}`);
  const { s, state, m } = boardWith(JOLTEON, { status: "burn" });
  ok("the board burn really baked", m.bakedStatus === "brn", String(m.bakedStatus));
  near("so its own slot adds nothing", s.t.speed(m, state.board), clean * 1.5, 1);
}

// --------------------------------------------------------------------------------------- //
console.log("5. the rule can be made inert, which is the world before it");
// --------------------------------------------------------------------------------------- //

near("off: a mid-run burn is worth nothing", speedWith(JOLTEON, (m) => { m.st.brn = 1; }, { quickFeetRule: 0 }), clean, 1);
near("off: a mid-run paralysis halves it", speedWith(JOLTEON, (m) => { m.st.par = 1; }, { quickFeetRule: 0 }), clean * 0.5, 1);
near("off: clean is unchanged", speedWith(JOLTEON, () => {}, { quickFeetRule: 0 }), clean, 1);
{
  const t = makeSolver({ quickFeetRule: 0 }).t;
  ok("off: the gate is down", t.quickFeetOn === false && t.quickFeetRule === 0);
  const on = makeSolver().t;
  ok("on by default", on.quickFeetOn === true && on.quickFeetRule === 1);
}

// --------------------------------------------------------------------------------------- //
console.log("6. the kit carries both flags, and only for the Ability");
// --------------------------------------------------------------------------------------- //

{
  const a = boardWith(JOLTEON).m;
  ok("the holder is fed", a.k.quickFeet === true);
  ok("and proof against the paralysis drop", a.k.paraSpeedProof === true);
  const b = boardWith(CONTROL).m;
  ok("the control is neither", b.k.quickFeet === false && b.k.paraSpeedProof === false);
  const c = boardWith(JOLTEON, {}, { quickFeetRule: 0 }).m;
  ok("off, the holder is neither", c.k.quickFeet === false && c.k.paraSpeedProof === false);
}

// --------------------------------------------------------------------------------------- //
console.log("7. nothing else in the engine moved");
// --------------------------------------------------------------------------------------- //

{
  // Every Ability the game has, on the one Pokemon, clean: only Quick Feet may differ.
  const abilities = new Set();
  for (const sp of appData.species) for (const f of sp.forms || []) for (const a of f.abilities || []) abilities.add(a);
  let moved = [];
  for (const a of abilities) {
    const mon = set("Jolteon", "", a, "Timid", BOLTS, [0, 0, 0, 32, 2, 32]);
    const burned = speedWith(mon, (m) => { m.st.brn = 1; });
    if (Math.abs(burned - clean) > 1) moved.push([a, burned]);
  }
  ok("exactly one Ability gains Speed from a burn", moved.length === 1, JSON.stringify(moved));
  ok("and it is Quick Feet", moved.length === 1 && moved[0][0] === "Quick Feet", JSON.stringify(moved));
  console.log(`   (${abilities.size} Abilities tried, ${moved.length} moved)`);
}

// --------------------------------------------------------------------------------------- //
console.log("8. the two engines agree, and the Companion needed no change");
// --------------------------------------------------------------------------------------- //

{
  // The app's registry is the reference. Walked UP rather than one fixed hop, because a session
  // worktree lives at `<repo>/.claude/worktrees/<name>`.
  let registry = null;
  let base = root;
  for (let i = 0; i < 8 && !registry; i += 1) {
    for (const guess of [join(base, "..", "pct_tool94"), join(base, "..", "..", "pct_tool94")]) {
      const p = join(guess, "pokemon_champions_tool", "mcts", "data", "ability_effects.json");
      if (existsSync(p)) { registry = JSON.parse(readFileSync(p, "utf8")); break; }
    }
    base = join(base, "..");
  }
  if (!registry) {
    console.log("   SKIP: the Companion's ability registry is not beside this checkout");
  } else {
    const rec = registry.quickfeet;
    ok("the app knows Quick Feet", Boolean(rec), "quickfeet missing from ability_effects.json");
    const ops = (rec?.effects || []);
    const speedOp = ops.find((o) => o.op === "speed_multiplier");
    ok("the app gains Speed from a status", Boolean(speedOp) && speedOp.condition === "status",
      JSON.stringify(speedOp));
    near("and by the same multiplier", Number(speedOp?.multiplier), QUICK_FEET_SPEED, 1e-9);
    ok("the app ignores the paralysis drop", ops.some((o) => o.op === "ignore_paralysis_speed_drop"),
      JSON.stringify(ops.map((o) => o.op)));
  }
}

// --------------------------------------------------------------------------------------- //
console.log("9. how far this reaches, which is why the rule ships ON");
// --------------------------------------------------------------------------------------- //

{
  // The default is 1 because no published figure can reach the new term -- and the reason is
  // the ROSTER, not the call graph. `speed()` is read all through this engine's move choosing
  // (meanSpeed, tauntTarget, encoreTarget, orderWins, setupRisk) and by solver.js, so a
  // Tournament Test figure WOULD move if a holder existed. None does: no ranked set and none of
  // the 1,945 registered teams runs the Ability, and one Pokemon in the game has it at all.
  // Asserted, not argued -- if that ever changes these four checks say so.
  const sets = read("data", "builder", "pokemon-sets.json").sets;
  let ranked = 0;
  for (const fmt of Object.values(sets)) for (const rows of Object.values(fmt)) {
    for (const r of rows) if (String(r.ability || "") === "Quick Feet") ranked += 1;
  }
  ok("no ranked set runs Quick Feet", ranked === 0, String(ranked));
  const knownText = readFileSync(join(root, "data", "builder", "known-teams.json"), "utf8");
  ok("no registered team runs it", knownText.indexOf('"Quick Feet"') === -1);
  ok("and the file really does name Abilities", knownText.indexOf('"Guts"') !== -1,
    "if this fails, the check above proves nothing");

  const holders = [];
  for (const sp of appData.species) for (const f of sp.forms || []) {
    if ((f.abilities || []).includes("Quick Feet")) holders.push(sp.name);
  }
  ok("exactly one Pokemon has it", holders.length === 1 && holders[0] === "Jolteon", holders.join(","));
  console.log(`   (ranked sets ${ranked}, registered teams 0, holders ${holders.join(", ") || "none"})`);
}

// --------------------------------------------------------------------------------------- //
console.log("10. the wiring");
// --------------------------------------------------------------------------------------- //

{
  const src = readFileSync(join(root, "builder", "tournament-test.js"), "utf8");
  ok("the module is imported", src.includes('from "./quick-feet.js"'));
  ok("the kit carries the gain", src.includes("quickFeet: speedFedByStatus(ability, this.quickFeetOn)"));
  ok("and the paralysis half", src.includes("paraSpeedProof: ignoresParalysisSpeedDrop(ability, this.quickFeetOn)"));
  ok("the gain is applied in speed()", src.includes("speedGain(statusShare(m.st, m.bakedStatus), this.quickFeetOn)"));
  ok("the paralysis term asks the flag", src.includes("m.k?.paraSpeedProof ? 0 :"));
  const mod = readFileSync(join(root, "builder", "quick-feet.js"), "utf8");
  ok("the module states the measurement", mod.includes("Jolteon") && mod.includes("the ONLY Pokemon"));
}

// --------------------------------------------------------------------------------------- //
if (failures.length) {
  console.log(`\nFAIL  ${failures.length} of ${checked} checks:`);
  for (const f of failures) console.log(`   ${f}`);
  process.exit(1);
}
console.log(`\nok  ${checked} checks`);
