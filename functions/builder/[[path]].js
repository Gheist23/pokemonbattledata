/**
 * EVERYTHING UNDER /builder/ THAT NEEDS A CACHE HEADER THE ZONE WILL NOT GIVE IT.
 *
 *   /builder/v/<version>/<file>   ->   /builder/<file>, immutable
 *   /builder/<file>.js            ->   same file, no-store (see the rule)
 *   /builder/<file>.css?v=<hash>  ->   same file, immutable (it is addressed)
 *   anything else                 ->   next(), i.e. the static asset
 *
 * THE RULE THIS ZONE ACTUALLY FOLLOWS, measured on 3 Dec 2026, because the
 * obvious reading of it is wrong and cost a deploy to find out:
 *
 *   A URL ending .js or .css enters Cloudflare's edge cache (`cf-cache-status:
 *   MISS/HIT/REVALIDATED`), and the zone's four-hour Browser Cache TTL is a
 *   FLOOR applied there. Ask for less and you get `max-age=14400`; ask for more
 *   and you keep it. Being served from a Function does not exempt you:
 *
 *     /app.js                     static,   asks no-cache   -> max-age=14400
 *     /builder/engine.js          FUNCTION, asked no-cache  -> max-age=14400
 *     /builder/v/<v>/engine.js    FUNCTION, asks a year     -> kept, immutable
 *     /builder/builder.css?v=..   FUNCTION, asks a year     -> kept, immutable
 *     /api_guide                  FUNCTION, asks max-age=120 -> kept (DYNAMIC)
 *     /builder/engine.js          FUNCTION, asks no-store    -> kept (BYPASS)
 *
 *   `/api_guide` keeps its two minutes only because it has no extension, so it
 *   never enters the cache (`cf-cache-status: DYNAMIC`). That is the lever: a
 *   response the edge will not STORE is not subject to the floor.
 *
 *   `no-store` reaches it and `no-cache, max-age=0, must-revalidate` does not,
 *   because the latter is cacheable-but-revalidate and so goes through the
 *   pipeline. Measured live on this route, not predicted: a bare module answers
 *   `Cache-Control: no-store` with `cf-cache-status: BYPASS`, a third state
 *   distinct from DYNAMIC, and the header arrives at the browser verbatim. The
 *   two-fetch test on /builder/share-client.js transfers its 6679 bytes on BOTH
 *   passes, so the browser stores nothing and a deploy lands at once; the same
 *   test on the versioned prefix transfers then reads from cache, so the two
 *   halves of this file hold simultaneously.
 *
 * So there are exactly two ways to reach a returning visitor here: a URL that
 * CHANGES (the version prefix and the `?v=` tokens, both longer than four hours
 * and therefore untouched), or a response the edge will not store at all.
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
 * Of the three, only `meta.js`'s reaches anything: `share-client.js` pulls in
 * share-card, ui, common, pokemon-sets, known-teams, search-query and ENGINE,
 * eight modules, so a returning /meta/ visitor could build a share card with a
 * four-hour-old engine. The other two are true leaves of one module each.
 *
 * Giving the bare path `no-store` closes all three at once, because every module
 * in those chains is fetched at a bare path too, so none of them is stored and
 * the graph cannot be mixed. It needs no HTML and no module source to change,
 * and it reaches share-page.js's STATIC import, which nothing written in a page
 * can reach.
 *
 * The cost is that those chains are re-fetched per use rather than revalidated,
 * and `no-store` is the only short answer this zone honours (see the rule
 * above). They are on-demand paths -- the share button, the search box's query
 * language -- so this is not on anybody's first paint, and on this site's real
 * traffic it is noise. The modules the four app pages load are NOT affected:
 * they come from the version prefix and stay immutable.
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
 * The seven stylesheets are a render-blocking dependency of all four app pages, so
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
    // `no-store` and not `no-cache`: see the header. On this zone a .js or .css
    // URL that asks for LESS than four hours is raised to four hours, so
    // `no-cache, must-revalidate` is simply ignored. `no-store` makes the
    // response uncacheable rather than briefly cacheable, which takes it out of
    // the cache pipeline the override acts on.
    return serve(
      request,
      env,
      segments[0],
      immutable ? "public, max-age=31536000, immutable" : "no-store",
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
