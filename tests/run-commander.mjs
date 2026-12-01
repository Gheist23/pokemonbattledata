// V573: Commander in the website's turn engine (TOURNAMENT_COMMANDER).
//
//   node tests/run-commander.mjs
//
// "When the Pokemon enters a battle, it goes inside the mouth of an ally Dondozo if one is on the
// field. The Pokemon then issues commands from there." What is checked here, against the
// Companion's own rule (`mcts/engine.py _commander_check`, tests/test_md_pokemon_v573.py):
//   * the rule's defaults: off for the Tournament Test proper, on for both live instances;
//   * the pair forms on a described board, and when Dondozo ARRIVES beside a Tatsugiri;
//   * Dondozo +2 Atk/Def/SpA/SpD/Spe, once -- and never again on a rebuilt board;
//   * Tatsugiri offers only a wait, is nobody's target, and no hit or status move reaches it;
//   * neither of the two is offered a switch;
//   * it ends the moment Dondozo falls, before the next action;
//   * the played game skips the slot, says why on the tile, and writes the log lines.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BuilderData } from "../builder/common.js";
import { DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { TournamentTest, TOURNAMENT_COMMANDER, tournamentCommanderOption } from "../builder/tournament-test.js";
import { Solver, SWITCH } from "../builder/solver.js";
import { PlayGame } from "../builder/play-game.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const appData = JSON.parse(readFileSync(join(root, "data", "builder", "app-data.json"), "utf8"));
const knownRaw = JSON.parse(readFileSync(join(root, "data", "builder", "known-teams.json"), "utf8"));
const effects = JSON.parse(readFileSync(join(root, "data", "builder", "move-effects.json"), "utf8"));
const meta = JSON.parse(readFileSync(join(root, "data", "builder", "meta-doubles.json"), "utf8"));

let checked = 0;
const failures = [];
const notes = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

function makeSolver(commanderRule = 1) {
  const engine = new DamageEngine(appData);
  const ev = new TeamEvaluator(null, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }));
  ev.setMetaRecords(meta.pokemon || []);
  const evaluation = new TeamEvaluation(ev);
  const tournament = new TournamentTest(evaluation, new KnownTeams(knownRaw), new TeamSuggestions(evaluation),
    { effects, liveHpRule: 1, chargeRule: 1, ppRule: 1, stagesRule: 1, abilityOpsRule: 1, commanderRule });
  const solver = new Solver(tournament);
  solver.t.rollHit = (hit) => hit.frac;
  return solver;
}

const set = (species, item, ability, nature, moves, bonuses) => ({
  species, form: species, item, ability, nature, moves, bonuses: [...bonuses],
});
const row = (s, extra = {}) => ({ set: s, hp: 100, front: false, ...extra });
const TATSUGIRI = set("Tatsugiri", "Choice Specs", "Commander", "Modest", ["Draco Meteor", "Muddy Water", "Icy Wind", "Protect"], [2, 0, 0, 32, 0, 32]);
// Black Glasses, not Leftovers: a +2 Defense Dondozo takes 5.6% from a Rock Slide, and Leftovers'
// 6.25% at the end of the turn puts it straight back to full -- which hid the hit from section 2.
const DONDOZO = set("Dondozo", "Black Glasses", "Unaware", "Impish", ["Liquidation", "Earthquake", "Protect", "Rest"], [32, 0, 32, 0, 2, 0]);
const GARCHOMP = set("Garchomp", "Life Orb", "Rough Skin", "Jolly", ["Earthquake", "Dragon Claw", "Rock Slide", "Protect"], [2, 32, 0, 0, 0, 32]);
const INCINEROAR = set("Incineroar", "Sitrus Berry", "Intimidate", "Careful", ["Fake Out", "Flare Blitz", "Knock Off", "Will-O-Wisp"], [32, 0, 2, 0, 32, 0]);
const AMOONGUSS = set("Amoonguss", "Rocky Helmet", "Regenerator", "Calm", ["Spore", "Pollen Puff", "Rage Powder", "Protect"], [32, 0, 2, 0, 32, 0]);

const foes = [row(GARCHOMP, { front: true }), row(INCINEROAR, { front: true }), row(AMOONGUSS)];
const stages = (m) => [m.atk || 0, m.def || 0, m.spa || 0, m.spd || 0, m.spe || 0].join("/");

// --- 1. the rule's defaults -------------------------------------------------------------------
{
  ok("the Tournament Test proper leaves it off", TOURNAMENT_COMMANDER === 0);
  ok("an absent option means the default", tournamentCommanderOption(undefined) === 0);
  ok("version 1 turns it on", tournamentCommanderOption(1) === 1);
  const worker = readFileSync(join(root, "builder", "analysis-worker.js"), "utf8");
  ok("the Solver and the played game both ask for it", (worker.match(/commanderRule: 1/g) || []).length === 2);
}

// --- 2. a described board ----------------------------------------------------------------------
{
  const solver = makeSolver();
  const state = solver.buildState({ sides: [[row(TATSUGIRI, { front: true }), row(DONDOZO, { front: true }), row(AMOONGUSS)], foes], field: {} });
  const [tatsu, dondozo] = state.active[0];
  ok("the pair stands together, so Tatsugiri is inside", tatsu.commanding === true && !dondozo.commanding);
  ok("Dondozo's five stats are +2", stages(dondozo) === "2/2/2/2/2", stages(dondozo));
  ok("Tatsugiri's own stats are untouched", stages(tatsu) === "0/0/0/0/0", stages(tatsu));

  const own = solver.slotCandidates(state, 0, 0, { cap: 0 });
  ok("Tatsugiri is offered only a wait", own.length === 1 && own[0].wait && own[0].commanding, JSON.stringify(own));
  const dondozoActions = solver.slotCandidates(state, 0, 1, { cap: 0 });
  ok("Dondozo still has its moves", dondozoActions.some((a) => a.move === "Liquidation"));
  ok("...and no switch", !dondozoActions.some((a) => a.kind === SWITCH));
  for (const position of [0, 1]) {
    const theirs = solver.slotCandidates(state, 1, position, { cap: 0 });
    ok(`the foe in seat ${position} never aims at Tatsugiri`, !theirs.some((a) => a.target === 0), theirs.filter((a) => a.target === 0).map((a) => a.move).join());
  }

  const garchomp = state.active[1][0];
  const slot = garchomp.u.moves.findIndex((info) => info.name === "Dragon Claw");
  const hit = solver.t.hitOn(garchomp, tatsu, slot, state.board);
  ok("a Dragon Claw would hit it hard if it could", hit.frac > 0.5, String(hit.frac));
  ok("...but no hit reaches it", solver.t.deal(garchomp, tatsu, hit, null) === false && tatsu.hp === 1);
  ok("...nor does a dart", solver.t.dartLands(garchomp, tatsu, slot, state.board, garchomp.u.moves[slot]) === false);
  ok("...nor a status move", solver.t.statusBlock({ pr: 0 }, tatsu, state.board) === "Commander");
  const key = solver.shapeOf(state);
  tatsu.commanding = false;
  ok("being inside is part of the search's key", solver.shapeOf(state) !== key);
  tatsu.commanding = true;

  // A full turn: Garchomp's Rock Slide hits both seats but one of them is inside Dondozo.
  const events = [];
  const rock = solver.slotCandidates(state, 1, 0, { cap: 0 }).find((a) => a.move === "Rock Slide");
  const plans = [solver.planFor(state, [], 0), solver.planFor(state, rock ? [rock] : [], 1)];
  solver.t.plannedTurn(state.active, state.board, state.slower, 1, events, null, plans);
  ok("Rock Slide was on offer", Boolean(rock));
  ok("a spread hit leaves the commanding Tatsugiri whole", tatsu.hp === 1, String(tatsu.hp));
  ok("...and lands on Dondozo", dondozo.hp < 1, String(dondozo.hp));
}

// --- 3. with the rule off ----------------------------------------------------------------------
{
  const solver = makeSolver(0);
  const state = solver.buildState({ sides: [[row(TATSUGIRI, { front: true }), row(DONDOZO, { front: true })], foes], field: {} });
  const [tatsu, dondozo] = state.active[0];
  ok("rule 0: nobody goes in and nothing rises", !tatsu.commanding && stages(dondozo) === "0/0/0/0/0");
  ok("rule 0: Tatsugiri acts as before", solver.slotCandidates(state, 0, 0, { cap: 0 }).some((a) => a.move === "Draco Meteor"));
}

// --- 4. Dondozo arriving beside a Tatsugiri -----------------------------------------------------
{
  const solver = makeSolver();
  const state = solver.buildState({ sides: [[row(TATSUGIRI, { front: true }), row(AMOONGUSS, { front: true }), row(DONDOZO)], foes], field: {} });
  const tatsu = state.active[0][0];
  ok("no Dondozo, no command", !tatsu.commanding);
  const into = state.sides[0].findIndex((m) => m.u.species === "Dondozo");
  const events = [];
  solver.applyChosenTurn(state, [{ position: 1, kind: SWITCH, into }], [], 1, events);
  const dondozo = state.active[0][1];
  ok("Dondozo came in", dondozo && dondozo.u.species === "Dondozo");
  ok("Tatsugiri went into its mouth the moment it arrived", tatsu.commanding === true);
  ok("...and Dondozo took the +2 once", stages(dondozo) === "2/2/2/2/2", stages(dondozo));
  const told = events.find((e) => e.kind === "commander");
  ok("the turn says so, naming both", told && told.actor === tatsu.u && told.target === dondozo.u);
  ok("...with the stages the tile animates", told?.stages?.[0]?.moved?.length === 5, JSON.stringify(told?.stages));
}

// --- 5. it ends when Dondozo falls --------------------------------------------------------------
{
  const solver = makeSolver();
  const state = solver.buildState({ sides: [[row(TATSUGIRI, { front: true }), row(DONDOZO, { front: true }), row(AMOONGUSS)], foes], field: {} });
  const [tatsu, dondozo] = state.active[0];
  dondozo.hp = 0;
  dondozo.out = true;
  const events = [];
  solver.t.commanderRelease(state.active, events);
  ok("a fallen Dondozo lets Tatsugiri out at once", tatsu.commanding === false);
  ok("...and the log says so", events.some((e) => e.kind === "commanderend" && e.actor === tatsu.u));
  ok("...after which it acts again", solver.slotCandidates(state, 0, 0, { cap: 0 }).some((a) => a.move === "Draco Meteor"));
  ok("...and can be aimed at", solver.slotCandidates(state, 1, 0, { cap: 0 }).some((a) => a.target === 0));
}

// --- 6. a rebuilt board is taken as it is ------------------------------------------------------
{
  const solver = makeSolver();
  const state = solver.buildState({ sides: [[
    row(TATSUGIRI, { front: true, commanding: true }),
    row(DONDOZO, { front: true, commanding: false, atk: 2, spa: 2, spe: 2 }),
  ], foes], field: {} });
  const [tatsu, dondozo] = state.active[0];
  ok("a row that says it is inside is inside", tatsu.commanding === true);
  ok("...and the boost it already carries is not given twice", dondozo.atk === 2 && dondozo.spa === 2 && dondozo.spe === 2, stages(dondozo));
  const loose = solver.buildState({ sides: [[
    row(TATSUGIRI, { front: true, commanding: false }), row(DONDOZO, { front: true, commanding: false }),
  ], foes], field: {} });
  ok("a row that says it is NOT inside is taken at its word", loose.active[0][0].commanding === false);
}

// --- 7. the played game ------------------------------------------------------------------------
{
  const solver = makeSolver();
  const state = solver.buildState({ sides: [[row(TATSUGIRI, { front: true }), row(DONDOZO, { front: true }), row(AMOONGUSS)], foes], field: {} });
  const game = Object.create(PlayGame.prototype);
  game.solver = solver;
  game.state = state;
  const options = game.options();
  ok("the player's Tatsugiri slot is skipped, and says why", options[0].empty === true && options[0].commanding === true, JSON.stringify(options[0]));
  ok("...while Dondozo's is a real choice without a switch", !options[1].empty && options[1].actions.length > 0
    && !options[1].actions.some((a) => a.kind === SWITCH));
  const rowOut = game.rowOf(state.active[0][0], 0, TATSUGIRI);
  const rowDondozo = game.rowOf(state.active[0][1], 0, DONDOZO);
  ok("a rebuilt row carries it", rowOut.commanding === true && rowDondozo.commanding === false);
  ok("...and Dondozo's Sp. Def stage with it", rowDondozo.spd === 2 && rowDondozo.def === 2, JSON.stringify({ def: rowDondozo.def, spd: rowDondozo.spd }));
  const named = { solver: { label: (u) => u.species } };
  const tatsu = state.active[0][0].u;
  const dondozo = state.active[0][1].u;
  const line = PlayGame.prototype.noteFor.call(named, { kind: "commander", actor: tatsu, target: dondozo });
  ok("the log line", line === "Tatsugiri went into Dondozo's mouth, and Dondozo's stats rose sharply", line);
  ok("...and the way back out", PlayGame.prototype.noteFor.call(named, { kind: "commanderend", actor: tatsu })
    === "Tatsugiri came out of Dondozo's mouth");
  ok("Mega Tatsugiri's entry boost is said too", PlayGame.prototype.noteFor.call(named,
    { kind: "entryboost", actor: tatsu, stages: [{ moved: [{ stat: "spa", by: 1, to: 1 }] }] }) === "Tatsugiri's Sp. Atk rose");
  notes.push(`player slots: ${options.map((o) => (o.commanding ? "inside" : o.empty ? "empty" : `${o.actions.length} actions`)).join(" | ")}`);
}

// --- 8. a game that STARTS with the pair says so ------------------------------------------------
// Found in the browser: the dealt board went through `buildState`, which formed the pair silently
// (a described board's rule), so the opening listed both leads coming out and never Commander.
{
  const solver = makeSolver();
  const data = new BuilderData(appData);
  data.ingestMeta("Doubles", meta);
  const game = new PlayGame(solver, data, "Doubles", JSON.parse(readFileSync(join(root, "data", "builder", "pokemon-sets.json"), "utf8")).sets);
  // No Intimidate in the foe's front row: Incineroar there takes Dondozo's Attack back to +1, which
  // is right and is not what this section measures.
  const view = game.start({ player: [TATSUGIRI, DONDOZO, GARCHOMP, INCINEROAR], foe: [GARCHOMP, AMOONGUSS, INCINEROAR, DONDOZO], seed: 7 });
  const [tatsu, dondozo] = game.state.active[0];
  ok("the game opens with Tatsugiri inside", tatsu.commanding === true);
  ok("...and Dondozo boosted exactly once", stages(dondozo) === "2/2/2/2/2", stages(dondozo));
  const opening = game.log[0];
  ok("the opening's notes say it", (opening.notes || []).some((line) => /went into Dondozo's mouth/.test(line)), JSON.stringify(opening.notes));
  ok("...and so does its stream", (opening.stream || []).some((step) => /went into Dondozo's mouth/.test(step.text || "")),
    JSON.stringify((opening.stream || []).map((step) => step.text || step.kind)));
  const tile = view.sides[0].find((mon) => mon.tag === tatsu.tag);
  ok("the tile knows it is inside", tile?.commanding === true);
  // IN THE GAME'S ORDER: both come out, then Commander. Seen in the browser before `entryFired`:
  // the faster Tatsugiri entered first and went into a Dondozo the log had not sent out yet.
  const stream = opening.stream || [];
  const sent = stream.findIndex((step) => step.kind === "send" && step.side === 0 && step.tag === dondozo.tag);
  const said = stream.findIndex((step) => /went into Dondozo's mouth/.test(step.text || ""));
  ok("Dondozo comes out before Tatsugiri goes in", sent >= 0 && said > sent, `send ${sent}, commander ${said}`);

  // A WATCHED TURN in which Dondozo's Earthquake reaches its own partner. The played game wraps
  // the engine's `deal` to record every attempt, and that wrapper asked `this.solver` -- which
  // the engine does not have -- the first time a hit met a commanding Tatsugiri. Found in the
  // browser as a TypeError on turn one; the sections above never went through `resolve`.
  const quake = solver.slotCandidates(game.state, 0, 1, { cap: 0 }).find((a) => a.move === "Earthquake");
  let record = null;
  let thrown = "";
  try {
    record = game.resolve([quake], []);
  } catch (error) {
    thrown = String(error?.stack || error);
  }
  ok("a played turn with Earthquake beside a commanding Tatsugiri resolves", Boolean(record) && !thrown, thrown.slice(0, 300));
  ok("...and Tatsugiri takes none of it", game.state.active[0][0].hp === 1, String(game.state.active[0][0].hp));
  const lines = (game.log[game.log.length - 1]?.stream || []).map((step) => step.text || "");
  ok("...which the turn says, in the game's words", lines.some((line) => /Tatsugiri is inside Dondozo's mouth and cannot be hit/.test(line)),
    JSON.stringify(lines.filter(Boolean)));
}

for (const note of notes) console.log(note);
if (failures.length) {
  console.error(`\n${failures.length} of ${checked} checks failed:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\n${checked} checks, all passed.`);
