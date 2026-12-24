// The milestone wheel, server side. The rules themselves -- milestones, results, prices -- are in
// builder/milestones.js, which the browser reads too; this file is what the browser cannot be
// trusted with: how long somebody has really been here, and the discount itself.
//
// HOW LONG, WITHOUT ACCOUNTS.  This site has no logins, so tenure belongs to a browser. On its
// first visit the Team Builder asks for a STAMP: a random id and today's date, signed here, kept
// in that browser's localStorage and sent back later. The server keeps no list of them, and the
// signature is what stops "three months" from being something anybody can type into a console.
//
//   <base64url {"i": random id, "d": "YYYY-MM-DD"}>.<base64url HMAC-SHA256>
//
// The id is made up for the stamp and is NOT the funnel counter's visitor id. A claim ends in a
// checkout with an email address on it, and this site keeps its anonymous counting apart from
// anything that names a person (functions/api/stripe/webhook.js says why).
//
// PEOPLE WHO WERE HERE BEFORE THE WHEEL would otherwise all start at zero on the day it shipped.
// So a browser without a stamp may bring older evidence, until EVIDENCE_UNTIL: its visitor id,
// looked up in the counter's own per-day records, and the oldest date in its own saved teams.
// The second is only the browser's word. That is acceptable for a few months and not for ever,
// which is why it has an end date.
//
// THE DISCOUNT is a Stripe Checkout Session with a coupon on it, not a code: there is nothing to
// copy into a Discord. It is made from the plan's own Payment Link -- same price, same trial,
// same tax setting -- so the wheel cannot drift away from what the plans page sells. Everything
// after payment is the existing chain: webhook, licence key, email, success page.

import { json } from "../license/_lib.js";
import { PLANS, SPINS, addDays, cleanDay } from "../../../builder/milestones.js";

export { json };

/** The counter has written one record per visitor per day for the Team Builder since this day. */
const COUNTER_SINCE = "2026-11-19";
/** Everybody has been given a stamp since the wheel went live, so later days add nothing. */
const COUNTER_UNTIL = "2026-12-31";
/** The day the Team Builder opened. A date before it is a wrong clock, not a loyal user. */
const BUILDER_OPENED = "2026-09-21";
/** The last day evidence older than a stamp is accepted. */
export const EVIDENCE_UNTIL = "2027-03-31";

const STAMP_INFO = "championsbattledata.com milestone wheel, stamp v1";
/** Checkouts one gift may open. Far more than anybody changing their mind needs. */
export const MAX_CHECKOUTS = 20;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

// --- the stamp -------------------------------------------------------------------------------

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text) {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** A key of its own, derived from the licence key the project already holds, so the wheel needs
 *  no new secret. HKDF runs one way: nothing here can sign or reveal a licence. */
async function stampKey(env) {
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(String(env.LICENSE_PRIVATE_KEY)), "HKDF", false, ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(STAMP_INFO) },
    material, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"],
  );
}

export async function mintStamp(env, first) {
  const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const body = toBase64Url(encoder.encode(JSON.stringify({ i: id, d: first })));
  const mac = await crypto.subtle.sign("HMAC", await stampKey(env), encoder.encode(body));
  return { text: `${body}.${toBase64Url(new Uint8Array(mac))}`, id, first };
}

/** The stamp somebody sent, or null if it is not one this server signed. */
export async function readStamp(env, raw) {
  const match = /^([A-Za-z0-9_-]{20,200})\.([A-Za-z0-9_-]{43})$/.exec(String(raw || ""));
  if (!match) return null;
  try {
    const good = await crypto.subtle.verify(
      "HMAC", await stampKey(env), fromBase64Url(match[2]), encoder.encode(match[1]),
    );
    if (!good) return null;
    const { i: id, d } = JSON.parse(decoder.decode(fromBase64Url(match[1])));
    const first = cleanDay(d);
    return first && /^[0-9a-f]{24}$/.test(id) ? { text: match[0], id, first } : null;
  } catch {
    return null;
  }
}

// --- older evidence --------------------------------------------------------------------------

/** The first day the site's own counter saw this visitor open the Team Builder, or "". */
async function counterDay(env, visitor, today) {
  const id = String(visitor || "");
  if (!env.SHARES || !/^[0-9a-f]{16}$/.test(id)) return "";
  const days = [];
  for (let day = COUNTER_SINCE; day <= COUNTER_UNTIL && day < today; day = addDays(day, 1)) days.push(day);
  // Oldest first and a few at a time: the earliest record is the answer, and a Worker may only
  // hold six connections open at once.
  for (let at = 0; at < days.length; at += 6) {
    const batch = days.slice(at, at + 6);
    const found = await Promise.all(batch.map((day) => env.SHARES.head(`campaign/site/${day}/builder/${id}`)));
    const hit = found.findIndex(Boolean);
    if (hit >= 0) return batch[hit];
  }
  return "";
}

/** The day a browser without a stamp starts counting from. */
export async function firstDay(env, { visitor, since } = {}, today) {
  if (today > EVIDENCE_UNTIL) return today;
  const local = cleanDay(since);
  let counted = "";
  try {
    counted = await counterDay(env, visitor, today);
  } catch {
    // A storage hiccup costs somebody their backdating, never the page.
  }
  return [today, counted, local >= BUILDER_OPENED ? local : ""]
    .filter((day) => day && day <= today)
    .sort()[0];
}

// --- Stripe ----------------------------------------------------------------------------------

class StripeError extends Error {
  constructor(path, status, detail) {
    super(`stripe ${path} -> ${status} ${detail?.code || ""} ${detail?.message || ""}`.trim());
    this.status = status;
    this.code = detail?.code || "";
  }
}

async function stripe(env, path, form = null) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: new URLSearchParams(form) } : {}),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new StripeError(path.split("?")[0], response.status, body?.error);
  return body;
}

export function couponId(off) {
  return `cbd-wheel-${off}`;
}

/**
 * The coupon for one spin result, made on first use.
 *
 * `forever` is the whole promise: Stripe takes it off every invoice of that subscription until
 * the subscription ends. A coupon that has been edited or switched off in the dashboard is
 * refused rather than used, because the popup has already said what it gives.
 */
async function ensureCoupon(env, off) {
  const id = couponId(off);
  let coupon;
  try {
    coupon = await stripe(env, `coupons/${id}`);
  } catch (error) {
    if (error.status !== 404) throw error;
    try {
      coupon = await stripe(env, "coupons", {
        id, percent_off: String(off), duration: "forever", name: `Team Builder wheel: ${off}% off`,
      });
    } catch (second) {
      // Two people reached this line together and the other one made it.
      if (second.code !== "resource_already_exists") throw second;
      coupon = await stripe(env, `coupons/${id}`);
    }
  }
  if (coupon.valid === false || Number(coupon.percent_off) !== off || coupon.duration !== "forever") {
    throw new Error(`coupon ${id} is not ${off}% off forever any more`);
  }
  return id;
}

/** Each plan's Stripe price, and the Payment Link it is sold through. Throws when a plan no
 *  longer costs what builder/milestones.js says: better no wheel than a wrong price on it. */
async function planTerms(env) {
  const list = await stripe(env, "payment_links?active=true&limit=100&expand%5B%5D=data.line_items");
  const terms = {};
  for (const [plan, { cents, per, link: url }] of Object.entries(PLANS)) {
    const link = (list.data || []).find((entry) => entry.url === url);
    if (!link) throw new Error(`no active payment link ${url}`);
    const items = link.line_items?.data || (await stripe(env, `payment_links/${link.id}/line_items`)).data || [];
    const price = items[0]?.price;
    if (items.length !== 1 || price?.currency !== "eur" || price.unit_amount !== cents || price.recurring?.interval !== per) {
      throw new Error(`the ${plan} payment link no longer sells ${cents} cents a ${per}`);
    }
    terms[plan] = { price: price.id, link };
  }
  return terms;
}

/** Can the whole offer be delivered right now? Asked BEFORE the wheel is shown, so nobody is
 *  given a discount the checkout then refuses. */
export async function offerReady(env) {
  await Promise.all([planTerms(env), ...SPINS.map((off) => ensureCoupon(env, off))]);
  return true;
}

/** The parameters of the checkout: the plan's own Payment Link, plus the coupon. */
export function checkoutForm({ plan, off, milestone, campaign = "", from = "", origin, price, link }) {
  const form = {
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    "discounts[0][coupon]": couponId(off),
    // The same kind of label the plans page sends, so a sale says where it came from
    // (functions/api/stripe/webhook.js stores it, and allows it 64 characters).
    client_reference_id: [plan, `wheel${off}`, milestone, campaign].filter(Boolean).join("-").slice(0, 64),
    "metadata[wheel]": `${off}% at ${milestone}`,
    "subscription_data[metadata][wheel]": `${off}% at ${milestone}`,
    success_url: `${origin}/pro-tool/download/?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}${from === "plans" ? "/pro-tool/plans/#planCards" : "/team-builder/"}`,
  };
  const { subscription_data: subscription = {} } = link;
  if (subscription?.trial_period_days) {
    form["subscription_data[trial_period_days]"] = String(subscription.trial_period_days);
    const ending = subscription.trial_settings?.end_behavior?.missing_payment_method;
    if (ending) form["subscription_data[trial_settings][end_behavior][missing_payment_method]"] = ending;
  }
  if (link.payment_method_collection) form.payment_method_collection = link.payment_method_collection;
  if (link.automatic_tax?.enabled) form["automatic_tax[enabled]"] = "true";
  if (link.tax_id_collection?.enabled) form["tax_id_collection[enabled]"] = "true";
  if (link.billing_address_collection === "required") form.billing_address_collection = "required";
  if (link.consent_collection?.terms_of_service === "required") form["consent_collection[terms_of_service]"] = "required";
  for (const [place, text] of Object.entries(link.custom_text || {})) {
    if (text?.message) form[`custom_text[${place}][message]`] = text.message;
  }
  return form;
}

// --- one gift, one plan ----------------------------------------------------------------------
// wheel/<stamp id>/<milestone>  {session, plan, off, count, at}
//
// Only the last checkout opened for that gift. Whether it was PAID is asked of Stripe, which
// knows, instead of being written down here and trusted.

function claimKey(stamp, milestone) {
  return `wheel/${stamp.id}/${milestone.id}`;
}

export async function readClaim(env, stamp, milestone) {
  const object = await env.SHARES.get(claimKey(stamp, milestone));
  if (!object) return null;
  const record = JSON.parse(await object.text());
  if (!record?.session) return null;
  try {
    const session = await stripe(env, `checkout/sessions/${record.session}`);
    return { ...record, status: session.status, url: session.url || "" };
  } catch (error) {
    // Stripe does not know it: nothing was bought with it.
    if (error.status === 404) return { ...record, status: "expired", url: "" };
    throw error;
  }
}

/** Open a checkout for this gift and return its address. */
export async function openCheckout(env, { stamp, milestone, plan, off, campaign, from, previous }) {
  // Somebody who picks the other plan after all: close the old checkout first, so the two can
  // never both be paid from two tabs.
  if (previous?.status === "open") await stripe(env, `checkout/sessions/${previous.session}/expire`, {});
  const [terms] = await Promise.all([planTerms(env), ensureCoupon(env, off)]);
  const session = await stripe(env, "checkout/sessions", checkoutForm({
    plan, off, milestone: milestone.id, campaign, from,
    origin: String(env.SITE_ORIGIN || "https://championsbattledata.com").replace(/\/+$/, ""),
    ...terms[plan],
  }));
  await env.SHARES.put(claimKey(stamp, milestone), JSON.stringify({
    session: session.id, plan, off, count: (previous?.count || 0) + 1, at: new Date().toISOString(),
  }));
  return session.url;
}
