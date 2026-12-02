// V572 + V573: the 2 Dec 2026 balance patch and the Regulation M-D Pokemon, on the website.
//
//   node tests/run-balance-patch.mjs
//
// What is checked here:
//   * app-data.json carries the patched accuracies, and the engine's `balancePatch` option
//     restores the old ones for a recording made before the patch (the seven replay runners
//     read `rules.balance_patch`; this checks the option itself, both fields it touches, and
//     that it never leaks into a move the patch did not name);
//   * move-effects.json carries Rock Slide's 20% flinch;
//   * the new learnset moves reached the builder's learnsets;
//   * Heatran, Dondozo and Tatsugiri are in the data with both Mega Stones, and resolve;
//   * the turn engine reads Mega Tatsugiri's +1 Sp. Atk on entry for its holder alone.
//
// The Companion pins the same numbers (tests/test_balance_patch_v572.py, test_md_pokemon_v573.py),
// including that `PRE_BALANCE_PATCH_V572` below matches its own table.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, makeMon, PRE_BALANCE_PATCH_V572 } from "../builder/engine.js";
import { TournamentTest } from "../builder/tournament-test.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const effects = JSON.parse(readFileSync(join(root, "data", "builder", "move-effects.json"), "utf8"));

let checked = 0;
const failures = [];
const notes = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

// --- V572: accuracy, with and without the stamp ------------------------------------------------

const PATCHED = { "Rock Slide": 95, Screech: 100, "Metal Sound": 100, "Steel Wing": 100, "Frost Breath": 100 };
const on = new DamageEngine(appData);
const off = new DamageEngine(appData, { balancePatch: false });
ok("the rule is on by default", on.balancePatch === true && off.balancePatch === false);
for (const [name, accuracy] of Object.entries(PATCHED)) {
  ok(`${name}: app-data carries the patched accuracy`, appData.moves[name].acc === accuracy && appData.moves[name].accuracy === accuracy,
    `${appData.moves[name].acc}/${appData.moves[name].accuracy}`);
  ok(`${name}: the engine reads it`, on.moveAccuracyPercent(name, {}) === accuracy && on.moveMeta({ move_name: name }).accuracy === accuracy);
  const before = PRE_BALANCE_PATCH_V572[name];
  ok(`${name}: an unstamped recording replays with ${before.acc}`,
    off.moveAccuracyPercent(name, {}) === before.acc && off.moveMeta({ move_name: name }).accuracy === before.accuracy);
}
for (const name of ["Flamethrower", "Rock Tomb", "Stone Edge", "Hydro Pump"]) {
  ok(`${name}: untouched by the switch`, on.moveAccuracyPercent(name, {}) === off.moveAccuracyPercent(name, {}));
}
// The memoised base is shared: flipping the switch must not write the old value into it.
off.moveMeta({ move_name: "Rock Slide" });
ok("the switch never writes into the shared move record", on.moveMeta({ move_name: "Rock Slide" }).accuracy === 95);
ok("Rock Slide's text says 20%", /20% chance/.test(appData.moves["Rock Slide"].description));
ok("Rock Slide flinches 20% in move-effects.json",
  (effects.moves.rockslide || []).some((fx) => fx.op === "flinch" && Number(fx.chance) === 20),
  JSON.stringify(effects.moves.rockslide));

const learns = (key, move) => (appData.learnsets[key] || []).includes(move);
for (const [key, move] of [["Absol|Absol", "Psych Up"], ["Absol|Mega Absol Z", "Psych Up"], ["Rotom|Rotom", "Psych Up"],
  ["Emboar|Emboar", "Slack Off"], ["Hydreigon|Hydreigon", "Roost"], ["Emolga|Emolga", "Tailwind"],
  ["Umbreon|Umbreon", "Wonder Room"], ["Umbreon|Umbreon", "Play Rough"], ["Leafeon|Leafeon", "Play Rough"]]) {
  ok(`${key} learns ${move}`, learns(key, move));
}

// --- V573: the M-D Pokemon -------------------------------------------------------------------

const species = new Map(appData.species.map((entry) => [entry.name, entry]));
for (const name of ["Heatran", "Dondozo", "Tatsugiri"]) ok(`${name} is in the builder data`, species.has(name));
const formsOf = (name) => (species.get(name)?.forms || []).map((form) => form.form);
ok("Heatran has its Mega", JSON.stringify(formsOf("Heatran")) === JSON.stringify(["Heatran", "Mega Heatran"]), formsOf("Heatran").join());
ok("Tatsugiri has its Mega", JSON.stringify(formsOf("Tatsugiri")) === JSON.stringify(["Tatsugiri", "Mega Tatsugiri"]), formsOf("Tatsugiri").join());
ok("both stones are Mega Stones", ["Heatranite", "Tatsugirinite"].every((stone) => appData.items.some((item) => item.name === stone && item.mega)));
// 58 since V574: the game's own Champions learnset (Serebii) adds Magma Storm, Payback, Round,
// Self-Destruct, Snore and Uproar to the 52 V573 approximated from an older move pool.
ok("Heatran learns 58 moves and no Tera Blast", (appData.learnsets["Heatran|Heatran"] || []).length === 58
  && !learns("Heatran|Heatran", "Tera Blast"), String((appData.learnsets["Heatran|Heatran"] || []).length));
for (const [holder, stone, form, ability] of [["Heatran", "Heatranite", "Mega Heatran", "Water Compaction"],
  ["Tatsugiri", "Tatsugirinite", "Mega Tatsugiri", "Special Order"]]) {
  const mon = makeMon({ pokemon_name: holder, form_name: holder, item: stone, ability: "", nature_name: "Modest" });
  const effective = on.effectiveMegaMon(mon);
  ok(`${stone} makes ${form}`, effective.form_name === form && effective.ability === ability, `${effective.form_name} / ${effective.ability}`);
}
const megaHeatran = on.finalStats(makeMon({ pokemon_name: "Heatran", form_name: "Heatran", item: "Heatranite", ability: "", nature_name: "Hardy" }));
ok("Mega Heatran's level-50 stats", JSON.stringify(megaHeatran) === JSON.stringify({ hp: 166, attack: 140, defense: 126, sp_attack: 195, sp_defense: 161, speed: 87 }),
  JSON.stringify(megaHeatran));

// The turn engine's entry boost, read straight off the shipped effect table.
const fx = { abilityEffects: effects.abilities, abilityOp: TournamentTest.prototype.abilityOp };
const boost = TournamentTest.prototype.entrySelfStageOf.call(fx, "specialorder");
ok("Mega Tatsugiri's Ability is +1 Sp. Atk on its holder", boost?.field === "spa" && boost?.by === 1, JSON.stringify(boost));
ok("Supersweet Syrup's foe-side entry drop is not read as a self boost",
  TournamentTest.prototype.entrySelfStageOf.call(fx, "supersweetsyrup") === null);
const events = [];
const holder = { k: { entrySelfStage: boost }, spa: 0, out: false, s: 0, tag: "a", u: { name: "Mega Tatsugiri" } };
const partner = { k: {}, spa: 0, out: false, s: 0, tag: "b", u: { name: "Dondozo" } };
TournamentTest.prototype.raiseOnEntry.call({ abilityOpsOn: true }, holder, events);
ok("it raises the holder", holder.spa === 1 && partner.spa === 0, `${holder.spa}/${partner.spa}`);
ok("and the page is told what moved", events.length === 1 && events[0].kind === "entryboost"
  && events[0].stages[0].moved[0].stat === "spa", JSON.stringify(events));
holder.spa = 6;
TournamentTest.prototype.raiseOnEntry.call({ abilityOpsOn: true }, holder, events);
ok("never above +6, and silent when nothing moved", holder.spa === 6 && events.length === 1);
TournamentTest.prototype.raiseOnEntry.call({ abilityOpsOn: false }, partner, events);
ok("off with the Ability-ops rule", partner.spa === 0);
notes.push(`Mega Heatran ${JSON.stringify(megaHeatran)}`);

for (const note of notes) console.log(note);
if (failures.length) {
  console.error(`\n${failures.length} of ${checked} checks failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\n${checked} checks, all passed.`);
