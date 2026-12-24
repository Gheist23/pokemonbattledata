// POST /api/wheel   {stamp?, visitor?, since?}
//   -> {on, stamp, first, milestone, ready, used}
//
// Asked twice in a browser's life with this feature, not on every visit: once to be given a
// stamp, and again when the browser's own arithmetic says a milestone has been reached. The
// answer to the second is what decides whether the wheel may be shown.
//
//   stamp      the signed start date, unchanged when a good one was sent
//   first      the day in it
//   milestone  the highest milestone reached today, or ""
//   ready      true only when Stripe can deliver every result on the wheel right now
//   used       true when this milestone's gift is already on a plan
//
// NOTHING IS WRITTEN HERE. A stamp is signed and handed out, never stored, so calling this a
// thousand times costs nothing and leaves nothing behind.

import { CLAIMS_ON, WHEEL_ON, dayOf, reachedMilestone } from "../../../builder/milestones.js";
import { firstDay, json, mintStamp, offerReady, readBody, readClaim, readStamp } from "./_lib.js";

export async function onRequestPost({ request, env }) {
  if (!WHEEL_ON) return json({ on: false });
  if (!env?.LICENSE_PRIVATE_KEY) return json({ error: "unavailable" }, 503);

  const body = await readBody(request);
  const today = dayOf(Date.now());
  const stamp = await readStamp(env, body.stamp)
    || await mintStamp(env, await firstDay(env, body, today));

  const milestone = reachedMilestone(stamp.first, today);
  let ready = false;
  let used = false;
  if (milestone && CLAIMS_ON && env.SHARES && env.STRIPE_SECRET_KEY) {
    try {
      used = (await readClaim(env, stamp, milestone))?.status === "complete";
      ready = !used && await offerReady(env);
    } catch (error) {
      // Not today. The browser keeps its stamp and asks again on a later visit; what it must
      // not do is show a wheel whose discount cannot be handed over.
      console.error("wheel: offer not ready:", error?.message || error);
    }
  }
  return json({ on: true, stamp: stamp.text, first: stamp.first, milestone: milestone?.id || "", ready, used });
}
