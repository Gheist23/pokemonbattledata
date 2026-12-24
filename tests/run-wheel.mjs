// THE MILESTONE WHEEL: WHO GETS IT, WHAT IT GIVES, AND THAT THE CHECKOUT CHARGES WHAT IT SAID.
//
// After 3 weeks, 3 months and a year in the Team Builder somebody without Pro is shown a wheel
// once: 10% on the first spin, 75% on the second, and either one stays on the plan they pick.
// Three things in that can go wrong without anything looking broken, so they are what is checked
// here:
//
//   MONEY.  The popup, the plans page and Stripe have to say the same number. A coupon somebody
//   edited, a price that moved to another Payment Link, a discount that lasts one invoice instead
//   of all of them: each is a promise broken at the moment of payment.
//
//   ONCE.  Shown once per milestone, one plan per gift, and never to somebody who has not been
//   here long enough -- all of it without accounts, so all of it on a signed date.
//
//   HONESTY.  Everybody gets the same two results. The words may not talk of luck, the wheel may
//   not carry a number bigger than the main gift, and it stops on the slice it says.
//
// Everything is RUN: the browser's half (builder/wheel-gift.js) with a localStorage stand-in talks
// to the real endpoints, which talk to tests/stripe-stub.mjs, a stand-in that refuses what Stripe
// refuses. The popup itself is checked by eye, at /team-builder/?wheel=demo.
//
//   node tests/run-wheel.mjs
//   node tests/run-wheel.mjs --verbose
//   node tests/run-wheel.mjs --root <copy of the site>   (mutation runs)
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { paymentLink, stripeStub } from "./stripe-stub.mjs";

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

const load = (base, ...parts) => import(pathToFileURL(join(base, ...parts)).href);
const source = (...parts) => readFileSync(join(root, ...parts), "utf8");

const { ARRIVAL_KEY, arrivedCampaign } = await load(root, "builder", "campaign-teams.js");
const rules = await load(root, "builder", "milestones.js");
const {
  MILESTONES, PLANS, SLICES, SPINS, addDays, addMonths, cleanDay, dayOf, discountedCents,
  dueMilestone, euros, milestoneDay, reachedMilestone,
} = rules;
const MAIN = Math.max(...SPINS);

// The clock belongs to this file: every module asks Date.now().
const realNow = Date.now;
let clock = null;
Date.now = () => (clock === null ? realNow() : clock);
const setDay = (day) => { clock = Date.parse(`${day}T12:00:00Z`); };

// What the endpoints log is read, not printed.
const logged = [];
console.error = (...parts) => { logged.push(parts.join(" ")); };

// ---------------------------------------------------------------------------------------------
// 1. WHEN: whole days, whole months, and only the highest milestone reached
// ---------------------------------------------------------------------------------------------

for (const bad of ["", null, undefined, "2026-02-31", "2026-13-01", "2026-1-1", "26-01-01", "2026-12-24T00:00", {}, 20261224]) {
  same(`${JSON.stringify(bad)} is not a day`, cleanDay(bad), "");
}
same("a real day comes back as it was", cleanDay("2028-02-29"), "2028-02-29");
for (const [from, months, want] of [
  ["2026-12-24", 3, "2027-03-24"], ["2026-11-30", 3, "2027-02-28"], ["2027-11-30", 3, "2028-02-29"],
  ["2026-10-31", 1, "2026-11-30"], ["2026-12-24", 12, "2027-12-24"], ["2028-02-29", 12, "2029-02-28"],
]) same(`${from} plus ${months} month(s)`, addMonths(from, months), want);
same("the three milestones are the three that were asked for", MILESTONES.map((entry) => entry.label), ["3 weeks", "3 months", "1 year"]);

const START = "2026-12-24";
for (const [today, want] of [
  ["2026-12-24", null], ["2027-01-13", null], ["2027-01-14", "3w"], ["2027-03-23", "3w"], ["2027-03-24", "3m"],
  ["2027-12-23", "3m"], ["2027-12-24", "1y"], ["2031-01-01", "1y"], ["2026-12-01", null],
]) same(`started ${START}, on ${today}`, reachedMilestone(START, today)?.id ?? null, want);
same("without a start date nothing is reached", reachedMilestone("", "2030-01-01"), null);
same("shown already: not again", dueMilestone(START, "2027-01-20", { "3w": "2027-01-14" }), null);
same("the next one is still to come", dueMilestone(START, "2027-03-24", { "3w": "2027-01-14" })?.id, "3m");
same("back after four months: one wheel, for three months", dueMilestone(START, "2027-04-24", {})?.id, "3m");
{
  let rising = true;
  for (let day = "2026-01-01"; day < "2028-03-02"; day = addDays(day, 1)) {
    const days = MILESTONES.map((milestone) => milestoneDay(day, milestone));
    if (!(day < days[0] && days[0] < days[1] && days[1] < days[2])) rising = false;
  }
  ok("from any start date the milestones come in order", rising);
}

// ---------------------------------------------------------------------------------------------
// 2. WHAT IT GIVES, and a wheel that says so
// ---------------------------------------------------------------------------------------------

same("10% first, then 75%", SPINS, [10, 75]);
ok("both results are on the wheel, once each", SPINS.every((off) => SLICES.filter((slice) => slice === off).length === 1), SLICES.join(" "));
ok("no slice is worth more than the main gift", Math.max(...SLICES) === MAIN, SLICES.join(" "));
ok("no number is on the wheel twice", new Set(SLICES).size === SLICES.length);
{
  const apart = Math.abs(SLICES.indexOf(SPINS[0]) - SLICES.indexOf(MAIN));
  ok("the first result is not the main gift's neighbour (that would be a drawn near miss)",
    Math.min(apart, SLICES.length - apart) > 1);
}
{
  // The whole of Stripe's arithmetic for one line and one percent-off coupon.
  for (const [plan, off, want] of [["monthly", 10, "€8.10"], ["yearly", 10, "€80.10"], ["monthly", 75, "€2.25"], ["yearly", 75, "€22.25"]]) {
    same(`${plan} with ${off}% off`, euros(discountedCents(plan, off)), want);
  }
  same("whole euros are written the way the site writes them", euros(900), "€9");
  same("no plan of that name costs nothing, it does not exist", discountedCents("constructor", 75), 0);
}
const { restingAngle, rollOut, sliceAt } = await load(root, "builder", "wheel.js");
{
  let wrong = 0;
  let backwards = 0;
  for (const off of SLICES) {
    for (const from of [0, 17.3, 90, 180.5, 270, 359.9, 1234.5]) {
      for (const turns of [0, 5, 7]) {
        for (const lean of [-0.275, -0.1, 0, 0.1, 0.275]) {
          const to = restingAngle(from, off, turns, lean * (360 / SLICES.length));
          if (sliceAt(to) !== off) wrong += 1;
          if (to < from + turns * 360 || to >= from + (turns + 1) * 360) backwards += 1;
        }
      }
    }
  }
  same("wherever it starts, the pointer ends on the slice that is announced", wrong, 0);
  same("...turning forwards, by the turns it was given", backwards, 0);
  let falls = 0;
  let jump = 0;
  let before = 0;
  let pace = 0;
  for (let step = 1; step <= 2000; step += 1) {
    const now = rollOut(step / 2000);
    if (now < before) falls += 1;
    jump = Math.max(jump, Math.abs(now - before - pace));
    pace = now - before;
    before = now;
  }
  ok("the turn runs from 0 to 1 and never backwards", rollOut(0) === 0 && Math.abs(rollOut(1) - 1) < 1e-9 && falls === 0);
  ok("...with no jolt where the push ends", jump < 2e-5, String(jump));
}

// ---------------------------------------------------------------------------------------------
// 3. THE SIGNED DATE
// ---------------------------------------------------------------------------------------------

const lib = await load(root, "functions", "api", "wheel", "_lib.js");
const wheelEndpoint = await load(root, "functions", "api", "wheel", "index.js");
const claimEndpoint = await load(root, "functions", "api", "wheel", "claim.js");

/** The R2 bucket: what is in it, and how it was asked. */
function bucket(keys = []) {
  const store = new Map(keys.map((key) => [key, ""]));
  const asked = { heads: [], open: 0, most: 0 };
  return {
    store,
    asked,
    async head(key) {
      asked.heads.push(key);
      asked.open += 1;
      asked.most = Math.max(asked.most, asked.open);
      await new Promise(setImmediate);
      asked.open -= 1;
      return store.has(key) ? { key } : null;
    },
    async get(key) { return store.has(key) ? { text: async () => store.get(key) } : null; },
    async put(key, value) { store.set(key, String(value)); },
  };
}

const SECRET = "the licence key of a test";
const env = { LICENSE_PRIVATE_KEY: SECRET };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
{
  const stamp = await lib.mintStamp(env, START);
  same("a stamp reads back as it was signed", await lib.readStamp(env, stamp.text), { text: stamp.text, id: stamp.id, first: START });
  const [body, mac] = stamp.text.split(".");
  const flip = (text, at) => text.slice(0, at) + (text[at] === "A" ? "B" : "A") + text.slice(at + 1);
  const forged = {
    "an older date under the same signature": `${encode({ i: stamp.id, d: "2026-01-01" })}.${mac}`,
    "a changed signature": `${body}.${flip(mac, 5)}`,
    "another stamp's signature": `${body}.${(await lib.mintStamp(env, "2026-10-01")).text.split(".")[1]}`,
    "no signature": body,
    "an empty signature": `${body}.`,
    "a signature too short": `${body}.${mac.slice(0, 20)}`,
    "nothing": "",
    "an object": { i: stamp.id, d: START },
    "a megabyte": `${"A".repeat(1e6)}.${mac}`,
  };
  for (const [what, text] of Object.entries(forged)) same(`${what} is no stamp`, await lib.readStamp(env, text), null);
  same("another project's stamp is no stamp here", await lib.readStamp({ LICENSE_PRIVATE_KEY: "something else" }, stamp.text), null);
  ok("two browsers never share an id", (await lib.mintStamp(env, START)).id !== stamp.id);
  ok("and the stamp gives nothing of the secret away", !Buffer.from(body, "base64url").toString().includes(SECRET.slice(0, 6)));
}

// People who were here before the wheel: the counter's own records, and their saved teams.
const VISITOR = "0123456789abcdef";
const visit = (day, visitor = VISITOR, step = "builder") => `campaign/site/${day}/${step}/${visitor}`;
{
  const ask = (evidence, today, keys = []) => lib.firstDay({ SHARES: bucket(keys) }, evidence, today);
  const keys = [visit("2026-11-25"), visit("2026-12-02"), visit("2026-11-20", "ffffffffffffffff"), visit("2026-11-19", VISITOR, "land")];
  same("a new visitor starts today", await ask({}, "2026-12-26"), "2026-12-26");
  same("the counter's first day in the Team Builder counts, their own and no other step",
    await ask({ visitor: VISITOR }, "2026-12-26", keys), "2026-11-25");
  same("a team saved before that counts as well", await ask({ visitor: VISITOR, since: "2026-10-05" }, "2026-12-26", keys), "2026-10-05");
  same("a team saved later does not take days away", await ask({ visitor: VISITOR, since: "2026-12-20" }, "2026-12-26", keys), "2026-11-25");
  same("a date from before the Team Builder is a wrong clock", await ask({ since: "2026-09-20" }, "2026-12-26"), "2026-12-26");
  same("the day it opened is not", await ask({ since: "2026-09-21" }, "2026-12-26"), "2026-09-21");
  same("a date in the future is ignored", await ask({ since: "2027-01-01" }, "2026-12-26"), "2026-12-26");
  same("the last day older evidence is taken", await ask({ since: "2026-10-05" }, lib.EVIDENCE_UNTIL), "2026-10-05");
  same("...and the day after, it is not", await ask({ visitor: VISITOR, since: "2026-10-05" }, addDays(lib.EVIDENCE_UNTIL, 1), keys), addDays(lib.EVIDENCE_UNTIL, 1));

  const quiet = bucket();
  for (const visitor of ["", "0123", "0123456789ABCDEF", "../../wheel/x", "0123456789abcdef0", null, { a: 1 }]) await lib.firstDay({ SHARES: quiet }, { visitor }, "2026-12-26");
  same("anything that is not a visitor id is never looked up", quiet.asked.heads.length, 0);
  const full = bucket();
  await lib.firstDay({ SHARES: full }, { visitor: VISITOR }, "2027-03-01");
  ok("the search ends: 43 days at the very most, six at a time (a Worker holds six connections)",
    full.asked.heads.length === 43 && full.asked.most <= 6, `${full.asked.heads.length} lookups, ${full.asked.most} at once`);
  const broken = { SHARES: { head: async () => { throw new Error("R2 is down"); } } };
  same("a storage fault costs the counter's evidence and nothing else",
    await lib.firstDay(broken, { visitor: VISITOR, since: "2026-10-05" }, "2026-12-26"), "2026-10-05");
}

// ---------------------------------------------------------------------------------------------
// 4. THE SERVER: is there a wheel today, and one checkout for one gift
// ---------------------------------------------------------------------------------------------

const theLinks = () => [
  paymentLink("plink_old", "https://buy.stripe.com/3cIaEX7TQfju0rIei157W00", 500, "month"),
  paymentLink("plink_year", PLANS.yearly.link, 8900, "year"),
  paymentLink("plink_month", PLANS.monthly.link, 900, "month"),
];

function world({ links = theLinks(), endpoints = [wheelEndpoint, claimEndpoint], settings = {} } = {}) {
  const stripe = stripeStub({ links });
  const SHARES = bucket();
  const where = { LICENSE_PRIVATE_KEY: SECRET, STRIPE_SECRET_KEY: "sk_test_do_not_log_me", SHARES, ...settings };
  const call = async (endpoint, body) => {
    globalThis.fetch = stripe.fetch;
    const response = await endpoint.onRequestPost({
      env: where,
      request: new Request("https://championsbattledata.com/api/wheel", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    return { status: response.status, ...(await response.json()) };
  };
  return {
    stripe, SHARES, env: where,
    wheel: (body) => call(endpoints[0], body),
    claim: (body) => call(endpoints[1], body),
    stamp: async (day) => (await lib.mintStamp(where, day)).text,
    form: (url) => stripe.sessions.get(String(url).split("/").pop())?.form,
    session: (url) => stripe.sessions.get(String(url).split("/").pop()),
  };
}

setDay("2026-12-26");
{
  const at = world();
  const fresh = await at.wheel({ visitor: VISITOR, since: "" });
  same("a new visitor gets a stamp for today and no wheel", [fresh.on, fresh.first, fresh.milestone, fresh.ready, fresh.used], [true, "2026-12-26", "", false, false]);
  same("...without a single question to Stripe", at.stripe.calls, []);
  same("...and with nothing written down", at.SHARES.store.size, 0);
  const again = await at.wheel({ stamp: fresh.stamp, since: "2026-09-21" });
  same("a good stamp is kept: later evidence cannot make it older", [again.stamp, again.first], [fresh.stamp, fresh.first]);
  const forged = await at.wheel({ stamp: `${encode({ i: "0".repeat(24), d: "2026-09-21" })}.${"A".repeat(43)}` });
  same("a forged one is replaced by a new one that starts today", forged.first, "2026-12-26");
  for (const body of ["", "not json", "null", "[]", "3"]) same(`a body of ${JSON.stringify(body)} is a new visitor, not an error`, (await at.wheel(body)).status, 200);
}
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  const due = await at.wheel({ stamp });
  same("21 days in: the wheel is due and can be delivered", [due.milestone, due.ready, due.used, due.stamp], ["3w", true, false, stamp]);
  same("the coupons were made: each exactly its result, on every invoice for ever",
    [...at.stripe.coupons.values()].map((coupon) => [coupon.id, coupon.percent_off, coupon.duration]),
    SPINS.map((off) => [`cbd-wheel-${off}`, off, "forever"]));
  ok("no checkout is opened for looking", at.stripe.sessions.size === 0 && at.SHARES.store.size === 0);
  await at.wheel({ stamp });
  same("...and they are made once", at.stripe.calls.filter((call) => call === "POST coupons").length, 2);
}

// Better no wheel than one whose discount the checkout refuses, or a price that is not the price.
const spoiled = {
  "the monthly link was switched off": (at) => { at.stripe.links[2].active = false; },
  "the yearly price moved": (at) => { at.stripe.links[1].line_items.data[0].price.unit_amount = 6900; },
  "the price is per week": (at) => { at.stripe.links[2].line_items.data[0].price.recurring.interval = "week"; },
  "the price is in dollars": (at) => { at.stripe.links[2].line_items.data[0].price.currency = "usd"; },
  "the link sells two things": (at) => { at.stripe.links[1].line_items.data.push(at.stripe.links[2].line_items.data[0]); },
  "somebody edited the coupon": (at) => { at.stripe.coupons.set("cbd-wheel-75", { id: "cbd-wheel-75", percent_off: 50, duration: "forever", valid: true }); },
  "the coupon only covers one invoice": (at) => { at.stripe.coupons.set("cbd-wheel-75", { id: "cbd-wheel-75", percent_off: 75, duration: "once", valid: true }); },
  "the coupon has run out": (at) => { at.stripe.coupons.set("cbd-wheel-10", { id: "cbd-wheel-10", percent_off: 10, duration: "forever", valid: false }); },
  "Stripe does not answer": (at) => { at.stripe.down = true; },
  "there is no Stripe key": (at) => { delete at.env.STRIPE_SECRET_KEY; },
  "there is no bucket": (at) => { delete at.env.SHARES; },
};
for (const [what, spoil] of Object.entries(spoiled)) {
  const at = world();
  const stamp = await at.stamp("2026-12-01");
  spoil(at);
  const answer = await at.wheel({ stamp });
  same(`${what}: no wheel, and the stamp is safe`, [answer.status, answer.ready, answer.stamp], [200, false, stamp]);
  const claim = await at.claim({ stamp, plan: "monthly", off: what.includes("10") || what.includes("run out") ? 10 : 75 });
  ok(`${what}: no checkout either`, claim.status >= 500 && !claim.url && at.stripe.sessions.size === 0, JSON.stringify(claim));
}
same("without the licence secret there are no stamps at all", (await world({ settings: { LICENSE_PRIVATE_KEY: "" } }).wheel({})).status, 503);
{
  // The two halves of a race: both see no coupon, and the other one makes it first.
  const at = world();
  const plain = at.stripe.fetch;
  at.stripe.fetch = async (url, init = {}) => {
    if (init.method === "POST" && String(url).endsWith("/coupons")) await plain(url, init);
    return plain(url, init);
  };
  same("two visitors making the coupon at once both get their wheel", (await at.wheel({ stamp: await at.stamp("2026-12-01") })).ready, true);
}

// --- a claim ---
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  for (const [what, body, status, error] of [
    ["no stamp", { plan: "monthly", off: 75 }, 403, "not-yet"],
    ["a stamp that is a day too young", { stamp: await at.stamp("2026-12-06"), plan: "monthly", off: 75 }, 403, "not-yet"],
    ["a discount that is not a result", { stamp, plan: "monthly", off: 50 }, 400, "bad-request"],
    ["100%", { stamp, plan: "monthly", off: 100 }, 400, "bad-request"],
    ["a plan that does not exist", { stamp, plan: "weekly", off: 75 }, 400, "bad-request"],
    ["a plan every object has", { stamp, plan: "constructor", off: 75 }, 400, "bad-request"],
    ["nonsense", "{", 400, "bad-request"],
  ]) {
    const answer = await at.claim(body);
    same(`${what} is refused`, [answer.status, answer.error, answer.url], [status, error, undefined]);
  }
  same("...before Stripe hears of it", at.stripe.calls, []);
}
for (const [plan, off] of [["monthly", 75], ["yearly", 75], ["monthly", 10], ["yearly", 10]]) {
  const at = world();
  const { status, url } = await at.claim({ stamp: await at.stamp("2026-12-05"), plan, off, from: "builder" });
  const form = at.form(url);
  const session = at.session(url);
  const coupon = at.stripe.coupons.get(form["discounts[0][coupon]"]);
  same(`${plan} at ${off}%: a checkout`, status, 200);
  same(`${plan} at ${off}%: Stripe charges exactly the price that was shown`,
    session.price.unit_amount * (1 - coupon.percent_off / 100), discountedCents(plan, off));
  same(`${plan} at ${off}%: on every invoice, not the first one only`, coupon.duration, "forever");
  same(`${plan} at ${off}%: the plan's own price, once, with its free week`,
    [form.mode, form["line_items[0][price]"], form["line_items[0][quantity]"], form["subscription_data[trial_period_days]"]],
    ["subscription", plan === "yearly" ? "price_plink_year" : "price_plink_month", "1", "7"]);
  same(`${plan} at ${off}%: the sale says where it came from`, form.client_reference_id, `${plan}-wheel${off}-3w`);
  same(`${plan} at ${off}%: paid, they land where the key is shown`, form.success_url,
    "https://championsbattledata.com/pro-tool/download/?session_id={CHECKOUT_SESSION_ID}");
}
{
  // What the Payment Link asks of a buyer, the wheel's checkout asks too.
  const links = theLinks();
  Object.assign(links[2], {
    payment_method_collection: "if_required",
    billing_address_collection: "required",
    tax_id_collection: { enabled: true },
    automatic_tax: { enabled: false },
    consent_collection: { terms_of_service: "required" },
    custom_text: { submit: { message: "See you inside." }, terms_of_service_acceptance: null },
    subscription_data: { trial_period_days: 14, trial_settings: { end_behavior: { missing_payment_method: "pause" } } },
  });
  const at = world({ links });
  const form = at.form((await at.claim({ stamp: await at.stamp("2026-12-05"), plan: "monthly", off: 75, from: "plans", campaign: "Giuseppe-MD!" })).url);
  same("the terms of the Payment Link are carried over", [
    form.payment_method_collection, form.billing_address_collection, form["tax_id_collection[enabled]"], form["automatic_tax[enabled]"],
    form["consent_collection[terms_of_service]"], form["custom_text[submit][message]"],
    form["subscription_data[trial_period_days]"], form["subscription_data[trial_settings][end_behavior][missing_payment_method]"],
  ], ["if_required", "required", "true", undefined, "required", "See you inside.", "14", "pause"]);
  same("a campaign is named, cleaned", form.client_reference_id, "monthly-wheel75-3w-giuseppe-md");
  same("giving up leads back to the page they came from", form.cancel_url, "https://championsbattledata.com/pro-tool/plans/#planCards");
  const webhookClean = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 64);
  const longest = lib.checkoutForm({ plan: "monthly", off: 75, milestone: "3w", campaign: "x".repeat(32), origin: "https://x", price: "p", link: links[1] }).client_reference_id;
  same("the longest campaign still fits what the webhook keeps", webhookClean(longest), longest);
}

// --- one gift, one plan ---
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  const first = await at.claim({ stamp, plan: "monthly", off: 75 });
  same("the same choice twice is the same checkout", (await at.claim({ stamp, plan: "monthly", off: 75 })).url, first.url);
  const second = await at.claim({ stamp, plan: "yearly", off: 75 });
  ok("the other plan is a new checkout", second.url && second.url !== first.url);
  same("...and the first can no longer be paid", [at.session(first.url).status, at.session(second.url).status], ["expired", "open"]);
  same("one small record for the gift, with nobody's name in it", [...at.SHARES.store.keys()].map((key) => key.replace(/[0-9a-f]{24}/, "<id>")), ["wheel/<id>/3w"]);
  same("...only this", Object.keys(JSON.parse([...at.SHARES.store.values()][0])).sort(), ["at", "count", "off", "plan", "session"]);

  at.session(second.url).status = "complete";
  for (const [plan, off] of [["yearly", 75], ["monthly", 75], ["monthly", 10]]) {
    const refused = await at.claim({ stamp, plan, off });
    same(`paid: ${plan} at ${off}% is refused`, [refused.status, refused.error], [409, "used"]);
  }
  same("...and the wheel says so", [(await at.wheel({ stamp })).used, (await at.wheel({ stamp })).ready], [true, false]);
  setDay("2027-03-05");
  const next = await at.wheel({ stamp });
  same("three months in there is a new gift, whatever became of the first", [next.milestone, next.used, next.ready], ["3m", false, true]);
  same("...that can be claimed", (await at.claim({ stamp, plan: "yearly", off: 75 })).status, 200);
  setDay("2026-12-26");
}
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  const first = await at.claim({ stamp, plan: "monthly", off: 75 });
  Object.assign(at.session(first.url), { status: "expired", url: null });
  const second = await at.claim({ stamp, plan: "monthly", off: 75 });
  ok("a checkout nobody finished costs nobody their gift", second.status === 200 && second.url !== first.url);
  at.stripe.sessions.clear();
  same("nor does one Stripe has forgotten", (await at.claim({ stamp, plan: "monthly", off: 75 })).status, 200);
}
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  for (let turn = 0; turn < lib.MAX_CHECKOUTS; turn += 1) await at.claim({ stamp, plan: turn % 2 ? "monthly" : "yearly", off: 75 });
  const { status, error } = await at.claim({ stamp, plan: "yearly", off: 75 });
  same("nobody can have Stripe make checkouts for ever", [at.stripe.sessions.size, status, error], [lib.MAX_CHECKOUTS, 429, "too-many"]);
  same("...and the last one opened can still be paid", (await at.claim({ stamp, plan: "monthly", off: 75 })).status, 200);
}
{
  const at = world();
  const stamp = await at.stamp("2026-12-05");
  const { url } = await at.claim({ stamp, plan: "monthly", off: 75 });
  at.stripe.down = true;
  same("Stripe unreachable: the claim fails, it does not guess", (await at.claim({ stamp, plan: "monthly", off: 75 })).status, 502);
  at.stripe.down = false;
  same("...and the gift is as it was", (await at.claim({ stamp, plan: "monthly", off: 75 })).url, url);
}

// --- paid: the key comes out of the same chain every other sale goes through ---
{
  const webhook = await load(root, "functions", "api", "stripe", "webhook.js");
  const keyPage = await load(root, "functions", "api", "license", "session.js");
  const activate = await load(root, "functions", "api", "license", "activate.js");
  const site = "https://championsbattledata.com/api";
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const signingKey = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  const bytes = (value) => new TextEncoder().encode(value);
  const hook = "whsec_of_a_test";
  const signature = async (body) => {
    const key = await crypto.subtle.importKey("raw", bytes(hook), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const at = Math.floor(Date.now() / 1000);
    return `t=${at},v1=${Buffer.from(await crypto.subtle.sign("HMAC", key, bytes(`${at}.${body}`))).toString("hex")}`;
  };
  for (const [plan, off] of [["yearly", 75], ["monthly", 75], ["yearly", 10], ["monthly", 10]]) {
    const store = new Map();
    const LICENSES = { get: async (key) => store.get(key) ?? null, put: async (key, value) => { store.set(key, value); } };
    const at = world({ settings: { LICENSE_PRIVATE_KEY: signingKey, STRIPE_WEBHOOK_SECRET: hook, RESEND_API_KEY: "re_test", LICENSES } });
    const stamp = await at.stamp("2026-12-05");
    const id = (await at.claim({ stamp, plan, off, from: "builder" })).url.split("/").pop();
    const mails = [];
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith("https://api.resend.com/")) return at.stripe.fetch(url, init);
      mails.push(JSON.parse(init.body));
      return new Response("{}");
    };
    const event = JSON.stringify(at.stripe.pay(id, "Buyer@Example.com"));
    const send = async () => webhook.onRequestPost({ env: at.env, request: new Request(`${site}/stripe/webhook`, { method: "POST", body: event, headers: { "stripe-signature": await signature(event) } }) });
    const paid = await send();
    const { issued = "" } = await paid.json();
    const record = JSON.parse(store.get(`licence:${issued}`) || "{}");
    const name = `${plan} at ${off}%, paid`;
    same(`${name}: a licence for that plan, and where it came from`,
      [paid.status, record.plan, record.status, record.email, record.source], [200, plan, "active", "buyer@example.com", `${plan}-wheel${off}-3w`]);
    same(`${name}: the key is mailed to the buyer`, mails.map((mail) => [mail.to, mail.html.includes(issued)]), [[["buyer@example.com"], true]]);
    const shown = await (await keyPage.onRequestGet({ env: at.env, request: new Request(`${site}/license/session?session_id=${id}`) })).json();
    same(`${name}: the page they land on shows it`, [shown.ready, shown.key, shown.plan], [true, issued, plan]);
    const app = await (await activate.onRequestPost({ env: at.env, request: new Request(`${site}/license/activate`, { method: "POST", body: JSON.stringify({ key: issued }) }) })).json();
    const [payload = "", mac = ""] = String(app.token || "").split(".").map((part) => Buffer.from(part, "base64url"));
    ok(`${name}: the key unlocks Pro`, await crypto.subtle.verify({ name: "Ed25519" }, pair.publicKey, mac, payload)
      && JSON.parse(payload).edition === "pro" && JSON.parse(payload).plan === plan, JSON.stringify(app));
    await send();
    same(`${name}: Stripe sending it twice makes no second key`, [...store.keys()].filter((key) => key.startsWith("licence:")).length, 1);
    const again = await at.claim({ stamp, plan, off });
    same(`${name}: and the gift is used`, [again.status, again.error], [409, "used"]);
  }
}
ok("faults are logged", logged.length > 0);
ok("...without a secret in them", !logged.some((line) => line.includes("sk_test_do_not_log_me") || line.includes(SECRET)));

// ---------------------------------------------------------------------------------------------
// 5. THE BROWSER'S HALF, against the real endpoints
// ---------------------------------------------------------------------------------------------

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  return {
    store,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); },
  };
}

let visits = 0;
/** One browser. `visit(day)` loads the page's module afresh, the way a page load does. */
function browser({ initial = {}, at = world(), storage = memoryStorage(initial), base = root } = {}) {
  const self = {
    at, storage, requests: [], offline: false,
    state: () => JSON.parse(storage.getItem("cbd.wheel.v1") || "null"),
    async visit(day) {
      setDay(day);
      globalThis.localStorage = storage;
      visits += 1;
      const gift = await import(`${pathToFileURL(join(base, "builder", "wheel-gift.js")).href}?visit=${visits}`);
      return new Proxy(gift, {
        get: (module, name) => (typeof module[name] !== "function" ? module[name] : (...args) => {
          globalThis.localStorage = storage;
          globalThis.fetch = self.fetch;
          return module[name](...args);
        }),
      });
    },
    async fetch(url, init) {
      self.requests.push(url);
      if (self.offline) throw new TypeError("Failed to fetch");
      const { status, ...body } = await (url === "/api/wheel" ? at.wheel : at.claim)(JSON.parse(init.body));
      return new Response(JSON.stringify(body), { status });
    },
  };
  return self;
}
{
  const one = browser();
  let page = await one.visit("2026-12-26");
  same("first visit: no wheel", await page.milestoneToShow(), null);
  same("...but the day is kept", page.stampDay(one.state().stamp), "2026-12-26");
  same("...and there is no gift anywhere on the page", page.waitingGift(), null);
  page = await one.visit("2027-01-15");
  same("20 days in: nothing, and nobody is asked", [await page.milestoneToShow(), one.requests.length], [null, 1]);
  page = await one.visit("2027-01-16");
  const due = await page.milestoneToShow();
  same("three weeks in: the wheel", due?.id, "3w");
  page.wheelShown(due);
  same("on screen: a spin is waiting", [page.waitingGift().off, page.waitingGift().milestone.id], [0, "3w"]);
  page = await one.visit("2027-01-17");
  same("the next day it does not come back, and nobody is asked", [await page.milestoneToShow(), one.requests.length], [null, 2]);
  same("...but the spin is still there", page.waitingGift()?.off, 0);
  page.recordSpin(0);
  same("the first spin gives 10%", page.waitingGift().off, 10);
  page.recordSpin(1);
  same("the second gives 75%", page.waitingGift().off, 75);

  const url = await page.claimGift({ plan: "monthly", off: 75, from: "plans" });
  same("the discount reaches the checkout", one.at.form(url)["discounts[0][coupon]"], "cbd-wheel-75");
  same("opening it uses nothing up", page.waitingGift().off, 75);

  page = await one.visit("2027-03-26");
  const later = await page.milestoneToShow();
  same("three months in: the next wheel, though the first gift was never used", later?.id, "3m");
  page.wheelShown(later);
  same("...and the 75% is kept meanwhile", page.waitingGift().off, 75);
  page.recordSpin(0);
  same("a first spin never takes a better discount away", page.waitingGift().off, 75);
  same("a year in: the last one", (await (await one.visit("2027-12-26")).milestoneToShow())?.id, "1y");
}
{
  // Two tabs on the same day: both were told the wheel is due, only one may show it.
  const one = browser();
  one.storage.setItem("cbd.wheel.v1", JSON.stringify({ stamp: await one.at.stamp("2026-12-01") }));
  const [left, right] = [await one.visit("2026-12-26"), await one.visit("2026-12-26")];
  const due = [await left.milestoneToShow(), await right.milestoneToShow()];
  same("two tabs: both ask before either has shown it", due.map((entry) => entry?.id), ["3w", "3w"]);
  left.wheelShown(due[0]);
  same("...and the second one finds it has been shown", [left, right].map((page) => page.alreadyShown(due[1])), [true, true]);
  ok("...which is asked right before the popup opens",
    /if \(!isPro\(\) && !alreadyShown\(milestone\)\) openWheelPopup\(/.test(source("builder", "builder-page.js")));
}
{
  // Bought in one tab, still offered in another.
  const one = browser({ initial: { "cbd.wheel.v1": { stamp: "", seen: {}, gift: null } } });
  one.storage.setItem("cbd.wheel.v1", JSON.stringify({ stamp: await one.at.stamp("2026-12-01"), seen: { "3w": "2026-12-24" }, gift: 75 }));
  const page = await one.visit("2026-12-26");
  const url = await page.claimGift({ plan: "yearly", off: 75 });
  one.at.session(url).status = "complete";
  let error;
  try { await page.claimGift({ plan: "yearly", off: 75 }); } catch (thrown) { error = thrown; }
  same("a gift already on a plan says so and goes", [/already on a plan/.test(error?.message), error?.gone, page.waitingGift()], [true, true, null]);
}
{
  const one = browser();
  one.storage.setItem("cbd.wheel.v1", JSON.stringify({ stamp: await one.at.stamp("2026-12-01"), seen: { "3w": "2026-12-24" }, gift: 75 }));
  const page = await one.visit("2026-12-26");
  one.offline = true;
  let error;
  try { await page.claimGift({ plan: "yearly", off: 75 }); } catch (thrown) { error = thrown; }
  same("no network: a sentence, and the discount is still there", [/still saved/.test(error?.message), error?.gone, page.waitingGift()?.off], [true, false, 75]);
}
{
  // Used on a phone's copy of the same storage, or before the browser lost its own note of it.
  const one = browser();
  const stamp = await one.at.stamp("2026-12-01");
  const { url } = await one.at.claim({ stamp, plan: "monthly", off: 75 });
  one.at.session(url).status = "complete";
  one.storage.setItem("cbd.wheel.v1", JSON.stringify({ stamp }));
  const page = await one.visit("2026-12-26");
  same("a gift that is on a plan is not offered again", [await page.milestoneToShow(), page.waitingGift()], [null, null]);
  await (await one.visit("2026-12-27")).milestoneToShow();
  same("...and not asked about every day", one.requests.length, 1);
}
for (const [what, spoil] of [["offline", (one) => { one.offline = true; }], ["Stripe down", (one) => { one.at.stripe.down = true; }]]) {
  const one = browser();
  const stamp = await one.at.stamp("2026-12-01");
  one.storage.setItem("cbd.wheel.v1", JSON.stringify({ stamp }));
  spoil(one);
  same(`${what}: no wheel today`, await (await one.visit("2026-12-26")).milestoneToShow(), null);
  one.offline = false;
  one.at.stripe.down = false;
  same(`${what}: ...and it is not lost`, (await (await one.visit("2026-12-27")).milestoneToShow())?.id, "3w");
}
{
  const refusing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  const one = browser({ storage: refusing });
  const page = await one.visit("2026-12-26");
  same("storage that refuses everything: no wheel, since once could not be kept", [await page.milestoneToShow(), page.waitingGift(), one.requests.length], [null, null, 0]);
  const full = memoryStorage({ "cbd.wheel.v1": { stamp: "" } });
  full.setItem = () => { throw new Error("full"); };
  same("storage that is full: the same", await (await browser({ storage: full }).visit("2026-12-26")).milestoneToShow(), null);
  for (const junk of ["{not json", "null", "[]", "7", '{"seen":5,"gift":"75","stamp":{}}']) {
    const odd = browser({ initial: { "cbd.wheel.v1": junk } });
    const there = await odd.visit("2026-12-26");
    same(`a broken record (${junk}) is a new browser`, [await there.milestoneToShow(), there.waitingGift(), there.stampDay(odd.state().stamp)], [null, null, "2026-12-26"]);
  }
}
{
  // Somebody who was here long before the wheel.
  const noon = (day) => Date.parse(`${day}T12:00:00Z`);
  const library = (teams, more = {}) => ({ "cbd.builder.v1": { teams, boxes: [], tombstones: { teams: {}, boxes: {} }, ...more } });
  const oldest = async (initial) => (await browser({ initial }).visit("2026-12-26")).oldestLocalDay();
  same("a team untouched since October proves October", await oldest(library([{ updated: noon("2026-12-20") }, { updated: noon("2026-10-04") }])), "2026-10-04");
  same("so does one deleted then", await oldest(library([], { tombstones: { teams: { t: noon("2026-10-09") }, boxes: {} } })), "2026-10-09");
  same("the team every first visit is given proves nothing", await oldest(library([{ updated: noon("2026-10-04"), pristine: true }])), "");
  same("a creator's link followed in November counts", await oldest({ [ARRIVAL_KEY]: { code: "vid", at: "2026-11-02" } }), "2026-11-02");
  same("a clock in the future does not", await oldest(library([{ updated: noon("2027-06-01") }, { updated: 0 }, { updated: "x" }, null])), "");
  same("no data, no claim", await oldest({}), "");

  const old = browser({ initial: library([{ updated: noon("2026-10-04") }]) });
  same("the first visit after the wheel ships: straight to their milestone", (await (await old.visit("2026-12-26")).milestoneToShow())?.id, "3w");
  const counted = browser({ initial: { "cbd.visitor": VISITOR } });
  counted.at.SHARES.store.set(visit("2026-11-28"), "");
  same("...and the same for somebody the counter knows", (await (await counted.visit("2026-12-26")).milestoneToShow())?.id, "3w");
  const recent = browser({ initial: { "cbd.visitor": VISITOR } });
  recent.at.SHARES.store.set(visit("2026-12-10"), "");
  same("...but not 16 days in", await (await recent.visit("2026-12-26")).milestoneToShow(), null);
}

// ---------------------------------------------------------------------------------------------
// 6. THE TWO SWITCHES do what LICENSING.md says they do
// ---------------------------------------------------------------------------------------------

const scratch = mkdtempSync(join(tmpdir(), "wheel-"));
try {
  for (const [name, from, to] of [["wheel", "WHEEL_ON = true", "WHEEL_ON = false"], ["claims", "CLAIMS_ON = true", "CLAIMS_ON = false"]]) {
    const copy = join(scratch, name);
    mkdirSync(join(copy, "builder"), { recursive: true });
    writeFileSync(join(copy, "package.json"), '{"type":"module"}');
    cpSync(join(root, "functions", "api", "wheel"), join(copy, "functions", "api", "wheel"), { recursive: true });
    cpSync(join(root, "functions", "api", "license"), join(copy, "functions", "api", "license"), { recursive: true });
    for (const file of ["wheel-gift.js", "campaign-teams.js"]) cpSync(join(root, "builder", file), join(copy, "builder", file));
    const text = source("builder", "milestones.js");
    ok(`the ${name} switch is where the instructions say`, text.split(from).length === 2);
    writeFileSync(join(copy, "builder", "milestones.js"), text.replace(from, to));
    const at = world({ endpoints: [await load(copy, "functions", "api", "wheel", "index.js"), await load(copy, "functions", "api", "wheel", "claim.js")] });
    const stamp = await at.stamp("2026-12-01");
    const newcomer = browser({ at, base: copy, initial: { "cbd.wheel.v1": { stamp } } });
    same(`${name} off: nobody new sees a wheel, and nobody is asked`, [await (await newcomer.visit("2026-12-26")).milestoneToShow(), newcomer.requests.length], [null, 0]);
    const holder = browser({ at, base: copy, initial: { "cbd.wheel.v1": { stamp, seen: { "3w": "2026-12-24" }, gift: 75 } } });
    const page = await holder.visit("2026-12-26");
    if (name === "wheel") {
      same("wheel off: a discount already given still shows", page.waitingGift()?.off, 75);
      ok("wheel off: ...and still works", /^https:/.test(await page.claimGift({ plan: "monthly", off: 75 })));
      const waiting = browser({ at, base: copy, initial: { "cbd.wheel.v1": { stamp, seen: { "3w": "2026-12-24" }, gift: 0 } } });
      same("wheel off: a spin nobody took is gone", (await waiting.visit("2026-12-26")).waitingGift(), null);
      same("wheel off: the endpoint says so", (await at.wheel({ stamp })).on, false);
    } else {
      same("claims off: the discount is not shown", page.waitingGift(), null);
      same("claims off: ...and not honoured", (await at.claim({ stamp, plan: "monthly", off: 75 })).status, 410);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// 7. THE WORDS, and the places this hangs on to
// ---------------------------------------------------------------------------------------------

{
  // Comments may talk about luck; a visitor reads the strings.
  const spoken = (file) => source("builder", file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1").replace(/trackSite\("[a-z_]+"\)/g, "");
  for (const file of ["wheel.js", "wheel-gift.js", "wheel-plans.js"]) {
    const words = spoken(file).match(/\b(luck\w*|odds|chances?|jackpot|gambl\w*|win|wins|won|winner|lottery|prize|hurry|expires?|only today|last chance)\b/gi) || [];
    same(`${file}: no talk of luck, and no false hurry`, words, []);
  }
  ok("the popup says the discount lasts as long as the plan", /as long as you keep/.test(spoken("wheel.js")));
  ok("...and that a paid plan follows the free week", /after 7 days free/.test(spoken("wheel.js")));
}
{
  const page = source("pro-tool", "plans", "index.html");
  // wheel-plans.js leaves the page alone when it does not find these, which nobody would notice.
  for (const plan of Object.keys(PLANS)) {
    const card = page.split('class="plan-card').find((part) => part.includes(`data-plan="${plan}"`)) || "";
    ok(`the plans page: the ${plan} card has everything the discount is written on`,
      ["plan-amount", "plan-price-note", "plan-button"].every((name) => card.includes(name)));
  }
  ok("the plans page has the grid the banner goes above", /id="planCards"[\s\S]*class="plan-grid/.test(page));
  ok("the plans page has the sentence that quotes both prices", /class="hero-text hero-terms"><strong>/.test(page));
  ok("the plans page loads the discount's module and styles", /<script type="module" src="[^"]*\/wheel-plans\.js"/.test(page) && page.includes("/builder/wheel.css"));
  ok("the Team Builder loads the styles", source("team-builder", "index.html").includes("/builder/wheel.css"));

  const key = source("builder", "wheel-gift.js").match(/const KEY = "([^"]+)"/)?.[1];
  ok("the page that shows the new key forgets the used gift", Boolean(key) && source("pro-tool", "download", "index.html").split(key).length >= 3, key);
}
{
  // The campaign on a sale: one rule in two places, because the plans page's own script has no
  // modules. Both are run over the same browsers.
  const scripts = [...source("pro-tool", "plans", "index.html").matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const script = scripts.find((text) => text.includes("client_reference_id"));
  const onPlansPage = (storage, now) => {
    const attributes = {};
    class FixedDate extends Date {
      constructor(...args) { if (args.length) super(...args); else super(now); }
      static now() { return now; }
    }
    vm.runInNewContext(script, {
      location: { search: "", host: "championsbattledata.com" },
      document: {
        referrer: "",
        querySelectorAll: (selector) => (selector.includes("monthly") ? [{ setAttribute: (name, value) => { attributes[name] = value; }, removeAttribute() {}, addEventListener() {} }] : []),
      },
      localStorage: storage, fetch: () => Promise.resolve(), crypto: { getRandomValues: (bytes) => bytes.fill(7) },
      URL, URLSearchParams, JSON, String, Array, Math, isNaN, encodeURIComponent, Date: FixedDate,
    });
    return decodeURIComponent((attributes.href || "").split("client_reference_id=")[1] || "").replace(/^monthly-direct-?/, "");
  };
  const now = Date.parse("2026-12-26T12:00:00Z");
  const ago = (days) => dayOf(now - days * 86400000);
  const seen = { "cbd.campaign.loaded": ["giuseppe", "giuseppe-md"] };
  for (const [what, initial, at, want] of [
    ["nobody sent them", {}, now, ""],
    ["a campaign last week", { [ARRIVAL_KEY]: { code: "giuseppe-md", at: ago(7) } }, now, "giuseppe-md"],
    ["89 days ago", { [ARRIVAL_KEY]: { code: "giuseppe-md", at: ago(89) } }, now, "giuseppe-md"],
    ["91 days ago", { [ARRIVAL_KEY]: { code: "giuseppe-md", at: ago(91) } }, now, ""],
    ["before arrivals were dated", seen, now, "giuseppe-md"],
    ["...and after that list's own end", seen, Date.parse("2027-03-06T12:00:00Z"), ""],
    ["a lapsed arrival beats the list", { ...seen, [ARRIVAL_KEY]: { code: "other", at: ago(120) } }, now, ""],
    ["an unreadable record", { [ARRIVAL_KEY]: "{no" }, now, ""],
    ["a record with no date", { [ARRIVAL_KEY]: { code: "giuseppe-md", at: "soon" } }, now, ""],
  ]) {
    const storage = memoryStorage(initial);
    globalThis.localStorage = storage;
    same(`${what}: the wheel's checkout names the campaign the plans page would`, [arrivedCampaign(at), onPlansPage(storage, at)], [want, want]);
  }
}

// ---------------------------------------------------------------------------------------------

if (failures.length) {
  console.log(`run-wheel: ${failures.length} of ${checked} checks failed`);
  for (const failure of failures) console.log(`  ${failure}`);
  process.exit(1);
}
console.log(`run-wheel: ${checked} checks passed`);
