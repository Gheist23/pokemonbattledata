// V576: a Toxic Orb poisons its holder, so Toxic Boost and Facade are not inert.
//
// WHY THIS SUITE EXISTS. Every recorded vector was made before the rule, so the replay suites
// pass `statusItemRule` from the recording's `status_items` stamp (0 without one) and none of
// them exercises it ON. Section 6 asserts they still pass it.
//
// WHERE IT CAME FROM. Giuseppe's M-D video team 4 read 11th-percentile Offense, the weakest of
// his five, because its Zangoose @ Toxic Orb was scored healthy: `engine.js` has both halves of
// that set -- Toxic Boost at x2 and Facade's x2 while statused -- and both read
// `attacker.status`, which `teamMon` never wrote. "Toxic Orb" appeared in no file of this repo.
//
// What it pins:
//   1. the table and the item names: the two orbs, and nothing else that ends in "Orb";
//   2. the switch: absent means production, 0/"off" means off;
//   3. `statusFor` / `variantStatus`: an explicit status wins, a variant's own item decides, and
//      with the rule off both answer exactly what the code answered before the rule existed;
//   4. the seam, at its source: `teamMon`, `commonMon` and `variantsForMon` carry the status
//      (when one stops, this goes red rather than a score quietly moving);
//   5. live, both directions: Zangoose's Facade gains the orb's x2 twice over, a Flame Orb
//      physical attacker without Guts LOSES half its Attack, and team 4's Offense rises;
//   6. the recorded suites replay with the rule off.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DamageEngine, makeMon } from "../builder/engine.js";
import { BuilderData, parseShowdown } from "../builder/common.js";
import { TeamEvaluator, normalizeSettings } from "../builder/team-eval.js";
import { TeamEvaluation } from "../builder/team-payload.js";
import {
  COUNTS, ITEM_STATUS, STATUS_ITEMS, STATUS_ITEMS_STAMP, applyStatusItem, resetCounts,
  statusFor, statusForItem, statusItemsOn, statusItemsOption, statusNote, variantStatus,
} from "../builder/status-items.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));
const appData = read("data", "builder", "app-data.json");
const metaData = read("data", "builder", "meta-doubles.json");

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

// --- 1. the table ------------------------------------------------------------------------------

ok("1 the stamp is named", STATUS_ITEMS_STAMP === "status_items");
ok("1 two items status their holder", Object.keys(ITEM_STATUS).length === 2, JSON.stringify(ITEM_STATUS));
ok("1 Toxic Orb badly poisons", statusForItem("Toxic Orb") === "Badly Poisoned");
ok("1 Flame Orb burns", statusForItem("Flame Orb") === "Burned");
for (const written of ["toxic orb", "TOXIC ORB", "  Toxic   Orb  ", "toxic-orb"]) {
  ok(`1 ${JSON.stringify(written)} is the same item`, statusForItem(written) === "Badly Poisoned");
}
// The other "...Orb"s in app-data.json: recoil, and a Speed reaction to Intimidate.
for (const inert of ["Life Orb", "Adrenaline Orb", "Toxic Orbit", "Mental Herb", "", null, undefined]) {
  ok(`1 ${JSON.stringify(inert)} inflicts nothing`, statusForItem(inert) === "");
}
// Every status the table names must be one the engine acts on, or the rule writes a dead string.
{
  const engineSource = readFileSync(join(root, "builder", "engine.js"), "utf8");
  for (const status of Object.values(ITEM_STATUS)) {
    ok(`1 the engine knows ${JSON.stringify(status)}`, engineSource.includes(`"${status}"`));
  }
  // And both items are really in the item list, spelled this way.
  const items = new Set((appData.items || []).map((i) => String(i.name || i).toLowerCase()));
  for (const name of Object.keys(ITEM_STATUS)) ok(`1 ${name} is a real item`, items.has(name));
}
ok("1 the note names the item and the status", statusNote("Toxic Orb").includes("Toxic Orb") && statusNote("Toxic Orb").includes("badly poisoned"));
ok("1 an inert item gets no note", statusNote("Life Orb") === "");

// --- 2. the switch -----------------------------------------------------------------------------

ok("2 absent means production", statusItemsOption(undefined) === STATUS_ITEMS && statusItemsOption(null) === STATUS_ITEMS);
for (const off of [0, false, "0", "off", "false", "no", "none", ""]) ok(`2 ${JSON.stringify(off)} is off`, statusItemsOption(off) === 0);
ok("2 1 is on", statusItemsOption(1) === 1 && statusItemsOption("1") === 1);
ok("2 nonsense means production", statusItemsOption("yes please") === STATUS_ITEMS);
ok("2 it is read off the evaluator", statusItemsOn({}) === true && statusItemsOn({ statusItemRule: 0 }) === false);

// --- 3. statusFor and variantStatus ------------------------------------------------------------

ok("3 the orb's status is written over an empty field", statusFor("Toxic Orb", "") === "Badly Poisoned");
ok("3 an explicit status wins", statusFor("Toxic Orb", "Asleep") === "Asleep");
ok("3 with the rule off nothing is written", statusFor("Toxic Orb", "", false) === "");
ok("3 with the rule off an explicit status is kept", statusFor("Toxic Orb", "Asleep", false) === "Asleep");

ok("3 a variant that keeps the orb keeps the poison", variantStatus("Toxic Orb", "Toxic Orb", "Badly Poisoned") === "Badly Poisoned");
ok("3 a variant that swapped the orb away drops it", variantStatus("Choice Band", "Toxic Orb", "Badly Poisoned") === "");
ok("3 a variant that gained an orb gains the status", variantStatus("Toxic Orb", "Choice Band", "") === "Badly Poisoned");
ok("3 a caller's own status survives the swap", variantStatus("Choice Band", "Toxic Orb", "Asleep") === "Asleep");
// The line this replaced was `status: mon.status || ""`, so with the rule off it must be that.
for (const [item, base, status] of [["Choice Band", "Toxic Orb", "Badly Poisoned"], ["Toxic Orb", "Choice Band", ""], ["Toxic Orb", "Toxic Orb", "Asleep"]]) {
  ok(`3 rule off is the old answer for ${item}/${base}/${JSON.stringify(status)}`, variantStatus(item, base, status, false) === (status || ""));
}

{
  resetCounts();
  const mon = makeMon({ pokemon_name: "Zangoose", form_name: "Zangoose", item: "Toxic Orb" });
  ok("3 applyStatusItem writes in place and returns the mon", applyStatusItem(mon, true, "team") === mon && mon.status === "Badly Poisoned");
  ok("3 it counts what it did", COUNTS.team === 1, JSON.stringify(COUNTS));
  const again = applyStatusItem(mon, true, "team");
  ok("3 a second pass is idempotent", again.status === "Badly Poisoned" && COUNTS.team === 1, JSON.stringify(COUNTS));
  const offMon = makeMon({ pokemon_name: "Zangoose", item: "Toxic Orb" });
  ok("3 with the rule off nothing is written", applyStatusItem(offMon, false, "team").status === "");
}

// --- 4. the seam -------------------------------------------------------------------------------

const data = new BuilderData(appData);
data.meta.Doubles = metaData;
data.metaByUsage.Doubles = new Map(metaData.pokemon.map((r) => [String(r.name).toLowerCase().replace(/[^a-z0-9]/g, ""), r]));

const evaluatorWith = (rule) => {
  const ev = new TeamEvaluator(data, new DamageEngine(appData), "Doubles", normalizeSettings({}), rule === undefined ? {} : { statusItemRule: rule });
  ev.setMetaRecords(metaData.pokemon || []);
  return ev;
};
const SET = { species: "Zangoose", form: "Zangoose", item: "Toxic Orb", ability: "Toxic Boost", nature: "Jolly", bonuses: [2, 32, 0, 0, 0, 32], moves: ["Facade", "Knock Off", "Close Combat", "Protect"] };

{
  const on = evaluatorWith(undefined);
  const off = evaluatorWith(0);
  ok("4 teamMon statuses the orb holder", on.teamMon(SET, 0).status === "Badly Poisoned", on.teamMon(SET, 0).status);
  ok("4 teamMon leaves it alone with the rule off", off.teamMon(SET, 0).status === "");
  ok("4 teamMon statuses nobody else", on.teamMon({ ...SET, item: "Life Orb" }, 0).status === "");

  // Zangoose holds a Toxic Orb in 95.8% of its M-D games, so its common build is a poisoned one.
  const common = on.commonMon("Zangoose", "Zangoose");
  ok("4 Zangoose's common item is still the orb", /toxic orb/i.test(String(common.item)), String(common.item));
  ok("4 commonMon statuses the threat", common.status === "Badly Poisoned", `${common.item} ${common.status}`);
  ok("4 commonMon leaves it alone with the rule off", off.commonMon("Zangoose", "Zangoose").status === "");
  // A meta Pokemon that holds no orb is untouched either way.
  ok("4 a threat with no orb is untouched", on.commonMon("Rillaboom", "Rillaboom").status === "");

  // `variantsForMon` tries other common items on the same Pokemon: each decides for itself.
  const variants = on.variantsForMon(on.teamMon(SET, 0), null, SET.moves, 3, 4);
  ok("4 the variants were built", variants.length >= 2, String(variants.length));
  for (const variant of variants) {
    const want = /toxic orb|flame orb/i.test(String(variant.item)) ? "Badly Poisoned|Burned" : "";
    const got = String(variant.status || "");
    ok(`4 variant ${variant.item || "(none)"} carries ${want || "nothing"}`, want ? new RegExp(`^(${want})$`).test(got) : got === "", got);
  }
  ok("4 some variant swapped the orb away", variants.some((v) => !/orb/i.test(String(v.item))), JSON.stringify(variants.map((v) => v.item)));
}

// --- 5. live, both directions ------------------------------------------------------------------

{
  // `bestAttack().percent` is a RANGE STRING ("45.2-53.1%"), so read the top of it as a number;
  // `Number(result.percent)` is NaN and silently compares as 0 against anything.
  const topPercent = (result) => {
    const numbers = String(result?.percent ?? "").match(/[\d.]+/g) || [];
    return numbers.length ? Math.max(...numbers.map(Number)) : 0;
  };
  const on = evaluatorWith(undefined);
  const off = evaluatorWith(0);
  const facade = (ev) => ev.bestAttack(ev.teamMon(SET, 0), ev.commonMon("Rillaboom", "Rillaboom"), ["Facade"]);
  const hot = facade(on);
  const cold = facade(off);
  ok("5 the poisoned read is not the healthy one", topPercent(hot) > 0 && topPercent(cold) > 0, `${cold.percent} / ${hot.percent}`);
  // Facade doubles while statused and Toxic Boost doubles the Attack behind it, so the poisoned
  // Zangoose should be far past twice the healthy one.
  ok("5 Facade hits more than twice as hard poisoned", topPercent(hot) > topPercent(cold) * 2,
    `${cold.percent} -> ${hot.percent}`);
  ok("5 and needs no more hits", Number(hot.hits) <= Number(cold.hits), `${cold.hits} -> ${hot.hits}`);

  // The honest half: a Flame Orb on a physical attacker that is NOT Guts and does NOT hold
  // Facade is a LOSS -- the burn halves its Attack (engine.js's `burnMod`). A rule that could
  // only ever raise a score would be a thumb on the scale.
  const BURNT = { species: "Garchomp", form: "Garchomp", item: "Flame Orb", ability: "Rough Skin", nature: "Jolly", bonuses: [0, 30, 4, 0, 0, 32], moves: ["Dragon Claw", "Earthquake", "Rock Slide", "Protect"] };
  const claw = (ev) => ev.bestAttack(ev.teamMon(BURNT, 0), ev.commonMon("Rillaboom", "Rillaboom"), ["Dragon Claw"]);
  const burnt = claw(on);
  const clean = claw(off);
  ok("5 a burn costs a physical attacker its damage", topPercent(burnt) < topPercent(clean),
    `${clean.percent} -> ${burnt.percent}`);
  ok("5 the burn is about a half", topPercent(burnt) < topPercent(clean) * 0.75 && topPercent(burnt) > topPercent(clean) * 0.25,
    `${clean.percent} -> ${burnt.percent}`);
}

{
  // A complete six carrying the orb, scored both ways. Its own team rather than the campaign
  // file the rule came from: a scoring suite that reads data/campaigns/ goes red the day a
  // campaign is retired, which is a fact about a video, not about the scores.
  const SIX = [
    SET,
    { species: "Rillaboom", form: "Rillaboom", item: "Assault Vest", ability: "Grassy Surge", nature: "Adamant", bonuses: [32, 15, 2, 0, 11, 6], moves: ["Wood Hammer", "Grassy Glide", "Fake Out", "U-turn"] },
    { species: "Garchomp", form: "Garchomp", item: "Life Orb", ability: "Rough Skin", nature: "Jolly", bonuses: [0, 30, 4, 0, 0, 32], moves: ["Dragon Claw", "Earthquake", "Rock Slide", "Protect"] },
    { species: "Incineroar", form: "Incineroar", item: "Sitrus Berry", ability: "Intimidate", nature: "Adamant", bonuses: [31, 5, 20, 0, 10, 0], moves: ["Flare Blitz", "Darkest Lariat", "Fake Out", "Parting Shot"] },
    { species: "Whimsicott", form: "Whimsicott", item: "Focus Sash", ability: "Prankster", nature: "Timid", bonuses: [2, 0, 0, 32, 0, 32], moves: ["Moonblast", "Tailwind", "Encore", "Protect"] },
    { species: "Heatran", form: "Heatran", item: "Leftovers", ability: "Flash Fire", nature: "Modest", bonuses: [32, 0, 11, 15, 0, 8], moves: ["Heat Wave", "Earth Power", "Flash Cannon", "Protect"] },
  ];
  const teamScore = (rule) => {
    const payload = new TeamEvaluation(evaluatorWith(rule)).evaluate(SIX);
    return { offense: Number(payload.offense_score), speed: Number(payload.speed?.score ?? 0), slots: (payload.team || []).length };
  };
  const hot = teamScore(undefined);
  const cold = teamScore(0);
  ok("5 the six was read as a six", hot.slots === 6 && cold.slots === 6, `${cold.slots}/${hot.slots}`);
  ok("5 the team's Offense rises", hot.offense > cold.offense + 0.5, `${cold.offense.toFixed(2)} -> ${hot.offense.toFixed(2)}`);
  // The orb buys knockouts, and the Speed score counts knockouts on the meta's Trick Room and
  // Tailwind setters -- so that axis can move too, and a reader who sees it move finds it here.
  ok("5 Speed never falls for it", hot.speed >= cold.speed, `${cold.speed.toFixed(2)} -> ${hot.speed.toFixed(2)}`);
}

// --- 6. the recorded suites replay with the rule off -------------------------------------------

for (const suite of ["run-eval-vectors.mjs", "run-suggest-vectors.mjs", "run-autobuild-vectors.mjs", "run-optimize-vectors.mjs", "run-overview-vectors.mjs", "run-score-composition.mjs", "run-trick-room-speed.mjs"]) {
  const text = readFileSync(join(here, suite), "utf8");
  ok(`6 ${suite} passes the status_items stamp`, /statusItemRule:\s*testCase\?\.record\?\.rules\?\.status_items \?\? testCase\?\.rules\?\.status_items(?: \?\? evalCase\?\.record\?\.rules\?\.status_items)? \?\? 0/.test(text));
}

// --- 7. the condition axis ---------------------------------------------------------------------
//
// `conditionAxes` explores `attacker_status` for Facade, Guts, Toxic Boost and Flare Boost because
// the user's status is unknown, and `bestV366` can replace a move's result with the range candidate
// that comes out of it -- so this is the score path, not only the display. An orb holder's status
// is NOT unknown, and `marvel scale` in that same function has been guarded by "the defender has
// no status yet" all along. These assert the attacker side now is too, and only with the rule on.

{
  const on = evaluatorWith(undefined);
  const off = evaluatorWith(0);
  const axesFor = (ev, set, move) => {
    const mon = ev.teamMon(set, 0);
    const foe = ev.commonMon("Rillaboom", "Rillaboom");
    return new Map(ev.conditionAxes(mon, foe, ev.calcContext(mon, foe, move)));
  };
  // The orb holder: its item answers the question, so the axis is not asked.
  const poisoned = axesFor(on, SET, "Facade");
  ok("7 no attacker_status axis for an orb holder", !poisoned.has("attacker_status"),
    JSON.stringify([...poisoned.keys()]));
  // With the rule off the mon carries no status, so the axis is offered exactly as before.
  const healthy = axesFor(off, SET, "Facade");
  ok("7 the axis is still offered with the rule off", healthy.has("attacker_status"),
    JSON.stringify([...healthy.keys()]));
  // And a Pokemon whose status really is unknown keeps its axis with the rule ON.
  const unknown = axesFor(on, { ...SET, item: "Choice Band" }, "Facade");
  ok("7 a Pokemon with no orb keeps its axis", unknown.has("attacker_status"),
    JSON.stringify([...unknown.keys()]));
  // A recording may hand in a Pokemon that really IS statused -- a Solver board, a calc vector.
  // With the rule off the axis must still be offered, exactly as before this rule existed: that
  // is the whole reason the guard is gated on the rule and not only on the field.
  const foe = off.commonMon("Rillaboom", "Rillaboom");
  const axesOfStatused = (ev, item) => {
    const mon = ev.teamMon({ ...SET, item }, 0);
    mon.status = "Badly Poisoned";
    return new Map(ev.conditionAxes(mon, foe, ev.calcContext(mon, foe, "Facade")));
  };
  ok("7 a recorded status keeps its axis with the rule off", axesOfStatused(off, "Choice Band").has("attacker_status"),
    JSON.stringify([...axesOfStatused(off, "Choice Band").keys()]));
  // And with the rule on, a status that is already known answers the question whatever put it
  // there -- the item is how it usually gets there, not the only way it can.
  ok("7 any known status answers it with the rule on", !axesOfStatused(on, "Choice Band").has("attacker_status"),
    JSON.stringify([...axesOfStatused(on, "Choice Band").keys()]));

  // `conditionAxes` returns an ARRAY of [name, values] pairs, not a Map -- `bestV366` guards on
  // `.length`, which would be undefined for a Map and skip every move. Pinned so a refactor to a
  // Map cannot quietly turn the whole mechanism off.
  const raw = (() => {
    const mon = off.teamMon(SET, 0);
    const foe = off.commonMon("Rillaboom", "Rillaboom");
    return off.conditionAxes(mon, foe, off.calcContext(mon, foe, "Facade"));
  })();
  ok("7 conditionAxes returns something with a length", Array.isArray(raw) && raw.length > 0, `${raw?.constructor?.name} ${raw?.length}`);
}

console.log(`${checked} checked, ${failures.length} failed`);
for (const failure of failures) console.log(`FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
