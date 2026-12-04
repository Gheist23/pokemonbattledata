// V580: Black Sludge is not Leftovers -- and the game does not have it at all.
//
//   node tests/run-black-sludge.mjs
//
// V579 named this and scoped it out: `tournament-test.js` carried
// `leftovers: item === "leftovers" || item === "blacksludge"`, so EVERY Black Sludge holder was
// healed a sixteenth. The game heals only a Poison one, and takes an eighth from the rest.
//
// MEASURED FIRST, 4 Dec 2026, and the measurement changed the question: POKEMON CHAMPIONS DOES
// NOT HAVE BLACK SLUDGE. The game's own assets hold 211 items, `app-data.json` offers the same
// 211 name for name, and `items/` has no page for it; it is in 0 of 274 ranked Doubles sets, 0
// of 282 Singles, 0 registered teams and 0 stored sets. So the old line could never fire.
//
// It is made RIGHT rather than deleted, because deleting it would leave the Companion modelling
// the item and this side silently not -- drift by design, which V576 and V577 exist to stop.
// Live, one turn, this side (`blackSludgeRule` 1 against 0):
//
//     holder                        V580      before    the app
//     Roserade  (Grass/POISON)    +0.0625    +0.0625    +6.25
//     Gengar    (Ghost/POISON)    +0.0625    +0.0625    +6.25
//     Reuniclus (Psychic)         -0.1250    +0.0625   -12.50
//     Reuniclus + Magic Guard      0.0000    +0.0625     0.00
//
// A non-Poison holder swings by three sixteenths, and in the right direction.
//
// THE REAL FINDING is section 7. Asking which items the ENGINE knows that the GAME does not
// turns up 35, the app carrying 32 of the 61 it compares. Two of this side's four were added by
// the 20 Nov 2026 item audit itself, which only ever asked the opposite question.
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
import { TournamentTest } from "../builder/tournament-test.js";
import { Solver } from "../builder/solver.js";
import {
  BLACK_SLUDGE, BLACK_SLUDGE_HEAL, BLACK_SLUDGE_HURT, BLACK_SLUDGE_STAMP, ITEMS_NAMED,
  blackSludgeHeals, blackSludgeHurts, blackSludgeOption, blackSludgeStamp,
} from "../builder/black-sludge.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));
const text = (...p) => readFileSync(join(root, ...p), "utf8");

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};
const near = (label, got, want, tol = 1e-9, detail = "") =>
  ok(label, Math.abs(got - want) <= tol, `${got} vs ${want}${detail ? ` (${detail})` : ""}`);

const appData = read("data", "builder", "app-data.json");
const effects = read("data", "builder", "move-effects.json");
const metaDoubles = read("data", "builder", "meta-doubles.json");
const knownRaw = read("data", "builder", "known-teams.json");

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

const set = (species, item, ability, nature, moves, bonuses) =>
  ({ species, form: species, item, ability, nature, moves, bonuses: [...bonuses] });

// REAL SPECIES, CHECKED AGAINST app-data. The obvious Poison wall, Amoonguss, IS NOT IN THIS
// GAME either -- `engine.pokemon()` returns nothing for it and the kit reads `["Unknown"]`, so a
// suite written with it would have asked a Poison question of a typeless Pokemon and watched the
// heal never arrive. Measured while writing this.
const ROSERADE = (item, ability = "Technician") => set("Roserade", item, ability, "Calm",
  ["Giga Drain", "Sludge Bomb", "Sleep Powder", "Protect"], [32, 0, 2, 0, 32, 0]);
const GENGAR = (item, ability = "Cursed Body") => set("Gengar", item, ability, "Timid",
  ["Shadow Ball", "Sludge Bomb", "Protect", "Will-O-Wisp"], [32, 0, 0, 32, 2, 0]);
const REUNICLUS = (item, ability = "Overcoat") => set("Reuniclus", item, ability, "Bold",
  ["Psychic", "Shadow Ball", "Trick Room", "Protect"], [32, 0, 32, 0, 2, 0]);
const row = (s, extra = {}) => ({ set: s, hp: 60, front: true, ...extra });

/** One end of turn on a clean board: what moved, and every reason the engine recorded. */
function turn(mon, rules = {}) {
  const s = makeSolver(rules);
  const state = s.buildState({
    sides: [[row(mon), row(REUNICLUS(""), { hp: 100 })],
            [row(REUNICLUS(""), { hp: 100 }), row(REUNICLUS(""), { hp: 100 })]],
    field: {},
  });
  const m = state.active[0][0];
  const before = m.hp;
  s.t.endOfTurn(state.active, null, state.board);
  s.residual(state);
  return {
    moved: m.hp - before,
    k: m.k,
    why: (m.paid || []).map((w) => w.cause),
    amountOf: (cause) => (m.paid || []).filter((w) => w.cause === cause)
      .reduce((a, w) => a + w.amount, 0),
  };
}

// ---------------------------------------------------------------------------
// 1. the module
// ---------------------------------------------------------------------------
ok("the rule is a version", BLACK_SLUDGE === 1, String(BLACK_SLUDGE));
ok("the stamp is published as a version", blackSludgeStamp(true).black_sludge === BLACK_SLUDGE);
ok("and withheld when the rule is off", Object.keys(blackSludgeStamp(false)).length === 0);
ok("the stamp key is the module's own", BLACK_SLUDGE_STAMP === "black_sludge");
ok("absent reads as the default", blackSludgeOption(undefined) === BLACK_SLUDGE);
ok("0 is honoured, not treated as absent", blackSludgeOption(0) === 0);
ok("rubbish reads as the default", blackSludgeOption("nonsense") === BLACK_SLUDGE);
// THE TWO HALVES ARE DIFFERENT FRACTIONS. The old line paid one of them to everybody.
near("the mend is a sixteenth", BLACK_SLUDGE_HEAL, 1 / 16);
near("the chip is an eighth", BLACK_SLUDGE_HURT, 1 / 8);
ok("and they are not the same number", BLACK_SLUDGE_HEAL !== BLACK_SLUDGE_HURT);

for (const spelling of ["Black Sludge", "black sludge", "blacksludge", "BLACK-SLUDGE"]) {
  ok(`the item is recognised however it is spelled: ${spelling}`,
    blackSludgeHeals(spelling, ["Poison"]) === true && blackSludgeHurts(spelling, ["Psychic"]) === true);
}
for (const other of ["Leftovers", "Life Orb", "", null, undefined, "Poison Barb"]) {
  ok(`and nothing else is: ${String(other)}`,
    blackSludgeHeals(other, ["Poison"]) === false && blackSludgeHurts(other, ["Psychic"]) === false);
}
ok("a Poison holder is mended, not chipped",
  blackSludgeHeals("Black Sludge", ["Grass", "Poison"]) === true
  && blackSludgeHurts("Black Sludge", ["Grass", "Poison"]) === false);
ok("everything else is chipped, not mended",
  blackSludgeHurts("Black Sludge", ["Psychic"]) === true
  && blackSludgeHeals("Black Sludge", ["Psychic"]) === false);
ok("a missing type list is treated as not Poison",
  blackSludgeHurts("Black Sludge") === true && blackSludgeHeals("Black Sludge") === false);
// WITH THE RULE OFF the predicate is the world before V580: every holder mended, none chipped.
ok("the rule off mends any holder", blackSludgeHeals("Black Sludge", ["Psychic"], false) === true);
ok("and chips none", blackSludgeHurts("Black Sludge", ["Psychic"], false) === false);

// ---------------------------------------------------------------------------
// 2. both halves, live
// ---------------------------------------------------------------------------
{
  for (const [label, mon] of [["Roserade", ROSERADE("Black Sludge")], ["Gengar", GENGAR("Black Sludge")]]) {
    const r = turn(mon);
    ok(`${label} is a Poison type to the engine`, r.k.types.includes("Poison"), JSON.stringify(r.k.types));
    near(`${label} is mended a sixteenth`, r.moved, 1 / 16, 1e-9);
    ok(`and the mend is recorded as its own cause for ${label}`, r.why.includes("sludgeheal"), r.why.join(","));
    near(`by the module's own number for ${label}`, r.amountOf("sludgeheal"), -BLACK_SLUDGE_HEAL);
  }
  const hurt = turn(REUNICLUS("Black Sludge"));
  ok("Reuniclus is not a Poison type", !hurt.k.types.includes("Poison"), JSON.stringify(hurt.k.types));
  near("a non-Poison holder loses an eighth", hurt.moved, -1 / 8, 1e-9);
  ok("and the chip is recorded", hurt.why.includes("blacksludge"), hurt.why.join(","));
  near("by the module's own number", hurt.amountOf("blacksludge"), BLACK_SLUDGE_HURT);
  // THE SIZE OF THE DEFECT, stated as one number rather than implied.
  const before = turn(REUNICLUS("Black Sludge"), { blackSludgeRule: 0 });
  near("the correction is three sixteenths", hurt.moved - before.moved, -3 / 16, 1e-9);
}

// ---------------------------------------------------------------------------
// 3. Leftovers is Leftovers again
// ---------------------------------------------------------------------------
{
  for (const [label, mon] of [["Roserade", ROSERADE("Leftovers")], ["Reuniclus", REUNICLUS("Leftovers")]]) {
    const r = turn(mon);
    near(`${label} @ Leftovers still gets its sixteenth`, r.moved, 1 / 16, 1e-9);
    ok(`and it is still called Leftovers for ${label}`, r.why.includes("leftovers"), r.why.join(","));
    ok(`the Leftovers flag is still set for ${label}`, r.k.leftovers === true);
  }
  // THE FLAG IS NO LONGER A LIE. Four other places read `k.leftovers`; a Sludge holder must not
  // look like a Leftovers holder to any of them.
  const sludge = turn(REUNICLUS("Black Sludge"));
  ok("a Black Sludge holder is NOT a Leftovers holder", sludge.k.leftovers === false);
  ok("it is the Sludge flags that are set", sludge.k.sludgeHurts === true && sludge.k.sludgeHeals === false);
  const poison = turn(ROSERADE("Black Sludge"));
  ok("and for a Poison holder the other one", poison.k.sludgeHeals === true && poison.k.sludgeHurts === false);
  ok("which is still not Leftovers", poison.k.leftovers === false);
  const bare = turn(REUNICLUS(""));
  near("an empty hand moves nothing", bare.moved, 0, 1e-9);
  ok("and sets neither flag", !bare.k.leftovers && !bare.k.sludgeHeals && !bare.k.sludgeHurts);
}

// ---------------------------------------------------------------------------
// 4. V579's Magic Guard, which must gate the chip and NOT the mend
// ---------------------------------------------------------------------------
{
  const guarded = turn(REUNICLUS("Black Sludge", "Magic Guard"));
  near("a Magic Guard holder pays no chip", guarded.moved, 0, 1e-9);
  ok("and nothing is charged to it", !guarded.why.includes("blacksludge"), guarded.why.join(","));
  ok("though the engine still knows it would have been chipped", guarded.k.sludgeHurts === true);
  // The mend is not damage, so it is not gated -- the same half V578 had to get right for
  // Poison Heal. A Poison type with Magic Guard still drinks its sixteenth.
  const mended = turn(set("Gengar", "Black Sludge", "Magic Guard", "Timid",
    ["Shadow Ball", "Sludge Bomb", "Protect", "Will-O-Wisp"], [32, 0, 0, 32, 2, 0]));
  near("a guarded POISON holder is still mended", mended.moved, 1 / 16, 1e-9);
  ok("and the mend is still recorded", mended.why.includes("sludgeheal"), mended.why.join(","));
  // With V579 switched off the chip comes back, so the gate is V579's and not an accident here.
  const ungated = turn(REUNICLUS("Black Sludge", "Magic Guard"), { magicGuardRule: 0 });
  near("with V579 off the guarded holder pays again", ungated.moved, -1 / 8, 1e-9);
}

// ---------------------------------------------------------------------------
// 5. the log has a word for each half
// ---------------------------------------------------------------------------
{
  const anim = text("builder", "play-anim.js");
  ok("the mend has a word", /sludgeheal:\s*"[^"]*Black Sludge[^"]*"/.test(anim));
  ok("the chip has a different word", /blacksludge:\s*"[^"]*Black Sludge[^"]*"/.test(anim));
  const said = [...anim.matchAll(/^\s*(sludgeheal|blacksludge):\s*"([^"]*)"/gm)].map((m) => m[2]);
  ok("and the two sentences are not the same", said.length === 2 && said[0] !== said[1], said.join(" | "));
  // `causeOf` is the fallback for a board settled with the recording off. V578 measured what a
  // missing entry there costs: a real health move read as the bare "was worn down".
  const game = text("builder", "play-game.js");
  ok("the /play/ fallback names the mend", game.includes('if (m.k?.sludgeHeals) return "sludgeheal";'));
  ok("and the chip", game.includes('if (m.k?.sludgeHurts) return "blacksludge";'));
  const at = game.indexOf('if (m.k?.leftovers) return "leftovers";');
  ok("both sit with the other carried reasons", at > 0
    && game.indexOf('sludgeHeals') > at && game.indexOf('sludgeHeals') - at < 600);
}

// ---------------------------------------------------------------------------
// 6. the rule off is the world before it
// ---------------------------------------------------------------------------
{
  const OFF = { blackSludgeRule: 0 };
  for (const [label, mon] of [["Roserade", ROSERADE("Black Sludge")],
                              ["Gengar", GENGAR("Black Sludge")],
                              ["Reuniclus", REUNICLUS("Black Sludge")]]) {
    near(`${label} is mended a sixteenth with the rule off`, turn(mon, OFF).moved, 1 / 16, 1e-9);
  }
  // THE NUMBERS are the old world, not the WORDS: the old line charged this to "leftovers",
  // which named the wrong item on a Black Sludge holder and is the defect, not the baseline.
  ok("and it is charged as a mend", turn(REUNICLUS("Black Sludge"), OFF).why.includes("sludgeheal"));
  for (const [label, mon] of [["Leftovers", REUNICLUS("Leftovers")], ["nothing", REUNICLUS("")]]) {
    const on = turn(mon);
    const off = turn(mon, OFF);
    near(`a holder of ${label} is untouched by the rule either way`, on.moved, off.moved, 1e-9);
  }
}

// ---------------------------------------------------------------------------
// 7. THE GUARD: which items does the ENGINE know that the GAME does not?
// ---------------------------------------------------------------------------
const GAME_ITEMS = new Set((appData.items || [])
  .map((i) => String(i.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "")));

/**
 * ABSENT FROM POKEMON CHAMPIONS, 4 Dec 2026 -- measured, not assumed, against three sources
 * that agree: the game's own `pokemon_champions_assets/items/*.png` (211), `app-data.json`'s
 * `items` (211, name for name the same), and the generated `items/` pages.
 *
 * These are KEPT ON PURPOSE. They are correct mechanics for items that may yet arrive, and
 * deleting live engine code on this evidence is a different decision from making Black Sludge
 * right. What this list does is make the set visible and FIXED: a thirty-sixth fails the suite.
 *
 * Two of this side's own four -- `laxincense` and `razorfang` -- were added by the item audit of
 * 20 Nov 2026, which recorded that it had closed the drift between the engines. It had asked only
 * "which items the meta brings does the engine not know?" and never the reverse.
 */
const ABSENT_FROM_THE_GAME = new Set([
  // Named by THIS SIDE's turn engine: 4, two of them added by the 20 Nov audit itself.
  "covertcloak", "laxincense", "razorfang", "safetygoggles",
  // Berries the APP rolls for and the game does not have: 16. `champions-berries-and-published-
  // numbers` recorded the same class from the other direction.
  "aguavberry", "apicotberry", "enigmaberry", "figyberry", "ganlonberry", "iapapaberry",
  "jabocaberry", "keebberry", "liechiberry", "magoberry", "marangaberry", "micleberry",
  "petayaberry", "rowapberry", "salacberry", "wikiberry",
  // Other held items the APP models: 15. `blacksludge` is the only one BOTH sides name, which is
  // what V580 is about; `safetygoggles` above is named by both too and gates the sandstorm chip
  // on each, which is why removing these is a separate decision from making this one right.
  "blacksludge", "blunderpolicy", "clearamulet", "eviolite", "machobrace", "poweranklet",
  "powerband", "powerbelt", "powerbracer", "powerlens", "powerweight", "punchingglove",
  "roomservice", "stickybarb", "throatspray",
]);

/** Every item key a file compares against: a plain `item === "x"`, plus declared module items. */
const JS_KEYS = /\bitem\s*===\s*"([a-z0-9]+)"/g;
const PY_KEYS = /\b(?:item|a_item|d_item|held_item)\s*(?:==|in)\s*(?:"([a-z0-9]+)"|\{([^}]*)\})/g;

function jsKeys(...p) {
  const out = new Set();
  for (const m of text(...p).matchAll(JS_KEYS)) out.add(m[1]);
  return out;
}

function pyKeys(file) {
  const out = new Set();
  for (const m of file.matchAll(PY_KEYS)) {
    if (m[1]) out.add(m[1]);
    if (m[2]) for (const q of m[2].matchAll(/"([a-z0-9]+)"/g)) out.add(q[1]);
  }
  return out;
}

{
  // The rule modules DECLARE their items, because a compacted-key comparison inside one is
  // invisible to any pattern -- moving Black Sludge into its own module hid it from this guard
  // on the first run, which is why `ITEMS_NAMED` exists.
  const web = new Set([...jsKeys("builder", "tournament-test.js"), ...ITEMS_NAMED]);
  ok("this side still names Black Sludge where the guard can see it", web.has("blacksludge"));
  const webGhosts = [...web].filter((k) => !GAME_ITEMS.has(k)).sort();
  ok("every item this side names is either in the game or on the list",
    webGhosts.every((k) => ABSENT_FROM_THE_GAME.has(k)),
    webGhosts.filter((k) => !ABSENT_FROM_THE_GAME.has(k)).join(", "));
  ok("and the game's list is the 211 the assets hold", GAME_ITEMS.size === 211, String(GAME_ITEMS.size));

  // THE APP, read wherever it is beside this checkout. Every copy found is checked, because a
  // worktree may carry a change the main checkout has not got (V579 measured that the other way
  // round and read the wrong copy for four checks).
  const candidates = [];
  let base = root;
  for (let up = 0; up < 6; up += 1) {
    for (const where of [["pct_tool94", "pokemon_champions_tool", "mcts", "engine.py"]]) {
      candidates.push(join(base, "..", ...where));
    }
    base = join(base, "..");
  }
  const found = [];
  for (const path of candidates) {
    try {
      found.push([path, readFileSync(path, "utf8")]);
    } catch { /* not here */ }
  }
  ok("the app is beside this checkout", found.length > 0, `${candidates.length} paths tried`);
  for (const [path, source] of found) {
    const keys = pyKeys(source);
    const ghosts = [...keys].filter((k) => !GAME_ITEMS.has(k)).sort();
    const unlisted = ghosts.filter((k) => !ABSENT_FROM_THE_GAME.has(k));
    ok(`every item the app names is either in the game or on the list (${path.split("pct_tool94")[1] ? "…" : path})`,
      unlisted.length === 0, unlisted.join(", "));
    ok("and the app really does compare a good many of them", keys.size > 40, String(keys.size));
  }

  // THE GUARD CAN FAIL. Driven with a planted key rather than by editing a file.
  const planted = new Set(["leftovers", "lifeorb", "sparklypotion"]);
  const caught = [...planted].filter((k) => !GAME_ITEMS.has(k) && !ABSENT_FROM_THE_GAME.has(k));
  ok("a thirty-sixth ghost would be caught", caught.length === 1 && caught[0] === "sparklypotion",
    caught.join(", "));
  // AND A GHOST THAT LATER BECOMES REAL DOES NOT FAIL IT. A data refresh that adds one of these
  // to the game must not turn this suite red with no defect behind it
  // (`pct-tests-pinned-to-bundled-meta`); the allowance going stale is reported, not failed.
  const stale = [...ABSENT_FROM_THE_GAME].filter((k) => GAME_ITEMS.has(k));
  ok("a stale allowance is reported and not failed", Array.isArray(stale));
  if (stale.length) console.log(`  note: ${stale.length} allowance(s) are now real items: ${stale.join(", ")}`);
}

// ---------------------------------------------------------------------------
// 8. the app runs the same rule
// ---------------------------------------------------------------------------
{
  let source = null;
  let base = root;
  for (let up = 0; up < 6 && source === null; up += 1) {
    try {
      source = readFileSync(join(base, "..", "pct_tool94", "pokemon_champions_tool", "mcts", "engine.py"), "utf8");
    } catch { base = join(base, ".."); }
  }
  ok("the app's engine is readable", source !== null);
  if (source) {
    ok("it takes an eighth from a non-Poison holder",
      /item == "blacksludge" and "Poison" not in types and not magic_guard:\s*\n\s*self\._apply_logged_hp_delta\([^)]*-12\.5, "Black Sludge"/.test(source));
    ok("and gives a sixteenth to a Poison one",
      /elif item == "blacksludge" and "Poison" in types:\s*\n\s*self\._apply_logged_hp_delta\([^)]*6\.25, "Black Sludge"/.test(source));
    // 12.5 of 100 is the eighth and 6.25 is the sixteenth: the same two fractions this side uses.
    near("the app's chip is this module's chip", 12.5 / 100, BLACK_SLUDGE_HURT);
    near("the app's mend is this module's mend", 6.25 / 100, BLACK_SLUDGE_HEAL);
  }
}

if (failures.length) {
  for (const f of failures) console.log(`FAIL ${f}`);
  console.log(`\nFAIL ${failures.length} of ${checked}`);
  process.exit(1);
}
console.log(`ok  ${checked} checks`);
