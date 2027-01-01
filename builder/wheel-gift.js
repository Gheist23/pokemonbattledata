// What this browser knows about the milestone wheel: its stamp, which milestones it has been
// shown, and the discount waiting in it. The popup (wheel.js), the Team Builder's toolbar and
// gates, and the plans page all ask here, so a discount looks the same wherever it turns up.
//
// Nothing here draws anything, and nothing here can fail loudly: with storage refused, the
// server down or the wheel switched off, every answer is "no wheel, no discount" and the pages
// are exactly what they were. The rules are in milestones.js, the server half in
// functions/api/wheel/.
//
//   cbd.wheel.v1  { stamp, seen: { "3w": "2026-12-26" }, gift: null | 0 | 5 | 10 | 75 }
//
//   stamp   the signed start date. Sent back as it came; only the day in it is read here
//   seen    the milestones whose wheel has been shown, with the day
//   gift    null: nothing waiting. 0: a free spin not taken yet. Otherwise percent off, not used
//           yet: one of DISCOUNTS in milestones.js
//
// THE GIFT HAS NO EXPIRY, because the popup does not mention one. It leaves this browser only by
// being used, and pro-tool/download/index.html clears it once a licence key has arrived.

import {
  CLAIMS_ON, DISCOUNTS, MILESTONES, SPINS, WHEEL_ON, cleanDay, dayOf, dueMilestone,
} from "./milestones.js";
import { ARRIVAL_KEY, arrivedCampaign } from "./campaign-teams.js";

const KEY = "cbd.wheel.v1";
/** campaign-track.js's id for this browser, and store.js's saved teams: older evidence only. */
const VISITOR_KEY = "cbd.visitor";
const BUILDER_KEY = "cbd.builder.v1";

function readJson(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function read() {
  return { stamp: "", seen: {}, gift: null, ...readJson(KEY) };
}

/** Save, and say whether it was really kept: "once" cannot be promised without storage. */
function save(changes) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), ...changes }));
    return true;
  } catch {
    return false;
  }
}

// Read while the modules load, which is before the page counts this visit and makes an id for a
// browser that had none. A brand-new visitor has no older evidence, so the server is not asked
// to look for any.
const visitorOnArrival = (() => {
  try {
    return localStorage.getItem(VISITOR_KEY) || "";
  } catch {
    return "";
  }
})();

/** The day inside a stamp, or "". Not a check of it -- only the server can do that. */
export function stampDay(stamp) {
  try {
    const body = String(stamp || "").split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    return cleanDay(JSON.parse(atob(body)).d);
  } catch {
    return "";
  }
}

/**
 * The oldest day this browser's own data proves, or "".
 *
 * A saved team keeps the time it was last changed, so one that has been left alone since October
 * says its owner was here in October. The placeholder team every first visit gets does not
 * count: nobody made it.
 */
export function oldestLocalDay() {
  const times = [];
  const state = readJson(BUILDER_KEY);
  for (const item of [...(state?.teams || []), ...(state?.boxes || [])]) {
    if (item && !item.pristine) times.push(Number(item.updated));
  }
  for (const group of Object.values(state?.tombstones || {})) times.push(...Object.values(group || {}).map(Number));
  times.push(Date.parse(readJson(ARRIVAL_KEY)?.at));
  const real = times.filter((time) => time > 0 && time <= Date.now());
  return real.length ? dayOf(Math.min(...real)) : "";
}

async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

/**
 * The milestone whose wheel should be shown on this visit, or null.
 *
 * The server is asked only when there is something to ask: once for a stamp, and then not again
 * until this browser's own arithmetic says a milestone has been reached. Its answer is final --
 * it knows whether the gift has been used, and whether Stripe can deliver it today.
 */
export async function milestoneToShow() {
  if (!WHEEL_ON || !CLAIMS_ON) return null;
  const { stamp, seen } = read();
  const today = dayOf(Date.now());
  const first = stampDay(stamp);
  if (first && !dueMilestone(first, today, seen)) return null;
  if (!save({})) return null;

  let answer;
  try {
    answer = await post("/api/wheel", first ? { stamp } : { visitor: visitorOnArrival, since: oldestLocalDay() });
  } catch {
    return null;
  }
  const { on, stamp: signed, milestone, ready, used } = answer.body;
  if (!on || !stampDay(signed)) return null;
  save({ stamp: signed });
  const due = dueMilestone(stampDay(signed), today, seen);
  if (!due || due.id !== milestone) return null;
  if (used) {
    markSeen(due, null);
    return null;
  }
  return ready ? due : null;
}

function markSeen(milestone, gift) {
  const today = dayOf(Date.now());
  const seen = { ...read().seen };
  // The earlier ones too: somebody first seen at three months is not owed a wheel for three weeks.
  for (const entry of MILESTONES) {
    seen[entry.id] ||= today;
    if (entry.id === milestone.id) break;
  }
  save({ seen, gift });
}

/** Has this milestone had its showing already? Asked again just before the popup opens, because a
 *  second tab may have shown it while this one was waiting for a quiet moment. */
export function alreadyShown(milestone) {
  return Boolean(read().seen?.[milestone.id]);
}

/** The wheel is on screen: this milestone has had its one showing, and a spin is waiting. A
 *  discount still unused from an earlier milestone is kept until the new spins replace it. */
export function wheelShown(milestone) {
  markSeen(milestone, read().gift || 0);
}

/** Keep what a spin gave. Written when the wheel starts turning, not when it stops, so closing
 *  the tab half way through costs nobody their result. The better discount always stays. */
export function recordSpin(number) {
  save({ gift: Math.max(Number(read().gift) || 0, SPINS[number]) });
}

/**
 * What is waiting in this browser: null, or `{ off, milestone }` with `off` 0 for a free spin
 * that has not been taken.
 */
export function waitingGift() {
  if (!CLAIMS_ON) return null;
  const { stamp, seen, gift } = read();
  if (!stamp || typeof gift !== "number") return null;
  const off = DISCOUNTS.includes(gift) ? gift : 0;
  if (!off && !WHEEL_ON) return null;
  const milestone = MILESTONES.filter((entry) => seen?.[entry.id]).pop();
  return milestone ? { off, milestone } : null;
}

export function forgetGift() {
  save({ gift: null });
}

const REASONS = {
  used: "This discount is already on a plan, so it cannot be used a second time.",
  off: "This offer has ended.",
  "too-many": "This discount has opened too many checkouts. Tell us on Discord and we will sort it out.",
};
const TRY_AGAIN = "The checkout could not be opened. Your discount is still saved, so please try again in a moment.";

/**
 * A checkout with the discount on it, as an address to send the browser to.
 *
 * Throws an Error whose message can be shown as it is. `gone` on it means the discount no longer
 * exists, and it has been forgotten here as well.
 */
export async function claimGift({ plan, off, from }) {
  let answer = null;
  try {
    answer = await post("/api/wheel/claim", { stamp: read().stamp, plan, off, from, campaign: arrivedCampaign() });
  } catch {
    // No network: the sentence below is the right one for that too.
  }
  if (answer?.status === 200 && answer.body.url) return String(answer.body.url);
  const code = String(answer?.body?.error || "");
  const error = new Error(REASONS[code] || TRY_AGAIN);
  error.gone = code === "used" || code === "off";
  if (error.gone) forgetGift();
  throw error;
}
