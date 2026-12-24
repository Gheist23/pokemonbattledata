/**
 * PUT THE CURRENT CONTENT TOKEN ON EVERY ASSET REFERENCE IN EVERY PAGE.
 *
 *   node tools/stamp-assets.mjs            stamp, and report what moved
 *   node tools/stamp-assets.mjs --check    report only, non-zero if stale
 *
 * `tools/asset-version.mjs` explains why the tokens exist at all: Cloudflare
 * served /app.js, /styles.css and /builder/*.css with `max-age=14400` whatever
 * `_headers` asked for, so a returning visitor ran the previous deploy's code
 * for up to four hours unless the URL itself changed.
 *
 * SINCE 3 DEC 2026 THE STAKES ARE HIGHER, so this tool matters more than it did:
 * those URLs are now asked for `immutable`, which the zone keeps. A token that
 * is current costs a visitor nothing at all; a token this tool failed to move is
 * no longer a four-hour problem but one that lasts until the next publish
 * re-stamps the HTML -- and on a BARE path, which `_headers` cannot tell apart
 * from a tokened one, it would last a year. Hence EMBEDDED_PAGES below, and the
 * check in `tests/run-asset-versions.mjs` that no page or Function names one of
 * those four assets without its token.
 *
 * WHY THIS IS A TOOL OF ITS OWN and not only a step inside the generator: a
 * change to `styles.css` or `app.js` alone needs nothing regenerated, and
 * `generate-manifest.mjs` rewrites some 4,000 files and needs the whole battle
 * data present to do it. Requiring a full generate in order to push a CSS fix to
 * returning visitors would mean a deploy nobody wants to make, and the fix would
 * go out unstamped instead. This runs in about a second against the tree as it
 * stands.
 *
 * `--check` is what `tests/run-asset-versions.mjs` calls. It fails when a page
 * names a token that is not the current hash of the file it points at, which is
 * exactly the state "somebody edited app.js and did not re-stamp" -- the state
 * in which the deploy silently does not reach anybody who visited today.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { assetTokens, graphVersion, stampAssetRefs, stampModuleRefs, VERSIONED_ASSETS } from "./asset-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Every page that could name an asset.
 *
 * The skip list is copied deliberately from `syncRegulationFooters` in
 * generate-manifest.mjs, which has walked this same tree over all 2,874
 * generated pages for months: only directories that cannot hold a page, and NO
 * list of the page directories themselves, because an out-of-date list of those
 * is the bug that function's own comment warns about.
 */
const SKIP = new Set([
  "node_modules", ".git", ".wrangler", ".claude", "tests", "data", "builder",
  "pokemon_champions_assets",
]);

/**
 * Files that are not pages but BUILD one as a string.
 *
 * Both of these Functions emit a whole HTML document with the site stylesheet
 * linked in it, and both named it with no token -- so the licence portal's
 * status pages and the share page's no-template fallback were the only two
 * browser-reachable requests for the BARE path left on the site. Their own
 * source comments acknowledged the consequence: a visitor could get those pages
 * styled by a four-hour-old stylesheet.
 *
 * That now matters more than it did, because `_headers` marks the tokened
 * stylesheet `immutable` and _headers MATCHES ON PATH ONLY -- it cannot see the
 * query, so the rule lands on the bare URL too. A bare request would be frozen
 * for a YEAR with nothing able to reach it, which is why these two are stamped
 * and why run-asset-versions.mjs fails if a third bare reference appears.
 *
 * An explicit list of two, and not a walk over `functions/`: a walk would put
 * every Function this repository has -- including the ones that serve assets --
 * inside the blast radius of a regex, in order to find files that can be named
 * instead. They are rewritten by the SAME `stampAssetRefs` the pages use, which
 * only ever replaces a query inside an attribute it has matched in full, so it
 * can no more remove content from a Function than from a page.
 */
export const EMBEDDED_PAGES = [
  "functions/api/license/portal.js",
  "functions/api/share/[code].js",
];

export function pageFiles(dir = root, depth = 1, out = []) {
  if (depth > 5) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) pageFiles(join(dir, entry.name), depth + 1, out);
    } else if (entry.name.endsWith(".html")) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

/**
 * Stamp (or, with `check`, only inspect) every page.
 *
 * Returns the pages it changed and the pages that are stale, so the caller can
 * print whichever it cares about. A page with no asset reference at all is not
 * stale -- plenty of generated pages are, correctly, not in the business of
 * loading app.js.
 */
/** The module count for the log line, counted and not remembered. */
function moduleCount() {
  return readdirSync(join(root, "builder")).filter((n) => n.endsWith(".js")).length;
}

export function stampAssets({ check = false, templateOnly = false } = {}) {
  const tokens = assetTokens(root);
  // The whole /builder/*.js graph shares one version, carried in the PATH rather
  // than a query so that every relative import, the dynamic import and the Worker
  // URL inherit it. Only the four app pages and the plans page name a module, so
  // this is a no-op on the other 2,883.
  const version = graphVersion(root);
  const changed = [];
  const stale = [];
  // `templateOnly` is the same two-phase shape `syncRegulationFooters` uses, and
  // for the same reason: `basePageHtml` READS index.html as the template for all
  // 2,874 generated pages, so the template has to carry the current token before
  // generation starts or every page it writes inherits yesterday's. The full
  // walk afterwards then catches the hand-written pages, which no generator
  // touches.
  // The embedded pages join the full walk but NOT the `templateOnly` phase:
  // that phase exists only so index.html carries the token before the generator
  // reads it as the template, and no generator reads a Function.
  const embedded = new Set(templateOnly ? [] : EMBEDDED_PAGES);
  const files = templateOnly
    ? [join(root, "index.html")]
    : [...pageFiles(), ...EMBEDDED_PAGES.map((p) => join(root, p))];
  // A listed file that names no asset at all has had its markup restructured and
  // the stamp has silently stopped applying to it. That is how this list rots
  // into a no-op, so it is a failure and not a shrug.
  const missing = [];
  for (const file of files) {
    const name = relative(root, file).replace(/\\/g, "/");
    // A page comes from a walk of the tree and therefore exists. An EMBEDDED_PAGE
    // is NAMED, so it can be renamed or deleted out from under this list -- and
    // reading it blind would abort the generator (which calls this as its last
    // write) with an ENOENT stack instead of saying which list is out of date.
    // Same bucket as a listed file that names nothing: the list has rotted.
    if (embedded.has(name) && !existsSync(file)) { missing.push(name); continue; }
    const before = readFileSync(file, "utf8");
    const assets = stampAssetRefs(before, tokens);
    const modules = stampModuleRefs(assets.html, version);
    const html = modules.html;
    if (embedded.has(name) && !assets.found.length) missing.push(name);
    if (html === before) continue;
    stale.push({ page: name, refs: [...new Set([...assets.found, ...modules.found])] });
    if (!check) {
      writeFileSync(file, html);
      changed.push(name);
    }
  }
  return { tokens, version, changed, stale, missing };
}

// Only when run directly, so importing this from the generator or a test does
// not stamp anything as a side effect.
if (process.argv[1] && statSync(process.argv[1]).isFile()
    && relative(root, process.argv[1]).replace(/\\/g, "/") === "tools/stamp-assets.mjs") {
  const check = process.argv.includes("--check");
  const { tokens, version, changed, stale, missing } = stampAssets({ check });
  for (const asset of VERSIONED_ASSETS) console.log(`  ${asset}?v=${tokens.get(asset)}`);
  console.log(`  /builder/v/${version}/  (the whole module graph, ${moduleCount()} modules)`);
  if (missing.length) {
    console.error(`stamp-assets: ${missing.length} file(s) on EMBEDDED_PAGES cannot be stamped`);
    for (const name of missing) {
      console.error(`  - ${name} ${existsSync(join(root, name)) ? "names no asset -- was its stylesheet link restructured?" : "does not exist -- renamed or deleted?"}`);
    }
    console.error(`a listed file that cannot be stamped must be fixed, or taken off EMBEDDED_PAGES`);
    process.exit(1);
  }
  if (check) {
    if (!stale.length) {
      console.log(`stamp-assets: every page carries the current token`);
      process.exit(0);
    }
    console.error(`stamp-assets: ${stale.length} page(s) carry a stale or missing token`);
    for (const { page, refs } of stale.slice(0, 20)) console.error(`  - ${page} (${refs.join(", ")})`);
    if (stale.length > 20) console.error(`  ... and ${stale.length - 20} more`);
    console.error(`run: node tools/stamp-assets.mjs`);
    process.exit(1);
  }
  console.log(`stamp-assets: ${changed.length} page(s) brought up to date`);
}
