/**
 * POKEMON THE GAME HAS ANNOUNCED BUT THE LADDER HAS NOT SEEN YET.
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
 * learnable_moves/<name>.csv and pokemon(+_mini)/<name>.png in pokemon_champions_assets.
 */

/** `from` is the regulation's official start (YYYY-MM-DD). */
export const ANNOUNCED_POKEMON = [
  {
    regulation: "M-D",
    from: "2026-12-02",
    species: ["Heatran", "Dondozo", "Tatsugiri"]
  }
];

/**
 * What the announcement says that a metadata CSV cannot hold, keyed by the metadata
 * `saved_name` (the app's spelling: "Mega Heatran", not "Heatran-Mega").
 *
 * `pendingAbility` stands in for an Ability that has been described but not named, and is
 * only read while the form's metadata row has no Ability at all. Mega Tatsugiri's row now
 * carries the placeholder name "Unannounced Ability" instead (the Companion and the builder
 * need SOME name, or a Mega with no Ability falls back to its base form's Commander), with
 * the announced effect in the registries and in effect-descriptions.json. When the English
 * name is published, rename it in all three metadata copies, both registries and that file.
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
    note: "Dondozo is Tatsugiri's partner: when a Tatsugiri with Commander and an allied Dondozo are on the field together, Tatsugiri goes into Dondozo's mouth and Dondozo's Attack, Defense, Sp. Atk, Sp. Def and Speed each rise by 2 stages."
  },
  Tatsugiri: {
    megaForm: "Mega Tatsugiri",
    note: "Commander pairs Tatsugiri with an allied Dondozo in Doubles: Tatsugiri goes into Dondozo's mouth, where it cannot be targeted and does not act, and Dondozo's Attack, Defense, Sp. Atk, Sp. Def and Speed each rise by 2 stages. Tatsugiri comes in three forms (Curly, Droopy and Stretchy) with the same stats."
  },
  "Mega Tatsugiri": {
    megaStone: "Tatsugirinite",
    note: "Mega Tatsugiri's Ability is brand new and its English name has not been announced yet, so this site lists it as \"Unannounced Ability\". What it does is known: it raises Mega Tatsugiri's Sp. Atk by 1 stage when it enters battle."
  }
};

/** The announcement a species belongs to, or null when it is not listed. */
export function announcementFor(name) {
  const key = String(name || "").trim().toLowerCase();
  return ANNOUNCED_POKEMON.find((entry) => entry.species.some((species) => species.toLowerCase() === key)) || null;
}
