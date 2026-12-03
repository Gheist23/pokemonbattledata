/**
 * CONTENT TOKENS FOR THE ASSETS CLOUDFLARE REFUSES TO SERVE no-cache.
 *
 *   /app.js, /styles.css and /builder/*.css are asked for as
 *   `no-cache, max-age=0, must-revalidate` in `_headers`, and the zone answers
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
 * WHY A HASH AND NOT A DATE OR A COUNTER. The token only has to CHANGE when the
 * bytes change -- and, just as importantly, NOT change when they do not. A date
 * would throw away every visitor's cached stylesheet on a day the stylesheet was
 * untouched; a hash makes the deploy free in that case. The token is a cache
 * KEY, not a checksum anyone verifies: nothing breaks if it fails to equal the
 * hash of what is served, the only failure is a token that fails to MOVE when
 * the bytes move. `tests/run-asset-versions.mjs` is what keeps it moving.
 *
 * WHY THE MODULE GRAPH IS NOT IN THIS LIST. Every file here is a classic script
 * or a stylesheet -- a leaf with no imports, so versioning one cannot disagree
 * with anything. `/builder/*.js` is an ES module graph and is deliberately left
 * alone: a token on the entry module refreshes ONLY the entry, because relative
 * specifiers resolve against the entry's URL with the query DROPPED, so
 * `./engine.js` is fetched unversioned and a fresh entry meets stale imports.
 * That is the all-or-nothing refusal documented at length in
 * `team-builder/index.html` (and `?v=p9-89` there is that partial lever, kept).
 * `builder/analysis-worker.js` makes it worse rather than better: it imports 16
 * modules of its own, and `new Worker(new URL("./analysis-worker.js",
 * import.meta.url))` also drops the query, so versioning the page's graph while
 * the worker's stayed cached would put a fresh page against a stale worker -- a
 * skew that does not exist today. Covering the graph needs ONE version shared by
 * the page, the worker and everything either of them imports; it is a separate
 * change and a bigger one.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
  "builder/builder.css",
  "builder/optimize.css",
  "builder/play.css",
  "builder/solver.css",
  "builder/suggest.css",
  "builder/tournament.css",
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
