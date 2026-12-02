/**
 * POKEMON THE GAME HAS ADDED BUT THE LADDER HAS NOT SEEN YET.
 *
 * A profile page is written for every Pokemon with battle data, and only for those:
 * `generate-manifest.mjs` skips a species that has metadata but no usage. That is right
 * for the ladder and wrong for the one window search cares about most -- the days between
 * an announcement and the first snapshot, when everyone is searching "mega heatran pokemon
 * champions" and this site had nothing at that URL.
 *
 * So a species listed here gets a PREVIEW page while it has no battle data: typing,
 * Abilities, stats, Mega Evolution and learnable moves, all read from the same metadata
 * and learnable_moves CSVs every other page uses. The first harvest that carries the
 * species turns it into an ordinary usage page with no edit here -- the generator only
 * previews a listed species while `battleDataCsvs` is empty -- so an entry can stay in
 * this list after its regulation starts without doing anything.
 *
 * Adding the next batch: a new entry below, plus the species' metadata/<name>.csv,
 * learnable_moves/<name>.csv and pokemon(+_mini)/<name>.png in pokemon_champions_assets,
 * and a REGULATION_DETAILS entry for the regulation's own landing page.
 */

/** `from` is the regulation's official start (YYYY-MM-DD). */
export const ANNOUNCED_POKEMON = [
  {
    regulation: "M-D",
    from: "2026-12-02",
    // Serebii's Regulation M-D page, "Newly Useable Pokemon", in National Dex order. Heatran,
    // Dondozo and Tatsugiri were announced first (V573, 1 Dec 2026); the rest arrived with the
    // regulation itself (V574, 2 Dec 2026).
    species: [
      "Grumpig", "Flygon", "Zangoose", "Seviper", "Kecleon", "Regirock", "Regice", "Registeel",
      "Latias", "Latios", "Porygon-Z", "Heatran", "Regigigas", "Cryogonal", "Cobalion", "Terrakion",
      "Virizion", "Regieleki", "Regidrago", "Grafaiai", "Flamigo", "Dondozo", "Tatsugiri"
    ],
    // New FORMS of species the ladder already has, by their ladder (Showdown) name. Greninja's
    // Battle Bond form is filed in metadata/Greninja.csv as "Greninja Battle Bond"; the game
    // ranks it separately (658_1), so until the ladder carries it, it gets a preview page of its
    // own rather than a form page showing the ordinary Greninja's usage.
    forms: ["Greninja-Bond"]
  }
];

/**
 * What the announcement says that a metadata CSV cannot hold, keyed by the metadata
 * `saved_name` (the app's spelling: "Mega Heatran", not "Heatran-Mega").
 *
 * `pendingAbility` stands in for an Ability that has been described but not named, and is
 * only read while the form's metadata row has no Ability at all. Mega Tatsugiri's carried the
 * placeholder "Unannounced Ability" from 1 Dec 2026 until the game named it Special Order the
 * next day; it is renamed everywhere (metadata, both registries, effect-descriptions.json).
 */
export const ANNOUNCED_FORM_NOTES = {
  Heatran: {
    megaForm: "Mega Heatran",
    note: "From 2 December 2026 Flash Fire's boost stays with the Pokemon when it Mega Evolves, so a Heatran that absorbs a Fire-type move keeps that boost as Mega Heatran."
  },
  "Mega Heatran": {
    megaStone: "Heatranite",
    note: "With Water Compaction, every Water-type move that hits Mega Heatran raises its Defense by 2 stages. The Water hit itself still lands super effectively; what changes is how much the next physical hit does."
  },
  Dondozo: {
    note: "Dondozo is Tatsugiri's partner: when a Tatsugiri with Commander and an allied Dondozo are on the field together, Tatsugiri goes into Dondozo's mouth and Dondozo's Attack, Defense, Sp. Atk, Sp. Def and Speed each rise by 2 stages. Its signature move Order Up also raises one of Dondozo's stats while Tatsugiri is inside: Attack for Curly, Defense for Droopy, Speed for Stretchy."
  },
  Tatsugiri: {
    megaForm: "Mega Tatsugiri",
    note: "Commander pairs Tatsugiri with an allied Dondozo in Doubles: Tatsugiri goes into Dondozo's mouth, where it cannot be targeted and does not act, and Dondozo's Attack, Defense, Sp. Atk, Sp. Def and Speed each rise by 2 stages. Tatsugiri comes in three forms (Curly, Droopy and Stretchy) with the same stats, and each can Mega Evolve."
  },
  "Mega Tatsugiri": {
    megaStone: "Tatsugirinite",
    note: "Mega Tatsugiri's Ability is Special Order, which is new in Pokemon Champions: it raises Mega Tatsugiri's Sp. Atk by 1 stage when it enters battle. All three of Tatsugiri's forms Mega Evolve into a Mega Tatsugiri with the same stats."
  },
  Latias: {
    megaForm: "Mega Latias",
    note: "Latias and Latios join Pokemon Champions in Regulation M-D, and both can Mega Evolve. Latias learns Mist Ball, which has a 50% chance to lower the target's Sp. Atk."
  },
  "Mega Latias": {
    megaStone: "Latiasite",
    note: "Mega Latias keeps Levitate, so Ground-type moves still miss it, and gains 20 Attack, 30 Defense, 30 Sp. Atk and 20 Sp. Def over Latias at the same Speed."
  },
  Latios: {
    megaForm: "Mega Latios",
    note: "Latios learns Luster Purge, which has a 50% chance to lower the target's Sp. Def, and Mega Evolves with Latiosite."
  },
  "Mega Latios": {
    megaStone: "Latiosite",
    note: "Mega Latios keeps Levitate and gains 40 Attack, 20 Defense, 30 Sp. Atk and 10 Sp. Def over Latios at the same Speed."
  },
  "Greninja Battle Bond": {
    megaForm: "Mega Greninja",
    note: "Battle Bond Greninja has the same stats and look as Greninja. When it knocks out a target, Battle Bond raises its Attack, Sp. Atk and Speed by 1 stage, once per battle. It can still Mega Evolve into Mega Greninja by holding Greninjite, and Mega Greninja's Ability is Protean."
  },
  "Mega Greninja": {
    megaStone: "Greninjite"
  },
  Zangoose: {
    note: "Pokemon Champions doubles Toxic Boost: a poisoned Zangoose hits with twice its Attack, not the 1.5 times of the main series. Pair it with a Toxic Orb, new in the same regulation."
  },
  Regigigas: {
    note: "Slow Start halves Regigigas' Attack and Speed for its first five turns on the field, so it usually needs a partner that buys those turns."
  },
  Kecleon: {
    note: "Color Change makes Kecleon the type of each damaging move that hits it; Protean, its other Ability, makes it the type of the move it is about to use."
  },
  Flamigo: {
    note: "Costar copies its ally's stat changes when Flamigo enters battle, so it can arrive already boosted next to a partner that has set up."
  },
  Regieleki: {
    note: "Regieleki has the highest base Speed in Pokemon Champions, 200, and Transistor powers up its Electric-type moves by 30%."
  },
  Regidrago: {
    note: "Dragon's Maw powers up Regidrago's Dragon-type moves by 50%, and its signature move Dragon Energy loses power as Regidrago loses HP."
  },
  "Porygon-Z": {
    note: "Porygon-Z can run Adaptability, which raises its same-type attack bonus from 1.5 to 2 times, or Download, which raises Attack or Sp. Atk on entry depending on the opposing Pokemon's weaker defence."
  }
};

/** Punctuation and case do not identify a Pokemon: a metadata-only record is titled from its
 *  file ("Porygon Z" for Porygon-Z.csv), and an exact match skipped Porygon-Z's preview page. */
function announcementKey(name) {
  return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "");
}

/** The announcement a species or announced form belongs to, or null when it is not listed. */
export function announcementFor(name) {
  const key = announcementKey(name);
  if (!key) return null;
  return ANNOUNCED_POKEMON.find((entry) => [...entry.species, ...(entry.forms || [])]
    .some((listed) => announcementKey(listed) === key)) || null;
}

/**
 * The facts a regulation's own landing page states (/pokemon-champions-regulation-<x>/).
 *
 * Sourced from Serebii's ranked-battle page for the regulation (dates, season, newly usable
 * Pokemon and newly added items) and the 18 Nov 2026 balance-patch announcement. The Pokemon
 * list itself is NOT repeated here: it is ANNOUNCED_POKEMON plus `newForms`, so the landing
 * page and the preview pages cannot list different Pokemon.
 */
export const REGULATION_DETAILS = {
  "M-D": {
    from: "2026-12-02",
    to: "2027-03-03",
    seasons: [{ name: "M-9", from: "2026-12-02", to: "2027-01-06" }],
    summary: "Regulation M-D is the fourth ranked ruleset in Pokemon Champions, for Singles and Doubles alike. It adds the game's first Sub-Legendary Pokemon -- the Regis, Latias and Latios, Heatran and the Swords of Justice -- together with four new Mega Evolutions and eight new held items.",
    // Forms of species the ladder already had, which ANNOUNCED_POKEMON cannot list.
    newForms: [
      { saved_name: "Greninja Battle Bond", label: "Greninja (Battle Bond)", species: "Greninja",
        note: "Same stats and look as Greninja, with Battle Bond instead of Torrent or Protean. It can also Mega Evolve into Mega Greninja." }
    ],
    newMegas: [
      { form: "Mega Latias", stone: "Latiasite" },
      { form: "Mega Latios", stone: "Latiosite" },
      { form: "Mega Heatran", stone: "Heatranite" },
      { form: "Mega Tatsugiri", stone: "Tatsugirinite" }
    ],
    newItems: ["Choice Band", "Choice Specs", "Assault Vest", "Weakness Policy", "Toxic Orb", "Flame Orb", "Adrenaline Orb", "Mirror Herb"],
    // Abilities no Pokemon in the game had before this regulation.
    newAbilities: ["Special Order", "Battle Bond", "Costar", "Color Change", "Toxic Boost", "Slow Start",
      "Transistor", "Dragon's Maw", "Download", "Commander", "Water Compaction", "Water Veil", "Storm Drain"],
    // The first balance patch, which ships with Regulation M-D and applies in every regulation.
    balanceChanges: [
      ["Rock Slide", "Accuracy 90% to 95%; flinch chance 30% to 20%"],
      ["Screech, Metal Sound", "Accuracy 85% to 100%"],
      ["Steel Wing, Frost Breath", "Accuracy 90% to 100%"],
      ["Flash Fire", "The Fire boost now stays with the Pokemon when it Mega Evolves"],
      ["Stalwart", "Now also ignores the target's Substitute"],
      ["New moves for existing Pokemon", "Psych Up for Alakazam, Absol, Weavile, every Rotom and others; Play Rough for all seven Eeveelutions; Slack Off for Emboar; Roost for Beedrill and Hydreigon; Tailwind for Emolga; Wonder Room for Umbreon"]
    ]
  }
};

/** The regulation a landing page belongs to by slug, e.g. "pokemon-champions-regulation-m-d". */
export function regulationSlug(name) {
  return `pokemon-champions-regulation-${String(name || "").toLowerCase()}`;
}

/**
 * The regulation being played on `on` that added `names` -- any of them: a species, an announced
 * form, a new form, a new Mega, a held item or a Mega Stone -- as {regulation, from, slug}, or null.
 *
 * A preview page says "new in Regulation M-D" by construction. The first ladder snapshot that
 * carries the Pokemon turns that page into an ordinary usage page, and on 2 Dec 2026 that dropped
 * the regulation's name and the link to its landing page from every new Pokemon and item the
 * week people search for them. So the usage pages ask this. Only the regulation in force counts:
 * "new in M-D" is worth saying while M-D is played and stale once the next one is.
 */
export function newInCurrentRegulation(names, on = new Date()) {
  const keys = (Array.isArray(names) ? names : [names]).map(announcementKey).filter(Boolean);
  if (!keys.length) return null;
  for (const [regulation, details] of Object.entries(REGULATION_DETAILS)) {
    const from = Date.parse(`${details.from}T00:00:00Z`);
    const to = Date.parse(`${details.to}T00:00:00Z`);
    if (!(on.getTime() >= from && on.getTime() < to)) continue;
    const announced = ANNOUNCED_POKEMON.filter((entry) => entry.regulation === regulation);
    const added = [
      ...announced.flatMap((entry) => [...entry.species, ...(entry.forms || [])]),
      ...(details.newForms || []).map((form) => form.saved_name),
      ...(details.newMegas || []).flatMap((mega) => [mega.form, mega.stone]),
      ...(details.newItems || [])
    ].map(announcementKey);
    if (keys.some((key) => added.includes(key))) {
      return { regulation, from: details.from, slug: regulationSlug(regulation) };
    }
  }
  return null;
}

/** The ranked season being played on `on` ({name, from, to, regulation}), or null between
 *  seasons. Season days are UTC; `to` is the first day of the next season. */
export function currentSeason(on = new Date()) {
  for (const [regulation, details] of Object.entries(REGULATION_DETAILS)) {
    for (const season of details.seasons || []) {
      const from = Date.parse(`${season.from}T00:00:00Z`);
      const to = Date.parse(`${season.to}T00:00:00Z`);
      if (on.getTime() >= from && on.getTime() < to) return { ...season, regulation };
    }
  }
  return null;
}

/** Search terms for the season being played: "Pokemon Champions Season M-9". */
export function currentSeasonKeywords(on = new Date()) {
  const season = currentSeason(on);
  return season ? [`Pokemon Champions Season ${season.name}`, `Pokemon Champions ${season.name}`] : [];
}
