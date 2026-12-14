// A SALE NAMES THE CAMPAIGN THAT BROUGHT THE BUYER -- AND THE COUNTER CAN BE READ BY DAY.
//
// Two measurement gaps found evaluating the December 2026 PokeGiuseppe collaboration:
//
//   1. 27 paid trials in nine days and NOT ONE carried the campaign in its Stripe label. The tag
//      lived only in the page's memory (builder-page.js `campaignOnScreen`), and the Pro gate
//      opens after three free runs, so people bought on a LATER visit with the tag gone.
//      builder/campaign-teams.js now records the arrival (ARRIVAL_KEY: code + day) and
//      pro-tool/plans/index.html adds it to whatever source label it computes.
//
//   2. GET /api/campaign/site outgrew its page cap and stopped part-way through 9 Dec, so the
//      campaign's last five days could not be read. `?since=` / `?until=` read a range, and a
//      read that is still cut off drops the half-read day and names it as `resume`.
//
// Everything here is RUN, not grepped: the install function with a localStorage stand-in, the
// plans page's own inline script in a sandbox with a controllable clock, and the endpoint
// against a bucket that pages three objects at a time so the cap is actually reached.
//
//   node tests/run-campaign-attribution.mjs
//   node tests/run-campaign-attribution.mjs --verbose
//   node tests/run-campaign-attribution.mjs --root <copy of the site>   (mutation runs)
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const rootArg = process.argv.indexOf("--root");
const root = rootArg > 0 ? resolve(process.argv[rootArg + 1]) : join(here, "..");
const verbose = process.argv.includes("--verbose");

let checked = 0;
const failures = [];
const ok = (label, passed, detail = "") => {
  checked += 1;
  if (!passed) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
  else if (verbose) console.log(`  ok   ${label}`);
};
const same = (label, got, want) =>
  ok(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);

const DAY = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const teamsModule = await import(pathToFileURL(join(root, "builder", "campaign-teams.js")).href);
const { ARRIVAL_KEY, installCampaignTeams } = teamsModule;
const endpoint = await import(pathToFileURL(join(root, "functions", "api", "campaign", "[code].js")).href);
const plansHtml = readFileSync(join(root, "pro-tool", "plans", "index.html"), "utf8");

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

// ---------------------------------------------------------------------------------------------
// 1. THE ARRIVAL IS RECORDED -- for every real arrival, and only for real ones.
// ---------------------------------------------------------------------------------------------

const PASTE = "Garchomp @ Choice Scarf\nAbility: Rough Skin\n- Earthquake";
function campaignFiles(files) {
  return async (code) => {
    if (!(code in files)) throw new Error(`campaign ${code}: 404`);
    return files[code];
  };
}
function deps(files) {
  let id = 0;
  return {
    parse: (text) => (text.trim() ? [{ species: text }] : []),
    add: () => ({ id: `t${(id += 1)}` }),
    select: () => {},
    fetchCampaign: campaignFiles(files),
  };
}
const FILES = {
  vid: { creator: { name: "Vid" }, format: "Doubles", teams: [{ title: "One", showdown: PASTE }] },
  short: { creator: { name: "Vid" }, format: "Doubles", teamsFrom: "vid" },
  other: { creator: { name: "Other" }, format: "Doubles", teams: [{ title: "Two", showdown: PASTE }] },
  empty: { creator: { name: "Later" }, format: "Doubles", teams: [{ title: "Not yet", showdown: "" }] },
};
const arrival = (storage) => JSON.parse(storage.getItem(ARRIVAL_KEY) || "null");
const today = isoDay(Date.now());

ok("campaign-teams.js exports the key the plans page reads", typeof ARRIVAL_KEY === "string" && ARRIVAL_KEY.length > 0);

{
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  try {
    same("loading a campaign's teams records the arrival, with today's date",
      (await installCampaignTeams("vid", deps(FILES))).loaded === 1 && arrival(storage), { code: "vid", at: today });
    ok("only the code and the day are kept -- no time, no visitor id",
      Object.keys(arrival(storage)).sort().join(",") === "at,code" && /^\d{4}-\d{2}-\d{2}$/.test(arrival(storage).at));

    storage.removeItem(ARRIVAL_KEY);
    const back = await installCampaignTeams("vid", deps(FILES));
    same("coming back on the link (teams already held) is still an arrival", [back.skipped, arrival(storage)], ["seen", { code: "vid", at: today }]);

    storage.removeItem(ARRIVAL_KEY);
    const viaShort = await installCampaignTeams("short", deps(FILES));
    same("the short, after the video, is recorded as the SHORT (its own placement)",
      [viaShort.skipped, arrival(storage)?.code], ["seen", "short"]);

    await installCampaignTeams("other", deps(FILES));
    same("last touch wins: a second campaign replaces the first", arrival(storage)?.code, "other");

    storage.removeItem(ARRIVAL_KEY);
    await installCampaignTeams("nonexistent", deps(FILES));
    same("a made-up ?campaign= that loads nothing records nothing", arrival(storage), null);
    await installCampaignTeams("empty", deps(FILES));
    same("a campaign with no pastes yet records nothing", arrival(storage), null);
  } finally {
    delete globalThis.localStorage;
  }
}
{
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  try {
    await installCampaignTeams("short", deps(FILES));
    same("a FIRST visit on the short records the short, not the file its teams came from", arrival(storage)?.code, "short");
  } finally {
    delete globalThis.localStorage;
  }
}
{
  globalThis.localStorage = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("denied"); },
    removeItem: () => {},
  };
  try {
    const answer = await installCampaignTeams("vid", deps(FILES));
    ok("storage that refuses everything still lets the teams load", answer.loaded === 1);
  } catch (error) {
    ok("storage that refuses everything still lets the teams load", false, error.message);
  } finally {
    delete globalThis.localStorage;
  }
}

// ---------------------------------------------------------------------------------------------
// 2. THE PLANS PAGE PUTS THE CAMPAIGN ON THE STRIPE LINK -- its own script, run in a sandbox.
// ---------------------------------------------------------------------------------------------

const scripts = [...plansHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const pageScript = scripts.find((text) => text.includes("client_reference_id"));
ok("the plans page still has its inline script", Boolean(pageScript));
const pageKey = pageScript?.match(/var ARRIVAL_KEY = "([^"]+)"/)?.[1];
same("the plans page reads the SAME key campaign-teams.js writes", pageKey, ARRIVAL_KEY);

/** Run the page with a given URL, referrer, storage and clock; return the two Stripe hrefs. */
function plansPage({ search = "", referrer = "", storage = memoryStorage(), now = Date.now() } = {}) {
  const nodes = { monthly: [], yearly: [] };
  const node = () => {
    const attrs = {};
    return { attrs, setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, addEventListener: () => {} };
  };
  for (const plan of Object.keys(nodes)) nodes[plan].push(node());
  class FixedDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now); }
    static now() { return now; }
  }
  const sandbox = {
    location: { search, host: "championsbattledata.com" },
    document: {
      referrer,
      querySelectorAll: (selector) => nodes[selector.match(/data-plan="(\w+)"/)?.[1]] || [],
    },
    localStorage: storage,
    fetch: () => Promise.resolve(),
    crypto: { getRandomValues: (bytes) => bytes.fill(7) },
    URL, URLSearchParams, JSON, String, Array, Math, isNaN, encodeURIComponent,
    Date: FixedDate,
  };
  vm.runInNewContext(pageScript, sandbox);
  const ref = (plan) => decodeURIComponent((nodes[plan][0].attrs.href || "").split("client_reference_id=")[1] || "");
  return { monthly: ref("monthly"), yearly: ref("yearly") };
}
const NOW = Date.parse("2026-12-20T12:00:00Z");
const arrived = (code, daysAgo) => memoryStorage({ [ARRIVAL_KEY]: JSON.stringify({ code, at: isoDay(NOW - daysAgo * DAY) }) });

same("no campaign anywhere: the label is exactly what it was",
  plansPage({ search: "?from=gate-evaluation", now: NOW }).monthly, "monthly-gate-evaluation");
same("same visit: ?from= already ends with the campaign, so it is not added twice",
  plansPage({ search: "?from=gate-evaluation-giuseppe-md", storage: arrived("giuseppe-md", 0), now: NOW }).monthly,
  "monthly-gate-evaluation-giuseppe-md");
same("A LATER VISIT, the case that tagged nobody in December, now names the campaign",
  plansPage({ search: "?from=gate-autobuild", storage: arrived("giuseppe-md", 3), now: NOW }).monthly,
  "monthly-gate-autobuild-giuseppe-md");
same("...on the yearly plan too",
  plansPage({ search: "?from=gate-autobuild", storage: arrived("giuseppe-md", 3), now: NOW }).yearly,
  "yearly-gate-autobuild-giuseppe-md");
same("reached from the nav on the Team Builder (referrer, no ?from=)",
  plansPage({ referrer: "https://championsbattledata.com/team-builder/", storage: arrived("giuseppe-s", 5), now: NOW }).monthly,
  "monthly-team-builder-giuseppe-s");
same("a typed URL (no referrer) is still named",
  plansPage({ storage: arrived("giuseppe-md", 5), now: NOW }).monthly, "monthly-direct-giuseppe-md");
same("inside the 90-day window it counts",
  plansPage({ search: "?from=gate-evaluation", storage: arrived("giuseppe-md", 89), now: NOW }).monthly,
  "monthly-gate-evaluation-giuseppe-md");
same("past it, it does not",
  plansPage({ search: "?from=gate-evaluation", storage: arrived("giuseppe-md", 91), now: NOW }).monthly,
  "monthly-gate-evaluation");

// The bridge for people who arrived before the dated record existed.
const legacy = (extra = {}) => memoryStorage({ "cbd.campaign.loaded": JSON.stringify(["giuseppe", "giuseppe-md"]), ...extra });
same("arrived before this shipped: the undated list still names the latest campaign",
  plansPage({ search: "?from=gate-evaluation", storage: legacy(), now: NOW }).monthly, "monthly-gate-evaluation-giuseppe-md");
same("...but only until its sunset, so an undated list cannot name a campaign for ever",
  plansPage({ search: "?from=gate-evaluation", storage: legacy(), now: Date.parse("2027-03-06T12:00:00Z") }).monthly,
  "monthly-gate-evaluation");
same("a dated arrival supersedes the list, even once it has lapsed",
  plansPage({
    search: "?from=gate-evaluation",
    storage: legacy({ [ARRIVAL_KEY]: JSON.stringify({ code: "other", at: isoDay(NOW - 120 * DAY) }) }),
    now: NOW,
  }).monthly, "monthly-gate-evaluation");

// The cap, and what the webhook will make of the result.
const long = "x".repeat(60);
const capped = plansPage({ search: `?from=${long}`, storage: arrived("giuseppe-md", 1), now: NOW }).monthly;
const cappedSource = capped.replace(/^monthly-/, "");
ok("a long source makes room: the campaign is the part that survives the 40-character cap",
  cappedSource.length <= 40 && cappedSource.endsWith("-giuseppe-md"), capped);
const webhookClean = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 64);
ok("and the webhook stores it unchanged", webhookClean(capped) === capped, capped);

// Hostile or broken storage never breaks the page and never smuggles a value through.
same("an unreadable arrival record is ignored",
  plansPage({ search: "?from=gate-evaluation", storage: memoryStorage({ [ARRIVAL_KEY]: "{not json" }), now: NOW }).monthly,
  "monthly-gate-evaluation");
same("a record with a junk date is ignored",
  plansPage({ search: "?from=gate-evaluation", storage: memoryStorage({ [ARRIVAL_KEY]: JSON.stringify({ code: "giuseppe-md", at: "soon" }) }), now: NOW }).monthly,
  "monthly-gate-evaluation");
const hostile = plansPage({
  search: "?from=gate-evaluation",
  storage: memoryStorage({ [ARRIVAL_KEY]: JSON.stringify({ code: "<img src=x>&a=b", at: isoDay(NOW) }) }),
  now: NOW,
}).monthly;
ok("a crafted code is cleaned to the label's characters", /^[a-z0-9-]+$/.test(hostile), hostile);
const refusing = {
  getItem: () => { throw new Error("denied"); },
  setItem: () => { throw new Error("denied"); },
  removeItem: () => {},
};
same("storage that throws: the links are still set, untagged",
  plansPage({ search: "?from=gate-evaluation", storage: refusing, now: NOW }).monthly, "monthly-gate-evaluation");

// ---------------------------------------------------------------------------------------------
// 3. THE COUNTER READS BY DAY, AND NEVER REPORTS HALF A DAY AS A WHOLE ONE.
// ---------------------------------------------------------------------------------------------

/** An R2 stand-in that pages THREE objects at a time, so the 25-page cap is reachable. */
function pagedBucket(keys, pageSize = 3) {
  const sorted = [...keys].sort();
  const calls = [];
  return {
    calls,
    async list({ prefix = "", cursor, startAfter = "", limit = 1000 } = {}) {
      calls.push({ cursor, startAfter });
      if (cursor && startAfter) throw new Error("cursor and startAfter together");
      // The cursor is a position, as R2's is: here, the last key handed out.
      const after = cursor || startAfter;
      const matching = sorted.filter((key) => key.startsWith(prefix) && key > after);
      const page = matching.slice(0, Math.min(pageSize, limit));
      const more = matching.length > page.length;
      return { objects: page.map((key) => ({ key })), truncated: more, cursor: more ? page[page.length - 1] : undefined };
    },
  };
}
/** campaign/<code>/<day>/<step>/<visitor> for `perDay` visitors a day across `days` days. */
function seed(code, firstDay, days, perDay) {
  const keys = [];
  for (let d = 0; d < days; d += 1) {
    const day = isoDay(Date.parse(`${firstDay}T00:00:00Z`) + d * DAY);
    for (let v = 0; v < perDay; v += 1) keys.push(`campaign/${code}/${day}/land/${String(v).padStart(16, "0")}`);
  }
  return keys;
}
async function read(bucket, query = "", env = {}) {
  const response = await endpoint.onRequestGet({
    params: { code: "site" },
    request: new Request(`https://example.test/api/campaign/site${query}`),
    env: { SHARES: bucket, ...env },
  });
  return { status: response.status, body: await response.json() };
}

{
  const small = pagedBucket(seed("site", "2026-12-01", 5, 2));
  const all = await read(small);
  same("a small history reads whole", [all.body.total, Object.keys(all.body.days).length, all.body.truncated], [10, 5, false]);
  ok("and says nothing about resuming", !("resume" in all.body) && !("partial" in all.body));
  same("totals are the sum of the days returned", all.body.steps, { land: 10 });
}
{
  const bucket = pagedBucket(seed("site", "2026-12-01", 10, 2));
  const from = await read(bucket, "?since=2026-12-07");
  same("?since= returns that day onwards, the day itself included",
    Object.keys(from.body.days), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
  same("...and starts the listing there instead of at the beginning",
    [bucket.calls[0].startAfter, bucket.calls.length], ["campaign/site/2026-12-07", 3]);
  same("...and echoes the range it read", from.body.since, "2026-12-07");
}
{
  const bucket = pagedBucket(seed("site", "2026-12-01", 10, 2));
  const to = await read(bucket, "?until=2026-12-02");
  same("?until= stops at that day", Object.keys(to.body.days), ["2026-12-01", "2026-12-02"]);
  ok("...and stops LISTING there too", bucket.calls.length <= 2, `${bucket.calls.length} pages`);
  const window = await read(pagedBucket(seed("site", "2026-12-01", 10, 2)), "?since=2026-12-04&until=2026-12-05");
  same("since and until together", [Object.keys(window.body.days), window.body.total], [["2026-12-04", "2026-12-05"], 4]);
}
for (const bad of ["?since=2026-1-5", "?until=yesterday", "?since=", "?since=2026-12-01T00:00"]) {
  same(`a malformed day is refused (${bad})`, (await read(pagedBucket([]), bad)).status, 400);
}
same("the key guard still holds",
  (await read(pagedBucket(seed("site", "2026-12-01", 1, 1)), "?since=2026-12-01", { CAMPAIGN_KEY: "k" })).status, 403);

{
  // 25 pages x 3 = 75 objects, over days of 7: the cap lands in the middle of day 11.
  const keys = seed("site", "2026-12-01", 20, 7);
  const truth = {};
  for (const key of keys) truth[key.split("/")[2]] = (truth[key.split("/")[2]] || 0) + 1;

  const first = await read(pagedBucket(keys));
  ok("a read that hits the cap says so", first.body.truncated === true);
  const firstDays = Object.keys(first.body.days);
  ok("the half-read day is dropped, not shown as a quiet day",
    firstDays.every((day) => first.body.days[day].land === truth[day]), JSON.stringify(first.body.days));
  same("...and named as where to resume", first.body.resume, "2026-12-11");
  same("totals cover only the days returned", first.body.total, firstDays.reduce((sum, day) => sum + truth[day], 0));

  // Follow `resume` until done: every day exactly once, every count exact.
  const merged = { ...first.body.days };
  let resume = first.body.resume;
  for (let guard = 0; resume && guard < 10; guard += 1) {
    const next = await read(pagedBucket(keys), `?since=${resume}`);
    for (const [day, counts] of Object.entries(next.body.days)) {
      ok(`day ${day} is returned only once across resumed reads`, !(day in merged));
      merged[day] = counts;
    }
    resume = next.body.resume;
  }
  same("following resume reads the whole history, exactly",
    Object.fromEntries(Object.entries(merged).map(([day, counts]) => [day, counts.land])), truth);
}
{
  const giant = await read(pagedBucket(seed("site", "2026-12-01", 1, 200)));
  same("one day too big to list is kept and marked partial, not dropped into a resume loop",
    [giant.body.truncated, giant.body.partial, "resume" in giant.body, Object.keys(giant.body.days)],
    [true, "2026-12-01", false, ["2026-12-01"]]);
}
{
  const keys = seed("site", "2026-12-01", 20, 7);
  const bounded = await read(pagedBucket(keys), "?until=2026-12-03");
  same("a range that ends before the cap is not truncated", [bounded.body.truncated, bounded.body.total], [false, 21]);
}

// ---------------------------------------------------------------------------------------------

if (failures.length) {
  console.error(`run-campaign-attribution: ${failures.length} of ${checked} checks failed`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`run-campaign-attribution: ${checked} checks passed`);
