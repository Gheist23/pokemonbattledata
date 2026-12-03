// V578: Fake Out and redirection cover a turn the partner really spends.
//
// The port of the app's `protected_turn_v578.py`. Read it and `RELEASE_V578_PROTECTED_TURN.md`
// (pct_tool94) for the measurements.
//
// THE DEFECT. `TeamSynergy.pair` (the app's `_v252_pair_synergy`) credits Fake Out (impact 9) and
// Follow Me / Rage Powder / Spotlight (impact 11) only when the partner has a "protected action",
// picked by a ladder: has_setup -> speed_modes -> screen_moves -> fields -> fragile spread
// attacker. `fields` holds the weather or terrain the partner's ABILITY puts up on entry as well as
// the one its moves set, so Grassy Surge Rillaboom, Drizzle, Drought, Sand Stream, Snow Warning
// and every Surge looked like a Pokemon spending a turn on its field, and every Fake Out partner
// was credited with covering it -- under fixed text: "Raichu-Mega-Y's Fake Out creates
// Rillaboom's setup turn".
//
// THE FIX. The field rung counts only a field set by a MOVE the set carries, and not one its own
// Ability already sets on entry. The other four rungs are moves already and are unchanged. A row
// left with no turn is dropped; the rest name the move they cover ("Raichu-Mega-Y's Fake Out
// covers Salamence-Mega's Tailwind turn"). It runs where the app's runs: on V252's sorted list,
// before V402 adds its field rows and before V465 scores the pair.
//
// THE GATE. `protectedTurnRule` on the evaluator: absent means production (on), 0 / false / "off"
// means off. The app stamps it as `rules.protected_turn`; a recording made before it carries no
// stamp and replays with the old ladder and titles.

/** The rule version; the app stamps it as `rules.protected_turn`. */
export const PROTECTED_TURN = 1;

/** The recording key the stamp is filed under. */
export const PROTECTED_TURN_STAMP = "protected_turn";

export const SET_UP = "set up";
export const SPEED_CONTROL = "establish speed control";
export const SCREENS = "establish screens";
export const FIELD_PLAN = "establish its field plan";
export const SPREAD_ATTACK = "launch a high-pressure spread attack";

const MECHANISM = "positioning";

/** What the rule did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { pairs: 0, dropped: 0, renamed: 0 };

export function resetCounts() {
  for (const k of Object.keys(COUNTS)) COUNTS[k] = 0;
}

/** `protectedTurnRule` as a version: absent means production (on), 0/false/"off" means off. */
export function protectedTurnOption(value) {
  if (value === undefined || value === null) return PROTECTED_TURN;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return PROTECTED_TURN;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Whether the rule is on for this evaluator. */
export function protectedTurnOn(ev) {
  return Boolean(protectedTurnOption(ev?.protectedTurnRule));
}

/** `_v234_norm`: lower case, every run of other characters one space. */
function norm(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Python str.title() */
function pyTitle(text) {
  return String(text).replace(/[A-Za-z]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function sortedStrings(values) {
  return [...values].map(String).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** One spelling per field: "Grassy Terrain" and V303's "Grassy" are the same field. */
export function fieldKey(name) {
  const key = norm(name);
  return key.endsWith(" terrain") ? key.slice(0, -" terrain".length) : key;
}

/** The move as the set spells it, else the key title-cased. */
function moveName(profile, key) {
  for (const move of profile.moves || []) if (norm(move) === key) return String(move).trim();
  return pyTitle(key);
}

const asSet = (value) => new Set(value instanceof Set ? [...value].map(String) : Array.isArray(value) ? value.map(String) : Object.keys(value || {}));
const filled = (value) => Boolean(value && (value instanceof Set ? value.size : Array.isArray(value) ? value.length : value));

/**
 * `[action, move]` for the turn a partner's Fake Out or redirection covers, else null.
 * `tables`: `setup`, `speed`, `setterMove` (key -> field) and `spread`, as the pair walk holds them.
 * `abilityFields`: the fields the Pokemon's own Ability sets on entry.
 */
export function protectedTurn(profile, tables, abilityFields = []) {
  const keys = asSet(profile.move_keys);
  const first = (found) => {
    const list = sortedStrings(found);
    return list.length ? moveName(profile, list[0]) : "";
  };
  if (profile.has_setup) return [SET_UP, first([...asSet(tables.setup)].filter((k) => keys.has(k)))];
  if (filled(profile.speed_modes)) return [SPEED_CONTROL, first([...asSet(tables.speed)].filter((k) => keys.has(k)))];
  if (filled(profile.screen_moves)) return [SCREENS, first(asSet(profile.screen_moves))];
  const setterMove = tables.setterMove || {};
  const onEntry = new Set([...(abilityFields || [])].filter((f) => String(f ?? "").trim()).map(fieldKey));
  const fieldMoves = [...keys].filter((k) => Object.prototype.hasOwnProperty.call(setterMove, k) && !onEntry.has(fieldKey(setterMove[k])));
  if (fieldMoves.length) return [FIELD_PLAN, first(fieldMoves)];
  const spread = [...asSet(tables.spread)].filter((k) => keys.has(k));
  if (profile.is_fragile && profile.damage_pressure && spread.length) return [SPREAD_ATTACK, first(spread)];
  return null;
}

export function fakeOutText(supporter, beneficiary, action, move) {
  return [`${supporter}'s Fake Out covers ${beneficiary}'s ${move} turn`,
    `Fake Out denies one opposing action while ${beneficiary} can safely ${action} with ${move}; without that concrete action, Fake Out is not counted as pair synergy.`];
}

export function redirectText(redirect, supporter, beneficiary, action, move) {
  return [`${redirect} protects ${beneficiary}'s ${move} turn`,
    `${supporter} redirects single-target attacks while ${beneficiary} can ${action} with ${move}.`];
}

/** `["fake out", ""]` or `["redirect", <move title>]` for a row this rule judges, else null. */
export function rowKind(row) {
  if (!row || typeof row !== "object" || String(row.mechanism || "") !== MECHANISM) return null;
  const title = String(row.title || "");
  const supporter = String(row.enabler || "");
  const beneficiary = String(row.beneficiary || "");
  if (!supporter || !beneficiary) return null;
  if (title === `${supporter}'s Fake Out creates ${beneficiary}'s setup turn`) return ["fake out", ""];
  const suffix = ` protects ${beneficiary}'s key turn`;
  if (title.endsWith(suffix) && title.length > suffix.length) return ["redirect", title.slice(0, -suffix.length)];
  return null;
}

/**
 * `[rows, dropped, renamed]`. Pure: the list handed in comes back as it is when nothing moves, and
 * is never mutated. `profiles` and `abilityFields` are keyed by the profile's name. The caller
 * re-sorts, as the app's rule does.
 */
export function judgeTurns(rows, profiles, tables, abilityFields) {
  const list = Array.isArray(rows) ? rows : [];
  const out = [];
  let dropped = 0;
  let renamed = 0;
  for (const row of list) {
    const kind = rowKind(row);
    const profile = kind ? profiles[String(row.beneficiary || "")] : null;
    if (!kind || !profile) {
      out.push(row);
      continue;
    }
    const turn = protectedTurn(profile, tables, abilityFields[String(profile.name || "")] || []);
    if (!turn) {
      dropped += 1;
      continue;
    }
    const [action, move] = turn;
    if (!move) {
      out.push(row);
      continue;
    }
    const supporter = String(row.enabler);
    const beneficiary = String(row.beneficiary);
    const [title, detail] = kind[0] === "fake out"
      ? fakeOutText(supporter, beneficiary, action, move)
      : redirectText(kind[1], supporter, beneficiary, action, move);
    out.push({ ...row, title, detail });
    renamed += 1;
  }
  if (!dropped && !renamed) return [rows, 0, 0];
  COUNTS.pairs += 1;
  COUNTS.dropped += dropped;
  COUNTS.renamed += renamed;
  return [out, dropped, renamed];
}
