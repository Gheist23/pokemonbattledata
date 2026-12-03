// V578: Fake Out and redirection cover a turn the partner really spends.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites pass
// `protectedTurnRule` from the recording's `protected_turn` stamp (0 without one) and none of them
// exercises it ON. Section 5 asserts they still do.
//
// What it pins -- the app's own cases (tests/test_protected_turn_v578.py):
//   1. the rule: a field an Ability sets on entry is no turn, whatever the spelling; a move that
//      only re-sets the Ability's own field is none either; a field move is; the other four rungs
//      are unchanged and named; judging drops, renames and never mutates;
//   2. the switch: absent means production, 0/"off" means off;
//   3. the defect and the seam, at their source: the board-control block still credits any field
//      under fixed text (when that is fixed upstream this goes red and the rule can go), and the
//      rule runs on V252's sorted list before V402 and V465;
//   4. live, on the owner's team: Mega Raichu Y's Fake Out no longer covers Grassy Surge
//      Rillaboom, that pair scores lower, the Tailwind lines are kept and renamed at the same
//      score, and nothing else moves;
//   5. the recorded suites replay with the rule off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import {
  COUNTS, FIELD_PLAN, PROTECTED_TURN, PROTECTED_TURN_STAMP, SCREENS, SET_UP, SPEED_CONTROL, SPREAD_ATTACK,
  judgeTurns, protectedTurn, protectedTurnOption, resetCounts,
} from "../builder/protected-turn.js";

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

// --- 1. the rule -------------------------------------------------------------------------------

const TABLES = {
  setup: new Set(["swords dance", "nasty plot", "tailwind", "trick room"]),
  speed: ["tailwind", "trick room", "icy wind", "electroweb"],
  setterMove: { "rain dance": "Rain", "sunny day": "Sun", "grassy terrain": "Grassy Terrain", "electric terrain": "Electric Terrain" },
  spread: new Set(["heat wave", "rock slide", "hyper voice"]),
};
const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const mon = (name, moves, extra = {}) => {
  const keys = new Set(moves.map(norm));
  return {
    name, moves, move_keys: keys, ability: extra.ability || "",
    has_setup: [...keys].some((k) => TABLES.setup.has(k)),
    speed_modes: new Set([...keys].filter((k) => TABLES.speed.includes(k))),
    screen_moves: new Set([...keys].filter((k) => ["reflect", "light screen", "aurora veil"].includes(k))),
    is_fragile: false, damage_pressure: true, ...extra,
  };
};
const fakeOutRow = (supporter, beneficiary) => ({ title: `${supporter}'s Fake Out creates ${beneficiary}'s setup turn`, detail: "old", impact: 9, enabler: supporter, beneficiary, mechanism: "positioning" });
const redirectRow = (move, supporter, beneficiary) => ({ title: `${move} protects ${beneficiary}'s key turn`, detail: "old", impact: 11, enabler: supporter, beneficiary, mechanism: "positioning" });

{
  const rillaboom = mon("Rillaboom", ["Grassy Glide", "Fake Out", "High Horsepower", "Wood Hammer"], { ability: "Grassy Surge" });
  ok("1 a field the Ability sets on entry is no turn", protectedTurn(rillaboom, TABLES, ["Grassy Terrain", "Grassy"]) === null);
  for (const [ability, field] of [["Drizzle", "Rain"], ["Drought", "Sun"], ["Sand Stream", "Sand"], ["Snow Warning", "Snow"], ["Psychic Surge", "Psychic"]]) {
    ok(`1 ${ability} is no turn`, protectedTurn(mon("Setter", ["Protect", "Hyper Voice"], { ability }), TABLES, [field]) === null);
  }
  ok("1 a move that only re-sets its own field is no turn", protectedTurn(mon("Pelipper", ["Rain Dance", "Hurricane"], { ability: "Drizzle" }), TABLES, ["Rain"]) === null);
  ok("1 V303's \"Grassy\" is the move table's \"Grassy Terrain\"", protectedTurn(mon("Rillaboom", ["Grassy Terrain", "Wood Hammer"]), TABLES, ["Grassy"]) === null);
  ok("1 a field set by a move is a turn", same(protectedTurn(mon("Setter", ["Rain Dance", "Thunderbolt"]), TABLES, ["Electric"]), [FIELD_PLAN, "Rain Dance"]));
  ok("1 a field move with no Ability", same(protectedTurn(mon("Setter", ["Sunny Day", "Heat Wave"]), TABLES, []), [FIELD_PLAN, "Sunny Day"]));
  ok("1 Tailwind is set-up, named", same(protectedTurn(mon("Salamence-Mega", ["Hyper Voice", "Tailwind", "Protect"]), TABLES), [SET_UP, "Tailwind"]));
  ok("1 the first setup move by key", same(protectedTurn(mon("X", ["Swords Dance", "Tailwind"]), TABLES), [SET_UP, "Swords Dance"]));
  ok("1 speed control, named", same(protectedTurn(mon("X", ["Icy Wind", "Protect"]), TABLES), [SPEED_CONTROL, "Icy Wind"]));
  ok("1 screens, named", same(protectedTurn(mon("X", ["Light Screen", "Reflect"]), TABLES), [SCREENS, "Light Screen"]));
  ok("1 a fragile spread attacker, named", same(protectedTurn(mon("X", ["Heat Wave", "Protect"], { is_fragile: true }), TABLES), [SPREAD_ATTACK, "Heat Wave"]));
  ok("1 not fragile, no turn", protectedTurn(mon("X", ["Heat Wave", "Protect"]), TABLES) === null);
  ok("1 nothing at all, no turn", protectedTurn(mon("X", ["Close Combat", "Protect"]), TABLES) === null);

  const raichu = mon("Raichu-Mega-Y", ["Zap Cannon", "Focus Blast", "Protect", "Fake Out"], { ability: "No Guard" });
  const other = { title: "Rillaboom enables Raichu-Mega-Y with Grassy Terrain", detail: "d", impact: 11, enabler: "Rillaboom", beneficiary: "Raichu-Mega-Y", mechanism: "field" };
  const rows = [other, fakeOutRow("Raichu-Mega-Y", "Rillaboom")];
  const frozen = JSON.stringify(rows);
  resetCounts();
  const [kept, dropped, renamed] = judgeTurns(rows, { "Raichu-Mega-Y": raichu, Rillaboom: rillaboom }, TABLES, { Rillaboom: ["Grassy Terrain", "Grassy"] });
  ok("1 the phantom turn is dropped", dropped === 1 && renamed === 0 && same(kept, [other]), JSON.stringify(kept));
  ok("1 the input is not mutated", JSON.stringify(rows) === frozen);
  ok("1 the counts say so", COUNTS.pairs === 1 && COUNTS.dropped === 1, JSON.stringify(COUNTS));

  const salamence = mon("Salamence-Mega", ["Hyper Voice", "Draco Meteor", "Tailwind", "Protect"]);
  const [named, d2, r2] = judgeTurns([fakeOutRow("Raichu-Mega-Y", "Salamence-Mega"), redirectRow("Follow Me", "Raichu-Mega-Y", "Salamence-Mega")], { "Raichu-Mega-Y": raichu, "Salamence-Mega": salamence }, TABLES, {});
  ok("1 a real turn is kept and renamed", d2 === 0 && r2 === 2);
  ok("1 the Fake Out title names the move", named[0].title === "Raichu-Mega-Y's Fake Out covers Salamence-Mega's Tailwind turn", named[0].title);
  ok("1 the Fake Out detail names the move", named[0].detail.includes("can safely set up with Tailwind"), named[0].detail);
  ok("1 the redirection row too", named[1].title === "Follow Me protects Salamence-Mega's Tailwind turn" && named[1].detail === "Raichu-Mega-Y redirects single-target attacks while Salamence-Mega can set up with Tailwind.", JSON.stringify(named[1]));

  const plain = [{ title: "Helping Hand amplifies X's real damage pressure", mechanism: "damage", enabler: "A", beneficiary: "X", impact: 8 }];
  const [back, d3, r3] = judgeTurns(plain, {}, TABLES, {});
  ok("1 nothing to judge is left alone", back === plain && d3 === 0 && r3 === 0);
}

// --- 2. the switch -----------------------------------------------------------------------------

ok("2 absent means production", protectedTurnOption(undefined) === PROTECTED_TURN && protectedTurnOption(null) === PROTECTED_TURN);
for (const off of [0, false, "0", "off", "false", "no", "none", ""]) ok(`2 ${JSON.stringify(off)} is off`, protectedTurnOption(off) === 0);
ok("2 a stamp of 1 is on", protectedTurnOption(1) === 1);
ok("2 the stamp key is the app's", PROTECTED_TURN_STAMP === "protected_turn");

// --- 3. the defect and the seam, at their source -----------------------------------------------

{
  const source = readFileSync(join(root, "builder", "team-synergy.js"), "utf8");
  const pair = source.slice(source.indexOf("  pair(a, b, {"), source.indexOf("\n  team(team, options"));
  // When the ladder is fixed upstream these go red, and the rule can be removed.
  ok("3 the ladder still credits any field", pair.includes('else if (beneficiary.fields.size) action = "establish its field plan";'));
  ok("3 the Fake Out title is still fixed text", pair.includes("addInteraction(`${supporter.name}'s Fake Out creates ${beneficiary.name}'s setup turn`"));
  ok("3 the redirection title is still fixed text", pair.includes("addInteraction(`${move} protects ${beneficiary.name}'s key turn`"));
  ok("3 the profile still mixes the Ability's field in", pair.length > 0 && source.includes("if (this.setterAbility[ak]) fields.add(this.setterAbility[ak]);"));
  const sorted = pair.indexOf("let rows = stableSorted(interactions, byImpactThenTitle);");
  const rule = pair.indexOf("judgeTurns(rows,");
  const v402 = pair.indexOf("// V402:");
  const v465 = pair.indexOf("// V465:");
  ok("3 the rule runs on V252's sorted list, before V402 and V465", sorted > 0 && rule > sorted && rule < v402 && v402 < v465, [sorted, rule, v402, v465].join(" "));
}

// --- 4. live, on the owner's team --------------------------------------------------------------

{
  const data = new BuilderData(appData);
  data.ingestMeta("Doubles", metaData);
  const engine = new DamageEngine(appData);
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, top_meta: 30 });
  const set = (s, f, i, a, n, b, m) => ({ species: s, form: f || s, item: i, ability: a, nature: n, bonuses: b, moves: m });
  const TEAM = [
    set("Salamence", "Salamence-Mega", "Salamencite", "Aerilate", "Timid", [32, 0, 2, 0, 0, 32], ["Hyper Voice", "Draco Meteor", "Tailwind", "Protect"]),
    set("Raichu", "Raichu-Mega-Y", "Raichunite Y", "No Guard", "Timid", [32, 0, 11, 0, 0, 23], ["Zap Cannon", "Focus Blast", "Protect", "Fake Out"]),
    set("Rillaboom", "", "Assault Vest", "Grassy Surge", "Adamant", [32, 15, 2, 0, 11, 6], ["Grassy Glide", "Fake Out", "High Horsepower", "Wood Hammer"]),
    set("Sneasler", "", "Mental Herb", "Unburden", "Adamant", [2, 32, 0, 0, 0, 32], ["Dire Claw", "Close Combat", "Rock Slide", "Protect"]),
    set("Primarina", "", "Leftovers", "Liquid Voice", "Modest", [32, 0, 18, 1, 0, 15], ["Moonblast", "Hyper Voice", "Haze", "Protect"]),
    set("Heatran", "", "Life Orb", "Flash Fire", "Modest", [32, 0, 11, 15, 0, 8], ["Earth Power", "Flash Cannon", "Heat Wave", "Protect"]),
  ];
  const run = (extra) => {
    const ev = new TeamEvaluator(data, engine, "Doubles", settings, extra);
    ev.setMetaRecords(metaData.pokemon || []);
    const evaluation = new TeamEvaluation(ev);
    const team = evaluation.slots(TEAM);
    return evaluation.synergy.team(team, { threats: [], format: "Doubles" });
  };
  const on = run({});
  const off = run({ protectedTurnRule: 0 });
  const byKey = (result) => Object.fromEntries((result.pairs || []).map((p) => [`${p.first} + ${p.second}`, p]));
  const [pOn, pOff] = [byKey(on), byKey(off)];
  const positioning = (p) => (p.interactions || []).filter((r) => r.mechanism === "positioning").map((r) => r.title).sort();
  const key = Object.keys(pOn).find((k) => k.includes("Raichu") && k.includes("Rillaboom"));
  ok("4 the pair is there", Boolean(key), Object.keys(pOn).join(" | "));
  if (key) {
    ok("4 switched off, the phantom turn shows", positioning(pOff[key]).includes("Raichu-Mega-Y's Fake Out creates Rillaboom's setup turn"), JSON.stringify(positioning(pOff[key])));
    ok("4 switched on, it is gone", !positioning(pOn[key]).some((t) => t.includes("Rillaboom's")), JSON.stringify(positioning(pOn[key])));
    ok("4 the pair scores lower for it", pOn[key].score < pOff[key].score, `${pOn[key].score} vs ${pOff[key].score}`);
    ok("4 the count follows the list", pOn[key].interaction_count === pOn[key].interactions.length && pOn[key].interaction_count === pOff[key].interaction_count - 1, `${pOn[key].interaction_count} vs ${pOff[key].interaction_count}`);
  }
  for (const supporter of ["Raichu-Mega-Y", "Rillaboom"]) {
    const k = Object.keys(pOn).find((name) => name.includes(supporter) && name.includes("Salamence"));
    ok(`4 ${supporter}'s Tailwind line is kept and renamed`, Boolean(k) && positioning(pOn[k]).includes(`${supporter}'s Fake Out covers Salamence-Mega's Tailwind turn`), k && JSON.stringify(positioning(pOn[k])));
    ok(`4 ${supporter}'s rename moves no number`, Boolean(k) && pOn[k].score === pOff[k].score, k && `${pOn[k].score} vs ${pOff[k].score}`);
  }
  for (const k of Object.keys(pOn)) {
    if (k !== key) ok(`4 ${k} does not move`, pOn[k].score === pOff[k].score, `${pOn[k].score} vs ${pOff[k].score}`);
  }
  ok("4 the team's Synergy does not rise", on.score <= off.score, `${on.score} vs ${off.score}`);
}

// --- 5. the recorded suites replay with the rule off -------------------------------------------

for (const suite of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs", "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
  const text = readFileSync(join(here, suite), "utf8");
  ok(`5 ${suite} passes the protected_turn stamp`, /protectedTurnRule:\s*testCase\?\.record\?\.rules\?\.protected_turn \?\? testCase\?\.rules\?\.protected_turn(?: \?\? evalCase\?\.record\?\.rules\?\.protected_turn)? \?\? 0/.test(text));
}
ok("5 run-item-clause-ranking.mjs replays its named list with the rule off", /protectedTurnRule: 0/.test(readFileSync(join(here, "run-item-clause-ranking.mjs"), "utf8")));

console.log(`${checked} checked, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
