// V580: a team that sets its own Tailwind has answered the Speed Tiers row.
//
// The port of the app's `speed_tiers_own_tailwind_v580.py`. Read it and
// `RELEASE_V580_SPEED_TIERS_OWN_TAILWIND.md` (pct_tool94) for the case.
//
// THE DEFECT. Speed Tiers (`TeamChecks.checkSpeedTiers`) flags a block of members that share a
// Speed tier, because one opposing Tailwind doubles past all of them in the same turn. Its Fix line
// names the answer -- "carry your own Tailwind or Trick Room" -- and Trick Room was a gate while
// Tailwind was not. So a Prankster Whimsicott team was told "One Tailwind from Pelipper (Speed 117)
// moves it past all four in the same turn" and then told to carry the Tailwind it already had.
//
// THE FIX. When the cluster WOULD be red or yellow and a member carries Tailwind, the row is GOOD:
// it still names the cluster, says whose Tailwind answers an opposing one (naming the setter's
// Prankster or Gale Wings beside it), names no opposing setter and offers no fix. `speed_gate_v514` is
// "own_tailwind", the flip is empty as under the Trick Room gate, and the setters are listed in
// `speed_tailwind_setters_v580`. A spread team and a block outside the contested range keep their
// own sentences; Trick Room still wins when the team has both.
//
// THE GATE. `ownTailwindRule` on the evaluator: absent means production (on), 0 / false / "off"
// means off. The app stamps it as `rules.speed_tiers_own_tailwind`; a recording made before it
// carries no stamp and replays with the red.

import { compact } from "./engine.js";

/** The rule version; the app stamps it as `rules.speed_tiers_own_tailwind`. */
export const SPEED_TIERS_OWN_TAILWIND = 1;

/** The recording key the stamp is filed under. */
export const SPEED_TIERS_OWN_TAILWIND_STAMP = "speed_tiers_own_tailwind";

export const GATE = "own_tailwind";
export const SETTERS_KEY = "speed_tailwind_setters_v580";

/** Abilities that give Tailwind priority: the name the summary shows beside the setter, and the
 *  sentence the why adds. Gale Wings lifts a Flying move only at full HP; Tailwind is one. */
export const PRIORITY_ABILITY_NAMES = { prankster: "Prankster", galewings: "Gale Wings" };
export const PRIORITY_ABILITIES = {
  prankster: (name) => `${name} has Prankster, so its Tailwind goes up before any ordinary move that turn.`,
  galewings: (name) => `${name} has Gale Wings, so at full HP its Tailwind goes up before any ordinary move that turn.`,
};

export const THRESHOLD = "Good = the team sets its own Tailwind, so an opposing Tailwind is matched rather than decisive.";

/** What the rule did, for a probe or a suite to read. `resetCounts()` clears it. */
export const COUNTS = { excused: 0 };

export function resetCounts() {
  for (const k of Object.keys(COUNTS)) COUNTS[k] = 0;
}

/** `ownTailwindRule` as a version: absent means production (on), 0/false/"off" means off. */
export function ownTailwindOption(value) {
  if (value === undefined || value === null) return SPEED_TIERS_OWN_TAILWIND;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return SPEED_TIERS_OWN_TAILWIND;
  return Math.trunc(n) > 0 ? Math.trunc(n) : 0;
}

/** Whether the rule is on for this evaluator. */
export function ownTailwindOn(ev) {
  return Boolean(ownTailwindOption(ev?.ownTailwindRule));
}

/** "A", "A and B", "A, B and C" -- the app's `and_join`, word for word. */
export function andJoin(names) {
  const clean = (names || []).map(String).filter((name) => name.trim());
  if (!clean.length) return "";
  if (clean.length === 1) return clean[0];
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

/** The team's members that carry Tailwind, in team order, with their Ability. */
export function tailwindSetters(profiles) {
  return (profiles || [])
    .filter((p) => p && p.move_keys && p.move_keys.has("tailwind"))
    .map((p) => ({ name: String(p.name || "Pokemon"), ability: compact(p.ability || "") }));
}

/** The summary and the why of the excused row. Pure; the caller adds the provisional note.
 *
 *  A good row shows its summary and hides its why (`why_v203` is blank when good, in both
 *  products), so the summary carries the priority Ability too: "Whimsicott (Prankster)". */
export function excusedText(setters, summary, named) {
  const who = andJoin(setters.map((s) => s.name));
  const shown = andJoin(setters.map((s) => (Object.hasOwn(PRIORITY_ABILITY_NAMES, s.ability) ? `${s.name} (${PRIORITY_ABILITY_NAMES[s.ability]})` : s.name)));
  let why = `${named}. An opposing Tailwind doubles the other side's Speed, and ${who}'s Tailwind doubles `
    + "yours back, so the order between the two sides is what it was before either went up.";
  for (const setter of setters) {
    const sentence = Object.hasOwn(PRIORITY_ABILITIES, setter.ability) ? PRIORITY_ABILITIES[setter.ability] : null;
    if (sentence) {
      why += ` ${sentence(setter.name)}`;
      break;
    }
  }
  return { summary: `${summary}, but your own Tailwind from ${shown} answers an opposing one`, why };
}
