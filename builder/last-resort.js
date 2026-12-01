// Last Resort, as a SET: "This move fails unless the user has already used all the other moves
// it knows."
//
// WHAT WAS WRONG. Suggestions and Auto Build take a Pokemon's moves from usage, top four, and
// Kangaskhan's top four are Fake Out (92%), Double-Edge (46%), Last Resort (38%) and Sucker Punch
// (25%) -- two different sets averaged into one that nobody runs. Beside three other moves Last
// Resort cannot be used before turn four, yet the evaluation priced it as Mega Kangaskhan's best
// attack from turn one: 140 BP, doubled by Parental Bond, into every matchup.
//
// HOW THE MOVE IS RUN. Alone, or beside one other move -- Fake Out, used on the turn it comes in --
// with the other two slots EMPTY, so it is ready on the first or second turn. That is the only
// shape in which it is an attack at all.
//
// So, behind one rule (`lastResortRule`, the same shape as every other evaluator rule: absent
// means production, a recorded replay sends 0):
//
//   * PRICING. A damage search counts Last Resort only for a set where it is reachable -- alone or
//     beside at most one other move. On any other set it is a move that will not be used, and the
//     search prices the set without it. Judged on the set the Pokemon HOLDS, not on the padded
//     candidate list a caller hands in, because the slots are the rule.
//   * NO PADDING. A set that holds Last Resort keeps its empty slots: `commonMoves` stops topping
//     it up with usage moves, and Auto Build's completion stops filling it to four.
//   * BUILDING. A set Suggestions or Auto Build PUT FORWARD that holds Last Resort beside two or
//     more other moves becomes the way it is run: Last Resort and one partner -- Fake Out where
//     the set has it, else its most used other move -- and the rest left empty. A set the user
//     wrote is never reshaped; it is only priced as it is.
//
// The turn engines enforce the move's own rule separately (`TOURNAMENT_LAST_RESORT` in
// tournament-test.js), which is what makes Fake Out + Last Resort ready on turn two in the
// Solver and the played game.

import { compact } from "./engine.js";

/** Production is on. A replay harness turns it off to match what it recorded. */
export const LAST_RESORT_RULE = 1;

export const LAST_RESORT_KEY = "lastresort";

/** The partner the move is run with, when the set has it. */
export const LAST_RESORT_PARTNER = "fakeout";

/** How many OTHER moves a Last Resort set may hold and still be an attack. */
export const LAST_RESORT_OTHERS = 1;

/** `lastResortRule` as a flag: absent means production (on), an explicit 0/false means off. */
export function lastResortRuleOption(value) {
  if (value === undefined || value === null) return LAST_RESORT_RULE;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  return 1;
}

/** Whether an evaluator (or anything carrying the option) has the rule on. */
export function lastResortOn(owner) {
  return Boolean(lastResortRuleOption(owner?.lastResortRule));
}

const named = (moves) => (moves || []).map((m) => String(m ?? "").trim()).filter(Boolean);

/** Whether a move list holds Last Resort. */
export function holdsLastResort(moves) {
  return named(moves).some((m) => compact(m) === LAST_RESORT_KEY);
}

/** Whether a set's Last Resort can be used: alone, or beside at most one other move. */
export function lastResortReachable(moves) {
  const list = named(moves);
  if (!list.some((m) => compact(m) === LAST_RESORT_KEY)) return true;
  return list.filter((m) => compact(m) !== LAST_RESORT_KEY).length <= LAST_RESORT_OTHERS;
}

/**
 * The moves a damage search may use for a Pokemon holding `setMoves`: the list as given, less
 * Last Resort when the set cannot reach it. The same array when nothing is dropped.
 */
export function pricedMoves(list, setMoves) {
  if (!Array.isArray(list) || !list.length) return list;
  if (lastResortReachable(setMoves && setMoves.length ? setMoves : list)) return list;
  const out = list.filter((m) => compact(m) !== LAST_RESORT_KEY);
  return out.length === list.length ? list : out;
}

/**
 * A set's moves made into the way Last Resort is run, or the same array when nothing changes.
 *
 * @param {string[]} moves
 * @param {Map<string, number>} shares  compact move -> usage share, for choosing the partner
 * @param {string[]} keep  moves that must stay (a guaranteed move, the archetype's anchor):
 *   one of them is the partner; with two or more of them Last Resort is the move that goes,
 *   because the set cannot hold both it and them
 * @returns {{moves: string[], changed: boolean, partner: string, dropped: string[]}}
 */
export function lastResortSet(moves, shares = new Map(), keep = []) {
  const list = named(moves);
  if (lastResortReachable(list)) return { moves, changed: false, partner: "", dropped: [] };
  const lr = list.find((m) => compact(m) === LAST_RESORT_KEY);
  const others = list.filter((m) => compact(m) !== LAST_RESORT_KEY);
  const kept = new Set(named(keep).map(compact));
  const fixed = others.filter((m) => kept.has(compact(m)));
  if (fixed.length > LAST_RESORT_OTHERS) {
    // The set must hold moves it cannot give up, so the move that waits for them goes instead.
    return { moves: others, changed: true, partner: "", dropped: [lr] };
  }
  const share = (m) => Number(shares?.get?.(compact(m))) || 0;
  const partner = fixed[0]
    || others.find((m) => compact(m) === LAST_RESORT_PARTNER)
    || [...others].sort((a, b) => share(b) - share(a))[0];
  const out = list.filter((m) => m === lr || m === partner);
  return { moves: out, changed: true, partner, dropped: others.filter((m) => m !== partner) };
}

/** The plain-English line a log shows for a reshaped set. */
export function describeLastResort(name, change) {
  if (!change?.changed) return "";
  if (!change.partner) {
    return `${name}: Last Resort dropped -- it waits for every other move, and ${change.moves.join(", ")} must stay.`;
  }
  return `${name}: Last Resort is run with ${change.partner} and the other slots empty, so it is ready on turn two`
    + ` (${change.dropped.join(", ")} left out).`;
}
