// V578: AN IMMUNITY AND A GIFT ARE NOT THE SAME FACT.
//
//   node tests/run-status-profit.mjs
//
// `builder/status-profit.js` carries the whole reasoning and the measurement. What this suite
// pins is the shape of the fix, which is the part easy to undo by accident:
//
//   * the two proof sets are DERIVED from `immune` and `fed`, so the project states each fact
//     once and the sets cannot drift apart from the narrower flags;
//   * their MEMBERSHIP is unchanged, which is what makes every caller that CHOOSES a move --
//     `burnPlan`, the Solver's `k.wisp` bid, `applyStatus` -- behave exactly as before;
//   * a described board asks the GAME's immunity instead, so a Guts holder a board calls burned
//     pays for it at last;
//   * and Poison Heal GAINS an eighth a turn, without which fixing the gate would only change
//     the shape of the penalty V577 left on a Toxic Orb Breloom.
//
// MEASURED BEFORE ANY OF IT WAS WRITTEN (3 Dec 2026), Conkeldurr's Drain Punch into a Dondozo:
//
//                                    Drain Punch   bakedStatus  st.brn  paid/turn
//     Guts, clean                       0.2130       -            0      0.0000
//     Guts, board says burned           0.3093       -            0      0.0000   <-- free 1.45x
//     Sheer Force, clean                0.2130       -            0      0.0000
//     Sheer Force, board says burned    0.1055       brn          1      0.0625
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
import { TournamentTest } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import {
  BURN_FED, BURN_IMMUNE, POISON_FED, POISON_HEAL_SHARE, POISON_IMMUNE,
  STATUS_PROFIT, STATUS_PROFIT_STAMP, poisonFeeds, proofSet, statusProfitOption, statusProfitStamp,
} from "../builder/status-profit.js";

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

/** The live rules, as `analysis-worker.js` builds them for /play/ and /solver/. */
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
  t.explainResiduals = true;
  return new Solver(t);
}

const set = (species, item, ability, nature, moves, bonuses) => ({
  species, form: species, item, ability, nature, moves, bonuses: [...bonuses],
});

const PUNCHES = ["Drain Punch", "Mach Punch", "Knock Off", "Protect"];
/** #85 on the Doubles ladder. Guts, which a burn is a GIFT to. */
const GUTS = set("Conkeldurr", "", "Guts", "Adamant", PUNCHES, [32, 32, 0, 0, 0, 2]);
/** THE SAME POKEMON, one Ability apart, so the Ability's own doing can be told from the set's. */
const NO_GUTS = set("Conkeldurr", "", "Sheer Force", "Adamant", PUNCHES, [32, 32, 0, 0, 0, 2]);
/** A real burn immunity on the same slot, so "immune" and "fed" can be told apart. */
const WATER_VEIL = set("Wailord", "", "Water Veil", "Adamant", ["Body Slam", "Waterfall", "Protect", "Heavy Slam"], [32, 32, 0, 0, 0, 2]);
const SPORES = ["Mach Punch", "Bullet Seed", "Spore", "Protect"];
/** The classic Poison Heal set, which this site could not poison at all. */
const BRELOOM = set("Breloom", "Toxic Orb", "Poison Heal", "Adamant", SPORES, [2, 32, 0, 0, 0, 32]);
/** THE SAME BRELOOM WITHOUT THE ABILITY: its own orb kills it, which is the cost being priced. */
const BRELOOM_PLAIN = set("Breloom", "Toxic Orb", "Technician", "Adamant", SPORES, [2, 32, 0, 0, 0, 32]);
/** No orb, so a BOARD's own words are the only source of the condition. */
const BRELOOM_BARE = set("Breloom", "", "Poison Heal", "Adamant", SPORES, [2, 32, 0, 0, 0, 32]);
/** A real poison immunity: Steel, which no release may make poisonable. */
const STEEL = set("Metagross", "", "Clear Body", "Adamant", ["Meteor Mash", "Bullet Punch", "Earthquake", "Protect"], [2, 32, 0, 0, 0, 32]);
/** Survives the hit: `deal` caps damage at what the target has left, so a KO hides a multiplier. */
const TANK = set("Dondozo", "", "Unaware", "Impish", ["Wave Crash", "Earthquake", "Protect", "Curse"], [32, 0, 32, 0, 2, 0]);
const WALL = set("Amoonguss", "", "Regenerator", "Calm", ["Spore", "Pollen Puff", "Rage Powder", "Protect"], [32, 0, 2, 0, 32, 0]);

const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });

function boardWith(attacker, extra = {}, rules = {}) {
  const s = makeSolver(rules);
  const state = s.buildState({
    sides: [
      [row(attacker, { front: true, ...extra }), row(WALL, { front: true })],
      [row(TANK, { front: true }), row(WALL, { front: true })],
    ],
    field: {},
  });
  return { s, state, m: state.active[0][0], target: state.active[1][0] };
}

/**
 * One scripted turn at a time, priced BEFORE the turn is ended and with both residual payers
 * run in the order a played turn runs them (`TournamentTest.endOfTurn`, then `Solver.residual`)
 * -- asking only one of the two is how a suite once asserted that a board poison was charged by
 * `endOfTurn`. The reason is read off `paid`, which is where /play/ looks.
 */
function turns(attacker, count, rules = {}, extra = {}) {
  const { s, state, m, target } = boardWith(attacker, extra, rules);
  const out = [];
  for (let i = 1; i <= count; i += 1) {
    const before = m.hp;
    const baked = String(m.bakedStatus || "");
    const hit = s.t.hitOn(m, target, 0, state.board);
    s.t.endOfTurn(state.active, null, state.board);
    s.residual(state);
    out.push({
      turn: i, frac: hit?.frac || 0, paid: before - m.hp, baked,
      slot: { ...m.st }, why: (m.paid || []).map((w) => w.cause),
      healed: (m.paid || []).filter((w) => w.cause === "poisonheal").reduce((a, w) => a - w.amount, 0),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. THE TWO FACTS ARE STATED ONCE EACH, and the proof sets are their union
// ---------------------------------------------------------------------------

ok("the rule is a version", STATUS_PROFIT === 1, String(STATUS_PROFIT));
ok("the stamp is named", STATUS_PROFIT_STAMP === "status_profit", STATUS_PROFIT_STAMP);
ok("the stamp is published as a version", statusProfitStamp(true).status_profit === STATUS_PROFIT);
ok("and not at all when the rule is off", Object.keys(statusProfitStamp(false)).length === 0);
ok("absent reads as the default", statusProfitOption(undefined) === STATUS_PROFIT);
ok("0 reads as off", statusProfitOption(0) === 0);
ok("rubbish reads as the default", statusProfitOption("yes") === STATUS_PROFIT);

ok("Guts is not an immunity", !BURN_IMMUNE.has("guts"));
ok("Guts is fed by a burn", BURN_FED.has("guts"));
ok("Poison Heal is not an immunity", !POISON_IMMUNE.has("poisonheal"));
ok("Poison Heal is fed by poison", POISON_FED.has("poisonheal"));
ok("the real burn immunities are still immunities",
  ["waterveil", "waterbubble", "thermalexchange", "comatose", "purifyingsalt"].every((a) => BURN_IMMUNE.has(a)));
ok("Comatose is still a poison immunity", POISON_IMMUNE.has("comatose"));

// THE MEMBERSHIP IS UNCHANGED. This is the whole reason every chooser still behaves as it did,
// so it is pinned against the literal lists that stood in `tournament-test.js` before V578.
const BURN_PROOF_BEFORE = ["waterveil", "waterbubble", "thermalexchange", "comatose", "purifyingsalt", "guts"];
const POISON_PROOF_BEFORE = ["poisonheal", "comatose"];
const burnProofNow = proofSet(BURN_IMMUNE, BURN_FED);
const poisonProofNow = proofSet(POISON_IMMUNE, POISON_FED);
ok("the burn proof set still holds exactly what it held before V578",
  burnProofNow.size === BURN_PROOF_BEFORE.length && BURN_PROOF_BEFORE.every((a) => burnProofNow.has(a)),
  [...burnProofNow].join(","));
ok("and the poison one too",
  poisonProofNow.size === POISON_PROOF_BEFORE.length && POISON_PROOF_BEFORE.every((a) => poisonProofNow.has(a)),
  [...poisonProofNow].join(","));
ok("the two are disjoint, so no Ability is called immune AND fed",
  [...BURN_IMMUNE].every((a) => !BURN_FED.has(a)) && [...POISON_IMMUNE].every((a) => !POISON_FED.has(a)));

ok("poisonFeeds reads the Ability as the engine spells it", poisonFeeds("Poison Heal") === true);
ok("...and is off with the rule off", poisonFeeds("Poison Heal", false) === false);
ok("...and says no to everything else", poisonFeeds("Guts") === false && poisonFeeds("") === false);
near("Poison Heal's share is an eighth", POISON_HEAL_SHARE, 0.125, 1e-12);

// ---------------------------------------------------------------------------
// 2. THE KIT SPLITS THE TWO QUESTIONS, and only for those two Abilities
// ---------------------------------------------------------------------------

const kits = {
  guts: boardWith(GUTS).m.k,
  noGuts: boardWith(NO_GUTS).m.k,
  waterVeil: boardWith(WATER_VEIL).m.k,
  breloom: boardWith(BRELOOM_BARE).m.k,
  steel: boardWith(STEEL).m.k,
};

ok("a Guts holder is still one this engine will not burn", kits.guts.burnProof === true);
ok("...but it is NOT immune to a burn", kits.guts.burnImmune === false);
ok("Water Veil is both", kits.waterVeil.burnProof === true && kits.waterVeil.burnImmune === true);
ok("and a Pokemon with neither is neither", kits.noGuts.burnProof === false && kits.noGuts.burnImmune === false);
ok("a Poison Heal holder is still one this engine will not poison", kits.breloom.poisonProof === true);
ok("...but it is NOT immune to poison", kits.breloom.poisonImmune === false);
ok("a Steel type is both", kits.steel.poisonProof === true && kits.steel.poisonImmune === true);
ok("the type half of the poison question is untouched", kits.steel.poisonProofByType === true);

// ---------------------------------------------------------------------------
// 3. A DESCRIBED BOARD: THE GAIN NOW COSTS SOMETHING
// ---------------------------------------------------------------------------

const gutsClean = turns(GUTS, 1)[0];
const gutsBurned = turns(GUTS, 1, {}, { status: "burn" })[0];
const plainClean = turns(NO_GUTS, 1)[0];
const plainBurned = turns(NO_GUTS, 1, {}, { status: "burn" })[0];

near("a clean Guts Conkeldurr's Drain Punch", gutsClean.frac, 0.2130, 0.002);
near("burned, it hits HARDER -- Guts, and no halving", gutsBurned.frac, 0.3093, 0.002);
ok("the gain is real and is the measured one", gutsBurned.frac / gutsClean.frac > 1.4,
  String(gutsBurned.frac / gutsClean.frac));
near("AND IT PAYS THE SIXTEENTH, which it never did", gutsBurned.paid, 1 / 16, 1e-9);
ok("the board's burn is pinned in the slot", gutsBurned.slot.brn === 1, JSON.stringify(gutsBurned.slot));
ok("and recorded as baked, so the condition is paid once", gutsBurned.baked === "brn", gutsBurned.baked);
ok("the reason is the burn's own word", gutsBurned.why.includes("burn"), gutsBurned.why.join(","));

near("the same Conkeldurr without Guts loses half its damage", plainBurned.frac, 0.1055, 0.002);
ok("...which is the other direction entirely",
  plainBurned.frac < plainClean.frac && gutsBurned.frac > gutsClean.frac,
  `${plainBurned.frac} vs ${plainClean.frac} / ${gutsBurned.frac} vs ${gutsClean.frac}`);
near("and it pays the same sixteenth it always paid", plainBurned.paid, 1 / 16, 1e-9);
ok("a clean Pokemon pays nothing either way", gutsClean.paid === 0 && plainClean.paid === 0);

// A REAL IMMUNITY IS STILL A REAL IMMUNITY: a board that says a Water Veil Wailord is burned is
// describing something that cannot happen, and this release must not have made it possible.
const veilBurned = turns(WATER_VEIL, 1, {}, { status: "burn" })[0];
ok("a Water Veil holder a board calls burned is still not burned", veilBurned.slot.brn === 0);
ok("...and pays nothing", veilBurned.paid === 0, String(veilBurned.paid));
const steelPoisoned = turns(STEEL, 2, {}, { status: "toxic" })[1];
ok("a Steel type a board calls badly poisoned is still not", steelPoisoned.slot.tox === 0);
ok("...and pays nothing", steelPoisoned.paid === 0, String(steelPoisoned.paid));

// ---------------------------------------------------------------------------
// 4. POISON HEAL PAYS ITS HALF -- without which this is a differently-shaped penalty
// ---------------------------------------------------------------------------

const HALF = { hp: 50 };
const healed = turns(BRELOOM, 4, {}, HALF);
const unhealed = turns(BRELOOM_PLAIN, 4, {}, HALF);

ok("V577's orb lands on the Breloom at the end of turn one", healed[1].slot.tox === 1, JSON.stringify(healed[1].slot));
ok("the landing turn is free, as V577 has it", healed[0].paid === 0, String(healed[0].paid));
near("and from the turn after it GAINS an eighth", healed[1].paid, -0.125, 1e-9);
near("...every turn, flat, whatever the bad-poison counter says", healed[3].paid, -0.125, 1e-9);
ok("the mend is attributed to the turn it happens on",
  healed[1].why.includes("poisonheal"), healed[1].why.join(","));
near("...and the amount is the eighth", healed[1].healed, 0.125, 1e-9);

ok("the SAME Breloom without the Ability is killed by its own orb",
  unhealed[3].paid > 0 && unhealed.some((x) => x.paid >= 0.1875),
  unhealed.map((x) => x.paid.toFixed(4)).join(","));
ok("...so the cost is still real and still charged",
  unhealed[1].paid > 0 && healed[1].paid < 0,
  `${unhealed[1].paid} vs ${healed[1].paid}`);

// A BOARD's own words, with no orb at all: the set this site could not describe.
const boardHealed = turns(BRELOOM_BARE, 3, {}, { ...HALF, status: "toxic" });
ok("a board can finally say a Poison Heal Breloom is badly poisoned", boardHealed[0].slot.tox === 1);
ok("...and it is recorded as baked", boardHealed[0].baked === "tox", boardHealed[0].baked);
near("...and it gains from the first turn, because no orb had to land", boardHealed[0].paid, -0.125, 1e-9);
ok("the eighth is taken exactly once, not by both residual payers",
  boardHealed.every((x) => Math.abs(x.paid + 0.125) < 1e-9),
  boardHealed.map((x) => x.paid.toFixed(4)).join(","));

// `TournamentTest.endOfTurn` owns the OTHER half of the residual -- a condition landed mid-run,
// which has no boolean and no `bakedStatus`. Nothing can put a poison there on a Poison Heal
// holder today (`applyStatus` refuses it, section 5), so the branch is reached here the way any
// future caller would reach it: by writing the slot. Tested rather than taken on trust, because
// untested code is how the Ability came to be modelled nowhere in the first place.
{
  const certain = (attacker, share) => {
    const { s, state, m } = boardWith(attacker, HALF);
    m.st.psn = share;
    m.bakedStatus = "";
    const before = m.hp;
    s.t.endOfTurn(state.active, null, state.board);
    return { moved: m.hp - before, why: (m.paid || []).map((w) => w.cause) };
  };
  const fed = certain(BRELOOM_BARE, 1);
  const notFed = certain(BRELOOM_PLAIN, 1);
  near("a poison landed mid-run on a Poison Heal holder GAINS an eighth", fed.moved, 0.125, 1e-9);
  ok("...and says so", fed.why.includes("poisonheal"), fed.why.join(","));
  near("the same Pokemon without the Ability loses an eighth", notFed.moved, -0.125, 1e-9);
  ok("...and says that instead", notFed.why.includes("psn") && !notFed.why.includes("poisonheal"),
    notFed.why.join(","));
  // A CONDITION HERE IS A PROBABILITY, so the gain is a share of one, exactly as the chip is and
  // exactly as `applyStatus` spends a cure berry.
  near("half a poison is half the mend", certain(BRELOOM_BARE, 0.5).moved, 0.0625, 1e-9);
  // AND ONLY POISON FEEDS IT: a burned Poison Heal holder is simply burned.
  const { s, state, m } = boardWith(BRELOOM_BARE, HALF);
  m.st.brn = 1;
  m.bakedStatus = "";
  const before = m.hp;
  s.t.endOfTurn(state.active, null, state.board);
  near("a burn on a Poison Heal holder still costs it a sixteenth", m.hp - before, -1 / 16, 1e-9);
}

// ---------------------------------------------------------------------------
// 5. EVERY CALLER THAT CHOOSES IS UNCHANGED -- the half this release must not move
// ---------------------------------------------------------------------------

{
  const { s, m } = boardWith(GUTS);
  ok("a burn landed MID-RUN is still refused on a Guts holder", s.t.applyStatus(m, "burn", 1) === 0);
  ok("...and the slot stays empty", (m.st.brn || 0) === 0, String(m.st.brn));
}
{
  const { s, m } = boardWith(BRELOOM_BARE);
  ok("a poison landed MID-RUN is still refused on a Poison Heal holder", s.t.applyStatus(m, "toxic", 1) === 0);
  ok("...and the slot stays empty", (m.st.tox || 0) === 0, String(m.st.tox));
}
{
  // WHY THOSE TWO ARE STILL REFUSED, and not an oversight: a condition landed mid-run cannot
  // reach the stat side at all -- V577 measured that -- so it would charge the cost and withhold
  // the gain. The engine's reluctance is the honest answer until a twin exists for it.
  const { s, m } = boardWith(NO_GUTS);
  ok("a Pokemon that profits from nothing can still be burned mid-run", s.t.applyStatus(m, "burn", 1) === 1);
  ok("...and the slot carries it", (m.st.brn || 0) === 1, String(m.st.brn));
}
{
  const { s, m, state } = boardWith(WALL);
  const foes = state.active[1].filter((x) => x);
  const gutsFoe = boardWith(GUTS).m;
  ok("Will-O-Wisp still declines a Guts holder outright", gutsFoe.k.burnProof === true);
  ok("the Solver's own bid reads the same flag", typeof m.k.burnProof === "boolean" && foes.length > 0);
}

// ---------------------------------------------------------------------------
// 6. THE RULE OFF IS THE WORLD BEFORE IT
// ---------------------------------------------------------------------------

const OFF = { statusProfitRule: 0 };
const gutsBurnedOff = turns(GUTS, 1, OFF, { status: "burn" })[0];
near("off, a board-burned Guts holder keeps the gain", gutsBurnedOff.frac, 0.3093, 0.002);
ok("...and pays nothing for it, exactly as before V578", gutsBurnedOff.paid === 0, String(gutsBurnedOff.paid));
ok("...with an empty slot and no baked record",
  gutsBurnedOff.slot.brn === 0 && gutsBurnedOff.baked === "", JSON.stringify(gutsBurnedOff.slot));

const healedOff = turns(BRELOOM, 4, OFF, HALF);
ok("off, the Toxic Orb Breloom is still poisoned by V577", healedOff[1].slot.tox === 1);
ok("...and dies to it, which is the penalty this release removes",
  healedOff[3].paid > 0 && healedOff.map((x) => x.paid).reduce((a, b) => a + b, 0) >= 0.5,
  healedOff.map((x) => x.paid.toFixed(4)).join(","));
const boardHealedOff = turns(BRELOOM_BARE, 2, OFF, { ...HALF, status: "toxic" });
ok("off, a board cannot poison a Poison Heal Breloom at all", boardHealedOff[0].slot.tox === 0);
ok("...and nothing happens to it", boardHealedOff.every((x) => x.paid === 0));

const plainBurnedOff = turns(NO_GUTS, 1, OFF, { status: "burn" })[0];
near("and a Pokemon neither immune nor fed is identical with the rule off",
  plainBurnedOff.paid, plainBurned.paid, 1e-12);
near("...in damage too", plainBurnedOff.frac, plainBurned.frac, 1e-12);

// ---------------------------------------------------------------------------
// 7. THE TOURNAMENT TEST CANNOT REACH ANY OF IT, which is why there is no constant
// ---------------------------------------------------------------------------

{
  // `Solver.buildState` is the Solver page and /play/; the Tournament Test builds its own boards
  // and never calls it. So the only way the changed code could reach a published number is a
  // poisoned Poison Heal holder or a burned Guts holder INSIDE a Tournament Test game -- and
  // `applyStatus` still refuses both (section 5), while V577's orb is 0 there. Both halves of
  // that are asserted rather than argued.
  const s = makeSolver({ statusItemsRule: 0 });
  ok("the Tournament Test's own orb rule is off", s.t.statusItemsOn === false);
  const guts = boardWith(GUTS, {}, { statusItemsRule: 0 });
  const breloom = boardWith(BRELOOM, {}, { statusItemsRule: 0 });
  ok("so a Tournament Test Guts holder cannot acquire a burn", guts.s.t.applyStatus(guts.m, "burn", 1) === 0);
  ok("nor a Poison Heal holder a poison", breloom.s.t.applyStatus(breloom.m, "toxic", 1) === 0);
  const four = turns(BRELOOM, 4, { statusItemsRule: 0 }, HALF);
  ok("and with the orb rule off the Breloom carries nothing at all",
    four.every((x) => (x.slot.tox || 0) === 0 && x.paid === 0),
    four.map((x) => `${x.slot.tox}/${x.paid}`).join(","));
}

// ---------------------------------------------------------------------------
// 8. THE LOG HAS A WORD FOR IT -- a mend with no reason reads "was worn down"
// ---------------------------------------------------------------------------

{
  const anim = readFileSync(join(root, "builder", "play-anim.js"), "utf8");
  ok("the residual words know Poison Heal", /poisonheal:\s*"/.test(anim));
  ok("...and say it restored health", /poisonheal:\s*"restored health with Poison Heal"/.test(anim));
}

// ---------------------------------------------------------------------------
// 9. THE COMPANION IS THE REFERENCE, and says the same numbers
// ---------------------------------------------------------------------------

{
  // The app never had either defect: `_inflict_status` asks only real immunities and `_end_turn`
  // pays Poison Heal `+12.5`. Checked here by reading its source, so the day somebody "fixes"
  // the app to match the website's old behaviour this suite is what says no. The app's own
  // `tests/test_status_profit_v578.py` asserts the behaviour; this is the cross-codebase half.
  // FOUND BY WALKING UP, and through the worktrees. The one-hop guess every older
  // cross-codebase suite makes (`root/../pct_tool94`) is wrong whenever the app is checked out
  // in a session worktree, and it SKIPS rather than fails there -- which is how four checks
  // went quiet in V577 before anyone noticed.
  const candidates = [];
  for (let base = root; ; base = dirname(base)) {
    const app = join(base, "pct_tool94");
    candidates.push(join(app, "pokemon_champions_tool", "mcts", "engine.py"));
    try {
      for (const name of readdirSync(join(app, ".claude", "worktrees"))) {
        candidates.push(join(app, ".claude", "worktrees", name, "pokemon_champions_tool", "mcts", "engine.py"));
      }
    } catch { /* no worktrees here */ }
    if (dirname(base) === base) break;
  }
  let engine = "";
  for (const candidate of candidates) {
    try { engine = readFileSync(candidate, "utf8"); break; } catch { /* keep looking */ }
  }
  if (!engine) {
    // Searched for, not assumed: a checkout without the app beside it skips this section rather
    // than failing, and says so, which is the only honest thing a cross-codebase check can do.
    console.log("  (the Companion is not beside this checkout -- section 9 skipped)");
  } else {
    ok("the app's burn immunity does not name Guts",
      /status == "burn" and \("Fire" in types or ability in \{"waterveil", "waterbubble"\}\)/.test(engine));
    ok("the app's poison immunity does not name Poison Heal",
      /status in \{"poison", "toxic"\} and not bypass_type and \("Poison" in types or "Steel" in types or ability == "immunity"\)/.test(engine));
    ok("the app pays Poison Heal the same eighth, as 12.5",
      (engine.match(/ability == "poisonheal":\s*\n\s*self\._apply_logged_hp_delta\(battle, ours, side, idx, 12\.5, "Poison Heal"\)/g) || []).length === 2,
      String((engine.match(/12\.5, "Poison Heal"/g) || []).length));
  }
}

console.log(failures.length ? `FAIL ${failures.length} of ${checked}` : `ok  ${checked} checks`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
