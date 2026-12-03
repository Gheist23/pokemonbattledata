// V577: THE TURN ENGINE SELF-INFLICTS ITS HOLDER'S ORB, and the damage engine is told.
//
//   node tests/run-rollout-status-items.mjs
//
// V576 statused every Pokemon the four scores are measured on and stopped there. A rollout is
// not a described board -- it simulates turns, and in the game a Toxic Orb badly poisons its
// holder at the END of the turn it is first held. `builder/rollout-status-items.js` carries the
// whole reasoning; what this suite pins is that the rule is paid for as well as granted.
//
// MEASURED BEFORE THE RULE WAS WRITTEN. A status landed mid-run could not change a single
// damage number, because `moveHit`'s cache key carries the DEFENDER's live condition and the
// attacker's only through `att.id` -- a unit built once out of `mon.status`:
//
//     Zangoose @ Toxic Orb   clean    on the BOARD      landed mid-run
//       Facade               0.1693   0.6717 (3.968x)   0.1693 (1.000x)
//     Conkeldurr @ Flame Orb
//       Drain Punch          0.2130   0.3093 (1.452x)   0.2130 (1.000x)
//
// while the COST was charged in full either way. Inflicting the orb without the twin would have
// been a penalty, not the game's rule, so the twin is half of this release and the suite checks
// both halves of every claim: the turn it lands, the gain from the turn after, and the HP.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TournamentTest, TOURNAMENT_STATUS_ITEMS, tournamentStatusItemsOption } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import { ITEM_STATUS } from "../builder/status-items.js";
import {
  ORB_IMMUNITY, ROLLOUT_ITEM_STATUS, ROLLOUT_STATUS_ITEMS, ROLLOUT_STATUS_ITEMS_STAMP,
  orbStatusOf, rolloutItemKey, rolloutStatusItemsOption,
} from "../builder/rollout-status-items.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const near = (label, got, want, tol, detail = "") =>
  ok(label, Math.abs(got - want) <= tol, `${got} vs ${want} +-${tol}${detail ? ` (${detail})` : ""}`);

const appData = read("data", "builder", "app-data.json");
const effects = read("data", "builder", "move-effects.json");
const metaDoubles = read("data", "builder", "meta-doubles.json");
const knownRaw = read("data", "builder", "known-teams.json");

/** The live rules, exactly as `analysis-worker.js` builds them for /play/ and /solver/. */
const LIVE_RULES = {
  effects, liveHpRule: 1, chargeRule: 1, berryRule: 1, stagesRule: 1, confusionRule: 1, ppRule: 1,
  rberryRule: 1, bailRule: 1, shieldRule: 1, fieldTurnsRule: 1, abilityOpsRule: 1, hazardsRule: 1,
  pivotRule: 1, selfRollRule: 1, actionRollRule: 1, selfStatRule: 1, lastResortRule: 1,
  commanderRule: 1, statusItemsRule: 1,
};

function makeSolver(extra = {}) {
  const engine = new DamageEngine(appData);
  const ev = new TeamEvaluator(null, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }));
  ev.setMetaRecords(metaDoubles.pokemon || []);
  const evaluation = new TeamEvaluation(ev);
  const t = new TournamentTest(evaluation, new KnownTeams(knownRaw), new TeamSuggestions(evaluation),
    { ...LIVE_RULES, ...extra });
  return new Solver(t);
}

const set = (species, item, ability, nature, moves, bonuses) => ({
  species, form: species, item, ability, nature, moves, bonuses: [...bonuses],
});

/** The set V576 was found on: Toxic Boost AND Facade, both of which read the status. */
const ZANGOOSE = set("Zangoose", "Toxic Orb", "Toxic Boost", "Adamant",
  ["Facade", "Close Combat", "Quick Attack", "Protect"], [2, 32, 0, 0, 0, 32]);
/** The other live orb holder: #85 on the Doubles ladder, a Flame Orb in 87% of its games. */
const CONKELDURR = set("Conkeldurr", "Flame Orb", "Guts", "Adamant",
  ["Drain Punch", "Mach Punch", "Knock Off", "Protect"], [32, 32, 0, 0, 0, 2]);
/** THE SAME ZANGOOSE WITHOUT THE ORB, so the rule's own doing can be told from the set's. */
const ZANGOOSE_BAND = set("Zangoose", "Choice Band", "Toxic Boost", "Adamant",
  ["Facade", "Close Combat", "Quick Attack", "Protect"], [2, 32, 0, 0, 0, 32]);
/** A Fire type holding a Flame Orb: the orb fires and the burn does not land. */
const FIRE = set("Incineroar", "Flame Orb", "Intimidate", "Careful",
  ["Flare Blitz", "Fake Out", "Knock Off", "Parting Shot"], [32, 0, 2, 0, 32, 0]);
/** A Steel type holding a Toxic Orb, the same question on the other slot. */
const STEEL = set("Metagross", "Toxic Orb", "Clear Body", "Adamant",
  ["Meteor Mash", "Bullet Punch", "Earthquake", "Protect"], [2, 32, 0, 0, 0, 32]);
/**
 * SOMETHING THAT SURVIVES THE HIT. `deal` caps damage at what the target has left, so a hit
 * that would knock the target out reads as a whole bar whether it was boosted or not -- the
 * same trap `run-cure-status.mjs` records paying for.
 */
const TANK = set("Dondozo", "", "Unaware", "Impish",
  ["Wave Crash", "Earthquake", "Protect", "Curse"], [32, 0, 32, 0, 2, 0]);
const WALL = set("Amoonguss", "", "Regenerator", "Calm",
  ["Spore", "Pollen Puff", "Rage Powder", "Protect"], [32, 0, 2, 0, 32, 0]);

const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });
const boardOf = (ours, theirs, field = {}) => ({ sides: [ours, theirs], field });

function boardWith(attacker, extra = {}, rules = {}) {
  const s = makeSolver(rules);
  const state = s.buildState(boardOf(
    [row(attacker, { front: true, ...extra }), row(WALL, { front: true })],
    [row(TANK, { front: true }), row(WALL, { front: true })]));
  return { s, state, m: state.active[0][0], target: state.active[1][0] };
}

/**
 * One scripted turn at a time: price slot 0, then end the turn exactly as a played turn does
 * (`TournamentTest.endOfTurn` then `Solver.residual`, which is the split the engine's own
 * comments record -- asking only one of them is how a suite once asserted that a board poison
 * chipped from `endOfTurn`).
 */
function turns(attacker, count, rules = {}, extra = {}) {
  const { s, state, m, target } = boardWith(attacker, extra, rules);
  const out = [];
  for (let i = 1; i <= count; i += 1) {
    const before = m.hp;
    // READ BEFORE THE TURN IS ENDED, which is the question: what was this Pokemon when its move
    // was priced? The orb fires at the FOOT of `endOfTurn`, so reading afterwards would show
    // turn one carrying a status turn one's damage was not priced with.
    const was = { told: String(m.u.mon.status || ""), baked: String(m.bakedStatus || "") };
    const hit = s.t.hitOn(m, target, 0, state.board);
    s.t.endOfTurn(state.active, null, state.board);
    s.residual(state);
    out.push({
      turn: i, frac: hit?.frac || 0, paid: before - m.hp,
      told: was.told, baked: was.baked,
      after: String(m.bakedStatus || ""), toldAfter: String(m.u.mon.status || ""),
      slot: { ...m.st },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. THE TABLE IS V576'S, TRANSLATED -- not a second copy
// ---------------------------------------------------------------------------

ok("the rule is a version", ROLLOUT_STATUS_ITEMS === 1, String(ROLLOUT_STATUS_ITEMS));
ok("the Tournament Test opts out by constant", TOURNAMENT_STATUS_ITEMS === 0, String(TOURNAMENT_STATUS_ITEMS));
ok("the stamp is named", ROLLOUT_STATUS_ITEMS_STAMP === "rollout_status_items", ROLLOUT_STATUS_ITEMS_STAMP);
ok("every item V576 statuses is in the turn model's table too",
  Object.keys(ITEM_STATUS).every((item) => Boolean(ROLLOUT_ITEM_STATUS[rolloutItemKey(item)])),
  `${Object.keys(ITEM_STATUS)} vs ${Object.keys(ROLLOUT_ITEM_STATUS)}`);
ok("...and nothing else is", Object.keys(ROLLOUT_ITEM_STATUS).length === Object.keys(ITEM_STATUS).length);
for (const [item, status] of Object.entries(ITEM_STATUS)) {
  const seat = orbStatusOf(item);
  ok(`${item} keeps V576's own label`, seat?.status === status, `${seat?.status} vs ${status}`);
  ok(`...and names a slot the turn model has`, Boolean(seat?.slot), String(seat?.slot));
}
ok("Toxic Orb pins tox and Flame Orb brn",
  orbStatusOf("Toxic Orb")?.slot === "tox" && orbStatusOf("Flame Orb")?.slot === "brn");
ok("an item that statuses nothing says so", orbStatusOf("Leftovers") === null);
ok("Life Orb is not an orb that statuses", orbStatusOf("Life Orb") === null);
// THE IMMUNITY IS THE ORB'S OWN QUESTION, and Guts and Poison Heal are not immunities.
ok("Guts is not in the orb's burn immunity", !ORB_IMMUNITY.brn.ability.has("guts"));
ok("Poison Heal is not in the orb's poison immunity", !ORB_IMMUNITY.tox.ability.has("poisonheal"));
ok("...and a Fire type is", ORB_IMMUNITY.brn.types.includes("Fire"));
ok("...and Poison and Steel are", ORB_IMMUNITY.tox.types.includes("Poison") && ORB_IMMUNITY.tox.types.includes("Steel"));

// The flag reader, which is what a recorded vector is replayed through.
ok("an absent rule is the caller's default", rolloutStatusItemsOption(undefined, 1) === 1);
ok("...and 0 / off / false are off", [0, "0", "off", "false", false, "no"].every((v) => rolloutStatusItemsOption(v, 1) === 0));
ok("the engine's own reader defaults to the published 0", tournamentStatusItemsOption(undefined) === TOURNAMENT_STATUS_ITEMS);
ok("...and takes a 1", tournamentStatusItemsOption(1) === 1);

// ---------------------------------------------------------------------------
// 2. THE TIMING IS THE GAME'S: turn one is clean, turn two onwards is not
// ---------------------------------------------------------------------------

const zan = turns(ZANGOOSE, 4);
ok("the orb has not fired while turn one's move is priced", zan[0].baked === "", zan[0].baked);
ok("...and by the end of turn one it has", zan[0].after === "tox", zan[0].after);
ok("...so turn two is priced poisoned", zan[1].baked === "tox", zan[1].baked);
ok("...and the damage engine is told", zan[1].told === "Badly Poisoned", zan[1].told);
near("turn one's Facade is the CLEAN number", zan[0].frac, 0.1693, 5e-4);
near("turn two's Facade is the poisoned one", zan[1].frac, 0.6717, 5e-4);
ok("...which is the 3.97x V576 measured on the board",
  Math.abs(zan[1].frac / zan[0].frac - 3.968) <= 0.01, String(zan[1].frac / zan[0].frac));
ok("the move does not change again after that", Math.abs(zan[3].frac - zan[1].frac) <= 1e-9);
// AND THE COST. The landing turn is free, which is the half a rule that only pays would skip.
near("nothing is paid on the turn the orb lands", zan[0].paid, 0, 1e-9);
near("a sixteenth per turn elapsed from the turn after", zan[1].paid, 2 / 16, 1e-9);
near("...and it ramps", zan[2].paid, 3 / 16, 1e-9);
near("...and ramps again", zan[3].paid, 4 / 16, 1e-9);

const conk = turns(CONKELDURR, 4);
ok("a Flame Orb fires at the same moment", conk[0].baked === "" && conk[0].after === "brn",
  `${conk[0].baked} then ${conk[0].after}`);
near("turn one's Drain Punch is the clean number", conk[0].frac, 0.2130, 5e-4);
near("turn two's is Guts'", conk[1].frac, 0.3093, 5e-4);
near("nothing is paid on the landing turn", conk[0].paid, 0, 1e-9);
near("a sixteenth a turn after it", conk[1].paid, 1 / 16, 1e-9);
near("...every turn, not a ramp", conk[3].paid, 1 / 16, 1e-9);
// ONE SIXTEENTH AND NOT TWO. `st.brn` and `m.burn` are both set, and the slot's own chip stands
// down for a baked condition -- which is the defect `run-cure-status.mjs` was written for.
ok("the burn is paid ONCE, not by both representations", conk[2].paid <= 1 / 16 + 1e-9, String(conk[2].paid));

// ---------------------------------------------------------------------------
// 3. IT IS NOT A BUFF: the same Pokemon without the orb gains nothing, and a
//    Flame Orb on a holder with no Guts LOSES it half its physical attack
// ---------------------------------------------------------------------------

const band = turns(ZANGOOSE_BAND, 3);
ok("a Choice Band Zangoose is never statused", band.every((t) => t.after === ""), band.map((t) => t.after).join("/"));
ok("...and never pays a chip", band.every((t) => Math.abs(t.paid) <= 1e-9), band.map((t) => t.paid).join("/"));
ok("...and its Facade never moves", Math.abs(band[2].frac - band[0].frac) <= 1e-9);

/**
 * THE LOSS, which is what makes this a rule and not a thumb on the scale: a Flame Orb on a
 * physical attacker with no Guts halves its Attack, and the engine hands it that.
 */
{
  const BURNT = set("Garchomp", "Flame Orb", "Rough Skin", "Adamant",
    ["Dragon Claw", "Earthquake", "Rock Slide", "Protect"], [2, 32, 0, 0, 0, 32]);
  const CLEAN = set("Garchomp", "Leftovers", "Rough Skin", "Adamant",
    ["Dragon Claw", "Earthquake", "Rock Slide", "Protect"], [2, 32, 0, 0, 0, 32]);
  const burnt = turns(BURNT, 3);
  const clean = turns(CLEAN, 3);
  ok("a Flame Orb Garchomp is burned from turn two", burnt[1].baked === "brn", burnt[1].baked);
  near("...and turn one's Dragon Claw is the clean one", burnt[0].frac, clean[0].frac, 1e-9);
  ok("...and turn two's is HALF of it, because that is what a burn does",
    Math.abs(burnt[1].frac / clean[1].frac - 0.5) <= 0.01, String(burnt[1].frac / clean[1].frac));
  ok("...and it pays the sixteenth as well", Math.abs(burnt[2].paid - 1 / 16) <= 1e-9, String(burnt[2].paid));
  ok("the unburned one pays nothing", Math.abs(clean[2].paid) <= 1e-9, String(clean[2].paid));
}

// ---------------------------------------------------------------------------
// 4. AND IT ASKS WHETHER THE STATUS LANDS
// ---------------------------------------------------------------------------

const fire = turns(FIRE, 3);
ok("a Fire type holding a Flame Orb is not burned", fire.every((t) => t.after === ""), fire.map((t) => t.after).join("/"));
ok("...and pays nothing for it", fire.every((t) => Math.abs(t.paid) <= 1e-9));
const steel = turns(STEEL, 3);
ok("a Steel type holding a Toxic Orb is not poisoned", steel.every((t) => t.after === ""), steel.map((t) => t.after).join("/"));
ok("...and pays nothing for it", steel.every((t) => Math.abs(t.paid) <= 1e-9));

// A BOARD THAT HAS ALREADY DECIDED IS NEVER OVERWRITTEN, which is V576's own precedence and
// the reader's dropdown on the Solver page.
{
  const already = turns(ZANGOOSE, 2, {}, { status: "burn" });
  ok("a reader who says 'burned' keeps a burned Zangoose", already[0].baked === "brn", already[0].baked);
  ok("...and the orb does not poison it as well",
    (already[1].slot.tox || 0) === 0 && already[1].baked === "brn",
    JSON.stringify(already[1].slot));
}

// ---------------------------------------------------------------------------
// 5. THE RULE OFF IS THE WORLD BEFORE IT -- and this is the half that proves
//    the suite can fail. Every number above comes back to the clean one.
// ---------------------------------------------------------------------------

const offZan = turns(ZANGOOSE, 4, { statusItemsRule: 0 });
ok("with the rule off no orb ever fires", offZan.every((t) => t.baked === "" && t.after === ""), offZan.map((t) => t.after).join("/"));
ok("...the damage engine is never told", offZan.every((t) => t.told === "" && t.toldAfter === ""));
ok("...Facade stays at its clean number all game",
  offZan.every((t) => Math.abs(t.frac - offZan[0].frac) <= 1e-9), offZan.map((t) => t.frac).join("/"));
near("...and it is exactly the number the rule's own turn one gives", offZan[0].frac, zan[0].frac, 1e-9);
ok("...and nothing is paid", offZan.every((t) => Math.abs(t.paid) <= 1e-9), offZan.map((t) => t.paid).join("/"));
const offConk = turns(CONKELDURR, 3, { statusItemsRule: 0 });
ok("the same for a Flame Orb", offConk.every((t) => t.after === "" && Math.abs(t.paid) <= 1e-9));
// The DEFAULT is off, which is what keeps every other suite's numbers where they are.
{
  const dflt = turns(ZANGOOSE, 2, { statusItemsRule: undefined });
  ok("an unstamped caller gets the published default, which is off",
    dflt.every((t) => t.after === ""), dflt.map((t) => t.after).join("/"));
}

// ---------------------------------------------------------------------------
// 6. THE TWIN IS A UNIT OF ITS OWN, so no existing cache key moves
// ---------------------------------------------------------------------------

{
  const { s, m } = boardWith(ZANGOOSE);
  const base = m.u;
  const twin = s.t.statusUnit(base, "Badly Poisoned");
  ok("a status twin is a different unit", twin && twin !== base);
  ok("...with an id of its own, which is what the damage cache is keyed on", twin.id !== base.id,
    `${twin?.id} vs ${base.id}`);
  ok("...and a key of its own", twin.key !== base.key && twin.key.includes("st:"), String(twin?.key));
  ok("...carrying the status", String(twin.mon.status) === "Badly Poisoned", String(twin?.mon?.status));
  ok("...and nothing else changed", twin.mon.item === base.mon.item && twin.mon.ability === base.mon.ability);
  ok("...built once and cached on the base", s.t.statusUnit(base, "Badly Poisoned") === twin);
  ok("the base is untouched", String(base.mon.status || "") === "");
  ok("a twin of a status it already has is refused", s.t.statusUnit(twin, "Badly Poisoned") === null);
}

// ---------------------------------------------------------------------------
// 7. THE COMPANION RUNS THE SAME RULE
// ---------------------------------------------------------------------------

{
  // The main checkout first, then the session worktrees -- so this half runs while the app's
  // branch is still unmerged as well as after it lands.
  const tool = join(root, "..", "..", "pct_tool94");
  const candidates = [join(tool, "pokemon_champions_tool", "rollout_status_items_v577.py")];
  try {
    const trees = join(tool, ".claude", "worktrees");
    for (const name of readdirSync(trees)) {
      candidates.push(join(trees, name, "pokemon_champions_tool", "rollout_status_items_v577.py"));
    }
  } catch { /* no worktrees: the main checkout is the only place to look */ }
  let text = "";
  for (const path of candidates) {
    try {
      text = readFileSync(path, "utf8");
      break;
    } catch { /* try the next */ }
  }
  if (!text) {
    console.log("note: the Companion checkout is not beside the site, so its half is unchecked");
  } else {
    ok("the app stamps the same key", text.includes(`STAMP_KEY = "${ROLLOUT_STATUS_ITEMS_STAMP}"`));
    ok("...at the same version", text.includes(`RULE_VERSION = ${ROLLOUT_STATUS_ITEMS}`));
    // The app derives its table from V576's as well, so neither side writes a second one.
    ok("...and derives its table from V576's rather than writing one",
      text.includes("from .status_items_v576 import ITEM_STATUS"));
    ok("...and its Toxic Boost is read off the Damage Calculator, not pinned",
      text.includes("def calculator_toxic_boost"));
  }
}

// ---------------------------------------------------------------------------

if (failures.length) {
  console.log(`FAIL  ${failures.length} of ${checked}`);
  for (const line of failures) console.log(`  - ${line}`);
  process.exitCode = 1;
} else {
  console.log(`ok  ${checked} checks`);
}
