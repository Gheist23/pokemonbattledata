// What tools/deploy.mjs does with the files a killed deploy left parked.
//
//   node tests/run-deploy-parking.mjs
//
// A deploy moves what must not be uploaded into .wrangler/deploy-excluded and moves it back when
// the upload returns. One was killed mid-upload on 24 Dec 2026 with 16 snapshots parked, and the
// publisher then wrote those snapshots into the tree again. Every deploy after that found them in
// both places, tried to park them a second time -- a rename onto a folder that is not empty --
// and died with EPERM, so the harvest loop saw a failed publish on every cycle for two days.
//
// Each case runs the real script with --dry-run in a scratch tree: it parks and puts back exactly
// as an upload would, and never reaches wrangler.
//
// Not deployed: tests/ is in tools/pages-excludes.mjs's devOnlyPaths.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const BASE = "pokemon_champions_assets/battle_data";
const PARK = ".wrangler/deploy-excluded";
const DAYS = Array.from({ length: 10 }, (_, day) => `${String(day + 1).padStart(2, "0")}_12_2026`);
const OLDEST = `${BASE}/M9/${DAYS[0]}`;

let checked = 0;
const failures = [];
const check = (label, condition, detail = "") => {
  checked += 1;
  if (!condition) failures.push(`${label}${detail ? `: ${detail}` : ""}`);
};

/** Every file under `root` outside .wrangler, as { path: content }. */
function treeOf(root, at = "") {
  const found = {};
  for (const name of readdirSync(join(root, at))) {
    const path = at ? `${at}/${name}` : name;
    if (path === ".wrangler") continue;
    if (statSync(join(root, path)).isDirectory()) Object.assign(found, treeOf(root, path));
    else found[path] = readFileSync(join(root, path), "utf8");
  }
  return found;
}

const filesIn = (path) => (existsSync(path) ? readdirSync(path, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()) : []);

function withSite(run) {
  const root = mkdtempSync(join(tmpdir(), "deploy-parking-"));
  const site = {
    root,
    write(path, content) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    },
    deploy: (...args) => spawnSync(process.execPath, ["tools/deploy.mjs", ...args], { cwd: root, encoding: "utf8" }),
    parked: () => filesIn(join(root, PARK)),
    stranded: () => filesIn(join(root, ".wrangler/deploy-stranded")),
  };
  try {
    mkdirSync(join(root, "tools"));
    for (const tool of ["deploy.mjs", "pages-excludes.mjs", "archived-seasons.mjs"]) {
      copyFileSync(join(here, "..", "tools", tool), join(root, "tools", tool));
    }
    site.write("index.html", "<!doctype html>");
    for (const name of ["a", "b", "c"]) site.write(`tests/${name}.mjs`, name);
    for (const day of DAYS) {
      site.write(`${BASE}/M9/${day}/Doubles/Garchomp.csv`, `doubles ${day}`);
      site.write(`${BASE}/M9/${day}/Singles/Garchomp.csv`, `singles ${day}`);
    }
    run(site);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const sameTree = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Moves a path into the parking folder, as a deploy killed mid-upload leaves it. */
function strand(site, path, { keepLive = false } = {}) {
  const files = treeOf(site.root, path);
  for (const [file, content] of Object.entries(files)) site.write(`${PARK}/${file}`, content);
  if (!keepLive) rmSync(join(site.root, path), { recursive: true });
}

withSite((site) => {
  const before = treeOf(site.root);
  const result = site.deploy("--dry-run");
  check("an ordinary deploy succeeds", result.status === 0, result.stderr);
  check("it parks the old snapshots and the tests", /parked tests/.test(result.stdout)
    && result.stdout.includes(`parked ${OLDEST}`), result.stdout);
  check("and leaves the tree as it was", sameTree(before, treeOf(site.root)));
  check("with nothing parked or set aside", !existsSync(join(site.root, PARK)) && !site.stranded().length);
});

withSite((site) => {
  const before = treeOf(site.root);
  strand(site, "tests");
  for (const day of DAYS.slice(0, 3)) strand(site, `${BASE}/M9/${day}`);
  const result = site.deploy("--restore-only");
  check("--restore-only succeeds", result.status === 0, result.stderr);
  check("everything a killed deploy left parked comes back, snapshots included",
    sameTree(before, treeOf(site.root)), result.stdout);
  check("and nothing is uploaded or parked", !/uploading|parked tests/.test(result.stdout) && !site.parked().length,
    result.stdout);
  check("--restore-only with nothing parked is a no-op", site.deploy("--restore-only").status === 0
    && sameTree(before, treeOf(site.root)));
});

withSite((site) => {
  // 24-26 Dec 2026: parked, and written again by the publisher's mirror.
  const before = treeOf(site.root);
  for (const day of DAYS.slice(0, 3)) strand(site, `${BASE}/M9/${day}`, { keepLive: true });
  const result = site.deploy("--dry-run");
  check("snapshots that are parked AND live no longer stop the deploy", result.status === 0, result.stderr);
  check("the tree is untouched", sameTree(before, treeOf(site.root)));
  check("the spare copies are set aside, not deleted", site.stranded().length === 6, String(site.stranded().length));
  check("and the next deploy has nothing left to trip over", site.deploy("--dry-run").status === 0
    && site.stranded().length === 6 && !site.parked().length);
});

withSite((site) => {
  // One new suite written into tests/ while the others were parked used to strand them for good.
  const before = treeOf(site.root);
  strand(site, "tests");
  site.write("tests/new.mjs", "new");
  const result = site.deploy("--restore-only");
  check("a folder that exists on both sides gets back the files it is missing",
    sameTree({ ...before, "tests/new.mjs": "new" }, treeOf(site.root)), result.stdout);
  check("and nothing had to be set aside", site.stranded().length === 0);
});

withSite((site) => {
  strand(site, OLDEST, { keepLive: true });
  site.write(`${OLDEST}/Doubles/Garchomp.csv`, "rewritten");
  site.deploy("--restore-only");
  const live = readFileSync(join(site.root, `${OLDEST}/Doubles/Garchomp.csv`), "utf8");
  check("where the two differ the live file stays", live === "rewritten", live);
  const kept = site.stranded().map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
  check("and the parked one is kept aside", kept.includes(`doubles ${DAYS[0]}`), JSON.stringify(kept));
});

if (failures.length) {
  console.error(`deploy parking: ${failures.length} of ${checked} checks FAILED`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`deploy parking: ${checked} checks passed`);
