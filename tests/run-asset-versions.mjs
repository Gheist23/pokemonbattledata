// A DEPLOY HAS TO REACH THE PEOPLE WHO WERE HERE YESTERDAY.
//
// Cloudflare serves /app.js, /styles.css and /builder/*.css with
// `Cache-Control: max-age=14400, must-revalidate` however loudly `_headers` asks for
// `no-cache, max-age=0, must-revalidate`. Measured on 3 Dec 2026 straight after deploying
// f1067b024dd: from inside the page, `fetch('/app.js')` came back 121,243 bytes WITHOUT the
// change, `fetch('/app.js', {cache:'reload'})` 122,012 bytes WITH it, both
// `cf-cache-status: REVALIDATED`. The edge was right and the browser was four hours behind.
//
// That is the worst shape a bug can have: the deploy IS live, the served file's md5 DOES match
// the commit, `curl` reports success -- and the thing on screen is still last week's code. It
// cost a session of wrong conclusions once already, and Ctrl+Shift+R does not clear it, because
// a `fetch()` issued by page script reads the HTTP cache.
//
// The fix is to put the content hash in the URL, so a deploy is a new URL and a browser cannot
// serve it from a cache it was never in. This suite is the part that keeps working: a token is
// worthless the moment it stops moving with the bytes, and nothing about a stale token LOOKS
// wrong -- the page is valid, the asset is there, it is simply the old one.
//
//   node tests/run-asset-versions.mjs
//
// Source text, no browser and no network. Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assetToken, stampAssetRefs, VERSIONED_ASSETS } from "../tools/asset-version.mjs";
import { pageFiles, stampAssets } from "../tools/stamp-assets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");

const failures = [];
let checked = 0;
const notes = [];
function ok(what, pass, detail = "") {
  checked += 1;
  if (!pass) failures.push(detail ? `${what} -- ${detail}` : what);
}

/* ------------------------------------------------- 1. every page carries the current token */
// The one check that matters in production. `stampAssets({check:true})` returns the pages whose
// token is not the current hash of the file they point at, which is exactly the state
// "somebody edited app.js and did not re-stamp" -- the state in which the deploy quietly does
// not reach anybody who visited today.
const { tokens, stale } = stampAssets({ check: true });
ok("every page carries the current content token for the assets it loads",
  stale.length === 0,
  stale.length
    ? `${stale.length} stale, first: ${stale.slice(0, 5).map((s) => s.page).join(", ")} -- run: node tools/stamp-assets.mjs`
    : "");
for (const asset of VERSIONED_ASSETS) notes.push(`${asset}?v=${tokens.get(asset)}`);

/* ------------------------------------------------- 2. the template, which 2,874 pages inherit */
// index.html is the template `basePageHtml()` reads for every generated page, so its two refs
// are the ones that decide whether the whole site is versioned or none of it is.
const landing = read("index.html");
for (const asset of ["app.js", "styles.css"]) {
  ok(`index.html loads ${asset} with its content token`,
    new RegExp(`(?:src|href)="${asset.replace(/\./g, "\\.")}\\?v=${tokens.get(asset)}"`).test(landing));
}
// And a generated page really did inherit it, rather than the template alone being right.
const sample = read("pokemon", "garchomp", "index.html");
ok("a generated page inherits the template's tokens",
  sample.includes(`app.js?v=${tokens.get("app.js")}`)
  && sample.includes(`styles.css?v=${tokens.get("styles.css")}`));

/* ------------------------------------------------- 3. the token tracks the bytes */
// The behavioural check, and the reason this suite is not three assertions about the current
// state: a token that does not MOVE when the file moves is the whole bug, so prove it moves.
const appJs = readFileSync(join(root, "app.js"));
ok("a one-character change to an asset changes its token",
  assetToken(appJs) !== assetToken(Buffer.concat([appJs, Buffer.from("\n/* */\n")])));
// ...and does NOT move when only the line endings differ, or every visitor on a CRLF checkout
// is handed a fresh copy of an identical file. `.gitattributes` pins LF, but a partly rewritten
// file can still carry both.
ok("line endings alone do not change a token",
  assetToken(Buffer.from("a {}\nb {}\n")) === assetToken(Buffer.from("a {}\r\nb {}\r\n")));

/* ------------------------------------------------- 4. stamping cannot remove content */
// A previous attempt at this same four-hour problem -- the `.bd-loading` watchdog -- replaced
// the body of pages that were working perfectly well, because it judged a symptom a healthy
// page also shows. This one runs over all 2,874 generated pages, so it is held to the stricter
// promise: the ONLY difference it may make to a page is the tokens it inserts.
// Strip every hex content token from both sides and the two must be character-for-character
// equal. That is the exact statement of "the only thing it did was insert tokens" -- stronger
// than comparing lengths, and it holds whatever state the page started in: already stamped,
// never stamped, or carrying a token from an older deploy. The price lever `?v=p9-89.1` is not
// hex, so it survives the strip on both sides and is compared like any other content.
const stripTokens = (html) => html.replace(/\?v=[0-9a-f]{10}(?=")/g, "");
let contentChanged = 0;
let notIdempotent = 0;
const pages = pageFiles();
for (const file of pages) {
  const before = readFileSync(file, "utf8");
  const once = stampAssetRefs(before, tokens);
  const twice = stampAssetRefs(once.html, tokens);
  if (twice.html !== once.html) notIdempotent += 1;
  if (stripTokens(once.html) !== stripTokens(before)) contentChanged += 1;
}
ok("stamping a page only ever inserts tokens, never removes or alters content",
  contentChanged === 0, `${contentChanged} page(s) differed by more than their tokens`);
ok("stamping is idempotent", notIdempotent === 0, `${notIdempotent} page(s) changed on a second pass`);
notes.push(`${pages.length} page(s) walked`);

/* ------------------------------------------------- 5. the module graph is left alone, on purpose */
// `/builder/*.js` is an ES module graph and is deliberately NOT in VERSIONED_ASSETS. A token on
// the entry refreshes ONLY the entry: relative specifiers resolve against the entry's URL with
// the query DROPPED, so `./engine.js` is fetched unversioned and a fresh entry meets stale
// imports -- and an import whose exports no longer match makes the browser refuse EVERY module
// in the graph, so the page never runs and its own error handling never runs either.
// `builder/analysis-worker.js` imports 16 modules of its own and
// `new Worker(new URL("./analysis-worker.js", import.meta.url))` drops the query too, so a
// half-versioned graph would also put a fresh page against a stale worker.
//
// So this check exists to fail if somebody "finishes the job" by adding a content token to a
// module entry. Covering the graph needs ONE version shared by the page, the worker and
// everything either imports -- a different change, not an extension of this one.
ok("no module is in the content-token list",
  VERSIONED_ASSETS.every((asset) => !/^builder\/.*\.js$/.test(asset)));
for (const page of ["team-builder/index.html", "solver/index.html", "damage-calculator/index.html", "play/index.html"]) {
  const text = read(page);
  const moduleRefs = text.match(/(?:src|href)="\/builder\/[a-z0-9-]+\.js(\?[^"]*)?"/g) || [];
  for (const ref of moduleRefs) {
    // `?v=p9-89[.N]` is the hand-turned price lever and is allowed; a hex content token is not.
    ok(`${page}: ${ref} carries no content token`, !/\?v=[0-9a-f]{10}"/.test(ref),
      "a content token on a module entry refreshes the entry only and leaves its imports stale");
  }
}

/* ------------------------------------------------- 6. the price lever still works */
// tests/run-pricing.mjs owns this, but the stamper runs over the same two files and must not
// have eaten the token it pins.
ok("the module entries keep their price cache-bust token",
  /src="\/builder\/builder-page\.js\?v=p\d+-\d+(?:\.\d+)?"/.test(read("team-builder", "index.html"))
  && /src="\/builder\/solver-page\.js\?v=p\d+-\d+(?:\.\d+)?"/.test(read("solver", "index.html")));

/* ------------------------------------------------- 7. an out-of-date token is really detected */
// The suite's own failure mode, proven rather than assumed, and proven WITHOUT writing into the
// tree: another session may be working in this worktree, and the publisher's `git add .` would
// commit a probe file left behind by a crash. A page carrying last deploy's token must come back
// rewritten, and one carrying the right token must come back untouched -- which together are
// what `stampAssets({check:true})` reports on.
const stalePage = `<link rel="stylesheet" href="/styles.css?v=0000000000" />\n`;
ok("an out-of-date token is rewritten to the current one",
  stampAssetRefs(stalePage, tokens).html === `<link rel="stylesheet" href="/styles.css?v=${tokens.get("styles.css")}" />\n`);
const freshPage = `<script src="/app.js?v=${tokens.get("app.js")}"></script>\n`;
ok("a page already carrying the current token is left exactly as it is",
  stampAssetRefs(freshPage, tokens).html === freshPage);
// And an unrelated query is not hijacked: only `?v=<hex>` is ours.
const otherQuery = `<link rel="stylesheet" href="/styles.css?theme=dark" />\n`;
ok("a reference carrying some other query is left alone",
  stampAssetRefs(otherQuery, tokens).html === otherQuery);

if (failures.length) {
  console.error(`run-asset-versions: ${failures.length} of ${checked} checks FAILED`);
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`run-asset-versions: ${checked} checks passed`);
for (const line of notes) console.log(`  ${line}`);
