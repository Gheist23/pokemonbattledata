// POST /api/wheel/claim   {stamp, off, plan, campaign?, from?}  -> {url}
//
// Turns a result on the wheel into a Stripe checkout with the discount already on it. The
// browser is sent to `url`; Stripe takes the payment and the existing webhook mints the key.
//
// WHAT IS CHECKED AND WHAT IS NOT. The stamp must be signed by this server and old enough for a
// milestone, and a gift that is already on a plan is refused. WHICH result was spun is taken
// from the browser, because it changes nothing: everybody who has a spin has both of them, so
// 75% is never more than what the same person gets by pressing the button twice.
//
// Errors are a word and a status; builder/wheel-gift.js turns them into sentences.
//
//   bad-request 400   not a plan or a discount that exists
//   not-yet     403   no valid stamp, or not here long enough
//   used        409   this gift is already on a plan
//   off         410   switched off in builder/milestones.js
//   too-many    429   MAX_CHECKOUTS opened for one gift
//   stripe      502   Stripe did not answer, or no longer sells what the wheel promises
//   unavailable 503   the project is missing a binding or a secret

import { CLAIMS_ON, DISCOUNTS, PLANS, dayOf, reachedMilestone } from "../../../builder/milestones.js";
import { MAX_CHECKOUTS, json, openCheckout, readBody, readClaim, readStamp } from "./_lib.js";

/** The campaign that brought this buyer, cleaned like every other label that ends up in the
 *  licence record (functions/api/campaign/[code].js). */
function cleanCampaign(raw) {
  const code = String(raw || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  return code.length >= 2 && code.length <= 32 ? code : "";
}

export async function onRequestPost({ request, env }) {
  if (!CLAIMS_ON) return json({ error: "off" }, 410);
  if (!env?.LICENSE_PRIVATE_KEY || !env.STRIPE_SECRET_KEY || !env.SHARES) return json({ error: "unavailable" }, 503);

  const body = await readBody(request);
  const off = Number(body.off);
  const plan = String(body.plan || "");
  if (!DISCOUNTS.includes(off) || !Object.hasOwn(PLANS, plan)) return json({ error: "bad-request" }, 400);

  const stamp = await readStamp(env, body.stamp);
  const milestone = stamp && reachedMilestone(stamp.first, dayOf(Date.now()));
  if (!milestone) return json({ error: "not-yet" }, 403);

  try {
    const previous = await readClaim(env, stamp, milestone);
    if (previous?.status === "complete") return json({ error: "used" }, 409);
    // The same choice again, after the back button for instance: the same checkout.
    if (previous?.status === "open" && previous.url && previous.plan === plan && previous.off === off) {
      return json({ url: previous.url });
    }
    if ((previous?.count || 0) >= MAX_CHECKOUTS) return json({ error: "too-many" }, 429);
    const url = await openCheckout(env, {
      stamp, milestone, plan, off, previous,
      campaign: cleanCampaign(body.campaign),
      from: body.from === "plans" ? "plans" : "builder",
    });
    return json({ url });
  } catch (error) {
    console.error("wheel: claim failed:", error?.message || error);
    return json({ error: "stripe" }, 502);
  }
}
