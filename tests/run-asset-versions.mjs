// A DEPLOY HAS TO REACH THE PEOPLE WHO WERE HERE YESTERDAY.
//
// Cloudflare served /app.js, /styles.css and /builder/*.css with
// `Cache-Control: max-age=14400, must-revalidate` however loudly `_headers` asked for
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
// Since 3 Dec 2026 those URLs are also asked for `immutable` (the zone's four-hour TTL is a
// floor, not a ceiling, so a year is kept), which makes this suite load-bearing rather than
// merely useful: see section 10 for the one shape of mistake that a year-long cache cannot
// recover from on its own.
//
//   node tests/run-asset-versions.mjs
//
// Source text, no browser and no network. Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assetToken, graphVersion, stampAssetRefs, VERSIONED_ASSETS } from "../tools/asset-version.mjs";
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
const { tokens, stale, missing } = stampAssets({ check: true });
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

/* ------------------------------------------------- 5. the module graph: one version, in the path */
// A query cannot version a module graph. A relative specifier resolves against the importer's
// URL with the query DROPPED, so `?v=` on an entry refreshes ONLY the entry: `./engine.js` is
// fetched unversioned, a fresh entry meets stale imports, and an import whose exports no longer
// match makes the browser refuse EVERY module in the graph -- the page never runs and nor does
// its own error handling. The worker is the case that settles the design:
// `builder/analysis-worker.js` has 16 imports of its own and
// `new Worker(new URL("./analysis-worker.js", import.meta.url))` drops a query too.
//
// So the version is a PATH segment, which every relative resolution inherits. These checks pin
// the three ways that can silently come undone.
const VERSION = graphVersion(root);
notes.push(`module graph: /builder/v/${VERSION}/ (${readdirSync(join(root, "builder")).filter((n) => n.endsWith(".js")).length} modules)`);

ok("no module is in the per-file content-token list",
  VERSIONED_ASSETS.every((asset) => !/^builder\/.*\.js$/.test(asset)),
  "a per-file token on a module would version the entry and leave its imports stale");

for (const page of ["team-builder/index.html", "solver/index.html", "damage-calculator/index.html", "play/index.html"]) {
  const text = read(page);
  const refs = text.match(/(?:src|href)="\/builder\/[^"]*\.js[^"]*"/g) || [];
  ok(`${page} names at least one module`, refs.length > 0);
  for (const ref of refs) {
    // (a) at the current version -- a module edited without re-stamping leaves the old hash in
    // the HTML and returning visitors keep the whole old graph.
    ok(`${page}: ${ref} is at the current graph version`,
      ref.includes(`/builder/v/${VERSION}/`),
      `expected /builder/v/${VERSION}/ -- run: node tools/stamp-assets.mjs`);
    // (b) never at the bare path, which would be a second module instance with its own state
    // AND back on the four-hour cache.
    ok(`${page}: ${ref} is not at the unversioned path`,
      !/"\/builder\/[A-Za-z0-9_-]+\.js/.test(ref));
    // (c) and carries no query, so nobody re-adds the lever the path replaced.
    ok(`${page}: ${ref} carries no query`, !ref.includes("?"));
  }
}

/* ------------------------------------------------- 6. the version tracks the graph's shape too */
// A graph is only consistent if its SHAPE is versioned, not just its contents: adding or
// renaming a module has to move the version as surely as editing one does.
const dir = join(root, "builder");
const names = readdirSync(dir).filter((n) => n.endsWith(".js")).sort();
const hashOf = (entries) => {
  const h = createHash("sha256");
  for (const [name, text] of entries) { h.update(name, "utf8"); h.update("\0", "utf8"); h.update(text, "utf8"); h.update("\0", "utf8"); }
  return h.digest("hex").slice(0, 10);
};
const real = names.map((n) => [n, readFileSync(join(dir, n)).toString("utf8").replace(/\r\n/g, "\n")]);
ok("graphVersion reproduces the documented hash", hashOf(real) === VERSION);
ok("editing one module moves the version",
  hashOf(real.map(([n, t], i) => i === 0 ? [n, `${t}\n/* */\n`] : [n, t])) !== VERSION);
ok("renaming a module moves the version",
  hashOf(real.map(([n, t], i) => i === 0 ? [`zz-${n}`, t] : [n, t]).sort((a, b) => a[0] < b[0] ? -1 : 1)) !== VERSION);
ok("adding a module moves the version", hashOf([...real, ["zz-new.js", "export const x = 1;\n"]]) !== VERSION);
// ...and a stylesheet change does NOT, so the seven builder .css keep their own per-file tokens
// and a CSS fix does not make 70 modules refetch.
ok("a builder stylesheet is not part of the graph version",
  !names.some((n) => n.endsWith(".css")) && VERSIONED_ASSETS.includes("builder/builder.css"));

/* ------------------------------------------------- 7. the Function that serves /builder/ */
// preflight.mjs proves this file IMPORTS; nothing proved it SERVES. It is the single point of
// failure for all four app pages -- if it answers wrongly, every module 404s and no page runs --
// so it is exercised here against a stub asset binding and a stub next().
{
  const mod = await import(pathToFileURL(join(root, "functions/builder/[[path]].js")).href);
  let asked = null;
  let fellThrough = false;
  const env = {
    ASSETS: {
      async fetch(request) {
        asked = new URL(request.url).pathname;
        // What a real asset server does when the browser revalidates. 304 is NOT
        // `ok`, which is the trap this stub exists to keep sprung.
        if (request.headers.get("if-none-match")) {
          return new Response(null, { status: 304, headers: { etag: request.headers.get("if-none-match") } });
        }
        if (asked === "/builder/engine.js" || asked === "/builder/share-client.js") {
          return new Response("export const x = 1;", { status: 200, headers: { "content-type": "text/javascript" } });
        }
        if (asked === "/builder/builder.css") {
          return new Response(".x{}", { status: 200, headers: { "content-type": "text/css" } });
        }
        return new Response("nope", { status: 404 });
      },
    },
  };
  const V = ["v", "abc1234567"];
  const call = (path, { method = "GET", prefix = [], query = "", headers = {} } = {}) => {
    asked = null;
    fellThrough = false;
    const full = [...prefix, ...path];
    return mod.onRequest({
      request: new Request(`https://example.com/builder/${full.join("/")}${query}`, { method, headers }),
      params: { path: full },
      env,
      next: async () => { fellThrough = true; return new Response("static", { status: 200 }); },
    });
  };

  // -- shape 1: the versioned prefix, which is what the four app pages load.
  const good = await call(["engine.js"], { prefix: V });
  ok("the Function rewrites a versioned path onto the real module", asked === "/builder/engine.js");
  ok("...answers 200", good.status === 200);
  ok("...keeps the asset's content type, or the browser will not treat it as a module",
    (good.headers.get("content-type") || "").includes("javascript"));
  ok("...and marks it immutable, which a content-addressed URL has earned",
    /immutable/.test(good.headers.get("cache-control") || ""));
  ok("...and says which version was asked for", good.headers.get("x-builder-version") === "abc1234567");

  // -- shape 2: the BARE module path. This is the half that closes app.js's
  // search-query import, meta.js's share-client chain and share-page.js's static
  // import, none of which can be reached from the HTML. If it ever came back
  // immutable, /meta/ could render a share card off a four-hour-old engine.
  const bare = await call(["share-client.js"]);
  ok("a bare module path is served", bare.status === 200 && asked === "/builder/share-client.js");
  // no-store and not no-cache: on this zone a .js URL asking for less than four
  // hours is RAISED to four hours in the edge cache, so no-cache is ignored. Only a
  // response the edge will not store escapes that floor. Measured 3 Dec 2026.
  ok("...as no-store, the only short answer the zone honours for a .js URL",
    (bare.headers.get("cache-control") || "") === "no-store");
  ok("...and NEVER immutable", !/immutable/.test(bare.headers.get("cache-control") || ""));
  ok("...with no version header, because a bare path has no version",
    !bare.headers.get("x-builder-version"));

  // -- the seven stylesheets are served HERE rather than delegated to next(),
  // because they are render-blocking on all four app pages and a fall-through
  // that behaved unexpectedly would unstyle every one of them at once.
  const css = await call(["builder.css"], { query: "?v=cd997ebec2" });
  ok("a tokened stylesheet is served here, not delegated",
    css.status === 200 && asked === "/builder/builder.css" && !fellThrough);
  ok("...keeps its content type", (css.headers.get("content-type") || "").includes("css"));
  ok("...and is immutable, because its own token already addresses it",
    /immutable/.test(css.headers.get("cache-control") || ""));
  const untokened = await call(["builder.css"]);
  ok("...but WITHOUT a token it is addressed by nothing, so it is not frozen for a year",
    untokened.status === 200
      && !/immutable/.test(untokened.headers.get("cache-control") || ""));

  // -- the versioned shape is strict, because there the name BUILDS a path. The
  // whole of the path safety is the name test; nothing is "cleaned up".
  for (const [label, path] of [
    ["an extension that is not ours", ["sprite.png"]],
    ["a parent-directory segment", [".."]],
    ["an empty name", [""]],
  ]) {
    ok(`under a version the Function refuses ${label}`,
      (await call(path, { prefix: V })).status === 404);
  }
  ok("a versioned module that does not exist is a 404, not a 200 of the 404 page",
    (await call(["not-a-real-module.js"], { prefix: V })).status === 404);

  // -- a bare path it does not recognise is DELEGATED, never built into a path.
  // Delegating is what keeps a file added to builder/ later from 404ing, and it
  // is safe because next() serves the request's own URL.
  for (const [label, path] of [
    ["a nested path", ["sub", "engine.js"]],
    ["a traversal", ["..", "..", "app.js"]],
    ["a bare non-module", ["sprite.png"]],
  ]) {
    await call(path);
    ok(`${label} is delegated to the static assets rather than built into a path`,
      fellThrough && asked === null);
  }

  // -- a revalidating browser must get its 304 and not a 404. This is the bug
  // that `wrangler pages dev` caught and this stub had not: the asset server
  // answers a forwarded `If-None-Match` with 304, 304 is not in 200..299, and the
  // first draft turned it into "Not found". It was invisible under `immutable`
  // (a browser given a year does not ask again) and would have broken the share
  // chain and the search language on their SECOND load, where `must-revalidate`
  // makes the browser ask every time.
  for (const [label, opts] of [
    ["the versioned prefix", { prefix: V }],
    ["a bare module", {}],
  ]) {
    const fresh = await call(["engine.js"], { ...opts, headers: { "if-none-match": '"abc123"' } });
    ok(`a conditional request on ${label} is answered 304, never 404`, fresh.status === 304);
    ok("...and the 304 still carries our caching, or the next load has no rule to follow",
      /max-age|no-store/.test(fresh.headers.get("cache-control") || ""));
  }

  ok("a write method is refused",
    (await call(["engine.js"], { prefix: V, method: "POST" })).status === 405);
}

/* ------------------------------------------------- 8. the price still reaches cached clients */
// tests/run-pricing.mjs owns the price itself. What belongs here is the pairing the path
// version replaced the hand-turned `?v=p9-89[.N]` lever with on 3 Dec 2026: the price text
// lives INSIDE the hashed set (builder/builder-page.js `PRO_TERMS`, builder/solver-page.js), so
// a price change necessarily moves the graph version and therefore the URL. If a future change
// ever moved that text out of builder/ -- into the page HTML, say -- a price change would stop
// moving the version, and the old lever's job would silently belong to nobody.
for (const mod of ["builder-page.js", "solver-page.js"]) {
  ok(`${mod} is in the hashed set, so a price change moves the graph version`,
    readdirSync(dir).includes(mod));
  ok(`${mod} is where the price is quoted`,
    /Free for 7 days, then €\d+ a month or €\d+ a year/.test(readFileSync(join(dir, mod), "utf8")),
    "if the price moved out of a hashed module, nothing makes a price change bust the cache");
}

/* ------------------------------------------------- 9. an out-of-date token is really detected */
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

/* ------------------------------------------------- 10. nothing names an immutable asset BARE */
// THE ONE MISTAKE `_headers` CANNOT SURVIVE, so it is checked and not remembered.
//
// `_headers` matches on PATH ONLY -- it cannot see `?v=`. A rule marking `/styles.css`
// `immutable` therefore marks the BARE url immutable too, and the two cases fail very
// differently:
//
//   tokened   a stale token is BOUNDED. The HTML is `no-cache` and really does update
//             (`cf-cache-status: DYNAMIC`), and the generator re-stamps on every publish,
//             so a new URL arrives and replaces the cached one.
//   bare      addressed by NOTHING. No new URL ever arrives, so a year is a year: no
//             deploy, no re-stamp and no amount of reloading reaches it.
//
// The list is derived from `_headers` itself rather than repeated here, so a rule added
// there is covered without anybody having to remember this file. Two Functions named
// `/styles.css` bare until 3 Dec 2026 -- the licence portal's status pages and the share
// page's no-template fallback, both of which build a whole document as a string, which is
// how they escaped every scheme written into the HTML. They are stamped now, via
// EMBEDDED_PAGES; this check is what stops the third one.
const immutablePaths = (() => {
  const out = [];
  let path = null;
  for (const line of read("_headers").split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    if (line.startsWith("/")) { path = line.trim(); continue; }
    if (path && /cache-control:/i.test(line) && /immutable/i.test(line)) { out.push(path); path = null; }
    if (!line.trim()) path = null;
  }
  return out;
})();
ok("_headers marks the four content-addressed leaves immutable",
  ["/app.js", "/styles.css", "/meta.js", "/meta.css"].every((p) => immutablePaths.includes(p)),
  `immutable in _headers: ${immutablePaths.join(", ") || "none"}`);

/** Every Pages Function, because a Function can build a page as a string. */
function functionFiles(dir = join(root, "functions"), out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) functionFiles(join(dir, entry.name), out);
    else if (entry.name.endsWith(".js")) out.push(join(dir, entry.name));
  }
  return out;
}

/**
 * The four spellings of a bare reference, as plain strings.
 *
 * Deliberately not a regex: the whole attribute value has to be the asset's own path with
 * the closing quote straight after, which is exactly what `includes` of the full
 * `src="..."` gives for free -- and `href="x/app.js"` is not any of these four. An asset
 * name is matched literally, so nothing here has to be escaped and there is no pattern to
 * get subtly wrong.
 */
const bareSpellings = (asset) => [
  `src="${asset}"`, `src="/${asset}"`, `href="${asset}"`, `href="/${asset}"`,
];

const bareOffenders = [];
for (const file of [...pageFiles(), ...functionFiles()]) {
  const text = readFileSync(file, "utf8");
  for (const path of immutablePaths) {
    const asset = path.slice(1);
    if (!VERSIONED_ASSETS.includes(asset)) continue;
    if (bareSpellings(asset).some((spelling) => text.includes(spelling))) {
      bareOffenders.push(`${relative(root, file).split(sep).join("/")} -> ${path}`);
    }
  }
}
ok("no page and no Function names an immutable asset without its token",
  bareOffenders.length === 0,
  bareOffenders.length
    ? `${bareOffenders.length}: ${bareOffenders.slice(0, 5).join("; ")} -- a bare url under an immutable rule freezes for a YEAR with nothing able to reach it; give it a token, or add the file to EMBEDDED_PAGES in tools/stamp-assets.mjs`
    : "");

// And the list that does that stamping must not rot into a no-op: a file on it that names
// nothing is a file whose markup has moved on without it.
ok("every file on EMBEDDED_PAGES still names an asset to stamp",
  !missing.length,
  missing.length ? `names nothing: ${missing.join(", ")}` : "");

if (failures.length) {
  console.error(`run-asset-versions: ${failures.length} of ${checked} checks FAILED`);
  for (const line of failures) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`run-asset-versions: ${checked} checks passed`);
for (const line of notes) console.log(`  ${line}`);
