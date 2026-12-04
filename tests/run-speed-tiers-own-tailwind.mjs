// V580: a team that sets its own Tailwind has answered the Speed Tiers row.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites pass
// `ownTailwindRule` from the recording's `speed_tiers_own_tailwind` stamp (0 without one) and none
// of them exercises it ON. Section 4 asserts they still do.
//
// What it pins -- the app's own cases (pct_tool94/tests/test_speed_tiers_own_tailwind_v580.py):
//   1. the switch: absent means production, 0/"off" means off;
//   2. the text, word for word the app's, and the app's source still says it (skipped when the
//      Companion checkout is not beside this one);
//   3. live, on the owner's 4 Dec 2026 paste: switched off it is the red row they read ("One
//      Tailwind from <setter>", "carry your own Tailwind"); switched on it is good, names the same
//      cluster and Whimsicott (Prankster), and neither sentence;
//   4. the recorded suites replay with the rule off.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine } from "../builder/engine.js";
import { BuilderData, parseShowdown } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings, DEFAULT_SETTINGS } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import {
  COUNTS, GATE, SETTERS_KEY, SPEED_TIERS_OWN_TAILWIND, SPEED_TIERS_OWN_TAILWIND_STAMP, THRESHOLD,
  andJoin, excusedText, ownTailwindOption, resetCounts,
} from "../builder/speed-tiers-own-tailwind.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

// --- 1. the switch -----------------------------------------------------------------------------

ok("1 production is on", ownTailwindOption(undefined) === 1 && ownTailwindOption(null) === 1 && SPEED_TIERS_OWN_TAILWIND === 1);
for (const off of [0, false, "0", "off", "false", "none", "", -1]) ok(`1 ${JSON.stringify(off)} is off`, ownTailwindOption(off) === 0);
ok("1 the stamp key is the app's", SPEED_TIERS_OWN_TAILWIND_STAMP === "speed_tiers_own_tailwind");

// --- 2. the text -------------------------------------------------------------------------------

const PRANKSTER_WHY = "Basculegion, Floette-Mega, Regidrago, Heatran-Mega. An opposing Tailwind doubles the "
  + "other side's Speed, and Whimsicott's Tailwind doubles yours back, so the order between "
  + "the two sides is what it was before either went up. Whimsicott has Prankster, so its "
  + "Tailwind goes up before any ordinary move that turn.";
{
  const text = excusedText([{ name: "Whimsicott", ability: "prankster" }], "four of your six sit between 119 and 125",
    "Basculegion, Floette-Mega, Regidrago, Heatran-Mega");
  ok("2 the summary", text.summary === "four of your six sit between 119 and 125, but your own Tailwind from Whimsicott (Prankster) answers an opposing one", text.summary);
  ok("2 the why, word for word the app's test", text.why === PRANKSTER_WHY, text.why);
  const winged = excusedText([{ name: "Talonflame", ability: "galewings" }], "s", "n");
  ok("2 Gale Wings states its condition", winged.why.endsWith("Talonflame has Gale Wings, so at full HP its Tailwind goes up before any ordinary move that turn.") && winged.summary.includes("Talonflame (Gale Wings) answers"), JSON.stringify(winged));
  const plain = excusedText([{ name: "Whimsicott", ability: "infiltrator" }], "s", "n");
  ok("2 no priority Ability, no priority sentence", plain.why.endsWith("is what it was before either went up.") && plain.summary === "s, but your own Tailwind from Whimsicott answers an opposing one", JSON.stringify(plain));
  const two = excusedText([{ name: "Pelipper", ability: "drizzle" }, { name: "Whimsicott", ability: "prankster" }], "s", "n");
  ok("2 two setters are both named", two.summary.includes("your own Tailwind from Pelipper and Whimsicott (Prankster) answers"), two.summary);
  ok("2 andJoin", andJoin(["A"]) === "A" && andJoin(["A", "B"]) === "A and B" && andJoin(["A", "B", "C"]) === "A, B and C" && andJoin([]) === "");
  ok("2 an Ability named like an Object key is no priority Ability", excusedText([{ name: "X", ability: "constructor" }], "s", "n").why.endsWith("went up."));
}
{
  const appFile = join(root, "..", "..", "pct_tool94", "pokemon_champions_tool", "speed_tiers_own_tailwind_v580.py");
  if (existsSync(appFile)) {
    const source = readFileSync(appFile, "utf8").replace(/\r\n/g, "\n");
    ok("2 the app's threshold is this one", source.includes(`THRESHOLD = "${THRESHOLD}"`));
    for (const piece of [
      "has Prankster, so its Tailwind goes up before any ordinary move that turn.",
      "has Gale Wings, so at full HP its Tailwind goes up before any ordinary move that turn.",
      "An opposing Tailwind doubles the other side's Speed, and {who}'s Tailwind doubles ",
      "yours back, so the order between the two sides is what it was before either went up.",
      "{summary}, but your own Tailwind from {shown} answers an opposing one",
      `GATE = "${GATE}"`, `SETTERS_KEY = "${SETTERS_KEY}"`, `STAMP_KEY = "${SPEED_TIERS_OWN_TAILWIND_STAMP}"`,
    ]) ok(`2 the app says ${JSON.stringify(piece.slice(0, 50))}`, source.includes(piece));
  } else {
    console.log("(the Companion checkout is not beside this one; the source diff is skipped)");
  }
}

// --- 3. live, on the owner's paste -------------------------------------------------------------

const PASTE = `Heatran-Mega @ Heatranite
Ability: Water Compaction
Level: 50
EVs: 2 HP / 32 SpA / 32 Spe
Modest Nature
- Earth Power
- Flash Cannon
- Heat Wave
- Protect

Floette-Mega @ Floettite
Ability: Fairy Aura
Level: 50
EVs: 27 HP / 22 Def / 15 SpA / 2 Spe
Modest Nature
- Moonblast
- Dazzling Gleam
- Light of Ruin
- Protect

Basculegion @ Colbur Berry
Ability: Adaptability
Level: 50
EVs: 23 Atk / 14 Def / 2 SpD / 27 Spe
Adamant Nature
- Wave Crash
- Last Respects
- Aqua Jet
- Protect

Kingambit @ Assault Vest
Ability: Defiant
Level: 50
EVs: 32 HP / 25 Atk / 2 Def / 6 SpD / 1 Spe
Adamant Nature
- Kowtow Cleave
- Sucker Punch
- Iron Head
- Low Kick

Whimsicott @ Focus Sash
Ability: Prankster
Level: 50
EVs: 2 HP / 32 SpA / 32 Spe
Timid Nature
- Moonblast
- Encore
- Tailwind
- Protect

Regidrago @ Choice Specs
Ability: Dragon's Maw
Level: 50
EVs: 13 HP / 32 SpA / 21 Spe
Modest Nature
- Dragon Energy
- Draco Meteor
- Earth Power
- Ancient Power`;

{
  const appData = read("data", "builder", "app-data.json");
  const metaData = read("data", "builder", "meta-doubles.json");
  const data = new BuilderData(appData);
  data.ingestMeta("Doubles", metaData);
  const engine = new DamageEngine(appData);
  if (!data.engine) data.engine = engine;
  const sets = parseShowdown(PASTE, data);
  ok("3 the paste reads as six", sets.length === 6, String(sets.length));
  const speedTiers = (rule) => {
    const ev = new TeamEvaluator(data, engine, "Doubles", normalizeSettings({ ...DEFAULT_SETTINGS }), { ownTailwindRule: rule });
    ev.setMetaRecords(metaData.pokemon || []);
    return (new TeamEvaluation(ev).evaluate(sets).checks.rows || []).find((r) => r.check_id === "speed_tiers");
  };
  resetCounts();
  const off = speedTiers(0);
  ok("3 switched off nothing is excused", COUNTS.excused === 0);
  const on = speedTiers(undefined);
  ok("3 switched on one row is excused", COUNTS.excused === 1, String(COUNTS.excused));
  // The case only exists while the four sit inside the contested band. If a meta refresh moves the
  // band off them, this says so rather than passing on a row that was never flagged.
  ok("3 switched off it is the row the owner read (if not, the meta moved the band: pick another case)",
    off && ["red", "yellow"].includes(off.severity) && off.speed_gate_v514 === "" && off.pressure > 0, JSON.stringify(off?.text));
  ok("3 switched off it tells the team to carry its own Tailwind", String(off?.text).includes("carry your own Tailwind or Trick Room"));
  if (off?.speed_flip_v514?.name) ok("3 switched off it names the opposing setter", String(off.text).includes(`One Tailwind from ${off.speed_flip_v514.name}`));
  ok("3 switched on it is good, at no pressure", on?.severity === "good" && on.pressure === 0, JSON.stringify(on?.text));
  ok("3 the gate is named", on?.speed_gate_v514 === GATE);
  ok("3 the setter is listed", JSON.stringify(on?.[SETTERS_KEY]) === JSON.stringify(["Whimsicott"]), JSON.stringify(on?.[SETTERS_KEY]));
  ok("3 the same cluster is still reported", JSON.stringify(on?.speed_cluster_v514) === JSON.stringify(off?.speed_cluster_v514), JSON.stringify(on?.speed_cluster_v514));
  ok("3 the four are the ones the owner read", JSON.stringify([...(on?.speed_cluster_v514?.members || [])].sort()) === JSON.stringify(["Basculegion", "Floette-Mega", "Heatran-Mega", "Regidrago"]), JSON.stringify(on?.speed_cluster_v514?.members));
  ok("3 the flip is empty, as under Trick Room", JSON.stringify(on?.speed_flip_v514) === "{}");
  ok("3 it names Whimsicott and its Prankster", String(on?.text).includes("but your own Tailwind from Whimsicott (Prankster) answers an opposing one"), on?.text);
  ok("3 it names no opposing setter", !String(on?.text).includes("One Tailwind from") && (!off?.speed_flip_v514?.name || !String(on?.text).includes(off.speed_flip_v514.name)), on?.text);
  ok("3 it no longer tells the team to carry what it carries", !String(on?.text).includes("carry your own Tailwind"), on?.text);
  // A good row shows only its summary: no why, no fix, no score line (team-checks.js `row`). So this
  // one line is everything the owner reads, and it carries the setter's Prankster for that reason.
  const [low, high] = [on?.speed_cluster_v514?.low, on?.speed_cluster_v514?.high];
  ok("3 the whole visible line", on?.text === `Speed Tiers: Good, four of your six sit between ${low} and ${high}, but your own Tailwind from Whimsicott (Prankster) answers an opposing one.`, on?.text);
}

// --- 4. the recorded suites replay with the rule off -------------------------------------------

for (const suite of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs", "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
  const text = readFileSync(join(here, suite), "utf8");
  ok(`4 ${suite} passes the speed_tiers_own_tailwind stamp`, /ownTailwindRule:\s*testCase\?\.record\?\.rules\?\.speed_tiers_own_tailwind \?\? testCase\?\.rules\?\.speed_tiers_own_tailwind(?: \?\? evalCase\?\.record\?\.rules\?\.speed_tiers_own_tailwind)? \?\? 0/.test(text));
}
ok("4 run-item-clause-ranking.mjs replays its named list with the rule off", /ownTailwindRule: 0/.test(readFileSync(join(here, "run-item-clause-ranking.mjs"), "utf8")));

console.log(`${checked} checked, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
