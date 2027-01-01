// THE MILESTONE WHEEL'S RULES: who gets a spin, what each spin gives, and what a plan costs
// with it.
//
// One small pure file, read by BOTH halves: the popup and the plans page in the browser, and
// functions/api/wheel/ on the server. They have to agree about money -- a popup promising
// €2.25 in front of a checkout that charges €9 is the worst thing this feature could do -- so
// the numbers are written once, here, and nowhere else. No DOM, no storage, no network, and
// nothing imported, which is what lets a Pages Function use the same file.
//
// THE OFFER.  Somebody who has used the Team Builder for 3 weeks, 3 months or a year and has no
// Pro is shown a wheel, once per milestone. The first spin gives 5%, and they can put that on a
// plan straight away or take a second free spin. The second gives the main gift, 75%. Either
// discount stays on the plan they pick for as long as they keep that plan.
//
// THE RESULTS ARE FIXED, SO THE WORDS MUST NOT SAY OTHERWISE.  Everybody gets 5% and then 75%.
// That is a loyalty gift with an animation, not a game of chance, and the copy never mentions
// luck, odds or winning against them. Two rules keep it honest and tests/run-wheel.mjs holds
// them: no slice is worth more than the main gift, and the price shown is the price charged.

// ---------------------------------------------------------------------------
// THE TWO SWITCHES.  Change one, run `node tools/stamp-assets.mjs`, commit, push.
//
// They are separate on purpose. Ending the promotion means WHEEL_ON = false: nobody new is
// shown the wheel, and a discount somebody was already told is theirs still works. CLAIMS_ON =
// false also refuses those, which is for abuse or a mistake in the offer, not for ending it.
// ---------------------------------------------------------------------------
export const WHEEL_ON = true;
export const CLAIMS_ON = true;

/** In order of tenure: 3 weeks, 3 months, 1 year. */
export const MILESTONES = [
  { id: "3w", days: 21 },
  { id: "3m", months: 3 },
  { id: "1y", months: 12 },
];

/** What the first and the second spin give, in percent. */
export const SPINS = [5, 75];
export const MAIN_GIFT = SPINS[1];

/** Every discount a plan can be bought with: the two results, and the 10% the first spin gave
 *  until 1 January 2027. Whoever was told 10% keeps it. */
export const DISCOUNTS = [...SPINS, 10];

/** The wheel, clockwise from the top. The main gift is drawn as a gift box, no number on the
 *  wheel is larger than what is in it, and it is not the neighbour of the first spin's result: a
 *  pointer stopping one slice short of it would be a near miss that was drawn, not one that
 *  happened. */
export const SLICES = [75, 15, 40, 5, 50, 10, 30, 20];

/** The two plans, their price in cents, and the Stripe Payment Link each normally goes to.
 *  The server finds the Stripe price THROUGH that link, so a price raised with a new link
 *  carries over to the wheel by itself. tests/run-pricing.mjs holds both to the plans page. */
export const PLANS = {
  yearly: { cents: 8900, per: "year", link: "https://buy.stripe.com/bJe8wP6PM8V6eiygq957W04" },
  monthly: { cents: 900, per: "month", link: "https://buy.stripe.com/7sYbJ1eie7R27Ua0rb57W02" },
};

/** What a plan costs with `off` percent taken away, in cents. Stripe rounds the same way. */
export function discountedCents(plan, off) {
  const cents = PLANS[plan]?.cents;
  if (!cents) return 0;
  return cents - Math.round((cents * (Number(off) || 0)) / 100);
}

/** "€9", "€22.25" -- whole euros the way the rest of the site writes them. */
export function euros(cents) {
  const value = Number(cents) / 100;
  return `€${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

// --- days ------------------------------------------------------------------------------------
// Whole UTC days, written YYYY-MM-DD, the way the site's own counter writes them. A browser and
// the server can then never be an hour apart about whether a milestone has been reached.

export function dayOf(date) {
  return new Date(date).toISOString().slice(0, 10);
}

/** The day back again, or "" for anything that is not a real one -- 2026-02-31 included. */
export function cleanDay(raw) {
  const day = String(raw || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && dayOf(time) === day ? day : "";
}

export function addDays(day, count) {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + count * 86400000);
}

/** Calendar months, and the end of a short month stays the end: 30 November plus three months
 *  is 28 February, not 2 March. */
export function addMonths(day, count) {
  const [year, month, date] = day.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + count + 1, 0)).getUTCDate();
  return dayOf(Date.UTC(year, month - 1 + count, Math.min(date, last)));
}

/** The day a milestone is reached by somebody who started on `first`. */
export function milestoneDay(first, milestone) {
  return milestone.months ? addMonths(first, milestone.months) : addDays(first, milestone.days);
}

/** The highest milestone reached by `today`, or null. */
export function reachedMilestone(first, today) {
  if (!cleanDay(first) || !cleanDay(today)) return null;
  let reached = null;
  for (const milestone of MILESTONES) {
    if (milestoneDay(first, milestone) <= today) reached = milestone;
  }
  return reached;
}

/**
 * The milestone to celebrate now: the highest one reached, unless it has been shown before.
 *
 * Only ever the highest. Somebody who comes back after four months gets the wheel for their
 * three months, not one for three weeks and then a second one behind it.
 */
export function dueMilestone(first, today, seen = {}) {
  const reached = reachedMilestone(first, today);
  return reached && !seen?.[reached.id] ? reached : null;
}

export function milestoneById(id) {
  return MILESTONES.find((milestone) => milestone.id === id) || null;
}
