// V574: the rest of the Regulation M-D roster (2 Dec 2026) on the website.
//
//   node tests/run-md-roster.mjs
//
// V573 added Heatran, Dondozo and Tatsugiri the day before the regulation started. This holds the
// rest of Serebii's "Newly Useable Pokemon" list for Regulation M-D in place: twenty species, Mega
// Latias and Mega Latios, Greninja's Battle Bond form, eight new held items, Mega Tatsugiri's
// Ability under its real name (Special Order), Toxic Boost at x2 (Champions' value), and the pages
// that carry all of it -- one preview per new Pokemon, the item pages and the regulation's own
// landing page. The Companion pins the same data (tests/test_md_roster_v574.py).
//
// The generated-page checks read files on disk: run `node tools/generate-manifest.mjs` first.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, makeContext, makeMon } from "../builder/engine.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const effects = JSON.parse(readFileSync(join(root, "data", "builder", "move-effects.json"), "utf8"));
const descriptions = JSON.parse(readFileSync(join(root, "tools", "effect-descriptions.json"), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

const NEW_SPECIES = ["Grumpig", "Flygon", "Zangoose", "Seviper", "Kecleon", "Regirock", "Regice", "Registeel",
  "Latias", "Latios", "Porygon-Z", "Regigigas", "Cryogonal", "Cobalion", "Terrakion", "Virizion",
  "Regieleki", "Regidrago", "Grafaiai", "Flamigo"];
const NEW_ITEMS = ["Choice Band", "Choice Specs", "Toxic Orb", "Flame Orb", "Weakness Policy", "Assault Vest",
  "Adrenaline Orb", "Mirror Herb"];
const NEW_STONES = ["Latiasite", "Latiosite"];

// --- the builder data --------------------------------------------------------------------------

const species = new Map(appData.species.map((entry) => [entry.name, entry]));
const formsOf = (name) => (species.get(name)?.forms || []).map((form) => form.form);
for (const name of NEW_SPECIES) {
  ok(`${name} is in the builder data`, species.has(name));
  ok(`${name} has a learnset`, (appData.learnsets[`${name}|${name}`] || []).length > 30,
    String((appData.learnsets[`${name}|${name}`] || []).length));
}
ok("Latias has its Mega", JSON.stringify(formsOf("Latias")) === JSON.stringify(["Latias", "Mega Latias"]), formsOf("Latias").join());
ok("Latios has its Mega", JSON.stringify(formsOf("Latios")) === JSON.stringify(["Latios", "Mega Latios"]), formsOf("Latios").join());
ok("Greninja has the Battle Bond form between the base and the Mega",
  JSON.stringify(formsOf("Greninja")) === JSON.stringify(["Greninja", "Greninja Battle Bond", "Mega Greninja"]), formsOf("Greninja").join());
const bond = species.get("Greninja")?.forms.find((form) => form.form === "Greninja Battle Bond");
ok("Battle Bond Greninja has Battle Bond and Greninja's stats",
  JSON.stringify(bond?.abilities) === JSON.stringify(["Battle Bond"])
    && JSON.stringify(bond?.stats) === JSON.stringify(species.get("Greninja").forms[0].stats), JSON.stringify(bond));
for (const item of [...NEW_ITEMS, ...NEW_STONES]) {
  ok(`${item} is an item in the builder`, appData.items.some((entry) => entry.name === item && entry.mega === NEW_STONES.includes(item)));
}
for (const ability of ["Battle Bond", "Color Change", "Costar", "Special Order"]) {
  ok(`${ability} is in the Ability list`, appData.abilities.includes(ability));
}
ok("the placeholder Ability is gone", !appData.abilities.includes("Unannounced Ability"));

// Moves nobody learned until now came out of the exporter as placeholders (Normal, physical, 80).
for (const [move, type, category] of [["Magma Storm", "Fire", "special"], ["Mist Ball", "Psychic", "special"],
  ["Luster Purge", "Psychic", "special"], ["Thunder Cage", "Electric", "special"], ["Dragon Energy", "Dragon", "special"],
  ["Order Up", "Dragon", "physical"]]) {
  const meta = appData.moves[move] || {};
  ok(`${move} is ${type} ${category}`, meta.type === type && meta.category === category, `${meta.type} ${meta.category}`);
}

// --- the engine --------------------------------------------------------------------------------

const engine = new DamageEngine(appData);
for (const [holder, form, stone, mega] of [["Latias", "Latias", "Latiasite", "Mega Latias"], ["Latios", "Latios", "Latiosite", "Mega Latios"],
  ["Greninja", "Greninja Battle Bond", "Greninjite", "Mega Greninja"]]) {
  const effective = engine.effectiveMegaMon(makeMon({ pokemon_name: holder, form_name: form, item: stone, nature_name: "Hardy" }));
  ok(`${form} holding ${stone} is ${mega}`, effective.form_name === mega, `${effective.form_name} / ${effective.ability}`);
}
const megaLatias = engine.finalStats(makeMon({ pokemon_name: "Latias", form_name: "Latias", item: "Latiasite", nature_name: "Hardy" }));
ok("Mega Latias' level-50 stats", JSON.stringify(megaLatias) === JSON.stringify({ hp: 155, attack: 120, defense: 140, sp_attack: 160, sp_defense: 170, speed: 130 }),
  JSON.stringify(megaLatias));

// Toxic Boost doubles Attack in Champions (x1.5 in the main series).
const zangoose = (ability) => makeMon({ pokemon_name: "Zangoose", form_name: "Zangoose", ability, status: "Poisoned",
  nature_name: "Adamant", bonuses: [0, 32, 0, 0, 0, 32] });
const target = makeMon({ pokemon_name: "Garchomp", form_name: "Garchomp", ability: "Rough Skin", nature_name: "Hardy" });
const low = (attacker) => Number(String(engine.calculate(attacker, target, makeContext({ move_name: "Close Combat" })).range).split("-")[0]);
const ratio = low(zangoose("Toxic Boost")) / low(zangoose("Immunity"));
ok("Toxic Boost doubles a poisoned Zangoose's Close Combat", ratio >= 1.95 && ratio <= 2.05, ratio.toFixed(3));
ok("the stat display doubles it too (calc-model)",
  /ability === "toxic boost" && \["Poisoned", "Badly Poisoned"\]\.includes\(status\)\) extra\.attack\.push\(\["", 2\.0\]\)/
    .test(readFileSync(join(root, "builder", "calc-model.js"), "utf8")));

// The turn engine's tables: Special Order under its own key, Battle Bond once per battle.
ok("Special Order is +1 Sp. Atk on entry", JSON.stringify(effects.abilities.specialorder)
  === JSON.stringify([{ op: "entry_stage", target: "self", stat: "sp_attack", amount: 1 }]), JSON.stringify(effects.abilities.specialorder));
ok("no placeholder key is left", !("unannouncedability" in effects.abilities));
ok("Battle Bond raises three stats once", (effects.abilities.battlebond || []).length === 3
  && effects.abilities.battlebond.every((fx) => fx.op === "on_ko_stage" && fx.once_per_battle === true), JSON.stringify(effects.abilities.battlebond));

// --- the text the pages read -------------------------------------------------------------------

for (const item of [...NEW_ITEMS, ...NEW_STONES]) ok(`${item} has effect text`, Boolean(descriptions.items[item]));
for (const ability of ["Battle Bond", "Color Change", "Costar", "Special Order", "Toxic Boost", "Slow Start", "Transistor", "Dragon's Maw", "Download"]) {
  ok(`${ability} has effect text`, Boolean(descriptions.abilities[ability]));
}
ok("Toxic Boost's text gives Champions' number", /100%/.test(descriptions.abilities["Toxic Boost"] || ""));

// --- the generated pages -----------------------------------------------------------------------

const page = (path) => {
  const file = join(root, path, "index.html");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
const SLUGS = ["grumpig", "flygon", "zangoose", "seviper", "kecleon", "regirock", "regice", "registeel", "latias", "latias-mega",
  "latios", "latios-mega", "porygon-z", "heatran", "heatran-mega", "regigigas", "cryogonal", "cobalion", "terrakion", "virizion",
  "regieleki", "regidrago", "grafaiai", "flamigo", "dondozo", "tatsugiri", "mega-tatsugiri", "greninja-bond"];
const LANDING_LINK = 'href="/pokemon-champions-regulation-m-d/"';
for (const slug of SLUGS) {
  const html = page(`pokemon/${slug}`);
  ok(`/pokemon/${slug}/ exists`, html.length > 0);
  // A preview until the ladder has it; a usage page after (2 Dec 2026, the first M-9 snapshot).
  // Either way it says it is new in the regulation and links the regulation's page.
  ok(`/pokemon/${slug}/ says it is new in Regulation M-D`, html.includes('<p class="eyebrow">New in Regulation M-D</p>'));
  ok(`/pokemon/${slug}/ links the Regulation M-D page`, html.includes(LANDING_LINK));
}
// ...and a Pokemon that was already here does not, Greninja and Mega Greninja included.
for (const slug of ["garchomp", "greninja", "greninja-mega", "sneasler"]) {
  ok(`/pokemon/${slug}/ is not called new`, page(`pokemon/${slug}`).length > 0
    && !page(`pokemon/${slug}`).includes('<p class="eyebrow">New in Regulation M-D</p>'));
}
const bondPage = page("pokemon/greninja-bond");
ok("Battle Bond Greninja's page does not borrow Greninja's usage",
  !/Top Doubles ability\s*<\/td>\s*<td>\s*Protean/.test(bondPage) && bondPage.includes("Battle Bond"));
// ...and the Explorer must not open Greninja's usage over that page under the form's name.
const index = JSON.parse(readFileSync(join(root, "data", "pokemon-index.json"), "utf8"));
const greninjaForms = index.pokemon.find((record) => record.name === "Greninja")?.summary?.forms || [];
const flaggedForms = greninjaForms.filter((form) => form.announced).map((form) => form.saved_name);
// Flagged while it is a preview; unflagged once the ladder has it, when it is a record of its own.
const bondOnLadder = (index.pokemon.find((record) => record.name === "Greninja-Bond")?.battleDataCsvs || [])
  .some((source) => source.season === "Current");
ok(bondOnLadder ? "the Battle Bond form is no longer flagged once the ladder has it" : "the index flags the Battle Bond form as announced",
  JSON.stringify(flaggedForms) === JSON.stringify(bondOnLadder ? [] : ["Greninja Battle Bond"]),
  JSON.stringify(greninjaForms.map((form) => [form.saved_name, form.announced])));
const appJs = readFileSync(join(root, "app.js"), "utf8");
ok("the Explorer keeps the flag and skips flagged forms",
  appJs.includes("...(form.announced ? { announced: true } : {})") && appJs.includes("if (form?.announced) continue;"));
// "Also new in Regulation M-D" lists what is new and still a preview: the Battle Bond form while it
// is one, never Greninja or its Mega. Once the ladder has every Pokemon but one, no list is left.
const alsoNew = (html) => html.slice(html.indexOf("Also new in Regulation M-D"), html.indexOf("More Pokemon Champions data"));
const withList = SLUGS.map((slug) => page(`pokemon/${slug}`)).find((html) => html.includes("Also new in Regulation M-D"));
if (withList && !bondOnLadder) {
  ok("a preview's 'also new' list names Battle Bond Greninja", alsoNew(withList).includes('href="/pokemon/greninja-bond/"'));
}
if (withList) ok("and not Greninja or Mega Greninja", !/href="\/pokemon\/greninja(-mega)?\/"/.test(alsoNew(withList)));
const landing = page("pokemon-champions-regulation-m-d");
ok("the Regulation M-D landing page exists", landing.length > 0);
for (const slug of SLUGS) {
  ok(`the landing page links /pokemon/${slug}/`, landing.includes(`href="/pokemon/${slug}/"`));
}
for (const item of [...NEW_ITEMS, ...NEW_STONES, "Heatranite", "Tatsugirinite"]) {
  const slug = item.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  ok(`the landing page links /items/${slug}/`, landing.includes(`href="/items/${slug}/"`));
  // Placeholder or usage page, it says when it arrived and links back.
  const html = page(`items/${slug}`);
  ok(`/items/${slug}/ says it is new in Regulation M-D`, /new in (Pokemon Champions )?Regulation M-D/.test(html), slug);
  ok(`/items/${slug}/ links the Regulation M-D page`, html.includes(LANDING_LINK));
}
ok("an item that was already here is not called new", !/new in (Pokemon Champions )?Regulation M-D/.test(page("items/leftovers")));
ok("the landing page is in the sitemap", readFileSync(join(root, "sitemap.xml"), "utf8").includes("/pokemon-champions-regulation-m-d/"));
ok("the home page links it", readFileSync(join(root, "index.html"), "utf8").includes('href="/pokemon-champions-regulation-m-d/"'));
ok("no generated page inherits the home page's link button",
  !page("pokemon/garchomp").includes("regulation-news") && !page("items/leftovers").includes("regulation-news"));

console.log(`${checked} checks, ${failures.length} failed`);
for (const failure of failures) console.log(`  FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
