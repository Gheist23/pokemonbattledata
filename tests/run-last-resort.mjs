// Last Resort: "This move fails unless the user has already used all the other moves it knows."
//
// Nothing on the website asked. It was a 140 BP Normal attack from turn one in the Tournament
// Test, the Solver and the played game alike, so a Mega Kangaskhan holding it beside Fake Out,
// Double-Edge and Sucker Punch -- which cannot use it before turn four -- led with it. The
// Companion's engine has always checked (`mcts/engine.py _basic_move_requirements`).
//
// What is checked here, with TOURNAMENT_LAST_RESORT on (the Solver's and the played game's):
//
//   1. the rule's switch, and that the Tournament Test proper still leaves it off;
//   2. Last Resort alone is ready at once -- there is no other move to wait for;
//   3. beside Fake Out it is not offered on the first turn, and IS after Fake Out is used;
//   4. beside three other moves it waits for all three, one by one;
//   5. a Pokemon that leaves the field forgets what it used;
//   6. a described board: a Pokemon that has stood a turn has spent its first-turn moves, so
//      Fake Out + Last Resort is ready and a four-move Last Resort is not; a row that names the
//      moves it used is believed;
//   7. the planner's `strike` skips an unready Last Resort, and the resolution refuses one that
//      arrives anyway, saying "fails";
//   8. the played game's rebuilt boards carry what was used, and the screen says what a Last
//      Resort is waiting for;
//   9. with the rule OFF nothing moves: Last Resort is offered on turn one, as before.
//
//   node tests/run-last-resort.mjs
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TournamentTest, TOURNAMENT_LAST_RESORT, tournamentLastResortOption } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const knownRaw = JSON.parse(readFileSync(join(root, "data", "builder", "known-teams.json"), "utf8"));
const effects = JSON.parse(readFileSync(join(root, "data", "builder", "move-effects.json"), "utf8"));
const meta = JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

function makeSolver(lastResortRule = 1) {
  const engine = new DamageEngine(appData);
  const ev = new TeamEvaluator(null, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }));
  ev.setMetaRecords(meta.pokemon || []);
  const evaluation = new TeamEvaluation(ev);
  const tournament = new TournamentTest(evaluation, new KnownTeams(knownRaw), new TeamSuggestions(evaluation),
    { effects, liveHpRule: 1, chargeRule: 1, ppRule: 1, lastResortRule });
  const solver = new Solver(tournament);
  solver.t.rollHit = (hit) => hit.frac;
  return solver;
}

const set = (species, form, item, ability, nature, moves, bonuses) => ({
  species, form: form || species, item, ability, nature, moves, bonuses: [...bonuses],
});
const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });
const KANGA = (moves, form = "Kangaskhan-Mega", item = "Kangaskhanite") =>
  set("Kangaskhan", form, item, form === "Kangaskhan-Mega" ? "Parental Bond" : "Scrappy", "Adamant", moves, [2, 32, 0, 0, 0, 32]);
const PARTNER = set("Amoonguss", "", "Black Glasses", "Regenerator", "Calm", ["Spore", "Pollen Puff", "Rage Powder", "Protect"], [32, 0, 2, 0, 32, 0]);
const TARGET = set("Garchomp", "", "Black Glasses", "Rough Skin", "Careful", ["Earthquake", "Dragon Claw", "Rock Slide", "Protect"], [32, 0, 32, 0, 2, 0]);
const BENCH = set("Incineroar", "", "Black Glasses", "Intimidate", "Careful", ["Fake Out", "Flare Blitz", "Knock Off", "Parting Shot"], [32, 0, 2, 0, 32, 0]);

/** Kangaskhan and a partner against two targets, with a bench Pokemon each. */
function boardWith(solver, kanga, extra = {}) {
  return solver.buildState({
    sides: [
      [row(kanga, { front: true, justIn: true, ...extra }), row(PARTNER, { front: true, justIn: true }), row(BENCH)],
      [row(TARGET, { front: true, justIn: true }), row(PARTNER, { front: true, justIn: true }), row(BENCH)],
    ],
    field: {},
  });
}

const offered = (solver, state, s = 0, position = 0) =>
  new Set(solver.slotCandidates(state, s, position, { cap: 0 }).map((a) => a.move).filter(Boolean));

/** One turn with our first slot's move chosen by name (aimed at the front foe) and the rest idle. */
function playTurn(solver, state, ourMove, turn = 1) {
  const events = [];
  const list = solver.slotCandidates(state, 0, 0, { cap: 0 });
  const found = list.find((a) => a.move === ourMove && a.target === 0) || list.find((a) => a.move === ourMove);
  const plans = [solver.planFor(state, found ? [found] : [], 0), solver.planFor(state, [], 1)];
  solver.t.plannedTurn(state.active, state.board, state.slower, turn, events, null, plans);
  solver.tickBoard(state, events);
  return { events, found: Boolean(found) };
}

// --- 1. the switch -------------------------------------------------------------------------------
{
  ok("the Tournament Test proper leaves it off", TOURNAMENT_LAST_RESORT === 0);
  ok("an absent option means the default", tournamentLastResortOption(undefined) === 0);
  ok("version 1 turns it on", tournamentLastResortOption(1) === 1);
  const worker = readFileSync(join(root, "builder", "analysis-worker.js"), "utf8");
  ok("the Solver and the played game both ask for it", (worker.match(/lastResortRule: 1/g) || []).length === 2);
}

// --- 2. alone, it is ready at once ------------------------------------------------------------------
{
  const solver = makeSolver();
  const state = boardWith(solver, KANGA(["Last Resort"]));
  ok("Last Resort alone is offered on the first turn", offered(solver, state).has("Last Resort"), [...offered(solver, state)].join());
}

// --- 3. beside Fake Out ---------------------------------------------------------------------------
{
  const solver = makeSolver();
  const state = boardWith(solver, KANGA(["Fake Out", "Last Resort"]));
  const first = offered(solver, state);
  ok("turn one: Fake Out, not Last Resort", first.has("Fake Out") && !first.has("Last Resort"), [...first].join());
  const { found } = playTurn(solver, state, "Fake Out", 1);
  ok("Fake Out was playable", found);
  const second = offered(solver, state);
  ok("turn two: Last Resort is ready", second.has("Last Resort") && !second.has("Fake Out"), [...second].join());
}

// --- 4. beside three other moves -------------------------------------------------------------------
{
  const solver = makeSolver();
  const state = boardWith(solver, KANGA(["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]));
  ok("turn one: not offered", !offered(solver, state).has("Last Resort"));
  playTurn(solver, state, "Fake Out", 1);
  ok("after Fake Out: still waiting for two", !offered(solver, state).has("Last Resort"));
  playTurn(solver, state, "Double-Edge", 2);
  ok("after Double-Edge: still waiting for Sucker Punch", !offered(solver, state).has("Last Resort"));
  // Sucker Punch fails when the target is not attacking -- and a failed move is still a used one.
  playTurn(solver, state, "Sucker Punch", 3);
  ok("after all three: ready", offered(solver, state).has("Last Resort"), [...offered(solver, state)].join());

  // --- 5. leaving the field forgets it ---
  const kanga = state.active[0][0];
  const back = state.sides[0].find((m) => m && m.u.mon.pokemon_name === "Incineroar");
  const switchAction = solver.slotCandidates(state, 0, 0, { cap: 0 }).find((a) => a.into !== undefined && state.sides[0][a.into] === back);
  ok("a switch to the bench is offered", Boolean(switchAction));
  if (switchAction) {
    solver.applySwitches(state, [switchAction], 0, []);
    ok("the Pokemon that left has its bits cleared when it comes back", (() => {
      const again = solver.slotCandidates(state, 0, 0, { cap: 0 }).find((a) => a.into !== undefined && state.sides[0][a.into] === kanga);
      if (!again) return false;
      solver.applySwitches(state, [again], 0, []);
      return kanga.used === 0 && !offered(solver, state).has("Last Resort");
    })(), String(kanga.used));
  }
}

// --- 6. a described board ---------------------------------------------------------------------------
{
  const solver = makeSolver();
  const stood = boardWith(solver, KANGA(["Fake Out", "Last Resort"]), { justIn: false });
  ok("Fake Out + Last Resort, standing a turn: ready", offered(solver, stood).has("Last Resort"), [...offered(solver, stood)].join());
  const four = boardWith(solver, KANGA(["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]), { justIn: false });
  ok("four moves, standing a turn: still waiting", !offered(solver, four).has("Last Resort"));
  const told = boardWith(solver, KANGA(["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]),
    { justIn: false, used: ["Fake Out", "Double-Edge", "Sucker Punch"] });
  ok("four moves, and the row says all three were used: ready", offered(solver, told).has("Last Resort"));
  const fresh = boardWith(solver, KANGA(["Fake Out", "Last Resort"]), { justIn: true });
  ok("just in: nothing spent, not ready", !offered(solver, fresh).has("Last Resort"));
}

// --- 7. the planner, and the resolution ------------------------------------------------------------
{
  const solver = makeSolver();
  const t = solver.t;
  const state = boardWith(solver, KANGA(["Fake Out", "Last Resort"]));
  const kanga = state.active[0][0];
  const foe = state.active[1][0];
  const lrSlot = kanga.u.lastResortSlot;
  ok("the kit knows where Last Resort is", lrSlot === 1, String(lrSlot));
  const blocked = t.strike(kanga.u, foe.u, state.board, 0, 0, false, false, 1, 0, false);
  ok("strike skips it while it waits", blocked.slot !== lrSlot, JSON.stringify({ slot: blocked.slot, frac: blocked.frac }));
  const ready = t.strike(kanga.u, foe.u, state.board, 0, 0, false, false, 1, 0, true);
  ok("and picks it once ready", ready.slot === lrSlot && ready.frac > 0, JSON.stringify({ slot: ready.slot, frac: ready.frac }));
  // A Last Resort forced onto the turn before it is ready -- what a cached action could do. The
  // action is taken from a rule-OFF Solver's own list for the same board, so its shape is exactly
  // what a generator produces.
  const events = [];
  const loose = makeSolver(0);
  const looseState = boardWith(loose, KANGA(["Fake Out", "Last Resort"]));
  const forced = loose.slotCandidates(looseState, 0, 0, { cap: 0 }).find((a) => a.move === "Last Resort" && a.target === 0);
  ok("the rule-off list offers it, to borrow", Boolean(forced));
  const before = foe.hp;
  const plans = [solver.planFor(state, [{ ...forced }], 0), solver.planFor(state, [], 1)];
  if ((plans[0] || []).length) {
    t.plannedTurn(state.active, state.board, state.slower, 1, events, null, plans);
    ok("a forced unready Last Resort fails", events.some((e) => e.kind === "fails" && e.move === "Last Resort") && foe.hp === before,
      JSON.stringify(events.filter((e) => e.s === 0).map((e) => [e.kind, e.move])));
  } else {
    ok("the forced action could be planned at all", false);
  }
}

// --- 8. the played game's rebuilt boards, and the screen -------------------------------------------
{
  const solver = makeSolver();
  const state = boardWith(solver, KANGA(["Fake Out", "Last Resort"]));
  playTurn(solver, state, "Fake Out", 1);
  const kanga = state.active[0][0];
  const usedNames = kanga.u.moves.filter((info, slot) => info?.name && (kanga.used & (1 << slot))).map((info) => info.name);
  ok("the live board records Fake Out as used", usedNames.join() === "Fake Out", usedNames.join());
  const game = readFileSync(join(root, "builder", "play-game.js"), "utf8");
  ok("rowOf carries `used` to the boards the opponent searches", /used: \(m\.u\?\.moves \|\| \[\]\)\.filter/.test(game));
  ok("the view carries what a Last Resort is waiting for", /lastResortWaits: full \? lastResortWaits\(m\) : \[\]/.test(game));
  const page = readFileSync(join(root, "builder", "play-page.js"), "utf8");
  ok("the screen names the moves it waits for", /name === "lastresort" && \(mon\.lastResortWaits \|\| \[\]\)\.length/.test(page));
  // The rebuilt row, read back through buildState: the same readiness.
  const rebuilt = solver.buildState({
    sides: [
      [row(KANGA(["Fake Out", "Last Resort"]), { front: true, justIn: false, used: usedNames }), row(PARTNER, { front: true }), row(BENCH)],
      [row(TARGET, { front: true }), row(PARTNER, { front: true }), row(BENCH)],
    ],
    field: {},
  });
  ok("a rebuilt board is as ready as the live one", offered(solver, rebuilt).has("Last Resort"));
}

// --- 9. rule off: nothing moves ---------------------------------------------------------------------
{
  const solver = makeSolver(0);
  const state = boardWith(solver, KANGA(["Fake Out", "Double-Edge", "Last Resort", "Sucker Punch"]));
  ok("rule off: Last Resort is offered on turn one, as before", offered(solver, state).has("Last Resort"));
  const kanga = state.active[0][0];
  const foe = state.active[1][0];
  const a = solver.t.strike(kanga.u, foe.u, state.board, 0, 0, false, false, 1, 0, false);
  const b = solver.t.strike(kanga.u, foe.u, state.board, 0, 0, false, false, 1, 0, true);
  ok("rule off: strike ignores the flag", a === b);
}

console.log(`${checked} checked, ${failures.length} failed`);
for (const line of failures) console.log(`  FAIL ${line}`);
process.exit(failures.length ? 1 : 0);
