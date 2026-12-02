// Which dated battle-data snapshots a deployment uploads, and which it parks.
//
//   node tests/run-snapshot-retention.mjs
//
// Cloudflare Pages refuses a deployment above 20,000 files and a dated snapshot is ~524 of
// them, so tools/archived-seasons.mjs:parkedSnapshotPaths decides what goes up. Both
// publishers read it (tools/deploy.mjs parks, tools/prune-for-pages.mjs deletes in a build
// checkout) through tools/pages-excludes.mjs.
//
// Until 2 Dec 2026 it kept the newest seven snapshots of EVERY season, so each finished season
// left seven on the CDN for good. Splitting Season M-8 out of the M7 folder measured 19,857
// files, and the first M-9 day would have pushed the deploy over the cap. The rule this suite
// pins:
//
//   * the LIVE season -- the one holding the newest snapshot of all -- keeps seven;
//   * every FINISHED season keeps only its closing snapshot;
//   * "newest" is read off the dated folder names, never the season names: a name sort puts
//     M10 before M9, which is exactly the morning it would matter (6 Jan 2027);
//   * two seasons sharing the newest day both count as live;
//   * Doubles/ and Singles/ (the live CSVs, no dated folders) are never parked.
//
// Not deployed: tests/ is in tools/pages-excludes.mjs's devOnlyPaths.

import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { KEEP_DAILY_SNAPSHOTS, KEEP_FINISHED_SNAPSHOTS, parkedSnapshotPaths } from "../tools/archived-seasons.mjs";
import { excludedPathsFor } from "../tools/pages-excludes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..").split(/[\\/]/).join("/");

let checked = 0;
const failures = [];
const check = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

const ROOT = "/site";
const BASE = `${ROOT}/pokemon_champions_assets/battle_data`;
const rel = (season, day) => `pokemon_champions_assets/battle_data/${season}/${day}`;

/** dd_mm_yyyy for every day from `from` to `to` inclusive (both "YYYY-MM-DD"). */
function days(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86400000) {
    const d = new Date(t);
    out.push(`${String(d.getUTCDate()).padStart(2, "0")}_${String(d.getUTCMonth() + 1).padStart(2, "0")}_${d.getUTCFullYear()}`);
  }
  return out;
}

/** A listDirectory over an in-memory tree: { season: [dated folder names] } plus the live CSVs. */
function fakeTree(seasons) {
  const csvs = ["Garchomp.csv", "Sneasler.csv", "Incineroar.csv"];
  const tree = new Map([[BASE, ["Doubles", "Singles", ...Object.keys(seasons)]],
    [`${BASE}/Doubles`, csvs], [`${BASE}/Singles`, csvs]]);
  for (const [season, dated] of Object.entries(seasons)) tree.set(`${BASE}/${season}`, [...dated]);
  return (path) => {
    if (!tree.has(path)) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
    return tree.get(path);
  };
}

/** Which dated folders of each season stay in the upload. */
function uploaded(seasons) {
  const parked = new Set(parkedSnapshotPaths(fakeTree(seasons), ROOT));
  return Object.fromEntries(Object.entries(seasons).map(([season, dated]) =>
    [season, dated.filter((day) => !parked.has(rel(season, day)))]));
}

const sortDays = (list) => [...list].sort((a, b) => {
  const [ad, am, ay] = a.split("_"); const [bd, bm, by] = b.split("_");
  return `${ay}${am}${ad}`.localeCompare(`${by}${bm}${bd}`);
});
const lastN = (list, n) => sortDays(list).slice(-n);

check("the live season keeps seven", KEEP_DAILY_SNAPSHOTS === 7, String(KEEP_DAILY_SNAPSHOTS));
check("a finished season keeps one", KEEP_FINISHED_SNAPSHOTS === 1, String(KEEP_FINISHED_SNAPSHOTS));

// 1. The tree as it stands after the split: M-7 in M7, M-8 in M8, no M-9 yet.
const M7 = days("2026-10-07", "2026-11-03");
const M8 = days("2026-11-04", "2026-12-01");
{
  const up = uploaded({ M6: days("2026-09-11", "2026-10-06"), M7, M8 });
  check("M8 (newest snapshot) is live and keeps its newest seven",
    JSON.stringify(sortDays(up.M8)) === JSON.stringify(lastN(M8, 7)), up.M8.join(" "));
  check("M7 has finished and keeps only its closing day", JSON.stringify(up.M7) === JSON.stringify(["03_11_2026"]), up.M7.join(" "));
  check("M6 has finished and keeps only its closing day", JSON.stringify(up.M6) === JSON.stringify(["06_10_2026"]), up.M6.join(" "));
}

// 2. The morning the first M-9 snapshot is filed: M-9 takes over, M-8 drops to its close.
{
  const up = uploaded({ M7, M8, M9: ["02_12_2026"] });
  check("the first M-9 day makes M9 live", JSON.stringify(up.M9) === JSON.stringify(["02_12_2026"]), up.M9.join(" "));
  check("and M8 keeps only 01_12_2026", JSON.stringify(up.M8) === JSON.stringify(["01_12_2026"]), up.M8.join(" "));
}

// 3. M10 outranks M9 by date, though "M10" sorts before "M9" by name -- and across a year end.
{
  const M9 = days("2026-12-02", "2027-01-06");
  const M10 = days("2027-01-07", "2027-01-10");
  const up = uploaded({ M10, M9, M8 });
  check("M10 is live on 10 Jan 2027 and keeps all four of its days", up.M10.length === 4, up.M10.join(" "));
  check("M9 has finished and keeps only 06_01_2027", JSON.stringify(up.M9) === JSON.stringify(["06_01_2027"]), up.M9.join(" "));
  check("a name sort really would have picked M9 (so the date rule is what is tested)",
    ["M10", "M9"].sort().at(-1) === "M9");
  const later = uploaded({ M10: days("2027-01-07", "2027-01-30"), M9 });
  check("and once M10 has more than seven days it keeps exactly the newest seven",
    JSON.stringify(sortDays(later.M10)) === JSON.stringify(lastN(days("2027-01-07", "2027-01-30"), 7)), later.M10.join(" "));
  check("01_01_2027 counts as newer than 31_12_2026",
    JSON.stringify(uploaded({ A: ["31_12_2026", "01_01_2027"], B: ["30_12_2026"] }).B) === JSON.stringify(["30_12_2026"]));
}

// 4. Two seasons sharing the newest day both stay live -- whichever is listed first.
{
  const up = uploaded({ M8: [...M8, "02_12_2026"], M9: ["02_12_2026"] });
  check("a tie on the newest day keeps both seasons live (M8 keeps seven)", up.M8.length === 7, up.M8.join(" "));
  check("and M9 keeps its day", up.M9.length === 1, up.M9.join(" "));
  const A = days("2026-11-20", "2026-12-02");
  const B = days("2026-11-24", "2026-12-02");
  for (const seasons of [{ A, B }, { B, A }]) {
    const tied = uploaded(seasons);
    check(`both tied seasons keep seven, listed ${Object.keys(seasons).join(" then ")}`,
      tied.A.length === 7 && tied.B.length === 7, `A ${tied.A.length}, B ${tied.B.length}`);
  }
}

// 5. Doubles/ and Singles/ are never parked, and nothing outside a dated folder ever is.
{
  const parked = parkedSnapshotPaths(fakeTree({ M7, M8 }), ROOT);
  check("nothing under Doubles/ or Singles/ is parked",
    !parked.some((path) => /\/battle_data\/(Doubles|Singles)(\/|$)/.test(path)), parked.filter((p) => /Doubles|Singles/.test(p)).join(" "));
  check("every parked path is a dated snapshot folder",
    parked.every((path) => /^pokemon_champions_assets\/battle_data\/[^/]+\/\d{2}_\d{2}_\d{4}$/.test(path)), parked.slice(0, 3).join(" "));
  check("a tree with no battle_data parks nothing", parkedSnapshotPaths(() => { throw new Error("ENOENT"); }, ROOT).length === 0);
  check("a tree with only the live CSVs parks nothing", parkedSnapshotPaths(fakeTree({}), ROOT).length === 0);
}

// 6. The real tree: whatever seasons it holds, one is live and keeps min(7, its days), every
//    other keeps exactly one, and the publishers' exclusion list carries all of it.
{
  const base = join(root, "pokemon_champions_assets", "battle_data");
  check("the site has a battle_data folder", existsSync(base));
  if (existsSync(base)) {
    const list = (path) => readdirSync(path);
    const parked = new Set(parkedSnapshotPaths(list, root));
    const seasons = readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const dated = Object.fromEntries(seasons.map((season) =>
      [season, readdirSync(join(base, season)).filter((name) => /^\d{2}_\d{2}_\d{4}$/.test(name))]));
    const newestOf = (list) => sortDays(list).at(-1) || "";
    const key = (day) => day.split("_").reverse().join("");
    const newest = Object.values(dated).map(newestOf).filter(Boolean).sort((a, b) => key(a).localeCompare(key(b))).at(-1);
    const report = [];
    for (const [season, list] of Object.entries(dated)) {
      if (!list.length) continue;
      const up = list.filter((day) => !parked.has(rel(season, day)));
      const live = newestOf(list) === newest;
      const want = live ? Math.min(KEEP_DAILY_SNAPSHOTS, list.length) : KEEP_FINISHED_SNAPSHOTS;
      report.push(`${season}${live ? "*" : ""} ${up.length}/${list.length}`);
      check(`${season} uploads ${want} of ${list.length} (${live ? "live" : "finished"})`, up.length === want, up.join(" "));
      check(`${season} uploads its closing day`, up.includes(newestOf(list)), up.join(" "));
    }
    check("Doubles/ and Singles/ are not parked", !parked.has("pokemon_champions_assets/battle_data/Doubles")
      && !parked.has("pokemon_champions_assets/battle_data/Singles"));
    const excluded = new Set(excludedPathsFor(list, root));
    check("tools/pages-excludes.mjs leaves out every parked snapshot", [...parked].every((path) => excluded.has(path)));
    console.log(`real tree (* = live): ${report.join(", ")}`);
  }
}

console.log(`${checked} checked, ${failures.length} failed.`);
for (const failure of failures) console.log(`  FAIL ${failure}`);
process.exit(failures.length ? 1 : 0);
