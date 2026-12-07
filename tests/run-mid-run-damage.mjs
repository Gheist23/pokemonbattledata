// V583: A CONDITION THIS ENGINE INFLICTS ITSELF WAS INVISIBLE TO THE DAMAGE SIDE.
//
//   node tests/run-mid-run-damage.mjs
//
// `builder/mid-run-damage.js` carries the whole reasoning and the measurement. What this suite
// pins is the part easy to undo by accident:
//
//   * the gain reaches a condition a MOVE or a HAZARD landed, which is the defect;
//   * `deal` stops halving a burn the twin has already handed to the calculator -- without that
//     half the same burn is halved twice and the release undoes itself;
//   * `bakedStatus` is NOT written, because writing it stops the per-turn chip being paid at all
//     in a Tournament Test;
//   * a PARTIAL share keeps the number it has today, which is `conditionOf`'s own convention;
//   * Marvel Scale and the whole defender side do not move, because they were already right;
//   * nothing else in the engine moves, and the rule ships OFF.
//
// MEASURED BEFORE ANY OF IT WAS WRITTEN (7 Dec 2026), the share of a target's bar lost, so
// `deal`'s own burn halving is included:
//
//                                             clean    mid-run    board    the game
//     Guts (Conkeldurr, Drain Punch), burn     0.2218    0.1109    0.3204    0.3204
//       control: Sheer Force                   0.2218    0.1109    0.1102    right
//     Toxic Boost (Zangoose, Facade), poison   0.1764    0.1764    0.6913    0.6913
//       control: no Ability, Facade only       0.1764    0.1764    0.3463    0.3463
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TournamentTest } from "../builder/tournament-test.js";
import { Solver, STATUS_EFFECTS } from "../builder/solver.js";
import {
  ABILITIES_NAMED, FED_BY_ABILITY, FED_BY_MOVE, MID_RUN_DAMAGE, MID_RUN_DAMAGE_STAMP,
  MON_STATUS, MOVES_NAMED,
  burnWasHandedToTheCalculator, damageFedBy, midRunDamageOption, midRunDamageStamp,
} from "../builder/mid-run-damage.js";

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

const set = (species, item, ability, nature, moves, bonuses) =>
  ({ species, form: species, item, ability, nature, moves, bonuses: [...bonuses] });
const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });

const PUNCH = ["Drain Punch", "Mach Punch", "Knock Off", "Protect"];
const SLASH = ["Facade", "Close Combat", "Knock Off", "Protect"];
/** A Guts holder, grounded and not Poison -- so Toxic Spikes reach it. */
const GUTS = set("Conkeldurr", "", "Guts", "Adamant", PUNCH, [32, 32, 0, 0, 2, 0]);
/** THE SAME POKEMON one Ability apart, so the Ability's own doing can be told from the set's. */
const NOGUTS = set("Conkeldurr", "", "Sheer Force", "Adamant", PUNCH, [32, 32, 0, 0, 2, 0]);
/** The game's only Toxic Boost holder, carrying Facade as its real sets do. */
const TOXB = set("Zangoose", "", "Toxic Boost", "Adamant", SLASH, [32, 32, 0, 0, 2, 0]);
/** Facade with no feeding Ability, which is how Facade's own half is measured. */
const FACADE_ONLY = set("Zangoose", "", "Immunity", "Adamant", SLASH, [32, 32, 0, 0, 2, 0]);
const MARVEL = set("Milotic", "", "Marvel Scale", "Bold", ["Scald", "Recover", "Ice Beam", "Protect"], [32, 0, 32, 0, 2, 0]);
const MARVC = set("Milotic", "", "Competitive", "Bold", ["Scald", "Recover", "Ice Beam", "Protect"], [32, 0, 32, 0, 2, 0]);
const TANK = set("Dondozo", "", "Unaware", "Impish", ["Wave Crash", "Earthquake", "Protect", "Curse"], [32, 0, 32, 0, 2, 0]);
const WALL = set("Roserade", "", "Natural Cure", "Calm", ["Sludge Bomb", "Giga Drain", "Protect", "Sleep Powder"], [32, 0, 2, 0, 32, 0]);

function boardOf(att, def, attExtra = {}, defExtra = {}, rules = {}) {
  const s = makeSolver(rules);
  const state = s.buildState({
    sides: [[row(att, { front: true, ...attExtra }), row(WALL, { front: true })],
      [row(def, { front: true, ...defExtra }), row(WALL, { front: true })]],
    field: {},
  });
  return { s, state, m: state.active[0][0], foe: state.active[1][0] };
}

/** The share of the TARGET's bar this attack takes, through `deal`, so the halving is included. */
function paid(att, def, slot, { attExtra = {}, defExtra = {}, mut = () => {}, rules = {} } = {}) {
  const { s, state, m, foe } = boardOf(att, def, attExtra, defExtra, rules);
  mut(m, foe, s);
  const before = foe.hp;
  const hit = s.t.hitOn(m, foe, slot, state.board);
  s.t.deal(m, foe, hit, [], false, m, null, state.board);
  return before - foe.hp;
}
/** What `applyStatus` does, which is the door this release fixes. */
const land = (status, share = 1) => (m, foe, s) => { s.t.applyStatus(m, status, share); };

// --------------------------------------------------------------------------------------- //
console.log("1. the module's own answers");
// --------------------------------------------------------------------------------------- //

ok("the rule ships OFF, because it moves published numbers", MID_RUN_DAMAGE === 0, String(MID_RUN_DAMAGE));
ok("the stamp is named", MID_RUN_DAMAGE_STAMP === "mid_run_damage", MID_RUN_DAMAGE_STAMP);
ok("the stamp carries the version", midRunDamageStamp(true, 1).mid_run_damage === 1);
ok("and nothing at all when off", Object.keys(midRunDamageStamp(false)).length === 0);

ok("the option reader keeps a version", midRunDamageOption(1) === 1 && midRunDamageOption(2) === 2);
ok("absent reads as the default", midRunDamageOption(undefined) === MID_RUN_DAMAGE);
ok("rubbish reads as the default", midRunDamageOption("yes") === MID_RUN_DAMAGE);
ok("0 and off read as off", midRunDamageOption(0) === 0 && midRunDamageOption("off") === 0
  && midRunDamageOption(false) === 0);

ok("the three Abilities are named for a guard to find",
  ["guts", "toxicboost", "flareboost"].every((a) => ABILITIES_NAMED.includes(a)), ABILITIES_NAMED.join(","));
ok("Marvel Scale is NOT one of them -- it was already right",
  !ABILITIES_NAMED.includes("marvelscale"));
ok("Quick Feet is not either -- V582 priced it, and on Speed not damage",
  !ABILITIES_NAMED.includes("quickfeet"));
ok("Facade is named as a move", MOVES_NAMED.includes("facade"), MOVES_NAMED.join(","));

ok("Guts takes any of the six", FED_BY_ABILITY.guts.length === 6);
ok("Toxic Boost takes only the two poisons",
  JSON.stringify(FED_BY_ABILITY.toxicboost) === JSON.stringify(["psn", "tox"]));
ok("Flare Boost takes only a burn",
  JSON.stringify(FED_BY_ABILITY.flareboost) === JSON.stringify(["brn"]));
ok("Facade takes the four the game's text names",
  JSON.stringify(FED_BY_MOVE.facade) === JSON.stringify(["brn", "psn", "tox", "par"]));
ok("...and NOT sleep or freeze, which cannot attack anyway",
  !FED_BY_MOVE.facade.includes("slp") && !FED_BY_MOVE.facade.includes("frz"));

ok("the predicate reads an Ability however it is spelled",
  damageFedBy("brn", "Guts") && damageFedBy("brn", "guts") && damageFedBy("brn", "GUTS"));
ok("and asks WHICH condition", damageFedBy("psn", "Toxic Boost") && !damageFedBy("brn", "Toxic Boost"));
ok("a move feeds it too", damageFedBy("par", "Immunity", [{ key: "facade" }]));
ok("an unrelated move does not", !damageFedBy("par", "Immunity", [{ key: "drainpunch" }]));
ok("nothing is fed with the rule off", !damageFedBy("brn", "Guts", [], false));
ok("a slot this model has no field for is refused", !damageFedBy("xyz", "Guts") && !damageFedBy("", "Guts"));

// --------------------------------------------------------------------------------------- //
console.log("2. the spelling table is the calculator's own, checked against solver.js");
// --------------------------------------------------------------------------------------- //

// A SECOND COPY ON PURPOSE -- `solver.js` imports from `tournament-test.js`, so a module that
// `tournament-test.js` imports cannot import `STATUS_EFFECTS` back. This is the check that makes
// the copy safe, and the reason the module says so in its own header.
for (const [kind, spec] of Object.entries(STATUS_EFFECTS)) {
  if (!spec.slot) continue;
  ok(`${kind} spells its slot as the calculator does`, MON_STATUS[spec.slot] === spec.mon,
    `${MON_STATUS[spec.slot]} vs ${spec.mon}`);
}
ok("and the table has every slot STATUS_EFFECTS does, and no more",
  Object.keys(MON_STATUS).sort().join(",")
  === Object.values(STATUS_EFFECTS).map((s) => s.slot).filter(Boolean).sort().join(","),
  Object.keys(MON_STATUS).join(","));

// --------------------------------------------------------------------------------------- //
console.log("3. the defect, and the fix, end to end");
// --------------------------------------------------------------------------------------- //

const OFF = { midRunDamageRule: 0 };
const ON = { midRunDamageRule: 1 };

{
  const clean = paid(GUTS, TANK, 0);
  const off = paid(GUTS, TANK, 0, { mut: land("poison"), rules: OFF });
  const on = paid(GUTS, TANK, 0, { mut: land("poison"), rules: ON });
  const onBoard = paid(GUTS, TANK, 0, { attExtra: { status: "poison" } });
  near("a clean Guts Conkeldurr's Drain Punch", clean, 0.2218, 0.004);
  near("a poison it was handed mid-run bought NOTHING", off, clean, 1e-9);
  near("...and now it is the board's own number", on, onBoard, 2e-3, `${on} vs ${onBoard}`);
  ok("which is a real gain and not a rounding", on / clean > 1.4, String(on / clean));
}
{
  const clean = paid(NOGUTS, TANK, 0);
  const off = paid(NOGUTS, TANK, 0, { mut: land("poison"), rules: OFF });
  const on = paid(NOGUTS, TANK, 0, { mut: land("poison"), rules: ON });
  near("THE CONTROL does not move with the rule on", on, off, 1e-9);
  near("...and is still the clean number, a poison costing it no damage", on, clean, 1e-9);
}
{
  const clean = paid(TOXB, TANK, 0);
  const on = paid(TOXB, TANK, 0, { mut: land("poison"), rules: ON });
  const onBoard = paid(TOXB, TANK, 0, { attExtra: { status: "poison" } });
  near("Toxic Boost + Facade reaches the board's number", on, onBoard, 2e-3);
  ok("which is the ~4x V577 measured from the other side", on / clean > 3.5, String(on / clean));
}
{
  // A BURN AND NOT A POISON. The only Ability Zangoose has that does not feed Facade is
  // Immunity, and Immunity REFUSES a poison outright -- `applyStatus` returns 0 and nothing
  // lands, so a poison here would measure the gate and not the move. The first draft of this
  // suite did exactly that and read 1.000x.
  const clean = paid(FACADE_ONLY, TANK, 0);
  const on = paid(FACADE_ONLY, TANK, 0, { mut: land("burn"), rules: ON });
  const onBoard = paid(FACADE_ONLY, TANK, 0, { attExtra: { status: "burn" } });
  near("Facade's own half, with no Ability feeding it", on, onBoard, 2e-3);
  ok("is the doubling the game's text promises", on / clean > 1.8 && on / clean < 2.2, String(on / clean));
  const blocked = paid(FACADE_ONLY, TANK, 0, { mut: land("poison"), rules: ON });
  near("...and Immunity really does refuse the poison, which is why", blocked, clean, 1e-9);
}

// --------------------------------------------------------------------------------------- //
console.log("4. the second half: deal stops halving what the calculator already has");
// --------------------------------------------------------------------------------------- //

{
  const clean = paid(FACADE_ONLY, TANK, 0);
  const off = paid(FACADE_ONLY, TANK, 0, { mut: land("burn"), rules: OFF });
  const on = paid(FACADE_ONLY, TANK, 0, { mut: land("burn"), rules: ON });
  const onBoard = paid(FACADE_ONLY, TANK, 0, { attExtra: { status: "burn" } });
  near("today a burned Facade user is HALVED", off, clean / 2, 2e-3, `${off} vs ${clean / 2}`);
  near("with the rule on it is the board's number", on, onBoard, 2e-3);
  // The number this guards against is 0.1732 -- the twin applied and `deal` halving anyway.
  ok("and NOT half of it, which is what two fixes undoing each other looks like",
    Math.abs(on - onBoard / 2) > 0.05, `${on} vs ${onBoard / 2}`);
}
ok("the predicate reads the calculator's own spelling",
  burnWasHandedToTheCalculator({ mon: { status: "Burned" } })
  && !burnWasHandedToTheCalculator({ mon: { status: "Poisoned" } })
  && !burnWasHandedToTheCalculator({ mon: {} }) && !burnWasHandedToTheCalculator(null));
ok("and answers no with the rule off",
  !burnWasHandedToTheCalculator({ mon: { status: "Burned" } }, false));

// --------------------------------------------------------------------------------------- //
console.log("5. bakedStatus is NOT written, so the chip is still paid");
// --------------------------------------------------------------------------------------- //

// THE TRAP THIS GUARDS. `bakedStatus` is the obvious fourth write -- `inflictItemStatus` makes
// it -- and with it set `endOfTurn` charged a poison 0.0000 instead of 0.1250, because it stands
// the per-turn payer down in favour of `Solver.residual`, which a Tournament Test does not run.
{
  const { s, state, m } = boardOf(GUTS, TANK, {}, {}, ON);
  s.t.applyStatus(m, "poison", 1);
  ok("the twin is in place", String(m.u?.mon?.status || "") === "Poisoned", String(m.u?.mon?.status));
  ok("and bakedStatus is NOT set", !m.bakedStatus, String(m.bakedStatus));
  // THE ROW AND ITS UNIT NEVER FALL OUT OF STEP, which `setItem` and `setAbility` also obey.
  // `statusUnit` rebuilds a kit of its OWN -- equal in content today, a DIFFERENT object -- so
  // leaving `m.k` on the old unit's kit moves no number now and would silently read a stale one
  // the day any kit field starts depending on a condition.
  ok("and the kit is the twin's own, not the old unit's", m.k === m.u.kit);
  const before = m.hp;
  s.t.endOfTurn(state.active, null, state.board);
  near("so endOfTurn still charges the sixteenth... or the eighth it has always charged",
    before - m.hp, 0.125, 1e-9);
}
{
  const { s, state, m } = boardOf(GUTS, TANK, {}, {}, OFF);
  s.t.applyStatus(m, "poison", 1);
  const before = m.hp;
  s.t.endOfTurn(state.active, null, state.board);
  near("exactly what it charged before this release", before - m.hp, 0.125, 1e-9);
}

// --------------------------------------------------------------------------------------- //
console.log("6. at certainty only, which is conditionOf's own convention");
// --------------------------------------------------------------------------------------- //

for (const share of [0.3, 0.5, 0.9, 0.999]) {
  const off = paid(GUTS, TANK, 0, { mut: land("poison", share), rules: OFF });
  const on = paid(GUTS, TANK, 0, { mut: land("poison", share), rules: ON });
  near(`a ${share} share keeps the number it has today`, on, off, 1e-9);
}
{
  const on = paid(GUTS, TANK, 0, { mut: land("poison", 1), rules: ON });
  const off = paid(GUTS, TANK, 0, { mut: land("poison", 1), rules: OFF });
  ok("and a whole one does not", Math.abs(on - off) > 0.05, `${on} vs ${off}`);
}
{
  // Two helpings of a 0.6 poison reach certainty, because `applyStatus` takes min(chance, free).
  const twice = (m, foe, s) => { s.t.applyStatus(m, "poison", 0.6); s.t.applyStatus(m, "poison", 0.6); };
  const on = paid(GUTS, TANK, 0, { mut: twice, rules: ON });
  const once = paid(GUTS, TANK, 0, { mut: land("poison", 0.6), rules: ON });
  ok("so a second helping of a partial share reaches it", on > once + 0.05, `${on} vs ${once}`);
}

// --------------------------------------------------------------------------------------- //
console.log("7. Toxic Spikes, which is how certainty arrives in ONE step");
// --------------------------------------------------------------------------------------- //

{
  const src = readFileSync(join(root, "builder", "tournament-test.js"), "utf8");
  ok("the hazard still lands a CERTAIN poison",
    src.includes('this.applyStatus(m, toxic >= 2 ? "toxic" : "poison", 1)'),
    "if this moved, re-measure what reaches certainty in one step");
}

// --------------------------------------------------------------------------------------- //
console.log("8. the defender side was already right and does not move");
// --------------------------------------------------------------------------------------- //

{
  const clean = paid(TANK, MARVEL, 0);
  const off = paid(TANK, MARVEL, 0, { mut: (m, foe, s) => s.t.applyStatus(foe, "burn", 1), rules: OFF });
  const on = paid(TANK, MARVEL, 0, { mut: (m, foe, s) => s.t.applyStatus(foe, "burn", 1), rules: ON });
  const onBoard = paid(TANK, MARVEL, 0, { defExtra: { status: "burn" } });
  near("Marvel Scale was ALREADY right for a mid-run burn", off, onBoard, 2e-3, `${off} vs ${onBoard}`);
  near("and this release does not touch it", on, off, 1e-9);
  ok("it really is doing something, so the two checks above mean something",
    clean > off + 0.03, `${clean} vs ${off}`);
  const ctrl = paid(TANK, MARVC, 0, { mut: (m, foe, s) => s.t.applyStatus(foe, "burn", 1), rules: ON });
  near("and the same Pokemon without it is unaffected either way", ctrl, paid(TANK, MARVC, 0), 1e-9);
}

// --------------------------------------------------------------------------------------- //
console.log("9. nothing else in the engine moves");
// --------------------------------------------------------------------------------------- //

{
  const abilities = new Set();
  for (const sp of appData.species) for (const f of sp.forms || []) {
    for (const a of f.abilities || []) abilities.add(a);
  }
  let moved = 0;
  const movers = [];
  for (const ability of abilities) {
    const mon = set("Conkeldurr", "", ability, "Adamant", PUNCH, [32, 32, 0, 0, 2, 0]);
    const off = paid(mon, TANK, 0, { mut: land("poison"), rules: OFF });
    const on = paid(mon, TANK, 0, { mut: land("poison"), rules: ON });
    if (Math.abs(on - off) > 1e-9) { moved += 1; movers.push(ability); }
  }
  // TWO, and both are meant to: Guts takes any condition and Toxic Boost takes a poison. Flare
  // Boost would be a third if any Pokemon in this game had it, and Facade is a move rather than
  // an Ability so it cannot appear in this sweep at all.
  ok("exactly Guts and Toxic Boost move on a mid-run poison, and nothing else",
    moved === 2 && movers.slice().sort().join(",") === "Guts,Toxic Boost",
    `${moved} moved: ${movers.join(", ")}`);
  console.log(`   (${abilities.size} Abilities tried, ${moved} moved: ${movers.join(", ") || "none"})`);
}

// --------------------------------------------------------------------------------------- //
console.log("10. how far it reaches, which is why the rule ships OFF");
// --------------------------------------------------------------------------------------- //

{
  // COUNTED LIVE, never pinned: V582 measured Guts at ZERO ranked sets on 4 Dec and it is not
  // zero now. A refresh moves these within the day (`pct-tests-pinned-to-bundled-meta`), so a
  // pinned figure would turn this suite red for no defect.
  const sets = read("data", "builder", "pokemon-sets.json").sets;
  const knownText = readFileSync(join(root, "data", "builder", "known-teams.json"), "utf8");
  const holders = {};
  for (const sp of appData.species) for (const f of sp.forms || []) {
    for (const a of f.abilities || []) (holders[a] ||= new Set()).add(sp.name);
  }
  const ranked = (ability) => {
    let n = 0;
    for (const fmt of Object.values(sets)) for (const rows of Object.values(fmt)) {
      for (const r of rows) if (String(r.ability || "") === ability) n += 1;
    }
    return n;
  };
  ok("the file really does name Abilities", knownText.indexOf('"Guts"') !== -1,
    "if this fails every count below proves nothing");
  const gutsHolders = holders.Guts ? holders.Guts.size : 0;
  ok("Guts has holders in this game", gutsHolders > 0, String(gutsHolders));
  ok("Marvel Scale's one holder is Milotic",
    holders["Marvel Scale"] && holders["Marvel Scale"].has("Milotic"));
  ok("Flare Boost still has NO holder at all, so its branch cannot fire",
    !holders["Flare Boost"], String(holders["Flare Boost"] && [...holders["Flare Boost"]]));
  console.log(`   (Guts: ${gutsHolders} holders, ${ranked("Guts")} ranked sets,`
    + ` ${knownText.split('"Guts"').length - 1} registered-team mentions)`);
  console.log(`   (Toxic Boost: ${holders["Toxic Boost"] ? holders["Toxic Boost"].size : 0} holders,`
    + ` ${ranked("Toxic Boost")} ranked sets)`);
}

// --------------------------------------------------------------------------------------- //
console.log("11. the wiring");
// --------------------------------------------------------------------------------------- //

{
  const src = readFileSync(join(root, "builder", "tournament-test.js"), "utf8");
  ok("the rule is a constructor option", src.includes("midRunDamageRule = MID_RUN_DAMAGE"));
  ok("read through the module's own reader", src.includes("midRunDamageOption(midRunDamageRule)"));
  ok("and kept as a flag", src.includes("this.midRunDamageOn = this.midRunDamageRule >= 1"));
  ok("applyStatus tells the damage side on both of its exits",
    (src.match(/this\.tellTheDamageSide\(target, field\)/g) || []).length === 2,
    "the berry path returns early, so it needs its own call");
  ok("the twin is V577's, not a second mechanism", src.includes("this.statusUnit(target.u, MON_STATUS[field])"));
  ok("and bakedStatus is never written by it",
    !/tellTheDamageSide[\s\S]{0,900}?target\.bakedStatus\s*=/.test(src));
  ok("deal asks whether the calculator already has the burn",
    src.includes("burnWasHandedToTheCalculator(att.u, this.midRunDamageOn)"));

  const worker = readFileSync(join(root, "builder", "analysis-worker.js"), "utf8");
  ok("the Solver and the played game both ask for version 1",
    (worker.match(/midRunDamageRule: 1/g) || []).length === 2,
    "the default is 0, so these two have to say so explicitly");
}

// --------------------------------------------------------------------------------------- //
if (failures.length) {
  console.log(`\nFAIL  ${checked} checks, ${failures.length} failed:`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`\nok  ${checked} checks`);
