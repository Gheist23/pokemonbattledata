/**
 * CONTENT TOKENS FOR THE ASSETS CLOUDFLARE REFUSES TO SERVE no-cache.
 *
 *   /app.js, /styles.css and /builder/*.css USED to be asked for as
 *   `no-cache, max-age=0, must-revalidate` in `_headers`, and the zone answered
 *   `max-age=14400, must-revalidate` anyway. Measured again on 3 Dec 2026 right
 *   after deploying f1067b024dd: from inside the page, `fetch('/app.js')`
 *   returned 121,243 bytes WITHOUT the change just deployed, while
 *   `fetch('/app.js', {cache:'reload'})` returned 122,012 bytes WITH it. Both
 *   `cf-cache-status: REVALIDATED`, so the EDGE was serving the new file: the
 *   stale copy was the browser's own HTTP cache, held open for four hours by a
 *   max-age the site did not ask for.
 *
 * The real fix is not in this repository -- the zone's Browser Cache TTL has to
 * be set to "Respect Existing Headers" in the Cloudflare dashboard. Until then a
 * deploy reaches a brand-new visitor at once and a returning one up to four
 * hours later, which is why a change can be live, byte-verified with curl, and
 * still not be what is running on screen.
 *
 * So: put the content in the URL. `app.js?v=<hash>` is a DIFFERENT URL from
 * `app.js?v=<older hash>`, and a browser cannot answer a request for a URL it
 * has never seen out of its cache, whatever max-age it was given. The HTML that
 * names the URL is served `no-cache` and does update immediately (it is
 * `cf-cache-status: DYNAMIC`), so the fresh HTML points at the fresh asset and
 * the four-hour window closes.
 *
 * AND ONCE THE URL IS THE CONTENT, REVALIDATING IT IS WASTE. Since 3 Dec 2026
 * `_headers` asks for `public, max-age=31536000, immutable` on the four leaves
 * at the site root rather than the `no-cache` it used to ask for: the zone's
 * four-hour TTL turned out to be a FLOOR and not a ceiling, so a year is simply
 * kept. There is nothing a conditional request on `app.js?v=<hash>` can
 * discover, and every visitor was making four of them per four hours to be told
 * so. The seven `/builder/*.css` get the same from
 * `functions/builder/[[path]].js`, which -- unlike `_headers`, whose rules match
 * on PATH ONLY -- can see whether a token is present and so refuses to freeze
 * the bare path. That difference is why nothing on this site may name these four
 * without their token, and why `tests/run-asset-versions.mjs` fails if anything
 * does.
 *
 * WHY A HASH AND NOT A DATE OR A COUNTER. The token only has to CHANGE when the
 * bytes change -- and, just as importantly, NOT change when they do not. A date
 * would throw away every visitor's cached stylesheet on a day the stylesheet was
 * untouched; a hash makes the deploy free in that case. The token is a cache
 * KEY, not a checksum anyone verifies: nothing breaks if it fails to equal the
 * hash of what is served, the only failure is a token that fails to MOVE when
 * the bytes move. `tests/run-asset-versions.mjs` is what keeps it moving.
 *
 * WHY THE MODULE GRAPH IS NOT IN THIS LIST -- AND WHERE IT IS INSTEAD. Every
 * file in `VERSIONED_ASSETS` is a classic script or a stylesheet: a leaf with no
 * imports, so a per-file token cannot disagree with anything. `/builder/*.js` is
 * an ES module graph, and a token on the entry refreshes ONLY the entry, because
 * a relative specifier resolves against the importer's URL with the query
 * DROPPED -- so `./engine.js` is fetched unversioned and a fresh entry meets
 * stale imports, which is the all-or-nothing refusal.
 *
 * The graph is therefore versioned by PATH and not by query:
 * `/builder/v/<graphVersion>/<file>`, served by
 * `functions/builder/[[path]].js`, because a path segment is
 * INHERITED by every relative resolution instead of dropped -- static imports,
 * the dynamic `import("./screenshot-import.js")`, and the Worker URL alike.
 * `graphVersion()` below is that one version; the Function's header explains why
 * the worker is the case a page-only scheme gets wrong.
 *
 * The seven `/builder/*.css` stay here on per-file tokens rather than moving under
 * the prefix: they are leaves loaded straight from the HTML, nothing imports
 * them, and a per-file token means a stylesheet change does not make 70 modules
 * refetch.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The assets that get a token, as paths relative to the site root.
 *
 * Leaves only -- nothing in here imports anything, so a stale neighbour is
 * impossible by construction. See the header for why `/builder/*.js` is absent.
 */
export const VERSIONED_ASSETS = [
  "app.js",
  "styles.css",
  // /meta/ loads its own pair, and they had exactly the same four-hour problem as
  // app.js -- missed on the first pass because the grep that found the others
  // started from index.html, which does not load them.
  "meta.js",
  "meta.css",
  "builder/builder.css",
  "builder/optimize.css",
  "builder/play.css",
  "builder/solver.css",
  "builder/suggest.css",
  "builder/tournament.css",
  "builder/wheel.css",
];

/**
 * The token for one asset's bytes.
 *
 * CRLF is normalised away first. `.gitattributes` declares `* text=auto eol=lf`
 * so the working tree is LF here, but a checkout on a machine that predates that
 * file -- or any tool that rewrites part of a file -- can leave CRLF behind, and
 * a token that changed with the line endings would invalidate every visitor's
 * cache for a file whose content is identical. Ten hex characters is 40 bits:
 * far more than enough to tell consecutive versions of eight files apart.
 */
export function assetToken(bytes) {
  const text = bytes.toString("utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 10);
}

/** Every versioned asset's current token, keyed by its site-root-relative path. */
export function assetTokens(root) {
  const tokens = new Map();
  for (const asset of VERSIONED_ASSETS) {
    tokens.set(asset, assetToken(readFileSync(join(root, asset))));
  }
  return tokens;
}

/**
 * ONE version for the whole `/builder/*.js` graph: the hash of every module in
 * it, name and bytes alike.
 *
 * Every module, not just the ones an entry reaches, and the NAME as well as the
 * content, so that adding, deleting or renaming a module moves the version too --
 * a graph is only consistent if its shape is part of what is being versioned.
 * The `.css` in the directory is excluded on purpose: it is not in the graph (see
 * the header), and including it would make a stylesheet change refetch 70
 * modules.
 *
 * Deterministic: sorted by name, and the same CRLF normalisation as a single
 * asset, so two checkouts of one commit produce one version.
 */
export function graphVersion(root) {
  const dir = join(root, "builder");
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".js")).sort()) {
    const text = readFileSync(join(dir, name)).toString("utf8").replace(/\r\n/g, "\n");
    hash.update(name, "utf8");
    hash.update("\0", "utf8");
    hash.update(text, "utf8");
    hash.update("\0", "utf8");
  }
  return hash.digest("hex").slice(0, 10);
}

/**
 * Module entries and preloads in a page, in whichever form they are in now.
 *
 * Matches `/builder/<file>.js` with an optional existing `v/<hash>/` segment and
 * an optional query, so stamping is idempotent and also migrates the OLD
 * `?v=p9-89.1` form to the prefix. Anchored on `/builder/` and limited to `.js`,
 * so the seven stylesheets (which keep their own per-file tokens) are not touched.
 *
 * `.css` is excluded here rather than merely unlisted: a stylesheet under the
 * versioned prefix would still work, but it would tie every CSS change to the
 * graph version, which is the coupling the header argues against.
 */
const MODULE_REF = /((?:src|href)=")\/builder\/(?:v\/[0-9a-f]+\/)?([A-Za-z0-9_-]+\.js)(?:\?[^"]*)?(")/g;

/**
 * Point every module entry and preload in a page at the current graph version.
 *
 * This is what makes the scheme all-or-nothing: the HTML is the ONLY place a
 * version is written, and the modules inherit it by resolution. No module's
 * source mentions a version, which is also why Node, `tools/preflight.mjs` and
 * the suites that import `builder/` directly are untouched by any of this.
 */
export function stampModuleRefs(html, version) {
  const found = [];
  const out = html.replace(MODULE_REF, (all, open, file, close) => {
    found.push(file);
    return `${open}/builder/v/${version}/${file}${close}`;
  });
  return { html: out, found };
}

/**
 * The pattern for one asset's references in a page.
 *
 * Anchored at the attribute's opening quote, so the whole value has to be the
 * asset's own path -- with an optional leading `/`, because the pages spell it
 * both ways (`href="styles.css"` on the landing page under its injected
 * `<base href="/">`, `href="/styles.css"` on the app pages) -- and the closing
 * quote has to come straight after. `href="x/app.js"` therefore does not match:
 * the character after `="` would have to be `/` or `a`.
 *
 * An existing `?v=` token is part of the match and so is replaced rather than
 * appended to, which makes stamping idempotent. Any OTHER query is left alone by
 * not matching at all: `?v=p9-89` on the module entries is a different lever
 * with its own meaning (`tests/run-pricing.mjs` pins it to the price) and this
 * must not touch it. That is belt-and-braces -- no module is in the list above.
 */
function refPattern(asset) {
  const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`((?:src|href)=")(/?${escaped})(?:\\?v=[0-9a-f]+)?(")`, "g");
}

/**
 * Put the current tokens on every reference in one page's HTML.
 *
 * Returns the rewritten HTML and the references it found. It can only ever
 * replace a query token inside an attribute whose value it has already matched
 * in full, so there is no input for which it removes content -- which matters,
 * because this runs over all 2,874 generated pages and a previous attempt at
 * this same four-hour problem (the `.bd-loading` watchdog) replaced the body of
 * pages that were working perfectly well.
 */
export function stampAssetRefs(html, tokens) {
  const found = [];
  let out = html;
  for (const [asset, token] of tokens) {
    out = out.replace(refPattern(asset), (all, open, path, close) => {
      found.push(asset);
      return `${open}${path}?v=${token}${close}`;
    });
  }
  return { html: out, found };
}
