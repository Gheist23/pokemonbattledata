// V576: a Toxic Orb poisons its holder, so Toxic Boost and Facade are not inert.
//
// THE DEFECT, measured on Giuseppe's M-D video team 4 (Latias / Mega Heatran / Greninja-Bond /
// Rillaboom / Garchomp / Zangoose @ Toxic Orb):
//
//     Offense  44.35 (11th percentile of the library)  ->  50.48 (45th)
//     Speed    60.95 (37th)                            ->  68.51 (65th)
//
// Nothing else about the team changed. `engine.js` implements both halves of that set --
// Toxic Boost at x2 (`engine.js:1780`, Champions doubles the main games' x1.5) and Facade's
// x2 while statused (`engine.js:1487`) -- and both read `attacker.status`. `teamMon` and
// `commonMon` build every Pokemon Team Evaluation scores, and neither ever wrote that field:
// `makeMon` defaults it to "". So the holder was scored healthy, Toxic Boost never multiplied,
// and Facade was priced at its base 70 power. Zangoose was a 115-Attack Pokemon holding a dead
// item, and the Offense axis said so.
//
// Before this file, "Toxic Orb" and "Flame Orb" appeared in NO file of this repo, and in the
// Companion only in `tests/test_md_roster_v574.py`'s list of the items Regulation M-D added.
//
// WHY APPLYING IT IS THE RULE AND NOT A FLATTERING GUESS. The codebase's own test for a
// conditional set, V556/V558, is whether the team can turn the condition on: Swift Swim needs
// a rain setter, Unburden needs the item gone. An orb needs NOBODY. It statuses the Pokemon
// holding it, by itself, in every game, whatever the opponent brings and whoever its partner
// is. That makes the status a property of the SET, like its Nature, not a battle state to
// guess at -- which is why it belongs in the two functions that build a Pokemon out of a set
// rather than in a scenario axis. The Companion reaches the same verdict from the other side:
// `part_022.py:2246` answers "Requires poison" when a Toxic Boost holder has no status, and
// `part_039.py:397` offers "Toxic Boost inactive / active" as a manual axis. Both are about a
// Pokemon whose status is UNKNOWN. For an orb holder it is not unknown.
//
// WHAT IT IS NOT. Not a buff: the status is applied whole, with its cost. A Flame Orb on a
// physical attacker without Guts loses it half its Attack (`engine.js:2405`) and this rule
// hands it that, because that is what a Flame Orb does. `tests/run-status-items.mjs` asserts
// the loss, not just the gain -- a rule that could only ever raise a score would be a thumb on
// the scale. Nor does it model the turn of delay (an orb statuses its holder at the end of the
// turn it is first held) or the residual damage; the four scores are steady-state measures of
// a set, and a set that will be poisoned from turn two onwards is better described poisoned
// than healthy.
//
// THE CALCULATOR IS LEFT ALONE. `calc-model.js` has a status selector the reader sets, and the
// app's has the same dropdown; a panel whose whole point is "tell me this matchup" should not
// have its field written under it. This rule is for the mons the SCORES are measured on.
//
// THE FLAG. `statusItemRule` on the evaluator: absent means production (on), 0 means off. Every
// recorded app vector predates the rule, so the replay suites pass 0 and keep replaying the
// world they were recorded in. The app stamps it as `rules.status_items` once it has the rule;
// until then an app recording simply carries no stamp, which reads as off.

/** The rule version; the app stamps it as `rules.status_items`. */
export const STATUS_ITEMS = 1;

/** The recording key the stamp is filed under. */
export const STATUS_ITEMS_STAMP = "status_items";

/**
 * The items that status their own holder, and what they inflict.
 *
 * Toxic Orb badly poisons rather than poisons: both satisfy Toxic Boost and Facade identically
 * (`engine.js:1487`, `engine.js:1780`), so the choice shows up only in a reader's hover, and
 * "Badly Poisoned" is what the item does. The two orbs are the whole list -- every other
 * "...Orb" in `app-data.json`'s 211 items is Life Orb (recoil) or Adrenaline Orb (a Speed
 * reaction to Intimidate), and neither inflicts anything.
 */
export const ITEM_STATUS = Object.freeze({
  "toxic orb": "Badly Poisoned",
  "flame orb": "Burned",
});

/** What the rule did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { team: 0, threat: 0, variants: 0, cleared: 0 };

export function resetCounts() {
  for (const k of Object.keys(COUNTS)) COUNTS[k] = 0;
}

/** `statusItemRule` as a version: absent means production (on), 0/false/"off" means off. */
export function statusItemsOption(value) {
  if (value === undefined || value === null) return STATUS_ITEMS;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return STATUS_ITEMS;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Whether the rule is on for this evaluator. */
export function statusItemsOn(ev) {
  return Boolean(statusItemsOption(ev?.statusItemRule));
}

/** An item name as `ITEM_STATUS` keys it: lower case, one space between words. */
const itemKey = (item) => String(item ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The status an item inflicts on its own holder, "" when it inflicts none. */
export function statusForItem(item) {
  return ITEM_STATUS[itemKey(item)] || "";
}

/**
 * The status a mon holding `item` should carry, given what it carries already.
 *
 * An explicit status always wins -- a caller that has already decided (the Solver's board, a
 * recorded vector, a reader's dropdown) is never overwritten. The item's status is written only
 * over an empty field, and an EMPTY answer for an item that inflicts nothing is what clears the
 * field on a variant that swapped the orb away (see `TeamEvaluator.variantsForMon`).
 */
export function statusFor(item, current = "", on = true) {
  const held = String(current ?? "").trim();
  if (!on) return held;
  if (held) return held;
  return statusForItem(item);
}

/**
 * The status a VARIANT should carry once the base mon's item is swapped for `item`.
 *
 * `variantsForMon` tries a Pokemon's other common items, and the variant used to inherit
 * `mon.status` whatever item it ended up holding -- which under this rule would price a Choice
 * Band Zangoose as a poisoned one, the orb's boost without the orb. So the variant's own item
 * decides. A status the base carries that is NOT what the base's item inflicts was put there by
 * a caller (a board, a recorded vector, a reader) and is carried over untouched.
 *
 * With the rule off this returns exactly what `mon.status || ""` returned before it existed, so
 * a recording of a Pokemon that really was poisoned replays poisoned.
 */
export function variantStatus(item, baseItem, baseStatus = "", on = true) {
  const held = String(baseStatus ?? "").trim();
  if (!on) return held;
  if (held && held !== statusForItem(baseItem)) return held;
  return statusForItem(item);
}

/**
 * Write the item's status onto a mon, in place, and return it.
 * @param {object} mon  a `makeMon` result
 * @param {boolean} on  the rule
 * @param {"team"|"threat"|"variants"} side  which counter to tick
 */
export function applyStatusItem(mon, on = true, side = "team") {
  if (!mon || !on) return mon;
  const status = statusFor(mon.item, mon.status, true);
  if (status && status !== String(mon.status ?? "").trim()) {
    mon.status = status;
    if (side in COUNTS) COUNTS[side] += 1;
  }
  return mon;
}

/** The sentence a panel can show beside an orb holder. "" when the item inflicts none. */
export function statusNote(item) {
  const status = statusForItem(item);
  if (!status) return "";
  return `${String(item).trim()} ${status === "Burned" ? "burns" : "badly poisons"} its holder, so it is scored ${status.toLowerCase()}.`;
}
