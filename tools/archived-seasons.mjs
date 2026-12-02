// Seasons that have stopped collecting snapshots and whose raw dated CSVs are
// no longer uploaded to Cloudflare Pages, which rejects any deployment above
// 20,000 files. No rows are lost: generate-manifest.mjs mirrors every dated row
// into data/api/pokemon/<slug>.json, which is what the JSON API reads, so
// ?season=<name>&days= keeps returning exactly what those CSVs held.
//
// tools/deploy.mjs uses this to decide what to leave out of an upload and
// tools/generate-manifest.mjs uses it to mark the affected sources, so add a
// season here and both stay in step.
// Empty since 2026-09-15: every past season was pruned to its single closing
// snapshot, which took the deployment from ~20,400 files to ~11,000 -- far
// under the cap, so nothing needs leaving out. Parking M4 here would now
// break the season dropdown: app.js has no handling for `archived` and
// ensureBattleData throws on the 404 rather than falling back to the API
// mirror. Re-add a season only if a deployment approaches 20,000 files.
export const archivedSeasons = [];

export const archivedSeasonPaths = archivedSeasons.map(
  (season) => `pokemon_champions_assets/battle_data/${season}`
);

export function isArchivedSeason(season) {
  return archivedSeasons.some((entry) => entry.toLowerCase() === String(season || "").toLowerCase());
}

// --- the live season's own history ------------------------------------------------------
//
// The season that is still collecting adds one dated snapshot a day, and a snapshot is 524
// files. Measured on 5 Oct 2026 the upload had reached 20,486 -- 486 OVER the cap, so every
// deploy was already failing, this one and the daily pipeline's alike, and a one-off
// `--exclude` would have fixed exactly one of them.
//
// So the retention is computed rather than listed: the newest KEEP_DAILY_SNAPSHOTS dated
// snapshots of the LIVE season go up, every FINISHED season sends only its closing snapshot,
// and everything else is parked. Nothing is deleted -- the files stay on disk and in git --
// and nothing is lost, because every row in them is mirrored inside
// data/api/pokemon/<slug>.json, which is what functions/api/_common.js:getEmbeddedDailyRows
// answers a dated request from. That mirror was written for this. Verified before switching
// it on: all 8,326 CSVs in the 16 oldest M6 snapshots are mirrored, with no gaps.
//
// Raise KEEP_DAILY_SNAPSHOTS if you want a longer raw history of the live season on the CDN
// and the file count allows; the deploy prints the count and refuses above 20,000 either way.
export const KEEP_DAILY_SNAPSHOTS = 7;

// --- finished seasons -------------------------------------------------------------------
//
// Until 2 Dec 2026 the seven-day allowance above applied to EVERY season, so each season that
// ended kept seven snapshots (7 x 524 = 3,668 files) on the CDN for good. With M6 and M7
// already holding seven each, the upload stood at 16,189 files; splitting Season M-8 out of
// the M7 folder (the publisher had filed it there for four weeks) measured 19,857, and the
// first M-9 snapshot would have taken the deploy over the cap. Even without that split, seven
// days of M-9 would have left about 143 files of headroom.
//
// One snapshot is enough for a finished season because nothing reads an older day of it from
// the CDN: the Explorer loads a season's first-listed source, which generate-manifest sorts
// newest first; /meta/ and the Discord bot read data/meta/<season>/<date>/*.json; and the API
// answers dated requests from the mirror above. M1-M5 have only ever had their closing day.
//
// WHICH season is live is read off the dates, not the folder names (a name sort puts M10
// before M9): it is the one holding the newest snapshot of all. Two seasons that share that
// newest day -- one harvest either side of a season change -- are both treated as live.
export const KEEP_FINISHED_SNAPSHOTS = 1;

/** A dated folder name (`03_10_2026`) as a sortable number, or null if it is not one. */
function snapshotOrder(name) {
  const match = /^(\d{2})_(\d{2})_(\d{4})$/.exec(String(name || ""));
  return match ? Number(`${match[3]}${match[2]}${match[1]}`) : null;
}

/**
 * The dated snapshot folders to leave out of an upload: everything but the newest
 * KEEP_DAILY_SNAPSHOTS of the live season and the newest KEEP_FINISHED_SNAPSHOTS of every
 * finished one.
 *
 * @param {(path: string) => string[]} listDirectory  readdirSync, injected so this file stays
 *   importable from anywhere without reaching for the filesystem itself.
 * @param {string} root  the site root
 */
export function parkedSnapshotPaths(listDirectory, root) {
  const base = `${root}/pokemon_champions_assets/battle_data`;
  let seasons = [];
  try {
    seasons = listDirectory(base);
  } catch {
    return [];
  }
  // Each season's dated snapshots, newest first. Doubles/ and Singles/ hold the live CSVs and
  // no dated folders, so they never enter this list and nothing of theirs is ever parked.
  const datedBySeason = [];
  for (const season of seasons) {
    let dated = [];
    try {
      dated = listDirectory(`${base}/${season}`)
        .map((name) => [name, snapshotOrder(name)])
        .filter(([, order]) => order !== null)
        .sort((a, b) => b[1] - a[1]);
    } catch {
      continue;
    }
    if (dated.length) datedBySeason.push([season, dated]);
  }
  const newest = Math.max(...datedBySeason.map(([, dated]) => dated[0][1]));
  const parked = [];
  for (const [season, dated] of datedBySeason) {
    const keep = dated[0][1] === newest ? KEEP_DAILY_SNAPSHOTS : KEEP_FINISHED_SNAPSHOTS;
    for (const [name] of dated.slice(keep)) {
      parked.push(`pokemon_champions_assets/battle_data/${season}/${name}`);
    }
  }
  return parked;
}
