/**
 * EVERYTHING UNDER /builder/ THAT NEEDS A CACHE HEADER THE ZONE WILL NOT GIVE IT.
 *
 *   /builder/v/<version>/<file>   ->   /builder/<file>, immutable
 *   /builder/<file>.js            ->   same file, no-cache
 *   /builder/<file>.css?v=<hash>  ->   same file, immutable (it is addressed)
 *   anything else                 ->   next(), i.e. the static asset
 *
 * The one fact both halves rest on: `_headers` asks for `/builder/*` to be
 * `no-cache, max-age=0, must-revalidate`, and the zone answers
 * `max-age=14400, must-revalidate` regardless, so a deploy does not reach a
 * returning visitor for four hours. A Cloudflare Pages **Function** response is
 * not a static asset, so it escapes that override and the header we set here is
 * the header the browser gets. Measured live on 3 Dec 2026: this Function's
 * `public, max-age=31536000, immutable` arrives intact while `/app.js`, served
 * statically, still arrives as `max-age=14400`.
 *
 * ## Shape 1: the graph, versioned by PATH
 *
 * `?v=` fixes a leaf (see tools/asset-version.mjs) but CANNOT fix a module
 * graph, because a relative specifier resolves against the importer's URL with
 * the query DROPPED:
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
 * rather than merely better. It covers, with no change to any module: all the
 * static imports in the graph; the dynamic `import("./screenshot-import.js")` in
 * builder-page.js; and the WORKER, which is the case a page-only scheme gets
 * wrong. `new Worker(new URL("./analysis-worker.js", import.meta.url))` drops a
 * query exactly as an import specifier does, and analysis-worker.js has 16
 * imports of its own. Versioning the page's graph while the worker's stayed
 * cached would put a FRESH PAGE against a STALE WORKER.
 *
 * THE VERSION IS DELIBERATELY NOT CHECKED. Any version serves the current files.
 * The alternative -- 404 for anything but the live hash -- would turn a visitor
 * who has had a page open across a deploy into a hard failure the moment they
 * hit the lazily-imported module, which is worse than the mixed graph they can
 * get today. So an old prefix keeps working. `immutable` is therefore true of the
 * live prefix and a kindness to older ones: a browser that already cached an
 * old-version module keeps serving it, which is the consistent graph; one that
 * did not gets current bytes at an old URL, which is precisely the behaviour the
 * unversioned path has always had.
 *
 * ## Shape 2: the BARE module paths, which the prefix does not reach
 *
 * Three call sites import from `/builder/` without going through a versioned
 * entry, so their specifiers resolve to the bare path and no scheme in the HTML
 * can reach them:
 *
 *     app.js:139            import("/builder/search-query.js")
 *     meta.js:1071          import("/builder/share-client.js")
 *     share/share-page.js   import ... from "../builder/share-card.js"
 *
 * `app.js` and `meta.js` are classic scripts, so they have no `import.meta.url`
 * to resolve against and nothing to inherit a version from; share-page.js's is a
 * STATIC import, which cannot consult anything at runtime at all. The first is a
 * leaf, but `share-client.js` reaches share-card.js and ui.js and through them
 * common.js, engine.js and pokemon-sets.js -- so a returning /meta/ visitor could
 * render a share card from a four-hour-old ENGINE while the page around it was
 * current.
 *
 * Giving the bare path `no-cache, must-revalidate` closes all three at once,
 * because every module in those chains is fetched at a bare path too, so they
 * revalidate together and the graph stays consistent. It needs no HTML and no
 * module source to change, and it is what `_headers` has asked for all along.
 * The cost is a revalidation (usually a 304) per load of an on-demand chain --
 * the search box's query language, the share button -- which is not on anybody's
 * first paint.
 *
 * ## Why ONE Function and not two
 *
 * The versioned prefix used to live in its own file, at
 * `functions/builder/v/[version]/[[path]].js`. Keeping it there and adding a
 * second route for the bare paths would have put the four app pages' entire
 * graph behind a guess about which of two overlapping routes Cloudflare matches
 * first. One catch-all has no precedence to get wrong.
 *
 * ## Why nothing live falls through to next()
 *
 * The six stylesheets are a render-blocking dependency of all four app pages, so
 * they are served HERE rather than delegated. A next() that behaved differently
 * from the documented fall-through would take the styling off every app page at
 * once, and that is not a risk worth carrying for a saving of four lines.
 *
 * They each already carry a per-file `?v=` content token, which makes the URL
 * content-addressed and so earns the same `immutable` the version prefix gets --
 * strictly better than the `max-age=14400` the zone gives them today, and with no
 * revalidation on the critical path. Asked for WITHOUT a token the same file is
 * addressed by nothing, so it revalidates rather than being frozen for a year.
 *
 * That leaves next() as the fallback for a file added to builder/ later: a new
 * kind of asset degrades to being served statically, instead of 404ing against a
 * list in this file that nobody remembered to update. Delegating is safe --
 * next() serves the request's own URL, so it can no more escape /builder/ than an
 * ordinary request could.
 *
 * The versioned shape is strict instead, because there the file name is used to
 * BUILD a path. The name is validated and never cleaned up, which is what keeps
 * `..` and anything outside /builder/ unreachable.
 */

/** builder/ is flat: one segment, a plain name, .js or .css. */
const SERVABLE = /^[A-Za-z0-9_-]+\.(?:js|css)$/;

/** Long enough to be a hash and nothing but hex, so `v/..` is not a version. */
const VERSION = /^[0-9a-f]{6,40}$/;

export async function onRequest({ request, params, env, next }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const segments = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];

  // Shape 1: /builder/v/<version>/<file>
  if (segments.length === 3 && segments[0] === "v" && VERSION.test(segments[1])) {
    if (!SERVABLE.test(segments[2])) return new Response("Not found", { status: 404 });
    return serve(request, env, segments[2], "public, max-age=31536000, immutable", segments[1]);
  }

  // Shape 2: /builder/<file>.js or /builder/<file>.css
  if (segments.length === 1 && SERVABLE.test(segments[0])) {
    // A stylesheet is always asked for with its own per-file `?v=` token (the
    // stamper puts it there and tests/run-asset-versions.mjs keeps it current),
    // which makes it a content-addressed URL and so immutable in the same way
    // the versioned prefix is -- no revalidation on a render-blocking request.
    // Without a token it is NOT content-addressed, so it must not be frozen.
    const token = new URL(request.url).searchParams.get("v");
    const immutable = segments[0].endsWith(".css") && /^[0-9a-f]{6,40}$/.test(token || "");
    return serve(
      request,
      env,
      segments[0],
      immutable ? "public, max-age=31536000, immutable" : "no-cache, max-age=0, must-revalidate",
      "",
    );
  }

  // Anything this file has not been taught about. builder/ is flat .js and .css
  // today, so nothing live reaches here -- which is the point: next() is the
  // fallback for a file added later, not a dependency of any page now.
  if (typeof next === "function") return next();
  return new Response("Not found", { status: 404 });
}

/**
 * Fetch one validated name out of /builder/ and answer with our own caching.
 *
 * The target is built from the validated name rather than from anything in the
 * request, so there is no input that reaches outside /builder/. The asset's own
 * headers are kept -- Content-Type above all, which is what makes the browser
 * treat the response as a module -- and only the caching is replaced.
 */
async function serve(request, env, name, cache, version) {
  const target = new URL(request.url);
  target.pathname = `/builder/${name}`;
  target.search = "";

  const asset = await env.ASSETS.fetch(new Request(target.toString(), {
    method: "GET",
    headers: request.headers,
  }));

  // A CONDITIONAL request must be answered, not refused. The request's headers
  // are forwarded above, so a browser revalidating with `If-None-Match` gets a
  // 304 out of the asset server -- and 304 is not in 200..299, so `asset.ok` is
  // FALSE for it. Treating that as a miss turned every revalidation into a 404.
  //
  // This was latent while the only caching this Function set was `immutable`,
  // because a browser given a year rarely asks again. `must-revalidate` on the
  // bare paths makes it ask on EVERY load, so without this the share chain and
  // the search language would 404 the second time anyone used them. Measured
  // against `wrangler pages dev` on 3 Dec 2026 before it could ship.
  if (asset.status === 304) {
    const headers = new Headers(asset.headers);
    headers.set("Cache-Control", cache);
    if (version) headers.set("X-Builder-Version", version);
    return new Response(null, { status: 304, headers });
  }
  if (!asset.ok) return new Response("Not found", { status: 404 });

  const headers = new Headers(asset.headers);
  headers.set("Cache-Control", cache);
  if (version) headers.set("X-Builder-Version", version);

  return new Response(request.method === "HEAD" ? null : asset.body, {
    status: 200,
    headers,
  });
}
