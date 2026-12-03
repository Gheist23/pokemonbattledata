// The Box takes the picker's search language.
//
// WHAT WAS MISSING. The Box was a plain grid: no filter at all, so a player with forty trained
// Pokemon scrolled. The picker and the Explorer already share one search language
// (builder/search-query.js); this is the Box joining them, so "item=Choice Scarf, spe>=100"
// narrows the Box the way it narrows the picker.
//
// THE ONE THING THAT HAD TO BE DECIDED, and what this suite mostly exists to pin. A Box card is
// one CONCRETE SET, not a species, so the three kinds of clause come from three places:
//
//     what it IS          name, type, hp/atk/def/spa/spd/spe/bst  -> the species
//     what THIS ONE has   item, ability, nature, moves, points    -> the set the player owns
//     the battle data      teammate, rank, usage                   -> the species, as the
//                                                                     picker already answers it
//
// So `item=Choice Scarf` in the Box finds the Pokemon HOLDING a Scarf, not every Pokemon whose
// usage table happens to list one, and `move=Flamethrower` finds the ones that HAVE it rather
// than the ones that could learn it. Sections 2, 3 and 5 are the difference, and each asks for
// something the SPECIES is recorded as having while no card in the box has it -- which is the
// only way those assertions can fail for the right reason. What that is is found in the tables
// at run time rather than named here, because the tables are re-harvested every morning.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BuilderData } from "../builder/common.js";
import { normalizeForSearch, parseSearchQuery } from "../builder/search-query.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...p) => JSON.parse(readFileSync(join(root, ...p), "utf8"));

let checked = 0;
const failures = [];
const ok = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

const data = new BuilderData(read("data", "builder", "app-data.json"));
data.ingestMeta("Doubles", read("data", "builder", "meta-doubles.json"));

const set = (s, f, i, a, n, b, m) => ({ species: s, form: f || s, item: i, ability: a, nature: n, bonuses: b, moves: m });
const BOX = [
  set("Salamence", "", "Life Orb", "Intimidate", "Jolly", [2, 32, 0, 0, 0, 32], ["Dragon Claw", "Earthquake", "Protect", "Tailwind"]),
  set("Incineroar", "", "Sitrus Berry", "Intimidate", "Careful", [32, 0, 14, 0, 20, 0], ["Fake Out", "Flare Blitz", "Knock Off", "Parting Shot"]),
  set("Rillaboom", "", "Assault Vest", "Grassy Surge", "Adamant", [32, 32, 2, 0, 0, 0], ["Grassy Glide", "Wood Hammer", "U-turn", "Fake Out"]),
  set("Milotic", "", "Leftovers", "Competitive", "Calm", [32, 0, 17, 8, 5, 4], ["Scald", "Ice Beam", "Recover", "Protect"]),
  set("Ninetales", "Ninetales-Alola", "Light Clay", "Snow Warning", "Timid", [2, 0, 0, 32, 0, 32], ["Aurora Veil", "Blizzard", "Freeze-Dry", "Protect"]),
];
const found = (query) => BOX.filter(data.boxFilter(query, "Doubles")).map((s) => s.form || s.species);
const only = (query, ...want) => {
  const got = found(query);
  ok(`${JSON.stringify(query)} finds ${want.join(" + ") || "nothing"}`,
    got.length === want.length && want.every((w) => got.includes(w)), got.join(", ") || "(none)");
};
/**
 * WHAT SECTIONS 2, 3 AND 5 NEED FROM THE DATA -- found at run time, not named.
 *
 * Each of them wants something a card's SPECIES is recorded as having while no card in the box
 * has it: that pair is the only thing that can tell "the Box answers from the set" apart from
 * "the Box answers from the battle data", and an assertion written against anything else fails
 * for the wrong reason or passes without proving anything. Which item, Ability or partner that
 * is changes with every morning's harvest and outright with a new regulation, so naming one
 * here would pin this suite to a snapshot -- the trap tests/run-picker-search.mjs documents,
 * and the one that went red when Regulation M-D moved the teammate columns.
 */
const says = (values, wanted) => (values || []).some((value) =>
  normalizeForSearch(value).includes(normalizeForSearch(wanted)));
const record = (card) => data.usage("Doubles", card.species, card.form || card.species);
const columnOf = (card, key) => (record(card)?.[key] || [])
  .map((cell) => (Array.isArray(cell) ? [String(cell[0]), Number(cell[1]) || 0] : [String(cell), 0]));
const owned = (key) => BOX.map((card) => card[key]).filter(Boolean);
/** The value the battle data is surest of among those no card owns, as [name, percentage]. */
const recordedButUnowned = (key, ownKey, alsoPossible = () => []) => {
  const best = new Map();
  for (const card of BOX) {
    const rows = [...columnOf(card, key), ...alsoPossible(card).map((name) => [String(name), 0])];
    for (const [name, percentage] of rows) {
      if (says(owned(ownKey), name)) continue;
      if (!best.has(name) || best.get(name) < percentage) best.set(name, percentage);
    }
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || [];
};
/** A partner some of the box's species list and some do not, with the cards that list it --
 *  the most widely shared such name, so both halves of the check have something to say. */
const sharedPartner = () => {
  const names = new Map();
  for (const card of BOX) {
    for (const [name] of columnOf(card, "teammates")) {
      if (names.has(name)) continue;
      names.set(name, BOX
        .filter((other) => says(columnOf(other, "teammates").map(([partner]) => partner), name))
        .map((other) => other.form || other.species));
    }
  }
  return [...names.entries()]
    .filter(([, cards]) => cards.length > 0 && cards.length < BOX.length)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0] || [];
};

// --- 1. the same language, and an empty query keeps everything ----------------------------
{
  ok("an empty query keeps the whole box", found("").length === BOX.length);
  ok("so does whitespace", found("   ").length === BOX.length);
  only("mence", "Salamence");
  only("alolan ninetales", "Ninetales-Alola");
  only("type=Fire", "Incineroar");
  only("type=Water", "Milotic");
  only("nature=Adamant", "Rillaboom");
  // Chained clauses are AND, exactly as everywhere else.
  only("type=Water, item=Leftovers", "Milotic");
  only("type=Grass, item=Leftovers");
  ok("a plain word is a name search", parseSearchQuery("mence").mode === "name");
  ok("and a clause is not", parseSearchQuery("item=Leftovers").mode === "advanced");
}

// --- 2. the ITEM is the one it is holding -------------------------------------------------
{
  // The point of the test: the battle data DOES list this item for one of these species -- it is
  // whichever unheld item the tables are surest of, so on today's data it is the one a species
  // carries almost every time -- and a Box that answered from the battle data would find it.
  // Every card is holding something else.
  const [item] = recordedButUnowned("items", "item");
  ok("the battle data lists an item nobody in the box is holding", Boolean(item),
    "without one, nothing in this section can tell the set apart from the species");
  // The query carries the item's own name, so a failure here says which item it was.
  only(`item=${item}`);
  only("item=Life Orb", "Salamence");
  only("item=Leftovers", "Milotic");
  only("item=Light Clay", "Ninetales-Alola");
  // One Pokemon holds one item, so that item is its own first choice.
  only("topitem=Life Orb", "Salamence");
}

// --- 3. the ABILITY and the MOVES are the ones on the set ---------------------------------
{
  // An Ability one of these species can have, or that its battle data recorded, while no card
  // in the box has it: the picker would find that Pokémon by it, the Box must not.
  const [ability] = recordedButUnowned("abilities", "ability",
    (card) => data.abilities(card.species, card.form || card.species) || []);
  ok("a card's species can have an Ability that card does not have", Boolean(ability),
    "without one, ability= cannot be shown to read the set rather than the species");
  only(`ability=${ability}`);
  only("ability=Intimidate", "Salamence", "Incineroar");
  only("ability=Grassy Surge", "Rillaboom");

  // A move it can LEARN but does not have. The picker finds this; the Box must not.
  const learnset = data.learnset("Salamence", "Salamence").map((m) => String(m).toLowerCase());
  ok("Salamence can learn Fire Blast", learnset.includes("fire blast"), learnset.slice(0, 6).join(", "));
  only("move=Fire Blast");
  only("move=Earthquake", "Salamence");
  only("move=Fake Out", "Incineroar", "Rillaboom");
  only("Fake Out", "Incineroar", "Rillaboom");
  only("Protect", "Salamence", "Milotic", "Ninetales-Alola");
  // Four moves, each of them this Pokemon's own, so a rank clause still answers yes.
  only("move<=5=Earthquake", "Salamence");
}

// --- 4. the stats come from the species, and the POINTS from the set ----------------------
{
  // Pokemon Champions has its own base stats -- Rillaboom is 105 Speed here, not mainline's 85 --
  // so this reads them from the game's own table rather than asserting a remembered number.
  const speedOf = (name) => Number(data.byName.get(name.toLowerCase().replace(/[^a-z0-9]/g, "")).row.stats.speed);
  const fast = BOX.filter((s) => speedOf(s.form || s.species) >= 110).map((s) => s.form || s.species);
  ok("some of the box is at 110 Speed or more, in THIS game's numbers", fast.length > 0 && fast.length < BOX.length,
    fast.join(", "));
  only("spe>=110", ...fast);
  // The owned FORM's stats, not the base species': an Alolan Ninetales is not a Ninetales.
  ok("the two Ninetales forms have different Speed",
    speedOf("Ninetales-Alola") !== speedOf("Ninetales"),
    `${speedOf("Ninetales-Alola")} vs ${speedOf("Ninetales")}`);
  const alola = data.boxSearchSource(BOX[4], "Doubles");
  ok("and the box reads the form it owns", alola.stat("speed") === speedOf("Ninetales-Alola"),
    `${alola.stat("speed")} vs ${speedOf("Ninetales-Alola")}`);
  // Stat POINTS are the player's own investment, which only the owned set knows.
  only("spepoints>=32", "Salamence", "Ninetales-Alola");
  only("hppoints>=32", "Incineroar", "Rillaboom", "Milotic");
}

// --- 5. the battle data still answers for the species ------------------------------------
{
  // `teammate` is a fact about the species, not about this one Pokemon, so the species answers
  // it -- the same answer the picker gives. Conflating the two is the obvious way to break this.
  // A partner some of these species list and some do not, read out of the columns themselves:
  // naming one would be the snapshot pin again, and `teammate=X` asks who LISTS X, which is not
  // the question of who X lists -- Garchomp's own list can name a Pokémon whose list has
  // stopped naming Garchomp. The cards that list it are the whole answer, which is a stronger
  // thing to say than "more than none and no more than five": the second half of that was true
  // of any answer at all, since the box only holds five.
  const [partner, listing] = sharedPartner();
  ok("the battle data has a partner some of the box list and others do not", Boolean(partner),
    "without one, a teammate clause cannot be shown to filter rather than to pass everything");
  only(`teammate=${partner}`, ...(listing || []));
  const salamence = data.boxSearchSource(BOX[0], "Doubles");
  const picker = data.searchSource(data.byName.get("salamence"), "Doubles");
  ok("the teammate rows are the picker's own",
    JSON.stringify(salamence.rows("teammate")) === JSON.stringify(picker.rows("teammate")));
  // ...and they are the rows the expectation above was read from, for every card -- which is a
  // check on this file, not on the Box. The derivation reads the record of the FORM: 13 of the
  // 376 identities have a column of their own, an Alolan Ninetales among them, and the helper
  // this section replaced looked up the base species, which would quietly have answered for a
  // plain Ninetales. (A Mega is not a laddered identity, so its record IS the base species' and
  // a stone-holding card would not diverge here; the form is the case that bites.)
  const elsewhere = BOX.filter((card) =>
    JSON.stringify(data.boxSearchSource(card, "Doubles").rows("teammate").map((row) => row.label))
      !== JSON.stringify(columnOf(card, "teammates").map(([name]) => name)));
  ok("and every card's are the rows this section read", elsewhere.length === 0,
    elsewhere.map((card) => card.form || card.species).join(", "));
  // ...while the item rows are NOT.
  ok("the item rows are not", JSON.stringify(salamence.rows("held_item")) !== JSON.stringify(picker.rows("held_item")));
}

// --- 6. the awkward cases -----------------------------------------------------------------
{
  const blank = { species: "", form: "", item: "", ability: "", nature: "", bonuses: [], moves: [] };
  ok("a card with no species never matches", data.boxFilter("mence", "Doubles")(blank) === false);
  ok("...nor an empty-clause match", data.boxFilter("type=Dragon", "Doubles")(blank) === false);
  const unknown = set("Totallynotapokemon", "", "Leftovers", "Levitate", "Timid", [0, 0, 0, 0, 0, 0], ["Protect"]);
  const src = data.boxSearchSource(unknown, "Doubles");
  // "A page that cannot answer a field answers no to it, rather than answering 0 and making
  // dex=0 find everything" (builder/search-query.js). An unknown species has no stats at all.
  ok("an unknown species cannot answer a stat clause", typeof src.stat !== "function");
  ok("but what the player typed on the card still answers", src.learnset().includes("Protect")
    && src.abilities().includes("Levitate"));
  ok("and it is still filterable without crashing", data.boxFilter("item=Leftovers", "Doubles")(unknown) === true);
  // A set with no moves and no item answers no to those clauses rather than matching everything.
  const bare = set("Milotic", "", "", "", "Calm", [0, 0, 0, 0, 0, 0], []);
  ok("a bare card matches no item clause", data.boxFilter("item=Leftovers", "Doubles")(bare) === false);
  ok("a bare card matches no move clause", data.boxFilter("move=Scald", "Doubles")(bare) === false);
  ok("but still matches its own name", data.boxFilter("milotic", "Doubles")(bare) === true);
}

// --- 7. a stone holder is filtered as the card LABELS it ----------------------------------
// THE GAP THIS SUITE ORIGINALLY HAD, caught in the browser rather than here: every card above
// is a base form holding an ordinary item, so nothing exercised a Mega. A Box entry stores the
// BASE form plus the stone -- {pokemon: "Dragonite", form: "Dragonite", item: "Dragoninite"} --
// while the card is labelled by `setName`, which resolves the Mega, so the player reads
// "Dragonite-Mega" and its Mega stats. Reading the stored form made `spe>=120` skip the very
// card showing 120, and `byName` is keyed by the SHOWDOWN spelling, so looking up the app's own
// form name ("Mega Dragonite") silently fell through to the base species instead of failing.
{
  const mega = set("Dragonite", "Dragonite", "Dragoninite", "Multiscale", "Adamant", [32, 32, 2, 0, 0, 0], ["Dragon Claw", "Earthquake", "Extreme Speed", "Protect"]);
  const label = data.setName(mega);
  ok("the card is labelled with the Mega", /mega/i.test(label), label);
  const baseSpe = Number(data.byName.get("dragonite").row.stats.speed);
  const megaSpe = Number(data.byName.get("dragonitemega").row.stats.speed);
  ok("the Mega is faster than the base form in this game", megaSpe > baseSpe, `${megaSpe} vs ${baseSpe}`);

  const src = data.boxSearchSource(mega, "Doubles");
  ok("the box reads the form it BATTLES as", src.stat("speed") === megaSpe, `${src.stat("speed")} vs ${megaSpe}`);
  const match = (q) => data.boxFilter(q, "Doubles")(mega);
  ok("a stat clause the card satisfies matches it", match(`spe>=${megaSpe}`));
  ok("and one only the base form satisfies does not", match(`spe<${megaSpe}`) === false);
  // Both spellings, because the player may type either, and the base name must still work.
  ok("the Showdown spelling finds it", match("dragonite-mega"));
  ok("the app spelling finds it", match("mega dragonite"));
  ok("and the base name still finds it", match("dragonite"));
  // The Mega's typing, which the base form does not have, proves the identity really switched.
  const megaTypes = (data.byName.get("dragonitemega").row.types || []).map((t) => t.toLowerCase());
  ok("the Mega has a type to test", megaTypes.length > 0);
  for (const type of megaTypes) ok(`type=${type} finds it`, match(`type=${type}`));
  // And the stone itself is just its held item.
  ok("the stone is its held item", match("item=Dragoninite"));
  // A base-form card with no stone must NOT be read as its Mega.
  const plain = set("Dragonite", "Dragonite", "Leftovers", "Multiscale", "Adamant", [32, 32, 2, 0, 0, 0], ["Dragon Claw"]);
  ok("without the stone it stays the base form",
    data.boxSearchSource(plain, "Doubles").stat("speed") === baseSpe,
    String(data.boxSearchSource(plain, "Doubles").stat("speed")));
}

// --- 8. the page really binds it ----------------------------------------------------------
// A filter nothing calls is the failure mode worth a test of its own: every assertion above
// would pass with the input never rendered.
{
  const page = readFileSync(join(root, "builder", "builder-page.js"), "utf8");
  ok("renderBox builds the filter", page.includes("data.boxFilter(view.boxQuery"));
  ok("the query lives on the view, so a tab switch keeps it", /boxQuery: ""/.test(page));
  ok("typing re-fills the grid rather than the page", /addEventListener\("input", \(\) => \{ view\.boxQuery = input\.value; fill\(\); \}\)/.test(page));
  ok("and it offers the picker's own help card", page.includes("searchHelpCard()")
    && page.includes('from "./ui.js"') && /import \{[^}]*searchHelpCard[^}]*\} from "\.\/ui\.js"/.test(page));
  const css = readFileSync(join(root, "builder", "builder.css"), "utf8");
  ok("and the styles for it exist", css.includes(".bd-box-filter"));
}

console.log(`${checked} checked, ${failures.length} failed`);
for (const line of failures) console.log(`  FAIL ${line}`);
process.exit(failures.length ? 1 : 0);
