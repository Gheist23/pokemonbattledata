// Mega and other forms as their own Explorer SEARCH results.
//
//   node tests/run-explorer-forms.mjs
//   node tests/run-explorer-forms.mjs --verbose
//
// Somebody who types "Heatran" means the Mega too. Before V561 the Explorer
// answered with ONE row called "Heatran": `data/pokemon-index.json` carries one
// record per species, because the battle data is filed under the species name
// (Mega Heatran's games are counted in Heatran.csv), and the Mega's own types,
// stats, sprite and profile page -- all of which already existed, 84 Mega pages
// among them -- were unreachable from the search box.
//
// What it holds to:
//
//   1. SEARCHING ONLY. With an empty box the list stays one row per species and
//      the "N Pokemon" count does not move. Forms appear because somebody asked.
//
//   2. NO ROW IS A DEAD LINK. Opening a result writes /pokemon/<slug>/ into the
//      address bar, so a form is only offered when the generator really wrote
//      that page. This site has had 348 dead links on form pages before.
//
//   3. NOTHING TWICE. A form that is already a record of its own -- "Hisuian
//      Arcanine" IS the Arcanine-Hisui record -- is left to the search, not
//      offered a second time beside it.
//
//   4. THE FORM'S OWN NUMBERS. The row carries the Mega's stats, types and
//      sprite, not its species'. A Mega is +100 BST, so the two rows must not
//      report the same total.
//
//   5. A FORM HAS NO RANK. Its games are its species', so the ranked list shows
//      a dash and says what it is counted under, rather than printing the
//      species' "#2" on both rows.
//
// app.js is a classic script, so it cannot be imported. Rules 1-4 are checked by
// EXTRACTING formSearchRows() and running it against the real manifest, with
// doubles for the collaborators other suites already cover; rule 5 and the
// wiring are read from the source.
//
// WHAT THIS SUITE CANNOT SEE, measured by mutation and not guessed: two of the
// guards inside formSearchRows OVERLAP, so deleting either one on its own
// changes no row on today's data and this suite stays green.
//   - the /pokemon/<slug>/ page gate: the dedupe below already drops every form
//     that has no page, so the gate only bites on data where a form is neither a
//     record nor a page.
//   - the `name === battleDataName(record)` skip: the `form_kind === "Base"` test
//     one line above already removes the species' own row.
// Both are kept as cheap insurance, not because a test holds them up. The three
// rules that ARE load-bearing -- the empty-query gate, the dedupe and the rank
// suppression -- each turn this suite red when removed.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, "..");
const verbose = process.argv.includes("--verbose");

let passed = 0;
const failures = [];
function ok(label, condition, detail = "") {
  if (condition) {
    passed += 1;
    if (verbose) console.log(`  ok  ${label}`);
    return;
  }
  failures.push(detail ? `${label}: ${detail}` : label);
}

const appSource = readFileSync(join(site, "app.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(site, "data", "pokemon-index.json"), "utf8"));

/** The function's own source, by brace counting -- a character window breaks the
 *  moment a comment is added above the line it looks for.
 *
 *  Counting starts at the END of the signature, not at the first brace after it:
 *  a default parameter puts a brace INSIDE the signature (`manifest = {}`), and
 *  counting from the first one closes on THAT and hands back the signature alone,
 *  so every assertion against the body passes vacuously or fails for the wrong
 *  reason. tests/run-site-funnel.mjs carries the same helper without this; its
 *  own call sites have brace-free signatures, so it has not been bitten yet. */
function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) return "";
  let depth = 0;
  for (let i = source.indexOf("{", start + signature.length); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (!depth) return source.slice(start, i + 1);
    }
  }
  return "";
}

const body = bodyOf(appSource, "function formSearchRows(plan, type, favoritesOnly, format, season)");
ok("formSearchRows is still there to read", Boolean(body));
if (!body) {
  console.error("run-explorer-forms: formSearchRows() not found in app.js");
  process.exit(1);
}

// --- the real thing, with doubles for what other suites cover ----------------

const slugify = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const recordKey = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function build(deps) {
  // eslint-disable-next-line no-new-func
  const make = new Function(
    "state", "formProfileName", "formProfileRecord", "findRecordByBattleName",
    "recordKey", "battleDataName", "slugify", "recordHasBattleSelection", "matchesQuery",
    `${body}; return formSearchRows;`
  );
  return make(
    deps.state, deps.formProfileName, deps.formProfileRecord, deps.findRecordByBattleName,
    recordKey, deps.battleDataName, slugify, deps.recordHasBattleSelection, deps.matchesQuery
  );
}

// Records in the shape recordFromManifestEntry() leaves them, from the real file.
const pageSlugs = new Set((manifest.pokemonPages || []).map((page) => page.slug).filter(Boolean));
const records = manifest.pokemon.map((entry) => ({
  name: entry.name,
  battleName: entry.battleName || entry.name,
  key: recordKey(entry.battleName || entry.name),
  slug: entry.slug,
  types: (entry.summary?.types || []).map(String),
  forms: entry.summary?.forms || [],
  primary: entry.summary?.primary || {},
}));
ok("the manifest really is one record per species, Megas not among them",
  records.length > 200 && !records.some((record) => /-mega$/i.test(record.name)),
  `${records.length} records`);

const state = { pokemon: records, favorites: new Set(), generatedPageSlugs: pageSlugs };
const formProfileName = (form) => String(form?.showdown_name || form?.saved_name || form?.form_name || "").trim();
const battleDataName = (record) => record?.battleName || record?.name || "";
const formProfileRecord = (record, form) => ({
  name: formProfileName(form),
  key: `${record.key}::form::${recordKey(formProfileName(form))}`,
  slug: form.slug || slugify(formProfileName(form)),
  types: form.types?.length ? form.types : record.types,
  primary: form,
  base: record.name,
});
const findRecordByBattleName = (name) =>
  records.find((record) => recordKey(battleDataName(record)) === recordKey(name)) || null;

// A name query, as parseSearchQuery() would leave one.
const nameQuery = (text) => ({ mode: "name", text, clauses: [] });
const matchesQuery = (row, plan) => plan.mode === "empty"
  || (plan.mode === "name" && recordKey(row.name).includes(recordKey(plan.text)));

const rowsFor = build({
  state, formProfileName, formProfileRecord, findRecordByBattleName, battleDataName,
  recordHasBattleSelection: () => true, matchesQuery,
});
const flat = (map) => [...map.values()].flat();

// 1. SEARCHING ONLY.
ok("an empty box offers no form rows at all",
  rowsFor({ mode: "empty", text: "", clauses: [] }, "all", false, "Singles", "M9").size === 0);

// 2 + 3 + 4, on the Pokemon the request named.
const heatran = flat(rowsFor(nameQuery("Heatran"), "all", false, "Singles", "M9"));
ok('"Heatran" now offers Heatran-Mega as a row of its own',
  heatran.some((row) => recordKey(row.name) === recordKey("Mega Heatran")
    || recordKey(row.name) === recordKey("Heatran-Mega")),
  heatran.map((row) => row.name).join(", ") || "no rows");
ok("...filed under the Heatran record, so it is drawn beneath it",
  [...rowsFor(nameQuery("Heatran"), "all", false, "Singles", "M9").keys()].includes(recordKey("Heatran")));
ok("...and the base form is never offered a second time",
  !heatran.some((row) => recordKey(row.name) === recordKey("Heatran")));

// 4. THE FORM'S OWN NUMBERS. The row below comes from the double, so asserting
// on it would only test this file. What actually decides it is formProfileRecord()
// in app.js -- shared with the profile's Forms table -- so the real guarantee is
// pinned at the source: `primary` must be the FORM, which is what carries the
// stats, and `types` must prefer the form's own.
const profileRecordBody = bodyOf(appSource, "function formProfileRecord(currentRecord, form)");
ok("formProfileRecord is still there to read", Boolean(profileRecordBody));
ok("a form row's stats are the FORM's, because `primary` is the form",
  /primary: selectedForm,/.test(profileRecordBody));
ok("...and its types are the form's whenever it has its own",
  /types: selectedForm\?\.types\?\.length \? selectedForm\.types/.test(profileRecordBody));
ok("...and its sprite is drawn from the form's own image",
  /imageCandidates: pokemonImageCandidates\(selectedForm\?\.image_path/.test(profileRecordBody));
// The data this rests on: a Mega is +100 BST, so the two rows cannot report the
// same total. If this ever fails it is the DATA that changed, not the code.
const heatranRecord = records.find((record) => record.name === "Heatran");
const baseTotal = Number(heatranRecord.forms.find((form) => /base/i.test(form.form_kind || "")).base_stat_total);
const megaTotal = Number(heatranRecord.forms.find((form) => /mega/i.test(form.form_kind || "")).base_stat_total);
ok("the Mega really does carry different numbers to its species (+100 BST)",
  megaTotal - baseTotal === 100, `${baseTotal} -> ${megaTotal}`);
ok("...and the row that is offered is built from that form, not the species",
  heatran[0]?.primary?.base_stat_total === megaTotal, `row ${heatran[0]?.primary?.base_stat_total}`);

// An empty name query matches every row, so this is the whole offer.
const everyRow = flat(rowsFor(nameQuery(""), "all", false, "Singles", "M9"));
const recordNames = new Set(records.map((record) => recordKey(record.name)));
const battleNames = new Set(records.map((record) => recordKey(battleDataName(record))));

// 3. NOTHING TWICE -- asserted on the INVARIANT, not on one spelling. The first
// version of this check looked for "Hisuian Arcanine" and passed while the
// duplicate was being offered, because formProfileName() prefers showdown_name
// and the row comes back named "Arcanine-Hisui".
const duplicates = everyRow.filter((row) => recordNames.has(recordKey(row.name))
  || battleNames.has(recordKey(row.name)));
ok("no form is offered that is already a record of its own",
  duplicates.length === 0,
  duplicates.map((row) => row.name).join(", "));
ok("...and that rule is doing real work, not passing on an empty list",
  everyRow.length > 60 && records.flatMap((record) => record.forms).length > everyRow.length,
  `${everyRow.length} rows from ${records.flatMap((record) => record.forms).length} forms`);

// 2. NO ROW MAY BE A DEAD LINK. This is the invariant that matters; on today's
// data the dedupe above already removes every form that has no page, so the
// explicit slug gate in formSearchRows is defence for data where a form is
// neither a record nor a page, and removing it changes nothing you can see here.
ok("every form offered has a page the generator actually wrote",
  everyRow.length > 0 && everyRow.every((row) => pageSlugs.has(row.slug)),
  everyRow.filter((row) => !pageSlugs.has(row.slug)).map((row) => row.slug).join(", "));

// 4. No row may repeat its own species row either.
ok("no form row carries the same name as the species it sits under",
  [...rowsFor(nameQuery(""), "all", false, "Singles", "M9").entries()]
    .every(([key, rows]) => rows.every((row) => recordKey(row.name) !== key)));

ok("the Megas are reached in bulk, not just Heatran",
  everyRow.filter((row) => /mega/i.test(row.name)).length >= 60,
  `${everyRow.filter((row) => /mega/i.test(row.name)).length} Mega rows`);

// A type filter is applied to the FORM's types, not the species'.
const onlyFire = flat(rowsFor(nameQuery(""), "Fire", false, "Singles", "M9"));
ok("a type filter is applied to the form's own types",
  onlyFire.length && onlyFire.every((row) => row.types.includes("Fire")));
ok("...and narrows the list", onlyFire.length < everyRow.length);

// --- the wiring and the ranking, from the source -----------------------------

const applyBody = bodyOf(appSource, "function applyFiltersAndRender()");
ok("applyFiltersAndRender actually calls it", /formSearchRows\(queryPlan, type, favoritesOnly, format, season\)/.test(applyBody));
ok("...after sorting, so each form sits under its own species",
  applyBody.indexOf("prioritizeSearchResults(filtered") < applyBody.indexOf("formSearchRows("));
ok("...and a form whose species was filtered out is still shown, not dropped",
  /if \(!placed\.has\(key\)\) merged\.push\(\.\.\.rows\)/.test(applyBody));

// 6. A FORM'S ABILITY IS THE FORM'S. The quick-facts on a card are usage numbers
// taken from the species' battle data, which is right for Top move and Top item
// and WRONG for the Ability: Mega Heatran read "Flash Fire", an Ability it cannot
// have, because the data is filed under Heatran.
const abilityFactBody = bodyOf(appSource, "function abilityFact(record, summary)");
ok("a form row's Ability comes from the form, not from the species' usage",
  /record\?\.formSearchRow/.test(abilityFactBody)
  && /splitListValue\(record\.primary\?\.abilities\)/.test(abilityFactBody));
ok("...and a species card still shows the Ability its games were played with",
  /return rowLabel\(summary\.top\?\.ability\) \|\| "—";/.test(abilityFactBody));
ok("...and the card actually calls it", /fact\("Ability", abilityFact\(record, summary\)\)/.test(appSource));
// The data this rests on: the Mega's Ability really is a different one.
const megaForm = heatranRecord.forms.find((form) => /mega/i.test(form.form_kind || ""));
const baseForm = heatranRecord.forms.find((form) => /base/i.test(form.form_kind || ""));
ok("Mega Heatran's own Ability is not one of Heatran's",
  Boolean(megaForm.abilities) && !String(baseForm.abilities).split("|").includes(String(megaForm.abilities)),
  `${baseForm.abilities} vs ${megaForm.abilities}`);

const entriesBody = bodyOf(appSource, "function renderBattleEntries()");
ok("5. a form row shows no rank of its own", /record\.formSearchRow/.test(entriesBody));
ok("...and says what its usage is counted under", /Counted under \$\{record\.rankedUnder\}/.test(entriesBody));

const hydrateBody = bodyOf(appSource, "function hydrateDataset(records, sourceLabel, manifest = {})");
ok("the page slugs come from the manifest, not a guess",
  /generatedPageSlugs = new Set\(\(manifest\.pokemonPages \|\| \[\]\)/.test(hydrateBody));

if (failures.length) {
  console.error(`run-explorer-forms: ${failures.length} of ${passed + failures.length} checks failed`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`run-explorer-forms: ${passed} checks passed`);
