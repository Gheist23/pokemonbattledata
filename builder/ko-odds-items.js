// V571: a defender's Focus Sash, Sturdy, Sitrus Berry and Leftovers count in the KO odds.
//
// The port of the app's `ko_odds_items_v571.py`, function for function. Read that file and
// `RELEASE_V571_KO_ODDS_ITEMS.md` (pct_tool94) for the measurements; what follows is what a
// reader of THIS file needs.
//
// THE DEFECT. Every "N-hit KO, chance P" in a threat row is `chanceForHits` in team-eval.js (the
// app's `_v175_chance_for_hits`): the rolls of each hit added up, misses at the move's accuracy,
// a resist berry on the first hit, against the defender's HP. Nothing else about the defender
// counted, although the damage engine already marks three of the four things below on every
// result (`focus_sash_active` / `sturdy_active` for one hit that would KO from full HP,
// `sitrus_berry_active` with `sitrus_heal`). So the meta's 91%-Focus-Sash Excadrill was listed as
// OHKO'd, and a Sitrus Berry holder was "Guaranteed 2HKO" by two 55% hits it survives.
//
// THE FIX. With none of the four in play the odds are the base's, to the bit. With any of them,
// the chance is worked out hit by hit over the HP that is left, in game order (`chanceCurve`):
//
//   1. Focus Sash / Sturdy: a hit that would KO from full HP leaves the defender at 1 HP. That is
//      the first hit that LANDS, not the first attack: after a miss the defender is still at full
//      HP and still holds the Sash. The Sash is used up; Sturdy is not. The engine flags only
//      single-hit moves, so a multi-hit move still breaks a Sash.
//   2. Sitrus Berry: once, the first time a hit leaves the defender at half its HP or less.
//   3. Leftovers: 1/16 at the end of every turn the defender survives -- between hits, never
//      after the last one. The engine did not flag Leftovers, so `flagLeftovers` marks it on the
//      result the way the engine marks Sitrus (TeamEvaluator.calculate calls it). The damage
//      itself is not touched.
//
// Accuracy and the first-hit resist berry are applied exactly as the base applies them.
//
// THE LABEL. The row's words come from V523's two-part line (`koLineFromRolls`), which reads the
// BASE odds -- in the app, because V523 captured `_v175_chance_for_hits` before this rule was
// installed. So the line is rebuilt from these odds (`itemLabel`) and says which item or Ability
// changed it: "Focus Sash prevents the one-hit KO · Guaranteed 2HKO", "... · Sitrus Berry heals
// once". A defence is named only when taking it away changes the line.
//
// THE LABEL IS READ, by code and on screen, so two more things keep it true:
//   * the endure clause names no KO stage (`ENDURE_TEXT`), because Suggestions reads hits back
//     off a row's label (`hitsFromLabel`, team-suggest.js) and answers 1 for "OHKO" anywhere;
//   * `displayResultCopy` (team-payload.js), which writes "Guaranteed OHKO" over any hit whose
//     lowest roll is 100% or more, hands an endure label back as it is (`isEndureLabel`).
// Both follow the app's own fix to V571 (`ENDURE_TEXT`, `install_display_copy`).
//
// WHAT IT DOES NOT REACH: the Speed score. Its setter knock-outs (v42, V565) keep the base's
// odds -- V565 counts two OHKO-capable members as removing a Room setter, and with a Sash that is
// exactly right, because the first hit breaks it. So `TeamSpeed.control` runs inside
// `TeamEvaluator.rawOdds`, and the evaluator's `attackCache` keys say which odds a result was
// computed with (`TeamEvaluator.oddsTag`). The threat list runs first and fills that cache; in
// the app, the Speed score read those item-aware results back from inside its scope and lost 3.8
// points before the keys were tagged.
//
// NOT REACHED either: the deep Optimize (optimize-objective.js `koLabel` builds its own result,
// with no flags on it) and the Team Builder's quick analysis (analysis.js, the app's V253).
//
// THE GATE. `koOddsItemsRule` on the evaluator: absent means production (on), 0 / false / "off"
// means off. The app stamps it as `rules.ko_odds_items`; a recording made before it carries no
// stamp and replays with it off.

import { compact } from "./engine.js";

/** The rule version; the app stamps it as `rules.ko_odds_items`. */
export const KO_ODDS_ITEMS = 1;

/** The recording key the stamp is filed under. */
export const KO_ODDS_ITEMS_STAMP = "ko_odds_items";

/** What the odds did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { item_aware: 0, base: 0, raw_scope: 0, labels: 0 };

export function resetCounts() {
  for (const k of Object.keys(COUNTS)) COUNTS[k] = 0;
}

/** `koOddsItemsRule` as a version: absent means production (on), 0/false/"off" means off. */
export function koOddsItemsOption(value) {
  if (value === undefined || value === null) return KO_ODDS_ITEMS;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return KO_ODDS_ITEMS;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Whether the rule is on for this evaluator (scope aside: see `TeamEvaluator.itemOddsActive`). */
export function koOddsItemsOn(ev) {
  return Boolean(koOddsItemsOption(ev?.koOddsItemsRule));
}

/** Python's `int(x)` over what a result may hold, NaN when it cannot be read. */
function int(value) {
  return Math.trunc(Number(value));
}

const clamp01 = (value) => Math.max(0, Math.min(1, value));

/**
 * What the defender brings to the odds, read off the result. Empty when nothing applies.
 * `endure` is "sturdy" or "focus sash"; `sitrus` and `leftovers` are the heals in HP.
 */
export function defences(result) {
  const r = result || {};
  let maxHp = int(r.max_hp || r.current_hp || 0);
  if (!Number.isFinite(maxHp)) maxHp = 0;
  const out = {};
  if (maxHp <= 0) return out;
  if (r.sturdy_active) out.endure = "sturdy";
  else if (r.focus_sash_active) out.endure = "focus sash";
  if (r.sitrus_berry_active) {
    const heal = int(r.sitrus_heal || Math.floor(maxHp / 4));
    out.sitrus = Math.max(1, Number.isFinite(heal) ? heal : Math.floor(maxHp / 4));
  }
  if (r.leftovers_active || compact(r.defender_item || "") === "leftovers") {
    const heal = int(r.leftovers_heal || Math.floor(maxHp / 16));
    out.leftovers = Math.max(1, Number.isFinite(heal) ? heal : Math.floor(maxHp / 16));
  }
  if (Object.keys(out).length) out.max_hp = maxHp;
  return out;
}

/** A state of the walk as one number: HP left, then the Sitrus and the Sash still held. */
const encode = (left, berry, sash) => left * 4 + (berry ? 2 : 0) + (sash ? 1 : 0);

/**
 * The chance the defender is down within 1, 2, ... `hits` hits, from ONE pass.
 *
 * Entry h-1 is exactly `chanceWithDefences(result, h, ...)`: a heal after hit h only reaches the
 * hits after it, so walking to `hits` once gives every shorter answer too. The walk visits the
 * states, and each hit's outcomes (its rolls in order, then the miss), in the app's own order, so
 * the sums are the app's to the bit.
 */
export function chanceCurve(result, hits, accuracyFactor, rollsForHit, found) {
  const r = result || {};
  const hp = int(r.current_hp || r.max_hp || 0);
  const n = Math.max(1, int(hits || 1));
  const accRaw = accuracyFactor === undefined || accuracyFactor === null ? 1.0 : Number(accuracyFactor);
  if (!Number.isFinite(hp) || !Number.isFinite(n) || !Number.isFinite(accRaw)) return [0];
  const acc = Math.max(0, Math.min(1, accRaw));
  const maxHp = int(found?.max_hp || hp) || hp;
  if (hp <= 0) return new Array(n).fill(0);
  const endure = String(found?.endure || "");
  const sturdy = endure === "sturdy";
  const sitrus = int(found?.sitrus || 0) || 0;
  const leftovers = int(found?.leftovers || 0) || 0;
  const half = Math.floor(maxHp / 2);

  let states = new Map([[encode(hp, sitrus > 0, endure === "focus sash"), 1.0]]);
  let down = 0.0;
  const curve = [];
  for (let index = 0; index < n; index += 1) {
    const rolls = (rollsForHit(r, index) || []).map((roll) => Math.trunc(Number(roll)));
    if (!rolls.length) {
      // No rolls for this hit: what was down stays down, nothing more goes down.
      const value = clamp01(down);
      for (let rest = index; rest < n; rest += 1) curve.push(value);
      return curve;
    }
    const perRoll = acc / rolls.length;
    const outcomes = rolls.map((roll) => [roll, perRoll]);
    if (acc < 0.999999) outcomes.push([0, 1.0 - acc]);
    const next = new Map();
    for (const [state, weight] of states) {
      const left = Math.floor(state / 4);
      const berry = (state & 2) !== 0;
      const sash = (state & 1) !== 0;
      for (const [damage, chance] of outcomes) {
        if (chance <= 0) continue;
        let taken = damage;
        let sashAfter = sash;
        // From full HP only, and a miss (0) never reaches it.
        if (taken >= left && left >= maxHp && (sturdy || sash)) {
          taken = left - 1;
          sashAfter = sash && sturdy; // Sturdy acts first and the Sash stays
        }
        let remaining = left - taken;
        if (remaining <= 0) {
          down += weight * chance;
          continue;
        }
        let holds = berry;
        if (holds && remaining <= half) {
          remaining = Math.min(maxHp, remaining + sitrus);
          holds = false;
        }
        if (leftovers && index < n - 1) remaining = Math.min(maxHp, remaining + leftovers);
        const k = encode(remaining, holds, sashAfter);
        next.set(k, (next.get(k) || 0) + weight * chance);
      }
    }
    states = next;
    curve.push(clamp01(down));
  }
  return curve;
}

/** The chance the defender is down within `hits` hits, with its item or Ability in play. */
export function chanceWithDefences(result, hits, accuracyFactor, rollsForHit, found) {
  const n = Math.max(1, int(hits || 1));
  if (!Number.isFinite(n)) return 0;
  const curve = chanceCurve(result, n, accuracyFactor, rollsForHit, found);
  return curve.length >= n ? curve[n - 1] : 0;
}

/**
 * The flag the engine does not set: a Leftovers holder, on the result, the way the engine marks a
 * Sitrus Berry one (`_calcV290`). The app adds it on `DamageCalculatorEngine.calculate`; here it is
 * added by `TeamEvaluator.calculate`, which every result the odds read comes through.
 */
export function flagLeftovers(result, defender, engine) {
  if (!result || typeof result !== "object") return result;
  try {
    if (compact(defender?.item || "") === "leftovers") {
      const maximum = Math.max(1, (int(result.max_hp || 0) || 0) || (int(engine?.finalStats?.(defender)?.hp ?? 1) || 0));
      result.leftovers_active = true;
      result.leftovers_heal = Math.max(1, Math.floor(maximum / 16));
    }
  } catch {
    // as in the app: a result that cannot be marked is left as it was
  }
  return result;
}

/**
 * What the label says changed it.
 *
 * The endure clause names NO KO stage, because a threat-row label is read back: Suggestions' gap
 * check takes the hits off it (`hitsFromLabel`, team-suggest.js, the app's `hits_from_label`),
 * and that answers 1 for "OHKO" anywhere in the text. The first wording, the Matchup Overview's
 * "Focus Sash prevents the OHKO", read back as one hit on every cell it labelled -- in the app,
 * 53 of 53 on six teams. "one-hit KO" means the same to a reader and is no KO stage to a parser.
 */
export const ENDURE_TEXT = Object.freeze({
  "focus sash": "Focus Sash prevents the one-hit KO",
  sturdy: "Sturdy prevents the one-hit KO",
});

/** A label this rule rebuilt because a Focus Sash or Sturdy holds: the app's `is_endure_label`. */
export function isEndureLabel(label) {
  const text = String(label ?? "");
  return Object.values(ENDURE_TEXT).some((clause) => text.startsWith(clause));
}
export const HEAL_TEXT = Object.freeze({
  sitrus: "Sitrus Berry heals once",
  leftovers: "Leftovers heals each turn",
});
/** V523's separator. */
export const SEPARATOR = "  ·  ";
/** The key a relabelled summary carries, naming what changed it. */
export const LABEL_KEY = "ko_odds_items_v571";

/**
 * V523's two-part line from these odds, and which of the four changed it: `[text, reasons]`.
 *
 * A defence is named only when taking it away changes the line, so a Leftovers holder hit by a
 * clean OHKO says nothing about Leftovers. If none changes it alone but all of them together do,
 * all are named. `current` is the label already on the row: when these odds give the same line,
 * nothing is named and nothing more is computed.
 */
export function itemLabel(result, found, rollsForHit, lineFromChance, { maxHits = 4, current = null } = {}) {
  const line = (subset) => {
    const curve = chanceCurve(result, Math.max(1, int(maxHits) || 1), 1.0, rollsForHit, subset);
    const chance = (hits) => (hits > 0 && hits <= curve.length ? curve[hits - 1] : chanceWithDefences(result, hits, 1.0, rollsForHit, subset));
    return lineFromChance(chance);
  };
  const full = line(found);
  const present = ["endure", "sitrus", "leftovers"].filter((k) => found[k]);
  if (!full || !present.length || (current !== null && current !== undefined && full === current)) return [full, []];
  if (line({ max_hp: found.max_hp }) === full) return [full, []];
  const without = (key) => Object.fromEntries(Object.entries(found).filter(([k]) => k !== key));
  let matters = present.filter((k) => line(without(k)) !== full);
  if (!matters.length) matters = present;
  const parts = [];
  if (matters.includes("endure")) parts.push(ENDURE_TEXT[String(found.endure)] || ENDURE_TEXT["focus sash"]);
  parts.push(full);
  for (const k of ["sitrus", "leftovers"]) if (matters.includes(k)) parts.push(HEAL_TEXT[k]);
  const reasons = matters.map((k) => (k === "endure" ? String(found.endure) : k));
  return [parts.join(SEPARATOR), reasons];
}
