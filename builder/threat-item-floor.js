// V568: a threat is not priced on an item or move the usage floor already ruled out.
//
// The port of the app's `threat_item_floor_v568.py`, function for function. Read that file for
// the whole story; what follows is what a reader of THIS file needs.
//
// THE DEFECT. V549 floors the meta entry a threat is built from (`metaEntries` in team-eval.js):
// `top_items` and `moves` keep only what at least `threat_usage_floor` per cent (5 by default) of
// the Pokemon's ladder entries carry. Then `variantsForMon` pads both lists back up --
// `commonItems` to `calc_item_limit` (3), `commonMoves` to `calc_move_limit` (6) -- straight out of
// `usagePairs`, which is NOT floored. So every item the floor removed came back as a variant of
// its own, and the threat row kept whichever variant was worst for us.
//
// Measured in the app on the owner's team (TEAM_EVALUATION_AUDIT_2026-12-01.md, section 2.1): the
// #1 threat, score 92.1, was Mega Excadrill holding Excadrite -- 1.1% of Excadrill, under a row
// header that said `top_items: ["Focus Sash"]`. Over the real Top 30, 31 sub-floor variants across
// 20 threats were being priced. This file pads the same way, so the two engines agreed on the
// wrong answer until the app fixed it.
//
// THE FIX, at the one seam every threat-pricing path calls: `TeamEvaluator.threatVariants` (the
// app's `_v40_threat_variants_with_two_spreads`). The Team Evaluation threat rows call it, and so
// does `TeamSuggestions.threatVariantsForSuggestion` -- which is also what Optimize's board
// (`team-optimize.js`, `optimize-objective.js`) reads. What it returns is held to the floor the
// meta entry was already held to:
//
//   * a variant whose item the padding added is DROPPED when that item's usage is under the
//     floor. "Added" means it is neither one of the threat's own (floored) items nor the item its
//     common set holds;
//   * a padded move under the floor is TAKEN OFF every variant. The threat's own moves and its
//     common set's moves are never touched;
//   * a name whose usage cannot be read is kept, because it cannot be shown to be under the floor;
//   * nothing is ever emptied: a cut that would leave no variant returns what the builder gave,
//     and a variant that would be left with no move keeps the moves it had.
//
// NOT inside `commonItems` / `commonMoves`. Those also fill Optimize's move pool
// (team-optimize.js), Suggestions' candidate variants and move pools (team-suggest.js) and V565's
// Speed measurement (team-speed.js), and none of that is threat pricing.
//
// NO ROUNDING. This compares a usage share against the floor and picks list elements; it computes
// no number of its own, so no Python-vs-JS rounding can arise here.
//
// THE GATE. `threatItemFloorRule`, the same shape as every evaluator rule: absent means production
// (on), an explicit 0 / false / "off" means off. A floor of 0 (`threat_usage_floor: 0`) is off too,
// because there is nothing to hold the variants to. The app stamps the rule as
// `rules.threat_item_floor`; a recording made before it carries no stamp and replays with it off.

import { compact } from "./engine.js";

/** The rule version; the app stamps it as `rules.threat_item_floor`. */
export const THREAT_ITEM_FLOOR = 1;

/** The recording key the stamp is filed under. */
export const THREAT_ITEM_FLOOR_STAMP = "threat_item_floor";

/** How many usage rows to read per Pokemon. Battle data holds ten per category; more is harmless. */
export const USAGE_ROWS = 60;

/** What the rule did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { calls: 0, variants_dropped: 0, moves_dropped: 0 };

export function resetCounts() {
  COUNTS.calls = 0;
  COUNTS.variants_dropped = 0;
  COUNTS.moves_dropped = 0;
}

/** `threatItemFloorRule` as a flag: absent means production (on), 0/false/"off" means off. */
export function threatItemFloorOption(value) {
  if (value === undefined || value === null) return THREAT_ITEM_FLOOR;
  if (value === false) return 0;
  if (value === true) return THREAT_ITEM_FLOOR;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  // A version number: anything above 0 is on (the app's `active_version` reads it the same way).
  const n = Number(text);
  if (Number.isFinite(n)) return n > 0 ? THREAT_ITEM_FLOOR : 0;
  return THREAT_ITEM_FLOOR;
}

/** Whether the rule is on for this evaluator. */
export function threatItemFloorOn(ev) {
  return Boolean(threatItemFloorOption(ev?.threatItemFloorRule));
}

/** A usage share as a number: 4.6, "4.6%", "4.6" -> 4.6; anything unreadable -> null. */
export function percent(value) {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  const text = String(value ?? "").trim().replace(/%/g, "");
  if (!text) return null;
  const n = Number(text);
  return Number.isNaN(n) ? null : n;
}

/** `usagePairs` rows as Map(compact name -> share). Unreadable shares are left out; first wins. */
export function usageMap(pairs) {
  const out = new Map();
  for (const pair of pairs || []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const share = percent(pair[1]);
    const k = compact(pair[0]);
    if (k && share !== null && !out.has(k)) out.set(k, share);
  }
  return out;
}

/** Whether `name` is SHOWN to be under the floor. Unknown usage is not under it. */
export function underFloor(name, usage, floor) {
  const share = usage.get(compact(name));
  return share !== undefined && share < Number(floor);
}

/**
 * The builder's variants held to the floor. Pure: no evaluator, no data.
 *
 * `ownItems` / `ownMoves` are what the caller passed in plus what the common set holds. They are
 * floored upstream (V549) or are the threat's own set, and are never dropped.
 * @returns {{variants: object[], report: {variants_dropped: number, moves_dropped: number}}}
 */
export function floorVariants(variants, floor, { ownItems = [], ownMoves = [], itemUsage = new Map(), moveUsage = new Map() } = {}) {
  const report = { variants_dropped: 0, moves_dropped: 0 };
  const list = [...(variants || [])];
  if (!(Number(floor) > 0) || !list.length) return { variants: list, report };
  const keepItems = new Set((ownItems || []).map(compact).filter(Boolean));
  const keepMoves = new Set((ownMoves || []).map(compact).filter(Boolean));

  const kept = [];
  for (let variant of list) {
    const item = variant?.item ?? "";
    if (compact(item) && !keepItems.has(compact(item)) && underFloor(item, itemUsage, floor)) {
      report.variants_dropped += 1;
      continue;
    }
    const moves = [...(variant?.moves || [])];
    const trimmed = moves.filter((move) => keepMoves.has(compact(move)) || !underFloor(move, moveUsage, floor));
    if (trimmed.length && trimmed.length !== moves.length) {
      variant = { ...variant, moves: trimmed };
      report.moves_dropped += moves.length - trimmed.length;
    }
    kept.push(variant);
  }
  if (!kept.length) return { variants: list, report: { variants_dropped: 0, moves_dropped: 0 } };
  return { variants: kept, report };
}

/**
 * The live seam: what `TeamEvaluator.threatVariants` returns, held to the floor. `base`,
 * `topItems` and `threatMoves` are the builder's own arguments (the app's `base_threat`,
 * `top_items`, `threat_moves`); `variants` is what the builder answered with them.
 */
export function floorThreatVariants(ev, base, topItems, threatMoves, variants) {
  if (!threatItemFloorOn(ev)) return variants;
  const floor = Number(ev?.settings?.threat_usage_floor) || 0;
  if (floor <= 0) return variants;
  let out;
  try {
    const species = String(base?.pokemon_name || "");
    const usage = (category) => {
      if (!species || typeof ev.usagePairs !== "function") return [];
      try {
        return ev.usagePairs(species, category, USAGE_ROWS) || [];
      } catch {
        return [];
      }
    };
    out = floorVariants(variants, floor, {
      ownItems: [...(topItems || []), base?.item ?? ""],
      ownMoves: [...(threatMoves || []), ...(base?.moves || [])],
      itemUsage: usageMap(usage("held_item")),
      moveUsage: usageMap(usage("move")),
    });
  } catch {
    return variants;
  }
  COUNTS.calls += 1;
  COUNTS.variants_dropped += out.report.variants_dropped;
  COUNTS.moves_dropped += out.report.moves_dropped;
  return out.variants;
}
