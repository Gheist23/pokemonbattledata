// V570: a weakness two partners share is one fact, so Synergy charges it once.
//
// The port of the app's `shared_weakness_once_v570.py`. Read it and
// `RELEASE_V570_SHARED_WEAKNESS_ONCE.md` (pct_tool94) for the measurements.
//
// THE DEFECT. `TeamSynergy.pair` (the app's `_v252_pair_synergy`) walks a pair in both
// directions, (a, b) then (b, a), and each direction records
//
//     "{source} and {partner} share {types} pressure"   impact min(12, 3 + 2 * types)
//
// A shared weakness is symmetric, so both directions find the same types. Conflicts are
// de-duplicated by TITLE, and the title names the two Pokemon in order, so the mirror passed the
// check and the same weakness was charged twice. On the owner's sun team the weakest pair, Mega
// Charizard Y + Milotic, carried "Charizard-Mega-Y and Milotic share Electric pressure" (-5) and
// "Milotic and Charizard-Mega-Y share Electric pressure" (-5).
//
// THE FIX. Drop a shared-weakness conflict whose exact mirror is already recorded: the same two
// names the other way round, and the same types. If the two directions ever disagree on the types
// (an Ability one side reads and the other does not), both stay, because they are not the same
// fact. It runs where the app's runs: on V252's sorted list, before V402 adds its field rows and
// before V465 scores the pair -- and V465 recomputes the score, the conflict count and the
// cautions from the list it is handed, so no formula is copied here.
//
// THE GATE. `sharedWeaknessOnceRule` on the evaluator: absent means production (on), 0 / false /
// "off" means off. The app stamps it as `rules.shared_weakness_once`; a recording made before it
// carries no stamp and replays with the double charge.

/** The rule version; the app stamps it as `rules.shared_weakness_once`. */
export const SHARED_WEAKNESS_ONCE = 1;

/** The recording key the stamp is filed under. */
export const SHARED_WEAKNESS_ONCE_STAMP = "shared_weakness_once";

/** What the rule did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { pairs: 0, dropped: 0 };

export function resetCounts() {
  for (const k of Object.keys(COUNTS)) COUNTS[k] = 0;
}

/** `sharedWeaknessOnceRule` as a version: absent means production (on), 0/false/"off" means off. */
export function sharedWeaknessOnceOption(value) {
  if (value === undefined || value === null) return SHARED_WEAKNESS_ONCE;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return SHARED_WEAKNESS_ONCE;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Whether the rule is on for this evaluator. */
export function sharedWeaknessOnceOn(ev) {
  return Boolean(sharedWeaknessOnceOption(ev?.sharedWeaknessOnceRule));
}

const SUFFIX = " pressure";

/** The types a shared-weakness title names for THIS pair, in either order, else null. */
export function sharedTypes(title, first, second) {
  const text = String(title ?? "");
  for (const [x, y] of [[first, second], [second, first]]) {
    const prefix = `${x} and ${y} share `;
    if (text.startsWith(prefix) && text.endsWith(SUFFIX) && text.length > prefix.length + SUFFIX.length) {
      return text.slice(prefix.length, text.length - SUFFIX.length);
    }
  }
  return null;
}

/**
 * The pair's conflicts with each mirrored shared weakness kept once: `[conflicts, dropped]`.
 * Pure: the list handed in is returned as it is when nothing is dropped, and never mutated.
 * The first of the two is kept, which on V252's sorted list is the alphabetically first title.
 */
export function chargeOnce(conflicts, first, second) {
  const a = String(first || "");
  const b = String(second || "");
  const rows = Array.isArray(conflicts) ? conflicts : [];
  if (!a || !b || !rows.length) return [conflicts, 0];
  const seen = new Set();
  const kept = [];
  let dropped = 0;
  for (const row of rows) {
    const types = row && typeof row === "object" ? sharedTypes(String(row.title || ""), a, b) : null;
    if (types !== null) {
      if (seen.has(types)) {
        dropped += 1;
        continue;
      }
      seen.add(types);
    }
    kept.push(row);
  }
  if (!dropped) return [conflicts, 0];
  COUNTS.pairs += 1;
  COUNTS.dropped += dropped;
  return [kept, dropped];
}
