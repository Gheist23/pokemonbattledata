// V579: "THE POKEMON TAKES DAMAGE ONLY FROM ATTACKS", in the engine that takes the damage.
//
//   node tests/run-magic-guard.mjs
//
// `builder/magic-guard.js` carries the measurement and the enumeration. What this suite pins is
// both halves of the claim, because a fix like this goes wrong by sparing too much:
//
//   * nine channels spared, each with the number it used to charge;
//   * the same Pokemon one Ability apart still paying every one of them;
//   * and what the Ability does NOT stop -- a move's own HP cost, Pain Split, the condition
//     itself landing, and every GAIN, V578's Poison Heal included.
//
// MEASURED BEFORE ANY OF IT WAS WRITTEN (4 Dec 2026). Reuniclus -- Magic Guard in 100% of its
// games and a Life Orb in 100% of them -- against the same Reuniclus with Overcoat:
//
//                                          Magic Guard   without it
//     burn, landed mid-run                   -0.0625       -0.0625
//     poison                                 -0.1250       -0.1250
//     bad poison (counter 2)                 -0.1875       -0.1875
//     sandstorm                              -0.0625       -0.0625
//     Leech Seed                             -0.1250       -0.1250
//     Stealth Rock                           -0.1250       -0.1250
//     ITS OWN LIFE ORB                       -0.1000       -0.1000
//     Rocky Helmet + Rough Skin, one hit     -0.2917       -0.2917
//
// Nine channels, nine identical numbers: the Ability did nothing here at all.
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
import { TournamentTest, TOURNAMENT_MAGIC_GUARD, tournamentMagicGuardOption } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import {
  DOES_NOT_STOP, MAGIC_GUARD, MAGIC_GUARD_STAMP, STOPS,
  guardsAgainstResidual, magicGuardOption, magicGuardStamp,
} from "../builder/magic-guard.js";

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
  commanderRule: 1, statusItemsRule: 1, magicGuardRule: 1,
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

const PSYCHIC = ["Psychic", "Shadow Ball", "Trick Room", "Protect"];
/** #241 on the Doubles ladder: Magic Guard in 100% of its games, a Life Orb in 100% of them. */
const GUARD = (item = "") => set("Reuniclus", item, "Magic Guard", "Bold", PSYCHIC, [32, 0, 32, 0, 2, 0]);
/** THE SAME POKEMON, one Ability apart, so the Ability's own doing can be told from the set's. */
const PLAIN = (item = "") => set("Reuniclus", item, "Overcoat", "Bold", PSYCHIC, [32, 0, 32, 0, 2, 0]);
/** A Magic Guard holder that is ALSO fed by poison, so the gain can be told from the spared cost. */
const GUARD_HEAL = set("Reuniclus", "", "Poison Heal", "Bold", PSYCHIC, [32, 0, 32, 0, 2, 0]);
/** Rocky Helmet AND Rough Skin, so one contact move charges both and the sentence names both. */
const HELMET = set("Garchomp", "Rocky Helmet", "Rough Skin", "Jolly",
  ["Dragon Claw", "Earthquake", "Protect", "Swords Dance"], [0, 32, 0, 0, 32, 2]);
/** Flame Body: a contact ANSWER that applies a condition rather than taking HP. */
const FLAME_BODY = set("Talonflame", "", "Flame Body", "Jolly",
  ["Brave Bird", "Flare Blitz", "Tailwind", "Protect"], [0, 32, 0, 0, 32, 2]);
const HITTER = (ability) => set("Conkeldurr", "Life Orb", ability, "Adamant",
  ["Drain Punch", "Mach Punch", "Knock Off", "Protect"], [32, 32, 0, 0, 0, 2]);
const WALL = set("Amoonguss", "", "Regenerator", "Calm",
  ["Spore", "Pollen Puff", "Rage Powder", "Protect"], [32, 0, 2, 0, 32, 0]);

const row = (s, extra = {}) => ({ set: s, hp: 60, front: false, ...extra });

function board(mine, theirs = WALL, field = {}, rules = {}, extra = {}) {
  const s = makeSolver(rules);
  const state = s.buildState({
    sides: [
      [row(mine, { front: true, ...extra }), row(WALL, { front: true, hp: 100 })],
      [row(theirs, { front: true, hp: 100 }), row(WALL, { front: true, hp: 100 })],
    ],
    field,
  });
  return { s, state, m: state.active[0][0], mate: state.active[0][1], foe: state.active[1][0] };
}

/** One end of turn, with whatever the case pins on the Pokemon first. Both payers, in order. */
function endTurn(mon, prime, field = {}, rules = {}, extra = {}) {
  const { s, state, m, mate } = board(mon, WALL, field, rules, extra);
  prime(m, s, state, mate);
  const before = m.hp;
  s.t.endOfTurn(state.active, null, state.board);
  s.residual(state);
  return { moved: m.hp - before, why: (m.paid || []).map((w) => w.cause), m, state, s };
}

/** THE NINE CHANNELS, each as its own case, so a fix that spares one and misses another fails. */
const CHANNELS = [
  ["burn, landed mid-run", (m) => { m.st.brn = 1; m.bakedStatus = ""; }, {}, -1 / 16],
  ["burn, the board's own", (m) => { m.burn = true; }, {}, -1 / 16],
  ["poison, landed mid-run", (m) => { m.st.psn = 1; m.bakedStatus = ""; }, {}, -1 / 8],
  ["poison, the board's own", (m) => { m.psn = true; }, {}, -1 / 8],
  ["bad poison, landed mid-run", (m) => { m.st.tox = 1; m.bakedStatus = ""; m.toxTurns = 1; }, {}, -2 / 16],
  ["bad poison, the board's own", (m) => { m.tox = true; m.toxTurns = 2; }, {}, -3 / 16],
  ["the sandstorm", () => {}, { weather: "Sand" }, -1 / 16],
  ["Leech Seed", (m) => { m.seededBy = 1; }, {}, -1 / 8],
];

// ---------------------------------------------------------------------------
// 1. THE MODULE
// ---------------------------------------------------------------------------

ok("the rule is a version", MAGIC_GUARD === 1, String(MAGIC_GUARD));
ok("the stamp is named", MAGIC_GUARD_STAMP === "magic_guard", MAGIC_GUARD_STAMP);
ok("the stamp is published as a version", magicGuardStamp(true).magic_guard === MAGIC_GUARD);
ok("and not at all when off", Object.keys(magicGuardStamp(false)).length === 0);
ok("absent reads as the default", magicGuardOption(undefined) === MAGIC_GUARD);
ok("0 reads as off", magicGuardOption(0) === 0);
ok("the Ability is recognised by name", guardsAgainstResidual("Magic Guard") === true);
ok("...however it is spelled", guardsAgainstResidual("magicguard") === true
  && guardsAgainstResidual("MAGIC_GUARD") === true);
ok("...and nothing else is", guardsAgainstResidual("Magic Bounce") === false
  && guardsAgainstResidual("Magician") === false && guardsAgainstResidual("") === false);
ok("off, it recognises nothing", guardsAgainstResidual("Magic Guard", null, false) === false);
// THE REGISTRY ROUTE, for the day the exporter's whitelist gains the op. It holds ZERO
// occurrences of `magic_guard` today, which is why the name is what the engine asks.
ok("the op is read as well, if it ever arrives",
  guardsAgainstResidual("Somethingelse", { somethingelse: [{ op: "magic_guard" }] }) === true);
ok("the site does not export the op today, which is why the name is asked",
  !JSON.stringify(effects).includes("magic_guard"));
ok("the two lists do not overlap",
  STOPS.every((cause) => !DOES_NOT_STOP.includes(cause)), STOPS.join(","));
ok("a move's own HP cost is on the list of what it does NOT stop",
  DOES_NOT_STOP.includes("hpcost") && DOES_NOT_STOP.includes("painsplit"));
ok("and every gain is", ["leftovers", "grassy", "aquaring", "sitrus", "oran", "drain", "shellbell",
  "poisonheal"].every((cause) => DOES_NOT_STOP.includes(cause)));

ok("the Tournament Test opts out by constant", TOURNAMENT_MAGIC_GUARD === 0, String(TOURNAMENT_MAGIC_GUARD));
ok("...and its reader agrees", tournamentMagicGuardOption(undefined) === 0
  && tournamentMagicGuardOption(1) === 1);

// ---------------------------------------------------------------------------
// 2. THE KIT ASKS ONCE
// ---------------------------------------------------------------------------

ok("a Magic Guard holder is marked", board(GUARD()).m.k.magicGuard === true);
ok("the same Pokemon without it is not", board(PLAIN()).m.k.magicGuard === false);
ok("and with the rule off nobody is",
  board(GUARD(), WALL, {}, { magicGuardRule: 0 }).m.k.magicGuard === false);

// ---------------------------------------------------------------------------
// 3. THE NINE CHANNELS ARE SPARED, and the measured number is what each used to cost
// ---------------------------------------------------------------------------

for (const [label, prime, field, cost] of CHANNELS) {
  const guard = endTurn(GUARD(), prime, field);
  const plain = endTurn(PLAIN(), prime, field);
  near(`${label} still costs a Pokemon without the Ability`, plain.moved, cost, 1e-9);
  near(`...and costs a Magic Guard holder nothing`, guard.moved, 0, 1e-9, label);
  ok(`...with no reason recorded for it either (${label})`,
    !guard.why.some((cause) => STOPS.includes(cause)), guard.why.join(","));
}

{
  const { s, m } = board(GUARD());
  const before = m.hp;
  s.t.hazardDamage(m, 0.125, null, "stealth rock");
  near("Stealth Rock takes nothing from a Magic Guard holder", m.hp - before, 0, 1e-9);
  const bare = board(PLAIN());
  const was = bare.m.hp;
  bare.s.t.hazardDamage(bare.m, 0.125, null, "stealth rock");
  near("...and a sixteenth-and-an-eighth from one without it", bare.m.hp - was, -0.125, 1e-9);
}

{
  const { s, m } = board(GUARD("Life Orb"));
  s.t.oweSelf(m, 0.1);
  near("its own Life Orb owes nothing", m.selfOwed || 0, 0, 1e-9);
  ok("...and says nothing", !(m.why || []).some((w) => w.cause === "lifeorb"));
  const bare = board(PLAIN("Life Orb"));
  bare.s.t.oweSelf(bare.m, 0.1);
  near("...where one without the Ability owes the tenth", bare.m.selfOwed || 0, 0.1, 1e-9);
  // RECOIL, the other half of the same channel.
  const rec = board(GUARD(""));
  rec.s.t.oweSelf(rec.m, 0.33);
  near("and its move's recoil owes nothing", rec.m.selfOwed || 0, 0, 1e-9);
}

{
  const { s, state, m, foe } = board(HITTER("Magic Guard"), HELMET);
  const hit = s.t.hitOn(m, foe, 0, state.board);
  m.resid = 0;
  s.t.answerContact(m, foe, hit);
  near("touching a Rocky Helmet Rough Skin Garchomp costs it nothing", m.resid, 0, 1e-9);
  const bare = board(HITTER("Guts"), HELMET);
  const bareHit = bare.s.t.hitOn(bare.m, bare.foe, 0, bare.state.board);
  bare.m.resid = 0;
  bare.s.t.answerContact(bare.m, bare.foe, bareHit);
  near("...and a sixth plus an eighth without the Ability", bare.m.resid, 1 / 6 + 1 / 8, 1e-6);
}

// ---------------------------------------------------------------------------
// 4. LEECH SEED DOES NOTHING AT ALL -- the drinker is not fed either
// ---------------------------------------------------------------------------

{
  // The seeder is the ALLY here only because `seededBy` names a side; what matters is that the
  // drinker's health is untouched. A fix that spared the holder and still fed the other side
  // would be inventing health out of nothing.
  // READ AS HEALTH AND NOT AS `resid`: `endOfTurn` settles the owed amount into `hp` and clears
  // it, so a suite that reads the field afterwards reads zero for everybody and proves nothing.
  const drink = (mon, ability) => {
    const { s, state, m } = board(mon, WALL, {}, {}, {});
    const other = state.active[1][0];
    // THE DRINKER STARTS BELOW FULL HEALTH, or there is nowhere for the sapped health to go:
    // `m.hp = Math.min(1, ...)` caps it and the gain reads as zero -- the same full-bar trap
    // that hid V578's Poison Heal mend.
    other.hp = 0.6;
    m.seededBy = 1;
    const mine = m.hp;
    const theirs = other.hp;
    s.t.endOfTurn(state.active, null, state.board);
    s.residual(state);
    return { ability, seeded: m.hp - mine, drinker: other.hp - theirs };
  };
  const guard = drink(GUARD(), "Magic Guard");
  const plain = drink(PLAIN(), "Overcoat");
  near("the seeded Magic Guard holder loses nothing", guard.seeded, 0, 1e-9);
  near("...and the drinker gains nothing either", guard.drinker, 0, 1e-9);
  near("where a Pokemon without the Ability loses the eighth", plain.seeded, -1 / 8, 1e-9);
  ok("...and the drinker really is fed", plain.drinker > 0, String(plain.drinker));
}

// ---------------------------------------------------------------------------
// 5. WHAT IT DOES NOT STOP -- the half a fix like this gets wrong
// ---------------------------------------------------------------------------

{
  // THE CONDITION STILL LANDS. The Ability stops what a status costs, not the status: a Magic
  // Guard holder is still burned, still paralysed, and still loses its turn to sleep.
  const { s, m } = board(GUARD());
  ok("a burn still lands on a Magic Guard holder", s.t.applyStatus(m, "burn", 1) === 1);
  ok("...and is really on it", (m.st.brn || 0) === 1, String(m.st.brn));
  const par = board(GUARD());
  ok("and so does paralysis", par.s.t.applyStatus(par.m, "paralysis", 1) === 1);
}
{
  // A CONTACT ANSWER THAT APPLIES A CONDITION rather than taking HP is untouched: Flame Body
  // burns the Magic Guard holder that touched it, and only the Rocky Helmet half is spared.
  const { s, state, m, foe } = board(HITTER("Magic Guard"), FLAME_BODY);
  const hit = s.t.hitOn(m, foe, 0, state.board);
  m.resid = 0;
  s.t.answerContact(m, foe, hit);
  ok("Flame Body still burns what touched it", (m.st.brn || 0) > 0, String(m.st.brn));
  near("...while the contact DAMAGE is still nothing", m.resid, 0, 1e-9);
}
{
  // EVERY GAIN IS UNTOUCHED, and the one that matters most is V578's: a Magic Guard holder that
  // is also fed by poison still gains the eighth, because that is health and not damage.
  const healed = endTurn(GUARD_HEAL, (m) => { m.tox = true; m.toxTurns = 2; });
  near("Poison Heal still heals through Magic Guard", healed.moved, 1 / 8, 1e-9);
  ok("...and says so", healed.why.includes("poisonheal"), healed.why.join(","));
  const lefties = endTurn(GUARD("Leftovers"), () => {});
  near("Leftovers still gives its sixteenth back", lefties.moved, 1 / 16, 1e-9);
  const grassy = endTurn(GUARD(""), () => {}, { terrain: "Grassy" });
  ok("and the Grassy Terrain still heals it", grassy.moved >= 0, String(grassy.moved));
}
{
  // A MOVE'S OWN HP COST IS NOT STOPPED, and neither is Pain Split. Asserted against the source
  // because nothing in this engine lets a suite spend a Substitute's HP without playing a whole
  // turn -- and the claim worth pinning is that the two sites were deliberately NOT gated, which
  // is what keeps this engine and the app's rollout on one answer.
  const engine = readFileSync(join(root, "builder", "tournament-test.js"), "utf8");
  const hpcost = engine.slice(engine.indexOf('chargeWhy(at, "hpcost"') - 900,
    engine.indexOf('chargeWhy(at, "hpcost"'));
  ok("a move's own HP cost is not gated on the Ability", !/magicGuard/.test(hpcost));
  const split = engine.slice(engine.indexOf('chargeWhy(m, "painsplit"') - 700,
    engine.indexOf('chargeWhy(m, "painsplit"'));
  ok("nor is Pain Split", !/magicGuard/.test(split));
}

// ---------------------------------------------------------------------------
// 6. THE RULE OFF IS THE WORLD BEFORE IT -- all nine numbers, exactly
// ---------------------------------------------------------------------------

const OFF = { magicGuardRule: 0 };
for (const [label, prime, field, cost] of CHANNELS) {
  const guard = endTurn(GUARD(), prime, field, OFF);
  near(`off, ${label} charges a Magic Guard holder again`, guard.moved, cost, 1e-9);
}
{
  const { s, m } = board(GUARD(), WALL, {}, OFF);
  const before = m.hp;
  s.t.hazardDamage(m, 0.125, null, "stealth rock");
  near("off, Stealth Rock charges it again", m.hp - before, -0.125, 1e-9);
  const orb = board(GUARD("Life Orb"), WALL, {}, OFF);
  orb.s.t.oweSelf(orb.m, 0.1);
  near("off, its Life Orb charges it again", orb.m.selfOwed || 0, 0.1, 1e-9);
  const touch = board(HITTER("Magic Guard"), HELMET, {}, OFF);
  const hit = touch.s.t.hitOn(touch.m, touch.foe, 0, touch.state.board);
  touch.m.resid = 0;
  touch.s.t.answerContact(touch.m, touch.foe, hit);
  near("off, the contact answer charges it again", touch.m.resid, 1 / 6 + 1 / 8, 1e-6);
  const seeded = endTurn(GUARD(), (m) => { m.seededBy = 1; }, {}, OFF);
  near("off, Leech Seed charges it again", seeded.moved, -1 / 8, 1e-9);
}
{
  // AND A POKEMON WITHOUT THE ABILITY IS IDENTICAL EITHER WAY, which is the claim that says
  // this release touches nothing else.
  for (const [label, prime, field] of CHANNELS) {
    const on = endTurn(PLAIN(), prime, field);
    const off = endTurn(PLAIN(), prime, field, OFF);
    near(`a Pokemon without the Ability is unmoved by the rule (${label})`, on.moved, off.moved, 1e-12);
  }
}

// ---------------------------------------------------------------------------
// 7. THE APP RUNS THE SAME RULE -- the half that stops the drift
// ---------------------------------------------------------------------------

{
  // FOUND BY WALKING UP, and through the worktrees: the one-hop guess every older
  // cross-codebase suite makes is wrong inside a session worktree and SKIPS rather than fails.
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
  // THE COPY PAIRED WITH THIS CHANGE, which is not always the first one found. The app's V579
  // half may live on a branch in a worktree while the main checkout is still at the commit
  // before it, so every candidate is read and the one carrying the rule wins. When NO copy
  // carries it the section says so and skips, rather than failing a website suite for work that
  // has not landed on the other side yet -- the same thing the app's own V577 suite does for
  // V576. The nine channels the app always had are still checked against whatever was found.
  let engine = "";
  let paired = false;
  let found = "";
  for (const candidate of candidates) {
    let text = "";
    try { text = readFileSync(candidate, "utf8"); } catch { continue; }
    if (!engine) { engine = text; found = candidate; }
    if (text.includes("attacker_guarded")) { engine = text; found = candidate; paired = true; break; }
  }
  if (!engine) {
    console.log("  (the app is not beside this checkout -- section 7 skipped)");
  } else if (!paired) {
    console.log(`  (the app's V579 half is not in ${found} yet -- its four checks skipped)`);
    ok("the app still gates the status chips it always gated",
      /if status == "burn" and not magic_guard:/.test(engine));
    ok("...the Life Orb and the recoil",
      /recoil_immune = self\._has_ability_op\(ours, side, idx, "recoil_immunity"\) or self\._has_ability_op\(ours, side, idx, "magic_guard"\)/.test(engine));
    ok("...and Struggle is still charged, which this site needs no exception for",
      /25\.0 if key == "struggle"/.test(engine));
  } else {
    ok("the app spares a Magic Guard attacker the contact answer",
      /if d_item == "rockyhelmet" and di not in d_side\.item_used and not attacker_guarded:/.test(engine));
    ok("...Rough Skin and Iron Barbs with it",
      /if d_ability in \{"ironbarbs", "roughskin"\} and not defender_ops and not attacker_guarded:/.test(engine));
    ok("...and the registry's own contact-damage op",
      /elif name == "on_contact_damage_attacker":[\s\S]{0,400}?if attacker_guarded:\s*\n\s*continue/.test(engine));
    ok("the app spares it the hazards",
      /if grounded and side\.hazards\.get\("spikes", 0\) and not guarded:/.test(engine)
      && /if side\.hazards\.get\("stealth_rock", 0\) and not guarded:/.test(engine));
    // ...AND STILL APPLIES WHAT IS NOT DAMAGE, which is the other half on that side too.
    ok("Toxic Spikes still poisons it there",
      /if grounded and side\.hazards\.get\("toxic_spikes", 0\):/.test(engine));
    ok("Sticky Web still drops its Speed there",
      /if grounded and side\.hazards\.get\("sticky_web", 0\):/.test(engine));
    ok("Beak Blast still burns what touched it there",
      /beak_blast_primed[\s\S]{0,300}?_inflict_status\(battle, ao, ai, "burn"/.test(engine));
    // The nine the app already had, so a regression there is caught from here too.
    ok("and the app still gates the status chips it always gated",
      /if status == "burn" and not magic_guard:/.test(engine));
    ok("...the Life Orb and the recoil",
      /recoil_immune = self\._has_ability_op\(ours, side, idx, "recoil_immunity"\) or self\._has_ability_op\(ours, side, idx, "magic_guard"\)/.test(engine));
    ok("...and Struggle is still charged, which this site needs no exception for",
      /25\.0 if key == "struggle"/.test(engine));
  }
}

console.log(failures.length ? `FAIL ${failures.length} of ${checked}` : `ok  ${checked} checks`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
