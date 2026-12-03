/**
 * ONE VERSION FOR THE WHOLE MODULE GRAPH.
 *
 *   /builder/v/<version>/<file>   ->   the real /builder/<file>
 *
 * WHY A PATH SEGMENT AND NOT A QUERY. Cloudflare serves /builder/*.js with
 * `Cache-Control: max-age=14400, must-revalidate` whatever `_headers` asks for,
 * so a deploy does not reach a returning visitor for four hours. `?v=` fixes that
 * for a leaf (see tools/asset-version.mjs) but CANNOT fix a module graph, because
 * a relative specifier resolves against the importer's URL with the query
 * DROPPED:
 *
 *     /builder/builder-page.js?v=abc   +   import "./engine.js"
 *       ->  /builder/engine.js         <-- unversioned. Fresh entry, stale import.
 *
 * and an import whose exports no longer match its importer makes the browser
 * refuse EVERY module in the graph, so the page never runs and none of its own
 * error handling runs either. A version in the PATH is inherited instead of
 * dropped:
 *
 *     /builder/v/abc/builder-page.js   +   import "./engine.js"
 *       ->  /builder/v/abc/engine.js   <-- same version, by construction
 *
 * That inheritance is the whole point, and it is what makes this all-or-nothing
 * rather than merely better. It covers, with no change to any module:
 *
 *   * all 70 static imports in the graph;
 *   * the dynamic `import("./screenshot-import.js")` in builder-page.js;
 *   * and the WORKER, which is the case a page-only scheme gets wrong.
 *     `new Worker(new URL("./analysis-worker.js", import.meta.url))` drops a
 *     query exactly as an import specifier does, and analysis-worker.js has 16
 *     imports of its own. Versioning the page's graph while the worker's stayed
 *     cached would put a FRESH PAGE against a STALE WORKER -- a skew that does
 *     not exist today, because today both halves are equally stale. Under a path
 *     version the worker URL inherits the version and so does everything it
 *     imports.
 *
 * THE VERSION IS DELIBERATELY NOT CHECKED. Any version serves the current files.
 * The alternative -- 404 for anything but the live hash -- would turn a visitor
 * who has had a page open across a deploy into a hard failure the moment they hit
 * the lazily-imported module, which is worse than the mixed graph they can get
 * today. So an old prefix keeps working, exactly as the unversioned path does
 * now. `immutable` below is therefore true of the live prefix and a kindness to
 * older ones: a browser that already cached an old-version module keeps serving
 * it, which is the consistent graph; one that did not gets current bytes at an
 * old URL, which is precisely today's behaviour and no worse.
 *
 * `builder/` is one flat directory of .js and .css, so exactly one path segment
 * matching that shape is served and everything else is a 404. That is what keeps
 * `..` and any path outside /builder/ unreachable: the name is validated, never
 * cleaned up.
 */

/** builder/ is flat: one segment, a plain name, .js or .css. */
const SERVABLE = /^[A-Za-z0-9_-]+\.(?:js|css)$/;

export async function onRequest({ request, params, env }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  if (segments.length !== 1 || !SERVABLE.test(segments[0])) {
    return new Response("Not found", { status: 404 });
  }

  // Built from the validated name rather than from anything in the request, so
  // there is no input that reaches outside /builder/.
  const target = new URL(request.url);
  target.pathname = `/builder/${segments[0]}`;
  target.search = "";

  const asset = await env.ASSETS.fetch(new Request(target.toString(), {
    method: "GET",
    headers: request.headers,
  }));
  if (!asset.ok) return new Response("Not found", { status: 404 });

  // Keep the asset's own headers -- Content-Type above all, which is what makes
  // the browser treat the response as a module -- and replace only the caching.
  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Builder-Version", params.version || "");

  return new Response(request.method === "HEAD" ? null : asset.body, {
    status: 200,
    headers,
  });
}
