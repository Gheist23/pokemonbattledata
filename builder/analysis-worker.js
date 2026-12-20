// Runs the Team Builder's analysis off the main thread so Team Evaluation and
// Auto Build never freeze the page (they are thousands of damage calculations).
//
// Team Evaluation, Suggestions and the Auto Build anchor are the port of the Companion
// app's analysis (builder/team-eval.js and its companions), checked against app
// recordings; the Auto Build search, Optimize and the Tournament Test go further.
//
// Messages in:  { id, type: "overview" | "evaluate" | "speedTiers" | "suggestions" | "optimize" | "autobuild" | "tournament" | "solver", payload }
//               { type: "cancel", payload: { target } } stops a running "tournament", "optimize",
//               "autobuild" or "solver" request (it answers with the best result so far) and the
//               Suggestions check
// Messages out: { id, progress } while running, then { id, ok, result | error }

import { BuilderData, makeSet } from "./common.js";
import { teamOverview } from "./team-overview.js";
import { KnownTeams, mostSimilarTeam } from "./known-teams.js";
import { ACTIVE_BY_FORMAT, BRING_BY_FORMAT, TERRAINS, TournamentTest, WEATHERS } from "./tournament-test.js";
import { Solver } from "./solver.js";
import { HiddenSets } from "./hidden-sets.js";
import { PLAY_LOOKAHEAD, PLAY_POOL, PlayGame, THINK_MS, teamFromKnown } from "./play-game.js";
import { clauseBreach } from "./champions-rules.js";
import { loadSetLibrary } from "./pokemon-sets.js";
import { TeamEvaluator, normalizeSettings } from "./team-eval.js";
import { TeamEvaluation } from "./team-payload.js";
import { SpeedTiers } from "./speed-tiers.js";
import { SUGGESTION_DIVERSITY, SUGGESTION_SCORING, TeamSuggestions } from "./team-suggest.js";
import { TeamAutoBuild } from "./team-autobuild.js";
import { loadScoreAnchors } from "./score-calibration.js";
import { DeepOptimizer } from "./optimize-deep.js";
import { OPTIMIZE_SPREAD_DEPTH } from "./optimize-spread-depth.js";

let dataPromise = null;
let knownTeamsPromise = null;

/**
 * The tournament-team library Suggestions and Auto Build recognise (loaded on first use).
 * A failed load is not kept: the next request tries again, instead of the whole session
 * running without the "Found in similar team" bonus.
 */
/**
 * The compiled move and Ability effects the Tournament Test models (loaded on first use).
 *
 * A failed load is not kept, the way the team library's is not: the next request tries again
 * rather than leaving the whole session running a simpler simulation than it says it does.
 */
let moveEffectsPromise = null;
function moveEffects() {
  moveEffectsPromise ||= fetch("/data/builder/move-effects.json", { cache: "no-cache" })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)
    .then((payload) => {
      if (!payload) {
        moveEffectsPromise = null;
        console.warn("The move and Ability effects could not be loaded; they are tried again on the next request.");
      }
      return payload;
    });
  return moveEffectsPromise;
}

function knownTeams() {
  knownTeamsPromise ||= fetch("/data/builder/known-teams.json", { cache: "no-cache" })
    .then((response) => (response.ok ? response.json() : null))
    .then((payload) => (payload ? new KnownTeams(payload) : null))
    .catch(() => null)
    .then((known) => {
      if (!known) {
        knownTeamsPromise = null;
        console.warn("The tournament-team library could not be loaded; it is tried again on the next request.");
      }
      return known;
    });
  return knownTeamsPromise;
}

const yieldWorker = () => new Promise((resolve) => setTimeout(resolve, 0));
const evaluators = new Map();

/** One evaluator per format and settings, so its damage caches carry over between runs. */
async function appEvaluation(format, settings) {
  dataPromise ||= BuilderData.load();
  const data = await dataPromise;
  const meta = await data.loadMeta(format);
  const clean = normalizeSettings(settings || {});
  const key = `${format}|${JSON.stringify(clean)}|${meta.generatedAt || ""}`;
  if (!evaluators.has(key)) {
    if (evaluators.size > 4) evaluators.delete(evaluators.keys().next().value);
    const evaluator = new TeamEvaluator(data, data.engine, format, clean);
    evaluator.setMetaRecords(meta.pokemon || []);
    evaluators.set(key, new TeamEvaluation(evaluator));
  }
  return { data, evaluation: evaluators.get(key) };
}

/** A structured-clone-safe copy of the evaluation payload (no engine objects). */
function transferable(payload) {
  const { slots, ...rest } = payload;
  return { ...rest, slots: (slots || []).map(({ entry, mon }) => ({ entry, mon })) };
}

const cancelled = new Set();

/**
 * The games in play, by id.
 *
 * A tab plays one at a time, but a reload leaves the old one behind, so the map is capped and the
 * oldest is dropped rather than held for ever.
 */
const games = new Map();

function keepGame(id, game) {
  if (games.size > 4) games.delete(games.keys().next().value);
  games.set(id, game);
}

/**
 * The opponent's whole team: one real tournament team, all six of it.
 *
 * A LEGAL one (`clauseBreach`): 28 of the library's 8,092 teams hold one item twice and one
 * holds a species twice -- transcription slips and events run under their own rules -- and
 * Pokemon Champions allows neither. The roll walks forward from where it landed to the first
 * team that keeps both clauses, so every seed that dealt a legal team still deals that team.
 */
function foeTeam(data, format, known, rng) {
  const teams = known?.teams || [];
  if (!teams.length) return { name: "", sets: [] };
  const first = Math.min(teams.length - 1, Math.floor(rng() * teams.length));
  const baseIds = data.app?.baseSpeciesIds || {};
  for (let k = 0; k < teams.length; k += 1) {
    const team = teams[(first + k) % teams.length];
    const sets = teamFromKnown(data, format, team);
    if (!clauseBreach(sets, baseIds)) return { name: team.name || "", sets };
  }
  const team = teams[first];
  return { name: team.name || "", sets: teamFromKnown(data, format, team) };
}

/**
 * An opponent the PLAYER built, for the Custom tab.
 *
 * The sets arrive from the page, so nothing in them is trusted: only the fields a set is made
 * of are read, the species must resolve, and six is the cap. A team that comes back empty is
 * the caller's cue to deal a real one instead, which is what makes a malformed custom team fall
 * back to an ordinary game rather than to a broken one.
 */
function customFoeTeam(data, format, sets, name) {
  const built = [];
  for (const raw of Array.isArray(sets) ? sets.slice(0, 6) : []) {
    if (!raw || !raw.species) continue;
    const [species, form] = data.resolve(raw.species, raw.form || raw.species);
    if (!species) continue;
    const usage = data.usage(format, species, form);
    const moves = (Array.isArray(raw.moves) ? raw.moves : []).filter(Boolean).slice(0, 4);
    built.push(makeSet({
      species,
      form,
      item: String(raw.item || ""),
      ability: String(raw.ability || "") || data.abilities(species, form)[0] || "",
      nature: String(raw.nature || "") || usage?.set?.nature || "Serious",
      bonuses: Array.isArray(raw.bonuses) && raw.bonuses.length === 6
        ? raw.bonuses.map((n) => Math.max(0, Math.min(32, Number(n) || 0)))
        : usage?.set?.bonuses || [0, 0, 0, 0, 0, 0],
      moves: moves.length ? moves : [...(usage?.set?.moves || [])],
    }));
  }
  return { name: String(name || "").slice(0, 60), sets: built };
}

/**
 * The four of the six the opponent brings, and the order it leads in.
 *
 * Searching every bring against every bring is the Tournament Test's whole job and far too slow
 * to put in front of somebody waiting for a battle. What IS affordable is the exchange each of
 * its six makes against each of the player's six -- one `strike` apiece, which is a cached
 * best-move lookup -- and that is enough to answer the two questions a sheet actually asks:
 *
 *   who hurts this team        `off`  the share its best move takes off the average opponent
 *   who survives this team     `def`  the share their best move takes off it
 *
 * The value is `off - 0.82 * def`, the same weighting the turn engine itself scores a board
 * with, so a Pokemon that trades badly is not brought merely for hitting hard. The best four
 * come, and the two best of those LEAD -- which is the part that was missing entirely: the old
 * ordering was the team-list order, so the lead pair was whichever two the sheet happened to
 * list first and had nothing to do with the team across from it.
 *
 * `against` is the player's SIX, not the four they brought: both sides choose from a team
 * preview that shows six and says nothing about who is coming. Without it (an old page, or the
 * legacy "new" action) this falls back to ladder rank, which is what it always did.
 */
function foeBring(data, format, sets, { against = null, tournament = null } = {}) {
  const bring = BRING_BY_FORMAT[format];
  const byRank = () => sets
    .map((set, index) => ({ set, index, at: data.usage(format, set.species, set.form)?.position ?? 9999 }))
    .sort((a, b) => a.at - b.at)
    .slice(0, bring)
    .sort((a, b) => a.index - b.index)
    .map((row) => row.set);
  const foes = (against || []).filter((s) => s && s.species);
  if (!foes.length || !tournament || sets.length <= bring) return byRank();
  try {
    const t = tournament;
    const board = t.freshBoard();
    const ours = sets.map((set, i) => t.ourUnit(set, i));
    const theirs = foes.map((set, i) => t.ourUnit(set, i));
    const n = Math.max(1, theirs.length);
    const rows = ours.map((unit, index) => {
      let off = 0;
      let def = 0;
      for (const foe of theirs) {
        off += t.strike(unit, foe, board).frac || 0;
        def += t.strike(foe, unit, board).frac || 0;
      }
      return { set: sets[index], index, value: off / n - 0.82 * (def / n) };
    });
    const chosen = [...rows].sort((a, b) => b.value - a.value || a.index - b.index).slice(0, bring);
    // The best two LEAD; the rest wait behind in their own order. `PlayGame.start` reads the
    // list's order as exactly that.
    const leads = chosen.slice(0, ACTIVE_BY_FORMAT[format]);
    const back = chosen.slice(ACTIVE_BY_FORMAT[format]).sort((a, b) => a.index - b.index);
    return [...leads, ...back].map((row) => row.set);
  } catch {
    // A matchup this cannot price is not a reason to refuse to deal a game.
    return byRank();
  }
}

/**
 * What a team preview is allowed to say about the other side: who, and nothing else.
 *
 * Named by its BASE form. `setName` would say "Emboar-Mega" for a stone holder, which tells you
 * it is carrying a Mega Stone -- a thing a team preview does not show you, and a thing the
 * opponent's own sheet is supposed to keep. It is also simply wrong until it evolves: the
 * Pokemon standing there is an Emboar.
 */
function previewMon(data, set, open = false) {
  const mon = {
    species: set.species,
    form: set.form,
    name: set.form || set.species,
    sprite: data.sprite(set.species, set.form, ""),
  };
  // An OPEN team sheet is open BOTH ways. The opponent is shown our sets, so it owes us its own,
  // and team preview is where a real open sheet is read. Under a closed sheet none of this is
  // sent at all -- not hidden on the page, not sent -- because anything the client holds can be
  // read out of it, and withholding the sets is the entire point of that mode.
  if (!open) return mon;
  return {
    ...mon,
    item: set.item || "",
    ability: set.ability || "",
    moves: (set.moves || []).filter(Boolean),
    nature: set.nature || "Serious",
    bonuses: set.bonuses || [0, 0, 0, 0, 0, 0],
  };
}

/** Teams dealt but not yet brought, by id. A reload leaves one behind, so the map is capped. */
const previews = new Map();

/**
 * The view, with the weather and the terrain said in words.
 *
 * `view.field.weather` and `.terrain` are INDICES into the engine's own ordered lists, and the
 * page used to carry its own copy of those lists to read them with. That copy had Psychic and
 * Misty the other way round, so Indeedee's Psychic Surge came up on screen as Misty Terrain.
 *
 * The translation belongs here rather than on the page because the lists live in
 * tournament-test.js, and importing that into the page would drag the whole engine -- some four
 * hundred kilobytes of it -- into the main thread for the sake of two arrays of five strings.
 * The worker already has it. So the field arrives already named, and the page has no order of
 * its own to get wrong.
 */
/**
 * ...AND IT TRANSLATED TWICE, so the page never saw a weather or a terrain at all.
 *
 * `PlayGame.view()` names them itself now and says so in as many words ("IN WORDS, not as the
 * index" -- it was handing the index over raw and Pelipper's Drizzle showed as "2"). This kept
 * indexing the lists with what it was given, and `WEATHERS["Rain"]` is `undefined`, so every
 * field fell through to "None": the battlefield banner on /play/ read "Clear" under a Grassy
 * Terrain, a Rain and a Snow alike, for every game. Measured in a played game -- the log said
 * "Rillaboom set Grassy Terrain" on the line above a banner that said CLEAR.
 *
 * So it translates only a NUMBER, which is what an index is, and passes a word through. Either
 * side may name them and the page still never sees an index, which is this function's whole job.
 */
const fieldWord = (list, value) => {
  if (typeof value === "number") return list[value] || "None";
  const text = String(value ?? "").trim();
  return text || "None";
};

function named(view) {
  return {
    ...view,
    field: {
      ...view.field,
      weather: fieldWord(WEATHERS, view.field.weather),
      terrain: fieldWord(TERRAINS, view.field.terrain),
    },
  };
}

/** mulberry32, the same one the search uses: a run carries its seed, so its pool is reproducible. */
function rollerFrom(seed) {
  let state = (seed >>> 0) || 1;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The pool of possible boards a Closed Team Sheet search runs over.
 *
 * Same Pokemon, same HP, same stages, same field -- a different roll of what each one is
 * carrying. A row's `fixed` is what the person has pinned on its tile, and every roll honours
 * all of it; the rest comes from the sets real teams brought, or from the usage percentages when
 * that Pokemon has none on file.
 */
async function possibleBoards(data, format, board, pool, seed) {
  const library = await loadSetLibrary();
  const hidden = new HiddenSets(data, format, library);
  const rng = rollerFrom(seed);
  const boards = [];
  for (let d = 0; d < pool; d += 1) {
    const sides = board.sides.map((rows) => {
      const rolled = hidden.rollSide(rows.map((row) => ({
        species: row.set?.species, form: row.set?.form, fixed: row.fixed || null,
      })), rng);
      return rows.map((row, i) => ({ ...row, set: rolled[i].set }));
    });
    boards.push({ ...board, sides });
  }
  return boards;
}

/** The closest tournament team, with the Stat Points its Natures go with (so it can be loaded as a team). */
function similarTeam(evaluation, built) {
  const known = evaluation.knownTeams;
  if (!known) return null;
  const entries = built.filter(Boolean).map((set) => ({ pokemon: set.species, form: set.form, item: set.item, moves: set.moves }));
  const similar = mostSimilarTeam(known, entries);
  if (!similar) return null;
  const suggestions = new TeamSuggestions(evaluation);
  for (const member of similar.members) {
    const spread = suggestions.spreadForNature(member.species, member.nature || "");
    member.bonuses = [...(spread?.bonuses || [0, 0, 0, 0, 0, 0])];
  }
  return similar;
}

self.addEventListener("message", async (event) => {
  const { id, type, payload } = event.data || {};
  if (type === "cancel") {
    cancelled.add(payload?.target);
    return;
  }
  const progress = (value) => self.postMessage({ id, progress: value });
  try {
    const sets = (payload.sets || []).map((set) => (set && set.species ? makeSet(set) : null));
    let result;
    if (type === "evaluate") {
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      const started = Date.now();
      result = transferable(evaluation.evaluate(sets, {
        checkSelection: payload.checks ?? null,
        teamArchetype: payload.teamArchetype || "",
        onProgress: (done, total, name) => progress({ fraction: done / Math.max(1, total), message: `Calculating ${name}` }),
      }));
      result.seconds = (Date.now() - started) / 1000;
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "suggestions") {
      // Suggested Pokémon: every ranked Pokémon (or, with onlyBox, every Box Pokémon) tried
      // in the open slot, or in place of the three members the failing checks point at.
      // The ranked list goes out first ({progress: {ranked}}); then each shown row is
      // checked against the full Team Evaluation of the team it would make, one
      // {progress: {detail}} at a time (display only - the order never changes).
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      evaluation.knownTeams ||= await knownTeams();
      // A run the page dropped before it started (the team or settings changed) is not ranked:
      // the ranking itself cannot be interrupted once it runs.
      await yieldWorker();
      if (cancelled.has(id)) {
        cancelled.delete(id);
        self.postMessage({ id, ok: true, result: { scanned: 0, targets: [], empty_slot: null, scope: payload.onlyBox ? "box" : "all", rows: [], checking: false, cancelled: true } });
        return;
      }
      const selection = payload.checks ?? null;
      const current = evaluation.evaluate(sets, { checkSelection: selection });
      // V511 (`suggestion_scoring`): production ranks on the damped archetype reward and the
      // calc-backed terms. V517 (`suggestion_diversity`) then shapes the shown list so one swap
      // target cannot take all of it. A recorded run replays with the versions its stamp names.
      const suggestions = new TeamSuggestions(evaluation, { suggestionScoring: SUGGESTION_SCORING, suggestionDiversity: SUGGESTION_DIVERSITY });
      const box = payload.onlyBox ? (payload.box || []).map((set) => (set && set.species ? makeSet(set) : null)).filter(Boolean) : null;
      const run = suggestions.run(current, {
        selection,
        box,
        onProgress: (done, total, name, phase) => progress({
          fraction: done / Math.max(1, total),
          message: phase === "measuring" ? `Measuring ${name} against the team's worst threats (${done}/${total})` : `Testing ${name} (${done}/${total})`,
        }),
      });
      const selected = evaluation.checks.selectedIds(selection);
      const rows = run.rows.map((row) => suggestions.forPage(row, selected));
      const head = { scanned: run.scanned, targets: run.targets, empty_slot: run.empty_slot, scope: box ? "box" : "all", known_teams: Boolean(evaluation.knownTeams) };
      progress({ ranked: { ...head, rows, checking: rows.length > 0 } });
      try {
        for (const [i, row] of run.rows.entries()) {
          // Other requests (a new evaluation after "Use") and a cancel may arrive in between.
          await yieldWorker();
          if (cancelled.has(id)) break;
          let projected;
          try {
            projected = suggestions.projectedDetail(row, sets, current, { checkSelection: selection });
          } catch (error) {
            projected = { error: String(error?.message || error).split("\n")[0] };
          }
          rows[i].projected = projected;
          progress({ detail: { key: rows[i].key, projected }, fraction: (i + 1) / run.rows.length, message: `Checking suggestion ${i + 1} of ${run.rows.length} against the full Team Evaluation` });
        }
      } finally {
        cancelled.delete(id);
      }
      result = { ...head, rows, checking: false };
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "speedTiers") {
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      const tiers = new SpeedTiers(evaluation.ev).rows(sets, payload.state);
      result = {
        summary: tiers.summary,
        maximum: tiers.maximum,
        rows: tiers.rows.map(({ speed, mon, info, ours }) => ({
          speed, ours,
          species: mon.pokemon_name, form: mon.form_name, item: mon.item, ability: mon.ability,
          name: evaluation.name(mon.form_name || mon.pokemon_name),
          variant: info.variant_label || "", position: info.position, points: info.speed_points || 0, nature: info.nature || "Serious",
        })),
      };
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "optimize") {
      // Optimize (builder/optimize-deep.js): one member's Nature, Stat Points and, when
      // asked, attacking moves, searched against the Team Evaluation's Top X. Like the
      // tournament test it yields between batches, so a "cancel" stops it with the best
      // result found so far.
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      try {
        result = await new DeepOptimizer(evaluation).run(sets, Number(payload.slot) || 0, {
          depth: payload.depth === "quick" ? "quick" : "deep",
          testMoves: payload.testMoves !== false,
          keepNature: Boolean(payload.keepNature),
          keepSpeed: Boolean(payload.keepSpeed),
          lockedMoves: Array.isArray(payload.lockedMoves) ? payload.lockedMoves : [],
          topX: Number(payload.topX) || Number(payload.settings?.top_meta) || 0,
          optimizeSpreadDepth: OPTIMIZE_SPREAD_DEPTH,
        }, {
          onProgress: (fraction, message, phase) => progress({ fraction, message, phase }),
          shouldStop: () => cancelled.has(id),
        });
      } finally {
        cancelled.delete(id);
      }
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "autobuild") {
      // Auto Build: the greedy pick per slot, then a search over alternative teams that
      // are finished and compared by the full Team Evaluation (builder/autobuild-search.js).
      // It is async: other requests may run between its chunks, and it switches the shared
      // evaluator's per-move mode on only inside a chunk, so they never see it. A cancel
      // (Stop) returns the best team found so far.
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      evaluation.knownTeams ||= await knownTeams();
      // autobuild_balance ranks complete teams by where their scores stand among real teams, so
      // the search needs the same table the tiles read. Null for a format without one (Singles),
      // which keeps the raw-score objective; a failed load is null too, never an error.
      evaluation.scoreAnchors ||= await loadScoreAnchors(payload.format);
      const started = Date.now();
      const selection = payload.checks ?? null;
      let run;
      try {
        run = await new TeamAutoBuild(evaluation).run(sets, {
          search: payload.search || payload.depth || "deep",
          selection,
          depth: payload.depth || "deep",
          cachedScores: payload.cachedScores || null,
          onlyBox: Boolean(payload.onlyBox),
          optimizeStats: Boolean(payload.optimizeStats),
          archetype: payload.archetype || "automatic",
          teamArchetype: payload.teamArchetype || "",
          prioritizeMeta: Boolean(payload.prioritizeMeta),
          // Prioritize Meta's tier above the yellow checks (builder/autobuild-meta-priority.js).
          // Left out of the request, production's version; 0 restores the order before the rule.
          autobuildMetaPriority: payload.autobuildMetaPriority,
          // The balanced objective (builder/autobuild-balance.js). Left out, production's version.
          autobuildBalance: payload.autobuildBalance,
          box: (payload.box || []).map((set) => (set && set.species ? makeSet(set) : null)).filter(Boolean),
          onProgress: (fraction, message) => progress({ fraction, message }),
          shouldStop: () => cancelled.has(id),
        });
      } finally {
        cancelled.delete(id);
      }
      const built = run.entries.map((entry, i) => (entry.pokemon ? {
        species: entry.pokemon, form: entry.form, item: entry.item, ability: entry.ability, moves: entry.moves,
        nature: run.spreads[i]?.nature_name || "Serious", bonuses: run.spreads[i]?.bonuses || [0, 0, 0, 0, 0, 0],
      } : null));
      // The search already evaluated the team it chose (none for a build stopped before
      // its first team was complete, so Stop answers at once); the greedy path did not.
      const chosen = run.error || run.search?.unevaluated ? null : run.payload || evaluation.evaluate(built.map((set) => (set ? makeSet(set) : null)), { checkSelection: selection });
      result = {
        error: run.error || "",
        sets: built,
        seconds: (Date.now() - started) / 1000,
        additions: run.additions.map((a) => TeamAutoBuild.additionForPage(a)),
        log: run.log,
        archetype: run.archetype || "",
        evaluation: chosen ? transferable(chosen) : null,
        similar: run.error ? null : similarTeam(evaluation, built),
        compared: run.compared || [],
        search: run.search || null,
      };
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "tournament") {
      // Test against Tournament Teams: short games (turn 1, then the fight that follows)
      // against the first N shipped tournament teams, with a fresh analysis after every
      // batch. The format decides how many each side brings and whether the lead matrix
      // is 2 vs 2 or 1 vs 1 (TeamEvaluator.format); the snapshot also carries the most
      // similar tournament team, so no separate lookup is needed here.
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      evaluation.knownTeams ||= await knownTeams();
      if (!evaluation.knownTeams) throw new Error("The tournament teams could not be loaded. Check the connection and try again.");
      // V549: the Tournament Test plays its games with the same modelling the Solver and a
      // played game use. It was built with `{ effects }` and nothing else, so every rule added
      // since was off HERE and on in both live engines: a two-turn move fired on the spot, a
      // hit was priced against a full-health Pokemon whatever was standing there, and berries,
      // stat stages, hazards, PP, Abilities and pivots did not exist. That is a weaker model of
      // the very thing this screen claims to do -- play short games against real teams.
      //
      // Measured over the first 80 library teams (7,668 games): the headline win rate moved
      // 51.09% -> 51.45%, which is why nobody noticed, but a single matchup moved 9.5 points
      // (34.5% -> 25.0%) and the per-archetype breakdown moved up to 4.5. Those are the numbers
      // on screen. It costs 1.78x the time.
      //
      // NOT `selfRollRule` / `actionRollRule`, which the played game also has: those two turn an
      // expectation into a roll and need `effectRoll`, which only a played game sets. Handing
      // them to an engine that rolls nothing double-counts the cost -- the same mistake that
      // made Life Orb cheaper than it is.
      evaluation.tournament ||= new TournamentTest(evaluation, evaluation.knownTeams, new TeamSuggestions(evaluation),
        { effects: await moveEffects(), liveHpRule: 1, chargeRule: 1, berryRule: 1, stagesRule: 1,
          confusionRule: 1, ppRule: 1, rberryRule: 1, bailRule: 1, shieldRule: 1,
          fieldTurnsRule: 1, abilityOpsRule: 1, hazardsRule: 1, pivotRule: 1 });
      try {
        result = await evaluation.tournament.run(sets, {
          limit: Math.max(1, Number(payload.limit) || 1000),
          onSnapshot: (snapshot) => progress({ fraction: snapshot.tested / Math.max(1, snapshot.total), snapshot }),
          shouldStop: () => cancelled.has(id),
        });
      } finally {
        cancelled.delete(id);
      }
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "play") {
      // A game against the Solver. Everything about it lives here: the board, whose turn it is,
      // what the opponent has been shown of the player's team, and the log.
      const { data, evaluation } = await appEvaluation(payload.format, payload.settings);
      evaluation.knownTeams ||= await knownTeams();
      // A game gets its OWN engine, for two reasons.
      //
      // It must have the compiled move and Ability effects. `solverTournament` is built without
      // them, so a played game had no flinches, no secondary burns or paralysis and no
      // critical-hit data at all -- the registry was shipped and never read. The Solver page
      // shares that instance, so adding them there would have changed every answer the Solver
      // gives, which is a different decision from this one.
      //
      // And it must not share a cache with a search that resets it. `searchClosed` begins by
      // clearing the caches and restarting the unit numbering those caches are keyed on, so a
      // board held across a search reads whatever the search filed under its old numbers.
      evaluation.playTournament ||= new TournamentTest(
        evaluation,
        evaluation.knownTeams || new KnownTeams({ teams: [] }),
        new TeamSuggestions(evaluation),
        // A battle prices a hit against the Pokemon actually standing there: its live HP and its
        // status. The evaluation deliberately does not (TOURNAMENT_LIVE_HP), because its numbers
        // are published and compared against the Companion; a played game's are neither.
        // A two-turn move actually takes two turns here (TOURNAMENT_CHARGE). The evaluation
        // deliberately does not model that either -- it halves the damage instead, which is an
        // average over the two turns -- and a battle happens on one of them, which is how
        // Electro Shot came to fire on the spot with no rain up.
        { effects: await moveEffects(), liveHpRule: 1, chargeRule: 1, berryRule: 1, stagesRule: 1, confusionRule: 1, ppRule: 1, rberryRule: 1, bailRule: 1, shieldRule: 1, fieldTurnsRule: 1, abilityOpsRule: 1, hazardsRule: 1, pivotRule: 1, selfRollRule: 1, actionRollRule: 1, selfStatRule: 1, lastResortRule: 1, commanderRule: 1, statusItemsRule: 1, magicGuardRule: 1, midRunDamageRule: 1, championsRule: 1, itemTriggerRule: 1 },
      );
      evaluation.playSolver ||= new Solver(evaluation.playTournament);
      const library = await loadSetLibrary();

      if (payload.action === "new") {
        // A page cached before the team preview existed. It sends the four it brings and expects
        // a started game back, so it gets one; see the note on this handler above.
        const seed = Number(payload.seed) || 1;
        const foe = foeTeam(data, payload.format, evaluation.knownTeams, rollerFrom(seed));
        // A page cached from before the toggle existed played the closed sheet, which is what it
        // still gets -- and closed games are not rated, which is the right answer for a client
        // that does not know the rule.
        // `pickReplacement`: the real game asks the player who comes in after a knockout. Off
        // everywhere else, because a caller that does not answer would sit on an unfinished
        // turn -- see the constructor.
        const game = new PlayGame(evaluation.playSolver, data, payload.format, library,
          { sheet: "closed", pickReplacement: true });
        const view = game.start({
          player: payload.team || [],
          // The legacy "new" action sends only the four it brings, so the opponent chooses
          // against those; `foeBring` falls back to ladder rank when there is nothing to price.
          foe: foeBring(data, payload.format, foe.sets,
            { against: payload.team || [], tournament: evaluation.playTournament }),
          seed,
        });
        game.foeName = foe.name;
        const gameId = `g${id}`;
        keepGame(gameId, game);
        self.postMessage({ id, ok: true, result: { gameId, view: named(view), options: game.options(), foeName: foe.name } });
        return;
      }

      // ONE TOURNAMENT TEAM, ROLLED, FOR EITHER SIDE TO PLAY.
      //
      // The library lives in the worker -- it is 1.3MB of it -- and the page has never had a
      // copy. The opponent's team was always rolled here; this is the same roll, handed back so
      // the page can put a real team on EITHER side of a custom battle.
      if (payload.action === "randomTeam") {
        const rolled = foeTeam(data, payload.format, evaluation.knownTeams,
          rollerFrom(Number(payload.seed) || 1));
        self.postMessage({
          id,
          ok: true,
          result: { name: rolled.name, sets: rolled.sets.map((set) => makeSet(set)) },
        });
        return;
      }

      if (payload.action === "preview") {
        // The teams are dealt here and remembered, so the four you pick are brought against the
        // very team you were shown rather than against a fresh roll.
        const seed = Number(payload.seed) || 1;
        // The Custom tab sends the team it wants to play; everything else gets a real one rolled
        // from the tournament library. A custom team that does not survive `customFoeTeam`
        // falls through to the roll rather than to an empty board.
        const custom = payload.foe ? customFoeTeam(data, payload.format, payload.foe, payload.foeName) : null;
        const foe = custom && custom.sets.length
          ? custom
          : foeTeam(data, payload.format, evaluation.knownTeams, rollerFrom(seed));
        const previewId = `p${id}`;
        if (previews.size > 4) previews.delete(previews.keys().next().value);
        previews.set(previewId, { foe, seed, format: payload.format });
        self.postMessage({
          id,
          ok: true,
          result: {
            previewId,
            foeName: foe.name,
            foe: foe.sets.map((set) => previewMon(data, set, payload.sheet === "open")),
          },
        });
        return;
      }

      if (payload.action === "start") {
        const prep = previews.get(payload.previewId);
        if (!prep) {
          self.postMessage({ id, ok: true, result: { error: "Those teams are gone. Deal again." } });
          return;
        }
        // `pickReplacement` belongs on EVERY game a person plays, and this -- the
        // preview/start pair -- is the live one. It was set only on the legacy "new" action
        // above, so every real game picked the replacement itself off the bench order.
        const game = new PlayGame(evaluation.playSolver, data, payload.format, library,
          { sheet: payload.sheet === "closed" ? "closed" : "open", pickReplacement: true });
        // `payload.team` is the four you picked, in the order you picked them: the first
        // ACTIVE_BY_FORMAT of them lead and the rest wait behind, which is exactly what
        // PlayGame.start already means by the order of the list.
        const view = game.start({
          player: payload.team || [],
          // Against the player's SIX when the page sends them -- that is what a team preview
          // shows -- and against the four it brought otherwise.
          foe: foeBring(data, payload.format, prep.foe.sets, {
            against: (Array.isArray(payload.six) && payload.six.length ? payload.six : payload.team) || [],
            tournament: evaluation.playTournament,
          }),
          seed: prep.seed,
        });
        game.foeName = prep.foe.name;
        const gameId = `g${id}`;
        keepGame(gameId, game);
        previews.delete(payload.previewId);
        self.postMessage({
          id,
          ok: true,
          // `sheet` comes back from the GAME rather than from the request, so the page shows what
          // is actually being played rather than what it asked for.
          result: { gameId, view: named(view), options: game.options(), foeName: prep.foe.name, sheet: game.sheet },
        });
        return;
      }

      const game = games.get(payload.gameId);
      if (!game) {
        self.postMessage({ id, ok: true, result: { error: "That game is over. Start a new one." } });
        return;
      }
      if (payload.action === "turn") {
        const options = game.options();
        const ourJoint = game.jointFrom(options, payload.chosen || [], payload.pivotInto || []);
        progress({ stage: "thinking" });
        const { joint, thinking } = await game.chooseFoe({
          thinkMs: Math.max(300, Math.min(10000, Number(payload.thinkMs) || THINK_MS)),
          lookahead: Math.max(2, Math.min(12, Math.trunc(Number(payload.lookahead) || PLAY_LOOKAHEAD))),
          pool: Math.max(2, Math.min(32, Math.trunc(Number(payload.pool) || PLAY_POOL))),
        });
        const record = game.resolve(ourJoint, joint);
        const view = game.view();
        self.postMessage({
          id,
          ok: true,
          result: {
            view: named(view),
            // NO ACTIONS WHILE A REPLACEMENT IS OPEN. One of ours went down and the player
            // has not said who comes in, so a seat is still empty -- offering actions for it
            // would be offering moves to nobody. The view carries the choice; the next
            // message is a "replace".
            options: view.over || view.replacement ? [] : game.options(),
            record,
            thinking: { played: thinking?.played || 0, pool: thinking?.pool || 0, seconds: thinking?.seconds || 0 },
          },
        });
        if (view.over) games.delete(payload.gameId);
        return;
      }
      // WHO COMES IN NEXT, when one of ours is knocked out and more than one is on the
      // bench. The turn is already resolved and waiting on this: `chooseReplacement` brings
      // the chosen one in and finishes the refill, both sides together.
      if (payload.action === "replace") {
        const took = game.chooseReplacement(payload.tag);
        const view = game.view();
        self.postMessage({
          id,
          ok: true,
          result: {
            view: named(view),
            options: view.over || view.replacement ? [] : game.options(),
            // False when the tag was not one of the choices -- the page then just redraws
            // the same question rather than losing the turn.
            replaced: took,
            // WHAT THE ARRIVALS DID, as steps for the page to play out before it shows the new
            // board: the Pokemon coming out, and anything they brought in with them.
            record: took && game.lastArrival ? { turn: game.lastArrival.turn, stream: game.lastArrival.stream } : null,
          },
        });
        if (view.over) games.delete(payload.gameId);
        return;
      }
      if (payload.action === "resign") {
        games.delete(payload.gameId);
        self.postMessage({ id, ok: true, result: { resigned: true } });
        return;
      }
      self.postMessage({ id, ok: true, result: { error: "Unknown play action." } });
      return;
    }
    if (type === "solver") {
      // The Solver: one board, searched. Every line is played through the Tournament Test's turn
      // machinery, so the search runs here for the same reason that one does -- thousands of
      // damage calculations must not freeze the page. The board arrives as sets and numbers,
      // which is all structured clone can carry.
      const { data, evaluation } = await appEvaluation(payload.format, payload.settings);
      evaluation.knownTeams ||= await knownTeams();
      // The Solver gets a TournamentTest of its OWN, never the one the Tournament Test uses.
      // It replaces `rollHit` on the instance it is handed -- its playouts roll to hit and roll
      // the damage where the Tournament Test wants the expected share -- and an evaluator is
      // kept and reused across requests, so sharing one instance would leave random damage on
      // the next Test against Tournament Teams in this worker. That would move numbers the
      // recorded parity vectors pin, silently, and only after someone had opened the Solver.
      // ...and it gets the compiled move and Ability effects, which it went without for a long
      // time: flinch, secondary status, criticals and two-turn moves were all shipped and never
      // read on this page, so the Solver answered about a game with no flinches in it and with
      // Electro Shot landing on the spot. It is safe to give them to THIS instance precisely
      // because it is its own: `evaluation.tournament` above is the one the recorded parity
      // vectors pin, and it is untouched.
      // `liveHpRule`: THE SOLVER BOARD SAYS WHAT EVERY POKEMON HAS LEFT -- that is what the HP
      // slider on the page is -- and without this the damage was priced against the full-health,
      // status-free Pokemon the team sheet describes. Measured 3 Nov 2026: Garchomp's Dragon Claw
      // into a Dragonite the board put at 1% HP read 51.5%, because Multiscale was still halving
      // it; the true number is 102.9%. The Solver answered that a guaranteed knockout was a
      // half-health hit. It also kept Blaze, Torrent, Overgrow and Swarm from ever switching on
      // and ignored a defender's burn. The played game has asked for version 1 since it was
      // written, and the Companion's own resolution path passes live HP and status into the
      // damage call -- so this instance was the odd one out of all three.
      evaluation.solverTournament ||= new TournamentTest(evaluation, evaluation.knownTeams || new KnownTeams({ teams: [] }), new TeamSuggestions(evaluation),
        { effects: await moveEffects(), liveHpRule: 1, chargeRule: 1, berryRule: 1, stagesRule: 1, confusionRule: 1, ppRule: 1, rberryRule: 1, bailRule: 1, shieldRule: 1, fieldTurnsRule: 1, abilityOpsRule: 1, hazardsRule: 1, pivotRule: 1, selfRollRule: 1, actionRollRule: 1, selfStatRule: 1, lastResortRule: 1, commanderRule: 1, statusItemsRule: 1, magicGuardRule: 1, midRunDamageRule: 1, championsRule: 1, itemTriggerRule: 1 });
      evaluation.solver ||= new Solver(evaluation.solverTournament);
      // A closed sheet is not one board but many: the sets are rolled, and the answer is the move
      // that does best across the possible boards rather than against one guess at theirs.
      const closed = payload.sheet === "closed";
      const pool = closed
        ? await possibleBoards(data, payload.format, payload.board,
          Math.max(2, Math.min(64, Math.trunc(Number(payload.pool) || 24))), Number(payload.seed) || 1)
        : null;
      try {
        const run = closed
          ? (options) => evaluation.solver.searchClosed(pool, options)
          : (options) => evaluation.solver.search(payload.board, options);
        result = await run({
          lookahead: payload.lookahead,
          iterations: Math.max(1, Number(payload.iterations) || 20000),
          seed: Number(payload.seed) || 1,
          // The run normally ends when its answer stops changing. These two are the walls
          // behind that: the deadline is the only one that bounds a board which never settles,
          // so it is kept even though it is no longer what usually ends the run.
          settleLines: Math.max(0, Math.trunc(Number(payload.settleLines) || 0)),
          deadline: Number(payload.seconds) > 0 ? Date.now() + Number(payload.seconds) * 1000 : 0,
          onProgress: (value) => progress(value),
          shouldStop: () => cancelled.has(id),
        });
      } finally {
        cancelled.delete(id);
      }
      self.postMessage({ id, ok: true, result });
      return;
    }
    if (type === "overview") {
      // The Team Overview charts: type and power pressure both ways against the
      // overview's Top-X. Only what the page draws is sent back (a few KB at Top 262).
      const { evaluation } = await appEvaluation(payload.format, payload.settings);
      const ov = teamOverview(evaluation, sets, payload.top || 30);
      result = {
        empty: ov.empty,
        top_x: ov.top_x,
        offense_chart: ov.offense_chart,
        defense_chart: ov.defense_chart,
        team_to_meta: ov.team_to_meta ? { score: ov.team_to_meta.score, type_summary: ov.team_to_meta.type_summary } : null,
        meta_to_team: ov.meta_to_team ? { score: ov.meta_to_team.score, type_summary: ov.meta_to_team.type_summary } : null,
        weaknesses: ov.weaknesses,
      };
      self.postMessage({ id, ok: true, result });
      return;
    }
    throw new Error(`Unknown request: ${type}`);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error?.stack || error?.message || error) });
  }
});
