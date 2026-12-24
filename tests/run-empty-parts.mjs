// A PART THAT IS MISSING MUST NOT BE SPELLED OUT.
//
// The browser's own node.append() turns whatever is not a node into text, so
//
//     host.append(title, teams.length > 1 ? chooser() : null, button)
//
// puts the word "null" on the page for everybody with one team. It is an easy line to write,
// because the same thing inside h() is fine -- h() skips null, undefined and false -- and it looks
// like nothing in review. It has reached visitors three times: the library panel of an empty team,
// the meta alert box with one saved team (26 Nov to 24 Dec 2026), and the Damage Calculator's
// result under every move without a modifier (1 Nov to 24 Dec).
//
// So this looks for the pattern in every script a page runs, and then draws the box. The
// calculator's result is drawn in tests/run-calc-page.mjs, which already carries that page.
//
// The way to leave a part out is `...(watch ? [watch] : [])`.
//
//   node tests/run-empty-parts.mjs
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let checked = 0;
const failures = [];
const ok = (label, passed, detail = "") => {
  checked += 1;
  if (!passed) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const same = (label, got, want) =>
  ok(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

// --------------------------------------------------------------- 1. the pattern, in the source

/** What follows `from`, cut at its own commas, up to the bracket that closes it. Every piece comes
 *  without its strings, its comments and whatever is inside further brackets -- other than a pair
 *  put around the piece itself, `(x ? y : null)`, which changes nothing. */
function outline(text, from) {
  const pieces = [""];
  let depth = 0;
  let around = 0;
  for (let i = from; i < text.length; i += 1) {
    const char = text[i];
    if (char === "/" && text[i + 1] === "/") { i = text.indexOf("\n", i); if (i < 0) break; continue; }
    if (char === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i) + 1; if (i < 1) break; continue; }
    if (char === '"' || char === "'" || char === "`") {
      for (i += 1; i < text.length && text[i] !== char; i += 1) {
        if (text[i] === "\\") i += 1;
        else if (char === "`" && text[i] === "$" && text[i + 1] === "{") {
          let open = 0;
          for (i += 1; i < text.length; i += 1) {
            if (text[i] === "{") open += 1;
            else if (text[i] === "}" && (open -= 1) === 0) break;
          }
        }
      }
      if (!depth) pieces[pieces.length - 1] += "text";
      continue;
    }
    if (char === "(" && !depth && !pieces.at(-1).trim()) { around += 1; continue; }
    if (char === ")" && !depth && around) { around -= 1; continue; }
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) { if (!depth) break; depth -= 1; }
    else if (char === "," && !depth) pieces.push("");
    else if (!depth) pieces[pieces.length - 1] += char;
  }
  return pieces.map((piece) => piece.replace(/\s+/g, " ").trim());
}

/** The lines of a script on which the browser is handed a part that can be missing. */
function risky(text) {
  const lines = [];
  for (const call of text.matchAll(/\.(?:append|prepend|replaceChildren|replaceWith|before|after)\(/g)) {
    // Not a call but a comment about one.
    if (/^\s*(?:\/\/|\/?\*)/.test(text.slice(text.lastIndexOf("\n", call.index) + 1, call.index))) continue;
    const empty = outline(text, call.index + call[0].length).some((piece) =>
      !piece.startsWith("...") && (/(?:^|[?:] ?)(?:null|undefined|false)$/.test(piece) || piece.includes("&&")));
    if (empty) lines.push(text.slice(0, call.index).split("\n").length);
  }
  return lines;
}

for (const [what, code, want] of [
  ["a part or null", 'host.append(title, many ? chooser() : null);', 1],
  ["null or a part", "host.append(none ? null : chooser());", 0],
  ["a part or undefined", "row.prepend(icon ? img : undefined)", 1],
  ["a condition and a part", "host.append(a, open && h('p'))", 1],
  ["in brackets of its own", "host.append(a, (many ? chooser(() => go()) : null), b)", 1],
  ["a part in brackets of its own", "host.append((a), (many ? one : other))", 0],
  ["over several lines, with a comment and a comma in a string", 'verdict.append(\n  h("p", {}, "a, b"),\n  // named, when there are any\n  line ? h("p", {}, line) : null,\n  h("p"))', 1],
  ["null where h() skips it", 'host.append(h("p", {}, line ? h("b", {}, line) : null))', 0],
  ["null inside a template", "host.append(`${line ? line : null}`)", 0],
  ["a spread that leaves it out", "host.append(...(watch ? [watch] : []))", 0],
  ["an ordinary call", "host.append(title, button)", 0],
  ["a comment about one", " * `node.append(x ? y : null)`\n  // node.append(x ? y : null)", 0],
]) same(`the search itself: ${what}`, risky(code).length, want);

// Data, pictures, what the publisher generates per Pokemon, item, move and team, and what is not a
// page at all.
const SKIP = new Set(["abilities", "assets", "data", "functions", "items", "moves", "node_modules", "pokemon", "pokemon_champions_assets", "rankings", "teams", "tests", "tools"]);
function* scripts(folder) {
  for (const name of readdirSync(folder)) {
    if (name.startsWith(".") || (folder === root && SKIP.has(name))) continue;
    const path = join(folder, name);
    if (statSync(path).isDirectory()) yield* scripts(path);
    else if (/\.(?:m?js|html)$/.test(name)) yield path;
  }
}
let calls = 0;
const files = [...scripts(root)];
for (const file of files) {
  const text = readFileSync(file, "utf8");
  calls += (text.match(/\.(?:append|prepend|replaceChildren|replaceWith|before|after)\(/g) || []).length;
  const lines = risky(text);
  ok(`${relative(root, file).replace(/\\/g, "/")} hands the browser no part that can be missing (spread it: ...(x ? [x] : []))`,
    !lines.length, `line ${lines.join(", ")}`);
}
ok("the search has read the page scripts", files.length > 50 && calls > 150, `${files.length} files, ${calls} calls`);

// --------------------------------------------------------------- 2. drawn

/** As much of a page as h() and the box touch, and append() as a browser does it. */
class Part {
  constructor(tag, text = "") { Object.assign(this, { tag, text, parts: [], dataset: {}, style: {} }); }
  append(...parts) { this.parts.push(...parts.map((part) => (part instanceof Part ? part : new Part("", String(part))))); }
  setAttribute() {}
  addEventListener() {}
  words() { return this.tag ? this.parts.flatMap((part) => part.words()) : [this.text]; }
  all(name) { return this.parts.flatMap((part) => [...(part.className === name ? [part] : []), ...part.all(name)]); }
}
globalThis.Node = Part;
globalThis.document = { createElement: (tag) => new Part(tag), createTextNode: (text) => new Part("", text) };
const load = (name) => import(pathToFileURL(join(root, "builder", name)).href);
const { h } = await load("ui.js");
const { watchBlock } = await load("watch.js");

same("h() leaves out what is missing, and keeps a zero",
  h("p", {}, "a", null, undefined, false, 0, ["b", [null, "c"]]).words(), ["a", "0", "b", "c"]);
{
  const host = new Part("p");
  host.append("a", null);
  same("...where append() spells it out, here as in a browser", host.words(), ["a", "null"]);
}

const team = (id, name) => ({ id, title: name, team: [[name]] });
for (const [many, teams] of [["one", [team("a", "Pelipper")]], ["two", [team("a", "Pelipper"), team("b", "Tyranitar")]]]) {
  const box = watchBlock({ format: "Doubles", selectedTeamId: "a", teams });
  const words = box.words();
  same(`the meta alert box with ${many} saved team(s) says no "null"`, words.filter((word) => /^(?:null|undefined|false)$/.test(word.trim())), []);
  ok("...and is all there", words.some((word) => word.includes("Get a note when it moves")) && words.includes("Watch the meta"), words.join(" | "));
  same(`...with ${many === "one" ? "nothing to choose from" : "both teams to choose from"}`, box.all("bd-watch-tick").length, many === "one" ? 0 : 2);
}

if (failures.length) {
  console.error(`run-empty-parts: ${failures.length} of ${checked} checks failed`);
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`run-empty-parts: ${checked} checks passed (${files.length} files, ${calls} calls)`);
