// Local test server: the static site plus the real sync and share Functions.
//
//   node tests/dev-server.mjs            (http://127.0.0.1:8790)
//
// `wrangler pages dev` has to scan ~20,000 files on every start; this serves
// the folder directly and routes /api/sync* to functions/api/sync with an
// in-memory KV, which is all the Team Builder and the Companion's sync need,
// and /api/share* to functions/api/share with an in-memory stand-in for the R2
// bucket, so the Team Builder's Share buttons make a real card and a link that
// really opens here. Both stores live only as long as the process.
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.PORT || 8790);
const kv = new Map();

/** Enough of a D1 binding for functions/api/play, over node:sqlite. Lives only as long as the
 *  process, exactly like the KV and bucket stand-ins above. */
function memoryDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(join(root, "functions", "api", "play", "schema.sql"), "utf8"));
  const make = (sql) => {
    const api = {
      _sql: sql,
      _args: [],
      bind(...values) { api._args = values; return api; },
      async first() { return db.prepare(sql).all(...api._args)[0] || null; },
      async all() { return { results: db.prepare(sql).all(...api._args) }; },
      async run() { db.prepare(sql).run(...api._args); return { success: true }; },
    };
    return api;
  };
  return {
    prepare: make,
    async batch(list) {
      return list.map((entry) => {
        if (/^\s*select/i.test(entry._sql)) return { results: db.prepare(entry._sql).all(...entry._args) };
        db.prepare(entry._sql).run(...entry._args);
        return { success: true };
      });
    },
  };
}

/** Enough of an R2 bucket for functions/api/share: the four calls it makes, over
 *  a Map. The same shape tests/run-share-endpoints.mjs stubs. */
function memoryBucket() {
  const store = new Map();
  const object = (key, entry) => ({
    key,
    size: entry.bytes.length,
    httpEtag: `"${key.slice(-8)}"`,
    httpMetadata: entry.httpMetadata || {},
    customMetadata: entry.customMetadata || {},
    body: entry.bytes,
    async text() { return new TextDecoder().decode(entry.bytes); },
    async arrayBuffer() { return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength); },
  });
  return {
    store,
    async head(key) { const entry = store.get(key); return entry ? object(key, entry) : null; },
    async get(key) { const entry = store.get(key); return entry ? object(key, entry) : null; },
    async put(key, value, options = {}) {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
      store.set(key, { bytes, ...options });
      return { key };
    },
    async delete(key) { store.delete(key); },
    /** functions/api/campaign/[code].js counts by listing. One page is plenty
     *  for a dev server, so `truncated` is always false here. `startAfter` is
     *  honoured because `?since=` depends on it. */
    async list({ prefix = "", limit = 1000, startAfter = "" } = {}) {
      const keys = [...store.keys()].filter((key) => key.startsWith(prefix) && key > startAfter).sort().slice(0, limit);
      return { objects: keys.map((key) => object(key, store.get(key))), truncated: false, cursor: undefined };
    },
  };
}

const env = {
  SYNC: {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, String(value)); },
  },
  SHARES: memoryBucket(),
  PLAY: memoryDatabase(),
  // The meta watch list (functions/api/watch/*) stores in the same bucket stand-in above.
  // These two make the flow runnable here: the "key" is only checked against itself, and the
  // mailer is intercepted below so the confirmation link is PRINTED rather than sent.
  RESEND_API_KEY: "re_local_stub",
  DIGEST_KEY: "local",
  SITE_ORIGIN: `http://127.0.0.1:${port}`,
  // The live ladder refuses a second DIFFERENT game from one device inside five seconds, which
  // is right there and wrong here: clicking through games to try the page out would answer 429
  // and show no rating. Switched off for local work only.
  PLAY_REPORT_GAP_MS: "0",
  // The share page is the static /share/index.html with three blocks replaced;
  // on Pages that comes from the asset binding, here straight off disk.
  ASSETS: {
    async fetch(request) {
      const path = normalize(decodeURIComponent(new URL(typeof request === "string" ? request : request.url).pathname)).replace(/^([/\\])+/, "");
      try {
        return new Response(await readFile(join(root, path)), { status: 200 });
      } catch {
        return new Response("not found", { status: 404 });
      }
    },
  },
};
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon", ".csv": "text/csv; charset=utf-8" };
const syncIndex = await import(pathToFileURL(join(root, "functions/api/sync/index.js")).href);
const syncCode = await import(pathToFileURL(join(root, "functions/api/sync/[code].js")).href);
const shareIndex = await import(pathToFileURL(join(root, "functions/api/share/index.js")).href);
const shareCode = await import(pathToFileURL(join(root, "functions/api/share/[code].js")).href);
const shareImage = await import(pathToFileURL(join(root, "functions/api/share/img/[code].js")).href);
const campaign = await import(pathToFileURL(join(root, "functions/api/campaign/[code].js")).href);
const watchIndex = await import(pathToFileURL(join(root, "functions/api/watch/index.js")).href);
const watchConfirm = await import(pathToFileURL(join(root, "functions/api/watch/confirm.js")).href);
const watchUnsub = await import(pathToFileURL(join(root, "functions/api/watch/unsubscribe.js")).href);
const watchDigest = await import(pathToFileURL(join(root, "functions/api/watch/digest.js")).href);

// NOTHING LEAVES THIS MACHINE. The watch endpoints send through Resend over global fetch, so
// local work would either need a real API key or produce no mail to look at. This intercepts
// api.resend.com and prints what would have gone out -- which for the confirmation is the only
// way to reach the confirm link, since the whole point of the design is that no other route
// exists. Every other fetch is passed straight through.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const target = String(typeof input === "string" ? input : input?.url || "");
  if (!target.startsWith("https://api.resend.com/")) return realFetch(input, init);
  let body = null;
  try { body = JSON.parse(init.body); } catch { /* not ours */ }
  for (const mail of Array.isArray(body) ? body : [body]) {
    if (!mail) continue;
    console.log(`
  --- MAIL (not sent) to ${mail.to} ---
  ${mail.subject}`);
    for (const link of String(mail.html || "").match(/https?:\/\/[^"'\s<>]+/g) || []) {
      console.log(`  ${link}`);
    }
  }
  return new Response(JSON.stringify({ id: "local" }), { status: 200 });
};

const playReport = await import(pathToFileURL(join(root, "functions/api/play/report.js")).href);
const playBoard = await import(pathToFileURL(join(root, "functions/api/play/leaderboard.js")).href);

async function toRequest(req, url) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  return new Request(url, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : body });
}

async function send(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (url.pathname === "/api/sync" || url.pathname === "/api/sync/") {
      if (req.method !== "POST") return send(res, new Response("", { status: 405 }));
      return send(res, await syncIndex.onRequestPost({ request: await toRequest(req, url), env }));
    }
    const match = url.pathname.match(/^\/api\/sync\/([^/]+)$/);
    if (match) {
      const params = { code: decodeURIComponent(match[1]) };
      const request = await toRequest(req, url);
      if (req.method === "GET") return send(res, await syncCode.onRequestGet({ request, params, env }));
      if (req.method === "PUT") return send(res, await syncCode.onRequestPut({ request, params, env }));
      return send(res, new Response("", { status: 405 }));
    }
    // --- share: create, the card bytes, then the page (img first, because its
    // path has two segments and must not be read as a code). ---
    if (url.pathname === "/api/share" || url.pathname === "/api/share/") {
      if (req.method !== "POST") return send(res, new Response("", { status: 405 }));
      return send(res, await shareIndex.onRequestPost({ request: await toRequest(req, url), env }));
    }
    const shareImg = url.pathname.match(/^\/api\/share\/img\/([^/]+)$/);
    if (shareImg) {
      if (!["GET", "HEAD"].includes(req.method)) return send(res, new Response("", { status: 405 }));
      const params = { code: decodeURIComponent(shareImg[1]) };
      return send(res, await shareImage.onRequestGet({ request: await toRequest(req, url), params, env }));
    }
    const shareOne = url.pathname.match(/^\/api\/share\/([^/]+)$/);
    if (shareOne) {
      if (!["GET", "HEAD"].includes(req.method)) return send(res, new Response("", { status: 405 }));
      const params = { code: decodeURIComponent(shareOne[1]) };
      return send(res, await shareCode.onRequestGet({ request: await toRequest(req, url), params, env }));
    }
    // --- the /play/ ladder, over a real sqlite database in memory ---
    if (url.pathname === "/api/play/report") {
      if (req.method !== "POST") return send(res, new Response("", { status: 405 }));
      return send(res, await playReport.onRequestPost({ request: await toRequest(req, url), env }));
    }
    if (url.pathname === "/api/play/leaderboard") {
      if (!["GET", "HEAD"].includes(req.method)) return send(res, new Response("", { status: 405 }));
      return send(res, await playBoard.onRequestGet({ request: await toRequest(req, url), env }));
    }
    // --- the meta watch list: subscribe, confirm, unsubscribe, digest ---
    if (url.pathname === "/api/watch" || url.pathname === "/api/watch/") {
      if (req.method !== "POST") return send(res, new Response("", { status: 405 }));
      return send(res, await watchIndex.onRequestPost({ request: await toRequest(req, url), env }));
    }
    if (url.pathname === "/api/watch/confirm") {
      return send(res, await watchConfirm.onRequestGet({ request: await toRequest(req, url), env }));
    }
    if (url.pathname === "/api/watch/unsubscribe") {
      const request = await toRequest(req, url);
      if (req.method === "POST") return send(res, await watchUnsub.onRequestPost({ request, env }));
      return send(res, await watchUnsub.onRequestGet({ request, env }));
    }
    if (url.pathname === "/api/watch/digest") {
      if (req.method !== "POST") return send(res, new Response("", { status: 405 }));
      return send(res, await watchDigest.onRequestPost({ request: await toRequest(req, url), env }));
    }
    // --- campaign counters: the creator-collaboration funnel ---
    const campaignOne = url.pathname.match(/^\/api\/campaign\/([^/]+)$/);
    if (campaignOne) {
      const params = { code: decodeURIComponent(campaignOne[1]) };
      const request = await toRequest(req, url);
      if (req.method === "OPTIONS") return send(res, campaign.onRequestOptions());
      if (req.method === "POST") return send(res, await campaign.onRequestPost({ request, params, env }));
      if (req.method === "GET") return send(res, await campaign.onRequestGet({ request, params, env }));
      return send(res, new Response("", { status: 405 }));
    }
    // --- the module graph's version lives in the PATH ---
    // In production `/builder/v/<version>/<file>` is served by
    // functions/builder/[[path]].js, which exists so that relative
    // imports, the dynamic import and the Worker URL all INHERIT the version
    // instead of dropping it the way a `?v=` query does. Here the version is
    // simply stripped and the real file served, which is the same thing that
    // Function does -- it ignores the version too.
    //
    // Note what this does NOT do: the browser still keys its module map on the
    // REQUEST url, so a page loaded from `/builder/v/<v>/` and an
    // `import("/builder/store.js")` typed by a test are two different module
    // instances with two different copies of module state. Anything driving a
    // page here must resolve against the page's own entry (tests/run-scroll-anchor.mjs
    // does, via __bd()).
    const versioned = url.pathname.match(/^\/builder\/v\/[0-9a-f]+\/([A-Za-z0-9_-]+\.(?:js|css))$/);
    let path = normalize(decodeURIComponent(versioned ? `/builder/${versioned[1]}` : url.pathname)).replace(/^([/\\])+/, "");
    let file = join(root, path);
    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      file = join(file, "index.html");
      info = await stat(file).catch(() => null);
    }
    if (!info) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("not found");
    }
    res.writeHead(200, { "content-type": types[extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(await readFile(file));
  } catch (error) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(error.stack || error));
  }
}).listen(port, "127.0.0.1", () => console.log(`dev server on http://127.0.0.1:${port}`));
