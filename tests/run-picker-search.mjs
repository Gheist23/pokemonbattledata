// The "Choose a Pokémon" picker: the Explorer's search language, the "?" beside
// the close button, and what happens when the picker is closed without picking.
//
//   node tests/run-picker-search.mjs
//   node tests/run-picker-search.mjs --verbose
//
// What it holds to:
//
//   1. ONE LANGUAGE, NOT TWO.  builder/search-query.js is the only place the
//      query syntax is written down: app.js (the Explorer) imports it instead of
//      carrying its own copy, so the picker and the search box cannot drift.
//
//   2. EVERY EXAMPLE THE HELP GIVES.  The Advanced Search card names its own
//      examples; each one is run against the real tables and has to find
//      exactly the Pokémon those tables say it should -- an expectation read
//      out of the data at run time, never a Pokémon named in this file.
//
//   3. A PICKER IS NOT A PAGE.  "rilla" offers Rillaboom, not the hundred
//      Pokémon Rillaboom is most often brought with, while "Fake Out" — nobody's
//      name — still finds everything that can use it.
//
//   4. THE "?" AND THE CLOSE BUTTON.  Both sit at the right of the heading, the
//      "?" first, and what it opens is inside the dialog (a modal dialog is
//      drawn in the browser's top layer, above any popover anchored to the page).
//
//   5. CLOSING THE PICKER WITH NOTHING CHOSEN.  On an empty slot that takes the
//      slot editor with it, and the slot is told the edit was CANCELLED, not
//      that the Pokémon was removed.  On "Change Pokémon" the editor stays.
//
//   6. THE PICKER DOES NOT JUMP.  Its top edge is pinned, so narrowing the list
//      shrinks it downwards instead of sliding it up the screen.
//
// No browser and no network: the DOM below is a stand-in with just enough of
// one for h(), openDialog(), pickPokemon() and editSet()'s empty state.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const verbose = process.argv.includes("--verbose");

let checked = 0;
const failures = [];
const ok = (label, passed, detail = "") => {
  checked += 1;
  if (!passed) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
  else if (verbose) console.log(`  ok   ${label}`);
};
const same = (label, got, want) => ok(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

// --- just enough DOM ------------------------------------------------------------------

class NodeBase {
  constructor() { this.childNodes = []; this.parentNode = null; }
  get children() { return this.childNodes.filter((child) => child instanceof Element); }
  get firstChild() { return this.childNodes[0] || null; }
  append(...nodes) {
    for (const node of nodes.flat(Infinity)) {
      if (node === null || node === undefined || node === false) continue;
      const child = node instanceof NodeBase ? node : new Text(String(node));
      child.parentNode?.removeChild(child);
      child.parentNode = this;
      this.childNodes.push(child);
    }
  }
  removeChild(node) {
    const at = this.childNodes.indexOf(node);
    if (at >= 0) { this.childNodes.splice(at, 1); node.parentNode = null; }
    return node;
  }
  remove() { this.parentNode?.removeChild(this); }
  get textContent() { return this.childNodes.map((child) => child.textContent).join(""); }
  set textContent(value) { this.childNodes = []; this.append(String(value)); }
  find(test, out = []) {
    for (const child of this.children) { if (test(child)) out.push(child); child.find(test, out); }
    return out;
  }
  querySelectorAll(selector) {
    const test = selector.startsWith(".")
      ? (node) => node.classList.contains(selector.slice(1))
      : (node) => node.tag === selector;
    return this.find(test);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
class Text extends NodeBase {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
}
class Element extends NodeBase {
  constructor(tag) {
    super();
    this.tag = tag;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.listeners = new Map();
    this.open = false;
    this.classList = {
      set: new Set(),
      add: (...names) => names.forEach((name) => this.classList.set.add(name)),
      remove: (...names) => names.forEach((name) => this.classList.set.delete(name)),
      contains: (name) => this.classList.set.has(name),
    };
  }
  get className() { return [...this.classList.set].join(" "); }
  set className(value) { this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean)); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  // `hidden` is reflected, as it is on a real element: h() sets the attribute
  // and openDialog reads the property.
  get hidden() { return this.attributes.hidden !== undefined; }
  set hidden(value) { if (value) this.attributes.hidden = ""; else delete this.attributes.hidden; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn({ type, target: this, ...event }); }
  click() { this.dispatchEvent("click", { preventDefault() {}, stopPropagation() {} }); }
  focus() {}
  blur() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { if (!this.open) return; this.open = false; this.dispatchEvent("close"); }
}

const document = new Element("#document");
document.body = new Element("body");
document.append(document.body);
document.createElement = (tag) => new Element(tag);
document.createTextNode = (text) => new Text(String(text));
globalThis.document = document;
globalThis.Node = NodeBase;
globalThis.window = globalThis;
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);

const { BuilderData } = await import("../builder/common.js");
const { compact } = await import("../builder/engine.js");
const { openDialog, pickPokemon, editSet, searchHelpCard } = await import("../builder/ui.js");
const language = await import("../builder/search-query.js");

const data = new BuilderData(JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8")));
data.ingestMeta("Doubles", JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8")));
const find = (query, limit = 400) => data.searchSpecies(query, { format: "Doubles", limit }).map((row) => row.label);

// =============================================================================
// 1. one language, not two
// =============================================================================

// Source text is read with its line endings flattened: this worktree holds a
// mix of LF and CRLF files (git's core.autocrlf is on), and whether a file
// happens to carry a \r is not something these checks are about.
const source = (...parts) => readFileSync(join(root, ...parts), "utf8").replace(/\r\n/g, "\n");

const appSource = source("app.js");
const MOVED = [
  "parseSearchQuery", "addNameSegments", "parseClause", "isRankFilterField",
  "bestTextMatchScore", "splitListValue", "matchTextValues",
  "categoryForSearchField", "battleNumericFieldName",
  "normalizeField", "compareNumeric", "normalizeForSearch",
];
for (const name of MOVED) {
  ok(`the Explorer does not carry its own ${name}`, !appSource.includes(`function ${name}(`),
    "app.js still defines it, so the picker and the search box can drift apart");
  ok(`and builder/search-query.js exports ${name}`, typeof language[name] === "function");
}
ok("the Explorer takes the language from the shared module",
  /await import\("\/builder\/search-query\.js"\)/.test(appSource), "no dynamic import of the module in app.js");
{
  // Inside init(), and in this order -- not "somewhere earlier in the file",
  // which a stray mention would satisfy, and not pinned to how the three lines
  // happen to be indented.
  const body = appSource.match(/\basync function init\(\)\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? "";
  ok("the Explorer's start-up is one init()", Boolean(body), "no async function init() in app.js");
  const at = (call) => body.indexOf(call);
  ok("and it does so before it binds the search box",
    at("await loadSearchLanguage()") >= 0
      && at("await loadSearchLanguage()") < at("bindEvents()")
      && at("await loadSearchLanguage()") < at("renderLoadingState()"),
    `the language has to be in hand before the first render -- init() does ${
      ["await loadSearchLanguage()", "bindEvents()", "renderLoadingState()"]
        .filter((call) => at(call) >= 0).sort((a, b) => at(a) - at(b)).join(" then ") || "none of the three"}`);
}

// The parser answers the same shapes both sides rely on.
same("a plain word is a name query", language.parseSearchQuery("Rillaboom").mode, "name");
same("nothing typed matches everything", language.parseSearchQuery("   ").mode, "empty");
same("a clause makes it an advanced query", language.parseSearchQuery("spe>=100").mode, "advanced");
same("free text and a clause are both kept", language.parseSearchQuery("Fake Out, spe>=100").clauses.map((c) => c.field), ["quick", "spe"]);
same("a rank filter keeps the window and the name apart",
  language.parseSearchQuery("move<=5=Earthquake").clauses[0],
  { field: "move", op: "=", value: "Earthquake", rankOp: "<=", rankValue: 5 });
ok("every operator parses", ["=", ":", ">", "<", ">=", "<="].every((op) =>
  language.parseSearchQuery(`spe${op}100`).clauses[0]?.op === op));

// =============================================================================
// 2. every example the help gives
// =============================================================================

const helpText = searchHelpCard().textContent;

// WHERE THE ANSWER COMES FROM DECIDES WHAT AN EXAMPLE CAN BE HELD TO.
//
//   the species tables   a type, an Ability it can have, a base stat, a plain
//                        word matched against a learnset.  Garchomp is a
//                        Dragon with Rough Skin whatever the ladder did last
//                        night.
//
//   the battle data      an item, a teammate, and any rank window such as
//                        `move<=5=`.  Re-harvested every morning, and a new
//                        regulation rewrites a column outright: Regulation M-D
//                        is what took Garchomp off Rillaboom's teammates.
//
// So nothing below expects a Pokémon this file names.  Every expectation is
// READ OUT OF THE SAME TABLE the clause claims to search, which makes each
// check "the language resolves this field, reads that column, applies the rank
// window, and answers with exactly those Pokémon" -- true of any morning's
// data, and still red if the field stops resolving, reads the wrong column,
// drops the window, or starts answering with everybody.  Writing today's top
// teammate in here instead would only buy until the next harvest, and the
// person after that would write in the next one.
//
// WHY THE NAMED VERSION WENT RED, because it is easy to re-introduce:
// `teammate=X` asks who LISTS X, which is not the question of who X lists.
// The column is each Pokémon's own most frequent partners, so Garchomp's list
// can still name Rillaboom while Rillaboom's has stopped naming Garchomp.  The
// Pokémon that version wanted left out, Wobbuffet, is not in the tables at
// all, so no query could ever have returned it: half the check proved nothing
// either way.

// Every row the picker can show, beside the battle-data record a clause about
// it is supposed to be reading.
const PICKABLE = [...data.byShowdown.values()].map((identity) => ({
  label: identity.label,
  row: identity.row,
  record: data.usage("Doubles", identity.row.species, identity.row.form),
}));
const byLabel = new Map(PICKABLE.map((entry) => [entry.label, entry]));
// More rows than there are Pokémon, so the picker's own limit can never be
// what decides one of these answers.
const everyone = PICKABLE.length + 1;
// A clause matches a value by containing the text typed, whichever operator it
// used (matchTextValues), so the tables are read the same way here.
const says = (values, wanted) => (values || []).some((value) =>
  language.normalizeForSearch(value).includes(language.normalizeForSearch(wanted)));
// A battle-data column is [name, percentage] rows, except teammates, which are
// bare names.
const column = (record, key) => (record?.[key] || []).map((cell) => (Array.isArray(cell) ? cell[0] : cell));
// A difference, not two whole lists: one of these answers can be a hundred
// Pokémon long, and a failure has to stay readable.
const few = (labels) => (labels.length > 8 ? `${labels.slice(0, 8).join(", ")} and ${labels.length - 8} more` : labels.join(", "));
const knows = ({ row }, move) => says(data.learnset(row.species, row.form), move);
// A plain word can be answered by the learnset or by the battle data, so being
// able to use a move means either -- the learnset says who MUST be found, this
// says who may be.
const canUse = (entry, move) => knows(entry, move) || says(column(entry.record, "moves"), move);
const speedOf = ({ row }) => Number(row.stats?.speed || 0);

const EXAMPLES = [
  {
    // A plain word is looked for in a name, a type, an Ability, the battle data
    // AND the learnset, so the learnset alone can only say who MUST be found,
    // and `every` says what is true of everyone found -- both clauses, or
    // dropping the word and answering with the whole of `spe>=100` would pass.
    // The Speed is read from the game's own table -- Champions gives Rillaboom
    // 105, not mainline's 85 -- rather than from memory.
    query: "Fake Out, spe>=100",
    atLeast: (entry) => knows(entry, "Fake Out") && speedOf(entry) >= 100,
    every: (entry) => canUse(entry, "Fake Out") && speedOf(entry) >= 100,
    everySays: "can use Fake Out and is at 100 Speed or more",
  },
  { query: "type=Dragon", exactly: ({ row }) => says(row.types, "Dragon") },
  { query: "item=Choice Scarf", exactly: ({ record }) => says(column(record, "items"), "Choice Scarf") },
  { query: "move<=5=Earthquake", exactly: ({ record }) => says(column(record, "moves").slice(0, 5), "Earthquake") },
  // An Ability it CAN have counts as much as one the battle data recorded, so
  // the expectation reads both columns.
  {
    query: "ability=Rough Skin",
    exactly: ({ row, record }) =>
      says([...data.abilities(row.species, row.form), ...column(record, "abilities")], "Rough Skin"),
  },
  { query: "teammate=Garchomp", exactly: ({ record }) => says(column(record, "teammates"), "Garchomp") },
];

// The card names its own examples, and these are them: an example added to the
// card is one nobody has checked until it is in the list above.
same("the examples checked here are the ones the card shows",
  searchHelpCard().querySelectorAll("code").map((node) => node.textContent),
  EXAMPLES.map((example) => example.query));

for (const { query, exactly, atLeast, every, everySays } of EXAMPLES) {
  const rows = find(query, everyone).slice().sort();
  const wanted = PICKABLE.filter(exactly || atLeast).map((entry) => entry.label).sort();
  // An example the tables cannot answer is a broken promise on the card, and
  // the card is what has to change -- which is not the same failure as the
  // language going wrong, so it is said separately.
  ok(`"${query}" is still an example with an answer`, wanted.length > 0,
    "nobody in the tables would be found by it any more, so the help card needs a different example");
  const missing = wanted.filter((label) => !rows.includes(label));
  if (exactly) {
    const extra = rows.filter((label) => !wanted.includes(label));
    ok(`"${query}" finds everyone the tables say, and nobody else`, !missing.length && !extra.length,
      [`${wanted.length} in the tables, ${rows.length} found`,
        missing.length ? `missing ${few(missing)}` : "",
        extra.length ? `also found ${few(extra)}` : ""].filter(Boolean).join("; "));
  } else {
    ok(`"${query}" finds everyone the tables say`, missing.length === 0, few(missing));
    const wrong = rows.filter((label) => !every(byLabel.get(label)));
    ok(`and everything "${query}" finds ${everySays}`, wrong.length === 0, few(wrong));
  }
}

// The two things the card says in words, held to the data as well: a type
// clause is "a Dragon type, rather than merely knowing Dragon Dance", and a
// rank window is "among its five most used moves".  Each one needs somebody to
// leave out before it says anything, so the set is checked for being non-empty
// first.
{
  const dancers = PICKABLE.filter((entry) => knows(entry, "Dragon Dance") && !says(entry.row.types, "Dragon"));
  const dragons = find("type=Dragon", everyone);
  ok("there are Pokémon that know Dragon Dance without being Dragons", dancers.length > 0);
  const kept = dancers.filter((entry) => dragons.includes(entry.label)).map((entry) => entry.label);
  ok("and a type clause leaves every one of them out", kept.length === 0, few(kept));
}
{
  const outside = PICKABLE.filter((entry) => knows(entry, "Earthquake")
    && !says(column(entry.record, "moves").slice(0, 5), "Earthquake"));
  const topFive = find("move<=5=Earthquake", everyone);
  ok("there are Pokémon that learn Earthquake without it being among their five most used moves", outside.length > 0);
  const kept = outside.filter((entry) => topFive.includes(entry.label)).map((entry) => entry.label);
  ok("and the rank window leaves every one of them out", kept.length === 0, few(kept));
}
// One named absence that is not a snapshot: a team cannot hold two of the same
// Pokémon, so no Pokémon is ever among its own teammates.
ok("a teammate clause does not answer with the Pokémon it was asked about",
  !find("teammate=Garchomp", everyone).includes("Garchomp"));
ok("the help names the stats it can compare", /hp.*atk.*def.*spa.*spd.*spe.*bst/s.test(helpText), helpText);
for (const field of ["hp", "atk", "def", "spa", "spd", "spe", "bst"]) {
  ok(`${field} compares as a number`, find(`${field}>=1`).length > 100 && find(`${field}>=100000`).length === 0);
}
{
  // Whoever is fastest in the tables: found by a floor at its own Speed, left
  // out by a ceiling one below it.
  let fastest = { label: "", speed: -1 };
  for (const { row, label } of data.byShowdown.values()) {
    const speed = Number(row.stats?.speed || 0);
    if (speed > fastest.speed) fastest = { label, speed };
  }
  ok("a Speed floor really is a floor", find(`spe>=${fastest.speed}`).includes(fastest.label), `${fastest.label} at ${fastest.speed}`);
  ok("and a Speed ceiling leaves the fast ones out", !find(`spe<=${fastest.speed - 1}`).includes(fastest.label), fastest.label);
}
ok("a rank window is narrower than the whole column",
  find("move=Earthquake").length > find("move<=5=Earthquake").length,
  `${find("move=Earthquake").length} against ${find("move<=5=Earthquake").length}`);
{
  // Whichever move the tables lead with for the most Pokémon, found rather than
  // named: "top" is the first row of the column, and the column is wider than
  // its first row.  Naming a move here would be the same snapshot pin as naming
  // a teammate -- whose move column leads with what is the harvest's business,
  // and a move nobody leads with would make this check pass on nothing.
  const leaders = new Map();
  for (const { record } of PICKABLE) {
    for (const name of column(record, "moves").slice(0, 1)) leaders.set(name, (leaders.get(name) || 0) + 1);
  }
  const [move] = [...leaders.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || [];
  ok("the tables lead with some move for somebody", Boolean(move), "no Pokémon has a most-used move at all");
  const top = find(`topmove=${move}`, everyone);
  const whole = find(`move=${move}`, everyone);
  ok("and a top-only field is narrower again", top.length > 0 && top.length < whole.length,
    `${move}: ${top.length} against ${whole.length}`);
}
{
  // Two clauses are an AND, which is the intersection -- not merely a subset of
  // it, which is what `every` on its own would have accepted from an answer
  // that had quietly dropped rows.
  const both = find("type=Dragon, spe>=120", everyone).slice().sort();
  const dragons = find("type=Dragon", everyone);
  const fast = find("spe>=120", everyone);
  same("two clauses are both applied, and nothing is lost between them",
    both, dragons.filter((label) => fast.includes(label)).sort());
}

// =============================================================================
// 3. a picker is not a page
// =============================================================================

same("a name finds that Pokémon and nothing that merely stands next to it", find("rilla"), ["Rillaboom"]);
ok("a type still comes with the names it is part of", find("dragon").includes("Dragonite") && find("dragon").includes("Garchomp"));
ok("an Ability is found by name", find("grassy surge").includes("Rillaboom"));
ok("a move nobody is named after finds everything that learns it",
  find("fake out").includes("Rillaboom") && find("fake out").includes("Incineroar") && find("fake out").length > 20);
ok("an empty query is the whole ladder in order", find("", 6).length === 6);
{
  // Whoever today's ladder put first, worked out from the meta file rather than
  // named: the daily rebuild moves the top of the meta, and the thing worth
  // guarding is that the picker starts there, not who is standing there today.
  // A Mega is not a laddered identity of its own, so it is not a candidate
  // (searchSpecies sends one to the back of the list).
  const pickerLabel = new Map(); // compact(ladder name) -> the row the picker would show
  for (const { row, label } of data.byShowdown.values()) {
    if (row.mega || !row.usage) continue;
    const key = compact(row.usage);
    const held = pickerLabel.get(key);
    if (held === undefined || label.localeCompare(held) < 0) pickerLabel.set(key, label);
  }
  const ladder = data.meta.Doubles.pokemon
    .slice().sort((a, b) => a.position - b.position)
    .map((row) => pickerLabel.get(compact(row.name)))
    .filter(Boolean);
  ok("the ladder has rows the picker can show", ladder.length > 50, `${ladder.length} of ${data.meta.Doubles.pokemon.length} meta rows resolved`);
  same("and it starts at the top of the meta", find("", 1), ladder.slice(0, 1));
  // ...and carries on down it: an empty query is the ladder's own order, not
  // alphabetical and not the table's.
  same("and goes on down the ladder from there", find("", 6), ladder.slice(0, 6));
}
ok("every spelling of a name still works",
  ["alolan ninetales", "ninetales-alola", "Ninetales-Alola"].every((query) => find(query).includes("Ninetales-Alola")));
same("including a second ladder name for one app form", find("Squawkabilly-Yellow"), ["Squawkabilly"]);

// =============================================================================
// 4. the "?" and the close button
// =============================================================================

{
  const { dialog, close } = openDialog({ title: "Choose a Pokémon", body: new Element("div"), help: searchHelpCard() });
  const head = dialog.querySelector(".bd-dialog-head");
  const actions = head.querySelector(".bd-dialog-head-actions");
  ok("the heading has an actions group", Boolean(actions));
  const buttons = actions.children;
  same("with two buttons in it", buttons.length, 2);
  same("the ? comes first", buttons[0].textContent, "?");
  same("and the close button second", buttons[1].textContent, "×");
  same("the close button still says what it does", buttons[1].getAttribute("aria-label"), "Close");
  ok("the ? says what it does too", (buttons[0].getAttribute("aria-label") || "").length > 8, buttons[0].getAttribute("aria-label"));
  const panel = dialog.querySelector(".bd-dialog-help");
  ok("the help is inside the dialog, not floating over the page", Boolean(panel) && panel.find(() => true, []).length >= 0);
  ok("and it starts hidden", panel.getAttribute("hidden") === "" || panel.hidden === true);
  buttons[0].click();
  ok("the ? opens it", panel.hidden === false, String(panel.hidden));
  same("and says so", buttons[0].getAttribute("aria-expanded"), "true");
  buttons[0].click();
  ok("pressing it again closes it", panel.hidden === true);
  same("and says that too", buttons[0].getAttribute("aria-expanded"), "false");
  close();
}
{
  // A dialog with nothing to explain gets no "?" at all.
  const { dialog, close } = openDialog({ title: "Plain", body: new Element("div") });
  same("a dialog with no help has one heading button", dialog.querySelector(".bd-dialog-head-actions").children.length, 1);
  ok("and no help panel", !dialog.querySelector(".bd-dialog-help"));
  close();
}

// The picker itself asks for the help.
{
  const picking = pickPokemon(data, { format: "Doubles" });
  const dialog = document.body.querySelector(".bd-dialog-picker");
  ok("the picker opened", Boolean(dialog));
  ok("and it carries the ?", dialog.querySelector(".bd-dialog-help-button")?.textContent === "?");
  ok("which says it is about searching",
    /search/i.test(dialog.querySelector(".bd-dialog-help-button")?.getAttribute("aria-label") || ""),
    dialog.querySelector(".bd-dialog-help-button")?.getAttribute("aria-label"));
  ok("and its search box says more than a name will do",
    /move|ability|spe/i.test(dialog.querySelector("input")?.getAttribute("placeholder") || ""),
    dialog.querySelector("input")?.getAttribute("placeholder"));
  dialog.close();
  same("closing it without choosing gives nothing back", await picking, null);
}

// =============================================================================
// 5. closing the picker with nothing chosen
// =============================================================================

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

{
  // An empty slot: the editor opens the picker itself, and the two go together.
  const editing = editSet(data, null, { format: "Doubles", title: "Slot 1" });
  await settle();
  await settle();
  const picker = document.body.querySelector(".bd-dialog-picker");
  const editor = document.body.querySelector(".bd-dialog-editor");
  ok("an empty slot opens the picker on top of the editor", Boolean(picker) && Boolean(editor));
  ok("and the editor is the one that says how to start",
    /Pick a Pokémon to start/.test(editor.textContent), editor.textContent.slice(0, 60));
  picker.close();
  await settle();
  await settle();
  ok("closing the picker with nothing chosen closes the editor too", editor.open === false, "the editor stayed open");
  same("and the slot is told the edit was cancelled, not emptied", await editing, undefined);
  same("nothing is left on the page", document.body.querySelectorAll(".bd-dialog").length, 0);
}
{
  // "Change Pokémon" on a Pokémon that is already there: the editor stays.
  const set = { species: "Rillaboom", form: "Rillaboom", item: "", ability: "Grassy Surge", moves: [], nature: "Adamant", bonuses: [0, 0, 0, 0, 0, 0] };
  const editing = editSet(data, set, { format: "Doubles", title: "Edit Rillaboom" });
  await settle();
  await settle();
  const editor = document.body.querySelector(".bd-dialog-editor");
  ok("an occupied slot does not open the picker by itself", !document.body.querySelector(".bd-dialog-picker"));
  const change = editor.find((node) => node.tag === "button" && node.textContent === "Change Pokémon")[0];
  ok("it offers Change Pokémon", Boolean(change));
  change.click();
  await settle();
  const picker = document.body.querySelector(".bd-dialog-picker");
  ok("which opens the picker", Boolean(picker));
  picker.close();
  await settle();
  await settle();
  ok("and closing that picker leaves the editor open", editor.open === true, "the editor closed with it");
  editor.close();
  same("so cancelling it is still a cancel", await editing, undefined);
}

// =============================================================================
// 6. the picker does not jump
// =============================================================================

const css = source("builder", "builder.css");
// The rule that pins it is the one that also lets the bottom move; a second
// copy inside a media query must not be able to stand in for it.
const pickerRule = css.match(/\.bd-dialog-picker\s*\{[^}]*margin-bottom:\s*auto[^}]*\}/)?.[0] || "";
ok("the picker has a rule that lets its bottom edge move", Boolean(pickerRule), "no .bd-dialog-picker rule with margin-bottom: auto");
ok("and the same rule pins its top", /margin-top:\s*\d/.test(pickerRule), pickerRule || "(no rule)");
ok("the list is still allowed to shrink", /\.bd-dialog-picker \.bd-pick-list \{[^}]*max-height/.test(css));
ok("the heading's buttons sit in a row", /\.bd-dialog-head-actions \{[^}]*display:\s*flex/.test(css));

// =============================================================================
// 7. an evaluation that just ran is not called out of date
// =============================================================================

const page = source("builder", "builder-page.js");
ok("runEvaluation files its result under the team as it is now",
  /async function runEvaluation\(key = evaluationKey\(\)\)/.test(page),
  "a caller that passes no key would file the result under `undefined`, and the panel would ask to evaluate changes that were never made");

// =============================================================================

console.log(`\n${checked} checks, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.log(`  FAIL  ${failure}`);
  process.exit(1);
}
console.log("picker search: OK");
process.exit(0);
