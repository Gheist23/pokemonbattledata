#!/usr/bin/env node
// The played game (/play/) against the rules of Pokemon Champions.
//
// Every other play suite builds its engine with `{ effects }` alone, which is the PUBLISHED
// Tournament Test's rule set -- so none of them could see a rule that only the played game and
// the Solver page turn on. This one reads the rule set out of the worker's own
// `evaluation.playTournament` call and plays under exactly that, which is what a person on the
// page plays against.
//
// What it holds the page to, from a play-test on 20 Dec 2026:
//   1. the worker gives both live engines the Champions rules and the item triggers, and the
//      published Tournament Test neither;
//   2. Tailwind for four turns and Trick Room for five, paralysis one turn in eight, sleep and
//      freeze timed as Champions times them, and a turn ordered as it is played -- a Speed that
//      changes mid-turn reorders what is still to come (champions-rules.js);
//   3. a status move the opponent's search chose does what it says (Roost heals);
//   4. the opening sends all four out before any Ability, and says the cause before the effect;
//   5. a replacement the player picks is logged, with its Intimidate;
//   6. held items fire: a terrain seed, a White Herb against Intimidate and against Close
//      Combat, a Focus Sash -- and Unburden doubles its holder's Speed until it leaves;
//   7. the moves, Abilities and items the audit of the same day found played wrong: Protect's
//      1-in-3 chain, Fake Out after a switch-in and against Armor Tail's partner, a spread move
//      with one target left, Psychic and Misty Terrain, Thunder Wave into Ground, Taunt's three
//      turns, Assault Vest, Toxic's first sixteenth, snow, Guts, Regenerator, Defiant on every
//      drop and the stages said as they move, and Intimidate against a Mega's own Ability;
//   8. the second audit: Lightning Rod and Storm Drain draw and take in, Volt Absorb heals and
//      Flash Fire powers up; a Choice item locks; Last Respects counts the fallen; the Species
//      and Item Clauses; a Speed tie is a coin; the side that fainted last wins and the turn
//      limit is a draw, as in Ranked; a pivot leaves the moment its move is done; a Fake Out's
//      flinch is not said for a Pokemon that fainted; Intimidate into Defiant says both;
//      Encore repeats the last move used for three turns (four after the target moved) and
//      takes over a move not yet made; a Weakness Policy goes off; the last to move is not
//      protected; Stomping Tantrum doubles after a move that failed, and only then; Justified and
//      Weak Armor answer the hits they answer; Hospitality heals the partner on entry; Body Press
//      counts its user's Defense boosts;
//   9. the ten moves the game never offered (21 Dec 2026): Haze, Perish Song, Yawn, Disable,
//      Substitute, Ally Switch, Quash, After You, Instruct and Explosion, and Memento with them --
//      played as Champions plays them, and looked at by the search.
//  10. four more the game played wrong (21 Dec 2026): a Hyper Beam that lands costs its user the
//      next turn; Throat Chop shuts off sound moves for two turns; Spiky Shield, King's Shield and
//      Baneful Bunker answer the contact move they stop, and King's Shield lets a status move
//      through; Trick swaps the held items, frees its user's Choice lock and never moves a Mega
//      Stone.
//
// Usage: node tests/run-play-rules.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BuilderData, makeSet } from "../builder/common.js";
import { compact, DamageEngine } from "../builder/engine.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import { TeamSuggestions } from "../builder/team-suggest.js";
import { KnownTeams } from "../builder/known-teams.js";
import { ACTION_KINDS, TERRAINS, TournamentTest, WEATHERS } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import { PlayGame, TURN_LIMIT } from "../builder/play-game.js";
import { clauseBreach } from "../builder/champions-rules.js";
import { sleepTriesRolled, thawsOnTry, PARALYSIS_LOSS } from "../builder/champions-rules.js";
import { itemSentence } from "../builder/item-triggers.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

const FORMAT = "Doubles";
const appData = read("data", "builder", "app-data.json");
const library = read("data", "builder", "pokemon-sets.json").sets;
const meta = read("data", "builder", `meta-${FORMAT.toLowerCase()}.json`);
const effects = read("data", "builder", "move-effects.json");
const data = new BuilderData(appData);
data.ingestMeta(FORMAT, meta);
const engine = new DamageEngine(appData);
const ev = new TeamEvaluator(data, engine, FORMAT, normalizeSettings({ ...DEFAULT_SETTINGS }));
ev.setMetaRecords(meta.pokemon || []);
const evaluation = new TeamEvaluation(ev);
const known = new KnownTeams(read("data", "builder", "known-teams.json"));

// ---------------------------------------------------------------------------
// 1. THE WORKER: what each engine is built with.
// ---------------------------------------------------------------------------
const worker = readFileSync(join(root, "builder", "analysis-worker.js"), "utf8");
const callOf = (name) => worker.match(new RegExp(`evaluation\\.${name} \\|\\|= new TournamentTest\\([\\s\\S]*?\\);`))?.[0] || "";
const rulesOf = (call) => Object.fromEntries((call.match(/(\w+Rule):\s*(\d+)/g) || [])
  .map((pair) => pair.split(/:\s*/)).map(([key, value]) => [key, Number(value)]));
const playRules = rulesOf(callOf("playTournament"));
const solverRules = rulesOf(callOf("solverTournament"));
const published = rulesOf(callOf("tournament"));
ok("the worker builds the played game's engine", Object.keys(playRules).length > 10, JSON.stringify(playRules));
for (const rule of ["championsRule", "itemTriggerRule"]) {
  ok(`the played game has ${rule}`, playRules[rule] === 1);
  ok(`and so does the Solver page`, solverRules[rule] === 1);
  ok(`and the published Tournament Test does not`, !(rule in published), callOf("tournament").slice(0, 200));
}

const live = new TournamentTest(evaluation, known, new TeamSuggestions(evaluation), { effects, ...playRules });
const solver = new Solver(live);
const off = new TournamentTest(evaluation, known, new TeamSuggestions(evaluation), { effects, ...playRules, championsRule: 0, itemTriggerRule: 0 });
const offSolver = new Solver(off);

/** A set from a species name plus overrides, off the common set. */
const setOf = (name, over = {}) => {
  const [species, form] = data.resolve(name, name);
  const base = data.commonSet(FORMAT, species, form) || {};
  return makeSet({ ...base, species, form, ...over, moves: [...(over.moves || base.moves || [])] });
};
const newGame = (player, foe, seed = 1, which = solver) => {
  const game = new PlayGame(which, data, FORMAT, library, { sheet: "open", pickReplacement: true });
  game.start({ player, foe, seed });
  return game;
};
/** Our option id for a move (or "switch:Name") at `position`, aimed at `target`. */
const pick = (game, position, what, target = undefined) => {
  const slot = game.options()[position];
  if (!slot || slot.empty) return null;
  const found = slot.actions.filter((a) => (what.startsWith("switch:")
    ? a.into !== null && a.into !== undefined && compact(game.state.sides[0][a.into]?.u?.species || "").includes(compact(what.slice(7)))
    : compact(a.move || a.label || "") === compact(what) && !a.mega));
  const chosen = target === undefined ? found[0] : found.find((a) => a.target === target);
  return chosen ? chosen.id : null;
};
/** The opponent's action for a move at `position`, as the search would hand it over. */
const foeAction = (game, position, what, target = undefined) => {
  const list = game.solver.slotCandidates(game.state, 1, position, { cap: 0 });
  const found = list.filter((a) => compact(a.move || "") === compact(what) && !a.mega);
  const chosen = target === undefined ? found[0] : found.find((a) => a.target === target);
  return chosen ? { ...chosen, position } : { position, kind: 0, wait: true };
};
const turn = (game, ours, theirs) => game.resolve(game.jointFrom(game.options(), ours), theirs);
const notesOf = (stream) => (stream || []).filter((step) => step.kind === "note").map((step) => step.text);
const find = (game, s, name) => game.state.sides[s].find((m) => compact(m.u.species) === compact(name));

// ---------------------------------------------------------------------------
// 2. CHAMPIONS RULES
// ---------------------------------------------------------------------------
ok("Tailwind is set for four turns", live.tailwindSet() === 4, String(live.tailwindSet()));
ok("Trick Room for five", live.trickRoomSet() === 5, String(live.trickRoomSet()));
ok("and the published engine keeps three and four", off.tailwindSet() === 3 && off.trickRoomSet() === 4);
ok("paralysis takes one turn in eight", live.parLoss === PARALYSIS_LOSS && PARALYSIS_LOSS === 0.125, String(live.parLoss));
ok("and one in four without the rule", off.parLoss === 0.25, String(off.parLoss));
ok("sleep: a third of sleepers wake on the second try", sleepTriesRolled(() => 0.2) === 1 && sleepTriesRolled(() => 0.5) === 2);
ok("freeze: a quarter thaw on a try", thawsOnTry(1, () => 0.2) && !thawsOnTry(1, () => 0.3));
ok("and the third try always thaws", thawsOnTry(3, () => 0.99));

// A played Tailwind: set on turn 1, up for turns 2, 3 and 4, gone for turn 5.
{
  const player = [setOf("Whimsicott", { moves: ["Tailwind", "Moonblast", "Protect", "Encore"] }), setOf("Rillaboom"), setOf("Heatran"), setOf("Sneasler")];
  const foe = [setOf("Staraptor"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")];
  const game = newGame(player, foe, 9);
  const up = [];
  for (let n = 1; n <= 5 && !game.over(); n += 1) {
    turn(game, [pick(game, 0, n === 1 ? "Tailwind" : "Protect"), pick(game, 1, "Protect")],
      [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
    up.push(game.state.board.tw[0]);
    if (game.view().replacement) game.chooseReplacement(game.view().replacement.choices[0].tag);
  }
  ok("a Tailwind set on turn 1 is up after turns 1-3 and gone after turn 4", up.slice(0, 4).join(",") === "3,2,1,0", up.join(","));
}

// DYNAMIC SPEED ORDER: a Prankster Tailwind lets its partner outspeed in the turn it went up.
{
  const player = [setOf("Whimsicott", { ability: "Prankster", moves: ["Tailwind", "Moonblast", "Protect", "Encore"] }),
    setOf("Rillaboom", { ability: "Grassy Surge", moves: ["Wood Hammer", "Protect", "Fake Out", "High Horsepower"] }), setOf("Heatran"), setOf("Sneasler")];
  const foe = [setOf("Garchomp", { moves: ["Dragon Claw", "Protect", "Earthquake", "Rock Slide"] }), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")];
  const order = (which) => {
    const game = newGame(player, foe, 3, which);
    const rilla = find(game, 0, "Rillaboom");
    const chomp = find(game, 1, "Garchomp");
    const slower = which.t.speed(rilla, game.state.board) < which.t.speed(chomp, game.state.board)
      && 2 * which.t.speed(rilla, game.state.board) > which.t.speed(chomp, game.state.board);
    const record = turn(game, [pick(game, 0, "Tailwind"), pick(game, 1, "Wood Hammer", 0)],
      [foeAction(game, 0, "Dragon Claw", 1), foeAction(game, 1, "Protect")]);
    const movers = record.stream.filter((step) => step.kind === "move")
      .map((step) => game.state.sides[step.side].find((m) => m.tag === step.tag)?.u?.species || "?");
    return { slower, movers };
  };
  const on = order(solver);
  const was = order(offSolver);
  ok("the board is one where only Tailwind can change the order", on.slower, JSON.stringify(on));
  ok("with the rule, Rillaboom moves before Garchomp in the Tailwind turn",
    on.movers.indexOf("Rillaboom") >= 0 && on.movers.indexOf("Rillaboom") < on.movers.indexOf("Garchomp"), on.movers.join(" > "));
  ok("without it, the order the turn began with stands",
    was.movers.indexOf("Garchomp") >= 0 && was.movers.indexOf("Garchomp") < was.movers.indexOf("Rillaboom"), was.movers.join(" > "));
}

// Sleep and freeze, tried by hand: `conditionHolds` is the one place a played turn asks.
{
  const game = newGame([setOf("Sneasler"), setOf("Rillaboom"), setOf("Heatran"), setOf("Whimsicott")],
    [setOf("Garchomp"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 3);
  const m = game.state.active[0][0];
  const tries = (idle, rolls) => {
    m.st.slp = 1; m.sleep = true; m.idle = idle;
    let lost = 0;
    for (let i = 0; i < 4; i += 1) {
      const events = [];
      live.effectRoll = () => rolls.shift() ?? 0.99;
      const held = live.conditionHolds({ idle: m.idle, st: { ...m.st } }, m, 0, events);
      live.effectRoll = null;
      if (!held) break;
      lost += 1;
    }
    return lost;
  };
  ok("a sleeper rolled for one lost try loses one, then wakes", tries(1, []) === 1 && m.st.slp === 0);
  ok("and one rolled for two loses two", tries(2, []) === 2 && m.st.slp === 0);
  const thaw = (rolls) => {
    m.st.slp = 0; m.sleep = false; m.idle = 0;
    m.st.frz = 1; m.frozen = true; m.frzTries = 0;
    let lost = 0;
    for (let i = 0; i < 5; i += 1) {
      live.effectRoll = () => rolls.shift() ?? 0.99;
      const held = live.conditionHolds({ idle: 0, st: { ...m.st } }, m, 0, []);
      live.effectRoll = null;
      if (!held) break;
      lost += 1;
    }
    return lost;
  };
  ok("a frozen Pokemon that rolls a thaw on its first try loses none", thaw([0.1]) === 0);
  ok("and one that never rolls one thaws on its third try", thaw([0.9, 0.9, 0.9]) === 2, String(m.st.frz));
}

// ---------------------------------------------------------------------------
// 3. A STATUS MOVE THE SEARCH CHOSE DOES WHAT IT SAYS
// ---------------------------------------------------------------------------
{
  // Both of ours protect, so the only thing that moves Staraptor's health is its own Roost.
  // NOT the common set's Assault Vest: a Vest holder cannot choose Protect (section 7).
  const game = newGame([setOf("Rillaboom", { item: "Miracle Seed", moves: ["Protect", "Wood Hammer", "Fake Out", "Grassy Glide"] }), setOf("Sneasler"), setOf("Heatran"), setOf("Whimsicott")],
    [setOf("Staraptor", { item: "Sharp Beak", moves: ["Roost", "Brave Bird", "Close Combat", "Protect"] }), setOf("Heatran"), setOf("Regidrago"), setOf("Scovillain")], 5);
  const bird = game.state.active[1][0];
  bird.hp = 0.3;
  const roost = foeAction(game, 0, "Roost");
  // The report used to drop the move's ops; `readJoint` restores them from the move itself.
  const { ops, ...bare } = roost;
  const [read0] = game.readJoint([bare]);
  ok("a Roost handed over without its ops gets them back", Array.isArray(read0.ops) && read0.ops.length > 0, JSON.stringify(read0).slice(0, 160));
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [read0, foeAction(game, 1, "Protect")]);
  ok("and it heals", bird.hp > 0.75, String(bird.hp));
  const solverSrc = readFileSync(join(root, "builder", "solver.js"), "utf8");
  ok("the search's report carries the ops itself", /ops: Array\.isArray\(a\.ops\) \? a\.ops : null/.test(solverSrc));
}

// ---------------------------------------------------------------------------
// 4. THE OPENING: four out, then the Abilities, cause before effect
// ---------------------------------------------------------------------------
{
  const game = newGame([setOf("Sneasler", { item: "Focus Sash", ability: "Unburden" }), setOf("Rillaboom"), setOf("Heatran"), setOf("Whimsicott")],
    [setOf("Incineroar"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 4);
  const stream = game.log[0].stream;
  const kinds = stream.map((step) => step.kind);
  const lastSend = kinds.lastIndexOf("send");
  const firstOther = kinds.findIndex((kind) => kind !== "send");
  ok("the opening sends all four out first", kinds.filter((k) => k === "send").length === 4 && lastSend < firstOther, kinds.join(" "));
  const intim = stream.findIndex((step) => step.kind === "note" && /Incineroar/.test(step.text) && /Attack/.test(step.text));
  const fell = stream.findIndex((step) => step.kind === "stage" && step.stat === "atk" && step.by < 0);
  ok("and Intimidate is said before the Attack it took", intim >= 0 && fell > intim, `${intim} vs ${fell}: ${kinds.join(" ")}`);
}

// ---------------------------------------------------------------------------
// 5. A REPLACEMENT THE PLAYER PICKED IS LOGGED
// ---------------------------------------------------------------------------
{
  const game = newGame([setOf("Rillaboom"), setOf("Sneasler"), setOf("Incineroar"), setOf("Whimsicott")],
    [setOf("Garchomp", { moves: ["Protect", "Earthquake", "Dragon Claw", "Rock Slide"] }), setOf("Staraptor", { moves: ["Protect", "Close Combat", "Brave Bird", "Roost"] }), setOf("Regidrago"), setOf("Scovillain")], 4);
  game.state.active[0][1].hp = 0.02;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect") || pick(game, 1, "Close Combat", 0)],
    [foeAction(game, 0, "Rock Slide"), foeAction(game, 1, "Protect")]);
  let choice = game.view().replacement;
  if (!choice) {
    // Sneasler protected; go again without it.
    turn(game, [pick(game, 0, "Wood Hammer", 0) || pick(game, 0, "Grassy Glide", 0), pick(game, 1, "Close Combat", 0)],
      [foeAction(game, 0, "Rock Slide"), foeAction(game, 1, "Protect")]);
    choice = game.view().replacement;
  }
  ok("a knockout asks who comes in", Boolean(choice), JSON.stringify(game.view().standing));
  const inc = choice?.choices?.find((c) => /Incineroar/.test(c.name));
  if (inc) {
    game.chooseReplacement(inc.tag);
    const steps = game.lastArrival?.stream || [];
    ok("the arrival is logged", steps.some((step) => step.kind === "send"), JSON.stringify(steps.map((s) => s.kind)));
    ok("with its Intimidate", notesOf(steps).some((text) => /Incineroar/.test(text)), JSON.stringify(notesOf(steps)));
    const last = game.log[game.log.length - 1].stream || [];
    ok("and the turn's own record ends with it", last.slice(-steps.length).every((step, i) => step === steps[i]));
  }
}

// ---------------------------------------------------------------------------
// 6. HELD ITEMS THAT FIRE, AND UNBURDEN
// ---------------------------------------------------------------------------
const plainSpeed = (game, m) => game.solver.t.speedOf(m.u, game.state.board.w, game.state.board.tw[m.s] > 0, m.spe || 0);

// 6a. A Grassy Seed on a Grassy Surge team.
{
  const player = [setOf("Rillaboom", { ability: "Grassy Surge" }), setOf("Sneasler", { item: "Grassy Seed", ability: "Unburden" }), setOf("Incineroar"), setOf("Whimsicott")];
  const foe = [setOf("Garchomp"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")];
  const game = newGame(player, foe, 4);
  const sneasler = find(game, 0, "Sneasler");
  ok("the seed is eaten when the terrain goes up", sneasler.u.mon.item === "" && sneasler.itemGone === true, sneasler.u.mon.item);
  ok("and its stage is on the board", sneasler.def === 1, String(sneasler.def));
  ok("Unburden doubles its Speed", Math.abs(live.speed(sneasler, game.state.board) - 2 * plainSpeed(game, sneasler)) < 1e-9,
    `${live.speed(sneasler, game.state.board)} vs ${plainSpeed(game, sneasler)}`);
  ok("and the log says the seed fired", notesOf(game.log[0].stream).some((text) => text === "The Grassy Seed raised Sneasler's Defense!"),
    JSON.stringify(notesOf(game.log[0].stream)));
  // The opponent's search sees it: the row it rebuilds from is itemless and fast.
  const row = game.rowOf(sneasler, 0);
  ok("the opponent's board has no seed left to eat", row.set.item === "" && row.unburden === true, JSON.stringify({ item: row.set.item, unburden: row.unburden }));
  // It leaves, and Unburden goes with it; the seed does not come back.
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "switch:Incineroar")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("Unburden ends when it switches out", sneasler.unburden === false && !game.state.active[0].includes(sneasler));
  ok("and the seed is still gone", sneasler.u.mon.item === "");
  // The published engine does none of this.
  const plain = newGame(player, foe, 4, offSolver);
  const theirs = find(plain, 0, "Sneasler");
  ok("without the rule the seed stays held", compact(theirs.u.mon.item) === "grassyseed" && !theirs.unburden);
  ok("and Sneasler keeps its plain Speed", Math.abs(off.speed(theirs, plain.state.board) - plainSpeed(plain, theirs)) < 1e-9);
}

// 6b. A White Herb against Intimidate.
{
  const game = newGame([setOf("Sneasler", { item: "White Herb", ability: "Unburden" }), setOf("Rillaboom"), setOf("Whimsicott"), setOf("Garchomp")],
    [setOf("Incineroar", { ability: "Intimidate" }), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 4);
  const sneasler = find(game, 0, "Sneasler");
  ok("the herb puts the Attack back", sneasler.atk === 0, String(sneasler.atk));
  ok("and is spent doing it", sneasler.u.mon.item === "" && sneasler.whiteHerbUsed === true);
  ok("which earns Unburden", sneasler.unburden === true);
  const stream = game.log[0].stream;
  const fell = stream.findIndex((step) => step.kind === "stage" && step.tag === sneasler.tag && step.side === 0 && step.by < 0);
  const herb = stream.findIndex((step) => step.kind === "note" && step.text === "Sneasler returned its stats to normal using its White Herb!");
  ok("the log says the drop, then the herb", fell >= 0 && herb > fell, `${fell} vs ${herb}`);
  const rilla = find(game, 0, "Rillaboom");
  ok("and its partner, with no herb, keeps the drop", rilla.atk === -1, String(rilla.atk));
}

// 6c. A White Herb against Close Combat's own drops.
{
  const game = newGame([setOf("Sneasler", { item: "White Herb", ability: "Unburden" }), setOf("Whimsicott"), setOf("Rillaboom"), setOf("Garchomp")],
    [setOf("Kingambit"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 4);
  const sneasler = find(game, 0, "Sneasler");
  const record = turn(game, [pick(game, 0, "Close Combat", 0), pick(game, 1, "Protect")],
    [foeAction(game, 0, "Protect").wait ? foeAction(game, 0, "Iron Head") : foeAction(game, 0, "Iron Head"), foeAction(game, 1, "Protect")]);
  ok("Close Combat's drops are refused", (sneasler.def || 0) === 0 && (sneasler.spd || 0) === 0);
  ok("by the herb, which is gone", sneasler.u.mon.item === "" && sneasler.unburden === true);
  ok("and said", notesOf(record.stream).includes("Sneasler returned its stats to normal using its White Herb!"), JSON.stringify(notesOf(record.stream)));
  ok("Sneasler's own move is still in the stream after its unit was rebuilt",
    record.stream.some((step) => step.kind === "move" && step.side === 0 && step.tag === sneasler.tag), JSON.stringify(record.stream.map((s) => s.kind)));
}

// 6d. A Focus Sash says so.
{
  const game = newGame([setOf("Whimsicott", { item: "Focus Sash" }), setOf("Rillaboom"), setOf("Heatran"), setOf("Garchomp")],
    [setOf("Sneasler", { moves: ["Dire Claw", "Close Combat", "Fake Out", "Protect"] }), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 6);
  const whimsicott = find(game, 0, "Whimsicott");
  const at = game.state.active[0].indexOf(whimsicott);
  const record = turn(game, [pick(game, 0, "Protect") && at !== 0 ? pick(game, 0, "Protect") : pick(game, 0, "Moonblast", 0), pick(game, 1, "Protect")],
    [foeAction(game, 0, "Dire Claw", at), foeAction(game, 1, "Protect")]);
  // Standing, on its 1% -- plus whatever Grassy Terrain gave back at the end of the turn.
  ok("Dire Claw into a Focus Sash leaves Whimsicott standing", whimsicott.hp > 0 && whimsicott.sash === false, `Whimsicott at ${whimsicott.hp}`);
  ok("and the Sash says so", notesOf(record.stream).includes("Whimsicott hung on using its Focus Sash!"), JSON.stringify(notesOf(record.stream)));
}

// 6e. A LUM BERRY answers the sleep that LANDED -- all of it, once -- and a miss is a miss.
// The engine spends a cure berry in proportion to the chance, which a played game must not:
// every Sleep Powder ate three quarters of the berry before its roll and read "failed".
{
  let landed = 0;
  const wrong = [];
  for (let seed = 1; seed <= 40; seed += 1) {
    const game = newGame([setOf("Venusaur", { moves: ["Sleep Powder", "Protect", "Sludge Bomb", "Giga Drain"], item: "Black Sludge", ability: "Chlorophyll" }), setOf("Whimsicott"), setOf("Heatran"), setOf("Garchomp")],
      [setOf("Garchomp", { item: "Lum Berry", moves: ["Protect", "Earthquake", "Dragon Claw", "Rock Slide"] }), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], seed);
    const record = turn(game, [pick(game, 0, "Sleep Powder", 0), pick(game, 1, "Protect")],
      [foeAction(game, 0, "Dragon Claw", 0), foeAction(game, 1, "Protect")]);
    const chomp = find(game, 1, "Garchomp");
    const notes = notesOf(record.stream);
    if (chomp.itemGone) {
      landed += 1;
      if (!(chomp.cure === 0 && chomp.st.slp === 0 && !(chomp.idle > 0) && notes.some((text) => text.endsWith("Garchomp's Lum Berry woke it up!")))) {
        wrong.push(`seed ${seed} landed: cure ${chomp.cure} slp ${chomp.st.slp} ${JSON.stringify(notes)}`);
      }
    } else if (!(chomp.cure === 1 && record.stream.some((step) => step.kind === "miss") && !notes.some((text) => /failed/.test(text)))) {
      wrong.push(`seed ${seed} missed: cure ${chomp.cure} ${JSON.stringify(record.stream.map((s) => s.kind))}`);
    }
  }
  ok("a Lum Berry is spent whole on a sleep that landed, and kept whole on a miss", wrong.length === 0, wrong.slice(0, 3).join("; "));
  ok("and Sleep Powder lands about three times in four", landed >= 22 && landed <= 37, `${landed}/40`);
}

// A MIRROR MATCH: the opponent's Intimidate is "the opposing Incineroar"'s.
{
  const game = newGame([setOf("Incineroar"), setOf("Sneasler"), setOf("Rillaboom"), setOf("Whimsicott")],
    [setOf("Incineroar"), setOf("Dragapult"), setOf("Regidrago"), setOf("Scovillain")], 8);
  const notes = notesOf(game.log[0].stream).filter((text) => /lowered/.test(text));
  ok("a mirror match names whose Intimidate it was", notes.some((text) => text.startsWith("the opposing Incineroar lowered"))
    && notes.some((text) => text.startsWith("Incineroar lowered")), JSON.stringify(notes));
}

// ---------------------------------------------------------------------------
// 7. MOVES, ABILITIES AND ITEMS AS POKEMON CHAMPIONS PLAYS THEM
// ---------------------------------------------------------------------------
const BG = { item: "Black Glasses" };
const filler = () => [setOf("Rillaboom", BG), setOf("Heatran", BG)];
const streamOf = (game) => game.log[game.log.length - 1]?.stream || [];
{
  // PROTECT TWICE RUNNING: offered at 1 in 3, and it fails when the roll says so.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect", "Dragon Claw"] }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Moonblast"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Protect", "Iron Head"] }), setOf("Dragapult", { ...BG, moves: ["Protect", "Dragon Darts"] }), ...filler()], 3);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const again = game.options()[0].actions.find((a) => a.move === "Protect");
  ok("Protect straight after Protect is offered, at 1 in 3", Boolean(again) && again.odds === "1 in 3", JSON.stringify(again || null));
  ok("and the search still offers it", game.solver.slotCandidates(game.state, 1, 0, { cap: 0 }).some((a) => a.move === "Protect"));
  game.rng = () => 0.99;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Moonblast", 0)], [foeAction(game, 0, "Iron Head", 0), foeAction(game, 1, "Protect")]);
  ok("a second Protect that rolls high fails", notesOf(streamOf(game)).some((text) => /Protect failed/.test(text)), JSON.stringify(notesOf(streamOf(game))));
}
{
  // FAKE OUT: a manual switch-in may use it; Armor Tail covers its holder's partner too.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect", "Dragon Claw"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), setOf("Incineroar", { ...BG, ability: "Blaze", moves: ["Fake Out", "Protect", "Flare Blitz"] }), setOf("Heatran", BG)],
    [setOf("Farigiraf", { ...BG, ability: "Armor Tail", moves: ["Psychic", "Protect"] }), setOf("Kingambit", { ...BG, ability: "Defiant", moves: ["Protect", "Iron Head"] }), ...filler()], 4);
  turn(game, [pick(game, 0, "switch:Incineroar"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("Fake Out is offered the turn after a switch-in", game.options()[0].actions.some((a) => a.move === "Fake Out"));
  turn(game, [pick(game, 0, "Fake Out", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Psychic", 1), foeAction(game, 1, "Iron Head", 1)]);
  ok("and Armor Tail stops it on the holder's partner", notesOf(streamOf(game)).some((text) => /Fake Out was blocked by Armor Tail/.test(text)),
    JSON.stringify(notesOf(streamOf(game))));
}
{
  // A SPREAD MOVE WITH ONE TARGET LEFT has no x0.75.
  const rock = () => setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Rock Slide", "Protect"] });
  const foes = () => [setOf("Dragonite", { ...BG, ability: "Inner Focus", moves: ["Protect", "Extreme Speed"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()];
  const a = newGame([rock(), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()], foes(), 2);
  const b = newGame([rock(), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()], foes(), 2);
  b.state.active[1][1].hp = 0; b.state.active[1][1].out = true;
  const hitOf = (g) => g.solver.t.hitOn(g.state.active[0][0], g.state.active[1][0], 0, g.state.board, false);
  const spreadTwo = hitOf(a).frac;
  const lone = b.solver.t.loneHit(b.state.active[0][0], b.state.active[1][0], 0, b.state.board, false).frac;
  ok("a spread move into one target is a third stronger than into two", Math.abs(lone / spreadTwo - 4 / 3) < 0.03, `${lone} vs ${spreadTwo}`);
  ok("and the flag does not leak out of the call", !b.solver.t.loneSpread);
}
{
  // TERRAIN: Misty stops a status on a grounded Pokemon, Psychic a Prankster move, and says so.
  const misty = newGame([setOf("Dragapult", { ...BG, ability: "Clear Body", moves: ["Will-O-Wisp", "Protect"] }), setOf("Whimsicott", { ...BG, ability: "Prankster", moves: ["Thunder Wave", "Protect"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Protect", "Iron Head"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Dragon Claw"] }), ...filler()], 4);
  misty.state.board.t = TERRAINS.indexOf("Misty"); misty.state.board.tt = 5;
  turn(misty, [pick(misty, 0, "Will-O-Wisp", 0), pick(misty, 1, "Protect")], [foeAction(misty, 0, "Iron Head", 1), foeAction(misty, 1, "Protect")]);
  ok("Misty Terrain keeps a burn off a grounded Pokemon, and is named", !(misty.state.active[1][0].st?.brn > 0)
    && notesOf(streamOf(misty)).some((text) => /blocked by Misty Terrain/.test(text)), JSON.stringify(notesOf(streamOf(misty))));
  // Not into Kingambit, which a Prankster move cannot touch anyway: it is a Dark type.
  const psychic = newGame([setOf("Whimsicott", { ...BG, ability: "Prankster", moves: ["Thunder Wave", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Rillaboom", { ...BG, ability: "Overgrow", moves: ["Wood Hammer", "Protect"] }), setOf("Heatran", { ...BG, moves: ["Protect"] }), setOf("Kingambit", BG), setOf("Dragonite", BG)], 4);
  psychic.state.board.t = TERRAINS.indexOf("Psychic"); psychic.state.board.tt = 5;
  turn(psychic, [pick(psychic, 0, "Thunder Wave", 0), pick(psychic, 1, "Protect")], [foeAction(psychic, 0, "Wood Hammer", 1), foeAction(psychic, 1, "Protect")]);
  ok("Psychic Terrain stops a Prankster Thunder Wave", notesOf(streamOf(psychic)).some((text) => /blocked by Psychic Terrain/.test(text))
    && !(psychic.state.active[1][0].st?.par > 0), JSON.stringify(notesOf(streamOf(psychic))));
}
{
  // THUNDER WAVE INTO GROUND, TOXIC'S FIRST TICK, SNOW.
  const game = newGame([setOf("Dragapult", { ...BG, moves: ["Thunder Wave", "Toxic", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Garchomp", { ...BG, moves: ["Protect", "Dragon Claw"] }), setOf("Kingambit", { ...BG, moves: ["Protect", "Iron Head"] }), ...filler()], 4);
  game.state.board.w = WEATHERS.indexOf("Snow"); game.state.board.wt = 5;
  turn(game, [pick(game, 0, "Thunder Wave", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Dragon Claw", 1), foeAction(game, 1, "Protect")]);
  ok("Thunder Wave does not affect a Ground type", notesOf(streamOf(game)).some((text) => /doesn't affect/.test(text)) && !(game.state.active[1][0].st?.par > 0),
    JSON.stringify(notesOf(streamOf(game))));
  ok("and snow takes nothing from anyone", game.state.active[1][1].hp === 1 && game.state.active[0][1].hp === 1, `${game.state.active[1][1].hp}`);
  // Into Garchomp: Kingambit is a Steel type, and a Steel type cannot be poisoned.
  turn(game, [pick(game, 0, "Toxic", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Dragon Claw", 1), foeAction(game, 1, "Protect")]);
  ok("a bad poison takes a sixteenth on its first turn", Math.abs(game.state.active[1][0].hp - 15 / 16) < 1e-9, String(game.state.active[1][0].hp));
}
{
  // TAUNT: three turns when it lands before its target moves; ASSAULT VEST: no status move.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect", "Dragon Claw", "Swords Dance"] }), setOf("Kingambit", { item: "Assault Vest", moves: ["Protect", "Iron Head", "Swords Dance"] }), ...filler()],
    [setOf("Grimmsnarl", { ...BG, ability: "Prankster", moves: ["Taunt", "Protect", "Spirit Break"] }), setOf("Dragonite", { ...BG, moves: ["Protect", "Extreme Speed"] }), ...filler()], 4);
  ok("an Assault Vest holder is offered no status move", !game.options()[1].actions.some((a) => a.move === "Protect" || a.move === "Swords Dance")
    && !game.solver.slotCandidates(game.state, 0, 1, { cap: 0 }).some((a) => a.move === "Protect"));
  const free = [];
  for (let n = 1; n <= 4 && !game.over(); n += 1) {
    free.push(game.options()[0].actions.some((a) => a.move === "Protect"));
    turn(game, [pick(game, 0, n === 1 ? "Dragon Claw" : "Dragon Claw", 1), pick(game, 1, "Iron Head", 1)],
      [n === 1 ? foeAction(game, 0, "Taunt", 0) : foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
    if (game.view().replacement) game.chooseReplacement(game.view().replacement.choices[0].tag);
  }
  ok("a Taunt that lands before its target moves lasts three turns", free.join() === "true,false,false,true", free.join());
}
{
  // GUTS CAN BE BURNED; REGENERATOR; DEFIANT ON A PARTING SHOT, SAID STAGE BY STAGE.
  const game = newGame([setOf("Incineroar", { ...BG, ability: "Blaze", moves: ["Parting Shot", "Will-O-Wisp", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), setOf("Amoonguss", { ...BG, ability: "Regenerator", moves: ["Protect", "Spore"] }), setOf("Heatran", BG)],
    [setOf("Kingambit", { ...BG, ability: "Defiant", moves: ["Protect", "Iron Head"] }), setOf("Ursaluna", { ...BG, ability: "Guts", moves: ["Protect", "Facade"] }), ...filler()], 4);
  turn(game, [pick(game, 0, "Parting Shot", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  turn(game, [pick(game, 0, "Parting Shot", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Iron Head", 1), foeAction(game, 1, "Protect")]);
  const gambit = game.state.active[1][0];
  ok("Parting Shot into Defiant: -1 then +2 for each stat lowered", gambit.atk === 3 && gambit.spa === -1, `atk ${gambit.atk} spa ${gambit.spa}`);
  const stages = streamOf(game).filter((step) => step.kind === "stage" && step.side === 1);
  ok("and each stage is its own step: two falls, then Defiant's +2 twice", stages.map((x) => `${x.stat}${x.by}${x.cause ? "/" + x.cause : ""}`).join()
    === "atk-1,spa-1,atk2/Defiant,atk2/Defiant", JSON.stringify(stages));
  const guts = newGame([setOf("Dragapult", { ...BG, ability: "Clear Body", moves: ["Will-O-Wisp", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Ursaluna", { ...BG, ability: "Guts", moves: ["Protect", "Facade"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()], 4);
  guts.rng = () => 0.01;
  turn(guts, [pick(guts, 0, "Will-O-Wisp", 0), pick(guts, 1, "Protect")], [foeAction(guts, 0, "Facade", 1), foeAction(guts, 1, "Protect")]);
  ok("a Guts holder can be burned", guts.state.active[1][0].st?.brn === 1, JSON.stringify(guts.state.active[1][0].st));
  const regen = newGame([setOf("Amoonguss", { ...BG, ability: "Regenerator", moves: ["Protect", "Spore"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Protect"] }), setOf("Garchomp", { ...BG, moves: ["Protect"] }), ...filler()], 4);
  const shroom = regen.state.active[0][0];
  shroom.hp = 0.4;
  turn(regen, [pick(regen, 0, "switch:Rillaboom"), pick(regen, 1, "Protect")], [foeAction(regen, 0, "Protect"), foeAction(regen, 1, "Protect")]);
  ok("Regenerator gives back a third on the way out", Math.abs(shroom.hp - (0.4 + 1 / 3)) < 1e-9, String(shroom.hp));
}
{
  // INTIMIDATE AGAINST A MEGA asks the Mega's own Ability: Tough Claws does not stop it.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), setOf("Incineroar", { ...BG, ability: "Intimidate", moves: ["Protect", "Fake Out"] }), setOf("Heatran", BG)],
    [setOf("Metagross", { item: "Metagrossite", ability: "Clear Body", moves: ["Protect", "Iron Head"] }), setOf("Dragonite", { ...BG, moves: ["Protect"] }), ...filler()], 3);
  const mega = foeAction(game, 0, "Protect");
  mega.mega = true;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [mega, foeAction(game, 1, "Protect")]);
  turn(game, [pick(game, 0, "switch:Incineroar"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const gross = game.state.active[1][0];
  ok("a Mega Metagross is intimidated (Tough Claws, not its base form's Clear Body)", /mega/i.test(gross.u.mon.form_name || "") && gross.atk === -1,
    `${gross.u.mon.form_name} ${gross.u.mon.ability} atk ${gross.atk}`);
}

// ---------------------------------------------------------------------------
// 8. The second audit (20 Dec 2026).
// ---------------------------------------------------------------------------
{
  // LIGHTNING ROD draws a single-target Electric move from its partner and takes it in.
  const game = newGame([setOf("Raichu", { ...BG, ability: "Lightning Rod", moves: ["Protect", "Nuzzle"] }), setOf("Gyarados", { ...BG, ability: "Moxie", moves: ["Protect", "Waterfall"] }), ...filler()],
    [setOf("Regieleki", { ...BG, ability: "Transistor", moves: ["Thunderbolt", "Protect", "Thunder Wave"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()], 4);
  const raichu = game.state.active[0][0];
  const gyara = game.state.active[0][1];
  // Raichu must not Protect: a drawn move meets the Protect first, as in the game, and is
  // simply blocked -- no Sp. Atk.
  turn(game, [pick(game, 0, "Nuzzle", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Thunderbolt", 1), foeAction(game, 1, "Protect")]);
  ok("Lightning Rod draws a Thunderbolt aimed at its partner, and its Sp. Atk rises", raichu.spa === 1 && gyara.hp === 1,
    `spa ${raichu.spa} gyarados ${gyara.hp}`);
  ok("...and the log says the Ability took it", notesOf(streamOf(game)).some((t) => /Lightning Rod took the attack/.test(t)), notesOf(streamOf(game)).join(" | "));
}
{
  // FLASH FIRE goes up when it takes a Fire move, and its own Fire moves are x1.5 after.
  const game = newGame([setOf("Arcanine", { ...BG, ability: "Flash Fire", moves: ["Flare Blitz", "Protect", "Extreme Speed"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Incineroar", { ...BG, ability: "Blaze", moves: ["Flare Blitz", "Protect"] }), setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Protect"] }), ...filler()], 4);
  const arc = game.state.active[0][0];
  const chomp = game.state.active[1][1];
  const before = game.solver.t.hitOn(arc, chomp, 0, game.state.board, false).frac;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Flare Blitz", 0), foeAction(game, 1, "Protect")]);
  ok("Protect stops Flash Fire from going up", !arc.flashFire);
  turn(game, [pick(game, 0, "Extreme Speed", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Flare Blitz", 0), foeAction(game, 1, "Protect")]);
  const after = game.solver.t.hitOn(arc, chomp, 0, game.state.board, false).frac;
  ok("Flash Fire takes a Fire move in and powers up the holder's own by half", arc.flashFire && arc.hp === 1 && Math.abs(after / before - 1.5) < 0.02,
    `flash ${arc.flashFire} hp ${arc.hp} ratio ${(after / before).toFixed(3)}`);
}
{
  // A CHOICE ITEM LOCKS its holder into the first move it uses, until it leaves.
  const game = newGame([setOf("Garchomp", { item: "Choice Scarf", ability: "Rough Skin", moves: ["Rock Slide", "Earthquake", "Dragon Claw", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Protect"] }), ...filler()], 2);
  turn(game, [pick(game, 0, "Rock Slide"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const moves = [...new Set(game.options()[0].actions.filter((a) => a.move && (a.into === null || a.into === undefined)).map((a) => a.move))];
  const switches = game.options()[0].actions.filter((a) => a.into !== null && a.into !== undefined).length;
  ok("a Choice Scarf holder is offered only the move it used, and switching", moves.join() === "Rock Slide" && switches > 0, `${moves.join()} switches ${switches}`);
  turn(game, [pick(game, 0, "switch:Rillaboom"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("...and the lock ends when it leaves the field", find(game, 0, "Garchomp").choiceLock === -1, String(find(game, 0, "Garchomp").choiceLock));
}
{
  // LAST RESPECTS counts the user's fallen team-mates -- on the live board and in the search's rows.
  const game = newGame([setOf("Basculegion", { item: "Life Orb", ability: "Adaptability", moves: ["Last Respects", "Aqua Jet", "Wave Crash", "Protect"] }), setOf("Sneasler", { ...BG, moves: ["Protect", "Close Combat"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, ability: "Good as Gold", moves: ["Make It Rain", "Protect"] }), setOf("Incineroar", { ...BG, moves: ["Protect", "Fake Out"] }), ...filler()], 2);
  const bas = game.state.active[0][0];
  const gold = game.state.active[1][0];
  const before = game.solver.t.hitOn(bas, gold, 0, game.state.board, false).frac;
  game.state.active[0][1].hp = 0.01;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Close Combat", 1)], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Fake Out", 1)]);
  game.renumber();
  const after = game.solver.t.hitOn(bas, gold, 0, game.state.board, false).frac;
  ok("Last Respects doubles once a team-mate has fainted", game.faintedOn(0) === 1 && after / before > 1.9, `fainted ${game.faintedOn(0)} ratio ${(after / before).toFixed(3)}`);
  ok("...and the opponent's search is told", game.rowOf(bas, 0, game.setOf(bas)).faintedAllies === 1);
}
{
  // THE SPECIES AND ITEM CLAUSES, by Pokedex number and by item.
  const ids = appData.baseSpeciesIds || {};
  ok("Heat Rotom beside Wash Rotom breaks the Species Clause", clauseBreach([{ species: "Heat Rotom" }, { species: "Wash Rotom" }], ids)?.clause === "species");
  ok("Indeedee beside Indeedee-F breaks it too", clauseBreach([{ species: "Indeedee", form: "Indeedee" }, { species: "Indeedee", form: "Indeedee-F" }], ids)?.clause === "species");
  ok("two Life Orbs break the Item Clause", clauseBreach([{ species: "Garchomp", item: "Life Orb" }, { species: "Talonflame", item: "Life Orb" }], ids)?.clause === "item");
  ok("two different Mega Stones and two empty hands do not", !clauseBreach([{ species: "Garchomp", item: "Garchompite" }, { species: "Metagross", item: "Metagrossite" }, { species: "Rillaboom" }, { species: "Heatran" }], ids));
  ok("the worker deals the opponent a legal team", /clauseBreach\(sets, baseIds\)/.test(worker));
  ok("the page refuses an illegal team", /clauseBreach\(sets, data\?\.app\?\.baseSpeciesIds/.test(readFileSync(join(root, "builder", "play-page.js"), "utf8")));
}
{
  // A SPEED TIE IS A COIN, and the loser of it does not move once knocked out.
  const order = [0, 0];
  let both = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const game = newGame([setOf("Garchomp", { item: "Life Orb", ability: "Rough Skin", nature: "Jolly", moves: ["Dragon Claw", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
      [setOf("Garchomp", { item: "Life Orb", ability: "Rough Skin", nature: "Jolly", moves: ["Dragon Claw", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()], seed);
    game.state.active[0][0].hp = 0.3;
    game.state.active[1][0].hp = 0.3;
    turn(game, [pick(game, 0, "Dragon Claw", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Dragon Claw", 0), foeAction(game, 1, "Protect")]);
    const claws = streamOf(game).filter((step) => step.kind === "move" && /Dragon Claw/.test(step.move || step.text || ""));
    if (claws.length > 1) both += 1;
    if (claws[0]) order[claws[0].side] += 1;
  }
  ok("a Speed tie goes either way", order[0] >= 8 && order[1] >= 8, JSON.stringify(order));
  ok("...and the twin knocked out first never moves", both === 0, String(both));
}
{
  // THE SIDE THAT FAINTED LAST WINS: a recoil move that takes the last two down wins.
  const game = newGame([setOf("Talonflame", { ...BG, ability: "Flame Body", moves: ["Brave Bird", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Rillaboom", { ...BG, ability: "Grassy Surge", moves: ["Wood Hammer", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()], 3);
  for (const s of [0, 1]) for (const m of game.state.sides[s]) if (m !== game.state.active[s][0]) { m.hp = 0; m.out = true; }
  for (const s of [0, 1]) game.state.active[s][1] = null;
  game.state.active[0][0].hp = 0.04;
  game.state.active[1][0].hp = 0.1;
  turn(game, [pick(game, 0, "Brave Bird", 0)], [foeAction(game, 0, "Wood Hammer", 0)]);
  const over = game.view().over;
  ok("both last Pokemon down to a Brave Bird's recoil: its user wins", over?.winner === 0, JSON.stringify(over));
  // THE TURN LIMIT IS A DRAW, as a Ranked game that runs out of time is, whatever is left: here
  // one side has three Pokemon to the other's two, and it still does not win.
  const timed = newGame([setOf("Garchomp", BG), setOf("Whimsicott", BG), ...filler()], [setOf("Kingambit", BG), setOf("Gholdengo", BG), ...filler()], 5);
  timed.turn = TURN_LIMIT;
  const [ours, theirs] = timed.state.sides;
  for (const m of [ours[2], ours[3], theirs[3]]) { m.hp = 0; m.out = true; }
  for (const m of [theirs[0], theirs[1], theirs[2]]) m.hp = 0.6;
  ok("at the turn limit it is a draw, even three Pokemon at 60% against two at full", timed.over()?.winner === "draw", JSON.stringify(timed.over()));
  timed.turn = TURN_LIMIT - 1;
  ok("and the turn before it, the game is still on", timed.over() === null, JSON.stringify(timed.over()));
}
{
  // A PIVOT LEAVES THE MOMENT ITS MOVE IS DONE: the pick comes in, Intimidates there and then,
  // and the slower foe's attack aimed at that seat lands on it.
  const game = newGame([setOf("Talonflame", { item: "Sharp Beak", ability: "Gale Wings", nature: "Jolly", moves: ["U-turn", "Brave Bird", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), setOf("Rillaboom", BG), setOf("Incineroar", { item: "Sitrus Berry", ability: "Intimidate", moves: ["Fake Out", "Parting Shot", "Flare Blitz"] })],
    [setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Dragon Claw", "Protect"] }), setOf("Kingambit", { item: "Leftovers", ability: "Defiant", moves: ["Protect", "Kowtow Cleave"] }), ...filler()], 3);
  const options = game.options();
  ok("a pivot move is marked for the page", options[0].actions.some((a) => a.move === "U-turn" && a.pivot) && (game.view().bench || []).length === 2);
  const inc = find(game, 0, "Incineroar");
  const uturn = options[0].actions.find((a) => a.move === "U-turn" && a.target === 0);
  const guard = options[1].actions.find((a) => a.move === "Protect");
  game.resolve(game.jointFrom(options, [uturn.id, guard.id], [inc.tag]), [foeAction(game, 0, "Dragon Claw", 0), foeAction(game, 1, "Protect")]);
  const steps = streamOf(game);
  const swapAt = steps.findIndex((step) => step.kind === "switch" && step.why === "pivotout" && step.inTag === inc.tag);
  const clawAt = steps.findIndex((step) => step.kind === "move" && /Dragon Claw/.test(step.move || step.text || ""));
  ok("the chosen Pokemon comes in straight after the U-turn, before the slower foe moves", swapAt >= 0 && clawAt > swapAt, `switch ${swapAt} claw ${clawAt}`);
  ok("...takes the attack aimed at that seat", inc.hp < 1 && find(game, 0, "Talonflame").hp > 0.8, `incineroar ${inc.hp}`);
  const chomp = game.state.active[1][0];
  const gambit = game.state.active[1][1];
  ok("...and its Intimidate lands before that attack", chomp.atk === -1 && gambit.atk === 1, `garchomp ${chomp.atk} kingambit ${gambit.atk}`);
  const gambitSteps = steps.filter((step) => step.kind === "stage" && step.side === 1 && step.tag === gambit.tag).map((step) => `${step.stat}${step.by}${step.cause ? "/" + step.cause : ""}`);
  ok("Intimidate into Defiant: the drop, then Defiant's two, each once", gambitSteps.join() === "atk-1,atk2/Defiant", gambitSteps.join());
}
{
  // A FAKE OUT THAT KNOCKS OUT is not followed by "flinched and could not move".
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect"] }), setOf("Sneasler", { ...BG, moves: ["Protect", "Close Combat"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, moves: ["Protect"] }), setOf("Incineroar", { ...BG, moves: ["Protect", "Fake Out"] }), ...filler()], 2);
  game.state.active[0][1].hp = 0.01;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Close Combat", 1)], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Fake Out", 1)]);
  ok("no flinch line for a Pokemon the Fake Out knocked out", !streamOf(game).some((step) => step.kind === "flinch"), JSON.stringify(streamOf(game).map((x) => x.kind)));
}

{
  // ENCORE BEFORE ITS TARGET MOVED: the move it chose gives way to the one it used last turn,
  // the lock holds three turns counting this one, and the game says when it ends.
  const moves = (game, position) => [...new Set(game.options()[position].actions.filter((a) => a.move && (a.into === null || a.into === undefined)).map((a) => a.move))].join();
  const game = newGame([setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Earthquake", "Protect", "Dragon Claw", "Rock Slide"] }), setOf("Kingambit", { ...BG, moves: ["Protect", "Kowtow Cleave"] }), ...filler()],
    [setOf("Whimsicott", { item: "Focus Sash", ability: "Prankster", moves: ["Encore", "Tailwind", "Moonblast", "Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Protect", "Make It Rain"] }), ...filler()], 3);
  const chomp = game.state.active[0][0];
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Tailwind"), foeAction(game, 1, "Protect")]);
  turn(game, [pick(game, 0, "Dragon Claw", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Encore", 0), foeAction(game, 1, "Protect")]);
  const used = streamOf(game).filter((step) => step.kind === "move" && step.side === 0 && step.tag === chomp.tag).map((step) => step.move);
  ok("an Encore before its target moved turns the chosen move into the one it repeats", used.join() === "Protect"
    && notesOf(streamOf(game)).includes("Garchomp must do an encore!"), `${used.join()} | ${notesOf(streamOf(game)).join(" | ")}`);
  ok("...and the next turn offers only that move", chomp.encoreMove === "Protect" && chomp.encoreTurns === 2 && moves(game, 0) === "Protect", `${chomp.encoreMove} ${chomp.encoreTurns} ${moves(game, 0)}`);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Kowtow Cleave", 1)], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("...for three turns counting the one it landed on, and its end is said", notesOf(streamOf(game)).includes("Garchomp's encore ended!")
    && chomp.encoreTurns === 0 && moves(game, 0).split(",").length === 4, `${chomp.encoreTurns} ${moves(game, 0)}`);
}
{
  // ENCORE AFTER ITS TARGET MOVED holds it to that move, attack or not, for one turn more.
  const game = newGame([setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Earthquake", "Protect", "Dragon Claw", "Rock Slide"] }), setOf("Kingambit", { ...BG, moves: ["Protect", "Kowtow Cleave"] }), ...filler()],
    [setOf("Hatterene", { item: "Sitrus Berry", ability: "Magic Bounce", moves: ["Encore", "Trick Room", "Dazzling Gleam", "Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Protect", "Make It Rain"] }), ...filler()], 3);
  const chomp = game.state.active[0][0];
  turn(game, [pick(game, 0, "Dragon Claw", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Encore", 0), foeAction(game, 1, "Protect")]);
  const moves = [...new Set(game.options()[0].actions.filter((a) => a.move && (a.into === null || a.into === undefined)).map((a) => a.move))].join();
  ok("an Encore after its target attacked locks it into the attack for three more turns", chomp.encoreMove === "Dragon Claw" && chomp.encoreTurns === 3 && moves === "Dragon Claw",
    `${chomp.encoreMove} ${chomp.encoreTurns} ${moves}`);
  // ...and on a Pokemon that has used nothing since it came in, it fails.
  const fresh = newGame([setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Earthquake", "Protect", "Dragon Claw"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Whimsicott", { item: "Focus Sash", ability: "Prankster", moves: ["Encore", "Moonblast"] }), setOf("Gholdengo", { ...BG, moves: ["Protect"] }), ...filler()], 3);
  turn(fresh, [pick(fresh, 0, "Dragon Claw", 1), pick(fresh, 1, "Protect")], [foeAction(fresh, 0, "Encore", 0), foeAction(fresh, 1, "Protect")]);
  ok("an Encore on a Pokemon that has not moved since it came in fails", !fresh.state.active[0][0].encoreTurns
    && notesOf(streamOf(fresh)).some((t) => /Encore failed/.test(t)), notesOf(streamOf(fresh)).join(" | "));
}
{
  // A WEAKNESS POLICY goes off on a super-effective hit its holder survives, and is used up.
  const game = newGame([setOf("Armarouge", { item: "Weakness Policy", ability: "Flash Fire", moves: ["Armor Cannon", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Bulldoze", "Dragon Claw", "Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Protect"] }), ...filler()], 2);
  const arm = game.state.active[0][0];
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Dragon Claw", 0), foeAction(game, 1, "Protect")]);
  turn(game, [pick(game, 0, "Armor Cannon", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Dragon Claw", 0), foeAction(game, 1, "Protect")]);
  ok("a neutral hit leaves the Weakness Policy alone", arm.atk === 0 && arm.u.mon.item === "Weakness Policy", `${arm.atk} ${arm.u.mon.item}`);
  arm.hp = 1;
  turn(game, [pick(game, 0, "Armor Cannon", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Bulldoze"), foeAction(game, 1, "Protect")]);
  ok("a super-effective one raises Attack and Sp. Atk by two and uses it up", arm.hp > 0 && arm.atk === 2 && arm.spa === 2 && !arm.u.mon.item,
    `hp ${arm.hp} atk ${arm.atk} spa ${arm.spa} item ${arm.u.mon.item}`);
}
{
  // THE LAST TO MOVE IS NOT PROTECTED: four Protects, and the slowest one fails.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Whimsicott", { ...BG, ability: "Infiltrator", moves: ["Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Protect"] }), ...filler()], 3);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const said = notesOf(streamOf(game));
  ok("Protect fails for the Pokemon that moves last", said.includes("Kingambit's Protect failed") && said.filter((t) => /failed/.test(t)).length === 1, said.join(" | "));
}

{
  // STOMPING TANTRUM doubles after a move that failed -- here one a Flying type was immune to --
  // and not after a Protect that worked.
  const tantrum = (first) => {
    const game = newGame([setOf("Garchomp", { item: "Soft Sand", ability: "Rough Skin", moves: ["Stomping Tantrum", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind"] }), ...filler()],
      [setOf("Talonflame", { ...BG, ability: "Flame Body", moves: ["Protect", "Flare Blitz"] }), setOf("Dondozo", { ...BG, ability: "Unaware", moves: ["Protect", "Wave Crash"] }), ...filler()], 4);
    const chomp = game.state.active[0][0];
    // Turn 1: into the Flying type (no effect), or a Protect that works. Nobody else is hit.
    turn(game, [first === "Protect" ? pick(game, 0, "Protect") : pick(game, 0, "Stomping Tantrum", 0), pick(game, 1, "Protect")],
      [foeAction(game, 0, "Flare Blitz", 1), foeAction(game, 1, "Protect")]);
    const failed = chomp.failedLast;
    // Turn 2: into Dondozo, which does not protect; read off the hit's own step.
    turn(game, [pick(game, 0, "Stomping Tantrum", 1), pick(game, 1, "Tailwind")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Wave Crash", 1)]);
    const steps = streamOf(game);
    const at = steps.findIndex((step) => step.kind === "move" && step.side === 0 && step.tag === chomp.tag);
    const hit = steps.slice(at + 1).find((step) => step.kind === "hit");
    return { failed, dealt: hit ? hit.from - hit.to : NaN };
  };
  const afterFail = tantrum("Stomping Tantrum");
  const afterGuard = tantrum("Protect");
  ok("a move that had no effect counts as failed, a Protect that worked does not", afterFail.failed === true && afterGuard.failed === false,
    `${afterFail.failed} ${afterGuard.failed}`);
  ok("...and Stomping Tantrum doubles after the failure", afterFail.dealt / afterGuard.dealt > 1.8 && afterFail.dealt / afterGuard.dealt < 2.2,
    `${afterFail.dealt.toFixed(3)} vs ${afterGuard.dealt.toFixed(3)}`);
}

{
  // JUSTIFIED AND WEAK ARMOR answer the hits they answer, with their own lines.
  const game = newGame([setOf("Kingambit", { ...BG, ability: "Defiant", moves: ["Kowtow Cleave", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind"] }), ...filler()],
    [setOf("Arcanine", { item: "Sitrus Berry", ability: "Justified", moves: ["Protect", "Flare Blitz"] }), setOf("Skarmory", { item: "Leftovers", ability: "Weak Armor", moves: ["Protect", "Brave Bird"] }), ...filler()], 2);
  const arc = game.state.active[1][0];
  const sk = game.state.active[1][1];
  turn(game, [pick(game, 0, "Kowtow Cleave", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Flare Blitz", 1), foeAction(game, 1, "Protect")]);
  const said = streamOf(game).filter((step) => step.kind === "stage" && step.side === 1).map((step) => `${step.stat}${step.by}/${step.cause || ""}`);
  ok("a Dark move into Justified raises its Attack", arc.atk === 1 && said.includes("atk1/Justified"), `${arc.atk} ${said.join()}`);
  turn(game, [pick(game, 0, "Kowtow Cleave", 1), pick(game, 1, "Tailwind")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Brave Bird", 1)]);
  ok("a physical move into Weak Armor lowers its Defense and sharply raises its Speed", sk.def === -1 && sk.spe === 2, `def ${sk.def} spe ${sk.spe}`);
}
{
  // HOSPITALITY gives the partner back a quarter on entry.
  const game = newGame([setOf("Garchomp", { ...BG, ability: "Rough Skin", moves: ["Dragon Claw", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), setOf("Sinistcha", { item: "Sitrus Berry", ability: "Hospitality", moves: ["Matcha Gotcha", "Rage Powder"] }), setOf("Heatran", BG)],
    [setOf("Gholdengo", { ...BG, moves: ["Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()], 2);
  const chomp = game.state.active[0][0];
  chomp.hp = 0.5;
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "switch:Sinistcha")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("Hospitality heals the partner a quarter on entry", Math.abs(chomp.hp - 0.75) < 1e-9, String(chomp.hp));
}

{
  // BODY PRESS hits with its user's Defense, boosts included.
  const game = newGame([setOf("Corviknight", { item: "Leftovers", ability: "Pressure", moves: ["Body Press", "Iron Defense", "Protect"] }), setOf("Whimsicott", { ...BG, moves: ["Protect"] }), ...filler()],
    [setOf("Kingambit", { ...BG, ability: "Defiant", moves: ["Protect", "Kowtow Cleave"] }), setOf("Gholdengo", { ...BG, moves: ["Protect"] }), ...filler()], 2);
  const corv = game.state.active[0][0];
  const gambit = game.state.active[1][0];
  const plain = game.solver.t.hitOn(corv, gambit, 0, game.state.board, false).frac;
  corv.def = 2;
  const pressed = game.solver.t.hitOn(corv, gambit, 0, game.state.board, false).frac;
  ok("Body Press at +2 Defense does about twice the damage", pressed / plain > 1.9 && pressed / plain < 2.1, `${plain.toFixed(3)} -> ${pressed.toFixed(3)}`);
  corv.def = 0;
  corv.atk = -1;
  const lowered = game.solver.t.hitOn(corv, gambit, 0, game.state.board, false).frac;
  ok("an Attack drop does not touch Body Press", Math.abs(lowered - plain) < 1e-9, `${plain.toFixed(3)} vs ${lowered.toFixed(3)}`);
  const t = game.solver.t;
  const est = (atk) => t.strike(corv.u, gambit.u, game.state.board, atk, 0).frac;
  ok("nor does it in the search's estimate", Math.abs(est(-1) - est(0)) < 1e-9, `${est(0).toFixed(3)} vs ${est(-1).toFixed(3)}`);
}

// ---------------------------------------------------------------------------
// 9. THE TEN MOVES THE PLAYED GAME NEVER OFFERED (21 Dec 2026): Haze, Perish Song, Yawn,
//    Disable, Substitute, Ally Switch, Quash, After You, Instruct and Explosion -- plus Memento,
//    which faints its user the way Explosion does. Under the Champions rule only, so the
//    published Tournament Test still has none of them.
// ---------------------------------------------------------------------------
const movesOf = (game, position) => [...new Set(game.options()[position].actions.map((a) => a.move))];
const moverOrder = (game) => streamOf(game).filter((step) => step.kind === "move")
  .map((step) => game.state.sides[step.side].find((m) => m.tag === step.tag)?.u?.species || "?");
/** Our option id for an effect move aimed at our own partner (After You, Quash, Instruct). */
const pickPartner = (game, position, what) => game.options()[position].actions
  .find((a) => compact(a.move || "") === compact(what) && a.target < 0 && Number.isInteger(a.partner))?.id ?? null;
{
  const player = [setOf("Milotic", { ...BG, moves: ["Haze", "Scald", "Protect"] }), setOf("Regirock", { ...BG, moves: ["Explosion", "Perish Song", "Protect"] }), ...filler()];
  const foe = [setOf("Gholdengo", { ...BG, moves: ["Protect"] }), setOf("Kingambit", { ...BG, moves: ["Protect"] }), ...filler()];
  const offered = [...movesOf(newGame(player, foe, 2), 0), ...movesOf(newGame(player, foe, 2), 1)];
  const without = [...movesOf(newGame(player, foe, 2, offSolver), 0), ...movesOf(newGame(player, foe, 2, offSolver), 1)];
  ok("Haze, Explosion and Perish Song are offered under the Champions rule",
    ["Haze", "Explosion", "Perish Song"].every((name) => offered.includes(name)), offered.join(","));
  ok("...and not without it", !["Haze", "Explosion", "Perish Song"].some((name) => without.includes(name)), without.join(","));
}
{
  // HAZE: every stage on the field back to zero, through Protect, said once.
  const game = newGame([setOf("Milotic", { ...BG, moves: ["Haze", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, moves: ["Nasty Plot", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()], 2);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Nasty Plot"), foeAction(game, 1, "Swords Dance")]);
  const four = game.state.active.flat();
  const raised = four.reduce((sum, m) => sum + (m.atk || 0) + (m.spa || 0), 0);
  turn(game, [pick(game, 0, "Haze"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("Haze resets every stage on the field, the protected ones too", raised === 6 && four.every((m) => !m.atk && !m.spa),
    `${raised} -> ${four.map((m) => `${m.atk || 0}/${m.spa || 0}`).join(" ")}`);
  const said = notesOf(streamOf(game));
  ok("...and says so once", said.filter((text) => text === "All stat changes were eliminated!").length === 1, said.join(" | "));
}
{
  // PERISH SONG: a count of three on all four, through Protect; all four faint three turns on.
  const game = newGame([setOf("Politoed", { ...BG, ability: "Drizzle", moves: ["Perish Song", "Protect", "Scald"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, moves: ["Protect", "Nasty Plot"] }), setOf("Kingambit", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()], 2);
  const four = game.state.active.flat();
  turn(game, [pick(game, 0, "Perish Song"), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("Perish Song gives all four a count of three, Protect or not", four.every((m) => m.perish === 3), four.map((m) => m.perish).join(","));
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Nasty Plot"), foeAction(game, 1, "Swords Dance")]);
  turn(game, [pick(game, 0, "Scald", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const standing = four.every((m) => !m.out);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Nasty Plot"), foeAction(game, 1, "Swords Dance")]);
  ok("...and all four faint at the end of the third turn after it", standing && four.every((m) => m.out),
    four.map((m) => `${m.u.species}:${m.perish}:${m.out ? "out" : "in"}`).join(" "));
  ok("...each told at its count of zero", notesOf(streamOf(game)).filter((text) => /perish count fell to 0/.test(text)).length === 4);
}
{
  // YAWN: drowsy now, asleep at the end of the next turn.
  const game = newGame([setOf("Hippowdon", { ...BG, moves: ["Yawn", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, moves: ["Protect", "Nasty Plot"] }), setOf("Kingambit", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()], 2);
  const gambit = game.state.active[1][1];
  turn(game, [pick(game, 0, "Yawn", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Nasty Plot"), foeAction(game, 1, "Swords Dance")]);
  ok("Yawn makes its target drowsy and not yet asleep", gambit.drowsy > 0 && !(gambit.st?.slp > 0)
    && notesOf(streamOf(game)).some((text) => /made .*Kingambit drowsy/.test(text)), `drowsy ${gambit.drowsy} slp ${gambit.st?.slp}`);
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Nasty Plot"), foeAction(game, 1, "Swords Dance")]);
  ok("...and it falls asleep at the end of the next turn", gambit.st?.slp > 0 && !(gambit.drowsy > 0), `drowsy ${gambit.drowsy} slp ${gambit.st?.slp}`);
}
{
  // DISABLE: fails with nothing used yet; then shuts off the move the target last used -- before
  // it is used again, this turn -- for four turns, because the target had still to move.
  const game = newGame([setOf("Gengar", { ...BG, moves: ["Disable", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Kowtow Cleave", "Swords Dance", "Protect"] }), setOf("Hippowdon", { ...BG, moves: ["Slack Off", "Protect"] }), ...filler()], 2);
  const gambit = game.state.active[1][0];
  turn(game, [pick(game, 0, "Disable", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Swords Dance"), foeAction(game, 1, "Slack Off")]);
  ok("Disable fails on a Pokemon that has used nothing", notesOf(streamOf(game)).includes("Gengar's Disable failed"), notesOf(streamOf(game)).join(" | "));
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Kowtow Cleave", 0), foeAction(game, 1, "Slack Off")]);
  turn(game, [pick(game, 0, "Disable", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Kowtow Cleave", 1), foeAction(game, 1, "Slack Off")]);
  const said = notesOf(streamOf(game));
  ok("Disable shuts off the move it last used, before it can use it again",
    said.includes("Kingambit's Kowtow Cleave was disabled!") && said.includes("Kingambit's Kowtow Cleave is disabled!"), said.join(" | "));
  ok("...for four turns, this one included", gambit.disabledTurns === 3, String(gambit.disabledTurns));
  ok("...and the search no longer offers it", !game.solver.slotCandidates(game.state, 1, 0, { cap: 0 }).some((a) => a.move === "Kowtow Cleave"));
  for (let n = 0; n < 3; n += 1) {
    turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Swords Dance"), foeAction(game, 1, "Slack Off")]);
  }
  ok("...until the end of the fourth", gambit.disabledTurns === 0 && notesOf(streamOf(game)).includes("Kingambit is no longer disabled!"), String(gambit.disabledTurns));
}
{
  // SUBSTITUTE: a quarter of the bar, rounded down, into a doll that takes hits and blocks status.
  const game = newGame([setOf("Heatran", { ...BG, moves: ["Substitute", "Protect", "Earth Power"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()],
    [setOf("Incineroar", { ...BG, moves: ["Knock Off", "Protect"] }), setOf("Whimsicott", { item: "Focus Sash", ability: "Prankster", moves: ["Tailwind", "Thunder Wave"] }), ...filler()], 2);
  const tran = game.state.active[0][0];
  const cost = Math.floor(tran.k.maxHp / 4) / tran.k.maxHp;
  turn(game, [pick(game, 0, "Substitute"), pick(game, 1, "Protect")], [foeAction(game, 0, "Knock Off", 1), foeAction(game, 1, "Tailwind")]);
  ok("Substitute costs a quarter of max HP, rounded down", Math.abs(tran.hp - (1 - cost)) < 1e-9 && Math.abs(tran.subHp - cost) < 1e-9, `${tran.hp} ${tran.subHp}`);
  turn(game, [pick(game, 0, "Substitute"), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  ok("...and fails with one already up", notesOf(streamOf(game)).includes("Heatran already has a substitute!"), notesOf(streamOf(game)).join(" | "));
  const hp = tran.hp;
  turn(game, [pick(game, 0, "Earth Power", 1), pick(game, 1, "Protect")], [foeAction(game, 0, "Knock Off", 0), foeAction(game, 1, "Thunder Wave", 0)]);
  const said = notesOf(streamOf(game));
  ok("Thunder Wave is blocked by the substitute", said.some((text) => /Thunder Wave was blocked by Substitute/.test(text)) && !(tran.st?.par > 0), said.join(" | "));
  ok("...and Knock Off hits the doll, not Heatran or its item", Math.abs(tran.hp - hp) < 1e-9 && tran.u.mon.item === "Black Glasses"
    && said.some((text) => /substitute (faded|took damage)/i.test(text)), `${hp} -> ${tran.hp}, ${tran.u.mon.item}, ${said.join(" | ")}`);
}
{
  // ALLY SWITCH: the two trade seats, and what was aimed at the user's seat lands on the partner.
  // A second in a row works one time in three, a third one in nine.
  const game = newGame([setOf("Alakazam", { item: "Focus Sash", moves: ["Ally Switch", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Protect", "Swords Dance"] }), ...filler()],
    [setOf("Kingambit", { ...BG, moves: ["Kowtow Cleave", "Swords Dance", "Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Shadow Ball", "Nasty Plot", "Protect"] }), ...filler()], 2);
  const zam = game.state.active[0][0];
  turn(game, [pick(game, 0, "Ally Switch"), pick(game, 1, "Protect")], [foeAction(game, 0, "Kowtow Cleave", 0), foeAction(game, 1, "Shadow Ball", 0)]);
  ok("Ally Switch trades seats, and the hits aimed at Alakazam's seat find the partner", game.state.active[0][1] === zam && zam.hp === 1,
    `${game.state.active[0].map((m) => m.u.species)} ${zam.hp}`);
  ok("...in the game's words", notesOf(streamOf(game)).includes("Alakazam and Garchomp switched places!"), notesOf(streamOf(game)).join(" | "));
  const again = (roll) => {
    const rng = game.rng;
    game.rng = () => roll;
    const at = game.state.active[0].indexOf(zam);
    const ids = [0, 1].map((seat) => (seat === at ? pick(game, seat, "Ally Switch") : pick(game, seat, "Swords Dance")));
    turn(game, ids, [foeAction(game, 0, "Swords Dance"), foeAction(game, 1, "Nasty Plot")]);
    game.rng = rng;
    return game.state.active[0].indexOf(zam) !== at;
  };
  ok("a second in a row works on a roll under a third", again(0.2));
  ok("...and a third needs one under a ninth", !again(0.2));
}
{
  // QUASH sends its target to the back of the turn; AFTER YOU brings its target up next.
  const quash = newGame([setOf("Sableye", { ...BG, ability: "Prankster", moves: ["Quash", "Protect"] }), setOf("Torkoal", { item: "Charcoal", ability: "Drought", moves: ["Protect", "Heat Wave"] }), ...filler()],
    [setOf("Dragapult", { ...BG, moves: ["Draco Meteor", "Protect"] }), setOf("Gholdengo", { ...BG, moves: ["Nasty Plot", "Protect"] }), ...filler()], 2);
  turn(quash, [pick(quash, 0, "Quash", 0), pick(quash, 1, "Protect")], [foeAction(quash, 0, "Draco Meteor", 1), foeAction(quash, 1, "Nasty Plot")]);
  const order = moverOrder(quash);
  ok("Quash makes the fastest Pokemon move last", order.indexOf("Gholdengo") >= 0 && order.indexOf("Gholdengo") < order.indexOf("Dragapult")
    && notesOf(streamOf(quash)).includes("Dragapult's move was postponed!"), order.join(" > "));
  // Vileplume is the fastest here only in Torkoal's sun (Chlorophyll); Torkoal is the slowest.
  const after = newGame([setOf("Vileplume", { ...BG, ability: "Chlorophyll", moves: ["After You", "Protect"] }), setOf("Torkoal", { ...BG, ability: "Drought", moves: ["Protect", "Heat Wave"] }), ...filler()],
    [setOf("Dragonite", { ...BG, ability: "Multiscale", moves: ["Dragon Dance", "Protect"] }), setOf("Milotic", { ...BG, moves: ["Recover", "Protect"] }), ...filler()], 2);
  turn(after, [pickPartner(after, 0, "After You"), pick(after, 1, "Heat Wave")], [foeAction(after, 0, "Dragon Dance"), foeAction(after, 1, "Recover")]);
  const next = moverOrder(after);
  ok("After You on the partner lets the slowest Pokemon on the field move next",
    next[0] === "Torkoal" && next.includes("Dragonite") && notesOf(streamOf(after)).includes("Torkoal took the kind offer!"), next.join(" > "));
}
{
  // INSTRUCT: the partner uses its last move again, at once -- and announces it again.
  const game = newGame([setOf("Oranguru", { ...BG, ability: "Inner Focus", moves: ["Instruct", "Trick Room", "Protect"] }), setOf("Torkoal", { ...BG, ability: "White Smoke", moves: ["Heat Wave", "Protect"] }), ...filler()],
    [setOf("Dragonite", { ...BG, moves: ["Protect", "Dragon Dance"] }), setOf("Milotic", { ...BG, moves: ["Protect", "Recover"] }), ...filler()], 2);
  const kow = game.state.active[0][1];
  turn(game, [pick(game, 0, "Trick Room"), pick(game, 1, "Heat Wave")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Protect")]);
  const pp = kow.pp[0];
  turn(game, [pickPartner(game, 0, "Instruct"), pick(game, 1, "Heat Wave")], [foeAction(game, 0, "Dragon Dance"), foeAction(game, 1, "Recover")]);
  const twice = streamOf(game).filter((step) => step.kind === "move" && step.side === 0 && step.tag === kow.tag && step.move === "Heat Wave").length;
  ok("Instruct has the partner use its move again, said as a move of its own", twice === 2
    && notesOf(streamOf(game)).includes("Torkoal followed Oranguru's instructions!"), `${twice} ${notesOf(streamOf(game)).join(" | ")}`);
  ok("...at the cost of its PP", kow.pp[0] === pp - 2, `${pp} -> ${kow.pp[0]}`);
}
{
  // EXPLOSION hits everything around it and faints its user; Damp stops it, and nobody faints.
  const boom = newGame([setOf("Regirock", { ...BG, moves: ["Explosion", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()],
    [setOf("Gholdengo", { ...BG, moves: ["Nasty Plot", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()], 2);
  const [rock, chomp] = boom.state.active[0];
  const gambit = boom.state.active[1][1];
  turn(boom, [pick(boom, 0, "Explosion"), pick(boom, 1, "Swords Dance")], [foeAction(boom, 0, "Nasty Plot"), foeAction(boom, 1, "Swords Dance")]);
  ok("Explosion faints its user and hits its partner and the foe it can touch", rock.out && chomp.hp < 1 && gambit.hp < 1
    && notesOf(streamOf(boom)).includes("Explosion had no effect on Gholdengo"), `${rock.out} ${chomp.hp} ${gambit.hp}`);
  const damp = newGame([setOf("Regirock", { ...BG, moves: ["Explosion", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()],
    [setOf("Politoed", { ...BG, ability: "Damp", moves: ["Protect", "Scald"] }), setOf("Kingambit", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()], 2);
  const held = damp.state.active[0][0];
  turn(damp, [pick(damp, 0, "Explosion"), pick(damp, 1, "Protect")], [foeAction(damp, 0, "Protect"), foeAction(damp, 1, "Swords Dance")]);
  ok("Damp stops Explosion, and its user stays in", !held.out && held.hp === 1
    && notesOf(streamOf(damp)).includes("Regirock's Explosion was blocked by Damp"), notesOf(streamOf(damp)).join(" | "));
}
{
  // MEMENTO lowers the target's Attack and Sp. Atk two stages each, then its user faints.
  const game = newGame([setOf("Whimsicott", { ...BG, moves: ["Memento", "Protect"] }), setOf("Garchomp", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()],
    [setOf("Dragonite", { ...BG, ability: "Multiscale", moves: ["Dragon Dance", "Protect"] }), setOf("Milotic", { ...BG, moves: ["Recover", "Protect"] }), ...filler()], 2);
  const cott = game.state.active[0][0];
  const nite = game.state.active[1][0];
  turn(game, [pick(game, 0, "Memento", 0), pick(game, 1, "Protect")], [foeAction(game, 0, "Protect"), foeAction(game, 1, "Recover")]);
  ok("Memento into Protect does nothing, and its user stays", !cott.out && !nite.atk && !nite.spa, `${cott.out} ${nite.atk} ${nite.spa}`);
  turn(game, [pick(game, 0, "Memento", 0), pick(game, 1, "Swords Dance")], [foeAction(game, 0, "Dragon Dance"), foeAction(game, 1, "Recover")]);
  ok("...and into a foe that does not protect, it lowers both and its user faints", cott.out && nite.spa === -2 && nite.atk === -1,
    `${cott.out} atk ${nite.atk} spa ${nite.spa}`);
}
{
  // THE SEARCH LOOKS AT THEM: Perish Song against two +6 attackers was valued at nothing while
  // both sides had a bench, and the search never played it.
  const game = newGame([setOf("Garchomp", { ...BG, moves: ["Swords Dance", "Protect"] }), setOf("Kingambit", { ...BG, moves: ["Swords Dance", "Protect"] }), ...filler()],
    [setOf("Politoed", { ...BG, ability: "Drizzle", moves: ["Perish Song", "Protect", "Scald"] }), setOf("Gholdengo", { ...BG, moves: ["Protect", "Shadow Ball"] }), ...filler()], 3);
  game.state.active[0][0].atk = 6;
  game.state.active[0][1].atk = 6;
  ok("the search offers Perish Song against two +6 attackers", game.solver.slotCandidates(game.state, 1, 0, {}).some((a) => a.move === "Perish Song"));
}

// ---------------------------------------------------------------------------
// 10. RECHARGE, THROAT CHOP, THE PROTECTING MOVES THAT ANSWER CONTACT, AND TRICK (21 Dec 2026).
//     Under the Champions rule only, so the published Tournament Test plays none of them.
// ---------------------------------------------------------------------------
{
  // HYPER BEAM: a hit costs the next turn -- nothing to choose, "must recharge!" said in its
  // place in the turn -- and the turn after that is free again.
  const beam = () => [setOf("Porygon-Z", { ...BG, moves: ["Hyper Beam", "Protect", "Thunderbolt"] }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind", "Moonblast"] }), ...filler()];
  const wall = () => [setOf("Snorlax", { ...BG, moves: ["Protect", "Curse", "Calm Mind"] }), setOf("Garganacl", { ...BG, moves: ["Protect", "Iron Defense", "Calm Mind"] }), ...filler()];
  const game = newGame(beam(), wall(), 2);
  const zee = game.state.active[0][0];
  const salt = game.state.active[1][1];
  turn(game, [pick(game, 0, "Hyper Beam", 1), pick(game, 1, "Tailwind")], [foeAction(game, 0, "Calm Mind"), foeAction(game, 1, "Calm Mind")]);
  const slot = game.options()[0];
  ok("a Hyper Beam that lands leaves its user nothing to choose next turn", salt.hp < 1 && slot.empty && slot.recharge,
    `${salt.hp} ${JSON.stringify(slot).slice(0, 120)}`);
  turn(game, [undefined, pick(game, 1, "Moonblast", 0)], [foeAction(game, 0, "Calm Mind"), foeAction(game, 1, "Calm Mind")]);
  const lines = streamOf(game).map((step) => step.text).filter(Boolean);
  ok("...and it says so in that turn, using nothing", lines.includes("Porygon-Z must recharge!")
    && !streamOf(game).some((step) => step.kind === "move" && step.side === 0 && step.tag === zee.tag), lines.join(" | "));
  ok("...and the turn after, it is free again", movesOf(game, 0).includes("Hyper Beam"), movesOf(game, 0).join(","));
  const blocked = newGame(beam(), wall(), 2);
  turn(blocked, [pick(blocked, 0, "Hyper Beam", 0), pick(blocked, 1, "Tailwind")], [foeAction(blocked, 0, "Protect"), foeAction(blocked, 1, "Calm Mind")]);
  ok("a Hyper Beam that Protect stopped costs nothing", !blocked.options()[0].empty, movesOf(blocked, 0).join(","));
  const free = newGame(beam(), wall(), 2, offSolver);
  turn(free, [pick(free, 0, "Hyper Beam", 1), pick(free, 1, "Tailwind")], [foeAction(free, 0, "Calm Mind"), foeAction(free, 1, "Calm Mind")]);
  ok("...and without the Champions rule nothing recharges", !free.options()[0].empty, movesOf(free, 0).join(","));
  // The opponent's own: its search is handed the recharge and nothing else.
  const theirs = newGame(wall(), beam(), 2);
  turn(theirs, [pick(theirs, 0, "Calm Mind"), pick(theirs, 1, "Calm Mind")], [foeAction(theirs, 0, "Hyper Beam", 1), foeAction(theirs, 1, "Tailwind")]);
  const offered = theirs.solver.slotCandidates(theirs.state, 1, 0, {});
  ok("the opponent's search is offered only the recharge", offered.length === 1 && offered[0].recharge, JSON.stringify(offered).slice(0, 160));
}
{
  // THROAT CHOP: the target's sound moves stop for the rest of this turn and all of the next.
  const game = newGame([setOf("Incineroar", { ...BG, moves: ["Throat Chop", "Protect", "Flare Blitz"] }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind", "Moonblast"] }), ...filler()],
    [setOf("Sylveon", { ...BG, moves: ["Hyper Voice", "Protect", "Moonblast"] }), setOf("Garganacl", { ...BG, moves: ["Protect", "Iron Defense", "Calm Mind"] }), ...filler()], 2);
  const veon = game.state.active[1][0];
  veon.spe = -2;
  turn(game, [pick(game, 0, "Throat Chop", 0), pick(game, 1, "Tailwind")], [foeAction(game, 0, "Hyper Voice"), foeAction(game, 1, "Calm Mind")]);
  ok("Throat Chop stops a sound move later in the same turn, in the game's words",
    notesOf(streamOf(game)).includes("The effects of Throat Chop prevent Sylveon from using certain moves!")
    && !streamOf(game).some((step) => step.kind === "move" && step.side === 1 && step.tag === veon.tag), notesOf(streamOf(game)).join(" | "));
  const next = game.solver.slotCandidates(game.state, 1, 0, { cap: 0 }).map((a) => a.move);
  ok("...and none can be chosen the turn after", !next.includes("Hyper Voice") && next.includes("Moonblast"), next.join(","));
  turn(game, [pick(game, 0, "Protect"), pick(game, 1, "Moonblast", 0)], [foeAction(game, 0, "Moonblast", 0), foeAction(game, 1, "Calm Mind")]);
  ok("...and then they are back", game.solver.slotCandidates(game.state, 1, 0, { cap: 0 }).some((a) => a.move === "Hyper Voice"));
}
{
  // THE PROTECTING MOVES THAT ANSWER CONTACT.
  const into = (guard, guardMove, attacker, seed = 2) => newGame([attacker, setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind", "Thunder Wave"] }), ...filler()],
    [setOf(guard, { ...BG, moves: [guardMove, "Protect", "Iron Defense"] }), setOf("Garganacl", { ...BG, moves: ["Protect", "Iron Defense", "Calm Mind"] }), ...filler()], seed);
  const spiky = into("Chesnaught", "Spiky Shield", setOf("Kingambit", { ...BG, moves: ["Iron Head", "Protect"] }));
  const gambit = spiky.state.active[0][0];
  turn(spiky, [pick(spiky, 0, "Iron Head", 0), pick(spiky, 1, "Tailwind")], [foeAction(spiky, 0, "Spiky Shield"), foeAction(spiky, 1, "Calm Mind")]);
  const eighth = 1 - Math.floor(gambit.k.maxHp / 8) / gambit.k.maxHp;
  ok("Spiky Shield takes an eighth from the contact move it stopped", Math.abs(gambit.hp - eighth) < 1e-9, `${gambit.hp} vs ${eighth}`);
  for (const [ability, want] of [["Pressure", -1], ["Defiant", 1]]) {
    const kings = into("Aegislash", "King's Shield", setOf("Kingambit", { ...BG, ability, moves: ["Iron Head", "Protect"] }));
    const struck = kings.state.active[0][0];
    turn(kings, [pick(kings, 0, "Iron Head", 0), pick(kings, 1, "Tailwind")], [foeAction(kings, 0, "King's Shield"), foeAction(kings, 1, "Calm Mind")]);
    ok(ability === "Defiant" ? "...and a Defiant holder answers the drop" : "King's Shield lowers the Attack of the contact move's user",
      struck.atk === want && struck.hp === 1, `atk ${struck.atk} hp ${struck.hp}`);
  }
  const wave = into("Aegislash", "King's Shield", setOf("Kingambit", { ...BG, moves: ["Iron Head", "Protect"] }));
  const aegis = wave.state.active[1][0];
  turn(wave, [pick(wave, 0, "Protect"), pick(wave, 1, "Thunder Wave", 0)], [foeAction(wave, 0, "King's Shield"), foeAction(wave, 1, "Calm Mind")]);
  ok("...and lets a status move through, as Protect does not", (aegis.st?.par || 0) >= 1, JSON.stringify(aegis.st));
  const bunker = into("Toxapex", "Baneful Bunker", setOf("Garchomp", { ...BG, moves: ["Dragon Claw", "Protect"] }));
  const chomp = bunker.state.active[0][0];
  turn(bunker, [pick(bunker, 0, "Dragon Claw", 0), pick(bunker, 1, "Tailwind")], [foeAction(bunker, 0, "Baneful Bunker"), foeAction(bunker, 1, "Calm Mind")]);
  ok("Baneful Bunker poisons the contact move's user", (chomp.st?.psn || 0) >= 1, JSON.stringify(chomp.st));
}
{
  // TRICK: the two items change hands, both are said, and the user's Choice lock goes with the Scarf.
  const game = newGame([setOf("Rotom-Heat", { moves: ["Trick", "Overheat", "Protect"], item: "Choice Scarf" }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind", "Moonblast"] }), ...filler()],
    [setOf("Snorlax", { moves: ["Protect", "Curse", "Calm Mind"], item: "Leftovers" }), setOf("Garganacl", { ...BG, moves: ["Protect", "Iron Defense", "Calm Mind"] }), ...filler()], 2);
  const [rotom] = game.state.active[0];
  const lax = game.state.active[1][0];
  turn(game, [pick(game, 0, "Trick", 0), pick(game, 1, "Tailwind")], [foeAction(game, 0, "Calm Mind"), foeAction(game, 1, "Calm Mind")]);
  const said = notesOf(streamOf(game));
  ok("Trick swaps the two held items", rotom.u.mon.item === "Leftovers" && lax.u.mon.item === "Choice Scarf", `${rotom.u.mon.item} / ${lax.u.mon.item}`);
  ok("...and says both, in the game's words", said.includes("Rotom Heat switched items with its target!")
    && said.includes("Snorlax obtained one Choice Scarf.") && said.includes("Rotom Heat obtained one Leftovers."), said.join(" | "));
  ok("...and its user is free of the Scarf's lock", ["Overheat", "Protect"].every((name) => movesOf(game, 0).includes(name)), movesOf(game, 0).join(","));
  const stone = newGame([setOf("Rotom-Heat", { moves: ["Trick", "Overheat", "Protect"], item: "Choice Scarf" }), setOf("Whimsicott", { ...BG, moves: ["Protect", "Tailwind", "Moonblast"] }), ...filler()],
    [setOf("Charizard", { moves: ["Air Slash", "Protect"], item: "Charizardite Y" }), setOf("Garganacl", { ...BG, moves: ["Protect", "Iron Defense", "Calm Mind"] }), ...filler()], 2);
  const zard = stone.state.active[1][0];
  turn(stone, [pick(stone, 0, "Trick", 0), pick(stone, 1, "Tailwind")], [foeAction(stone, 0, "Air Slash", 1), foeAction(stone, 1, "Calm Mind")]);
  ok("...and never takes a Mega Stone, worn or not yet used", zard.u.stone === "Charizardite Y" && !zard.u.mon.item
    && stone.state.active[0][0].u.mon.item === "Choice Scarf", `${zard.u.stone} / ${zard.u.mon.item}`);
}

ok("the sentences are the game's", itemSentence("Sneasler", { what: "herb", item: "White Herb" }) === "Sneasler returned its stats to normal using its White Herb!"
  && itemSentence("Amoonguss", { what: "rberry", item: "Occa Berry" }) === "The Occa Berry weakened the damage to Amoonguss!");

if (failures.length) {
  console.error(`${checked} checks, ${failures.length} failed:`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`${checked} checks, all passed.`);
