import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import {
  writeSeoPages, REGULATION_KEYWORDS, REGULATION_FOOTER_PATTERN, currentRegulation, regulationFooter,
} from "./seo-pages.mjs";
import { isArchivedSeason } from "./archived-seasons.mjs";
import { writePokemonSets } from "./pokemon-sets.mjs";
import { writeBuilderMeta, parseCSV } from "./builder-meta.mjs";
import { ANNOUNCED_FORM_NOTES, ANNOUNCED_POKEMON, REGULATION_DETAILS, announcementFor, currentSeasonKeywords, newInCurrentRegulation, regulationSlug } from "./new-pokemon.mjs";
import { stampAssets } from "./stamp-assets.mjs";

const assetRoot = "pokemon_champions_assets";
const cwd = process.cwd();
const assetRootPath = join(cwd, assetRoot);
const battleDir = join(assetRootPath, "battle_data");
const metadataDir = join(assetRootPath, "metadata");
const learnableMovesDir = join(assetRootPath, "learnable_moves");
const showdownSpeciesPath = join(cwd, "tools", "showdown-species.json");
const legacyNamesPath = join(cwd, "tools", "legacy-pokemon-names.json");
const effectDescriptionsPath = join(cwd, "tools", "effect-descriptions.json");
const defaultSeason = "Current";
const validFormats = new Set(["Doubles", "Singles"]);
const preferredFormatOrder = ["Doubles", "Singles"];
const siteUrl = "https://championsbattledata.com";
const siteName = "Pokemon Champions Battle Data";
const licenseUrl = `${siteUrl}/license.html`;
const statColumns = ["hp_points", "attack_points", "defense_points", "sp_atk_points", "sp_def_points", "speed_points"];
const categories = ["move", "held_item", "teammate", "stat_alignment", "stat_points", "ability"];
const statAliases = {
  hp: ["hp", "health"],
  attack: ["attack", "atk"],
  defense: ["defense", "def"],
  sp_attack: ["sp_attack", "spattack", "sp_atk", "spa", "spatk", "special_attack"],
  sp_defense: ["sp_defense", "spdefense", "sp_def", "spd", "spdef", "special_defense"],
  speed: ["speed", "spe"],
  base_stat_total: ["base_stat_total", "baseStatTotal", "bst", "total", "stats"]
};
const metadataAliases = {
  pokemon_name: ["pokemon_name", "base_name", "title", "name", "pokemon"],
  dex_number: ["dex_number", "dex", "national_dex"],
  base_dex_url: ["base_dex_url", "dex_url", "url"],
  image_path: ["image_path", "sprite", "sprite_path", "image"],
  form_name: ["saved_name", "form_name", "title", "name"],
  form_kind: ["form_kind", "form"],
  types: ["types", "type"],
  abilities: ["abilities", "ability"],
  hidden_ability: ["hidden_ability", "hidden", "hidden_abilities"]
};
const showdownRegionNames = {
  alolan: "Alola",
  galarian: "Galar",
  hisuian: "Hisui",
  paldean: "Paldea"
};

if (!existsSync(assetRootPath)) {
  console.error("Could not find pokemon_champions_assets/ in the current directory.");
  process.exit(1);
}
if (!existsSync(battleDir)) {
  console.error(`Expected ${assetRoot}/battle_data/ to exist.`);
  process.exit(1);
}

function normalizePath(path) {
  return String(path || "").replace(/\\/g, "/").split(sep).join("/").replace(/\/+/g, "/");
}

function titleCase(value) {
  return String(value || "")
    .replace(/[_-]+/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function recordKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(value) {
  return recordKey(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function apiNameKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function loadShowdownSpecies() {
  if (!existsSync(showdownSpeciesPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(showdownSpeciesPath, "utf8"));
    return Object.entries(raw || {}).map(([id, species]) => ({
      id,
      name: species?.name || id,
      baseSpecies: species?.baseSpecies || "",
      forme: species?.forme || "",
      formeOrder: Array.isArray(species?.formeOrder) ? species.formeOrder : []
    }));
  } catch (error) {
    console.warn(`Could not read tools/showdown-species.json: ${error.message}`);
    return [];
  }
}

const showdownSpecies = loadShowdownSpecies();
const showdownByKey = new Map();
for (const species of showdownSpecies) {
  for (const alias of [species.id, species.name]) {
    const key = apiNameKey(alias);
    if (key && !showdownByKey.has(key)) showdownByKey.set(key, species);
  }
}

/** tools/legacy-pokemon-names.json: the old labels the battle data used before
 *  it switched to Showdown spellings, and the old URLs built from them. */
function loadLegacyPokemonNames() {
  const empty = { teammateNames: { season: "", lastDate: "", names: {} }, catalogueNames: {}, retiredPageNames: [], retiredComparisonSlugs: [] };
  if (!existsSync(legacyNamesPath)) return empty;
  try {
    const raw = JSON.parse(readFileSync(legacyNamesPath, "utf8"));
    return {
      teammateNames: {
        season: String(raw?.teammateNames?.season || ""),
        lastDate: String(raw?.teammateNames?.lastDate || ""),
        names: raw?.teammateNames?.names || {}
      },
      catalogueNames: raw?.catalogueNames && typeof raw.catalogueNames === "object" ? raw.catalogueNames : {},
      retiredPageNames: Array.isArray(raw?.retiredPageNames) ? raw.retiredPageNames : [],
      retiredComparisonSlugs: Array.isArray(raw?.retiredComparisonSlugs) ? raw.retiredComparisonSlugs : []
    };
  } catch (error) {
    console.warn(`Could not read tools/legacy-pokemon-names.json: ${error.message}`);
    return empty;
  }
}

const legacyPokemonNames = loadLegacyPokemonNames();

function showdownSuffix(value) {
  return titleCase(value)
    .replace(/\bForme?\b/gi, "")
    .replace(/\bMode\b/gi, "")
    .replace(/\bPattern\b/gi, "")
    .replace(/\bFlower\b/gi, "")
    .replace(/\bBreed\b/gi, "")
    .replace(/\bVariety\b/gi, "")
    .replace(/\bPlumage\b/gi, "")
    .replace(/\bOf\b/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/Poke-Ball/gi, "Pokeball");
}

function showdownNameCandidates(name) {
  const raw = String(name || "").trim();
  if (!raw) return [];
  const candidates = [raw, raw.replace(/\s+/g, "-")];
  const add = (value) => {
    if (value) candidates.push(value);
  };

  // "<Species> Form <n>": the game's form index, which is Showdown's formeOrder
  // ("Floette Form 5" is Floette-Eternal, "Maushold Form 1" Maushold-Four).
  let match = raw.match(/^(.+?)\s+Form\s+(\d+)$/i);
  if (match) {
    const base = showdownByKey.get(apiNameKey(match[1]));
    const order = base && !base.baseSpecies ? base.formeOrder : [];
    const forme = order[Number(match[2])];
    // A formeOrder that lists a name twice cannot say which one was meant.
    if (forme && order.indexOf(forme) === order.lastIndexOf(forme)) add(forme);
  }

  match = raw.match(/^Mega\s+(.+?)(?:\s+([XYZ]))?$/i);
  if (match) {
    add(`${titleCase(match[1])}-Mega${match[2] ? `-${match[2].toUpperCase()}` : ""}`);
    // Showdown files the gendered Megas under the gender letter: the game's
    // single "Mega Meowstic" is Meowstic-M-Mega.
    if (!match[2]) add(`${titleCase(match[1])}-M-Mega`);
  }

  match = raw.match(/^(Alolan|Galarian|Hisuian|Paldean)\s+(.+)$/i);
  if (match) add(`${titleCase(match[2])}-${showdownRegionNames[match[1].toLowerCase()] || titleCase(match[1])}`);

  match = raw.match(/^Paldean\s+Tauros\s+(.+?)\s+Breed$/i);
  if (match) add(`Tauros-Paldea-${showdownSuffix(match[1])}`);

  match = raw.match(/^(.+?)\s+(Male|Female)$/i);
  if (match) add(match[2].toLowerCase() === "female" ? `${titleCase(match[1])}-F` : titleCase(match[1]));

  match = raw.match(/^(Fan|Frost|Heat|Mow|Wash)\s+Rotom$/i);
  if (match) add(`Rotom-${titleCase(match[1])}`);

  // Tatsugiri's sprites are filed "Tatsugiri Droopy Form" / "Tatsugiri Stretchy Form" while the
  // ladder names them Tatsugiri-Droopy / Tatsugiri-Stretchy (978_1 / 978_2): without this the
  // first harvest that ranks them would show the Curly form's icon for all three.
  match = raw.match(/^Tatsugiri\s+(Curly|Droopy|Stretchy)\s+Form$/i);
  if (match) add(match[1].toLowerCase() === "curly" ? "Tatsugiri" : `Tatsugiri-${titleCase(match[1])}`);

  // The app's "Greninja Battle Bond" is Showdown's Greninja-Bond, harvested as 658_1.
  match = raw.match(/^(.+?)\s+Battle\s+Bond$/i) || raw.match(/^Battle\s+Bond\s+(.+)$/i);
  if (match) add(`${titleCase(match[1])}-Bond`);

  match = raw.match(/^(.+?)\s+(Rainy|Snowy|Sunny)\s+Form$/i);
  if (match) add(`${titleCase(match[1])}-${titleCase(match[2])}`);

  match = raw.match(/^Aegislash\s+(Blade|Shield)\s+Forme$/i);
  if (match) add(match[1].toLowerCase() === "blade" ? "Aegislash-Blade" : "Aegislash");

  match = raw.match(/^(.+?)\s+Busted\s+Form$/i);
  if (match) add(`${titleCase(match[1])}-Busted`);

  match = raw.match(/^(.+?)\s+Hangry\s+Mode$/i);
  if (match) add(`${titleCase(match[1])}-Hangry`);

  match = raw.match(/^Palafin\s+(Hero|Zero)\s+Form$/i);
  if (match) add(match[1].toLowerCase() === "hero" ? "Palafin-Hero" : "Palafin");

  match = raw.match(/^(Polteageist|Sinistcha)\s+(.+?)\s+Form$/i);
  if (match) add(`${titleCase(match[1])}-${showdownSuffix(match[2])}`);

  match = raw.match(/^Gourgeist\s+(.+?)\s+Variety$/i);
  if (match) add(`Gourgeist-${showdownSuffix(match[1]).replace(/^Jumbo$/i, "Super")}`);

  match = raw.match(/^Lycanroc\s+(.+?)\s+Form$/i);
  if (match) add(`Lycanroc-${showdownSuffix(match[1])}`);

  match = raw.match(/^Vivillon\s+(.+?)\s+Pattern$/i);
  if (match) add(`Vivillon-${showdownSuffix(match[1])}`);

  match = raw.match(/^Florges\s+(.+?)\s+Flower$/i);
  if (match) add(match[1].toLowerCase() === "red" ? "Florges" : `Florges-${showdownSuffix(match[1])}`);

  match = raw.match(/^Furfrou\s+Natural\s+Form$/i);
  if (match) add("Furfrou");

  match = raw.match(/^Maushold\s+Family\s+Of\s+(Three|Four)$/i);
  if (match) add(match[1].toLowerCase() === "four" ? "Maushold-Four" : "Maushold");

  match = raw.match(/^Alcremie\s+(.+)$/i);
  if (match && raw.toLowerCase() !== "alcremie") add(`Alcremie-${showdownSuffix(match[1])}`);

  match = raw.match(/^(.+?)\s+(Antique|Masterpiece)\s+Form$/i);
  if (match) add(`${titleCase(match[1])}-${showdownSuffix(match[2])}`);

  // Tried last, after every specific rule above: drop the form-noise words the
  // game's own labels carry and hyphenate the rest, which turns e.g.
  // "Toxtricity Low Key Form" into "Toxtricity-Low-Key".
  add(showdownSuffix(raw));

  return unique(candidates);
}

/** Keys an asset filed under `name` should answer to.  Its own spelling first,
 *  then its Showdown name -- so "Gourgeist Jumbo Variety.png" is still found
 *  now the battle data calls that Pokemon "Gourgeist-Super".  The base species
 *  is deliberately NOT registered: a forme must not claim the species' key. */
function registrationKeys(name, keyFn) {
  const keys = [keyFn(name)];
  const species = resolveShowdownSpecies([name]);
  if (species) keys.push(keyFn(species.name));
  return unique(keys);
}

/** Keys to try when looking an asset up, most specific first.  The base
 *  species comes last so a forme with no assets of its own -- Floette-Eternal,
 *  Maushold-Four -- still shows the species' sprite and stats instead of
 *  nothing at all. */
function lookupKeys(name, keyFn) {
  const keys = [keyFn(name)];
  const species = resolveShowdownSpecies([name]);
  if (species) {
    keys.push(keyFn(species.name));
    if (species.baseSpecies) keys.push(keyFn(species.baseSpecies));
  }
  return unique(keys.filter(Boolean));
}

const showdownResolveCache = new Map();

function resolveShowdownName(name) {
  const raw = String(name || "").trim();
  if (!raw) return null;
  if (showdownResolveCache.has(raw)) return showdownResolveCache.get(raw);
  let found = null;
  for (const candidate of showdownNameCandidates(raw)) {
    found = showdownByKey.get(apiNameKey(candidate)) || null;
    if (found) break;
  }
  showdownResolveCache.set(raw, found);
  return found;
}

function resolveShowdownSpecies(names) {
  for (const name of names) {
    const match = resolveShowdownName(name);
    if (match) return match;
  }
  return null;
}

/** Whether the old OCR-era teammate labels apply to a snapshot of this day. */
function legacyTeammateNamesApply(season, date) {
  const scope = legacyPokemonNames.teammateNames;
  if (!scope.season || season !== scope.season) return false;
  const day = parseDailyDate(date);
  const last = parseDailyDate(scope.lastDate);
  return day !== null && last !== null && day <= last;
}

/** The one Showdown name for any Pokemon name read from a battle-data file:
 *  a teammate cell, the file's own 'pokemon' column, or its file name.
 *
 *  `context` is the {season, date} the name came from.  The M6 days captured
 *  before the switch to Showdown spellings (2026-09-14) still carry old
 *  labels, and for those days the recorded meaning of each label wins over the
 *  generic resolver: there "Alolan Persian" was the Kantonian Persian and
 *  "Persian Form 1" the Alolan one, and 11_09 filed Floette-Eternal and
 *  Maushold-Four as plain "Floette" and "Maushold" -- valid Showdown names
 *  the resolver would keep, which made /meta/ read one Pokemon as two.
 *  Everywhere else the name is resolved against Showdown, so a real "Alolan
 *  Persian" stays Alolan and an older season's "Maushold" stays as it is. */
function canonicalPokemonName(name, context = {}) {
  const raw = String(name || "").trim();
  if (!raw) return raw;
  const legacy = legacyPokemonNames.teammateNames.names;
  if (legacyTeammateNamesApply(context.season, context.date) && Object.prototype.hasOwnProperty.call(legacy, raw)) {
    return legacy[raw];
  }
  return resolveShowdownName(raw)?.name || raw;
}

function csvFilesRecursive(dir) {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) files.push(...csvFilesRecursive(fullPath));
    else if (extname(entry).toLowerCase() === ".csv") files.push(fullPath);
  }
  return files;
}

function normalizeHeader(value) {
  return String(value || "").replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function readField(row, aliases) {
  if (!row) return "";
  const keys = Array.isArray(aliases) ? aliases : [aliases];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key) && row[key] !== null && row[key] !== undefined && row[key] !== "") return row[key];
  }
  const normalized = new Map(Object.entries(row).map(([key, value]) => [normalizeHeader(key), value]));
  for (const key of keys) {
    const value = normalized.get(normalizeHeader(key));
    if (value !== null && value !== undefined && value !== "") return value;
  }
  return "";
}

function metadataNumber(row, canonicalKey, aliases = []) {
  return numberOrNull(readField(row, [canonicalKey, ...(aliases || [])]));
}

function metadataStatValue(row, canonicalKey) {
  return metadataNumber(row, canonicalKey, statAliases[canonicalKey] || [canonicalKey]);
}

function splitTypes(value) {
  return unique(String(value || "").split(/[\/|,]/).map((type) => titleCase(type.trim())).filter(Boolean));
}

function unique(values) {
  return [...new Set(values.filter((value) => value !== null && value !== undefined && value !== ""))];
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function numberOrZero(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function parsePercent(value) {
  if (!value) return null;
  const parsed = Number(String(value).replace("%", ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function battleInfoFromPath(fullPath) {
  const rel = normalizePath(relative(battleDir, fullPath));
  const parts = rel.split("/").filter(Boolean);
  if (parts.length >= 4 && /^\d{2}_\d{2}_\d{4}$/.test(parts[1]) && validFormats.has(titleCase(parts[2]))) {
    return { season: parts[0], date: parts[1], format: titleCase(parts[2]), daily: true };
  }
  if (parts.length >= 3 && validFormats.has(titleCase(parts[1]))) {
    return { season: parts[0], format: titleCase(parts[1]) };
  }
  if (parts.length > 1 && validFormats.has(titleCase(parts[0]))) return { season: "Current", format: titleCase(parts[0]) };
  return { season: "Current", format: "Battle" };
}

function seasonNumber(value) {
  const match = String(value || "").match(/\bM-?(\d+)\b/i);
  return match ? Number(match[1]) : null;
}

function compareSeason(a, b) {
  if (a === "Current") return -1;
  if (b === "Current") return 1;
  if (a === defaultSeason) return -1;
  if (b === defaultSeason) return 1;
  const an = seasonNumber(a);
  const bn = seasonNumber(b);
  if (an !== null && bn !== null) return bn - an;
  if (an !== null) return -1;
  if (bn !== null) return 1;
  return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true, sensitivity: "base" });
}

function parseDailyDate(value) {
  const match = String(value || "").match(/^(\d{2})_(\d{2})_(\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(day));
}

function compareDailySource(a, b) {
  const ad = parseDailyDate(a.date);
  const bd = parseDailyDate(b.date);
  if (ad !== null && bd !== null && ad !== bd) return bd - ad;
  if (ad !== null && bd === null) return -1;
  if (ad === null && bd !== null) return 1;
  return compareSeason(a.season, b.season) || compareFormat(a, b);
}

function normalizeMetadataRow(row) {
  const types = splitTypes(readField(row, metadataAliases.types));
  const baseName = readField(row, ["base_name", "pokemon_name", "pokemon", "title", "name"]) || "";
  const savedName = readField(row, ["saved_name", "form_name", "title", "name"]) || baseName || "Unknown form";
  const title = readField(row, ["title"]) || savedName;
  const formKind = readField(row, metadataAliases.form_kind) || "";
  // saved_name stays the app's own spelling: it is the API contract and the
  // key the sprite and learnset files are filed under.  showdown_name is what
  // every page shows, and the profile URL is built from it, so "Mega Charizard
  // X" lives at /pokemon/charizard-mega-x/ next to the battle-data pages.
  // The app catalogue's only Floette is the ladder's Floette-Eternal (and its
  // Maushold is Maushold-Four), so that row is named, and filed, as the
  // battle-data Pokemon it is instead of getting a page of its own.
  const catalogueName = Object.prototype.hasOwnProperty.call(legacyPokemonNames.catalogueNames, savedName) ? legacyPokemonNames.catalogueNames[savedName] : "";
  const showdownName = catalogueName || resolveShowdownSpecies([savedName])?.name || savedName;
  const slug = slugify(showdownName);
  const legacySlug = slugify(savedName);
  const normalized = {
    pokemon_name: baseName,
    title,
    dex_number: metadataNumber(row, "dex_number", metadataAliases.dex_number),
    base_dex_url: readField(row, metadataAliases.base_dex_url) || "",
    image_path: normalizePath(readField(row, metadataAliases.image_path) || ""),
    form_name: savedName,
    saved_name: savedName,
    showdown_name: showdownName,
    slug,
    ...(legacySlug && legacySlug !== slug ? { legacy_slug: legacySlug } : {}),
    form_kind: formKind || (savedName === baseName ? "Base" : "Form"),
    types,
    types_raw: readField(row, metadataAliases.types) || "",
    abilities: readField(row, metadataAliases.abilities) || "",
    hidden_ability: readField(row, metadataAliases.hidden_ability) || ""
  };
  Object.keys(statAliases).forEach((key) => {
    normalized[key] = metadataStatValue(row, key);
  });
  return normalized;
}

/** One battle-data CSV row.  `context` is the {season, date} of the file it
 *  came from: teammate cells are Pokemon names too, and the OCR-era days wrote
 *  them in the app's old spelling ("Basculegion Male"), so they are brought to
 *  the Showdown name the rest of the data uses.  Without that, comparing an
 *  old day against a new one reads one Pokemon as two -- "Basculegion Male"
 *  dropped out, "Basculegion" new. */
function normalizeBattleRow(row, context = {}) {
  const columnPosition = numberOrNull(readField(row, ["column_position", "columnPosition", "columnposition"]));
  const category = readField(row, ["category"]) || "";
  const rawName = readField(row, ["name"]) || "";
  const pokemonName = readField(row, ["pokemon"]) || "";
  const normalized = {
    // The file's own Pokemon, named like its teammates: the dated old labels
    // apply only inside their M6 window, so an older season's "Alolan
    // Persian" is still the Alolan one.
    pokemon: pokemonName ? canonicalPokemonName(pokemonName, context) : "",
    column_position: columnPosition,
    position: columnPosition ?? numberOrNull(readField(row, ["position", "pos"])),
    category,
    rank: numberOrNull(readField(row, ["rank"])),
    name: category === "teammate" ? canonicalPokemonName(rawName, context) : rawName,
    percentage: readField(row, ["percentage"]) || "",
    percentage_value: parsePercent(readField(row, ["percentage"])),
    stat_up: readField(row, ["stat_up"]) || "",
    stat_down: readField(row, ["stat_down"]) || ""
  };
  for (const key of statColumns) normalized[key] = numberOrNull(readField(row, [key]));
  return normalized;
}

function rowLabel(row) {
  if (!row) return "";
  if (row.name) return row.name;
  if (row.category === "stat_points") {
    const labels = ["HP", "Atk", "Def", "SpA", "SpD", "Spe"];
    return statColumns.map((key, index) => `${labels[index]} ${row[key] ?? "—"}`).join(" / ");
  }
  return "";
}

function compactBattleRow(row) {
  const compact = {
    pokemon: row.pokemon,
    column_position: row.column_position,
    position: row.position,
    category: row.category,
    rank: row.rank,
    name: row.name,
    percentage: row.percentage,
    percentage_value: row.percentage_value,
    stat_up: row.stat_up,
    stat_down: row.stat_down
  };
  for (const key of statColumns) {
    if (row[key] !== null && row[key] !== undefined) compact[key] = row[key];
  }
  return compact;
}

function battleSummary(rows) {
  const summary = { top: {}, values: {}, rows: [] };
  for (const category of categories) {
    const ranked = rows.filter((row) => row.category === category).sort((a, b) => {
      const rankDelta = numberOrZero(a.rank) - numberOrZero(b.rank);
      if (rankDelta) return rankDelta;
      return numberOrZero(b.percentage_value) - numberOrZero(a.percentage_value);
    });
    const usageSorted = [...ranked].sort((a, b) => {
      const usageDelta = numberOrZero(b.percentage_value) - numberOrZero(a.percentage_value);
      if (usageDelta) return usageDelta;
      return numberOrZero(a.rank) - numberOrZero(b.rank);
    });
    if (usageSorted[0]) summary.top[category] = compactBattleRow(usageSorted[0]);
    summary.values[category] = unique(ranked.map(rowLabel).filter(Boolean));
    summary.rows.push(...ranked.map(compactBattleRow));
  }
  // THE RANK, named. It was only ever reachable by scanning `rows` for the game's own
  // `column_position` and taking the smallest, which is what `lightweightBattleSummary` does
  // for the index -- so `summary.battleSummary.<season>.<format>.position` did not exist and
  // an API consumer had to know that detail to find a rank at all. Same figure, said out loud.
  const positions = summary.rows
    .map((row) => numberOrNull(row.column_position ?? row.position))
    .filter((value) => Number.isFinite(value) && value > 0);
  summary.position = positions.length ? Math.min(...positions) : null;
  return summary;
}

function lightweightBattleSummary(summary) {
  const rows = summary?.rows || [];
  const positions = rows
    .map((row) => numberOrNull(row.column_position ?? row.position))
    .filter((value) => Number.isFinite(value));
  const statChanges = Object.fromEntries(rows
    .filter((row) => row.category === "stat_alignment" && row.name)
    .map((row) => [row.name, { stat_up: row.stat_up || "", stat_down: row.stat_down || "" }]));
  return {
    top: summary?.top || {},
    values: summary?.values || {},
    position: positions.length ? Math.min(...positions) : null,
    statChanges
  };
}

function lightweightPokemonRecord(record) {
  const battleSummaryBySeason = {};
  for (const [season, formats] of Object.entries(record.summary?.battleSummary || {})) {
    battleSummaryBySeason[season] = {};
    for (const [format, summary] of Object.entries(formats || {})) {
      battleSummaryBySeason[season][format] = lightweightBattleSummary(summary);
    }
  }
  const { dailyBattleSummary, ...summary } = record.summary || {};
  return {
    ...record,
    summary: {
      ...summary,
      ...(summary.forms ? { forms: summary.forms.map(flagAnnouncedForm) } : {}),
      battleSummary: battleSummaryBySeason
    }
  };
}

/** A form the game announced and the ladder has not ranked yet (Greninja's Battle Bond form) has
 *  a preview page of its own. Flag it in the index, so the Explorer opens that page instead of its
 *  species' usage under the form's name (app.js findProfileRecordBySlug and the forms table). */
let announcedRecordKeys = null;
function flagAnnouncedForm(form) {
  announcedRecordKeys ||= new Set(announcedPokemon.map((record) => recordKey(record.name)));
  const key = recordKey(form?.showdown_name || "");
  return key && announcedRecordKeys.has(key) ? { ...form, announced: true } : form;
}

function apiSecondaryAliases(record) {
  const primary = record.summary?.primary || {};
  return unique([
    record.showdownName,
    primary.pokemon_name,
    primary.base_name,
    primary.saved_name,
    primary.form_name,
    primary.title
  ]);
}

/* Held-item and Ability effect text for the profile pages' click-to-open
 * descriptions, published as one small file.
 *
 * `tools/effect-descriptions.json` is the hand-kept source, like
 * `tools/showdown-species.json`: a name that is not in it has no effect text on
 * file, and the page says so rather than guessing. Everything is written to one
 * `data/descriptions.json` so ~2,700 generated pages share a single fetch
 * instead of carrying a copy each. */
function writeEffectDescriptions() {
  if (!existsSync(effectDescriptionsPath)) return { items: 0, abilities: 0 };
  const raw = JSON.parse(readFileSync(effectDescriptionsPath, "utf8"));
  const clean = (source) => Object.fromEntries(
    Object.entries(source || {})
      .filter(([name, text]) => name && String(text || "").trim())
      .map(([name, text]) => [name, String(text).trim()])
      .sort(([a], [b]) => a.localeCompare(b))
  );
  const payload = { items: clean(raw.items), abilities: clean(raw.abilities) };
  mkdirSync(join(cwd, "data"), { recursive: true });
  writeFileSync(join(cwd, "data", "descriptions.json"), `${JSON.stringify(payload)}\n`);
  return { items: Object.keys(payload.items).length, abilities: Object.keys(payload.abilities).length };
}

function writeApiData(manifest) {
  const apiDir = join(cwd, "data", "api");
  const pokemonDir = join(apiDir, "pokemon");
  if (existsSync(apiDir)) rmSync(apiDir, { recursive: true, force: true });
  mkdirSync(pokemonDir, { recursive: true });

  const aliases = {};
  for (const record of manifest.pokemon) {
    const slug = record.slug || slugify(record.battleName || record.name);
    writeFileSync(join(pokemonDir, `${slug}.json`), `${JSON.stringify(record)}\n`);
    for (const alias of unique([record.name, record.battleName, record.slug, slug, record.showdownId, record.showdownName])) {
      const key = apiNameKey(alias);
      if (key) aliases[key] = slug;
    }
  }

  const secondaryAliasTargets = new Map();
  for (const record of manifest.pokemon) {
    const slug = record.slug || slugify(record.battleName || record.name);
    for (const alias of apiSecondaryAliases(record)) {
      const key = apiNameKey(alias);
      if (!key || aliases[key]) continue;
      if (!secondaryAliasTargets.has(key)) secondaryAliasTargets.set(key, new Set());
      secondaryAliasTargets.get(key).add(slug);
    }
  }
  for (const [key, slugs] of secondaryAliasTargets) {
    if (slugs.size === 1) aliases[key] = [...slugs][0];
  }

  // A RANK, NOT A POKEMON. /api/pokemon/<name> answers "what is this species doing", and
  // the question people actually bring to a ladder is the other way round: "who is at
  // position 7". Reaching that through the species endpoint means one request per species
  // and then a client-side sort, so the ordering is published directly -- one file, every
  // season and both formats, served to callers by functions/api/rankings/index.js.
  //
  // It carries the ordinal and the names needed to follow it up, and NOT a usage
  // percentage: the battle data has no species-level percentage to carry. `position` comes
  // from the game's own column order, which is the ranking.
  const rankings = {};
  for (const record of manifest.pokemon) {
    const slug = record.slug || slugify(record.battleName || record.name);
    for (const [season, formats] of Object.entries(record.summary?.battleSummary || {})) {
      for (const [format, summary] of Object.entries(formats || {})) {
        // Two shapes reach here depending on which record this is: the lightweight one carries
        // `position` outright, the full one carries `rows` and the position lives on them as
        // the game's own `column_position`. Both are read, because keying on only the first
        // produced a rankings file with zero entries and no error -- the quietest possible
        // failure. `Math.min` matches what `lightweightBattleSummary` does.
        const positions = [Number(summary?.position), ...(summary?.rows || [])
          .map((row) => Number(row?.column_position ?? row?.position))]
          .filter((value) => Number.isFinite(value) && value > 0);
        if (!positions.length) continue;
        const position = Math.min(...positions);
        rankings[season] ||= {};
        rankings[season][format] ||= [];
        rankings[season][format].push({
          position,
          name: record.name,
          battleName: record.battleName || record.name,
          slug,
          showdownId: record.showdownId || ""
        });
      }
    }
  }
  // Ordered once here rather than by every caller. The name breaks a tie so the list is
  // stable between two builds of the same data.
  for (const formats of Object.values(rankings)) {
    for (const list of Object.values(formats)) {
      list.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    }
  }
  const rankingFormats = unique(Object.values(rankings).flatMap((formats) => Object.keys(formats))).sort();
  writeFileSync(join(apiDir, "rankings.json"), `${JSON.stringify({
    generatedAt: manifest.generatedAt,
    dataVersion: manifest.dataVersion,
    seasons: Object.keys(rankings).sort(compareSeason),
    formats: rankingFormats,
    counts: Object.fromEntries(Object.entries(rankings).map(([season, formats]) =>
      [season, Object.fromEntries(Object.entries(formats).map(([format, list]) => [format, list.length]))])),
    rankings
  })}\n`);
  writeFileSync(join(apiDir, "lookup.json"), `${JSON.stringify({
    generatedAt: manifest.generatedAt,
    dataVersion: manifest.dataVersion,
    aliases
  })}\n`);
  writeFileSync(join(apiDir, "index.json"), `${JSON.stringify({
    ...manifest,
    pokemon: manifest.pokemon.map(lightweightPokemonRecord)
  })}\n`);
}

const regionalFormPattern = /\b(hisuian|alolan|galarian|paldean)\b/i;

/** Mirrors app.js displayNameForBattleName -- the label the explorer shows.
 *  Kept only as a secondary label in the meta lookup: it collapses forms
 *  (four Rotom entries all become "Rotom"), which a ranking table cannot
 *  afford, so /meta/ labels rows with the battle name instead. */
function baseDisplayName(battleName, primary) {
  const baseName = String(primary?.pokemon_name || primary?.base_name || "").trim();
  if (baseName && !regionalFormPattern.test(battleName || "")) return baseName;
  return battleName;
}

/** One ranked day of one format, keyed by the battle name used in the CSVs.
 *  Every row keeps the rank it was captured at as its trailing element --
 *  see the "partial" comment below for why /meta/ needs that. */
function snapshotFromFolder(folder, context = {}) {
  const pokemon = {};
  for (const file of readdirSync(folder).filter((name) => extname(name).toLowerCase() === ".csv").sort()) {
    const parsed = parseCSV(readFileSync(join(folder, file), "utf8"));
    const rows = parsed.map((row) => normalizeBattleRow(row, context)).filter((row) => row.category);
    if (!rows.length) continue;
    rows.sort((a, b) => numberOrZero(a.rank) - numberOrZero(b.rank));
    const entry = { position: rows[0].column_position };
    const ranksByCategory = {};
    for (const row of rows) {
      const category = row.category;
      (ranksByCategory[category] ||= []).push(row.rank);
      let cells;
      if (category === "stat_points") cells = [row.percentage_value, ...statColumns.map((key) => row[key] ?? null)];
      else if (category === "stat_alignment") cells = [row.name, row.percentage_value, row.stat_up || "", row.stat_down || ""];
      else if (category === "teammate") cells = [row.name];
      else cells = [row.name, row.percentage_value];
      (entry[category] ||= []).push([...cells, row.rank]);
    }
    // A snapshot row's ranks should run 1..N; when they don't (about one in six
    // daily move lists is missing its opening ranks), flag the category so
    // /meta/ can tell "this entry left the top 10" apart from "this day never
    // captured it" instead of reading a missing rank 1 as a 99% collapse.
    const partial = Object.keys(ranksByCategory).filter((category) => {
      const captured = ranksByCategory[category].filter((rank) => rank !== null && rank !== undefined);
      return captured.length !== ranksByCategory[category].length ||
        !captured.every((rank, index) => rank === index + 1);
    }).sort();
    if (partial.length) entry.partial = partial;
    // Key by the Showdown name rather than by whatever that day's CSV said.
    // Historical snapshots still carry the old labels ("Gourgeist Jumbo
    // Variety", "Alolan Raichu"), and /meta/ looks rows up by the name the
    // current data uses -- without this, every renamed Pokemon's trend line
    // would stop at the day of the rename.
    const rawName = parsed.find((row) => readField(row, ["category"]))?.pokemon || basename(file, ".csv");
    const canonical = canonicalPokemonName(rawName, context);
    pokemon[Object.prototype.hasOwnProperty.call(pokemon, canonical) ? rawName : canonical] = entry;
  }
  return pokemon;
}

/** Daily meta-trend snapshots for /meta/ -- the historical counterpart to
 *  battleSummary/dailyBattleSummary above, which only ever compare against
 *  "the current day". Keep tools/build_meta_trends.py (the no-Node fallback
 *  used when this can't run) producing the same shape if either changes. */
function writeMetaTrends(pokemonRecords) {
  const metaDir = join(cwd, "data", "meta");
  if (existsSync(metaDir)) rmSync(metaDir, { recursive: true, force: true });
  mkdirSync(metaDir, { recursive: true });

  const lookup = {};
  for (const record of pokemonRecords) {
    const battleName = record.battleName || record.name;
    const primary = record.summary?.primary || {};
    const info = {
      name: battleName,
      baseName: baseDisplayName(battleName, primary),
      slug: record.slug || "",
      sprite: record.summary?.sprite || primary.image_path || "",
      types: record.summary?.types || primary.types || [],
      // The learnable_moves file stem, which keeps the app's spelling
      // ("Basculegion Male"): /meta/ reads move types from it.
      learnset: learnsetFor(battleName)?.stem || ""
    };
    lookup[battleName] = info;
    // Also answer to the Showdown spelling, which is how snapshotFromFolder
    // keys a day's rows.
    if (record.showdownName && !lookup[record.showdownName]) lookup[record.showdownName] = info;
  }

  // Old spelling -> Showdown name, for links and cached snapshots that still
  // carry an old label.  A label that means two different Pokemon depending on
  // the season ("Alolan Persian") is left out rather than guessed.
  const aliasTargets = new Map();
  const addAlias = (from, to) => {
    if (!from || !to || from === to) return;
    if (!aliasTargets.has(from)) aliasTargets.set(from, new Set());
    aliasTargets.get(from).add(to);
  };
  for (const [from, to] of Object.entries(legacyPokemonNames.teammateNames.names)) addAlias(from, to);
  for (const record of pokemonRecords) {
    for (const form of record.summary?.forms || []) addAlias(form.saved_name, form.showdown_name);
  }
  const aliases = Object.fromEntries([...aliasTargets]
    .filter(([, targets]) => targets.size === 1)
    .map(([from, targets]) => [from, [...targets][0]])
    // Plain code-point order, which tools/build_meta_trends.py reproduces.
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

  const seasons = [];
  let written = 0;
  for (const season of battleDataFolders) {
    const seasonDir = join(battleDir, season);
    const dates = readdirSync(seasonDir)
      .filter((name) => /^\d{2}_\d{2}_\d{4}$/.test(name) && statSync(join(seasonDir, name)).isDirectory())
      .sort((a, b) => (parseDailyDate(b) ?? 0) - (parseDailyDate(a) ?? 0));
    const formats = [];
    for (const date of dates) {
      for (const format of preferredFormatOrder) {
        const folder = join(seasonDir, date, format);
        if (!existsSync(folder)) continue;
        const snapshot = snapshotFromFolder(folder, { season, date });
        if (!Object.keys(snapshot).length) continue;
        const outDir = join(metaDir, season, date);
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, `${format}.json`), `${JSON.stringify({ season, date, format, generatedAt, pokemon: snapshot })}\n`);
        written += 1;
        if (!formats.includes(format)) formats.push(format);
      }
    }
    if (dates.length && formats.length) seasons.push({ season, dates, formats });
  }

  writeFileSync(join(metaDir, "index.json"), `${JSON.stringify({ generatedAt, dataVersion, assetRoot, seasons, pokemon: lookup, aliases })}\n`);
  console.log(`Wrote ${written} meta snapshot(s) across ${seasons.length} season(s) to data/meta/.`);
}

function compareFormat(a, b) {
  const ai = preferredFormatOrder.indexOf(a.format || a);
  const bi = preferredFormatOrder.indexOf(b.format || b);
  if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  return String(a.format || a).localeCompare(String(b.format || b));
}

const records = new Map();
const metadataBySavedName = new Map();
function ensureRecord(key, fallbackName = "") {
  if (!records.has(key)) records.set(key, { key, name: titleCase(fallbackName || key), metadataCsv: null, metadataRows: [], battleDataCsvs: [], battleSummary: {}, dailyBattleSummary: {}, learnableMoveNames: [] });
  const record = records.get(key);
  if (fallbackName && (!record.name || record.name === titleCase(key))) record.name = titleCase(fallbackName);
  return record;
}

for (const file of csvFilesRecursive(metadataDir)) {
  const rows = parseCSV(readFileSync(file, "utf8"));
  const inferredName = readField(rows[0], ["base_name", "pokemon_name", "pokemon", "title", "name"]) || basename(file, ".csv");
  const key = recordKey(inferredName || basename(file, ".csv"));
  const record = ensureRecord(key, inferredName);
  record.metadataCsv = normalizePath(relative(cwd, file));
  record.metadataRows = rows.map(normalizeMetadataRow);
  for (const row of record.metadataRows) {
    const savedName = row.saved_name || row.form_name;
    const entry = { metadataCsv: record.metadataCsv, metadataRows: record.metadataRows };
    if (savedName) {
      const [own, ...aliases] = registrationKeys(savedName, recordKey);
      if (own) metadataBySavedName.set(own, entry);
      // The species name too, claimed only if nothing else has it: a metadata
      // file may not carry a row for the exact forme the battle data uses
      // (Vivillon.csv lists only Icy Snow), and the file still holds that
      // species' types and stats.
      for (const alias of [...aliases, recordKey(row.pokemon_name)]) {
        if (alias && !metadataBySavedName.has(alias)) metadataBySavedName.set(alias, entry);
      }
    }
  }
}

// Learnsets are filed under the app's own spelling ("Basculegion Male.csv",
// "Alolan Ninetales.csv") while records are named the Showdown way, so each
// file answers to its own name first and to its Showdown name only when no
// other file claims that.  Records pick theirs up after the battle data is read.
const learnsetByKey = new Map();
if (existsSync(learnableMovesDir)) {
  // Stem order decides which file claims a shared key, so it is fixed here
  // (code-point order, as tools/build_meta_trends.py sorts) rather than left
  // to the file system.
  const learnsets = csvFilesRecursive(learnableMovesDir).map((file) => {
    const stem = basename(file, ".csv");
    const rows = parseCSV(readFileSync(file, "utf8"));
    // `rows` is kept whole for the preview pages, which print the learnset as a table.
    return { stem, rows, moveNames: unique(rows.map((row) => readField(row, ["move_name", "move", "name"])).filter(Boolean)) };
  }).sort((a, b) => (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0));
  for (const learnset of learnsets) learnsetByKey.set(recordKey(learnset.stem), learnset);
  for (const learnset of learnsets) {
    for (const key of registrationKeys(learnset.stem, recordKey).slice(1)) {
      if (key && !learnsetByKey.has(key)) learnsetByKey.set(key, learnset);
    }
  }
}

/** The learnset file for a Pokemon name: its own, else its Showdown name's,
 *  else its base species' (a forme with no file of its own). */
function learnsetFor(name) {
  return lookupKeys(name, recordKey).map((key) => learnsetByKey.get(key)).find(Boolean) || null;
}

for (const file of csvFilesRecursive(battleDir)) {
  const rows = parseCSV(readFileSync(file, "utf8"));
  const csvName = rows[0]?.pokemon || basename(file, ".csv");
  const { season, date, format, daily } = battleInfoFromPath(file);
  // One record per species, whatever a given season called it.  Older seasons
  // still say "Alolan Raichu" and "Mega Gallade" where the current data says
  // "Raichu-Alola" and "Gallade-Mega"; without folding those together the same
  // Pokemon would get two pages, two API entries and two half-histories.  The
  // day's own meaning of an old label comes first (M6 11_09's "Floette" is
  // Floette-Eternal), as in the snapshots /meta/ reads.
  const inferredName = canonicalPokemonName(csvName, { season, date }) || csvName;
  const key = recordKey(inferredName || basename(file, ".csv"));
  const record = ensureRecord(key, inferredName);
  if (inferredName) record.name = inferredName;
  const metadataMatch = lookupKeys(inferredName, recordKey)
    .map((key) => metadataBySavedName.get(key))
    .find(Boolean);
  if (metadataMatch) {
    record.metadataCsv = metadataMatch.metadataCsv;
    record.metadataRows = metadataMatch.metadataRows;
  }
  const normalizedRows = rows.map((row) => normalizeBattleRow(row, { season, date })).filter((row) => row.category);
  const source = { season, format, path: normalizePath(relative(cwd, file)) };
  if (daily && date) {
    source.date = date;
    source.daily = true;
    // The path stays as the row's provenance, but an archived season's CSV is
    // no longer hosted; the flag tells API consumers to read the rows from the
    // JSON endpoints instead of following the path.
    if (isArchivedSeason(season)) source.archived = true;
  }
  record.battleDataCsvs.push(source);
  if (daily && date) {
    record.dailyBattleSummary[season] ||= {};
    record.dailyBattleSummary[season][date] ||= {};
    record.dailyBattleSummary[season][date][format] = battleSummary(normalizedRows);
  } else {
    record.battleSummary[season] ||= {};
    record.battleSummary[season][format] = battleSummary(normalizedRows);
  }
}

// A PAST SEASON'S OWN STANDING. `record.battleSummary[season]` is filled only by a
// NON-DAILY battle-data CSV, and only the live season has those: every archived season is a
// run of daily snapshots. So `summary.battleSummary` carried exactly one key, "Current",
// and an API consumer wanting M6's rank had no way to it except ~260 per-Pokemon requests
// for that season -- which is the load the request behind this change asked to avoid.
//
// A season's own figure is its LAST snapshot: the standings as that season closed. The date
// is chosen with `compareDailySource`, the same comparator the folder list uses (it sorts
// newest first), so "newest" means one thing in both places rather than two.
//
// Never over-writes a season that has a non-daily CSV of its own, so the live season keeps
// the figure it always had and no existing consumer moves.
for (const record of records.values()) {
  for (const [season, byDate] of Object.entries(record.dailyBattleSummary || {})) {
    const newest = Object.keys(byDate || {})
      .sort((a, b) => compareDailySource({ season, date: a }, { season, date: b }))[0];
    if (!newest) continue;
    record.battleSummary[season] ||= {};
    for (const [format, summary] of Object.entries(byDate[newest] || {})) {
      record.battleSummary[season][format] ||= summary;
    }
  }
}

const battleDataFolders = existsSync(battleDir)
  ? readdirSync(battleDir)
    .filter((entry) => statSync(join(battleDir, entry)).isDirectory() && !validFormats.has(titleCase(entry)))
    .sort(compareSeason)
  : [];
const availableSeasons = [...new Set([
  ...[...records.values()].flatMap((record) => record.battleDataCsvs.map((source) => source.season))
])].sort(compareSeason);
const dailyData = [...records.values()].flatMap((record) => record.battleDataCsvs
  .filter((source) => source.daily && source.date)
  .map((source) => ({ season: source.season, date: source.date, format: source.format })));
const dailyDataFolders = unique(dailyData.map((source) => `${source.season}/${source.date}`))
  .sort((a, b) => {
    const [as, ad] = a.split("/");
    const [bs, bd] = b.split("/");
    return compareDailySource({ season: as, date: ad }, { season: bs, date: bd });
  });

// Built before the records are, because a record with no metadata row of its
// own still needs a real sprite path: Vivillon-Fancy has no metadata entry,
// and guessing 'pokemon/<name>.png' pointed at a file that does not exist.
const spriteIndexes = {
  mini: indexSpriteDir("pokemon_mini"),
  full: indexSpriteDir("pokemon"),
  item: indexSpriteDir("items"),
  type: indexSpriteDir("types")
};

// An announced FORM of a species the ladder already has -- Greninja's Battle Bond form, filed in
// metadata/Greninja.csv -- has no record of its own until the ladder carries it, because the
// metadata loop keys one record per file. Without one it is only a form page of Greninja, and a
// form page shows its species' usage: Protean as the top Ability of a Pokemon that has Battle
// Bond. Its own record makes it a preview like any other new Pokemon, and the first harvest
// that ranks it takes the same record over with real data.
for (const entry of ANNOUNCED_POKEMON) {
  for (const name of entry.forms || []) {
    const key = recordKey(name);
    if (records.has(key)) continue;
    const match = lookupKeys(name, recordKey).map((candidate) => metadataBySavedName.get(candidate)).find(Boolean);
    if (!match) continue;
    const record = ensureRecord(key, name);
    record.name = name;
    record.metadataCsv = match.metadataCsv;
    record.metadataRows = match.metadataRows;
  }
}

/** A species the game has announced (tools/new-pokemon.mjs) that the ladder has not
 *  seen yet: metadata, no battle data. It is built exactly like every other record so
 *  its pages read the same stats, sprites and learnsets, then split off below, because
 *  everything that ranks, aggregates or mirrors usage must never see it. */
function isAnnouncedPreview(record) {
  return !record.battleDataCsvs.length && record.metadataRows.length > 0 && Boolean(announcementFor(record.name));
}

const allPokemonRecords = [...records.values()]
  .filter((record) => record.battleDataCsvs.length || isAnnouncedPreview(record))
  .map((record) => {
    const recordNameKey = recordKey(record.name);
    // The species row this record is actually about.  A metadata CSV holds
    // every forme of a species, so picking the wrong row hands the page the
    // wrong types, stats and abilities -- Persian-Alola would come out
    // Normal/Limber instead of Dark/Fur Coat.  The exact spelling is tried
    // first, then the Showdown identity, so a row still matches after the
    // battle data was renamed from "Alolan Persian" to "Persian-Alola".
    const recordSpecies = resolveShowdownSpecies([record.name]);
    const recordSpeciesKey = recordSpecies ? apiNameKey(recordSpecies.name) : "";
    const exactForm = record.metadataRows.find((form) => recordKey(form.saved_name || form.form_name) === recordNameKey) ||
      (recordSpeciesKey && record.metadataRows.find((form) => {
        const species = resolveShowdownSpecies([form.saved_name || form.form_name]);
        return species && apiNameKey(species.name) === recordSpeciesKey;
      })) || null;
    const primary = exactForm ||
      record.metadataRows.find((form) => /base/i.test(form.form_kind || "") || !form.form_kind || form.form_name === record.name || form.saved_name === record.name) ||
      record.metadataRows[0] || {};
    const showdownMatch = resolveShowdownSpecies(unique([
      record.name,
      primary.saved_name,
      primary.form_name,
      primary.title,
      ...record.metadataRows.flatMap((form) => [form.saved_name, form.form_name, form.title])
    ]));
    const allTypes = unique((primary.types && primary.types.length ? primary.types : record.metadataRows.flatMap((form) => form.types || [])));
    // A sprite filed under this exact Pokemon beats the metadata's image_path:
    // when a species' metadata carries no row for this forme the file still
    // resolves, and its picture would then be of a different forme entirely
    // (Vivillon-Fancy showing the Icy Snow pattern).
    // When the metadata row really is this forme, its image_path is the answer.
    // Otherwise prefer a sprite filed under this Pokemon, because falling back
    // to a sibling row's picture shows the wrong forme entirely -- that is how
    // Vivillon-Fancy ended up illustrated with the Icy Snow pattern.
    const ownSprite = spriteIndexes.full.get(spriteKey(record.name))
      || (recordSpecies ? spriteIndexes.full.get(spriteKey(recordSpecies.name)) : null);
    const sprite = (exactForm && exactForm.image_path)
      || (ownSprite && `${assetRoot}/pokemon/${ownSprite.name}.png`)
      || primary.image_path
      || `${assetRoot}/pokemon/${record.name}.png`;
    return {
      name: record.name,
      battleName: record.name,
      slug: slugify(record.name),
      showdownId: showdownMatch?.id || null,
      showdownName: showdownMatch?.name || null,
      metadataCsv: record.metadataCsv,
      battleDataCsvs: record.battleDataCsvs.sort((a, b) => {
        if (a.daily || b.daily) return compareDailySource(a, b);
        return compareSeason(a.season, b.season) || compareFormat(a, b);
      }),
      learnableMoveNames: learnsetFor(record.name)?.moveNames || record.learnableMoveNames,
      summary: {
        dex: primary.dex_number ?? null,
        sprite,
        types: allTypes,
        primary,
        forms: record.metadataRows,
        baseStats: {
          hp: metadataStatValue(primary, "hp") ?? null,
          attack: metadataStatValue(primary, "attack") ?? null,
          defense: metadataStatValue(primary, "defense") ?? null,
          sp_attack: metadataStatValue(primary, "sp_attack") ?? null,
          sp_defense: metadataStatValue(primary, "sp_defense") ?? null,
          speed: metadataStatValue(primary, "speed") ?? null
        },
        baseStatTotal: metadataStatValue(primary, "base_stat_total") ?? null,
        battleSummary: record.battleSummary,
        dailyBattleSummary: record.dailyBattleSummary
      },
      ...(isAnnouncedPreview(record) ? { announced: announcementFor(record.name) } : {})
    };
  })
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

// Every ranking, aggregate, API file and meta trend reads `pokemon`, which is the
// ladder's Pokemon and nothing else. The announced ones get their profile pages, the
// redirects from their app spellings (/pokemon/mega-heatran/) and the /pokemon/ index.
const pokemon = allPokemonRecords.filter((record) => !record.announced);
const announcedPokemon = allPokemonRecords.filter((record) => record.announced);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeXml(value) {
  return escapeHtml(value).replace(/&#039;/g, "&apos;");
}

function percentNumber(value) {
  return numberOrZero(String(value || "").replace("%", ""));
}

function rowName(row) {
  if (!row) return "";
  if (row.name) return row.name;
  if (row.category === "stat_points") {
    const labels = ["HP", "Atk", "Def", "SpA", "SpD", "Spe"];
    return statColumns.map((key, index) => `${labels[index]} ${row[key] ?? "-"}`).join(" / ");
  }
  return "";
}

function categoryRows(summary, category) {
  return (summary?.rows || [])
    .filter((row) => row.category === category)
    .sort((a, b) => numberOrZero(a.rank) - numberOrZero(b.rank) || percentNumber(b.percentage) - percentNumber(a.percentage));
}

const FORMATS_FOR_SUBPAGES = ["Doubles", "Singles"];

/**
 * Does this Pokemon have rows of `category` in EITHER format?
 *
 * This is the same question `writeSeoPages` asks before it writes a subpage (`hasRows` there,
 * over both formats), and the reason it has to be asked twice: the profile page is written
 * first and cannot look for a file that does not exist yet.
 */
function hasCategoryRows(record, category) {
  return FORMATS_FOR_SUBPAGES.some((format) => categoryRows(summaryFor(record, format), category).length > 0);
}

/**
 * The "More X data" links, pointed at the page that actually holds the data.
 *
 * THE SUBPAGES BELONG TO THE RECORD, NOT TO THE FORM. `writeSeoPages` walks records and
 * writes `/pokemon/<record.slug>/moves|items|teammates/` and `/teams/<record.slug>/`, so a
 * form page -- 87 of them, nearly all Megas plus Aegislash-Blade and the Castform weathers --
 * has no subpage of its own. It linked to four anyway, under its OWN slug, which was 348 dead
 * links sitting on exactly the pages that have least to show.
 *
 * They are not dropped, because the data the reader wants does exist: it is filed under the
 * base record, which is what `page.sourceRecord` already is on a form page. So the links move
 * there and carry that Pokemon's name, which also stops them claiming to be about the form.
 * The row test is the same one `writeSeoPages` makes with `hasRows` before writing the page,
 * and `/teams/` is gated on the TEAMMATE rows because that is what gates it there.
 */
function subpageLinks(record, page) {
  const out = [];
  const slug = record.slug || slugify(record.battleName || record.name);
  const owner = page.slug === slug ? page.name : (record.battleName || record.name);
  const add = (href, label) => out.push(`<li><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></li>`);
  if (hasCategoryRows(record, "move")) add(`/pokemon/${slug}/moves/`, `${owner} moves and usage`);
  if (hasCategoryRows(record, "held_item")) add(`/pokemon/${slug}/items/`, `${owner} held items`);
  if (hasCategoryRows(record, "teammate")) {
    add(`/pokemon/${slug}/teammates/`, `${owner} teammates`);
    add(`/teams/${slug}/`, `${owner} team building`);
  }
  return out;
}

function summaryFor(record, format = "Doubles") {
  const bySeason = record.summary?.battleSummary || {};
  const current = bySeason.Current?.[format];
  if (current) return current;
  for (const season of Object.keys(bySeason)) {
    if (bySeason[season]?.[format]) return bySeason[season][format];
  }
  for (const season of Object.keys(bySeason)) {
    const first = Object.values(bySeason[season] || {})[0];
    if (first) return first;
  }
  return { top: {}, values: {}, rows: [] };
}

function battlePositionFor(record, format = "Doubles") {
  const rows = summaryFor(record, format).rows || [];
  const positions = rows.map((row) => numberOrNull(row.column_position ?? row.position)).filter((value) => Number.isFinite(value));
  return positions.length ? Math.min(...positions) : null;
}

function rankedPokemon(format = "Doubles", limit = 30) {
  return pokemon
    .map((record) => ({ record, position: battlePositionFor(record, format) }))
    .filter((entry) => Number.isFinite(entry.position))
    .sort((a, b) => a.position - b.position || a.record.name.localeCompare(b.record.name, undefined, { sensitivity: "base" }))
    .slice(0, limit);
}

function aggregateCategory(category, format = "Doubles", limit = 40) {
  const values = new Map();
  for (const record of pokemon) {
    for (const row of categoryRows(summaryFor(record, format), category).slice(0, 4)) {
      const name = rowName(row);
      if (!name) continue;
      const entry = values.get(name) || { name, appearances: 0, totalPercent: 0, pokemon: [] };
      entry.appearances += 1;
      entry.totalPercent += percentNumber(row.percentage);
      if (entry.pokemon.length < 8) entry.pokemon.push(record.name);
      values.set(name, entry);
    }
  }
  return [...values.values()]
    .sort((a, b) => b.appearances - a.appearances || b.totalPercent - a.totalPercent || a.name.localeCompare(b.name))
    .slice(0, limit);
}

function topSpeedTiers(limit = 50) {
  return [...pokemon]
    .map((record) => ({ record, speed: numberOrZero(metadataStatValue(record.summary?.primary || {}, "speed")) }))
    .filter((entry) => entry.speed > 0)
    .sort((a, b) => b.speed - a.speed || a.record.name.localeCompare(b.record.name, undefined, { sensitivity: "base" }))
    .slice(0, limit);
}

/** The regulation in force that added this page's Pokemon, or null (see newInCurrentRegulation).
 *  Asked by name, form and base species, so Mega Latias and Tatsugiri-Droopy count and Greninja
 *  and Mega Greninja -- forms of a species that was already here -- do not. */
function newInRegulationFor(page) {
  return newInCurrentRegulation([page.name, page.form?.saved_name, page.form?.showdown_name, page.baseName]);
}

function pageDescription(page) {
  if (page.sourceRecord?.announced) return announcedDescription(page);
  const added = newInRegulationFor(page);
  if (added) {
    return `${page.name} Pokemon Champions battle data, new in Regulation ${added.regulation}: usage stats, common moves, held items, abilities, teammates, stat spreads, and learnable moves.`;
  }
  return `${page.name} Pokemon Champions battle data with usage stats, common moves, held items, abilities, teammates, stat spreads, and learnable moves.`;
}

function pageKeywords(page) {
  if (page.sourceRecord?.announced) return announcedKeywords(page);
  const added = newInRegulationFor(page);
  // The head terms people actually search are "<name> pokemon champions" and
  // the "<name> pokemon champions <facet>" variants, so those are spelled out
  // per facet rather than left to the generic site-wide terms.
  return unique([
    page.name,
    `${page.name} Pokemon Champions`,
    `${page.name} pokemon champions`,
    `${page.name} pokemon champions moves`,
    `${page.name} pokemon champions build`,
    `${page.name} pokemon champions stats`,
    `${page.name} pokemon champions item`,
    `${page.name} pokemon champions teammates`,
    `${page.name} pokemon champions ability`,
    `${page.name} moveset`,
    `${page.name} best item`,
    `${page.name} usage stats`,
    "Pokemon Champions battle data",
    "Pokemon Champions meta",
    "Pokemon Champions API",
    ...(added ? [`${page.name} Regulation ${added.regulation}`, `Pokemon Champions Regulation ${added.regulation} new Pokemon`] : []),
    ...REGULATION_KEYWORDS,
    ...(page.types || []).map((type) => `${type} Pokemon Champions`)
  ]);
}

/* ------------------------------------------------------------------ sprites */

// Every <img> on a generated page is resolved against the files actually on
// disk, and carries the real pixel size read from the PNG header, so a page can
// never link a missing sprite and never reflows while images load.
function readPngSize(file) {
  try {
    const header = Buffer.alloc(24);
    const handle = openSync(file, "r");
    try {
      readSync(handle, header, 0, 24, 0);
    } finally {
      closeSync(handle);
    }
    if (header.toString("ascii", 1, 4) !== "PNG") return null;
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
  } catch {
    return null;
  }
}

function indexSpriteDir(dirName) {
  const index = new Map();
  const dir = join(assetRootPath, dirName);
  if (!existsSync(dir)) return index;
  for (const file of readdirSync(dir)) {
    if (!file.toLowerCase().endsWith(".png")) continue;
    const name = basename(file, ".png");
    const size = readPngSize(join(dir, file)) || { width: 0, height: 0 };
    // Keyed loosely so a battle-data spelling still finds its sprite.
    const sprite = { name, src: `/${assetRoot}/${dirName}/${encodeURIComponent(file)}`, ...size };
    for (const key of registrationKeys(name, spriteKey)) {
      if (!index.has(key)) index.set(key, sprite);
    }
  }
  return index;
}

/** Display names of every sprite of one kind, for pages built from the asset folder. */
function spriteNames(kind) {
  return [...spriteIndexes[kind].values()].map((sprite) => sprite.name).sort((a, b) => a.localeCompare(b));
}

function spriteKey(value) {
  return String(value || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
}


function lookupSprite(kind, ...names) {
  for (const name of names) {
    if (!name) continue;
    for (const key of lookupKeys(name, spriteKey)) {
      const found = spriteIndexes[kind].get(key);
      if (found) return found;
    }
  }
  return null;
}

function pokemonSprite(recordOrPage, kind = "mini") {
  const page = recordOrPage || {};
  const record = page.sourceRecord || page;
  const form = page.form || record.summary?.primary || {};
  return lookupSprite(
    kind,
    page.name,
    page.battleName,
    record.name,
    record.battleName,
    form.saved_name,
    form.form_name,
    form.pokemon_name
  );
}

function spriteImg(sprite, { alt, className = "", eager = false } = {}) {
  if (!sprite) return "";
  const size = sprite.width && sprite.height ? ` width="${sprite.width}" height="${sprite.height}"` : "";
  const loading = eager ? "" : ` loading="lazy" decoding="async"`;
  const classAttr = className ? ` class="${escapeHtml(className)}"` : "";
  // alt="" on decorative sprites: the name is always beside them as real text,
  // so announcing it twice only makes the table noisier for screen readers.
  return `<img${classAttr} src="${escapeHtml(sprite.src)}" alt="${escapeHtml(alt || "")}"${size}${loading} />`;
}

function typeChip(type) {
  const clean = String(type || "").trim();
  if (!clean) return "";
  const icon = spriteImg(lookupSprite("type", clean), { className: "static-type-icon" });
  return `<span class="static-type-chip">${icon}${escapeHtml(clean)}</span>`;
}

function typeChips(types) {
  const list = (Array.isArray(types) ? types : String(types || "").split(/[\/,|]/))
    .map((type) => String(type).trim())
    .filter(Boolean);
  return list.length ? `<span class="static-type-chips">${list.map(typeChip).join("")}</span>` : "-";
}

function itemImg(name) {
  return spriteImg(lookupSprite("item", name), { className: "static-item-icon" });
}

/** Name cell used across the generated tables: mini sprite plus the linked name. */
function pokemonCell(recordOrPage) {
  const sprite = pokemonSprite(recordOrPage, "mini");
  const icon = spriteImg(sprite, { className: "static-mini-sprite" });
  return `<span class="static-name-cell">${icon}${pokemonLink(recordOrPage)}</span>`;
}

function itemCell(name) {
  const clean = String(name || "").trim();
  if (!clean) return "-";
  return `<span class="static-name-cell">${itemImg(clean)}${escapeHtml(clean)}</span>`;
}

function pokemonLink(recordOrPage) {
  const slug = recordOrPage.slug || slugify(recordOrPage.name || recordOrPage.battleName);
  const label = recordOrPage.name || recordOrPage.battleName || slug;
  return `<a href="/pokemon/${escapeHtml(slug)}/">${escapeHtml(label)}</a>`;
}

/** Stamp each cell with its column heading.
 *
 * Below 760px styles.css turns every .data-table-wrap table into a card list:
 * the header row is hidden and each cell prints its own label from
 * `content: attr(data-label)`. Without the attribute the label is blank and the
 * cell is squeezed into a sliver of the card, so a wide table becomes one
 * letter per line on a phone. */
function withDataLabels(row, headers) {
  let column = 0;
  return row.replace(/<td(\s|>)/g, (match, next) => {
    const label = headers[column++] ?? "";
    return `<td data-label="${escapeHtml(label)}"${next}`;
  });
}

function simpleTable(headers, rows) {
  if (!rows.length) return `<p>No ranked data is available yet.</p>`;
  const body = rows.map((row) => withDataLabels(row, headers)).join("");
  // Two columns already fit a phone, and turning a key/value table into cards
  // would just repeat "Field"/"Value" above every pair.
  const narrow = headers.length <= 2 ? " static-narrow-table" : "";
  return `<div class="data-table-wrap static-table-wrap${narrow}"><table class="data-table static-seo-table"><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function rankedPokemonTable(format, limit = 20) {
  return simpleTable(["Rank", "Pokemon", "Top move", "Top item", "Ability"], rankedPokemon(format, limit).map(({ record, position }) => {
    const summary = summaryFor(record, format);
    return `<tr><td>${escapeHtml(position)}</td><td>${pokemonLink(record)}</td><td>${escapeHtml(rowName(summary.top?.move) || "-")}</td><td>${escapeHtml(rowName(summary.top?.held_item) || "-")}</td><td>${escapeHtml(rowName(summary.top?.ability) || "-")}</td></tr>`;
  }));
}

function speedTierTable(limit = 35) {
  return simpleTable(["Speed", "Pokemon", "Types", "Doubles rank", "Singles rank"], topSpeedTiers(limit).map(({ record, speed }) => {
    return `<tr><td>${escapeHtml(speed)}</td><td>${pokemonLink(record)}</td><td>${escapeHtml((record.summary?.types || []).join(" / ") || "-")}</td><td>${escapeHtml(battlePositionFor(record, "Doubles") ?? "-")}</td><td>${escapeHtml(battlePositionFor(record, "Singles") ?? "-")}</td></tr>`;
  }));
}

function aggregateTable(category, format = "Doubles", limit = 35) {
  return simpleTable(["Name", "Top appearances", "Average usage", "Example Pokemon"], aggregateCategory(category, format, limit).map((entry) => {
    const average = entry.appearances ? `${(entry.totalPercent / entry.appearances).toFixed(1)}%` : "-";
    return `<tr><td>${escapeHtml(entry.name)}</td><td>${escapeHtml(entry.appearances)}</td><td>${escapeHtml(average)}</td><td>${escapeHtml(entry.pokemon.join(", "))}</td></tr>`;
  }));
}

function addPokemonPage(pages, page) {
  if (!page.slug || pages.has(page.slug)) return;
  pages.set(page.slug, {
    ...page,
    url: `${siteUrl}/pokemon/${page.slug}/`,
    description: pageDescription(page),
    keywords: pageKeywords(page)
  });
}

function buildPokemonPages(pokemonRecords) {
  const pages = new Map();
  // Every battle-data Pokemon's own page first.  A form page is filed under its
  // Showdown name, and a species' metadata lists its regional and gendered
  // formes ("Alolan Ninetales" is Ninetales-Alola, "Indeedee Female" is
  // Indeedee-F), which have battle data of their own; the first page for a
  // slug wins, so without this /pokemon/ninetales-alola/ would show the
  // Kantonian Ninetales' data because "Ninetales" sorts first.
  for (const record of pokemonRecords) {
    const recordName = record.battleName || record.name;
    addPokemonPage(pages, {
      name: recordName,
      slug: record.slug || slugify(recordName),
      battleName: recordName,
      sourceRecord: record,
      baseName: record.summary?.primary?.pokemon_name || record.name,
      types: unique(record.summary?.types || record.summary?.primary?.types || []),
      isForm: false
    });
  }
  for (const record of pokemonRecords) {
    const recordTypes = unique(record.summary?.types || record.summary?.primary?.types || []);
    const recordName = record.battleName || record.name;
    for (const form of record.summary?.forms || []) {
      // The metadata still carries the app's own spellings ("Rotom Wash",
      // "Mega Charizard X"). The page is titled AND filed under the Showdown
      // name, so a form that is also a battle-data Pokemon ("Basculegion Male"
      // is Basculegion) folds into that record's page instead of getting a
      // second copy under an old slug; the old slug becomes a redirect.
      const rawFormName = form.saved_name || form.form_name || form.title || form.pokemon_name || "";
      const formName = form.showdown_name || resolveShowdownSpecies([rawFormName])?.name || rawFormName;
      const formSlug = slugify(formName);
      if (!formName || !formSlug) continue;
      addPokemonPage(pages, {
        name: formName,
        slug: formSlug,
        battleName: recordName,
        sourceRecord: record,
        form,
        baseName: form.pokemon_name || record.summary?.primary?.pokemon_name || record.name,
        types: form.types?.length ? form.types : recordTypes,
        formKind: form.form_kind || "",
        isForm: formSlug !== (record.slug || slugify(recordName))
      });
    }
  }
  return [...pages.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

function pokemonPageJsonLd(page) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${page.url}#webpage`,
        url: page.url,
        name: `${page.name} - ${siteName}`,
        description: page.description,
        isPartOf: { "@id": `${siteUrl}/#website` },
        about: { "@id": `${page.url}#dataset` },
        breadcrumb: {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${siteUrl}/` },
            { "@type": "ListItem", position: 2, name: page.name, item: page.url }
          ]
        }
      },
      {
        "@type": "Dataset",
        "@id": `${page.url}#dataset`,
        url: page.url,
        name: `${page.name} Pokemon Champions Battle Data`,
        description: page.description,
        keywords: page.keywords,
        creator: {
          "@type": "Organization",
          name: siteName,
          url: `${siteUrl}/`
        },
        license: licenseUrl,
        isAccessibleForFree: true,
        isPartOf: { "@id": `${siteUrl}/#dataset` },
        distribution: [
          {
            "@type": "DataDownload",
            encodingFormat: "application/json",
            contentUrl: `${siteUrl}/data/pokemon-index.json`
          }
        ]
      }
    ]
  };
}

/**
 * The Team Builder block on all 1,575 Pokemon pages.
 *
 * It has been here for months and every click landed on Team OVERVIEW -- a free panel showing
 * coverage for a team of one. The question a profile page raises is "is this any good against
 * what people actually bring", and the two panels that answer it are Auto Build (fill the other
 * five from what is winning) and Team Evaluation (score the six and name what beats them). Both
 * are free to try and both are Pro afterwards, so this is the one link on the site where a
 * reader meets what the site sells by asking for something they already wanted.
 *
 * `tab=auto` and not `tab=evaluation`: evaluating a team of ONE Pokemon is a thin result and a
 * poor first impression. Auto Build hands back a whole team, and its `keep` switch defaults on,
 * so the Pokemon the reader came for is still in it.
 */
function companionCta(page) {
  const name = escapeHtml(page.name);
  const key = encodeURIComponent(page.battleName || page.name || "");
  return `<aside class="companion-cta" aria-label="Team Builder">
      <div>
        <p class="eyebrow">Free Team Builder</p>
        <h2>Build a team around ${name}</h2>
        <p>Auto Build starts from ${name} and fills the other five slots from what is winning on the ranked ladder right now. Team Evaluation then scores the six for Synergy, Offense, Defense and Speed, runs the Team Building Checks, and lists every Pokemon in the meta that beats them with the damage calcs behind it. Both are free to try, and ${name} stays in the team.</p>
      </div>
      <div class="companion-cta-actions">
        <a class="primary-button" href="/team-builder/?build=${key}&amp;tab=auto">Build a team around ${name}</a>
        <a class="ghost-button" href="/team-builder/?build=${key}">Just open the builder</a>
      </div>
    </aside>`;
}

function pokemonStaticContent(page) {
  const record = page.sourceRecord;
  const primary = page.form || record.summary?.primary || {};
  const doubles = summaryFor(record, "Doubles");
  const singles = summaryFor(record, "Singles");
  const stats = [
    ["HP", metadataStatValue(primary, "hp")],
    ["Attack", metadataStatValue(primary, "attack")],
    ["Defense", metadataStatValue(primary, "defense")],
    ["Sp. Attack", metadataStatValue(primary, "sp_attack")],
    ["Sp. Defense", metadataStatValue(primary, "sp_defense")],
    ["Speed", metadataStatValue(primary, "speed")],
    ["Total", metadataStatValue(primary, "base_stat_total")]
  ];
  const rows = [
    ["Types", (page.types || []).join(" / ") || "-"],
    ["Base Pokemon", page.baseName || "-"],
    ["Doubles rank", battlePositionFor(record, "Doubles") ?? "-"],
    ["Singles rank", battlePositionFor(record, "Singles") ?? "-"],
    ["Top Doubles move", rowName(doubles.top?.move) || "-"],
    ["Top Doubles item", rowName(doubles.top?.held_item) || "-"],
    ["Top Doubles ability", rowName(doubles.top?.ability) || "-"],
    ["Top Singles move", rowName(singles.top?.move) || "-"],
    ["Top teammate", rowName(doubles.top?.teammate) || rowName(singles.top?.teammate) || "-"],
    ...stats.map(([label, value]) => [label, value ?? "-"])
  ];
  const topMoves = categoryRows(doubles, "move").slice(0, 8);
  const topItems = categoryRows(doubles, "held_item").slice(0, 8);
  const seenFormSlugs = new Set([page.slug]);
  const forms = (record.summary?.forms || [])
    .map((form) => {
      const savedName = form.saved_name || form.form_name || form.title || form.pokemon_name;
      const name = form.showdown_name || savedName;
      return { name, savedName, slug: slugify(name) };
    })
    .filter((form) => {
      if (!form.name || !form.slug || seenFormSlugs.has(form.slug)) return false;
      seenFormSlugs.add(form.slug);
      return true;
    })
    .slice(0, 16);
  const added = newInRegulationFor(page);
  if (added) rows.unshift(["New in", `Regulation ${added.regulation} (${longDate(added.from)})`]);
  return `<section class="section-shell static-seo-content" aria-label="${escapeHtml(page.name)} static battle data">
    <div class="content-area static-seo-panel">
      <p class="eyebrow">${added ? `New in Regulation ${escapeHtml(added.regulation)}` : "Pokemon Champions profile"}</p>
      <h1>${escapeHtml(page.name)} Pokemon Champions Battle Data</h1>
      <p>${escapeHtml(page.description)}</p>
      <div class="static-hero">
        ${spriteImg(pokemonSprite(page, "full"), { alt: page.name, className: "static-hero-sprite", eager: true })}
        <div>
          <p class="static-hero-types">${typeChips(page.types || [])}</p>
          ${simpleTable(["Field", "Value"], rows.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`))}
        </div>
      </div>
      <div class="static-seo-grid">
        ${simpleTable(["Move", "Usage"], topMoves.map((row) => `<tr><td>${escapeHtml(rowName(row))}</td><td>${escapeHtml(row.percentage || "-")}</td></tr>`))}
        ${simpleTable(["Held item", "Usage"], topItems.map((row) => `<tr><td>${itemCell(rowName(row))}</td><td>${escapeHtml(row.percentage || "-")}</td></tr>`))}
      </div>
      ${companionCta(page)}
      ${forms.length ? `<h2>Related forms</h2><ul class="static-sprite-list">${forms.map((form) => `<li><span class="static-name-cell">${spriteImg(lookupSprite("mini", form.savedName, form.name), { className: "static-mini-sprite" })}<a href="/pokemon/${escapeHtml(form.slug)}/">${escapeHtml(form.name)}</a></span></li>`).join("")}</ul>` : ""}
      <h2>More ${escapeHtml(page.name)} data</h2>
      <ul class="static-link-list">
        ${added ? `<li><a href="/${escapeHtml(added.slug)}/">Everything new in Regulation ${escapeHtml(added.regulation)}</a></li>` : ""}
        ${subpageLinks(record, page).join("\n        ")}
        <li><a href="/rankings/most-used/">Most used Pokemon Champions Pokemon</a></li>
        <li><a href="/meta/doubles/">Pokemon Champions Doubles meta</a></li>
      </ul>
    </div>
  </section>`;
}

/* ------------------------------------------------- announced (preview) pages */

// A preview page is the profile page of a Pokemon the game has announced and the ladder
// has not seen (tools/new-pokemon.mjs). It has no usage to show, so it shows what IS
// known -- typing, Abilities, stats, Mega Evolution, learnable moves -- and says plainly
// that the usage arrives with the ladder data. The first snapshot that carries the
// species replaces it with the ordinary page at the same URL.

/** The name people type: "Mega Heatran", where the page is filed as Heatran-Mega. */
function spokenName(page) {
  return page.form?.saved_name || page.sourceRecord?.summary?.primary?.saved_name || page.name;
}

/** "2 December 2026" from "2026-12-02". */
function longDate(isoDay) {
  const date = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(isoDay || "");
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function announcedFormRow(page) {
  return page.form || page.sourceRecord?.summary?.primary || {};
}

function isMegaRow(row) {
  return /mega/i.test(row?.form_kind || "");
}

/** Whether a regulation's official start day (`YYYY-MM-DD`, UTC) has come. The daily build
 *  regenerates every page, so the wording turns from "joins" to "is new" on the day itself. */
function regulationStarted(from, on = new Date()) {
  const start = Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(start) && on.getTime() >= start;
}

function announcedDescription(page) {
  const { regulation, from } = page.sourceRecord.announced;
  const types = (page.types || []).join("/");
  const facts = ["base stats", "Abilities", ...(isMegaRow(announcedFormRow(page)) ? ["Mega Stone"] : []), "learnable moves"];
  const subject = `${spokenName(page)}${types ? ` (${types})` : ""}`;
  return (regulationStarted(from)
    ? `${subject} is new in Pokemon Champions Regulation ${regulation}, live since ${longDate(from)}. `
    : `${subject} joins Pokemon Champions in Regulation ${regulation} on ${longDate(from)}. `)
    + `Here are its ${facts.slice(0, -1).join(", ")} and ${facts[facts.length - 1]}; ranked usage follows once the ladder data includes it.`;
}

function announcedKeywords(page) {
  const { regulation } = page.sourceRecord.announced;
  const spoken = spokenName(page);
  const stone = ANNOUNCED_FORM_NOTES[announcedFormRow(page).saved_name]?.megaStone;
  return unique([
    spoken,
    page.name,
    `${spoken} Pokemon Champions`,
    `${spoken} pokemon champions`,
    `${spoken} pokemon champions stats`,
    `${spoken} pokemon champions ability`,
    `${spoken} pokemon champions moveset`,
    `${spoken} pokemon champions moves`,
    `${spoken} pokemon champions build`,
    `${spoken} Regulation ${regulation}`,
    `${spoken} base stats`,
    `${spoken} ability`,
    ...(stone ? [stone, `${stone} Pokemon Champions`] : []),
    `Pokemon Champions new Pokemon`,
    `Pokemon Champions Regulation ${regulation} new Pokemon`,
    ...REGULATION_KEYWORDS,
    ...(page.types || []).map((type) => `${type} Pokemon Champions`)
  ]);
}

function announcedPageTitle(page) {
  return `${spokenName(page)} Pokemon Champions Stats, Abilities and Moves - Regulation ${page.sourceRecord.announced.regulation}`;
}

function announcedPageJsonLd(page) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${page.url}#webpage`,
        url: page.url,
        name: announcedPageTitle(page),
        description: page.description,
        keywords: page.keywords,
        isPartOf: { "@id": `${siteUrl}/#website` },
        breadcrumb: {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Home", item: `${siteUrl}/` },
            { "@type": "ListItem", position: 2, name: "Pokemon", item: `${siteUrl}/pokemon/` },
            { "@type": "ListItem", position: 3, name: spokenName(page), item: page.url }
          ]
        }
      }
    ]
  };
}

// Ability text comes from the same hand-kept file the profile pages' click-to-open
// descriptions are built from, so the two can never say different things.
const abilityEffectText = (() => {
  try {
    return JSON.parse(readFileSync(effectDescriptionsPath, "utf8")).abilities || {};
  } catch {
    return {};
  }
})();

// A move page exists only for a move somebody on the ladder runs (seo-pages.mjs builds
// them from these same usage rows), so a learnset row links only when that page will be
// there. Built on first use, after `pokemon` is complete.
let movesWithPages = null;
function movePageExists(name) {
  movesWithPages ||= new Set(pokemon.flatMap((record) => FORMATS_FOR_SUBPAGES
    .flatMap((format) => categoryRows(summaryFor(record, format), "move").map(rowName))));
  return movesWithPages.has(name);
}

/** The learnable_moves CSVs spell "never misses" as accuracy 101 and a move whose power
 *  depends on something as power 1; neither is a number to show a player. */
function displayMoveNumber(value, { kind }) {
  const text = String(value ?? "").trim();
  if (!text || text === "-") return "-";
  if (kind === "accuracy" && Number(text) > 100) return "Never misses";
  if (kind === "power" && text === "1") return "Varies";
  return text;
}

const STAT_LINES = [
  ["HP", "hp", 75],
  ["Attack", "attack", 20],
  ["Defense", "defense", 20],
  ["Sp. Atk", "sp_attack", 20],
  ["Sp. Def", "sp_defense", 20],
  ["Speed", "speed", 20]
];

/**
 * The Team Builder block on a preview page. NOT `companionCta`: that one links `tab=auto`, and
 * Auto Build starts from what is winning on the ladder -- a species the ladder has not seen has
 * no usage set to start from. `?build=` alone opens the builder with it on a new team (an empty
 * set, measured 1 Dec 2026), which is what a reader can actually use on the day it arrives. The
 * BASE species is passed on a Mega's page too: the builder holds the species and its stone.
 */
function announcedBuilderCta(page, spoken, notes) {
  const species = page.sourceRecord?.battleName || page.sourceRecord?.name || page.name;
  const stone = notes.megaStone ? ` Give it ${notes.megaStone} to Mega Evolve it.` : "";
  return `<aside class="companion-cta" aria-label="Team Builder">
      <div>
        <p class="eyebrow">Free Team Builder</p>
        <h2>Try ${escapeHtml(spoken)} in a team</h2>
        <p>${escapeHtml(spoken)} is already in the Team Builder and the Damage Calculator.${escapeHtml(stone)} Pick its moves from the list below, build the other five around it, and score the six against the current meta.</p>
      </div>
      <div class="companion-cta-actions">
        <a class="primary-button" href="/team-builder/?build=${encodeURIComponent(species)}">Open ${escapeHtml(species)} in the Team Builder</a>
        <a class="ghost-button" href="/damage-calculator/">Open the Damage Calculator</a>
      </div>
    </aside>`;
}

function announcedStaticContent(page) {
  const record = page.sourceRecord;
  const { regulation, from } = record.announced;
  const row = announcedFormRow(page);
  const spoken = spokenName(page);
  const notes = ANNOUNCED_FORM_NOTES[row.saved_name] || {};
  const startDay = longDate(from);

  // Champions prints every stat at level 50 with 31 IVs and no stat points, which is the
  // base stat + 75 for HP and + 20 for the rest (scrape_data_pokemonzone.py). Both are
  // shown, because "base stats" is what people search and level 50 is what the game shows.
  const statRows = STAT_LINES.map(([label, key, offset]) => {
    const level50 = metadataStatValue(row, key);
    return [label, Number.isFinite(level50) ? level50 - offset : null, level50];
  });
  const complete = statRows.every(([, base, level50]) => Number.isFinite(base) && Number.isFinite(level50));
  if (complete) {
    statRows.push(["Total", statRows.reduce((sum, [, base]) => sum + base, 0), statRows.reduce((sum, [, , level50]) => sum + level50, 0)]);
  }

  const forms = (record.summary?.forms || []).filter((form) => form.slug);
  const megaForms = forms.filter((form) => isMegaRow(form) && form.slug !== page.slug);
  const baseForm = isMegaRow(row) ? forms.find((form) => !isMegaRow(form)) : null;

  const facts = [
    ["Types", (page.types || []).join(" / ") || "-"],
    ["In Pokemon Champions from", `Regulation ${regulation} (${startDay})`]
  ];
  if (baseForm) facts.push(["Mega Evolves from", baseForm.saved_name]);
  if (notes.megaStone) facts.push(["Mega Stone", notes.megaStone]);
  for (const form of megaForms) {
    const stone = ANNOUNCED_FORM_NOTES[form.saved_name]?.megaStone;
    facts.push(["Mega Evolution", stone ? `${form.saved_name} (holding ${stone})` : form.saved_name]);
  }

  const abilities = String(row.abilities || "").split("|").map((name) => name.trim()).filter(Boolean);
  const abilityRows = abilities.map((name) => [name, abilityEffectText[name] || "-"]);
  if (!abilities.length && notes.pendingAbility) abilityRows.push(["New Ability (English name not announced yet)", notes.pendingAbility]);

  const learnset = learnsetFor(row.saved_name || page.name)?.rows || [];
  const moveRows = learnset
    .map((move) => ({
      name: readField(move, ["move_name", "move", "name"]),
      type: readField(move, ["type"]),
      category: readField(move, ["category"]),
      power: displayMoveNumber(readField(move, ["power"]), { kind: "power" }),
      accuracy: displayMoveNumber(readField(move, ["accuracy"]), { kind: "accuracy" }),
      pp: readField(move, ["pp"]) || "-"
    }))
    .filter((move) => move.name);

  const moveCell = (name) => movePageExists(name)
    ? `<a href="/moves/${escapeHtml(slugify(name))}/">${escapeHtml(name)}</a>`
    : escapeHtml(name);

  const related = [];
  const seen = new Set([page.slug]);
  const relate = (slug, label, spriteNames) => {
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    related.push(`<li><span class="static-name-cell">${spriteImg(lookupSprite("mini", ...spriteNames), { className: "static-mini-sprite" })}<a href="/pokemon/${escapeHtml(slug)}/">${escapeHtml(label)}</a></span></li>`);
  };
  // An announced FORM's record carries its whole species' metadata (Greninja-Bond holds Greninja
  // and Mega Greninja too), and neither of those is new: such a record contributes only itself.
  const newFormsOf = (candidate) => (ANNOUNCED_POKEMON.some((entry) => (entry.forms || []).some((name) => recordKey(name) === recordKey(candidate.name)))
    ? [candidate.summary?.primary].filter(Boolean)
    : candidate.summary?.forms || []);
  for (const form of newFormsOf(record)) relate(form.slug, form.saved_name, [form.saved_name, form.showdown_name]);
  for (const other of announcedPokemon) {
    if (other.announced?.regulation !== regulation) continue;
    for (const form of newFormsOf(other)) relate(form.slug, form.saved_name, [form.saved_name, form.showdown_name]);
  }

  return `<section class="section-shell static-seo-content" aria-label="${escapeHtml(spoken)} in Pokemon Champions">
    <div class="content-area static-seo-panel">
      <p class="eyebrow">New in Regulation ${escapeHtml(regulation)}</p>
      <h1>${escapeHtml(spoken)} in Pokemon Champions</h1>
      <p>${escapeHtml(page.description)}</p>
      <div class="static-hero">
        ${spriteImg(pokemonSprite(page, "full"), { alt: spoken, className: "static-hero-sprite", eager: true })}
        <div>
          <p class="static-hero-types">${typeChips(page.types || [])}</p>
          ${simpleTable(["Field", "Value"], facts.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`))}
        </div>
      </div>
      ${notes.note ? `<p>${escapeHtml(notes.note)}</p>` : ""}
      <p class="static-seo-note">${regulationStarted(from)
        ? `${escapeHtml(spoken)} has no ranked usage on this site yet: Regulation ${escapeHtml(regulation)} started on ${escapeHtml(startDay)}, and its most used moves, held items, teammates and stat spreads appear on this page with the first ladder snapshot that includes it.`
        : `${escapeHtml(spoken)} has no ranked usage yet: Regulation ${escapeHtml(regulation)} starts on ${escapeHtml(startDay)}. Its most used moves, held items, teammates and stat spreads appear on this page after the first ladder snapshot that includes it.`}</p>
      <h2>${escapeHtml(spoken)} stats</h2>
      ${complete
        ? simpleTable(["Stat", "Base", "Level 50"], statRows.map(([label, base, level50]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(base)}</td><td>${escapeHtml(level50)}</td></tr>`))
        : "<p>Stats have not been published yet.</p>"}
      <p>Level 50 is how Pokemon Champions shows every Pokemon: 31 IVs, no stat points and a neutral nature.</p>
      <h2>${escapeHtml(spoken)} Abilities</h2>
      ${abilityRows.length
        ? simpleTable(["Ability", "Effect"], abilityRows.map(([name, text]) => `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(text)}</td></tr>`))
        : "<p>Its Abilities have not been announced yet.</p>"}
      <h2>${escapeHtml(spoken)} learnable moves</h2>
      ${moveRows.length
        ? `<p>${escapeHtml(spoken)} can learn ${moveRows.length} moves in Pokemon Champions.</p>`
          + simpleTable(["Move", "Type", "Category", "Power", "Accuracy", "PP"], moveRows.map((move) =>
            `<tr><td>${moveCell(move.name)}</td><td>${typeChips([move.type])}</td><td>${escapeHtml(move.category || "-")}</td><td>${escapeHtml(move.power)}</td><td>${escapeHtml(move.accuracy)}</td><td>${escapeHtml(move.pp)}</td></tr>`))
        : "<p>Its learnable moves have not been published yet.</p>"}
      ${announcedBuilderCta(page, spoken, notes)}
      ${related.length ? `<h2>Also new in Regulation ${escapeHtml(regulation)}</h2><ul class="static-sprite-list">${related.join("")}</ul>` : ""}
      <h2>More Pokemon Champions data</h2>
      <ul class="static-link-list">
        ${REGULATION_DETAILS[regulation] ? `<li><a href="/${escapeHtml(regulationSlug(regulation))}/">Everything new in Regulation ${escapeHtml(regulation)}</a></li>` : ""}
        <li><a href="/pokemon/">All Pokemon in Pokemon Champions</a></li>
        <li><a href="/pokemon-champions-speed-tiers/">Pokemon Champions speed tiers</a></li>
        <li><a href="/rankings/most-used/">Most used Pokemon Champions Pokemon</a></li>
        <li><a href="/meta/doubles/">Pokemon Champions Doubles meta</a></li>
      </ul>
    </div>
  </section>`;
}

/**
 * BRING THE HAND-WRITTEN PAGES' FOOTER FORWARD TO THE CURRENT REGULATION.
 *
 * The ~2,700 generated pages take their footer from index.html, which this runs
 * before, so fixing the hand-written ones fixes everything. There are ten of
 * them -- the home page, the four tools, /play/, 404 and the three Companion
 * pages -- and each carried its own copy of a sentence naming the rulesets by
 * hand. On 24 Nov 2026 all ten still said "Regulation M-A, Regulation M-B and
 * Regulation M-C" with Regulation M-D eight days out, and nothing anywhere would
 * have failed when it landed; the whole site would simply have gone on naming
 * three obsolete rulesets and not the one being played.
 *
 * So it is computed and re-applied on every build. The daily publish runs this,
 * which means the morning a regulation starts the entire site says so without
 * anybody editing a file. Found by PATTERN and not by a list of paths, so a page
 * added later is picked up rather than quietly left behind.
 *
 * TWO PASSES, AND THE REASON IS AN ORDERING TRAP I WALKED INTO.  The first pass
 * fixes index.html alone, BEFORE generation, because it is the template every
 * generated page is built from -- a stale template propagates the stale sentence
 * to 2,700 pages no matter what is done afterwards.  The second runs AFTER
 * generation and sweeps whatever is left, which is only the hand-written pages,
 * because the generated ones already came out of the corrected template.
 *
 * The first version of this skipped directories it ASSUMED were generated, and
 * `meta/` turned out to hold a hand-written index: one page out of 2,709 kept the
 * obsolete sentence and the only reason I know is that I counted. Nothing is
 * assumed now -- the sweep reads every page and writes the ones that disagree.
 */
function syncRegulationFooters({ templateOnly = false } = {}) {
  const want = regulationFooter();
  const news = regulationNewsLink();
  const changed = [];
  const rewrite = (path) => {
    const before = readFileSync(path, "utf8");
    let after = before.replace(REGULATION_FOOTER_PATTERN, want);
    if (news) after = after.replace(REGULATION_NEWS_PATTERN, news);
    // AND THE KEYWORDS, which on a hand-written page are hand-written too. The
    // home page -- the largest single surface on the site -- listed M-A, M-B and
    // M-C and would have gone into a new regulation naming none of it.
    //
    // APPEND-ONLY, deliberately: stripping and re-emitting the regulation terms
    // would also rewrite the 2,700 generated pages, whose keywords the generator
    // composes itself, and the two would then overwrite each other on every build
    // and churn the whole tree in git for ever. Adding only what is missing is a
    // no-op on a page that is already right.
    after = after.replace(/(<meta name="keywords" content=")([^"]*)(")/, (all, open, content, close) => {
      if (!/Regulation /.test(content)) return all; // not a page that lists them
      const missing = REGULATION_KEYWORDS.filter((keyword) => !content.includes(keyword));
      return missing.length ? `${open}${content}, ${missing.join(", ")}${close}` : all;
    });
    if (after === before) return;
    writeFileSync(path, after);
    changed.push(relative(cwd, path));
  };
  if (templateOnly) {
    rewrite(join(cwd, "index.html"));
    return changed;
  }
  // Only what cannot hold a page: no list of page directories, because that list
  // is exactly what was wrong before.
  const skip = new Set([
    "node_modules", ".git", ".wrangler", ".claude", "tests", "data", "builder",
    "pokemon_champions_assets",
  ]);
  const walk = (dir, depth) => {
    if (depth > 4) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) walk(join(dir, entry.name), depth + 1);
      } else if (entry.name.endsWith(".html")) {
        rewrite(join(dir, entry.name));
      }
    }
  };
  walk(cwd, 1);
  return changed;
}

// The landing page's "New in Regulation X" button (index.html, inside the home-only signpost
// that basePageHtml strips from every generated page). Pointed at the regulation being played
// whenever that regulation has a landing page, so it moves on by itself like the footer does.
const REGULATION_NEWS_PATTERN = /<a class="ghost-button regulation-news" href="[^"]*">[^<]*<\/a>/;
function regulationNewsLink() {
  const name = currentRegulation();
  return REGULATION_DETAILS[name]
    ? `<a class="ghost-button regulation-news" href="/${regulationSlug(name)}/">New in Regulation ${name}</a>`
    : "";
}

function basePageHtml({ title, description, keywords, canonicalUrl, jsonLd, staticContent, pokemonSlug = "" }) {
  const template = readFileSync(join(cwd, "index.html"), "utf8");
  let html = template
    .replace('<meta name="viewport" content="width=device-width, initial-scale=1" />', '<meta name="viewport" content="width=device-width, initial-scale=1" />\n  <base href="/" />')
    .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escapeHtml(description)}" />`)
    .replace(/<meta name="keywords" content="[^"]*" \/>/, `<meta name="keywords" content="${escapeHtml(keywords)}" />`)
    .replace(/<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`)
    .replace(/<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`)
    .replace(/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${escapeHtml(title)}" />`)
    .replace(/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${escapeHtml(description)}" />`)
    .replace(/<meta name="twitter:title" content="[^"]*" \/>/, `<meta name="twitter:title" content="${escapeHtml(title)}" />`)
    .replace(/<meta name="twitter:description" content="[^"]*" \/>/, `<meta name="twitter:description" content="${escapeHtml(description)}" />`)
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, `<script type="application/ld+json">\n  ${JSON.stringify(jsonLd, null, 2).replace(/\n/g, "\n  ")}\n  </script>`)
    .replace('<main>', `<main>\n    ${staticContent}`)
    // The top Discord button belongs to the landing page only. Every page here is built from
    // index.html as a template, so without this line all 2,700-odd of them inherit it -- and a
    // nav that asks a reader to join a chat server is noise on a Pokemon detail page. The
    // /api_guide page keeps a button of its own, pointing at the bot's OAuth invite rather than
    // the server, and that page is hand-written rather than generated here.
    .replace(/\s*<a class="discord-button" href="https:\/\/discord\.gg\/[^"]*"[^>]*>Discord<\/a>/, '')
    // ...and the landing page's three-tool signpost, for the same reason: it tells a first-time
    // visitor what this site does, and a Pokemon detail page has already said so in its own
    // words above. Each of these 2,700 pages carries its OWN call to action (`companionCta`,
    // seo-pages.mjs `buildCta`), aimed at the Pokemon or the archetype the page is about, which
    // is a better link than a generic one. The marker class is the whole contract.
    .replace(/\s*<div class="hero-tools home-only">[\s\S]*?<\/div>/, '');
  if (pokemonSlug) {
    html = html.replace('<script src="app.js" defer></script>', `<script>window.__POKEMON_SLUG__ = ${JSON.stringify(pokemonSlug)};</script>\n  <script src="app.js" defer></script>`);
  }
  return html;
}

function pokemonPageHtml(page) {
  const announced = Boolean(page.sourceRecord?.announced);
  return basePageHtml({
    title: announced ? announcedPageTitle(page) : `${page.name} - ${siteName}`,
    description: page.description,
    keywords: page.keywords.join(", "),
    canonicalUrl: page.url,
    jsonLd: announced ? announcedPageJsonLd(page) : pokemonPageJsonLd(page),
    staticContent: announced ? announcedStaticContent(page) : pokemonStaticContent(page),
    pokemonSlug: page.slug
  });
}

function writePokemonPages(pages) {
  const pokemonDir = join(cwd, "pokemon");
  if (existsSync(pokemonDir)) rmSync(pokemonDir, { recursive: true, force: true });
  for (const page of pages) {
    const pageDir = join(pokemonDir, page.slug);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, "index.html"), pokemonPageHtml(page));
  }
}

const topicPageDefinitions = [
  {
    slug: "pokemon-champions-battle-data",
    query: "pokemon champions battle data",
    title: "Pokemon Champions Battle Data",
    description: "Pokemon Champions battle data with ranked usage, Singles and Doubles meta trends, movesets, held items, abilities, teammates, stat spreads, and API access.",
    render: () => `<h2>Doubles ranked usage</h2>${rankedPokemonTable("Doubles", 20)}<h2>Singles ranked usage</h2>${rankedPokemonTable("Singles", 20)}`
  },
  {
    slug: "pokemon-champions-ranked-usage",
    query: "pokemon champions ranked usage",
    title: "Pokemon Champions Ranked Usage",
    description: "Pokemon Champions ranked usage tables for the current Singles and Doubles battle data.",
    render: () => `<h2>Doubles usage ranking</h2>${rankedPokemonTable("Doubles", 30)}<h2>Singles usage ranking</h2>${rankedPokemonTable("Singles", 30)}`
  },
  {
    slug: "pokemon-champions-doubles-usage",
    query: "pokemon champions doubles usage",
    title: "Pokemon Champions Doubles Usage",
    description: "Pokemon Champions Doubles usage rankings with top moves, held items, and abilities for each ranked Pokemon.",
    render: () => rankedPokemonTable("Doubles", 50)
  },
  {
    slug: "pokemon-champions-singles-usage",
    query: "pokemon champions singles usage",
    title: "Pokemon Champions Singles Usage",
    description: "Pokemon Champions Singles usage rankings with top moves, held items, and abilities for each ranked Pokemon.",
    render: () => rankedPokemonTable("Singles", 50)
  },
  {
    slug: "pokemon-champions-api",
    query: "pokemon champions api",
    title: "Pokemon Champions API",
    description: "Pokemon Champions API reference for battle data, metadata, ranked usage, movesets, held items, teammates, stat spreads, and learnable moves.",
    render: () => `<p>The API exposes the same generated battle data used by the explorer. Use it to fetch Pokemon Champions usage stats, metadata, and profile data for tools or analysis.</p><ul class="static-link-list"><li><a href="/api_guide">Open the API guide</a></li><li><a href="/data/pokemon-index.json">Download the generated Pokemon index</a></li></ul>`
  },
  {
    slug: "pokemon-champions-best-pokemon",
    query: "best pokemon champions ranked",
    title: "Best Pokemon Champions Ranked Pokemon",
    description: "Best Pokemon Champions ranked Pokemon based on current battle-data usage positions and common movesets.",
    render: () => `<h2>Best ranked Pokemon in Doubles</h2>${rankedPokemonTable("Doubles", 30)}<h2>Best ranked Pokemon in Singles</h2>${rankedPokemonTable("Singles", 30)}`
  },
  {
    slug: "pokemon-champions-speed-tiers",
    query: "pokemon champions speed tiers",
    title: "Pokemon Champions Speed Tiers",
    description: "Pokemon Champions speed tiers sorted by base Speed, with Singles and Doubles usage ranks for quick competitive comparison.",
    render: () => speedTierTable(60)
  },
  {
    slug: "pokemon-champions-movesets",
    query: "pokemon champions movesets",
    title: "Pokemon Champions Movesets",
    description: "Pokemon Champions movesets from current battle data, showing the most common moves across ranked Pokemon.",
    render: () => `<h2>Common Doubles moves</h2>${aggregateTable("move", "Doubles", 50)}<h2>Common Singles moves</h2>${aggregateTable("move", "Singles", 50)}`
  },
  {
    slug: "pokemon-champions-held-items",
    query: "pokemon champions held items",
    title: "Pokemon Champions Held Items",
    description: "Pokemon Champions held item usage from current ranked battle data, including common items and example Pokemon.",
    render: () => `<h2>Common Doubles held items</h2>${aggregateTable("held_item", "Doubles", 50)}<h2>Common Singles held items</h2>${aggregateTable("held_item", "Singles", 50)}`
  },
  {
    slug: "pokemon-champions-teammates",
    query: "pokemon champions teammates",
    title: "Pokemon Champions Teammates",
    description: "Pokemon Champions teammate usage from ranked battle data, showing common partners and example Pokemon.",
    render: () => aggregateTable("teammate", "Doubles", 50)
  },
  {
    slug: "pokemon-champions-abilities",
    query: "pokemon champions abilities",
    title: "Pokemon Champions Abilities",
    description: "Pokemon Champions ability usage from current ranked battle data with common abilities and example Pokemon.",
    render: () => `<h2>Common Doubles abilities</h2>${aggregateTable("ability", "Doubles", 50)}<h2>Common Singles abilities</h2>${aggregateTable("ability", "Singles", 50)}`
  },
  {
    slug: "pokemon-champions-stat-spreads",
    query: "pokemon champions stat spreads",
    title: "Pokemon Champions Stat Spreads",
    description: "Pokemon Champions stat spreads and nature usage from current ranked battle data.",
    render: () => `<h2>Common natures</h2>${aggregateTable("stat_alignment", "Doubles", 50)}<h2>Common stat spreads</h2>${aggregateTable("stat_points", "Doubles", 50)}`
  },
  {
    slug: "pokemon-champions-team-builder",
    query: "pokemon champions team builder",
    title: "Pokemon Champions Team Builder",
    description: "A free Pokemon Champions team builder in your browser: build a team against the current ranked meta, see its type coverage and pressure both ways, and get suggestions for an open slot. No account, nothing to install.",
    render: () => `
      <p>The <a href="/team-builder/">Team Builder</a> runs in your browser and is free. Pick six, and it scores them
      against the current ranked meta: average type coverage, average offensive and defensive pressure per type,
      speed control, Protect and positioning, spread damage, priority and cleanup. A 0% column tells you which type
      you cannot threaten, and which one is about to threaten you.</p>
      <p>It reads the same daily ladder data the rest of this site publishes, so the meta it builds against is the
      one you are about to play. Teams are saved without limit, searched, tagged, duplicated, imported and exported,
      and they sync to the <a href="/pro-tool/">Companion app</a>.</p>
      <h2>What people build around right now</h2>${rankedPokemonTable("Doubles", 20)}
      <h2>The rest of the toolkit</h2>
      <ul>
        <li><a href="/damage-calculator/">Damage Calculator</a> with KO odds, Mega Stones, Stat Points and the whole field state.</li>
        <li><a href="/solver/">Solver</a>: recreate any position and search it for the best move.</li>
        <li><a href="/pokemon-champions-team-rating/">Team rating</a>: how a finished team is scored, and against what.</li>
        <li><a href="/pokemon-champions-tournament-teams/">Tournament teams</a>: the registered teams your build is tested against.</li>
      </ul>`
  },
  {
    slug: "pokemon-champions-team-rating",
    query: "pokemon champions team rating",
    title: "Pokemon Champions Team Rating",
    description: "Rate a Pokemon Champions team against the ranked meta: synergy, offense, defense and speed scores, the team-building checks behind them, and every critical threat with your best answer to it.",
    render: () => `
      <p>Team rating here is not a number somebody decided. A team is scored on four axes -- synergy, offense,
      defense and speed -- and every score opens into the working behind it, so a low one tells you where it came
      from rather than only how bad it is. Run it from the <a href="/team-builder/">Team Builder</a>.</p>
      <h2>What is checked</h2>
      <ul>
        <li><strong>Team-building checks.</strong> Thirteen of them, and you choose which ones speak: archetype
        fit, Speed Control, Protect / Positioning, Spread Damage, Priority or Cleanup, Physical Damage, Special
        Damage, Utility / Disruption, Shared Weakness, Field / Weather Consistency, Coverage Gaps, Speed Tiers and
        Lead Viability. Each one is good, needs attention or a problem, with the reason attached and the Pokemon
        responsible named.</li>
        <li><strong>Critical Threats.</strong> Every serious threat in the top 40 of the meta, with its real spread
        and usage, how many of your six it knocks out in one or two hits, how many answers you actually have, and
        the single best answer you own with the damage roll behind it.</li>
        <li><strong>Speed.</strong> How many of the meta you move before, with and without Tailwind or Trick Room.</li>
      </ul>
      <h2>The meta a team is rated against</h2>${rankedPokemonTable("Doubles", 20)}
      <p>The same rating runs in the <a href="/pro-tool/">Companion app</a>, and
      <a href="/pokemon-champions-tournament-teams/">Test against Tournament Teams</a> plays your team against
      real registered teams rather than scoring it on paper.</p>`
  },
  {
    slug: "pokemon-champions-tournament-teams",
    query: "pokemon champions tournament teams",
    title: "Pokemon Champions Tournament Teams",
    description: "Real registered Pokemon Champions tournament teams, and a test that plays your own team against every one of them: the sets people actually brought, not usage averages.",
    render: () => `
      <p>A usage file says what percentage of Rillaboom carry Grassy Glide. A tournament team says what one player
      actually brought, all six together, with the item, ability, nature and four moves they chose. This site ships
      thousands of registered teams, and they are used in three places.</p>
      <h2>Where they are used</h2>
      <ul>
        <li><strong>Test against Tournament Teams</strong> in the <a href="/team-builder/">Team Builder</a>: your
        team plays a short game against each one, for every choice of Pokemon each side can bring, and the result is
        how often you come out ahead and against which archetypes.</li>
        <li><strong>The sets in the pickers.</strong> The <a href="/damage-calculator/">Damage Calculator</a> and the
        <a href="/solver/">Solver</a> offer each Pokemon's distinct tournament sets, not only its most common one --
        the Mawilite Trick Room build and the Rocky Helmet pivot are different Pokemon to a damage roll.</li>
        <li><strong>Live Mode</strong> in the <a href="/pro-tool/">Companion app</a>: when five of the six Pokemon it
        reads from team preview match a registered team, that team's own sets are used instead of usage averages.</li>
      </ul>
      <h2>The Pokemon those teams are built around</h2>${rankedPokemonTable("Doubles", 20)}`
  },
  {
    slug: "pokemon-champions-solver",
    query: "pokemon champions solver",
    title: "Pokemon Champions Solver",
    description: "A Pokemon Champions solver: recreate any battle position and play it out thousands of times, with both sides choosing at once, to find the move that really comes out ahead.",
    render: () => `
      <p>The <a href="/solver/">Solver</a> takes one position -- both sides, their sets, how much HP everyone has
      left, the weather, terrain, Trick Room and Tailwind -- and plays it out thousands of times. Both sides choose
      at the same time and neither sees the other's choice, which is how the game works, and the best move is
      whatever comes out ahead across those lines.</p>
      <p>It is the same family of search a Poker Solver or a Chess Engine uses, and it suits Pokemon because Pokemon
      is a combination of Chess, Poker and Rock / Paper / Scissors. It is not an AI being asked for an opinion:
      every number it prints is a count of lines that were really played, which is why the answer sharpens the
      longer it runs.</p>
      <h2>What it is for</h2>
      <ul>
        <li>Replaying a turn you lost, to see what the better line was.</li>
        <li>Pricing a Protect, a switch or a redirection against what the opponent could do.</li>
        <li>Finding out whether a position is as bad as it felt: the board's own score says who it favours.</li>
      </ul>
      <p>Three complete searches are free. After that it asks for <a href="/pro-tool/plans/">Pro</a>, which also
      covers unlimited <a href="/pokemon-champions-team-rating/">team rating</a>, Auto Build and
      <a href="/pokemon-champions-tournament-teams/">Test against Tournament Teams</a>, here and in the
      <a href="/pro-tool/">Companion app</a>.</p>
      <h2>The meta a position usually comes from</h2>${rankedPokemonTable("Doubles", 20)}`
  }
];

/* ------------------------------------------------- regulation landing pages */

// A regulation's own page answers the one question every player types the week it starts:
// "what is new in Regulation M-D". It names every Pokemon, Mega Evolution, held item and
// Ability the regulation added and links each to its own page -- which is also how the preview
// pages get found. Everything on it is read from tools/new-pokemon.mjs, the same lists the
// preview pages use, so the two cannot disagree.

const itemEffectText = (() => {
  try {
    return JSON.parse(readFileSync(effectDescriptionsPath, "utf8")).items || {};
  } catch {
    return {};
  }
})();

let pagesBySavedName = null;
/** The profile page filed for a metadata saved_name ("Mega Latias" -> /pokemon/latias-mega/).
 *  Only called while pages are written, after `pokemonPages` exists. */
function pageForSavedName(savedName) {
  if (!pagesBySavedName) {
    pagesBySavedName = new Map();
    for (const page of pokemonPages) {
      const names = [page.form?.saved_name, page.isForm ? "" : page.sourceRecord?.summary?.primary?.saved_name, page.name];
      for (const name of names) {
        const key = spriteKey(name);
        if (key && !pagesBySavedName.has(key)) pagesBySavedName.set(key, page);
      }
    }
  }
  return pagesBySavedName.get(spriteKey(savedName)) || null;
}

/** The metadata row behind a page: its own form row, or the record's primary row. */
function pageRow(page) {
  return page?.form || page?.sourceRecord?.summary?.primary || {};
}

function regulationPokemonCell(page, label) {
  if (!page) return escapeHtml(label);
  const icon = spriteImg(lookupSprite("mini", pageRow(page).saved_name, page.name, label), { className: "static-mini-sprite" });
  return `<span class="static-name-cell">${icon}<a href="/pokemon/${escapeHtml(page.slug)}/">${escapeHtml(label)}</a></span>`;
}

function regulationItemCell(name) {
  return `<span class="static-name-cell">${itemImg(name)}<a href="/items/${escapeHtml(slugify(name))}/">${escapeHtml(name)}</a></span>`;
}

function abilityList(row) {
  return String(row.abilities || "").split("|").map((name) => name.trim()).filter(Boolean).join(", ") || "-";
}

function regulationPageRender(name, details) {
  const announcement = ANNOUNCED_POKEMON.find((entry) => entry.regulation === name);
  const species = announcement?.species || [];
  const newCount = species.length + (details.newForms || []).length;
  const seasons = (details.seasons || []).map((season) => `Season ${season.name} (${longDate(season.from)} to ${longDate(season.to)})`).join(", ");
  const facts = [
    ["Regulation", `Regulation ${name}`],
    ["Dates", `${longDate(details.from)} to ${longDate(details.to)}`],
    ...(seasons ? [["Ranked seasons", seasons]] : []),
    ["Formats", "Ranked Singles and Ranked Doubles"],
    ["Newly usable Pokemon", String(newCount)],
    ["New Mega Evolutions", (details.newMegas || []).map((mega) => mega.form).join(", ") || "-"],
    ["New held items", (details.newItems || []).join(", ") || "-"]
  ];

  const pokemonRows = [
    ...species.map((label) => ({ label, page: pageForSavedName(label), note: "" })),
    ...(details.newForms || []).map((form) => ({ label: form.label, page: pageForSavedName(form.saved_name), note: form.note || "" }))
  ].map(({ label, page, note }) => {
    const row = pageRow(page);
    const types = page?.types?.length ? page.types : row.types || [];
    return `<tr><td>${regulationPokemonCell(page, label)}</td><td>${typeChips(types)}</td><td>${escapeHtml(abilityList(row))}${note ? `<br><small>${escapeHtml(note)}</small>` : ""}</td></tr>`;
  });

  const megaRows = (details.newMegas || []).map((mega) => {
    const page = pageForSavedName(mega.form);
    const row = pageRow(page);
    return `<tr><td>${regulationPokemonCell(page, mega.form)}</td><td>${regulationItemCell(mega.stone)}</td><td>${escapeHtml(abilityList(row))}</td><td>${typeChips(page?.types?.length ? page.types : row.types || [])}</td></tr>`;
  });

  const itemRows = (details.newItems || []).map((item) =>
    `<tr><td>${regulationItemCell(item)}</td><td>${escapeHtml(itemEffectText[item] || "-")}</td></tr>`);
  const abilityRows = (details.newAbilities || []).map((ability) =>
    `<tr><td>${escapeHtml(ability)}</td><td>${escapeHtml(abilityEffectText[ability] || "-")}</td></tr>`);
  const changeRows = (details.balanceChanges || []).map(([what, change]) =>
    `<tr><td>${escapeHtml(what)}</td><td>${escapeHtml(change)}</td></tr>`);

  return `
      ${details.summary ? `<p>${escapeHtml(details.summary)}</p>` : ""}
      ${simpleTable(["Field", "Value"], facts.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`))}
      <h2>New Pokemon in Regulation ${escapeHtml(name)}</h2>
      <p>${newCount} Pokemon and forms can be used in ranked battles for the first time. Each links to its stats, Abilities and learnable moves, and to its ranked usage once the ladder data includes it.</p>
      ${simpleTable(["Pokemon", "Types", "Abilities"], pokemonRows)}
      <h2>New Mega Evolutions</h2>
      ${simpleTable(["Mega Evolution", "Mega Stone", "Ability", "Types"], megaRows)}
      <h2>New held items</h2>
      ${simpleTable(["Item", "Effect"], itemRows)}
      <h2>New Abilities in Pokemon Champions</h2>
      <p>No Pokemon in the game had these Abilities before Regulation ${escapeHtml(name)}.</p>
      ${simpleTable(["Ability", "Effect"], abilityRows)}
      ${changeRows.length ? `<h2>Balance changes</h2><p>The first Pokemon Champions balance patch ships with Regulation ${escapeHtml(name)} and applies in every regulation.</p>${simpleTable(["Move or Ability", "Change"], changeRows)}` : ""}
      <h2>Most used Pokemon right now</h2>
      <p>Ranked usage is rebuilt from a new ladder snapshot every day.</p>
      <h3>Doubles</h3>${rankedPokemonTable("Doubles", 15)}
      <h3>Singles</h3>${rankedPokemonTable("Singles", 15)}
      <h2>Build for Regulation ${escapeHtml(name)}</h2>
      <ul class="static-link-list">
        <li><a href="/team-builder/">Team Builder</a>: every new Pokemon, Mega Stone and item is in it.</li>
        <li><a href="/damage-calculator/">Damage Calculator</a> with the new Pokemon, Abilities and items.</li>
        <li><a href="/pokemon-champions-speed-tiers/">Speed tiers</a> and <a href="/pokemon/">every Pokemon in the game</a>.</li>
      </ul>`;
}

// One landing page per regulation with details, newest first and ahead of every other topic
// page, so each topic page's "related" list links the current regulation.
topicPageDefinitions.unshift(...Object.entries(REGULATION_DETAILS).reverse().map(([name, details]) => {
  const newCount = (ANNOUNCED_POKEMON.find((entry) => entry.regulation === name)?.species.length || 0) + (details.newForms || []).length;
  const megas = (details.newMegas || []).map((mega) => mega.form);
  return {
    slug: regulationSlug(name),
    query: `pokemon champions regulation ${name.toLowerCase()}`,
    title: `Pokemon Champions Regulation ${name}: New Pokemon, Megas, Items and Rules`,
    description: `Everything new in Pokemon Champions Regulation ${name} (${longDate(details.from)} to ${longDate(details.to)}): `
      + `${newCount} newly usable Pokemon, ${megas.length} new Mega Evolutions (${megas.join(", ")}), `
      + `${(details.newItems || []).length} new held items, the balance patch and live ranked usage.`,
    keywords: [
      `Regulation ${name} new Pokemon`,
      `Pokemon Champions Regulation ${name} new Pokemon`,
      `Pokemon Champions Regulation ${name} rules`,
      `Pokemon Champions Regulation ${name} Mega Evolutions`,
      `Pokemon Champions Regulation ${name} items`,
      ...(details.seasons || []).map((season) => `Pokemon Champions Season ${season.name}`),
      ...megas.map((form) => `${form} Pokemon Champions`),
      ...(details.newItems || []).map((item) => `${item} Pokemon Champions`)
    ],
    render: () => regulationPageRender(name, details)
  };
}));

function topicPageJsonLd(page) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${page.url}#webpage`,
        url: page.url,
        name: page.title,
        description: page.description,
        isPartOf: { "@id": `${siteUrl}/#website` },
        about: { "@id": `${siteUrl}/#dataset` }
      },
      {
        "@type": "Dataset",
        "@id": `${page.url}#dataset`,
        url: page.url,
        name: page.title,
        description: page.description,
        keywords: [page.query, "Pokemon Champions", "Pokemon Champions battle data", "Pokemon Champions ranked usage"],
        creator: { "@type": "Organization", name: siteName, url: `${siteUrl}/` },
        license: licenseUrl,
        isAccessibleForFree: true,
        isPartOf: { "@id": `${siteUrl}/#dataset` }
      }
    ]
  };
}

function topicStaticContent(page) {
  const links = topicPageDefinitions
    .filter((candidate) => candidate.slug !== page.slug)
    .slice(0, 8)
    .map((candidate) => `<li><a href="/${candidate.slug}/">${escapeHtml(candidate.title)}</a></li>`)
    .join("");
  return `<section class="section-shell static-seo-content" aria-label="${escapeHtml(page.title)}">
    <div class="content-area static-seo-panel">
      <p class="eyebrow">${escapeHtml(page.query)}</p>
      <h1>${escapeHtml(page.title)}</h1>
      <p>${escapeHtml(page.description)}</p>
      ${page.render()}
      <h2>Related Pokemon Champions resources</h2>
      <ul class="static-link-list">${links}</ul>
    </div>
  </section>`;
}

function buildTopicPages() {
  return topicPageDefinitions.map((definition) => ({
    ...definition,
    url: `${siteUrl}/${definition.slug}/`,
    keywords: unique([
      definition.query,
      definition.title,
      "Pokemon Champions",
      "Pokemon Champions battle data",
      "Pokemon Champions ranked usage",
      "Pokemon Champions usage stats",
      "Pokemon Champions tier list",
      ...currentSeasonKeywords(),
      ...(definition.keywords || []),
      ...REGULATION_KEYWORDS
    ])
  }));
}

function writeTopicPages(pages) {
  for (const page of pages) {
    const pageDir = join(cwd, page.slug);
    if (existsSync(pageDir)) rmSync(pageDir, { recursive: true, force: true });
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, "index.html"), basePageHtml({
      title: page.title,
      description: page.description,
      keywords: page.keywords.join(", "),
      canonicalUrl: page.url,
      jsonLd: topicPageJsonLd(page),
      staticContent: topicStaticContent(page)
    }));
  }
}

function writeSitemap(pokemonPages, topicPages, generatedAt, extraUrls = []) {
  const lastmod = generatedAt.slice(0, 10);
  const urls = unique([
    `${siteUrl}/`,
    `${siteUrl}/team-builder/`,
    `${siteUrl}/damage-calculator/`,
    `${siteUrl}/solver/`,
    // /play/ was the one tool page missing from this list while its own page says
    // `robots: index, follow` -- it invited indexing and was never submitted. The four pages
    // genuinely left out all say `noindex` instead: /404.html, /share/ and the two
    // post-purchase pages under /pro-tool/.
    `${siteUrl}/play/`,
    `${siteUrl}/meta/`,
    `${siteUrl}/pro-tool/`,
    `${siteUrl}/pro-tool/plans/`,
    `${siteUrl}/api_guide`,
    `${siteUrl}/api-rules/`,
    licenseUrl,
    ...topicPages.map((page) => page.url),
    ...pokemonPages.map((page) => page.url),
    ...extraUrls
  ]);
  // Hubs and meta pages get a higher priority than the long tail so crawl
  // budget lands on the pages that link everything else together.
  const priorityFor = (url) => {
    const path = url.replace(siteUrl, "");
    if (path === "/") return "1.0";
    if (path === "/team-builder/" || path === "/damage-calculator/" || path === "/solver/") return "1.0";
    if (path === "/pro-tool/") return "0.9";
    if (/^\/(meta|rankings|pokemon|moves|items|abilities|teams)\/$/.test(path)) return "0.9";
    if (path.startsWith("/pro-tool/")) return "0.8";
    if (/^\/(meta|rankings)\//.test(path)) return "0.8";
    if (/-vs-/.test(path)) return "0.5";
    return "0.7";
  };
  const entries = urls.map((url) =>
    `  <url>\n    <loc>${escapeXml(url)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${priorityFor(url)}</priority>\n  </url>`
  ).join("\n");
  writeFileSync(join(cwd, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`);
  return urls.length;
}

/** Static redirects for every profile URL an old spelling produced.
 *
 *  Three sources: the OCR-era labels in tools/legacy-pokemon-names.json (the
 *  battle-data pages of 2026-09 and earlier), every metadata form whose app
 *  spelling makes a different slug than its Showdown name (/pokemon/mega-
 *  charizard-x/ -> /pokemon/charizard-mega-x/), and the published head-to-head
 *  URLs under old names.  Called once every page is on disk: a rule is only
 *  written when its target exists and its source is not a live page, since
 *  Cloudflare applies redirects before serving files. */
function legacyPokemonRedirects(pokemonRecords) {
  const exists = (path) => existsSync(join(cwd, ...path.split("/").filter(Boolean), "index.html"));
  const slugMoves = new Map();
  const note = (legacySlug, slug) => {
    if (legacySlug && slug && legacySlug !== slug && !slugMoves.has(legacySlug)) slugMoves.set(legacySlug, slug);
  };
  const oldNames = legacyPokemonNames.teammateNames.names;
  for (const name of unique([...Object.keys(oldNames), ...legacyPokemonNames.retiredPageNames])) {
    // The page an old URL named was that name's own Pokemon, so the generic
    // resolver decides here, not the dated teammate meaning: /pokemon/alolan-
    // persian/ was the Alolan Persian page.  A label that already is a
    // Showdown name keeps its slug under the resolver, and its page existed
    // only because of the dated meaning (/pokemon/floette/ held M6 11_09's
    // Floette-Eternal), so that meaning decides.  The rule below still skips
    // it while another season keeps a live page there (/pokemon/maushold/).
    const resolved = resolveShowdownName(name)?.name || "";
    const target = resolved && slugify(resolved) !== slugify(name) ? resolved : (oldNames[name] || resolved);
    note(slugify(name), slugify(target || ""));
  }
  for (const record of pokemonRecords) {
    for (const form of record.summary?.forms || []) note(form.legacy_slug, form.slug);
  }

  const rules = [];
  for (const [legacySlug, slug] of slugMoves) {
    if (exists(`pokemon/${legacySlug}`) || !exists(`pokemon/${slug}`)) continue;
    rules.push([`/pokemon/${legacySlug}/`, `/pokemon/${slug}/`], [`/pokemon/${legacySlug}`, `/pokemon/${slug}/`]);
    for (const segment of ["moves", "items", "teammates"]) {
      if (exists(`pokemon/${slug}/${segment}`)) rules.push([`/pokemon/${legacySlug}/${segment}/`, `/pokemon/${slug}/${segment}/`]);
    }
    if (exists(`teams/${slug}`) && !exists(`teams/${legacySlug}`)) rules.push([`/teams/${legacySlug}/`, `/teams/${slug}/`]);
  }
  for (const legacySlug of legacyPokemonNames.retiredComparisonSlugs) {
    const sides = String(legacySlug).split("-vs-");
    if (sides.length !== 2) continue;
    const [a, b] = sides.map((side) => slugMoves.get(side) || side).sort((x, y) => x.localeCompare(y));
    const target = `${a}-vs-${b}`;
    if (target === legacySlug || exists(`pokemon/${legacySlug}`) || !exists(`pokemon/${target}`)) continue;
    rules.push([`/pokemon/${legacySlug}/`, `/pokemon/${target}/`]);
  }
  return rules;
}

const skippedMetadataOnly = [...records.values()].filter((record) => !record.battleDataCsvs.length && !isAnnouncedPreview(record)).map((record) => record.name);

const generatedAt = new Date().toISOString();
const dataVersion = generatedAt.replace(/\D/g, "");
// Ladder Pokemon first: the first page for a slug wins, and an announced species must
// never take a slug from one that has real usage.
const pokemonPages = buildPokemonPages([...pokemon, ...announcedPokemon]);
const announcedPages = pokemonPages.filter((page) => page.sourceRecord?.announced);
const topicPages = buildTopicPages();

mkdirSync(join(cwd, "data"), { recursive: true });
const manifest = {
  generatedAt,
  dataVersion,
  assetRoot,
  battleDataFolders,
  dailyDataFolders,
  seasons: availableSeasons,
  defaultSeason: availableSeasons.includes(defaultSeason) ? defaultSeason : availableSeasons[0] || "Current",
  topicPages: topicPages.map(({ title, slug, url, query }) => ({ title, slug, url, query })),
  pokemonPages: pokemonPages.map(({ name, slug, url, battleName, baseName, isForm }) => ({ name, slug, url, battleName, baseName, isForm })),
  pokemon
};
writeFileSync(join(cwd, "data", "pokemon-index.json"), `${JSON.stringify({
  ...manifest,
  pokemon: pokemon.map(lightweightPokemonRecord)
})}\n`);
writeApiData(manifest);
const effectDescriptionCounts = writeEffectDescriptions();
writeMetaTrends(pokemon);
const builderMetaCount = writeBuilderMeta({ cwd, parseCSV, generatedAt });
// Before writePokemonPages(): every generated page is built from index.html as a
// template, so the footer has to be current in the template first. The rest of the
// hand-written pages are swept after generation, once the template has propagated.
syncRegulationFooters({ templateOnly: true });
// Same reasoning, same place, for the ?v= content tokens on /app.js, /styles.css
// and /builder/*.css: Cloudflare serves those with max-age=14400 whatever
// _headers asks for, so the URL has to change when the bytes do or a returning
// visitor runs the previous deploy for four hours. The template has to be
// stamped BEFORE writePokemonPages() reads it, or all 2,874 pages inherit the
// token from the deploy before this one. tools/asset-version.mjs has the
// measurements and the reason the module graph is deliberately not in the list.
stampAssets({ templateOnly: true });
writePokemonPages(pokemonPages);
writeTopicPages(topicPages);

// Must run after writePokemonPages(): that call wipes the whole pokemon/
// directory, which is also where the per-Pokemon subpages and the head-to-head
// comparison pages live.
const seo = writeSeoPages({
  cwd,
  siteUrl,
  siteName,
  licenseUrl,
  assetRoot,
  generatedAt,
  pokemon,
  announcedPages,
  parseCSV,
  legacyRedirects: () => legacyPokemonRedirects([...pokemon, ...announcedPokemon]),
  helpers: {
    escapeHtml,
    slugify,
    unique,
    numberOrZero,
    numberOrNull,
    percentNumber,
    rowName,
    categoryRows,
    summaryFor,
    battlePositionFor,
    metadataStatValue,
    basePageHtml,
    simpleTable,
    pokemonLink,
    pokemonSprite,
    spriteImg,
    pokemonCell,
    itemCell,
    itemImg,
    lookupSprite,
    spriteNames,
    typeChip,
    typeChips
  }
});

// After the meta files it reads: the sets each Pokemon is really played with, grouped from
// the registered tournament teams and paired with the usage data (builder/pokemon-sets.js).
const pokemonSetCount = writePokemonSets();

const sitemapCount = writeSitemap(pokemonPages, topicPages, generatedAt, seo.urls);

console.log(`Generated data/pokemon-index.json with ${pokemon.length} Pokemon, ${pokemonPages.length} profile page(s), and ${topicPages.length} topic page(s).`);
console.log(`Generated ${seo.counts.total} SEO page(s): ${seo.counts.moves} move, ${seo.counts.items} item, ${seo.counts.abilities} ability, plus per-Pokemon, comparison, team, meta and ranking pages.`);
const regulationFooterUpdates = syncRegulationFooters();
// After generation, so the hand-written pages the generator never writes
// (404, license, api_guide, the four app pages, pro-tool, share, api-rules) get
// the token too, and so any page written above from a template read earlier in
// the run is corrected rather than left a deploy behind.
const assetStamp = stampAssets();
console.log(`Sitemap lists ${sitemapCount} URL(s).`);
console.log(`Footer: ${regulationFooter()}`);
console.log(`  ${regulationFooterUpdates.length} hand-written page(s) brought forward${regulationFooterUpdates.length ? `: ${regulationFooterUpdates.join(", ")}` : ""}`);
console.log(`Asset tokens: ${[...assetStamp.tokens].map(([asset, token]) => `${asset}?v=${token}`).join(", ")}`);
console.log(`  ${assetStamp.changed.length} page(s) re-stamped`);
console.log(`data/api/rankings.json published, and every season now carries its own battleSummary.`);
console.log(`_redirects: ${seo.counts.legacyRedirects} old-name and ${seo.counts.redirects} reverse-comparison rule(s); ${seo.counts.staticRedirects} static (limit 2000), ${seo.counts.dynamicRedirects} dynamic (limit 100).`);
console.log(`Builder meta covers ${builderMetaCount} ranked Pokemon across both formats.`);
console.log(`data/builder/pokemon-sets.json holds ${pokemonSetCount} tournament set(s).`);
console.log(`data/descriptions.json holds effect text for ${effectDescriptionCounts.items} held item(s) and ${effectDescriptionCounts.abilities} Abilit(y/ies).`);
if (announcedPages.length) console.log(`${announcedPages.length} preview page(s) for announced Pokemon the ladder has not seen yet: ${announcedPages.map((page) => page.slug).join(", ")}`);
if (skippedMetadataOnly.length) console.warn(`Skipped ${skippedMetadataOnly.length} metadata-only name(s): ${skippedMetadataOnly.join(", ")}`);
