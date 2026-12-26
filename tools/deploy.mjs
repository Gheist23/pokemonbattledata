// Deploys the site to Cloudflare Pages.
//
// Pages refuses any deployment holding more than 20,000 files, and the raw
// dated battle-data CSVs alone cross that line. Finished seasons are therefore
// "parked" inside .wrangler/ for the duration of the upload: wrangler's Pages
// walker skips .wrangler outright, git ignores it, and the CSVs are moved back
// the moment the deploy returns, so every local build step (which reads them)
// keeps working. Parking is a rename on the same volume, so it costs nothing
// even for ~8,000 files.
//
// Usage: node tools/deploy.mjs [--project-name <name>] [--keep <relative/path>]
//        [--exclude <relative/path>] [--dry-run] [-- <extra wrangler args>]
//        node tools/deploy.mjs --restore-only   put back what a killed deploy left parked

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { excludedPathsFor } from "./pages-excludes.mjs";

const cwd = process.cwd();
const parkRoot = join(cwd, ".wrangler", "deploy-excluded");
const strandedRoot = join(cwd, ".wrangler", "deploy-stranded");
const pagesFileLimit = 20000;

function parseArgs(argv) {
  // What a deployment leaves out, shared with the Pages build so the two cannot publish
  // different sites (tools/pages-excludes.mjs). Read only after putBackParked(): the dated
  // snapshots are chosen by listing the tree, and one that is still parked is not in it.
  const defaultExcludedPaths = excludedPathsFor((dir) => readdirSync(dir), cwd.split(/[\\/]/).join("/"));
  const options = { projectName: "pokemonbattledata", excluded: [...defaultExcludedPaths], extra: [], dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      options.extra = argv.slice(index + 1);
      break;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--project-name") {
      options.projectName = argv[index + 1];
      index += 1;
    } else if (arg === "--keep") {
      // Re-include a path that would otherwise be parked.
      const keep = argv[index + 1]?.split(/[\\/]/).join("/");
      options.excluded = options.excluded.filter((entry) => entry !== keep);
      index += 1;
    } else if (arg === "--exclude") {
      options.excluded.push(argv[index + 1]?.split(/[\\/]/).join("/"));
      index += 1;
    } else {
      options.extra.push(arg);
    }
  }
  return options;
}

function livePathFor(relativePath) {
  return join(cwd, ...relativePath.split("/"));
}

function parkedPathFor(relativePath) {
  return join(parkRoot, ...relativePath.split("/"));
}

// What wrangler's own Pages walker leaves out, so the count below is the count
// it will arrive at: metafiles and the Functions source at the root, plus these
// directories wherever they appear.
const rootIgnored = new Set(["_worker.js", "_redirects", "_headers", "_routes.json", "functions"]);
const alwaysIgnored = new Set([".git", ".wrangler", "node_modules", ".DS_Store"]);

function countFiles(dir, { applyRootIgnores = false } = {}) {
  let total = 0;
  const stack = [[dir, true]];
  while (stack.length) {
    const [current, isRoot] = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (alwaysIgnored.has(entry.name)) continue;
      if (isRoot && applyRootIgnores && rootIgnored.has(entry.name)) continue;
      if (entry.isDirectory()) stack.push([join(current, entry.name), false]);
      else if (entry.isFile()) total += 1;
    }
  }
  return total;
}

function move(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
}

// Every file under a path, unlike countFiles, which skips what wrangler skips.
function filesUnder(path) {
  if (!statSync(path).isDirectory()) return 1;
  return readdirSync(path).reduce((total, name) => total + filesUnder(join(path, name)), 0);
}

// Moves back whatever the live tree does not have, and only that: a folder that exists on
// both sides is entered rather than skipped. Returns how many files it moved.
function putBack(parked, live) {
  if (!existsSync(live)) {
    const files = filesUnder(parked);
    if (files) move(parked, live);
    return files;
  }
  if (!statSync(parked).isDirectory() || !statSync(live).isDirectory()) return 0;
  return readdirSync(parked).reduce((total, name) => total + putBack(join(parked, name), join(live, name)), 0);
}

// Anything parked belongs to this run or to one that was killed mid-upload; either way the
// live tree gets back every file it is missing.
//
// A file that is ALSO live stays as it is, and its parked copy is moved to
// .wrangler/deploy-stranded, never deleted and never left behind. Left behind, it broke every
// later deploy: a deploy died on 24 Dec 2026 with 16 snapshots parked, the publisher then wrote
// those snapshots afresh, and parking them again is a rename onto a folder that is not empty --
// EPERM, exit 1, on every publish until 26 Dec 2026.
function putBackParked() {
  if (!existsSync(parkRoot)) return;
  const restored = putBack(parkRoot, cwd);
  if (restored) console.log(`DEPLOY: put back ${restored.toLocaleString()} parked file(s)`);
  if (!existsSync(parkRoot)) return;
  const stranded = filesUnder(parkRoot);
  if (stranded) {
    const aside = join(strandedRoot, new Date().toISOString().replace(/[:.]/g, "-"));
    move(parkRoot, aside);
    console.log(`DEPLOY: ${stranded.toLocaleString()} parked file(s) were already back in the tree; moved the spare copies to ${aside}`);
  } else {
    rmSync(parkRoot, { recursive: true, force: true });     // empty folders only
  }
}

function park(relativePath) {
  const live = livePathFor(relativePath);
  if (!existsSync(live)) return false;
  const files = countFiles(live);
  move(live, parkedPathFor(relativePath));
  console.log(`DEPLOY: parked ${relativePath} (${files.toLocaleString()} file${files === 1 ? "" : "s"}) outside the upload`);
  return true;
}

putBackParked();
if (process.argv.includes("--restore-only")) process.exit(0);

const options = parseArgs(process.argv.slice(2));
const excluded = options.excluded.filter(Boolean);

let status = 1;
try {
  for (const relativePath of excluded) park(relativePath);

  const fileCount = countFiles(cwd, { applyRootIgnores: true });
  console.log(`DEPLOY: uploading ${fileCount.toLocaleString()} files (Cloudflare Pages allows ${pagesFileLimit.toLocaleString()})`);
  if (fileCount > pagesFileLimit) {
    console.error(
      `DEPLOY: ${(fileCount - pagesFileLimit).toLocaleString()} files over the Pages limit. ` +
        "Park another finished season with --exclude <relative/path> before deploying."
    );
    status = 1;
  } else if (options.dryRun) {
    console.log(`DEPLOY: --dry-run, skipping "wrangler pages deploy . --project-name ${options.projectName}"`);
    status = 0;
  } else {
    const args = ["--yes", "wrangler", "pages", "deploy", ".", "--project-name", options.projectName, ...options.extra];
    // Node refuses to spawn npx.cmd directly on Windows, so go through the
    // shell there and quote every argument ourselves.
    const onWindows = process.platform === "win32";
    const result = onWindows
      ? spawnSync(`npx.cmd ${args.map((arg) => `"${arg}"`).join(" ")}`, { cwd, stdio: "inherit", shell: true })
      : spawnSync("npx", args, { cwd, stdio: "inherit" });
    if (result.error) throw result.error;
    status = result.status ?? 1;
  }
} finally {
  putBackParked();
}

process.exit(status);
