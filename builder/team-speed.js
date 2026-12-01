// Speed Control, ported from the Companion app (TeamAnalysisPanel.speed_control).
//
// The app builds the Speed score in layers; each method below is one of them,
// called in the same order:
//   v42   Trick Room / opposing Tailwind / raw Speed / priority against the Top-X
//   v44   priority sub-score and the first composite
//   v51   Standard Speed recomputed from raw Speed with six-slot scaling
//   v65   speed-disruption moves (Icy Wind, Electroweb, Thunder Wave, ...)
//   v67   priority folded into Standard Speed
//   v68   the disruption lines with the paralysis wording
//   v101  Exclude Pokemon applied to the team (the caller passes the filtered team)
//   v358  condition-aware Speed Abilities (Swift Swim with a Rain setter, Unburden)
//   v465  a real Trick Room team is scored under its own Trick Room
//   V494  that Trick Room score is the measured coverage, gated by setter reliability -
//         no flat points for owning the setters or for being slow
//   V512  that measured number is one of three parts again: a Trick Room team keeps
//         Standard Speed and Opposing Speed Control beside it
//   team_strategy  Trick Room scoring only when slow attackers back it up; a
//         redundant setter costs 8
// The payload then scales the score by active slots / 6 (v47).

import { pyFixed, compact } from "./engine.js";
import { classifyArchetype, speedAbilityRuleOption } from "./team-checks.js";

const TEAM_SIZE = 6;

function clamp(value, low = 0, high = 100) {
  const v = Number(value);
  return Math.max(low, Math.min(high, Number.isFinite(v) ? v : 0));
}

function roundInt(x) {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Python f"{x:g}" for the small values used here. */
function pyG(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  return String(Number(n.toPrecision(6)));
}

function pyTitle(text) {
  return String(text).replace(/[A-Za-z]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const V358_SPEED_ABILITIES = {
  "swift swim": ["Swift Swim", "Rain", 2.0],
  chlorophyll: ["Chlorophyll", "Sun", 2.0],
  "sand rush": ["Sand Rush", "Sand", 2.0],
  "slush rush": ["Slush Rush", "Snow", 2.0],
  "surge surfer": ["Surge Surfer", "Electric Terrain", 2.0],
};
const V358_FIELD_SETTER_ABILITIES = {
  drizzle: "Rain", drought: "Sun", "orichalcum pulse": "Sun", "sand stream": "Sand", "snow warning": "Snow",
  "electric surge": "Electric Terrain", "hadron engine": "Electric Terrain",
};
const V358_FIELD_SETTER_MOVES = {
  "rain dance": "Rain", "sunny day": "Sun", sandstorm: "Sand", snowscape: "Snow", "chilly reception": "Snow", "electric terrain": "Electric Terrain",
};
const PARALYSIS_MOVES = new Set(["Thunder Wave", "Nuzzle", "Glare", "Stun Spore"]);

/**
 * V555 half two: Opposing Speed Control had no Speed term in it.
 *
 * The component carries 27% of the Speed score and was built from four answers to a speed war
 * -- your own Tailwind (22), your own Trick Room (20), OHKOs on the meta's Tailwind setters
 * (`min(28, ohkos * 4)`) and priority moves (7 each) -- and nothing at all for "I am still
 * faster than you are with Tailwind up". A team whose answer to a speed war IS its Speed scored
 * nothing here, which is why the regional-winning sand team came out below every real library
 * team on Speed while its other three axes were unremarkable.
 *
 * The number that answers it was already being computed and thrown away: the per-member line in
 * `v42` reads `outspeeds into opposing Tailwind: n/30` and spent it on display text only, the
 * same shape as the Damage Calculator's unused `details` channel. So the count becomes a term,
 * in the idiom the component already uses -- a capped multiple of a count, like the OHKO term
 * beside it.
 *
 * THE CAP is the own-Tailwind credit, 22, because the two answer the same question and neither
 * deserves to outrank the other. THE STEP reaches that cap at 60 member-by-meta matchups, which
 * is two members outrunning a whole Top 30. Both are choices, calibrated on a handful of boards
 * and not on the full library, and that is stated rather than implied.
 *
 * Ported from the Companion's `speed_ability_speed_v555.py` (`OUTSPEED_CAP`, `OUTSPEED_STEP`,
 * `TAILWIND_MULTIPLIER`, `outspeed_term`) and paid by `v358` behind the SAME `speedAbilityRule`
 * as half one, because the two are one defect: the doubled Speed has nothing to improve while
 * this component ignores Speed, and this term has little to show while the stat is raw. Every
 * recorded vector suite pins that rule off, so they replay the world they were recorded in.
 */
export const OUTSPEED_CAP = 22.0;
export const OUTSPEED_STEP = 22.0 / 60.0;

/** What a member must beat to count: twice a meta member's Speed. */
export const TAILWIND_MULTIPLIER = 2.0;

/** V555: the Opposing Speed Control credit for outrunning a Tailwinded meta. */
export function outspeedTerm(matchups) {
  const n = Math.max(0, Number(matchups) || 0);
  return Math.min(OUTSPEED_CAP, n * OUTSPEED_STEP);
}

/** V557: the flat credit OWNING Trick Room pays into each component in `v42`. */
export const OWN_TRICK_ROOM_CREDIT = 25.0;
export const OWN_TRICK_ROOM_TAILWIND_CREDIT = 20.0;

/** Production is on. A replay harness turns it off to match what it recorded. */
export const SPEED_PLAN_RULE = 1;

/** `speedPlanRule` as a flag: absent means production (on), an explicit 0/false means off. */
export function speedPlanRuleOption(value) {
  if (value === undefined || value === null) return SPEED_PLAN_RULE;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  return 1;
}

function speedPlanRuleOn(ev) {
  return Boolean(speedPlanRuleOption(ev?.speedPlanRule));
}

/**
 * V565: SPEED ANSWERS. What a team does about a speed war it would lose, counted the way the
 * game plays it.
 *
 * Three defects, one rule, because all three are the same question -- "who moves first, and
 * what does that let me do?" -- answered from the wrong evidence.
 *
 * 1. A PRIORITY ABILITY WAS NOT PRIORITY. Prankster and Gale Wings put a move in a higher
 *    bracket, and the engine that PLAYS the game knows it (`tournament-test.js` reads
 *    `k.prankster` and `galeWingsOf`), but the Speed score read priority off the move table
 *    alone. A Prankster Whimsicott's Encore and a Gale Wings Talonflame's Brave Bird moved
 *    first in every simulated game and counted as nothing in all three components.
 *
 * 2. TRICK ROOM PAID BEING SLOW ABOVE REMOVING THE SETTER. Trick Room is priority -7, so any
 *    knockout on its setter lands before the Room goes up, whatever either side's Speed. That
 *    is the strongest answer a team has, and it was clipped at 28 while `slowTeam * 8` could
 *    pay 48. Now: knocking out the Top-X's setters is worth up to `TR_ANSWER_CAP`, measured as
 *    COVERAGE -- each setter counts in full once `TR_ANSWERS_PER_SETTER` members OHKO it, half
 *    with one -- because three members OHKOing the frailest setter left every other setter
 *    unanswered and still maxed the old pair count. Moving first under an opposing Room (slow
 *    enough, or holding a priority move) is `TR_FIRST_STEP` a member.
 *
 * 3. SUPPORT PRIORITY IS NOT SPEED. `PRIORITY_MOVE_NAMES` and the move table count Helping
 *    Hand, Detect, Wide Guard, Quick Guard and Rage Powder as priority, so each paid into all
 *    three components -- "Priority pressure: Indeedee-F: Helping Hand", worth 6.19 Speed on the
 *    owner's team (34th -> 4th percentile without it). They move first and act on no opponent.
 *    The owner decided on 1 Dec 2026 that they stop counting: `PRIORITY_NOT_COUNTED` is every
 *    move that acts on nobody, including what Prankster lifts. Measured over 120 library teams:
 *    -3.2 on the mean Speed score, -17 on the team that leaned on it most.
 *
 * Opposing Speed Control counts priority per MEMBER under this rule, not per distinct move:
 * Prankster lifts every status move a Pokemon has, and paying each of them would have made one
 * Whimsicott worth three priority users. One member that still moves first into a Tailwind is
 * one answer.
 *
 * Abilities that double Speed were already COUNTED against an opposing Tailwind (V549's boost
 * map feeds `finalSpeed`) but the breakdown never said so: Excadrill's line read "outspeeds
 * into opposing Tailwind: 18/30" with no word of the Sand Rush that made it 280. The lines now
 * name it, in Standard Speed and in Opposing Speed Control both.
 *
 * Every number here is a choice, calibrated against the shipped team library and stated as
 * such. Recorded vector suites replay with `speedAnswersRule: 0`.
 */
export const SPEED_ANSWERS_RULE = 1;
export const TR_ANSWER_CAP = 48.0;
export const TR_ANSWERS_PER_SETTER = 2;
export const TR_FIRST_STEP = 4.0;
export const TAILWIND_PRIORITY_STEP = 7.0;

/** The Abilities that lift a move into a higher priority bracket, and which moves they lift. */
export const PRIORITY_ABILITIES = {
  prankster: { name: "Prankster", lifts: (record) => String(record?.category || "").toLowerCase() === "status" },
  // At full HP -- which is what a turn-one comparison is.
  galewings: { name: "Gale Wings", lifts: (record) => String(record?.type || "") === "Flying" },
};

/**
 * Priority moves that act on no opponent: protection, support and redirection. Never counted as
 * Speed priority, whether the move table or an Ability puts them in a higher bracket -- a
 * Prankster Follow Me would otherwise bring back exactly what this leaves out. Compact ids; the
 * Companion's `speed_answers_v565.PRIORITY_NOT_COUNTED` is the same set.
 */
export const PRIORITY_NOT_COUNTED = new Set([
  "protect", "detect", "spikyshield", "kingsshield", "banefulbunker", "burningbulwark",
  "silktrap", "obstruct", "maxguard", "endure", "wideguard", "quickguard", "craftyshield",
  "helpinghand", "allyswitch", "followme", "ragepowder", "spotlight", "magiccoat", "snatch",
]);

/** `speedAnswersRule` as a flag: absent means production (on), an explicit 0/false means off. */
export function speedAnswersRuleOption(value) {
  if (value === undefined || value === null) return SPEED_ANSWERS_RULE;
  if (value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  return 1;
}

function speedAnswersRuleOn(ev) {
  return Boolean(speedAnswersRuleOption(ev?.speedAnswersRule));
}

/**
 * V565: the general path's Trick Room terms, out of what `v42` measured.
 *
 * @param {object} p
 * @param {number[]} p.trAnswers  per meta Trick Room setter, how many members OHKO it
 * @param {string[]} p.trickUsers  their names, in the same order
 * @param {boolean[]} p.slowFlags  per member, slow enough to move first under Trick Room
 * @param {boolean[]} p.priorityFlags  per member, holds a priority answer
 */
export function speedAnswersTerms({ trAnswers = [], trickUsers = [], slowFlags = [], priorityFlags = [] } = {}) {
  const users = trickUsers.length;
  const covered = trAnswers.map((n) => Math.min(1, (Number(n) || 0) / TR_ANSWERS_PER_SETTER));
  const coverage = users ? covered.reduce((s, v) => s + v, 0) / users : 0;
  const setterTerm = TR_ANSWER_CAP * coverage;
  const slow = slowFlags.filter(Boolean).length;
  const first = slowFlags.filter((s, i) => s || priorityFlags[i]).length;
  const viaPriority = first - slow;
  const firstTerm = first * TR_FIRST_STEP;
  const lines = [];
  if (users) {
    const each = trickUsers.map((name, i) => {
      const n = Number(trAnswers[i]) || 0;
      return `${name} ${n ? `${n} OHKO${n === 1 ? "" : "s"}` : "none"}`;
    });
    lines.push(`Trick Room moves last, so a knockout on its setter lands before it goes up. The meta's ${users} setter${users === 1 ? "" : "s"}: ${each.join(", ")} · worth ${pyFixed(setterTerm, 1)} of ${pyG(TR_ANSWER_CAP)}.`);
  }
  lines.push(`Moves first under an opposing Trick Room: ${slow} slow member${slow === 1 ? "" : "s"}`
    + `${viaPriority ? `, ${viaPriority} more with priority` : ""} · worth ${pyFixed(firstTerm, 1)} here.`);
  return { coverage, setterTerm, slow, first, viaPriority, firstTerm, lines };
}

/**
 * V565: the Speed section's summary line, true this time. The Companion writes the same words
 * (`speed_answers_v565.summary_sentence`), and its test diffs the two.
 */
export function speedSummarySentence(topMeta, metaSetters) {
  const n = Number(metaSetters) || 0;
  return `Top ${topMeta} Meta - ${n} of them run${n === 1 ? "s" : ""} Trick Room - Standard Speed is how much of that meta`
    + " your team outspeeds, plus credit for priority moves and Speed-lowering moves.";
}

/** V549: whether a live Speed Ability counts as real Speed. Off for recorded replays. */
function speedAbilityRuleOn(ev) {
  return Boolean(speedAbilityRuleOption(ev?.speedAbilityRule));
}

/** The fields this team turns on, as `V358_SPEED_ABILITIES` spells them. */
function fieldsSetBy(team) {
  const fields = new Set();
  for (const { entry, mon } of team || []) {
    const ability = String(mon?.ability || entry?.ability || "").trim().toLowerCase();
    const field = V358_FIELD_SETTER_ABILITIES[ability];
    if (field) fields.add(field);
    for (const move of entry?.moves || []) {
      const f = V358_FIELD_SETTER_MOVES[String(move ?? "").trim().toLowerCase()];
      if (f) fields.add(f);
    }
  }
  return fields;
}

/**
 * V512, `score_composition_v512.TRICK_ROOM_WEIGHTS`: [trick_room, opposing_tailwind, standard].
 *
 * The general path finishes with `standard * 0.46 + opposing_tailwind * 0.27 + trick_room * 0.27`
 * (v67 and v358). These are the same three weights with the leading slot given to the axis the
 * team actually plays, so neither path is the more generous one - only the order changes. It is
 * also the answer to "a Trick Room team must not be punished for being slow": the general path
 * would charge it 0.46 for a Standard Speed it has deliberately not built, and here that is 0.27
 * while the number it has built carries 0.46.
 */
export const TRICK_ROOM_WEIGHTS = [0.46, 0.27, 0.27];

/**
 * team_evaluation_v465.trick_room_speed_metrics, as V494 left it
 * (_v494_trick_room_speed_metrics, the app's final binding of the name).
 *
 * v465 scored `coverage * 78 + setter_reliability * 15 + slow_share * 7`, so a Trick Room
 * team collected up to 22 points for merely owning the setters and for being slow, whatever
 * those slow Pokemon actually achieved against the meta. V494 replaced the composite: the
 * score is the measured coverage - the share of selected Top-X speed matchups the team wins
 * under its own Trick Room, and the one number the summary line prints beside it - gated by
 * whether the team can reliably get Trick Room up at all. `slow_share` is reported but no
 * longer paid for, and a team with no setter scores 0 however slow it is.
 *
 * The other four fields are still v465's, and V494 reads the rounded percentages back out of
 * them, so the score is computed from `coverage` and `setter_reliability` as returned.
 */
export function trickRoomSpeedMetrics(ownSpeeds, metaSpeeds, setters, slowAttackers, teamSize) {
  const own = ownSpeeds.map(([n, s]) => [String(n), Number(s)]).filter(([, s]) => s > 0);
  const meta = metaSpeeds.map(([n, s]) => [String(n), Number(s)]).filter(([, s]) => s > 0);
  if (!own.length || !meta.length) return { score: 0, coverage: 0, setter_reliability: 0, slow_share: 0, lines: [] };
  const perMon = [];
  let favorableTotal = 0;
  for (const [name, speed] of own) {
    const favorable = meta.filter(([, ms]) => speed < ms).length;
    favorableTotal += favorable;
    perMon.push([name, speed, favorable]);
  }
  const coverage = favorableTotal / Math.max(1, own.length * meta.length);
  const reliability = setters >= 2 ? 1.0 : setters === 1 ? 0.72 : 0.0;
  const size = Math.max(1, Math.trunc(teamSize || own.length));
  const slowShare = Math.min(1.0, Math.max(0.0, slowAttackers / size));
  const lines = [...perMon]
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([name, speed, favorable]) => `${name}: Speed ${roundInt(speed)} acts before ${favorable}/${meta.length} Top Meta Pokemon under Trick Room`);
  lines.unshift(`${setters} Trick Room setter${setters !== 1 ? "s" : ""}; ${slowAttackers}/${size} slow attackers`);
  const r2 = (x) => Number(pyFixed(x, 2));
  const metrics = { score: 0, coverage: r2(coverage * 100), setter_reliability: r2(reliability * 100), slow_share: r2(slowShare * 100), lines };
  // V494: coverage carries the score on its own, scaled by how reliably Trick Room goes up.
  const shown = metrics.coverage / 100;
  const gate = metrics.setter_reliability / 100;
  metrics.score = r2(Math.max(0, Math.min(100, shown * 100 * gate)));
  return metrics;
}

/** team_strategy.room_plan: is Trick Room backed by slow attackers?
 *  `engine` carries the V530 rule flag (`engine.roomPlan`); without one the rule is on, which is
 *  what a direct caller outside a replay wants. */
export function roomPlan(profiles, metaSpeeds, engine = null) {
  const harmedRule = engine ? Boolean(engine.roomPlan) : true;
  const speeds = metaSpeeds.map(([, s]) => Number(s)).filter((s) => s > 0);
  const threshold = median(speeds.length ? speeds : [130.0]);
  let setters = 0;
  let beneficiaries = 0;
  let attackers = 0;
  let harmed = 0;
  for (const profile of profiles) {
    const moves = new Set([...(profile.move_keys || [])].map((m) => String(m).toLowerCase().replace(/[^a-z0-9]/g, "")));
    if (moves.has("trickroom")) setters += 1;
    const damage = Boolean(profile.has_damage || profile.damage_pressure || profile.damaging_count);
    if (damage) {
      attackers += 1;
      const speed = Number(profile.effective_speed ?? profile.speed ?? 0) || 0;
      if (speed > 0 && speed < threshold * 0.8 && (profile.damaging_count ?? 2) >= 2) beneficiaries += 1;
      // ... and count the attackers Trick Room would TURN ROUND. A Pokemon already faster
      // than the meta's median acts first without the Room and last inside it, so it is not
      // a neutral bystander: it is harmed. Without this the rule read "at least half the
      // attackers benefit", which a team of three 170+ Speed attackers and three slow ones
      // satisfies exactly -- so a Tailwind build whose own Salamence carries Tailwind was
      // scored under the Trick Room regime while `speed_mode_v505` was stripping the Trick
      // Room off its Farigiraf. Two parts of the app gave opposite answers about one team.
      else if (speed > threshold) harmed += 1;
    }
  }
  // Only ever a tightening of the two clauses that were already here, so no team that was
  // not supported becomes supported.
  const supported = beneficiaries >= 2 && beneficiaries >= attackers / 2 && (!harmedRule || beneficiaries > harmed);
  // `harmed` is deliberately NOT returned: the parity suites compare this whole object against
  // the app's, and every recorded evaluation on disk holds the three-key shape. It is a step in
  // the decision, not a fact a caller needs.
  return { setters, beneficiaries, supported, redundant: !supported ? Math.max(0, setters - 1) : 0 };
}

export class TeamSpeed {
  /**
   * @param {TeamEvaluator} evaluator
   * @param {TeamChecks} checks
   * @param {TeamSynergy} synergy  its profiles and meta speeds feed the Trick Room plan
   */
  constructor(evaluator, checks, synergy) {
    this.ev = evaluator;
    this.checks = checks;
    this.synergy = synergy;
    const tables = evaluator.engine.data?.analysisTables || {};
    this.priorityNames = new Set(tables.PRIORITY_MOVE_NAMES || []);
    this.dropStage = tables.SPEED_DROP_STAGE_BY_MOVE_V65 || {};
  }

  moveRecord(move) {
    return this.ev.engine.moves[this.ev.engine.canonicalMoveName(move)] || this.ev.engine.moves[move] || null;
  }

  /** _v35_priority_moves: priority moves (Protect aside), sorted case-insensitively. */
  priorityMoves(moves) {
    const out = new Set();
    for (const move of moves || []) {
      const name = String(move ?? "").trim();
      if (!name || name === "Protect") continue;
      const record = this.moveRecord(name);
      const priority = Number.parseInt(record?.analysis?.priority ?? record?.priority ?? 0, 10) || 0;
      if (this.priorityNames.has(name) || priority > 0) out.add(name);
    }
    return [...out].sort((a, b) => {
      const x = a.toLowerCase();
      const y = b.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }

  /** A move's own priority bracket, from the game's table first and the move record after. */
  basePriority(name, record = this.moveRecord(name)) {
    const table = this.ev.engine.data?.movePriority || {};
    const id = compact(name);
    if (Object.prototype.hasOwnProperty.call(table, id)) return Number(table[id]) || 0;
    return Number.parseInt(record?.analysis?.priority ?? record?.priority ?? 0, 10) || 0;
  }

  /**
   * V565: `priorityMoves` less support priority (`PRIORITY_NOT_COUNTED`), plus the moves the
   * holder's Ability lifts into a higher bracket. A lifted move is labelled with it ("Brave Bird
   * (Gale Wings)"), so the breakdown says where the priority came from. A Prankster Trick Room is
   * -6 and stays out.
   */
  priorityAnswers(moves, ability) {
    const granted = PRIORITY_ABILITIES[compact(ability)] || null;
    const out = new Map();
    for (const move of moves || []) {
      const name = String(move ?? "").trim();
      if (!name || PRIORITY_NOT_COUNTED.has(compact(name))) continue;
      const record = this.moveRecord(name);
      // Membership exactly as `priorityMoves` decides it, so nothing it never counted (Follow
      // Me is +2 in the game's table and 0 on its record) arrives through this path.
      const listed = Number.parseInt(record?.analysis?.priority ?? record?.priority ?? 0, 10) || 0;
      if (this.priorityNames.has(name) || listed > 0) out.set(name.toLowerCase(), name);
      else if (granted && granted.lifts(record) && this.basePriority(name, record) + 1 > 0) {
        out.set(name.toLowerCase(), `${name} (${granted.name})`);
      }
    }
    return [...out.values()].sort((a, b) => {
      const x = a.toLowerCase();
      const y = b.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }

  /** The doubling Ability behind a team member's Speed, as `[name, multiplier]`, or null. */
  speedAbilityOf(mon) {
    const multiplier = this._speedAbilityBoost?.get(mon);
    if (!multiplier) return null;
    const row = V358_SPEED_ABILITIES[String(mon?.ability || "").trim().toLowerCase()];
    return row ? [row[0], multiplier, row[1]] : null;
  }

  /** _v65_is_speed_disruption_move (the app's own answer, exported per move) */
  isSpeedDisruption(move) {
    const name = String(move ?? "").trim();
    if (!name) return false;
    if (name in this.dropStage) return true;
    return Boolean(this.moveRecord(name)?.analysis?.speed_disruption);
  }

  finalSpeed(mon) {
    const base = Number(this.ev.engine.finalStats(mon).speed) || 0;
    // V549: a weather Speed Ability whose field this team sets is REAL Speed, and every count
    // below -- how many of the meta it outruns, how many it outruns through an opposing
    // Tailwind, whether it is one of the team's fast ones -- is a comparison of Speeds. It used
    // to compare the raw stat and then bolt a flat bonus on at the end (v358), so a Sand Rush
    // Excadrill on a Sand Stream team was counted at 140 against a meta it beats at 280. The
    // map is keyed on the team's own mon objects, so a meta Pokemon is never boosted by it.
    const multiplier = this._speedAbilityBoost?.get(mon);
    return multiplier ? Math.trunc(base * multiplier) : base;
  }

  /**
   * {mon -> multiplier} for the FIELD doublers this team switches on.
   *
   * Only the five field abilities. Speed Boost and Unburden are not here on purpose: neither is
   * live at the start of a turn-one comparison -- one needs a turn to pass, the other needs an
   * item to be spent -- so they keep v358's flat credit instead of a doubled stat they do not
   * yet have.
   */
  speedAbilityBoosts(team) {
    const boosts = new Map();
    if (!speedAbilityRuleOn(this.ev)) return boosts;
    const fields = fieldsSetBy(team);
    for (const { entry, mon } of team || []) {
      const key = String(mon?.ability || entry?.ability || "").trim().toLowerCase();
      const row = V358_SPEED_ABILITIES[key];
      if (row && fields.has(row[1])) boosts.set(mon, Number(row[2]) || 2);
    }
    return boosts;
  }

  /** The v42 meta mons: common set, top item (its Mega), top moves. */
  v42MetaMons(topMeta) {
    const out = [];
    for (const meta of topMeta) {
      try {
        const mon = this.ev.commonMon(String(meta.name || ""), String(meta.name || ""));
        if (meta.top_item) {
          mon.item = String(meta.top_item);
          if (this.ev.engine.isMegaStone(mon.item)) mon.form_name = this.ev.megaFormForItem(mon.pokemon_name, mon.item);
        }
        mon.moves = ((meta.moves || []).length ? meta.moves : mon.moves || []).slice(0, 6);
        mon.analysis_side = "threat";
        out.push(mon);
      } catch {
        // skipped, as in the app
      }
    }
    return out;
  }

  /** The v51 meta mons: common set with its top item, Mega only for a matching stone. */
  v51MetaMons(topMeta) {
    const out = [];
    for (const meta of topMeta) {
      const name = String(meta.name || "").trim();
      if (!name) continue;
      try {
        const mon = this.ev.commonMon(name, name);
        const item = String(meta.top_item || (meta.top_items || [])[0] || "");
        if (item) {
          mon.item = item;
          const species = String(mon.pokemon_name || "");
          if (this.ev.stoneMatchesSpecies(species, item)) {
            const form = String(this.ev.megaFormForItem(species, item) || species).trim();
            if (form && form.toLowerCase().replace(/[^a-z0-9]/g, "") !== species.toLowerCase().replace(/[^a-z0-9]/g, "")) {
              mon.form_name = form;
              mon.ability = this.ev.megaAbility(species, form, mon.ability);
            }
          }
        }
        mon.analysis_side = "threat";
        out.push(mon);
      } catch {
        // skipped, as in the app
      }
    }
    return out;
  }

  /** v42 (+ v44): the four sub-scores against the Top-X. */
  v42(team) {
    const topMeta = this.ev.topMeta(this.ev.settings.top_meta);
    const teamMons = team.map(({ mon }) => mon);
    const metaMons = this.v42MetaMons(topMeta);
    const moveNames = (mon) => new Set((mon.moves || []).map((m) => String(m).trim()).filter(Boolean));
    const trickUsers = metaMons.filter((m) => moveNames(m).has("Trick Room"));
    const tailwindUsers = metaMons.filter((m) => moveNames(m).has("Tailwind"));
    const metaSpeeds = metaMons.map((m) => this.finalSpeed(m));
    const avg = metaSpeeds.reduce((s, v) => s + v, 0) / Math.max(1, metaSpeeds.length);
    const metaCount = Math.max(1, metaSpeeds.length);

    // V565: priority is what acts on an opponent first, the Ability's own lift included.
    const answersOn = speedAnswersRuleOn(this.ev);
    const priorityOf = (mon) => (answersOn ? this.priorityAnswers(mon.moves, mon.ability) : this.priorityMoves(mon.moves));
    const priorityMoves = [];
    const priorityLines = [];
    const seenPriority = new Set();
    for (const mon of teamMons) {
      const own = priorityOf(mon);
      if (own.length) priorityLines.push(`${this.ev.display(mon)}: ${own.join(", ")}`);
      for (const move of own) {
        const k = move.trim().toLowerCase();
        if (k && !seenPriority.has(k)) {
          seenPriority.add(k);
          priorityMoves.push(move);
        }
      }
    }
    const ownTrickRoom = teamMons.some((m) => moveNames(m).has("Trick Room"));
    const ownTailwind = teamMons.some((m) => moveNames(m).has("Tailwind"));
    const trickLines = [];
    const tailwindLines = [];
    const standardLines = [];
    let trOhkos = 0;
    let twOhkos = 0;
    let outspeedTotal = 0;
    // V555: the Tailwind outspeed count, kept instead of only printed (see `outspeedTerm`).
    let twOutspeedTotal = 0;
    // V565: how many members OHKO each of the meta's Trick Room setters, setter by setter.
    const trAnswers = trickUsers.map(() => 0);
    const priorityMembers = [];
    for (const mon of teamMons) {
      const speed = this.finalSpeed(mon);
      const own = priorityOf(mon);
      if (own.length) priorityMembers.push(mon);
      const moves = this.ev.commonMoves(mon.pokemon_name, mon.moves, 6);
      const ohkoFlags = (users) => users.map((threat) => this.ev.bestAttack(mon, threat, moves).hits === 1);
      const trFlags = ohkoFlags(trickUsers);
      trFlags.forEach((hit, i) => { if (hit) trAnswers[i] += 1; });
      const tr = trickUsers.filter((_, i) => trFlags[i]).map((threat) => this.ev.display(threat));
      const twFlags = ohkoFlags(tailwindUsers);
      const tw = tailwindUsers.filter((_, i) => twFlags[i]).map((threat) => this.ev.display(threat));
      trOhkos += tr.length;
      twOhkos += tw.length;
      const outspeeds = metaSpeeds.filter((s) => speed > s).length;
      outspeedTotal += outspeeds;
      const slower = metaSpeeds.filter((s) => speed < s).length;
      const trickBits = [];
      if (tr.length) trickBits.push(`OHKOs TR users: ${tr.slice(0, 3).join(", ")}${tr.length > 3 ? ` +${tr.length - 3}` : ""}`);
      if (moveNames(mon).has("Trick Room")) trickBits.push("can reverse Trick Room");
      if (own.length) trickBits.push(`${answersOn ? "priority still moves first" : "priority"}: ${own.slice(0, 3).join(", ")}`);
      trickBits.push(`TR speed: ${slower}/${metaCount} meta slower-matchups`);
      trickLines.push(`${this.ev.display(mon)}: ${trickBits.join(" · ")}`);
      const twBits = [];
      // V565: name the Ability behind a doubled Speed, which this line is already counting.
      const doubler = answersOn ? this.speedAbilityOf(mon) : null;
      if (doubler) twBits.push(`${doubler[0]} ${pyG(doubler[1])}× Speed in ${doubler[2]}: SPE ${speed}`);
      if (tw.length) twBits.push(`OHKOs Tailwind users: ${tw.slice(0, 3).join(", ")}${tw.length > 3 ? ` +${tw.length - 3}` : ""}`);
      if (moveNames(mon).has("Tailwind")) twBits.push("own Tailwind");
      if (moveNames(mon).has("Trick Room")) twBits.push("Trick Room answer");
      if (own.length) twBits.push(`priority: ${own.slice(0, 3).join(", ")}`);
      const twOutspeeds = metaSpeeds.filter((s) => speed > s * TAILWIND_MULTIPLIER).length;
      twOutspeedTotal += twOutspeeds;
      twBits.push(`outspeeds into opposing Tailwind: ${twOutspeeds}/${metaCount}`);
      tailwindLines.push(`${this.ev.display(mon)}: ${twBits.join(" · ")}`);
      standardLines.push(`${this.ev.display(mon)}: SPE ${speed} · outspeeds ${outspeeds}/${metaCount} meta`);
    }
    const trFactor = trickUsers.length ? Math.min(28, trOhkos * 4) : 0;
    const twFactor = tailwindUsers.length ? Math.min(28, twOhkos * 4) : 0;
    // V555: held on the instance for the rest of this `control()` run, the same way the
    // boost map is. `v358` is the layer that owns the Opposing Speed Control sum and the
    // rule gate, so it is the one that pays for this. Cleared in `control()`'s `finally`.
    this._v555TailwindOutspeed = { matchups: twOutspeedTotal, pairs: teamMons.length * metaCount, metaCount };
    const slowTeam = teamMons.filter((m) => this.finalSpeed(m) <= avg * 0.72).length;
    const fastTeam = teamMons.filter((m) => this.finalSpeed(m) >= avg * 1.02).length;
    // V557: A TRICK ROOM THE TEAM CANNOT RUN IS NOT A SPEED PLAN.
    //
    // Owning the move paid a flat 25 here and another 20 into Opposing Speed Control, with
    // nothing asking whether the team can actually use it -- while `roomPlan`, computed in
    // `controlInner` immediately above this call, already answers exactly that. The two halves
    // of this file gave opposite answers about one team, which is the same defect `roomPlan`'s
    // own comment describes.
    //
    // MEASURED on a six holding one Trick Room setter against Sneasler's Unburden, Mega
    // Dragonite's 32 Speed and Milotic's Icy Wind -- three members the Room helps and three it
    // turns round. `roomPlan` returned `supported: false`, yet Speed scored 75.2, its best
    // component, and REMOVING the Trick Room dropped it to 57.8. The score paid 5.1 points of
    // team total for holding two mutually exclusive speed plans, so Auto Build built one.
    // `redundant` could not catch it: it is `max(0, setters - 1)`, which is 0 for a single
    // unsupported setter.
    //
    // WHAT IS WITHHELD, and what is not. Only the flat credit for YOUR OWN plan goes. The rest
    // of this component is the team's standing in a Trick Room regime whoever sets it --
    // `slowTeam * 8` and the OHKOs on the meta's own Room setters are facts about the team
    // against an OPPONENT's Room, and a team that cannot run its own is still judged under
    // theirs. So this withholds credit for a plan, never credit for a matchup.
    const ruleOn = speedPlanRuleOn(this.ev);
    const roomUnusable = ownTrickRoom && ruleOn
      && Boolean(this._v557RoomPlan) && !this._v557RoomPlan.supported;
    // AND THE SECOND HALF: A TEAM CANNOT RUN TWO SPEED PLANS IN ONE GAME.
    //
    // `supported` being true is not the same as the team committing to the Room. The six
    // measured above holds ONE setter, and `roomPlan` calls it supported (3 beneficiaries
    // against 2 harmed) -- yet `classifyArchetype` refuses to call it a Trick Room team at all,
    // because its gate wants 4 slow members behind a single setter. So `v465` returns the
    // NORMAL composition, and the flat credit for owning the move is paid into it in full.
    // Three parts of this file hold three different notions of whether this is a Trick Room
    // team, and the team is paid under the most generous one.
    //
    // WHAT COUNTS AS A COMPETING PLAN, and what does not. The first version of this scaled by
    // `fastTeam / team`, which was wrong: it charged a RECORDED, legitimate Trick Room six
    // (Indeedee-F / Hatterene / Incineroar / Gholdengo) 25% for holding one fast attacker, and
    // turned `run-trick-room-speed` red for the right reason. A fast Pokemon is not a plan --
    // real Room teams carry a flex slot. What makes two plans is the team INVESTING in both:
    //   * its own Tailwind,
    //   * a Speed-lowering move (Icy Wind, Electroweb, Thunder Wave: `dropStage`'s own map), or
    //   * a Speed-doubling Ability that this team actually switches on (V549's live boost map).
    // Each of those is a turn and a slot spent making the team FAST, which is what a Room
    // undoes. 25% of the own-Room credit per competing piece, capped at half: the Room is still
    // worth something to the slow half, and it is never worth all of it to a team hedging.
    const dropMoves = this.dropStage || {};
    const hasSpeedDrop = teamMons.some((m) => [...moveNames(m)].some((n) => dropMoves[n] !== undefined));
    // The boost map is a Map: `Object.keys` of one is always empty, so this read 0 for every team
    // and a live Sand Rush never counted as a competing plan here, while the Companion's
    // `competing_pieces` (reading V555's dict) always counted it.
    const liveDoublers = this._speedAbilityBoost instanceof Map ? this._speedAbilityBoost.size
      : Object.keys(this._speedAbilityBoost || {}).length;
    const competing = (ownTailwind ? 1 : 0) + (hasSpeedDrop ? 1 : 0) + Math.min(1, liveDoublers);
    // WEIGHED AGAINST THE ROOM'S OWN COMMITMENT, which is the correction the recorded suites
    // forced twice. A six carrying THREE Trick Room setters and one Icy Wind is a committed Room
    // team with a flex move, not a hedge -- `run-eval-vectors` holds exactly that team and went
    // red when this charged it. A six carrying ONE setter against an Icy Wind is the hedge. So
    // the test is whether the fast investment MATCHES OR EXCEEDS the Room investment; below that
    // the Room is plainly the plan and keeps all of its credit.
    const setters = Number(this._v557RoomPlan?.setters) || 0;
    const hedging = competing > 0 && setters > 0 && competing >= setters;
    const roomFactor = !ownTrickRoom || roomUnusable ? 0
      : ruleOn && hedging ? Math.max(0.5, 1 - 0.25 * competing) : 1;
    let trickRoom = clamp(OWN_TRICK_ROOM_CREDIT * roomFactor
      + slowTeam * 8 + trFactor + priorityMoves.length * 4);
    const ratio = outspeedTotal / Math.max(1, teamMons.length * metaCount);
    const standard = clamp(25 + fastTeam * 10 + Math.min(35, ratio * 70));
    let opposingTailwind = clamp((ownTailwind ? 22 : 0)
      + OWN_TRICK_ROOM_TAILWIND_CREDIT * roomFactor + twFactor + priorityMoves.length * 7);
    if (answersOn) {
      // V565: the setter removed before the Room goes up, then whoever still moves first in it.
      const answers = speedAnswersTerms({
        trAnswers, trickUsers: trickUsers.map((m) => this.ev.display(m)),
        slowFlags: teamMons.map((m) => this.finalSpeed(m) <= avg * 0.72),
        priorityFlags: teamMons.map((m) => priorityMembers.includes(m)),
      });
      trickRoom = clamp(OWN_TRICK_ROOM_CREDIT * roomFactor + answers.setterTerm + answers.firstTerm);
      opposingTailwind = clamp((ownTailwind ? 22 : 0) + OWN_TRICK_ROOM_TAILWIND_CREDIT * roomFactor
        + twFactor + priorityMembers.length * TAILWIND_PRIORITY_STEP);
      const names = (list) => list.map((m) => `${this.ev.display(m)} (${priorityOf(m).slice(0, 3).join(", ")})`).join(", ");
      trickLines.unshift(...answers.lines);
      if (priorityMembers.length) {
        tailwindLines.unshift(`Priority moves first into an opposing Tailwind: ${names(priorityMembers)}`
          + ` · worth ${pyFixed(priorityMembers.length * TAILWIND_PRIORITY_STEP, 1)} here.`);
      }
    }
    if (ownTrickRoom && !roomUnusable && roomFactor < 1) {
      const share = Math.round((1 - roomFactor) * 100);
      const note = `Trick Room shares this team with ${competing} way${competing === 1 ? "" : "s"} of`
        + ` making it FAST instead, so ${share}% of the credit for the Room is withheld: only one`
        + " speed plan can be run in a game.";
      trickLines.unshift(note);
      tailwindLines.unshift(note);
    }
    if (roomUnusable) {
      const slow = this._v557RoomPlan.beneficiaries;
      const note = `Trick Room is on the team but it cannot run it: only ${slow} slow attacker`
        + `${slow === 1 ? "" : "s"} would gain the turn order, so the Room is not counted as this`
        + " team's speed plan.";
      trickLines.unshift(note);
      tailwindLines.unshift(note);
    }
    const speed = {
      score: 0,
      trick_room: trickRoom,
      standard,
      opposing_tailwind: opposingTailwind,
      priority: clamp(priorityMoves.length * 18),
      priority_moves: priorityMoves,
      priority_lines: priorityLines,
      summary: `Top ${topMeta.length} meta · ${trickUsers.length} TR users · ${tailwindUsers.length} Tailwind users · Avg meta SPE ${roundInt(avg)}`,
      trick_lines: trickLines,
      tailwind_lines: tailwindLines,
      standard_lines: standardLines,
      trick_users: trickUsers.map((m) => this.ev.display(m)),
      tailwind_users: tailwindUsers.map((m) => this.ev.display(m)),
    };
    // v44
    speed.priority = clamp(priorityLines.length * 13 + priorityMoves.length * 7);
    speed.score = clamp(speed.standard * 0.36 + speed.opposing_tailwind * 0.27 + speed.trick_room * 0.22 + speed.priority * 0.15);
    return speed;
  }

  /** v51: raw Standard Speed with six-slot scaling; partial teams scale the rest. */
  v51(speed, team) {
    const teamMons = team.map(({ mon }) => mon);
    const topMeta = this.ev.topMeta(this.ev.settings.top_meta);
    const metaSpeeds = this.v51MetaMons(topMeta).map((m) => this.finalSpeed(m));
    if (teamMons.length && metaSpeeds.length) {
      let total = 0;
      const lines = [];
      const answersOn = speedAnswersRuleOn(this.ev);
      for (const mon of teamMons) {
        const spe = this.finalSpeed(mon);
        const outruns = metaSpeeds.filter((s) => spe > s).length;
        total += outruns;
        // V565: a doubled Speed says which Ability doubled it.
        const doubler = answersOn ? this.speedAbilityOf(mon) : null;
        const via = doubler ? ` (${doubler[0]} ${pyG(doubler[1])}× in ${doubler[2]})` : "";
        lines.push(`${this.ev.display(mon)}: SPE ${roundInt(spe)}${via} · outspeeds ${outruns}/${metaSpeeds.length} meta threats`);
      }
      speed.standard = clamp((100.0 * total) / Math.max(1.0, TEAM_SIZE * metaSpeeds.length));
      speed.standard_lines = lines;
    } else {
      speed.standard = 0.0;
      speed.standard_lines = ["No active team Pokémon or meta speed data available."];
    }
    const factor = Math.max(0, Math.min(1, teamMons.length / TEAM_SIZE));
    for (const k of ["trick_room", "opposing_tailwind", "priority"]) speed[k] = clamp((Number(speed[k]) || 0) * factor);
    speed.score = clamp(speed.standard * 0.42 + speed.opposing_tailwind * 0.24 + speed.trick_room * 0.2 + speed.priority * 0.14);
    // V565: the old sentence was false twice over. Standard Speed is NOT raw Speed only -- `v65`
    // adds the Speed-lowering moves and `v67` adds priority on top of the outspeed share -- and
    // "N Trick Room users" counts the META's setters, which read as the team's own.
    speed.summary = speedAnswersRuleOn(this.ev)
      ? speedSummarySentence(this.ev.settings.top_meta, (speed.trick_users || []).length)
      : `Top ${this.ev.settings.top_meta} Meta - ${(speed.trick_users || []).length} Trick Room users - Standard Speed uses raw Speed only, no priority moves.`;
    return speed;
  }

  disruptionMoves(entry) {
    return (entry.moves || []).map((m) => String(m ?? "").trim()).filter((m) => m && this.isSpeedDisruption(m));
  }

  /** v65: speed-disruption moves add to Standard Speed and anti-Tailwind. */
  v65(speed, team) {
    const lines = [];
    let mons = 0;
    let total = 0;
    for (const { entry, mon } of team) {
      const moves = this.disruptionMoves(entry);
      if (!moves.length) continue;
      mons += 1;
      total += moves.length;
      const notes = moves.slice(0, 3).map((m) => (this.dropStage[m] ? `${m} (${this.dropStage[m]} Spe)` : PARALYSIS_MOVES.has(m) ? `${m} (paralysis speed control)` : m));
      lines.push(`${this.ev.display(mon)}: speed disruption - ${notes.join(", ")}`);
    }
    if (lines.length) {
      speed.standard_lines = [...(speed.standard_lines || []), ...lines];
      speed.tailwind_lines = [...(speed.tailwind_lines || []), ...lines.map((l) => `${l} helps slow faster teams after it connects`)];
      const factor = Math.max(0, Math.min(1, team.length / TEAM_SIZE));
      const bonus = Math.min(24.0, mons * 7.5 + total * 2.5) * factor;
      speed.standard = clamp(speed.standard + bonus * 0.55);
      speed.opposing_tailwind = clamp(speed.opposing_tailwind + bonus);
      speed.score = clamp(speed.standard * 0.42 + speed.opposing_tailwind * 0.24 + speed.trick_room * 0.2 + speed.priority * 0.14);
      speed.summary = `${speed.summary || ""} - ${mons} speed-disruption Pokémon`;
      speed.speed_disruption_moves = lines;
    } else if (!speed.speed_disruption_moves) speed.speed_disruption_moves = [];
    return speed;
  }

  /** v67: priority becomes a Standard Speed bonus; the priority sub-score is retired. */
  v67(speed, team) {
    const lines = (speed.priority_lines || []).map(String).filter((l) => l.trim());
    const moves = (speed.priority_moves || []).map(String).filter((m) => m.trim());
    if (lines.length) {
      speed.standard_lines = [...(speed.standard_lines || []), `Priority pressure: ${lines.slice(0, 8).join(" · ")}`];
      const factor = Math.max(0, Math.min(1, team.length / TEAM_SIZE));
      speed.standard = clamp(speed.standard + Math.min(22.0, lines.length * 5.5 + moves.length * 1.5) * factor);
    }
    speed.priority_lines = [];
    speed.priority_moves = [];
    speed.priority = 0.0;
    speed.score = clamp(speed.standard * 0.46 + speed.opposing_tailwind * 0.27 + speed.trick_room * 0.27);
    return speed;
  }

  /** v68: the same disruption lines with the paralysis wording, where not already listed. */
  v68(speed, team) {
    const extra = [];
    for (const { entry, mon } of team) {
      const moves = this.disruptionMoves(entry);
      if (!moves.length) continue;
      const notes = moves.slice(0, 4).map((m) => (this.dropStage[m] ? `${m} (${this.dropStage[m]} Spe)` : PARALYSIS_MOVES.has(m) ? `${m} (paralysis)` : m));
      const line = `${this.ev.display(mon)}: speed disruption - ${notes.join(", ")}`;
      if (!extra.includes(line)) extra.push(line);
    }
    if (extra.length) {
      const std = [...(speed.standard_lines || [])];
      const existing = std.join("\n");
      for (const line of extra) if (!existing.includes(line)) std.push(line);
      speed.standard_lines = std;
      const tw = [...(speed.tailwind_lines || [])];
      const existingTw = tw.join("\n");
      for (const line of extra) {
        const twLine = `${line} helps against faster teams after it connects`;
        if (!existingTw.includes(twLine)) tw.push(twLine);
      }
      speed.tailwind_lines = tw;
    }
    return speed;
  }

  /** v358: Speed Abilities, credited only when their condition is on the team. */
  v358(speed, team) {
    const rows = team.map(({ entry, mon }) => ({
      name: String(mon.form_name || entry.form || entry.pokemon),
      item: String(entry.item || ""),
      ability: String(mon.ability || entry.ability || ""),
      ability_key: String(mon.ability || entry.ability || "").trim().toLowerCase(),
      move_keys: new Set((entry.moves || []).map((m) => String(m ?? "").trim().toLowerCase()).filter(Boolean)),
    }));
    const setters = {};
    for (const row of rows) {
      const field = V358_FIELD_SETTER_ABILITIES[row.ability_key];
      if (field) (setters[field] ||= []).push(`${row.name}'s ${row.ability}`);
      for (const move of [...row.move_keys].sort()) {
        const f = V358_FIELD_SETTER_MOVES[move];
        if (f) (setters[f] ||= []).push(`${row.name}'s ${pyTitle(move)}`);
      }
    }
    const lines = [];
    let enabled = 0;
    /** Of those, the ones Standard Speed already counted as real Speed. */
    let countedAsSpeed = 0;
    for (const row of rows) {
      const k = row.ability_key;
      if (V358_SPEED_ABILITIES[k]) {
        const [abilityName, condition, multiplier] = V358_SPEED_ABILITIES[k];
        const enablers = setters[condition] || [];
        if (enablers.length) {
          // V549: Standard Speed has ALREADY counted this Pokemon at its doubled Speed (see
          // `finalSpeed`), so it must not be paid a flat bonus there too -- that was the old
          // approximation, and keeping both credits one Ability twice. Opposing Tailwind is a
          // different matter: that component has no Speed term in it at all, only your own
          // Tailwind, your own Trick Room, OHKOs on the Tailwind setters and priority. There
          // is nothing there for the doubled Speed to have improved, so the flat credit stays.
          enabled += 1;
          if (speedAbilityRuleOn(this.ev)) countedAsSpeed += 1;
          lines.push(`${row.name}: ${abilityName} reaches ${pyG(multiplier)}× Speed in ${condition} with ${enablers.slice(0, 2).join(", ")}`);
        } else lines.push(`${row.name}: ${abilityName} needs ${condition}; no setter is currently selected`);
        continue;
      }
      if (k === "speed boost") {
        enabled += 1;
        lines.push(`${row.name}: Speed Boost raises Speed after each completed turn`);
      } else if (k === "unburden") {
        enabled += 1;
        lines.push(`${row.name}: Unburden doubles Speed after ${row.item || "an item"} is consumed or lost`);
      } else if (k === "quick feet") {
        lines.push(`${row.name}: Quick Feet raises Speed only while statused`);
      } else if (["motor drive", "rattled", "weak armor", "steam engine"].includes(k)) {
        const condition = {
          "motor drive": "an Electric-type hit",
          rattled: "a Bug-, Dark-, or Ghost-type hit or Intimidate",
          "weak armor": "a physical hit",
          "steam engine": "a Fire- or Water-type hit",
        }[k];
        lines.push(`${row.name}: ${row.ability} raises Speed after ${condition}`);
      }
    }
    if (lines.length) {
      speed.standard_lines = [...lines, ...(speed.standard_lines || [])];
      speed.speed_ability_lines = lines;
      if (speedAnswersRuleOn(this.ev)) {
        // V565: the same Abilities, where they decide a speed war against a Tailwind. Worded
        // apart from the Standard Speed line on purpose: `dedupeLines` drops a repeat across
        // the lists, and the Trick Room path would otherwise lose it from Standard Speed.
        const tw = lines.map((line) => `Against an opposing Tailwind -- ${line}`);
        speed.tailwind_lines = [...tw, ...(speed.tailwind_lines || [])];
      }
      if (enabled) {
        const bonus = Math.min(22.0, enabled * 7.0);
        const standardBonus = Math.min(22.0, Math.max(0, enabled - countedAsSpeed) * 7.0);
        speed.standard = clamp(speed.standard + standardBonus);
        speed.opposing_tailwind = clamp(speed.opposing_tailwind + bonus * 0.45);
        // V555 half two: and the Speed term this component never had, out of the count `v42`
        // computed and threw away. Paid to a team with a live Speed Ability of its own and to
        // no other -- `enabled` is that gate, and it is v358's own, which is why the term sits
        // here and not in v42. Unburden and Speed Boost are inside it: they are live Speed
        // Abilities in v358's sense, they keep the flat credit, and the Companion pays them
        // the same way (`apply` runs on `doublers or enabled_count`).
        if (speedAbilityRuleOn(this.ev)) {
          const counts = this._v555TailwindOutspeed || { matchups: 0, pairs: 0, metaCount: 0 };
          const term = outspeedTerm(counts.matchups);
          if (term > 0) {
            speed.opposing_tailwind = clamp(speed.opposing_tailwind + term);
            const sentence = `Outruns a Tailwinded Top ${counts.metaCount} in ${counts.matchups} of ${counts.pairs} matchups, worth ${term.toFixed(1)} here.`;
            if (!(speed.tailwind_lines || []).some((line) => String(line) === sentence)) {
              speed.tailwind_lines = [sentence, ...(speed.tailwind_lines || [])];
            }
          }
        }
        speed.score = clamp(speed.standard * 0.46 + speed.opposing_tailwind * 0.27 + speed.trick_room * 0.27);
      }
    } else if (!speed.speed_ability_lines) speed.speed_ability_lines = [];
    return speed;
  }

  /** v42 through v358 in order (the app's "normal" Speed Control). */
  normal(team) {
    let speed = this.v42(team);
    speed = this.v51(speed, team);
    speed = this.v65(speed, team);
    speed = this.v67(speed, team);
    speed = this.v68(speed, team);
    return this.v358(speed, team);
  }

  /** v465's repeated-label clean-up, over the four line lists in its order. */
  static dedupeLines(speed) {
    const seen = new Set();
    for (const k of ["trick_lines", "tailwind_lines", "standard_lines", "priority_lines"]) {
      const unique = [];
      for (const line of speed[k] || []) {
        const n = String(line ?? "").trim().toLowerCase();
        if (!n || seen.has(n)) continue;
        seen.add(n);
        unique.push(String(line));
      }
      speed[k] = unique;
    }
    return speed;
  }

  /** v465: a Trick Room archetype is scored under its own Trick Room. */
  v465(team, { profiles, features }) {
    const speed = this.normal(team);
    const [, archetype] = classifyArchetype(features);
    if (archetype !== "trick room") return TeamSpeed.dedupeLines(speed);
    const setters = Number(features.trick_room_setters) || 0;
    const ownSpeeds = profiles.filter((p) => p.has_damage || p.damage_pressure).map((p) => [String(p.name || "Pokemon"), Number(p.effective_speed ?? p.speed ?? 0) || 0]);
    const metrics = trickRoomSpeedMetrics(ownSpeeds, this.synergy.metaSpeedRows(), setters, Number(features.slow_attackers) || 0, Number(features.team) || team.length);
    if (!this.ev.scoreRules) {
      // Before V512: the measured Trick Room number was the whole score, and the other
      // three parts were written as 0 with no lines at all.
      Object.assign(speed, {
        score: metrics.score, trick_room: metrics.score, standard: 0.0, opposing_tailwind: 0.0, priority: 0.0,
        trick_lines: metrics.lines, tailwind_lines: [], standard_lines: [], priority_lines: [], speed_ability_lines: [],
        trick_users: ["Own Trick Room plan"], tailwind_users: ["Not part of Trick Room scoring"],
        archetype_speed_mode_v465: "trick_room",
        summary: `Trick Room archetype · ${pyG(metrics.coverage)}% of selected Top-X speed matchups favor your attackers under Trick Room · ${setters} setter(s).`,
      });
      return speed;
    }
    // V512 (score_composition_v512.compose_trick_room_speed): Standard Speed and Opposing
    // Speed Control keep the values and the lines the general path gave them; only Trick
    // Room is replaced by V494's measured coverage, and the score is the three weighted.
    const [trW, twW, stdW] = TRICK_ROOM_WEIGHTS;
    Object.assign(speed, {
      trick_room: clamp(metrics.score),
      trick_lines: metrics.lines.map(String),
      score: clamp(clamp(metrics.score) * trW + Number(speed.opposing_tailwind || 0) * twW + Number(speed.standard || 0) * stdW),
      archetype_speed_mode_v465: "trick_room",
      summary: `Trick Room archetype · ${pyG(metrics.coverage)}% of selected Top-X speed matchups favor your attackers under Trick Room · ${setters} setter(s). Scored as Trick Room ${pyG(trW)} · Opposing Speed Control ${pyG(twW)} · Standard Speed ${pyG(stdW)}.`,
    });
    return TeamSpeed.dedupeLines(speed);
  }

  /**
   * TeamAnalysisPanel.speed_control (team_strategy outermost).
   * @param {Array<{entry, mon}>} team  filled slots, Exclude Pokemon applied
   * @param {object} context  {profiles: synergy profiles, features: archetype features}
   */
  control(team, context) {
    // V571 (builder/ko-odds-items.js): the whole Speed score runs on the base's KO odds, as the
    // app's `install_speed_scope` runs `speed_control` inside `raw_odds()`. Its setter knock-outs
    // (v42, V565) ask what removing a Tailwind or Trick Room setter means, and V565 counts two
    // OHKO-capable members as a removal -- with a Sash that is right, because the first hit breaks
    // it. Let in, the item-aware odds moved Speed 1.6-9.7 points on six of the owner's teams in the
    // app, and 5.4 on tests/run-ko-odds-items.mjs's team here (51.16 -> 45.76).
    const scoped = () => {
      // V549: held for the length of this run, so every Speed comparison inside it is made at the
      // Speed the Pokemon really has. Cleared in `finally`: a stale map would boost the next
      // team's Pokemon, and the instance outlives the call.
      this._speedAbilityBoost = this.speedAbilityBoosts(team);
      try {
        return this.controlInner(team, context);
      } finally {
        this._speedAbilityBoost = null;
        this._v555TailwindOutspeed = null;
        this._v557RoomPlan = null;
      }
    };
    return typeof this.ev?.rawOdds === "function" ? this.ev.rawOdds(scoped) : scoped();
  }

  controlInner(team, context) {
    const fit = roomPlan(context.profiles, this.synergy.metaSpeedRows(), this.ev.engine);
    // V557: `v42` needs this verdict and is handed only the team, so it travels on the instance
    // the way the V549 boost map and the V555 counts do. Cleared in `control()`'s `finally`.
    this._v557RoomPlan = fit;
    const speed = fit.supported ? this.v465(team, context) : this.normal(team);
    speed.room_plan = fit;
    if (fit.redundant) {
      speed.score = Math.max(0, speed.score - 8 * fit.redundant);
      speed.summary = `${speed.summary || ""} Extra Trick Room setters lack slow attacking partners.`;
    }
    return speed;
  }
}
