// Play page: a game against the Solver.
//
// The opponent here is the same search the Solver page runs, with the Closed Team Sheet on: it
// cannot see your sets. It brings a real tournament team, it looks ten turns ahead, and it
// learns your moves only by watching you use them.
//
// The game itself lives in the worker (builder/play-game.js). This file is the screen: the team
// preview, the field, the buttons and the log. It never holds the board, only the view of it the
// worker sends back, which is why nothing here can disagree with the game about what happened.
//
// A game runs through three screens. SETUP picks the team. PREVIEW shows both sides' six and
// takes the four you bring, in the order you bring them. BATTLE plays it out. That is the shape
// the game itself has, and splitting it this way is what lets the four be chosen per game against
// the team you can actually see rather than once, in the abstract, before you know what you are
// up against.

import { BuilderData, makeSet, setFromCommon } from "./common.js";
import { clear, editSet, h, openDialog, pickPokemon, segmented, select, showSet, sprite } from "./ui.js";
import { getState, teamSets } from "./store.js";
import { ensurePlayerName, loadRecord, playerName, recordGame, setPlayerName } from "./play-record.js";
import { trackSite } from "./campaign-track.js";
import { DEFAULT_PACE, PACES, createTurnPlayer, damageByMove, sentenceFor, streamFromRecord } from "./play-anim.js";
import { BattleMusic } from "./play-music.js";
import { armMega } from "./play-choice.js";
import { clauseBreach } from "./champions-rules.js";

try { window.__bdPageModuleRan = true; } catch { /* no window: nothing to guard */ }

const root = document.getElementById("playApp");
const BRING = { Doubles: 4, Singles: 3 };
const ACTIVE = { Doubles: 2, Singles: 1 };
const TEAM_SIZE = 6;
/** The dropdown's entry for somebody who has not built a team yet. */
const LADDER = "__ladder";
/**
 * "Roll me a real one." The tournament library lives in the worker -- 1.3MB of it -- so this id
 * stands for a team that does not exist until it is asked for, and `rollTeam` goes and gets it.
 */
const RANDOM = "__random";
const MUSIC_KEY = "bd-play-music";
const SHEET_KEY = "bd-play-sheet";
const PACE_KEY = "bd-play-pace";

let data;
let worker = null;
/**
 * The opponent's Pokemon that have actually stood on the field.
 *
 * You are shown their six at team preview and not which four they brought, so their bench stays
 * grey until it appears. Cleared with every game.
 */
const revealed = new Set();
/** A species name as a key: case and punctuation vary between a team sheet and the board. */
const compactName = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
let requestId = 0;
const pending = new Map();
const music = new BattleMusic();
let turnPlayer = null;
/**
 * Whether music is wanted, remembered between games.
 *
 * Separate from `state.musicOn`, which says whether it is actually PLAYING. A browser will not
 * start audio without a gesture, so a remembered "on" cannot be honoured at load: the speaker
 * would read as on over silence. The wish is kept here and acted on when a battle starts, by
 * which point several buttons have been pressed and the context will resume.
 */
let musicWanted = false;

const state = {
  format: "Doubles",
  tab: "play",
  screen: "setup",
  /**
   * Whether the opponent is shown your sets. Open by default, and the only kind of game the
   * ladder counts -- a closed-sheet opponent is guessing, and it guesses differently every run,
   * so two players bringing the same team would be rated against two different opponents.
   */
  sheet: "open",
  /** The six you chose from. */
  team: [],
  teamId: LADDER,
  teamName: "",
  /**
   * The Custom tab's opponent: a team the player picked and may edit, played against instead of
   * a rolled tournament team. A game against it is an exhibition -- see `customGame`.
   */
  foeTeamId: LADDER,
  foeSets: [],
  foeTeamTitle: "",
  /**
   * Whether the game now in progress came from the Custom tab. Read at the END of the game, so
   * it is captured when the teams are dealt rather than read off `state.tab` -- somebody who
   * switches tab mid-battle must not turn an exhibition into a rated game, or the other way.
   */
  customGame: false,
  /** A next game being dealt, so a second click cannot write a second loss for one game. */
  nexting: false,
  /** The preview: their six, and the id the worker remembers the deal by. */
  previewId: "",
  foe: [],
  foeName: "",
  /** Indices into `team`, in the order they were clicked. The first ACTIVE of them lead. */
  bring: [],
  gameId: "",
  view: null,
  options: [],
  chosen: [],
  /** Whether each standing Pokemon is reaching for its stone this turn. Cleared with the turn. */
  mega: [],
  targeting: null,
  thinking: false,
  /** True while a turn is being played out on screen. Nothing may be chosen during one. */
  animating: false,
  caption: "",
  captionSide: null,
  error: "",
  musicOn: false,
  /** How long the turn animation takes, as a multiple of its base beats. See PACES. */
  pace: DEFAULT_PACE,
  /** What the ladder said about the last game, once it has said it. */
  lastRating: null,
};

// --- the worker ------------------------------------------------------------------------------

function ask(type, payload, onProgress) {
  if (!worker) {
    worker = new Worker(new URL("./analysis-worker.js", import.meta.url), { type: "module" });
    worker.addEventListener("message", (event) => {
      const { id, ok, result, error, progress } = event.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      if (progress !== undefined) {
        entry.onProgress?.(progress);
        return;
      }
      pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || "The game could not continue."));
    });
    worker.addEventListener("error", (event) => {
      for (const [, entry] of pending) entry.reject(new Error(event.message || "The game stopped."));
      pending.clear();
    });
  }
  requestId += 1;
  const id = requestId;
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject, onProgress }));
  worker.postMessage({ id, type, payload });
  return promise;
}

// --- teams ------------------------------------------------------------------------------------

/** The teams this browser has in the Team Builder, as sets. */
function savedTeams() {
  const app = getState();
  return (app.teams || [])
    .map((team) => ({ id: team.id, title: team.title, sets: teamSets(team, data).filter((set) => set?.species) }))
    .filter((team) => team.sets.length >= 1);
}

/** A team off the top of the ladder, for somebody who has not built one yet. */
function ladderTeam(format) {
  const rows = data.meta[format]?.pokemon || [];
  const sets = [];
  let stones = 0;
  for (const row of rows) {
    if (sets.length >= TEAM_SIZE) break;
    const set = setFromCommon(data.commonSet(format, row.species, row.form));
    if (!set.moves.length) continue;
    if (data.engine.isMegaStone(set.item)) {
      // One stone a side is the rule everything else in the app keeps, and a team that breaks it
      // cannot be played.
      if (stones) continue;
      stones += 1;
    }
    sets.push(set);
  }
  return sets;
}

/**
 * A tournament team, rolled by the worker, onto whichever side asked for it.
 *
 * Asynchronous because the library is the worker's, and the dropdown has to answer immediately:
 * the side shows as empty for the moment the roll takes and fills in when it lands. A roll that
 * fails leaves the side on the ladder team rather than on nothing.
 */
/** The library stores a tournament team under its source FILENAME, so a roll came back as
 *  "team1743.txt" and that is what the page showed the player. Keeps any real name a team has,
 *  and turns the generated ones into something that reads as a label rather than as a leak of
 *  how the library is stored. */
function tournamentTeamName(raw) {
  const name = String(raw || "").replace(/\.(txt|json)$/i, "").trim();
  if (!name) return "Tournament team";
  const numbered = /^team[\s_-]?(\d+)$/i.exec(name);
  return numbered ? `Tournament team #${numbered[1]}` : name;
}

async function rollTeam(side) {
  const seed = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
  try {
    const answer = await ask("play", { action: "randomTeam", format: state.format, seed });
    const sets = (answer.sets || []).slice(0, TEAM_SIZE).map((set) => makeSet(set));
    if (!sets.length) throw new Error("no team came back");
    if (side === 0) {
      state.team = sets;
      state.teamName = tournamentTeamName(answer.name);
      state.bring = [];
    } else {
      state.foeSets = sets;
      state.foeTeamTitle = tournamentTeamName(answer.name);
    }
  } catch {
    if (side === 0) { state.team = ladderTeam(state.format); state.teamName = "Top of the ladder"; }
    else { state.foeSets = ladderTeam(state.format); state.foeTeamTitle = "Top of the ladder"; }
  }
  render();
}

/** Load whichever team the dropdown is on into `state.team`. */
function useTeam(id) {
  state.teamId = id;
  state.bring = [];
  if (id === RANDOM) {
    state.team = [];
    state.teamName = "Rolling a tournament team…";
    rollTeam(0);
    return;
  }
  if (id === LADDER) {
    state.team = ladderTeam(state.format);
    state.teamName = "Top of the ladder";
    return;
  }
  const team = savedTeams().find((entry) => entry.id === id);
  if (!team) {
    state.team = [];
    state.teamName = "";
    return;
  }
  state.team = team.sets.slice(0, TEAM_SIZE).map((set) => makeSet(set));
  state.teamName = team.title;
}

/** Load whichever team the opponent dropdown is on into `state.foeSets`. */
function useFoeTeam(id) {
  state.foeTeamId = id;
  if (id === RANDOM) {
    state.foeSets = [];
    state.foeTeamTitle = "Rolling a tournament team…";
    rollTeam(1);
    return;
  }
  if (id === LADDER) {
    state.foeSets = ladderTeam(state.format);
    state.foeTeamTitle = "Top of the ladder";
    return;
  }
  const team = savedTeams().find((entry) => entry.id === id);
  if (!team) {
    state.foeSets = [];
    state.foeTeamTitle = "";
    return;
  }
  state.foeSets = team.sets.slice(0, TEAM_SIZE).map((set) => makeSet(set));
  state.foeTeamTitle = team.title;
}

/**
 * Why this team cannot battle, or "" when it can.
 *
 * A reason and not a boolean, because "Pick a team first" under a team somebody has just picked
 * is the page refusing without saying what is wrong. A saved team with an empty slot in it is
 * the ordinary way to get here.
 */
function whyNotPlayable(sets) {
  const need = BRING[state.format];
  if (!sets.length) return "Pick a team first";
  // You bring four of six, so a team of three cannot field a Doubles battle however good it is.
  if (sets.length < need) return `${state.format} brings ${need}; this team has ${sets.length}`;
  const blank = sets.filter((set) => !set.species || !(set.moves || []).filter(Boolean).length);
  if (blank.length) {
    const named = blank.map((set) => set.species).filter(Boolean);
    return named.length
      ? `${named.join(" and ")} ${named.length === 1 ? "has" : "have"} no moves yet`
      : "One of these has nothing in it yet";
  }
  // THE GAME'S TEAM RULES: no two of one Pokemon, no two of one item.
  const breach = clauseBreach(sets, data?.app?.baseSpeciesIds || {});
  if (breach) {
    return breach.clause === "species"
      ? `Species Clause: ${breach.names[0]} and ${breach.names[1]} are the same Pokemon`
      : `Item Clause: ${breach.names[0]} and ${breach.names[1]} both hold ${breach.item}`;
  }
  return "";
}

// --- rendering --------------------------------------------------------------------------------

function render() {
  if (!root) return;
  clear(root);
  root.append(
    h("div", { class: "bd-play-tabs" },
      // THREE BUTTONS, not a segmented control. These are not three views of one thing, which
      // is what a pill strip says: Play, Custom and Leaderboard are three places to go, and the
      // strip read as a filter over the screen below it. Plain buttons, the one you are on
      // filled in, which is what the rest of the Team Builder's page-level actions look like.
      h("div", { class: "bd-play-tabbar", role: "group", "aria-label": "Play, custom or leaderboard" },
        [["play", "Play"], ["custom", "Custom"], ["leaderboard", "Leaderboard"]].map(([value, label]) =>
          h("button", {
            type: "button",
            class: value === state.tab ? "primary-button compact" : "ghost-button compact",
            "aria-pressed": value === state.tab ? "true" : "false",
            onclick: () => {
              if (value === state.tab) return;
              const was = state.tab;
              state.tab = value;
              // Play and Custom are the same three screens with a different opponent, so moving
              // between them goes back to the setup screen rather than dropping somebody into a
              // team preview that was dealt for the other one.
              if (value !== "leaderboard" && was !== "leaderboard" && state.screen === "preview") {
                state.screen = "setup";
              }
              if (value === "leaderboard") syncBoardFormat();
              render();
              if (value === "leaderboard") loadBoard();
            },
          }, label))),
      h("span", { class: "bd-play-record" }, recordLine())),
    state.tab === "leaderboard" ? renderBoard() : renderPlay());
}

function recordLine() {
  const record = loadRecord();
  const played = record.wins + record.losses + record.draws;
  if (!played) return "No games yet";
  const rate = Math.round((record.wins / played) * 100);
  // The rating only appears once the ladder has answered for a named player, so an unnamed
  // player or an unreachable ladder simply shows the record rather than a hole where a number
  // should be.
  const rating = Number.isFinite(record.elo) && record.elo ? ` · ${record.elo} Elo` : "";
  return `${record.wins}W ${record.losses}L${record.draws ? ` ${record.draws}D` : ""} · ${rate}% · ${played} game${played === 1 ? "" : "s"}${rating}`;
}

function renderPlay() {
  if (state.screen === "setup") return renderSetup();
  if (state.screen === "preview") return renderPreview();
  return renderBattle();
}

// --- the setup screen ---------------------------------------------------------------------------

/**
 * ROLLING IS A BUTTON, NOT A LIST ENTRY.
 *
 * As a dropdown option it could only be chosen ONCE: picking "Random tournament team" while the
 * dropdown already said "Random tournament team" is not a change, so the select fired no event
 * and there was no way to ask for a different one without first selecting something else and
 * coming back. The dice beside it rolls every time it is pressed.
 *
 * The value still exists -- it is what a side is ON once a team has been rolled -- so the list
 * gains a row for it only while it is selected, labelled with the team that came back rather
 * than with the word "Random".
 *
 * Module level and not inside renderSetup: the opponent's card is its own function
 * (`renderFoeTeamCard`) and cannot see anything declared in there.
 */
function teamListFor(options, id, title) {
  if (id !== RANDOM) return options;
  if (!title || /^Rolling/.test(title)) return [...options, [RANDOM, "Tournament team"]];
  // `tournamentTeamName` already says "Tournament team #760" for the generated ones, so the
  // prefix is only for a team that carries a real name of its own.
  const label = /^tournament/i.test(title) ? title : `Tournament: ${title}`;
  return [...options, [RANDOM, label]];
}

function diceButton(side) {
  // An inline SVG and not an emoji: a die renders as a different glyph on every platform and
  // as a coloured picture on some, which is not what the rest of this toolbar looks like.
  const svg = (tag, attrs) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  };
  const art = svg("svg", { viewBox: "0 0 24 24", width: 18, height: 18, "aria-hidden": "true", focusable: "false" });
  art.appendChild(svg("rect", { x: 3, y: 3, width: 18, height: 18, rx: 4, fill: "none", stroke: "currentColor", "stroke-width": 1.7 }));
  for (const [cx, cy] of [[8, 8], [16, 8], [12, 12], [8, 16], [16, 16]]) {
    art.appendChild(svg("circle", { cx, cy, r: 1.6, fill: "currentColor" }));
  }
  return h("button", {
    type: "button",
    class: "bd-play-dice",
    title: "Roll a random tournament team",
    "aria-label": "Roll a random tournament team",
    onclick: () => {
      if (side === 0) useTeam(RANDOM);
      else useFoeTeam(RANDOM);
      render();
    },
  }, art);
}

function renderSetup() {
  const saved = savedTeams();
  const options = [
    ...saved.map((team) => [team.id, team.title || "Untitled team"]),
    [LADDER, "Top of the ladder"],
  ];

  const custom = state.tab === "custom";
  const why = whyNotPlayable(state.team) || (custom ? whyNotPlayable(state.foeSets) : "");
  return h("div", { class: `bd-play-setup${custom ? " is-custom" : ""}` },
    state.error ? h("p", { class: "bd-play-error" }, state.error) : null,
    h("div", { class: "bd-card bd-play-intro" },
      h("h2", {}, custom ? "Custom battle (Testing Phase)" : "Play the Solver (Testing Phase)"),
      h("p", {},
        custom
          ? "The same opponent, playing a team you choose. Pick one of your own teams for it, "
            + "change anything in it, and battle. Custom games are not rated and do not go on "
            + "the leaderboard."
          : "The same search that runs on the Solver page. It brings a real tournament team and "
            + "looks ten turns ahead."),
      // The team picker used to sit here. It belongs on the card that shows the team it picks,
      // beside the opponent's -- which has always had its own.
      h("div", { class: "bd-play-setup-row" },
        segmented([["Doubles", "Doubles"], ["Singles", "Singles"]], state.format, async (value) => {
          if (value === state.format) return;
          state.format = value;
          // The other format's usage file has not been read yet, and everything that builds a
          // team off the ladder reads it: without this the Singles board came up with no team at
          // all and a Battle button that would not light.
          await data.loadMeta(value);
          useTeam(state.teamId);
          // The opponent's side is built from the same usage file, so it is reloaded with ours
          // -- otherwise switching to Singles left the Custom tab holding a Doubles team.
          useFoeTeam(state.foeTeamId);
          render();
        }, { "aria-label": "Battle format" })),
      h("div", { class: "bd-play-sheet-row" },
        segmented([["open", "Open Team Sheet"], ["closed", "Closed Team Sheet"]], state.sheet, (value) => {
          if (value === state.sheet) return;
          state.sheet = value === "closed" ? "closed" : "open";
          try { localStorage.setItem(SHEET_KEY, state.sheet); } catch { /* private window */ }
          render();
        }, { "aria-label": "What the Solver is shown of your team" }),
        h("p", { class: "bd-play-note" }, state.sheet === "open"
          ? "You are shown each other's sets, the way the Solver page sees a team."
            + (custom ? "" : " The same game every time, so this is what the leaderboard rates.")
          : "The Solver is not shown your sets, and you are not shown its. It guesses yours from "
            + "the usage data and only learns a move by watching you use it, a harder opponent "
            + "to read, and a different game each time"
            + (custom ? "." : ", so these are not rated.")))),
    renderTeamCard(options, custom),
    custom ? renderFoeTeamCard(options) : null,
    h("div", { class: "bd-play-start" },
      h("button", {
        type: "button",
        class: "primary-button bd-play-go",
        disabled: Boolean(why) || undefined,
        onclick: () => deal(),
      }, why || (custom ? "Battle this team" : "Find a battle"))));
}

/**
 * The opponent's team on the Custom tab: which team it plays, and every slot of it open to be
 * changed. The slots are the same cards our own team uses, so a Pokemon is edited on both sides
 * in exactly the same way -- and editing one here changes only THIS copy, never the saved team
 * it was loaded from, which is why `useFoeTeam` copies the sets rather than referencing them.
 */
function renderFoeTeamCard(options) {
  return h("div", { class: "bd-card bd-play-team-card bd-play-foe-card" },
    h("div", { class: "bd-play-team-head" },
      h("h3", {}, "The Solver plays"),
      h("label", { class: "bd-play-team-select" },
        h("span", {}, "Their team"),
        h("span", { class: "bd-play-team-pick" },
          select(teamListFor(options, state.foeTeamId, state.foeTeamTitle), state.foeTeamId,
            (value) => { useFoeTeam(value); render(); }, { "aria-label": "The opponent's team" }),
          diceButton(1)))),
    state.foeSets.length
      ? h("div", { class: "bd-play-team-grid" }, state.foeSets.map((set, index) => renderFoeSlot(set, index)))
      : h("p", { class: "bd-play-note" }, "Pick a team for the opponent to play."),
    state.foeSets.length && state.foeSets.length < TEAM_SIZE
      ? h("div", { class: "bd-play-team-actions" },
        h("button", {
          type: "button", class: "ghost-button",
          onclick: async () => {
            const choice = await pickPokemon(data, { format: state.format, title: "Add to their team" });
            if (!choice) return;
            state.foeSets.push(setFromCommon(data.commonSet(state.format,
              choice.row ? choice.row.species : choice.species, choice.row ? choice.row.form : choice.form)));
            render();
          },
        }, `Add a Pokémon (${state.foeSets.length}/${TEAM_SIZE})`))
      : null);
}

function renderFoeSlot(set, index) {
  return h("div", { class: "bd-play-slot" },
    h("div", { class: "bd-play-slot-art" },
      sprite(data.sprite(set.species, set.form, set.item, { full: true }), "", 48, "bd-sprite")),
    h("div", { class: "bd-play-slot-body" },
      h("strong", {}, data.setName ? data.setName(set) : set.species),
      h("small", {}, [set.item || "No item", set.ability].filter(Boolean).join(" · ")),
      h("small", { class: "bd-play-slot-moves" }, (set.moves || []).filter(Boolean).join(", ") || "No moves")),
    h("div", { class: "bd-play-slot-tools" },
      h("button", {
        type: "button", class: "ghost-button bd-play-edit",
        onclick: async () => {
          const next = await editSet(data, set, { format: state.format, title: set.species, removeLabel: "Take off their team" });
          if (next === undefined) return;
          if (next === null) state.foeSets.splice(index, 1);
          else state.foeSets[index] = next;
          render();
        },
      }, "Edit")));
}

function renderTeamCard(options, custom) {
  return h("div", { class: "bd-card bd-play-team-card bd-play-own-card" },
    h("div", { class: "bd-play-team-head" },
      // The column's own name when the team has no title of its own. The preview screen and the
      // party row keep "Your team": there the Pokemon are on a board beside the opponent's and
      // "yours" is the distinction that matters, where here it is a column heading.
      h("h3", {}, "My Team"),
      h("label", { class: "bd-play-team-select" },
        h("span", {}, "Your team"),
        h("span", { class: "bd-play-team-pick" },
          select(teamListFor(options, state.teamId, state.teamName), state.teamId,
            (value) => { useTeam(value); render(); }, { "aria-label": "Your team" }),
          diceButton(0))),
      // The ladder rules do not apply to a custom battle and are not worth the room there; the
      // two cards sit side by side on that tab and are meant to read as a pair.
      custom ? null : h("p", { class: "bd-play-note" },
        `All six come to the battle. You choose the ${BRING[state.format]} you bring once you have `
        + "seen what you are up against."),
      // The rule is not guessable from the screen, and it is the one that decides whether a
      // rating is worth anything: a team is its CONTENTS, so changing a move is a new team on
      // the ladder with no record behind it.
      custom ? null : h("p", { class: "bd-play-note" },
        "On the ladder a team is what it is made of. Change a move, an item or a Pokémon and "
        + "it goes on as a new team, at the starting rating with no games behind it."),
      // SAID OUT LOUD, because a player who brings a trapper and watches it do nothing learns
      // the wrong thing about their team. This engine has no trapping of any kind -- Shadow
      // Tag, Arena Trap, Mean Look -- and a move that does nothing here is not a move that does
      // nothing in the game. Perish Song itself counts down and knocks out since 21 Dec 2026
      // (CHAMPIONS_RULES), but without trapping anything can switch out of its count. It
      // belongs on the setup screen rather than in the log, because by the time it matters the
      // turn has already been wasted.
      h("p", { class: "bd-play-note" },
        "Not modelled here: trapping. Shadow Tag, Arena Trap and Mean Look do nothing in this "
        + "game, so a Pokémon can always switch out of a Perish Song count, and a team built "
        + "around trapping will read worse here than it plays. Everything else the Team "
        + "Evaluation prices is priced the same way.")),
    state.team.length ? null : h("p", { class: "bd-play-note" }, "Pick a team to go on."),
    h("div", { class: "bd-play-team-grid" }, state.team.map((set, index) => renderTeamSlot(set, index))),
    h("div", { class: "bd-play-team-actions" },
      state.team.length < TEAM_SIZE
        ? h("button", {
          type: "button", class: "ghost-button",
          onclick: async () => {
            const choice = await pickPokemon(data, { format: state.format, title: "Add to your team" });
            if (!choice) return;
            const set = setFromCommon(data.commonSet(state.format,
              choice.row ? choice.row.species : choice.species, choice.row ? choice.row.form : choice.form));
            state.team.push(set);
            render();
          },
        }, `Add a Pokémon (${state.team.length}/${TEAM_SIZE})`)
        : null));
}

function renderTeamSlot(set, index) {
  return h("div", { class: "bd-play-slot" },
    h("div", { class: "bd-play-slot-art" },
      sprite(data.sprite(set.species, set.form, set.item, { full: true }), "", 48, "bd-sprite")),
    h("div", { class: "bd-play-slot-body" },
      h("strong", {}, data.setName ? data.setName(set) : set.species),
      h("small", {}, [set.item || "No item", set.ability].filter(Boolean).join(" · ")),
      h("small", { class: "bd-play-slot-moves" }, (set.moves || []).filter(Boolean).join(", ") || "No moves")),
    h("div", { class: "bd-play-slot-tools" },
      h("button", {
        type: "button", class: "ghost-button bd-play-edit",
        onclick: async () => {
          const next = await editSet(data, set, { format: state.format, title: set.species, removeLabel: "Take off the team" });
          if (next === undefined) return;
          if (next === null) state.team.splice(index, 1);
          else state.team[index] = next;
          state.bring = [];
          render();
        },
      }, "Edit")));
}

// --- the team preview -----------------------------------------------------------------------------

/** Deal both teams and go to the preview. */
async function deal() {
  const custom = state.tab === "custom";
  state.error = "";
  state.thinking = true;
  state.screen = "preview";
  state.bring = [];
  state.foe = [];
  state.previewId = "";
  // Captured HERE, not read at the end: the tab may change while a game is being played, and
  // what decides whether a game counts is the tab it was started from.
  state.customGame = custom;
  render();
  try {
    const answer = await ask("play", {
      action: "preview",
      format: state.format,
      // Only the Custom tab sends one. Without it the worker rolls a real tournament team.
      foe: custom ? state.foeSets.map((set) => makeSet(set)) : undefined,
      foeName: custom ? (state.foeTeamTitle || "Custom team") : undefined,
      // The sheet decides what comes back: under an open one the opponent's sets come with the
      // preview, because an open sheet is open both ways.
      sheet: state.sheet,
      settings: getState().settings || {},
      seed: (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0,
    });
    state.previewId = answer.previewId || "";
    state.foe = answer.foe || [];
    state.foeName = answer.foeName || "";
  } catch (error) {
    state.error = error.message || "The teams could not be dealt.";
    state.screen = "setup";
  }
  state.thinking = false;
  render();
}

/** Click one of yours to bring it, click it again to put it back. */
function toggleBring(index) {
  const at = state.bring.indexOf(index);
  if (at >= 0) state.bring.splice(at, 1);
  else if (state.bring.length < BRING[state.format]) state.bring.push(index);
  render();
}

/**
 * Custom only: leave the team preview and go back to the team.
 *
 * The DEAL is dropped with it -- the brought list, their six and the preview id the worker
 * remembers it by -- so pressing Battle again deals a fresh one rather than playing a preview
 * that was built for a team no longer on screen. That is the same reset moving between the Play
 * and Custom tabs does, for the same reason.
 */
function backToSetup() {
  state.screen = "setup";
  state.bring = [];
  state.foe = [];
  state.foeName = "";
  state.previewId = "";
  state.error = "";
  render();
}

function renderPreview() {
  if (state.thinking && !state.foe.length) {
    return h("div", { class: "bd-card" },
      h("div", { class: "bd-loading", role: "status" },
        h("span", { class: "bd-spinner", "aria-hidden": "true" }), "Dealing the teams…"));
  }
  const need = BRING[state.format];
  const lead = ACTIVE[state.format];
  const ready = state.bring.length === need;
  return h("div", { class: "bd-play-preview" },
    state.error ? h("p", { class: "bd-play-error" }, state.error) : null,
    h("div", { class: "bd-card bd-play-preview-head" },
      h("h2", {}, "Team preview"),
      h("p", { class: "bd-play-note" },
        `Choose the ${need} you bring, in order. The first ${lead} lead; the `
        + `${need - lead === 1 ? "last one waits" : `last ${need - lead} wait`} behind. `
        + "Click one again to put it back.")),
    h("div", { class: "bd-play-preview-grid" },
      h("div", { class: "bd-card bd-play-preview-side ours" },
        h("h3", {}, state.teamName || "Your team"),
        h("div", { class: "bd-play-preview-list" }, state.team.map((set, index) => renderPreviewPick(set, index)))),
      h("div", { class: "bd-card bd-play-preview-side theirs" },
        h("h3", {}, "The Solver"),
        h("div", { class: "bd-play-preview-list" }, state.foe.map((mon) => renderPreviewFoe(mon))))),
    h("div", { class: "bd-play-start" },
      // NO WAY BACK ON THE RATED TAB, on purpose: the teams are already dealt and the opponent
      // has been shown this one, so a team changed now would not be the team the game is played
      // with -- and that game goes on the leaderboard.
      //
      // CUSTOM IS THE EXCEPTION, and it is sound for the same reason the rest of that tab is: a
      // Custom game is an exhibition, it is not rated and it does not reach the board, so there
      // is nothing to cheat by going back. Read from `customGame` rather than `state.tab`,
      // because what matters is the tab this preview was DEALT from -- the same distinction
      // `deal` captures it for.
      state.customGame
        ? h("button", {
          type: "button", class: "ghost-button bd-play-back",
          onclick: () => backToSetup(),
        }, "Back")
        : null,
      h("button", {
        type: "button", class: "primary-button bd-play-go",
        disabled: !ready || undefined,
        onclick: () => startGame(),
      }, ready ? "Battle" : `Choose ${need - state.bring.length} more`),
      calculatorButton()));
}

/**
 * One of our six at team preview, laid out exactly as the opponent's six are.
 *
 * It used to be a name and a sprite with a small "i" beside it that opened the set in a dialog,
 * which made our column a list of labels against their column of sets -- different information,
 * different row heights, and the one thing you want while choosing who to bring (what each of
 * them actually does) hidden behind six clicks. The set is simply shown, the way theirs is.
 *
 * Still one button, because the card's job is to bring the Pokemon: everything inside it is
 * text, and a button inside a button is not something a browser will build.
 */
function renderPreviewPick(set, index) {
  const at = state.bring.indexOf(index);
  const picked = at >= 0;
  const leads = picked && at < ACTIVE[state.format];
  const name = data.setName ? data.setName(set) : set.species;
  const moves = (set.moves || []).filter(Boolean);
  return h("div", { class: "bd-play-preview-slot" },
    h("button", {
      type: "button",
      class: `bd-play-preview-mon pick sheet${picked ? " on" : ""}`,
      "aria-pressed": picked ? "true" : "false",
      title: `Bring ${name}`,
      onclick: () => toggleBring(index),
    },
    sprite(data.sprite(set.species, set.form, set.item, { full: true }), "", 44, "bd-sprite"),
    h("span", { class: "bd-play-preview-sheet" },
      h("span", { class: "bd-play-preview-name" }, set.item ? `${name} - ${set.item}` : name),
      set.ability ? h("small", {}, set.ability) : null,
      moves.length ? h("small", { class: "bd-play-preview-moves" }, moves.join(", ")) : null),
    picked
      ? h("span", { class: `bd-play-preview-order${leads ? " lead" : ""}` }, `${at + 1} · ${leads ? "Lead" : "Back"}`)
      : null));
}

/**
 * One of the opponent's six at team preview.
 *
 * Under an OPEN sheet the worker sends the set down with the preview, so it is laid out here the
 * way our own slots are and opens the same read-only overview. Under a CLOSED one nothing but
 * the species was ever sent, so the card is a plain label: there is nothing behind it to look at
 * yet, and a button that opens an empty panel is worse than no button.
 */
function renderPreviewFoe(mon) {
  const name = mon.name || mon.species;
  const known = Boolean(mon.moves || mon.item || mon.ability);
  if (!known) {
    return h("div", { class: "bd-play-preview-mon" },
      sprite(mon.sprite, "", 44, "bd-sprite"),
      h("span", { class: "bd-play-preview-name" }, name));
  }
  const moves = (mon.moves || []).filter(Boolean);
  return h("button", {
    type: "button",
    class: "bd-play-preview-mon sheet",
    title: `Look at ${name}`,
    onclick: () => showSet(data, mon, { format: state.format, title: name, subtitle: "From the open team sheet." }),
  },
  sprite(mon.sprite, "", 44, "bd-sprite"),
  h("span", { class: "bd-play-preview-sheet" },
    h("span", { class: "bd-play-preview-name" }, mon.item ? `${name} - ${mon.item}` : name),
    mon.ability ? h("small", {}, mon.ability) : null,
    moves.length ? h("small", { class: "bd-play-preview-moves" }, moves.join(", ")) : null));
}

/**
 * Both teams, handed to the Damage Calculator, and go there.
 *
 * THE OPPONENT'S SETS ARE ONLY SOMETIMES KNOWN. Under an open sheet they came down with the
 * preview and are used as they are. Under a closed one nothing was ever sent -- that is the
 * whole point of the mode, and the page could not reveal them if it wanted to -- so each of
 * their species is filled in with the MOST COMMON SET for it, which is the same guess the
 * opponent makes about us and the best answer available to anyone working the game out.
 *
 * Written through the calculator's own saved state, so it opens on the teams rather than on
 * whatever was last worked out there. The key and shape are the calculator's
 * (builder/calc-page.js STORAGE_KEY), and anything already saved is kept except the two sides.
 */
function openInCalculator() {
  const open = state.sheet === "open";
  const ours = (state.bring.length ? broughtSets() : state.team).map((set) => makeSet(set));
  const theirs = (state.foe || []).map((mon) => {
    const known = open && (mon.moves?.length || mon.item || mon.ability);
    if (known) {
      return makeSet({
        species: mon.species,
        form: mon.form || "",
        item: mon.item || "",
        ability: mon.ability || "",
        moves: (mon.moves || []).filter(Boolean),
        nature: mon.nature || "Serious",
        bonuses: mon.bonuses || [0, 0, 0, 0, 0, 0],
      });
    }
    return setFromCommon(data.commonSet(state.format, mon.species, mon.form || ""));
  });
  const side = (set) => ({
    set: JSON.parse(JSON.stringify(set)),
    hp: 100,
    stages: { attack_stage: 0, defense_stage: 0, sp_attack_stage: 0, sp_defense_stage: 0, speed_stage: 0 },
    status: "",
    gender: "Unspecified",
  });
  try {
    const saved = JSON.parse(localStorage.getItem("cbd.calc.v1") || "null") || {};
    const next = {
      ...saved,
      format: state.format,
      selectedSide: "",
      selectedIndex: -1,
      battle: {
        ours,
        theirs,
        ourName: state.teamName || "Your team",
        // The tournament library names its teams after the files they were read from, so a
        // heading would otherwise read "team401.txt".
        theirName: tidyTeamName(state.foeName || state.foeTeamTitle) || "The Solver",
      },
    };
    if (ours.length || theirs.length) {
      next.mons = {
        ...(saved.mons || {}),
        left: ours.length ? side(ours[0]) : saved.mons?.left,
        right: theirs.length ? side(theirs[0]) : saved.mons?.right,
      };
    }
    localStorage.setItem("cbd.calc.v1", JSON.stringify(next));
  } catch {
    // Storage is unavailable (a private window). The calculator still opens, on its own state.
  }
}

/** A team's name as a heading rather than as a filename. */
function tidyTeamName(name) {
  return String(name || "").replace(/\.(txt|json|csv)$/i, "").trim();
}

/**
 * The control that does it, in whichever toolbar it is asked for.
 *
 * A LINK, not a button calling `window.open`: a popup blocker eats the latter and nothing
 * happens, which looks exactly like a broken button. As a link the browser opens it the way the
 * person asked -- a new tab, or a middle click, or a long press -- and the game they are in the
 * middle of stays open behind it. The teams are written to the calculator's saved state on the
 * way out, before the browser follows the link.
 */
function calculatorButton() {
  return h("a", {
    class: "ghost-button bd-play-calc",
    href: "/damage-calculator/",
    target: "_blank",
    rel: "noopener",
    title: "Open the Damage Calculator with both teams loaded",
    onclick: () => { openInCalculator(); },
  }, "Damage Calculator");
}

/** The sets you brought, in the order you brought them. */
function broughtSets() {
  return state.bring.map((index) => makeSet(state.team[index]));
}

// --- the battle ---------------------------------------------------------------------------------

async function startGame() {
  if (!state.previewId) { await deal(); return; }
  state.error = "";
  state.thinking = true;
  state.screen = "battle";
  state.view = null;
  render();
  try {
    const answer = await ask("play", {
      action: "start",
      format: state.format,
      settings: getState().settings || {},
      previewId: state.previewId,
      sheet: state.sheet,
      team: broughtSets(),
      // The whole six, so the opponent chooses its own four against the team preview it was
      // shown rather than against the four you picked -- which it has no way of knowing.
      six: state.team,
    });
    if (answer.error) {
      // The deal has been forgotten -- a reload, or the tab left long enough to be evicted.
      // Dealing again is the only thing that can be done about it, so it happens rather than
      // being reported.
      state.previewId = "";
      state.thinking = false;
      await deal();
      return;
    }
    state.lastRating = null;
    state.gameId = answer.gameId;
    state.view = answer.view;
    state.options = answer.options;
    state.foeName = answer.foeName || state.foeName;
    // What is actually being played, as the GAME reports it -- not what the page asked for. An
    // old cached worker answers without it and really is playing the closed sheet.
    state.sheet = answer.sheet === "open" ? "open" : "closed";
    state.chosen = []; state.pivotInto = []; state.pivoting = null;
    state.mega = [];
    state.caption = "";
    revealed.clear();
    await musicForBattle(true);
    render();
    // The teams coming out is a turn like any other -- the opening record carries its own stream,
    // with a `send` for each lead and the entry Abilities that fire as they arrive -- so it is
    // played rather than appearing already finished.
    await playOut(state.view?.log?.[0]);
  } catch (error) {
    state.error = error.message || "The game could not start.";
    state.screen = "preview";
  }
  state.thinking = false;
  render();
}

/**
 * NOTHING TO CHOOSE, AND A TURN TO PLAY (CHAMPIONS_RULES): every Pokemon standing is recharging
 * after a Hyper Beam -- in Singles, the only one there is. The game asks nothing and plays the
 * turn, and so does this; `turnReady` would wait for a choice that cannot come.
 */
function playsItself() {
  if (!state.gameId || state.view?.over || state.view?.replacement) return false;
  const slots = state.options || [];
  return slots.length > 0 && slots.every((slot) => slot.empty) && slots.some((slot) => slot.recharge);
}

/** Every Pokemon that has something to choose has had it chosen, and nothing is half-chosen. */
function turnReady() {
  // A finished game has no next turn. `renderControls` shows the result instead of the choices,
  // so these should not be reachable -- but a click that was already in flight, or a stale
  // `state.options` left over from the last turn, must not start one.
  if (state.view?.over) return false;
  const slots = state.options.filter((slot) => !slot.empty);
  return slots.length > 0 && !state.targeting && !state.pivoting && slots.every((slot) => state.chosen[slot.position]);
}

/**
 * Called after every choice. A turn starts the moment it CAN start.
 *
 * There is no button between choosing and playing: the last click of a turn is the one that plays
 * it. That is what makes a game feel like a game rather than a form, and it is why Clear is worth
 * having -- it is the only way back, so it stays on screen the whole time.
 */
function afterChoice() {
  if (state.view?.over) return;
  render();
  if (turnReady()) sendTurn();
}

/**
 * Tell the worker who comes in, and take the board it answers with.
 *
 * Deliberately NOT `sendTurn`: the turn is already resolved and played out on screen, so there
 * is nothing to animate and nothing for the Solver to think about -- only a seat to fill. The
 * worker answers `replaced: false` when the tag was not one of the choices, and then the same
 * question is simply drawn again rather than the turn being lost.
 */
async function sendReplacement(tag) {
  if (state.thinking || state.animating || !state.gameId || state.view?.over) return;
  state.thinking = true;
  render();
  let answer;
  try {
    answer = await ask("play", {
      action: "replace",
      format: state.format,
      settings: getState().settings || {},
      gameId: state.gameId,
      tag,
    });
  } catch (error) {
    state.error = error.message || "That Pokemon could not be brought in.";
    state.thinking = false;
    render();
    return;
  }
  state.thinking = false;
  if (answer.error) {
    state.error = answer.error;
    state.screen = "setup";
    state.gameId = "";
    state.view = null;
    state.options = [];
    render();
    return;
  }
  // THE ARRIVALS PLAY OUT FIRST, on the board still on screen, exactly as a turn does: the
  // Pokemon you picked comes out, the opponent's replacement with it, and whatever their entry
  // Abilities do. Only then is the new board committed.
  if (answer.record?.stream?.length) await playOut(answer.record);
  state.view = answer.view;
  state.options = answer.options || [];
  state.chosen = []; state.pivotInto = []; state.pivoting = null;
  state.mega = [];
  state.targeting = null;
  state.caption = "";
  if (answer.view.over) await musicForBattle(false);
  render();
  if (answer.view.over) finishGame(resultOf(answer.view.over));
  const log = document.querySelector(".bd-play-log");
  if (log) log.scrollTop = log.scrollHeight;
  if (playsItself()) await sendTurn();
}

async function sendTurn() {
  if (state.thinking || state.animating || !state.gameId || state.view?.over) return;
  state.thinking = true;
  render();
  let answer;
  try {
    answer = await ask("play", {
      action: "turn",
      format: state.format,
      settings: getState().settings || {},
      gameId: state.gameId,
      chosen: state.chosen,
      // Who comes in after a pivot move, by seat (CHAMPIONS_RULES).
      pivotInto: state.pivotInto || [],
    });
  } catch (error) {
    state.error = error.message || "The turn could not be played.";
    state.thinking = false;
    render();
    return;
  }
  state.thinking = false;
  if (answer.error) {
    // The worker answers with an error only when the game it was asked about is gone -- a
    // reload, or the tab having been left long enough for the game to be evicted. Staying on a
    // board that cannot be played leaves the person clicking at nothing, so the error goes
    // where it can be acted on.
    state.error = answer.error;
    state.screen = "setup";
    state.gameId = "";
    state.view = null;
    state.options = [];
    render();
    return;
  }
  // Played out on the board that is still on screen -- the one from before the turn -- and only
  // then is the worker's board committed. See builder/play-anim.js.
  await playOut(answer.record);
  state.view = answer.view;
  state.options = answer.options || [];
  state.chosen = []; state.pivotInto = []; state.pivoting = null;
  state.mega = [];
  state.targeting = null;
  state.caption = "";
  if (answer.view.over) await musicForBattle(false);
  render();
  if (answer.view.over) finishGame(resultOf(answer.view.over));
  const log = document.querySelector(".bd-play-log");
  if (log) log.scrollTop = log.scrollHeight;
  if (playsItself()) await sendTurn();
}

/** Walk the turn's steps in front of the person. */
async function playOut(record) {
  // The game sends a real stream. `streamFromRecord` is the floor under it: it rebuilds a
  // playable sequence out of the four buckets the record has always carried, so a turn still
  // plays out in order if the stream is ever missing rather than appearing all at once.
  const steps = record?.stream?.length ? record.stream : streamFromRecord(record, tagByName);
  if (!steps.length) return;
  state.animating = true;
  state.caption = "";
  render();
  // The stylesheet scales its own durations by this, so the two cannot disagree.
  try { document.documentElement.style.setProperty("--beat-scale", String(state.pace)); } catch { /* no DOM */ }
  turnPlayer = createTurnPlayer({
    pace: state.pace,
    monEl: (side, tag) => (tag === null || tag === undefined
      ? null
      : document.querySelector(`.bd-play-mon[data-side="${side}"][data-tag="${tag}"]`)),
    monInfo: (side, tag) => {
      const mon = monAt(side, tag);
      if (!mon) return null;
      return {
        tag,
        name: mon.name || mon.species,
        // The board the worker just sent, which is where the turn LEFT it -- the one coming in
        // may already have taken Stealth Rock or a hit in the same turn it arrived.
        hp: mon.hp,
        sprite: data.sprite(mon.species, mon.form, mon.item, { full: true }),
      };
    },
    freeSeat: (side) => document.querySelector(`.bd-play-mon[data-side="${side}"].down`)
      || document.querySelector(`.bd-play-mon[data-side="${side}"].empty`),
    // Where a side stands, so a spread move -- which names nobody -- can still be aimed at it.
    sideBox: (side) => {
      const row = document.querySelector(`.bd-play-actives.${side === 0 ? "ours" : "theirs"}`);
      return row ? row.getBoundingClientRect() : null;
    },
    nameOf: (side, tag) => nameFor(state.view, side, tag),
    // A sprite for a form the board on screen does not know about yet -- the Mega a Pokemon is
    // becoming in the middle of this turn. No item: `data.sprite` runs a Mega Stone holder
    // through `battleForm` and would draw the Mega before it had evolved.
    spriteFor: (species, form) => data.sprite(species, form, "", { full: true }),
    caption: (text, side) => {
      state.caption = text;
      state.captionSide = side ?? null;
      const node = document.querySelector(".bd-play-caption");
      if (node) {
        node.textContent = text;
        node.className = `bd-play-caption showing${side === 0 ? " ours" : side === 1 ? " theirs" : ""}`;
      }
    },
  });
  try {
    await turnPlayer.play(steps);
  } finally {
    turnPlayer = null;
    state.animating = false;
  }
}

/** One Pokemon of the board the worker last sent, by the tag that follows it all game. */
function monAt(side, tag) {
  if (tag === null || tag === undefined) return null;
  return (state.view?.sides?.[side] || []).find((entry) => entry.tag === tag) || null;
}

/**
 * Everything known about one Pokemon, laid out the way the Team Builder lays a set out.
 *
 * KNOWN is the operative word. Ours is open to us -- it is our team. Theirs is only what the
 * game has actually shown: the moves it has used, the item and the Ability if it has given
 * either away. A closed sheet that filled this in from the real set would hand over exactly the
 * thing the closed sheet exists to withhold.
 */
function showMon(view, side, tag) {
  const mon = monByTag(view, side, tag);
  if (!mon) return;
  // Under an OPEN team sheet both sheets are open, so the opponent's panel is as full as our
  // own. Under a closed one only what it has shown us, which is the whole point of that mode.
  const known = side === 0 || state.sheet === "open";
  const row = (label, value) => h("div", { class: "bd-play-info-row" },
    h("span", { class: "bd-play-info-key" }, label),
    h("span", { class: "bd-play-info-value" }, value));
  // A FUNCTION, NOT A NODE. One element cannot be in three rows: appending it to the second
  // MOVES it out of the first, which left the Item row blank instead of "not shown yet".
  const unknown = () => h("span", { class: "bd-play-info-unknown" }, "not shown yet");
  const stages = [["atk", "Attack"], ["spa", "Sp. Atk"], ["spe", "Speed"], ["def", "Defense"], ["spd", "Sp. Def"]]
    .map(([key, name]) => (mon[key] ? `${name} ${mon[key] > 0 ? "+" : ""}${mon[key]}` : ""))
    .filter(Boolean);
  // Ours is read straight off the sheet. Theirs is read off what the game has SHOWN us -- the
  // moves they have used, an item they have spent, an Ability that has done something -- which
  // is the same information they are getting about us, and the honest answer to "all known info".
  const seen = mon.revealed || { moves: [], item: "", ability: "" };
  const item = known ? mon.item : seen.item;
  const ability = known ? mon.ability : seen.ability;
  const moves = (known ? mon.moves || [] : seen.moves || []).filter(Boolean);
  const dialog = openDialog({
    title: mon.name || mon.species,
    body: h("div", { class: "bd-play-info" },
      h("div", { class: "bd-play-info-head" },
        sprite(data.sprite(mon.species, mon.form, "", { full: true }), "", 72, "bd-sprite bd-sprite-lg"),
        h("div", {},
          h("strong", {}, mon.name || mon.species),
          h("div", { class: "bd-play-note" },
            `${mon.out ? "Fainted" : `${mon.hp}% left`}${mon.status ? ` · ${mon.status}` : ""}`),
          stages.length ? h("div", { class: "bd-play-note" }, stages.join(" · ")) : null)),
      row("Item", item || (known ? "No item" : unknown())),
      row("Ability", ability || (known ? "—" : unknown())),
      // Only on an open sheet: a Nature and a Stat spread are never "revealed" by watching.
      known && mon.nature ? row("Nature", mon.nature) : null,
      known && mon.spread ? row("Stat Points", String(mon.spread).replace(/^Current:\s*/, "")) : null,
      // THE BARS, which this panel never had: the Stat Points row above says what was put in
      // and nothing said what came out, so "all known info" stopped short of the six numbers
      // the whole battle is decided by. Read for whatever is standing there, so a Mega shows the
      // Mega's. The stage line in the head above is what moved during the game; these are the
      // sheet, which is the thing a Speed tie or a damage roll is actually checked against.
      known && mon.stats ? statBars(mon) : null,
      row("Moves", moves.length
        ? h("div", { class: "bd-play-info-moves" }, moves.map((move) => h("span", { class: "bd-play-info-move" }, move)))
        : (known ? "—" : unknown())),
      // Only once SOMETHING is known: with nothing shown the Moves row already says so, and
      // both lines together read as two different facts about the same empty list.
      known || moves.length === 0 || moves.length >= 4 ? null
        : row("", h("span", { class: "bd-play-info-unknown" },
          `${4 - moves.length} more not shown yet`)),
      known ? null : h("p", { class: "bd-play-note" },
        "Only what this Pokémon has shown you. It learns about yours the same way.")),
    actions: [h("button", { class: "primary-button", type: "button", onclick: () => dialog.close() }, "Close")],
    wide: true,
  });
}

/**
 * The six stats as bars, the way the Team Builder's team slot draws them.
 *
 * Deliberately the same `.bd-mini-stat` row -- name, what was put in, what came out, bar -- so
 * that a Pokemon looked at mid-battle reads exactly like the same Pokemon in the builder, down
 * to the colour thresholds and the two scales (HP runs higher than the rest, so it gets its own
 * denominator or every HP bar would look maxed).
 *
 * Its own wrapper class rather than `.bd-slot-stats`, which builder.css hides outright below
 * 620px -- fine for a card in a grid, wrong for the one panel on a phone that says what this
 * Pokemon is.
 */
function statBars(mon) {
  const [up, down] = data.natures[mon.nature] || ["", ""];
  const keys = ["hp", "attack", "defense", "sp_attack", "sp_defense", "speed"];
  const names = ["HP", "ATK", "DEF", "SPA", "SPD", "SPE"];
  return h("div", { class: "bd-play-info-stats", "aria-label": "Stats" }, keys.map((key, i) => {
    const value = Number(mon.stats?.[key]) || 0;
    const color = value >= 180 ? "var(--stat-great)" : value >= 140 ? "var(--stat-good)"
      : value >= 100 ? "var(--stat-mid)" : "var(--stat-bad)";
    const mark = names[i] === String(up).toUpperCase() ? "up"
      : names[i] === String(down).toUpperCase() ? "down" : "";
    const put = Number(mon.bonuses?.[i]) || 0;
    return h("span", { class: `bd-mini-stat ${mark}` },
      h("span", { class: "bd-mini-stat-name" }, names[i]),
      h("span", { class: "bd-mini-stat-put" }, put ? `+${put}` : ""),
      h("span", {}, String(value)),
      h("i", { style: { width: `${Math.min(100, (value / (key === "hp" ? 260 : 230)) * 100)}%`, background: color } }));
  }));
}

/** The tag standing in the way of a name, for the fallback stream. */
function tagByName(side, name) {
  const mon = (state.view?.sides?.[side] || []).find((entry) => (entry.name || entry.species) === name
    || entry.species === name);
  return mon ? mon.tag : null;
}

/**
 * Write one finished game down, however it finished.
 *
 * Resigning and playing it out go through here together on purpose. They used to be written
 * separately and the resignation left the team off, which gave it a DIFFERENT ladder entry --
 * the empty team -- so a resigned game rated a team nobody had ever brought.
 */
function finishGame(result, { resigned = false } = {}) {
  // A Custom game is an exhibition. It is not rated, it does not go on the leaderboard, and it
  // does not go into the local record either -- a practice game against a team of your own
  // choosing would otherwise move the win rate shown beside the tabs, which is the record of
  // games against real tournament teams.
  if (state.customGame) {
    state.lastRating = null;
    return;
  }
  const { reported } = recordGame({
    format: state.format,
    result,
    turns: state.view?.turn || 0,
    teamName: state.teamName,
    foeName: state.foeName,
    resigned,
    // Only an open sheet is rated; `report` in play-record.js refuses anything else.
    sheet: state.sheet,
    // The game's OWN id, so the ladder can tell a retry from a replay. Without one the server
    // mints a fresh id per request and the same finished game, sent twice, counts twice.
    clientGameId: state.gameId || "",
    // The team that was SUBMITTED -- all six -- which is what the ladder rates. Its contents
    // are its identity, so changing one move is a new entry with its own record rather than a
    // continued one. Only what identifies it travels: no stat points, no nicknames.
    //
    // All six, and SORTED, because the four brought are chosen per game and in click order: a
    // team rated on those would get a different ladder entry -- at the starting rating, with no
    // games behind it -- every time the player led with the other two, or merely picked the same
    // four in a different order.
    team: state.team
      .map((set) => ({
        species: set.species, form: set.form, item: set.item,
        ability: set.ability, nature: set.nature, moves: [...(set.moves || [])].sort(),
      }))
      .sort((a, b) => `${a.species}|${a.form}`.localeCompare(`${b.species}|${b.form}`)),
    lookahead: 10,
    log: state.view?.log || [],
  });
  // The result screen is already up by the time the ladder answers, so the rating is written in
  // when it arrives rather than the screen waiting for it.
  reported.then((answer) => {
    if (!answer) return;
    state.lastRating = answer;
    render();
  }).catch(() => {});
}

/** Which of the three words a finished game is, from the player's side. */
const resultOf = (over) => (over.winner === 0 ? "win" : over.winner === 1 ? "loss" : "draw");

function renderBattle() {
  const view = state.view;
  if (!view) {
    return h("div", { class: "bd-card" },
      h("div", { class: "bd-loading", role: "status" }, h("span", { class: "bd-spinner", "aria-hidden": "true" }), "Sending them out…"));
  }
  return h("div", { class: "bd-play-battle" },
    h("div", { class: "bd-play-field-wrap" }, renderStage(view), renderControls(view)),
    renderLog(view));
}

/**
 * The field, with a party row on each side of it.
 *
 * Theirs sits ABOVE the field and to the RIGHT, ours BELOW it and to the LEFT, which is the
 * diagonal the game itself uses: the two rows read as the two sides of the table rather than as
 * one list of twelve. All six are shown on each side, the two left out of the battle dimmed --
 * you saw their six at preview, and which two they held back is worth remembering.
 */
function renderStage(view) {
  // Whatever is standing has been seen, and stays seen.
  for (const tag of view.standing[1] || []) if (tag !== null && tag !== undefined) revealed.add(tag);
  const conditions = conditionsOf(view);
  return h("div", {
    class: `bd-play-stage${state.animating ? " playing" : ""}`,
    // A turn being played out is a thing somebody may have seen enough of.
    onclick: state.animating ? () => turnPlayer?.skip() : undefined,
    title: state.animating ? "Click to skip to the end of the turn" : undefined,
  },
  h("div", { class: "bd-play-party-row theirs" },
    h("span", { class: "bd-play-side-name" }, "The Solver"),
    h("div", { class: "bd-play-party" }, partyOf(view, 1))),
  h("div", { class: `bd-play-field${fieldTint(view)}` },
    // Nothing stands between the two sides. The turn and the conditions share the line above the
    // field, and the message has a row of its own below our Pokemon -- so the two teams face
    // each other across an empty board, which is the whole point of a battlefield.
    h("div", { class: "bd-play-weather" },
      h("span", { class: "bd-play-turn" }, view.turn ? `Turn ${view.turn}` : "The teams come out"),
      // Just the field. Which sheet is being played is a setup choice and is said there; on the
      // battlefield it is noise above the Pokemon. A closed sheet still says so, because that
      // one changes whether the game counts.
      //
      // ONE CHIP PER CONDITION, each carrying how long it has left. Nine of them can be up at
      // once and a single run of text ran them together; the chips also let the weather and the
      // terrain be coloured the same way the field behind them is tinted.
      h("span", { class: "bd-play-conditions" },
        conditions.length
          ? conditions.map((cond) => h("span", { class: `bd-play-cond ${cond.cls}` }, cond.label))
          : h("span", { class: "bd-play-cond" }, "Clear")),
      state.customGame
        ? h("span", { class: "bd-play-unrated" }, "Custom · unrated")
        : state.sheet === "open"
          ? null
          : h("span", { class: "bd-play-unrated" }, "Closed sheet · unrated")),
    h("div", { class: "bd-play-actives theirs" }, activesOf(view, 1)),
    h("div", { class: "bd-play-actives ours" }, activesOf(view, 0)),
    // BELOW our Pokemon, not between the two sides. Sitting in the middle it split the field in
    // half and pushed the two teams apart; the game it is modelled on puts the message under
    // your own side, where it is read without looking away from what just happened. It keeps its
    // own row so it can never overlap a Pokemon.
    h("div", {
      class: `bd-play-caption${state.caption ? " showing" : ""}${state.captionSide === 0 ? " ours" : state.captionSide === 1 ? " theirs" : ""}`,
      role: "status",
    }, state.caption)),
  h("div", { class: "bd-play-party-row ours" },
    h("div", { class: "bd-play-party" }, partyOf(view, 0)),
    h("span", { class: "bd-play-side-name" }, state.teamName || "Your team")));
}

/**
 * HOW LONG IT HAS LEFT, in words.
 *
 * "Sand" and "Sand, 3 more turns" are two different positions and the banner used to say the
 * same thing for both. Weather and terrain were left bare because the engine had no count for
 * them -- it does now (TOURNAMENT_FIELD_TURNS: five turns, eight behind a rock or a Terrain
 * Extender), and 0 still means "no timer" rather than "ends this turn", which is a pinned field
 * or a game played with the rule off. Those get no number instead of a wrong one.
 */
const turnsLeft = (turns) => (turns > 0 ? `, ${turns} more turn${turns === 1 ? "" : "s"}` : "");

/** The class the field itself is tinted by, so the weather is visible without reading a word. */
const FIELD_TINT = {
  Sun: "w-sun", Rain: "w-rain", Sand: "w-sand", Snow: "w-snow", "Strong Winds": "w-winds",
  Electric: "t-electric", Grassy: "t-grassy", Psychic: "t-psychic", Misty: "t-misty",
};

/**
 * Every condition on the board, as one chip each.
 *
 * Chips rather than one run of text, because this line can hold nine things at once -- two
 * weathers' worth of counts, a Trick Room, two Tailwinds, three screens a side and four hazards
 * a side -- and a single sentence of them is unreadable. `cls` is what colours the chip, and it
 * is the same token the field is tinted with, so the Sand on the field and the "Sand" on the
 * line are plainly the same fact.
 */
function conditionsOf(view) {
  const out = [];
  // The field arrives already said in words. The page used to translate it from indices with a
  // copy of the engine's lists, and that copy had Psychic and Misty the other way round.
  const weather = String(view.field.weather || "None");
  const terrain = String(view.field.terrain || "None");
  if (weather !== "None") {
    out.push({ cls: `field ${FIELD_TINT[weather] || ""}`, label: `${weather}${turnsLeft(view.field.weatherTurns)}` });
  }
  if (terrain !== "None") {
    out.push({ cls: `field ${FIELD_TINT[terrain] || ""}`, label: `${terrain} Terrain${turnsLeft(view.field.terrainTurns)}` });
  }
  if (view.field.trickRoom) out.push({ cls: "room", label: `Trick Room${turnsLeft(view.field.trickRoomTurns)}` });
  const tw = view.field.tailwindTurns || [0, 0];
  if (view.field.tailwind[0]) out.push({ cls: "ours", label: `Your Tailwind${turnsLeft(tw[0])}` });
  if (view.field.tailwind[1]) out.push({ cls: "theirs", label: `Opposing Tailwind${turnsLeft(tw[1])}` });
  // THE SCREENS. They could not be set at all until the board learnt to carry them, so there
  // was nothing to draw; now a Reflect halves every physical move into the side it is on and
  // the person playing has to be able to see whose it is and how long it has left.
  const sc = view.field.screenTurns || [{}, {}];
  for (const [key, label] of [["reflect", "Reflect"], ["lightScreen", "Light Screen"],
    ["auroraVeil", "Aurora Veil"]]) {
    for (const side of [0, 1]) {
      if (!(view.field[key] || [])[side]) continue;
      out.push({
        cls: side === 0 ? "ours" : "theirs",
        label: `${side === 0 ? "Your" : "Opposing"} ${label}${turnsLeft((sc[side] || {})[key])}`,
      });
    }
  }
  // ...AND THE HAZARDS, which the view has carried all along and the banner never said. A player
  // who cannot see a Stealth Rock switches into it, and this page's whole job is to let them see
  // the board they are playing.
  for (const side of [0, 1]) {
    const hz = (view.field.hazards || [])[side] || {};
    const whose = side === 0 ? "Your side" : "Their side";
    const cls = side === 0 ? "hazard ours" : "hazard theirs";
    if (hz.stealthRock) out.push({ cls, label: `${whose}: Stealth Rock` });
    if (hz.spikes) out.push({ cls, label: `${whose}: Spikes${hz.spikes > 1 ? ` x${hz.spikes}` : ""}` });
    if (hz.toxicSpikes) out.push({ cls, label: `${whose}: Toxic Spikes${hz.toxicSpikes > 1 ? ` x${hz.toxicSpikes}` : ""}` });
    if (hz.stickyWeb) out.push({ cls, label: `${whose}: Sticky Web` });
  }
  return out;
}

/**
 * The field's own tint: the weather over it and the terrain under it.
 *
 * Two classes rather than one, because both can be up at once and they are drawn as two layers
 * -- the weather washing down from the top of the board, the terrain glowing up from under the
 * Pokemon, which is where each of them is in the game. A player should be able to glance at the
 * board and know it is raining without reading the line above it.
 */
function fieldTint(view) {
  const out = [];
  const weather = FIELD_TINT[String(view.field.weather || "None")];
  const terrain = FIELD_TINT[String(view.field.terrain || "None")];
  if (weather) out.push(weather);
  if (terrain) out.push(terrain);
  return out.length ? ` ${out.join(" ")}` : "";
}

/**
 * All six of a side, as small sprites.
 *
 * Four of the six are in the battle and carry their health; the other two were left at preview
 * and are dimmed. Ours are matched by the order they were brought in, theirs by species, because
 * the species clause means a species names exactly one Pokemon on a team.
 */
function partyOf(view, side) {
  const inPlay = view.sides[side] || [];
  // Named by the BASE form, like the sprite beside it: a Garchomp holding its stone is a
  // Garchomp until it Mega Evolves, and `setName` would call it "Garchomp-Mega-Z" from the
  // first turn. Once it is on the board the battler's own name is used instead, which becomes
  // the Mega's the moment it evolves.
  const whole = side === 0
    ? state.team.map((set) => ({ species: set.species, form: set.form, name: set.form || set.species }))
    : state.foe.map((mon) => ({ species: mon.species, form: mon.form, name: mon.name || mon.species }));
  // Paired on SPECIES, not on species-and-form: a team cannot hold two of one species, and a
  // Mega Evolution changes the form -- which used to break the pairing and draw the Pokemon
  // standing in the middle of the field as "not brought".
  //
  // A LIST per species, consumed as it is matched, so a board that somehow holds two of one
  // never hands the same battler to both tiles.
  const playing = new Map();
  for (const mon of inPlay) {
    const at = compactName(mon.species);
    if (!playing.has(at)) playing.set(at, []);
    playing.get(at).push(mon);
  }
  const rows = whole.length ? whole : inPlay;
  return rows.map((entry) => {
    const queue = playing.get(compactName(entry.species));
    const found = queue && queue.length ? queue.shift() : null;
    const standing = found ? view.standing[side].includes(found.tag) : false;
    // THE OPPONENT'S BENCH IS NOT YOURS TO SEE. You are shown their six at team preview and not
    // which four they brought, so a Pokemon of theirs stays grey until it has actually stood on
    // the field. Ours are all known, because they are ours.
    const known = side === 0 || standing || revealed.has(found?.tag);
    const mon = known ? found : null;
    // Drawn as it IS: the live form once it is on the board, so a Mega shows as its Mega, and
    // never with the item -- `data.sprite` upgrades a stone holder to its Mega before it has
    // evolved.
    const species = mon ? mon.species : entry.species;
    const form = mon ? mon.form : entry.form;
    const name = mon ? (mon.name || mon.species) : entry.name;
    const label = mon
      ? `${name}${mon.out ? ", fainted" : `, ${mon.hp}%`}${standing ? ", on the field" : ""}`
      : `${entry.name}${side === 0 ? ", not brought" : ", not seen yet"}`;
    return h("button", {
      type: "button",
      class: `bd-play-pip${!mon ? " benched" : ""}${mon?.out ? " down" : ""}${standing ? " standing" : ""}`,
      title: mon ? `${label}, click to look` : label,
      "aria-label": label,
      // DISABLED WHILE THE TURN PLAYS, like the tiles above. Every pip sits inside
      // `.bd-play-stage`, whose click skips the rest of the animation, so an enabled pip both
      // threw the turn away and opened a card -- and the card was built from the board as it was
      // BEFORE the turn, because that is what is still on screen while it plays.
      disabled: !mon || state.animating ? true : undefined,
      // `state.view`, not the view this render closed over: by the time anyone clicks, the turn
      // may have finished and moved on.
      onclick: mon ? () => showMon(state.view, side, mon.tag) : undefined,
    }, sprite(data.sprite(species, form, ""), "", 26));
  });
}

/** One Pokemon of a side, BY TAG. The list is not in tag order -- a switch swaps two of it. */
function monByTag(view, side, tag) {
  if (tag === null || tag === undefined) return null;
  return (view.sides[side] || []).find((mon) => mon.tag === tag) || null;
}

function activesOf(view, side) {
  return view.standing[side].map((tag, position) => {
    const mon = monByTag(view, side, tag);
    if (!mon) return h("div", { class: "bd-play-mon empty" }, "Empty");
    return renderMon(mon, side, position);
  });
}

function renderMon(mon, side, position) {
  const bar = Math.max(0, Math.min(100, mon.hp));
  const chips = [];
  if (mon.status) chips.push(mon.status);
  // Its own chip, because a confusion is not a major status and can sit beside one.
  if ((mon.confused || 0) > 0) chips.push("Confused");
  // V573: inside Dondozo's mouth (Commander). It cannot be hit and does not act, and the slot
  // offers nothing to choose -- this chip is the one place that says why.
  if (mon.commanding) chips.push("In Dondozo's mouth");
  // The turn after a Hyper Beam (CHAMPIONS_RULES): its slot offers nothing, and this says why.
  if (mon.mustRecharge) chips.push("Must recharge");
  if (mon.throatChop) chips.push("Throat Chop");
  // Sp. Def was the one stage the tile never showed, although the row has carried it since
  // TOURNAMENT_EFFECTS and `monView` passes it on: an Acid Spray or a Calm Mind moved a stat
  // and the screen said nothing. The detail panel has listed all five all along (`stages`
  // above), so the tile was the only place disagreeing with it.
  for (const [key, label] of [["atk", "Atk"], ["spa", "SpA"], ["spe", "Spe"], ["def", "Def"], ["spd", "SpD"]]) {
    const stage = Number(mon[key]) || 0;
    if (stage) chips.push(`${label} ${stage > 0 ? "+" : ""}${stage}`);
  }
  const targeting = state.targeting;
  // A foe, or -- for After You, Quash and Instruct (CHAMPIONS_RULES) -- the partner beside it.
  const canTarget = Boolean(targeting) && !state.animating && !mon.out
    && (side === 1 ? targeting.targets.includes(position) : (targeting.allies || []).includes(position));
  return h("button", {
    type: "button",
    // The animation finds a Pokemon by these two: the side it is on and its tag, which stays the
    // same for the whole game however often it switches in and out.
    "data-side": String(side),
    "data-tag": String(mon.tag),
    class: `bd-play-mon${mon.out ? " down" : ""} active${canTarget ? " targetable" : ""}`,
    disabled: state.animating && !canTarget ? true : undefined,
    onclick: canTarget ? () => chooseTarget(position, side) : () => showMon(state.view, side, mon.tag),
    title: canTarget ? undefined : `Look at ${mon.name || mon.species}`,
  },
  // No item: `data.sprite` runs it through `battleForm`, which draws a Mega Stone holder as its
  // Mega before it has evolved. The form is already the Mega's once it has.
  sprite(data.sprite(mon.species, mon.form, "", { full: true }), "", 64, "bd-sprite bd-sprite-lg"),
  h("span", { class: "bd-play-mon-name" }, mon.name || mon.species),
  h("span", { class: "bd-play-hp" },
    h("i", { class: `bd-play-hp-fill${bar <= 20 ? " low" : bar <= 50 ? " mid" : ""}`, style: { width: `${bar}%` } })),
  h("span", { class: "bd-play-hp-text" }, mon.out ? "fainted" : `${bar}%`),
  h("span", { class: "bd-play-chips" }, chips.join(" · ")),
  // Where the turn's effects are drawn: the screen Protect puts up, the burst of a hit, the
  // streak of a miss. Empty until something happens to this Pokemon. See builder/play-anim.js.
  h("span", { class: "bd-play-fx", "aria-hidden": "true" }));
}

// --- choosing a turn -------------------------------------------------------------------------------

function chooseTarget(position, side = 1) {
  const { slot, action } = state.targeting;
  // On our own side the seat is the action's `partner`, as for a Helping Hand.
  const pick = state.options[slot].actions.find((a) => a.move === action.move
    && a.mega === action.mega && a.kind === action.kind
    && (side === 1 ? a.target === position : a.target < 0 && a.partner === position));
  state.targeting = null;
  if (pick) state.chosen[slot] = pick.id;
  if (pick && askPivot(slot, pick)) return;
  afterChoice();
}

/**
 * WHO COMES IN AFTER A PIVOT MOVE (CHAMPIONS_RULES). In a played turn the user of a U-turn or a
 * Parting Shot leaves the moment the move is done, so who replaces it is asked when the move is
 * picked rather than after the turn. Only when there is a real choice: with one Pokemon on the
 * bench it simply comes in. True when the question is now on screen.
 */
function askPivot(slot, action) {
  if (state.pivotInto) state.pivotInto[slot] = undefined;
  if (!action?.pivot) return false;
  const bench = (state.view?.bench || []).filter((choice) => choice.hp > 0);
  if (bench.length < 2) return false;
  state.pivoting = { slot, move: action.move, choices: bench };
  render();
  return true;
}

function choosePivot(tag) {
  if (!state.pivoting) return;
  state.pivotInto ||= [];
  state.pivotInto[state.pivoting.slot] = tag;
  state.pivoting = null;
  afterChoice();
}

/**
 * Who comes in next, when one of ours is down and there is a choice.
 *
 * `refill` used to take the next one off the bench, so the order a team was typed in decided
 * it. The turn is already resolved and waiting: until a choice is sent, a seat is empty and
 * the worker offers no actions.
 */
function renderReplacement(view) {
  const choices = view.replacement?.choices || [];
  return h("div", { class: "bd-play-controls" },
    h("p", { class: "bd-play-note targeting" },
      choices.length > 1 ? "Choose who comes in next." : "Bringing in your last Pokemon."),
    h("div", { class: "bd-play-slots" }, choices.map((choice) => h("button", {
      type: "button",
      class: "ghost-button bd-play-replacement",
      onclick: () => sendReplacement(choice.tag),
    }, `${choice.name} · ${choice.hp}%`))));
}

function renderControls(view) {
  if (view.over) return renderResult(view);
  // Before `animating`: the turn has played out and the only thing left is the choice.
  if (view.replacement && !state.animating) return renderReplacement(view);
  if (state.animating) {
    return h("div", { class: "bd-play-controls" },
      h("p", { class: "bd-play-note" }, "Playing out the turn… click the field to skip."));
  }
  if (state.thinking) {
    return h("div", { class: "bd-play-controls" },
      h("div", { class: "bd-loading", role: "status" },
        h("span", { class: "bd-spinner", "aria-hidden": "true" }),
        "The Solver is thinking…"));
  }
  const slots = state.options.filter((slot) => !slot.empty);
  const left = slots.filter((slot) => !state.chosen[slot.position]).length;
  return h("div", { class: "bd-play-controls" },
    state.error ? h("p", { class: "bd-play-error" }, state.error) : null,
    // ALWAYS THERE, AND ONLY SHOWN WHEN IT HAS SOMETHING TO SAY. Added and removed, this line
    // pushed every move button below it down by its own height the moment a move needing a
    // target was picked -- so the second click landed on whatever had slid under the pointer.
    // Measured 20 Dec 2026: a Close Combat click came out as Protect.
    h("p", { class: `bd-play-note targeting${state.targeting || state.pivoting ? "" : " idle"}`, "aria-live": "polite" },
      state.targeting ? `Pick a target for ${state.targeting.action.move}.`
        : state.pivoting ? `Who comes in after ${state.pivoting.move}?` : "\u00a0"),
    state.pivoting
      ? h("div", { class: "bd-play-slots bd-play-pivot" }, state.pivoting.choices.map((choice) => h("button", {
        type: "button",
        class: "ghost-button bd-play-replacement",
        onclick: () => choosePivot(choice.tag),
      }, `${choice.name} · ${choice.hp}%`)))
      : null,
    h("div", { class: "bd-play-slots" }, slots.map((slot) => renderSlotChoice(slot, view))),
    h("div", { class: "bd-play-submit" },
      // Off by default, and the speaker is the only thing that turns it on. Left of Clear.
      h("button", {
        type: "button",
        class: `ghost-button bd-play-music${state.musicOn ? " on" : ""}`,
        "aria-pressed": state.musicOn ? "true" : "false",
        "aria-label": state.musicOn ? "Turn the music off" : "Turn the music on",
        title: state.musicOn ? "Music off" : "Music on",
        onclick: () => toggleMusic(),
      }, state.musicOn ? "🔊" : "🔈"),
      h("button", {
        type: "button", class: "ghost-button",
        onclick: () => { state.chosen = []; state.pivotInto = []; state.pivoting = null; state.mega = []; state.targeting = null; render(); },
      }, "Clear"),
      calculatorButton(),
      h("button", {
        type: "button", class: "ghost-button bd-play-resign",
        onclick: () => resign(),
      }, "Resign"),
      h("button", {
        type: "button", class: "ghost-button bd-play-next",
        // Said on the button itself rather than behind a second dialog: Resign is the deliberate
        // way out and already asks, and this one is meant to be quick.
        title: state.customGame
          ? "Give this one up and deal the next against the same team"
          : "Give this one up (it counts as a loss) and deal the next against a new team",
        onclick: () => nextGame(),
      }, "Next game"),
      h("label", { class: "bd-play-pace" },
        h("span", {}, "Pace"),
        select(PACES.map(([value, label]) => [String(value), label]), String(state.pace), (value) => {
          state.pace = Number(value) || DEFAULT_PACE;
          try { localStorage.setItem(PACE_KEY, String(state.pace)); } catch { /* private window */ }
          try { document.documentElement.style.setProperty("--beat-scale", String(state.pace)); } catch { /* no DOM */ }
          render();
        }, { "aria-label": "How fast a turn plays out" })),
      h("span", { class: "bd-play-note bd-play-hint" },
        left ? `Choose for ${left} more and the turn plays itself out.` : "")));
}

async function toggleMusic() {
  state.musicOn = await music.toggle();
  musicWanted = state.musicOn;
  try { localStorage.setItem(MUSIC_KEY, musicWanted ? "1" : "0"); } catch { /* private window */ }
  render();
}

/** Music belongs to a battle. It starts with one if it is wanted and stops when one ends. */
async function musicForBattle(on) {
  if (on && musicWanted && !music.playing) {
    await music.start();
  } else if (!on && music.playing) {
    music.stop();
  }
  state.musicOn = music.playing;
}

/**
 * Why the game will not take this move this turn, or "" when it will.
 *
 * Only the three rules that really remove a move are named; anything else gets the plain sentence
 * rather than a guess at a reason.
 */
function whyRefused(move, mon) {
  const name = String(move || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!mon) return "Not available this turn";
  if (mon.guardedLast && /^(protect|detect|spikyshield|banefulbunker|silktrap|kingsshield|obstruct|burningbulwark)$/.test(name)) {
    return "It protected last turn, so it cannot protect again";
  }
  if (!mon.justIn && (name === "fakeout" || name === "firstimpression")) {
    return "Only on the turn it comes in";
  }
  if (name === "lastresort" && (mon.lastResortWaits || []).length) {
    return `Use ${mon.lastResortWaits.join(", ")} first`;
  }
  if ((mon.chopped || []).some((sound) => String(sound).toLowerCase().replace(/[^a-z]/g, "") === name)) {
    return "Throat Chop stops its sound moves for now";
  }
  return "Not available this turn";
}

function renderSlotChoice(slot, view) {
  const chosen = state.chosen[slot.position];
  const canMega = slot.actions.some((a) => a.mega);
  const megaOn = Boolean(state.mega[slot.position]) && canMega;
  // One button per MOVE, not per move-and-target: a Doubles move with two targets is one choice
  // followed by a second, which is how the game asks it. And the stone is a switch over the whole
  // list rather than a second copy of every button -- the engine offers it as a flag on each
  // move, so a stone holder came out with its four moves twice over, eight buttons for four
  // moves, which is neither how the game asks it nor how anybody reads it.
  const byMove = new Map();
  for (const action of slot.actions) {
    if (action.into !== null && action.into !== undefined) continue;
    if (Boolean(action.mega) !== megaOn) continue;
    if (!byMove.has(action.move)) byMove.set(action.move, []);
    byMove.get(action.move).push(action);
  }
  const switches = slot.actions.filter((a) => a.into !== null && a.into !== undefined);
  const picked = slot.actions.find((a) => a.id === chosen);
  return h("div", { class: `bd-play-slot-choice${picked ? " done" : ""}` },
    h("div", { class: "bd-play-choice-head" },
      h("strong", {}, slot.name),
      picked
        ? h("span", { class: "bd-play-picked" },
          `${picked.move}${picked.targetName || picked.partnerName ? ` → ${picked.targetName || picked.partnerName}` : ""}${picked.mega ? " + Mega" : ""}`)
        : h("span", { class: "bd-play-picked none" }, "nothing chosen"),
      canMega
        ? h("button", {
          type: "button",
          class: `bd-play-mega-toggle${megaOn ? " on" : ""}`,
          "aria-pressed": megaOn ? "true" : "false",
          title: megaOn
            ? "Mega Evolving this turn. Click to call it off."
            : "Mega Evolve this Pokémon as it acts this turn",
          onclick: () => {
            // One stone a side. Arming the second seat used to be allowed and then silently
            // ignored by the game, so the player watched the Pokemon they chose stay as it was
            // with nothing said about it. Clearing the toggles is only half of that: the other
            // seat's CHOSEN ACTION carries the stone too, and `jointFrom` spends the side's one
            // Mega Evolution on the lowest seat that asks -- so disarming on screen while
            // leaving the pick armed evolved the wrong Pokemon. `armMega` takes both off.
            if (!megaOn) {
              state.chosen = armMega(state.options, state.chosen, slot.position);
              state.mega = [];
            }
            state.mega[slot.position] = !megaOn;
            // Keep whatever they had chosen, in the other form of it.
            const was = slot.actions.find((a) => a.id === state.chosen[slot.position]);
            if (was) {
              const same = slot.actions.find((a) => a.move === was.move && a.target === was.target
                && a.kind === was.kind && Boolean(a.mega) === !megaOn);
              state.chosen[slot.position] = same ? same.id : undefined;
            }
            state.targeting = null;
            render();
          },
        },
        h("i", { class: "bd-play-mega-gem", "aria-hidden": "true" }),
        h("span", { class: "bd-play-mega-text" }, "Mega Evolve"))
        : null),
    // ALL FOUR, always. A move the game will not take this turn is drawn refused, with the
    // reason, rather than quietly left out -- see `whyRefused`.
    h("div", { class: "bd-play-moves" }, (() => {
      const mon = monByTag(view, 0, (view.standing[0] || [])[slot.position]);
      const offered = [...byMove.values()];
      const have = new Set(offered.map((group) => compactName(group[0].move)));
      const refused = (mon?.moves || [])
        .filter(Boolean)
        .filter((move) => !have.has(compactName(move)))
        .map((move) => h("button", {
          type: "button",
          class: "bd-play-move refused",
          disabled: true,
          title: whyRefused(move, mon),
          "aria-label": `${move}. ${whyRefused(move, mon)}`,
        },
        h("span", { class: "bd-play-move-name" }, move),
        h("span", { class: "bd-play-move-tag" }, whyRefused(move, mon))));
      return [...offered.map((group) => {
      const first = group[0];
      const on = picked && picked.move === first.move && Boolean(picked.mega) === megaOn;
      return h("button", {
        type: "button",
        class: `bd-play-move${on ? " on" : ""}${megaOn ? " mega" : ""}`,
        "aria-pressed": on ? "true" : "false",
        onclick: () => {
          // Clicking what is already chosen takes it back. Without this the last choice of a
          // turn could not be changed at all, because making it starts the turn.
          if (on) {
            state.chosen[slot.position] = undefined; if (state.pivoting?.slot === slot.position) state.pivoting = null;
            if (state.targeting?.slot === slot.position) state.targeting = null;
            render();
            return;
          }
          const targets = group.filter((a) => a.target >= 0).map((a) => a.target);
          // AFTER YOU, QUASH, INSTRUCT (CHAMPIONS_RULES): the partner is one of the targets.
          const allies = group.filter((a) => a.target < 0 && a.ops && Number.isInteger(a.partner)).map((a) => a.partner);
          if (targets.length + allies.length > 1) {
            // The old choice goes NOW, not when a target is picked. Without this the slot still
            // held the move being replaced, so `turnReady` counted it as chosen -- and the last
            // click of a turn started it with the OLD move while a prompt for the new one was
            // still on screen.
            state.chosen[slot.position] = undefined; if (state.pivoting?.slot === slot.position) state.pivoting = null;
            state.targeting = { slot: slot.position, action: first, targets, allies };
            render();
            return;
          }
          state.chosen[slot.position] = group[0].id;
          // Only this slot's own prompt is cancelled: clearing it outright let one seat's click
          // cancel the prompt the OTHER seat was waiting on.
          if (state.targeting?.slot === slot.position) state.targeting = null;
          if (state.pivoting?.slot === slot.position) state.pivoting = null;
          if (askPivot(slot.position, group[0])) return;
          afterChoice();
        },
      },
      h("span", { class: "bd-play-move-name" }, first.move),
      first.spread ? h("span", { class: "bd-play-move-tag" }, "Spread") : null,
      // A Protect straight after one works one time in three: said on the button, not discovered.
      first.odds ? h("span", { class: "bd-play-move-tag", title: "Used straight after a protecting move" }, first.odds) : null);
      }), ...refused];
    })()),
    switches.length
      ? h("div", { class: "bd-play-switches" }, switches.map((action) => {
        const on = Boolean(picked && picked.id === action.id);
        return h("button", {
          type: "button",
          class: `bd-play-switch${on ? " on" : ""}`,
          "aria-pressed": on ? "true" : "false",
          onclick: () => {
            if (on) {
              state.chosen[slot.position] = undefined; if (state.pivoting?.slot === slot.position) state.pivoting = null;
              if (state.targeting?.slot === slot.position) state.targeting = null;
              render();
              return;
            }
            state.chosen[slot.position] = action.id;
            if (state.targeting?.slot === slot.position) state.targeting = null;
            if (state.pivoting?.slot === slot.position) state.pivoting = null;
            if (state.pivotInto) state.pivotInto[slot.position] = undefined;
            afterChoice();
          },
        }, `→ ${action.intoName}`);
      }))
      : null);
}

/**
 * Start the next game, from wherever this one got to.
 *
 * Beside Resign, and it costs the same thing while a game is still running: the game is written
 * down as a loss, exactly as resigning writes it down, because leaving a rated game unfinished
 * cannot be free. Nothing is taken for a game that is already over, or for a Custom one, which
 * `finishGame` keeps off the record entirely.
 *
 * Then straight back to the team preview through `deal`, which already knows the difference the
 * two tabs make: the Custom tab sends its own opponent again, so the next game is against the
 * SAME team, and anywhere else the worker rolls a fresh tournament team.
 */
async function nextGame() {
  if (state.nexting) return;
  state.nexting = true;
  try {
    const gameId = state.gameId;
    // The board is left FIRST and the worker told afterwards, which is the lesson `resign` is
    // written around: waiting on the worker leaves this button on screen and clickable, and a
    // second click wrote a second loss for one game.
    if (gameId && !state.view?.over) {
      await musicForBattle(false);
      finishGame("loss", { resigned: true });
      state.gameId = "";
      state.view = null;
      state.options = [];
      state.chosen = []; state.pivotInto = []; state.pivoting = null;
      state.mega = [];
      state.targeting = null;
      ask("play", { action: "resign", format: state.format, settings: getState().settings || {}, gameId })
        .catch(() => {});
    }
    await deal();
  } finally {
    state.nexting = false;
  }
}

function resign() {
  const { close } = openDialog({
    title: "Resign this game?",
    body: h("p", {}, "It counts as a loss."),
    actions: [
      h("button", { class: "ghost-button", type: "button", onclick: () => close() }, "Keep playing"),
      h("button", {
        class: "primary-button", type: "button",
        onclick: async () => {
          close();
          // The board is left FIRST, and the worker is told afterwards. Resigning used to wait
          // on the worker before leaving, so the Resign button stayed on screen and clickable
          // for as long as that took -- and a second click wrote a second loss for one game.
          const gameId = state.gameId;
          if (!gameId) return;
          await musicForBattle(false);
          finishGame("loss", { resigned: true });
          state.screen = "setup";
          state.gameId = "";
          state.view = null;
          state.options = [];
          render();
          // Nothing reads the answer; this only lets the worker drop the game.
          ask("play", { action: "resign", format: state.format, settings: getState().settings || {}, gameId })
            .catch(() => {});
        },
      }, "Resign"),
    ],
  });
}

function renderResult(view) {
  const won = view.over.winner === 0;
  const drew = view.over.winner === "draw";
  return h("div", { class: `bd-play-controls bd-play-result${won ? " won" : drew ? "" : " lost"}` },
    h("h2", {}, drew ? "A draw" : won ? "You win" : "The Solver wins"),
    h("p", {}, view.over.why),
    h("p", { class: "bd-play-note" }, state.customGame ? `${view.turn} turns` : `${view.turn} turns · ${recordLine()}`),
    // Said on the result rather than only on the setup screen: this is the moment somebody looks
    // for their rating, and a game that was never going to count should say so here.
    state.customGame
      ? h("p", { class: "bd-play-note" },
        "A custom battle, so it is not on the leaderboard and not in your record either.")
      : state.sheet === "open"
        ? null
        : h("p", { class: "bd-play-note" },
          "Closed Team Sheet, so this one is not on the leaderboard. Your own record still counts it."),
    state.lastRating
      ? h("p", { class: "bd-play-note" },
        `On the ladder: you are ${state.lastRating.player.elo} Elo over ${state.lastRating.player.games} `
        + `game${state.lastRating.player.games === 1 ? "" : "s"}, this team is ${state.lastRating.team.elo}, `
        + `and ${state.lastRating.solverTeam.name} is now ${state.lastRating.solverTeam.elo}.`)
      : h("p", { class: "bd-play-note" },
        "Open-sheet games count towards a rating from the first one. You are "
        + `${ensurePlayerName()} on the board, and the Leaderboard tab can change that.`),
    h("div", { class: "bd-play-submit" },
      h("button", { type: "button", class: "primary-button", onclick: () => deal() }, "Play again"),
      h("button", {
        type: "button", class: "ghost-button",
        onclick: () => { state.screen = "setup"; state.view = null; state.gameId = ""; render(); },
      }, "Change team")));
}

/**
 * A Pokemon's name, as the turn should say it.
 *
 * A name on BOTH sides names two Pokemon, so theirs is "the opposing X". The sides are read at
 * the moment of asking rather than from the names the turn started with, because a Mega
 * Evolution renames a Pokemon mid-turn: two Garchomps that both evolve are both
 * "Mega Garchomp Z" from that point on, and a rule settled before the turn would not know it.
 */
function nameFor(view, side, tag, { base = false } = {}) {
  const mon = monByTag(view, side, tag);
  if (!mon) return "";
  // `base`: the name it had BEFORE it Mega Evolved. The species is that name for every Mega in
  // the game -- none of them evolves from a regional or alternate form.
  const name = base && mon.mega ? mon.species : (mon.name || mon.species);
  const mirrored = (view?.sides?.[1 - side] || [])
    .some((other) => (other.name || other.species) === name);
  return mirrored && side === 1 ? `the opposing ${name}` : name;
}

/**
 * What happened, as a transcript of the turn you watched.
 *
 * Built from the STREAM -- the same ordered list the animation plays, through the same
 * sentence-maker -- rather than from `turnRecord`'s four buckets. The buckets hold every move,
 * then every note, then every number, so a Sleep Powder's sleep was printed three moves after
 * Sleep Powder and every health change came at the end. The panel disagreed with the animation
 * beside it about both the order and the wording.
 *
 * The buckets are still carried on the record and still sent to the ladder as the audit trail;
 * a turn with no stream on it falls back to printing them the old way.
 */
function renderLog(view) {
  // NAMED AS THEY WERE AT THE TIME. A name is looked up by tag when the log is drawn, so once a
  // Pokemon had Mega Evolved every line about it was renamed after the fact: the opening read
  // "Mega Staraptor comes out" for a Staraptor that evolved two turns later. Where each one
  // evolved is read off the stream's own `mega` step, and every line before it uses the name
  // it had then.
  const megaAt = new Map();
  (view.log || []).forEach((entry, at) => (entry.stream || []).forEach((step, index) => {
    if (step.kind === "mega" && !megaAt.has(`${step.side}:${step.tag}`)) megaAt.set(`${step.side}:${step.tag}`, [at, index]);
  }));
  const evolvedBy = (side, tag, at, index) => {
    const when = megaAt.get(`${side}:${tag}`);
    return !when || when[0] < at || (when[0] === at && when[1] < index);
  };
  const nameAt = (at, index) => (side, tag) => nameFor(view, side, tag, { base: !evolvedBy(side, tag, at, index) });
  const line = (step, index, damage, at) => {
    // THE SAME NAMES THE ANIMATION USED. This had its own lookup with no mirror rule, so the
    // caption said "the opposing Mega Garchomp Z" while the transcript beside it said
    // "Mega Garchomp Z" for both of them -- and in a mirror match the transcript named neither.
    const said = sentenceFor(step, nameAt(at, index));
    if (!said) return null;
    // ...and what it cost, for a move that landed one.
    const text = said + (step.kind === "move" ? (damage?.get(index) || "") : "");
    const hurt = step.kind === "hit" || step.kind === "faint"
      || (step.kind === "residual" && step.to < step.from);
    return h("span", {
      class: `bd-play-log-line side-${step.side ?? ""}${step.kind === "faint" ? " ko" : hurt ? " hurt" : ""}`,
      key: index,
    }, text);
  };
  return h("div", { class: "bd-play-log-wrap" },
    h("h3", {}, "What happened"),
    h("div", { class: "bd-play-log" }, (view.log || []).map((entry, at) => {
      const stream = entry.stream?.length ? entry.stream : null;
      return h("div", { class: "bd-play-log-turn" },
        entry.turn ? h("strong", {}, `Turn ${entry.turn}`) : h("strong", {}, "The teams come out"),
        stream
          ? h("div", { class: "bd-play-log-lines" },
            ((damage) => stream.map((step, index) => line(step, index, damage, at)).filter(Boolean))(
              damageByMove(stream, nameAt(at, stream.length))))
          : h("div", { class: "bd-play-log-lines" },
            (entry.plays || []).map((play) => h("span", { class: `bd-play-log-line side-${play.side}` }, play.text)),
            (entry.notes || []).map((note) => h("span", { class: "bd-play-log-line" }, note)),
            (entry.damage || []).map((hit) => h("span", { class: `bd-play-log-line hurt side-${hit.side}` }, `${hit.name} ${hit.from}% → ${hit.to}%`))));
    })));
}

// --- the leaderboard --------------------------------------------------------------------------------

let boardState = { loading: false, error: "", payload: null, format: "Doubles" };

/** Open the board on the format being played rather than always on Doubles. */
function syncBoardFormat() {
  boardState.format = state.format;
}

async function loadBoard() {
  // Which request this is. Two quick clicks on the format control start two reads, and the one
  // that finishes LAST wins -- which is not necessarily the one that was asked for. Anything
  // but the newest answer is dropped on arrival.
  const seq = (boardState.seq = (boardState.seq || 0) + 1);
  const asked = boardState.format;
  boardState.loading = true;
  boardState.error = "";
  render();
  try {
    const response = await fetch(`/api/play/leaderboard?format=${encodeURIComponent(asked)}`, { cache: "no-store" });
    if (seq !== boardState.seq) return;
    if (response.status === 503) {
      boardState.error = "The ladder is not switched on for this site yet. Your own record is kept in this browser and still counts.";
      boardState.payload = null;
    } else if (!response.ok) {
      boardState.error = `The ladder could not be read (${response.status}).`;
    } else {
      boardState.payload = await response.json();
    }
  } catch {
    if (seq !== boardState.seq) return;
    boardState.error = "The ladder could not be reached.";
  }
  if (seq !== boardState.seq) return;
  boardState.loading = false;
  render();
}

function renderBoard() {
  const record = loadRecord();
  return h("div", { class: "bd-play-board" },
    h("div", { class: "bd-card" },
      h("div", { class: "bd-play-board-head" },
        h("h2", {}, "Leaderboard"),
        segmented([["Doubles", "Doubles"], ["Singles", "Singles"]], boardState.format, (value) => {
          boardState.format = value;
          loadBoard();
        }, { "aria-label": "Leaderboard format" })),
      h("p", { class: "bd-play-note" },
        `You are ${ensurePlayerName()}. `,
        h("button", {
          type: "button", class: "bd-linkish",
          onclick: () => askName(),
        }, "Change name")),
      h("p", { class: "bd-play-note" },
        `Your record in this browser: ${record.wins}W ${record.losses}L${record.draws ? ` ${record.draws}D` : ""}.`)),
    boardState.loading
      ? h("div", { class: "bd-card" }, h("div", { class: "bd-loading", role: "status" }, h("span", { class: "bd-spinner", "aria-hidden": "true" }), "Reading the ladder…"))
      : boardState.error
        ? h("div", { class: "bd-card" }, h("p", { class: "bd-play-note" }, boardState.error))
        : renderBoardTables(boardState.payload));
}

function renderBoardTables(payload) {
  if (!payload) return h("div", { class: "bd-card" }, h("p", { class: "bd-play-note" }, "Nothing on the ladder yet."));
  const table = (title, rows, nameKey) => h("div", { class: "bd-card bd-play-table" },
    h("h3", {}, title),
    rows?.length
      ? h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, "Name"), h("th", {}, "Elo"), h("th", {}, "W/L"), h("th", {}, "Games"))),
        h("tbody", {}, rows.map((row, index) => h("tr", {},
          h("td", {}, String(index + 1)),
          h("td", {}, row[nameKey] || "—"),
          h("td", {}, String(Math.round(row.elo))),
          h("td", {}, `${Math.round((row.wins / Math.max(1, row.games)) * 100)}%`),
          h("td", {}, String(row.games))))))
      // "Nobody here yet" is not true once games have been played and nothing has reached the
      // minimum -- it reads as the ladder being broken rather than as a threshold not yet met.
      : h("p", { class: "bd-play-note" },
        payload.games
          ? `${payload.games} game${payload.games === 1 ? "" : "s"} played so far. A team or a player appears here once it has ${payload.minGames}.`
          : "Nobody here yet."));
  return h("div", { class: "bd-play-tables" },
    table("Best players", payload.players, "name"),
    table("Best player teams", payload.playerTeams, "name"),
    table("Best Solver teams", payload.solverTeams, "name"));
}

function askName() {
  const input = h("input", { type: "text", maxlength: "24", value: playerName(), class: "bd-play-name-input", placeholder: "A name for the ladder" });
  const { close } = openDialog({
    title: "Your name on the ladder",
    body: h("div", {}, h("p", {}, "Shown beside your results. No account, no email: it is kept in this browser, and your rating follows the browser rather than the name."), input),
    actions: [
      h("button", { class: "ghost-button", type: "button", onclick: () => close() }, "Not now"),
      h("button", {
        class: "primary-button", type: "button",
        onclick: () => {
          // An empty box is "leave it alone", not "go back to having no name": the rating on
          // the board is already published under one.
          if (input.value.trim()) setPlayerName(input.value);
          close();
          render();
        },
      }, "Save"),
    ],
  });
  input.focus();
}

// --- boot ---------------------------------------------------------------------------------------

async function main() {
  try {
    data = await BuilderData.load();
    await data.loadMeta(state.format);
    const saved = savedTeams();
    useTeam(saved.length ? saved[0].id : LADDER);
    // The Custom tab starts against the ladder's own team, which needs no saved team to exist.
    useFoeTeam(LADDER);
    // Off unless it was turned on before. The AudioContext is not built until it is wanted, so
    // remembering the choice costs nothing to anybody who left it off.
    try { musicWanted = localStorage.getItem(MUSIC_KEY) === "1"; } catch { musicWanted = false; }
    // Open unless this browser has chosen otherwise before; anything unrecognised reads as open,
    // so a corrupted value cannot quietly put somebody into unrated games.
    try { state.sheet = localStorage.getItem(SHEET_KEY) === "closed" ? "closed" : "open"; } catch { state.sheet = "open"; }
    try {
      const kept = Number(localStorage.getItem(PACE_KEY));
      if (PACES.some(([value]) => value === kept)) state.pace = kept;
    } catch { /* private window */ }
    try { document.documentElement.style.setProperty("--beat-scale", String(state.pace)); } catch { /* no DOM */ }
    render();
  } catch (error) {
    if (root) {
      clear(root).append(h("div", { class: "bd-card bd-error" },
        h("h2", {}, "The Play page could not load its data."),
        h("p", {}, "Reload the page. If it keeps happening, tell us on Discord."),
        h("code", {}, String(error.message || error))));
    }
  }
}

main();
trackSite("play");
