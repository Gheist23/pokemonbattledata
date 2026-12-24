// /team-builder/?campaign=<code> -- the teams from a creator collaboration,
// already in the library when the visitor arrives.
//
// Somebody who typed a URL off a YouTube video has about two seconds of
// patience, so the point of this file is that there is nothing to do on
// arrival: the teams are there, the first one is open, and the overview below
// is already scoring it.
//
// THREE RULES IT HOLDS TO.
//
//   1. IT NEVER TAKES ANYTHING AWAY.  Every team is ADDED.  A visitor who has
//      been building for a month keeps all of it; the campaign's teams go in
//      beside theirs, and the one that ends up open is the campaign's first.
//
//   2. IT ONLY HAPPENS ONCE.  The code is remembered in localStorage, so a
//      reload, a back button or a second visit from the pinned comment does not
//      hand anybody a second set of five. `?campaign=giuseppe&again=1` is the
//      way back in for the person checking that it still works.
//
//   3. IT CANNOT BREAK THE PAGE.  A missing file, a 404, a team whose paste no
//      longer resolves: each one is skipped and the Team Builder opens normally.
//      Nothing here is allowed to throw into the page's boot.

const SEEN_KEY = "cbd.campaign.loaded";

// WHICH CAMPAIGN THIS BROWSER LAST ARRIVED ON, AND WHICH DAY -- for the SALE, not the funnel.
//
// pro-tool/plans/index.html reads this to name the campaign in the label Stripe stores, and
// that page has no module graph, so the key is spelled out there too (tests/
// run-campaign-attribution.mjs holds the two spellings together). Without it a sale named its
// campaign only if the Pro ask was clicked in the very visit that arrived on the link, and
// almost nobody buys then: the gate opens after three free runs, so the December 2026
// collaboration started 27 trials in nine days and not one of them was tagged.
//
// Last touch wins: arriving on a second campaign replaces the first. Only the code and the DAY
// are kept -- the code is the same string for everybody who followed the link, and no time,
// visitor id or anything about the person goes in.
export const ARRIVAL_KEY = "cbd.campaign.arrival";

/** "" for anything that is not a campaign code, so the fetch below can only
 *  ever reach a file under data/campaigns/. */
export function cleanCampaignCode(raw) {
  const code = String(raw || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  return code.length >= 2 && code.length <= 32 ? code : "";
}

function alreadyLoaded(code) {
  try {
    return (JSON.parse(localStorage.getItem(SEEN_KEY) || "[]") || []).includes(code);
  } catch {
    return false;
  }
}

function remember(code) {
  try {
    const seen = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]") || [];
    if (!seen.includes(code)) seen.push(code);
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen.slice(-20)));
  } catch {
    // Private browsing with storage switched off: the teams still load, they
    // just load again next time. That is the right way round.
  }
}

/** Record a real arrival on `code` (see ARRIVAL_KEY). Called only once the campaign is known
 *  to exist -- its teams loaded, or this browser already holds them -- so a made-up
 *  `?campaign=` can never become a sale's label. */
function rememberArrival(code) {
  try {
    localStorage.setItem(ARRIVAL_KEY, JSON.stringify({ code, at: new Date().toISOString().slice(0, 10) }));
  } catch {
    // No storage: the sale goes untagged, exactly as it did before this existed.
  }
}

/**
 * The campaign a sale made NOW belongs to, or "".
 *
 * The rule pro-tool/plans/index.html applies inline, for the one other place that opens a
 * checkout: the milestone wheel (builder/wheel-gift.js). That page has to work without a module
 * graph, so the two are separate copies and tests/run-wheel.mjs runs both over the same storage.
 */
const CAMPAIGN_DAYS = 90;
const LEGACY_UNTIL = "2027-03-05";
export function arrivedCampaign(now = Date.now()) {
  try {
    const arrival = JSON.parse(localStorage.getItem(ARRIVAL_KEY) || "null");
    if (arrival && typeof arrival === "object") {
      const at = Date.parse(arrival.at);
      return !Number.isNaN(at) && now - at <= CAMPAIGN_DAYS * 86400000 ? cleanCampaignCode(arrival.code) : "";
    }
    // Before the arrival was recorded there was only the undated list of loaded campaigns.
    if (new Date(now).toISOString().slice(0, 10) > LEGACY_UNTIL) return "";
    const loaded = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]");
    return Array.isArray(loaded) && loaded.length ? cleanCampaignCode(loaded[loaded.length - 1]) : "";
  } catch {
    return "";
  }
}

export async function loadCampaign(code) {
  // `cache: "no-store"`, not the usual default: this file is edited between the
  // page going up and the video going out, and a visitor who looked early must
  // not be served the empty version from their own cache on the day.
  const response = await fetch(`/data/campaigns/${code}.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`campaign ${code}: ${response.status}`);
  return response.json();
}

/**
 * Put a campaign's teams into the library.
 *
 * @param {string}   code        the campaign, from ?campaign=
 * @param {object}   deps
 * @param {Function} deps.parse  a Showdown paste -> sets
 * @param {Function} deps.add    (sets, title) -> adds a team, returns it
 * @param {Function} [deps.select] (id) -> opens that team
 * @param {Function} [deps.setFormat]
 * @param {Function} [deps.fetchCampaign] to read the file some other way (tests)
 * @param {object}   [options]   { force } to load again over the once-only rule;
 *                               { only } a 1-based team number, for a link that
 *                               offers ONE team and must not quietly add five
 * @returns {Promise<{loaded: number, titles: string[], campaign: object|null}>}
 */
export async function installCampaignTeams(code, deps, { force = false, only = 0 } = {}) {
  const empty = { loaded: 0, titles: [], campaign: null };
  const clean = cleanCampaignCode(code);
  if (!clean) return empty;
  // One team asked for by number is always honoured: the "seen" rule is there
  // so a reload does not re-add the whole set, not to refuse a second team.
  if (!force && !only && alreadyLoaded(clean)) {
    // Coming back on the link is still arriving on it: the sale it leads to is this campaign's.
    rememberArrival(clean);
    return { ...empty, skipped: "seen" };
  }

  const fetchCampaign = deps.fetchCampaign || loadCampaign;
  let campaign;
  try {
    campaign = await fetchCampaign(clean);
  } catch {
    return empty;
  }

  // TWO LINKS, ONE SET OF TEAMS (`teamsFrom`).
  //
  // A creator's long video and their short go out on the same day and show the
  // same five teams, but each needs its OWN URL or there is no way to tell which
  // one brought anybody -- which is the whole reason the second one is being paid
  // for separately. Copying the pastes into a second file would mean two files to
  // keep in step and a silent drift the day one of them is corrected, so the
  // second file carries no pastes at all and names the first instead.
  //
  // The identity stays with the arriving code (its own creator, its own video,
  // its own funnel under /api/campaign/<code>); only the teams are borrowed.
  let teamsCode = clean;
  const borrowFrom = cleanCampaignCode(campaign?.teamsFrom);
  if (borrowFrom && borrowFrom !== clean) {
    teamsCode = borrowFrom;
    // Rule 2 holds ACROSS the pair: somebody who watched the video and then the
    // short must not be handed the same five teams twice. The seen-check is on
    // the teams, not on the link.
    if (!force && !only && alreadyLoaded(borrowFrom)) {
      remember(clean);
      rememberArrival(clean);
      return { ...empty, campaign, skipped: "seen" };
    }
    try {
      const source = await fetchCampaign(borrowFrom);
      // Own fields win -- this campaign's creator, video and code are its own --
      // and the teams come from the file that actually holds the pastes.
      campaign = { ...source, ...campaign, teams: source?.teams };
    } catch {
      // The borrowed file is missing or unreadable: the Team Builder still opens,
      // which is rule 3. One link being broken may not break the other.
      return empty;
    }
  }

  const teams = Array.isArray(campaign?.teams) ? campaign.teams : [];
  // The format the teams were built for, decided before any team is read: a
  // Doubles team scored against the Singles meta is a different team.
  const format = campaign?.format;
  if (deps.setFormat && (format === "Singles" || format === "Doubles")) deps.setFormat(format);

  const titles = [];
  // Forwards: the library column draws the teams in the order they were added,
  // so this is the order they are numbered in the video. The first one is then
  // selected explicitly at the end -- adding a team selects it, so without that
  // the visitor would be left looking at team five.
  let first = null;
  for (let index = 0; index < teams.length; index += 1) {
    if (only && index !== only - 1) continue;
    const entry = teams[index];
    const paste = String(entry?.showdown || "").trim();
    if (!paste) continue;
    let sets = [];
    try {
      sets = deps.parse(paste) || [];
    } catch {
      continue; // one unreadable paste must not cost the other four
    }
    if (!sets.length) continue;
    const title = String(entry?.title || "").trim() || `${campaign?.creator?.name || clean} team ${index + 1}`;
    const created = deps.add(sets.slice(0, 6), title);
    if (!first && created && created.id) first = created.id;
    titles.push(title);
  }

  // The video's first team is what is open when the page settles.
  if (first && deps.select) deps.select(first);
  // Both: the link, so this URL short-circuits next time, and the teams, so the
  // other link that shares them does too.
  if (titles.length) {
    remember(clean);
    if (teamsCode !== clean) remember(teamsCode);
    // The arriving link, not the file the teams were borrowed from: the short's own code is
    // what its sales must carry, or the two placements could not be told apart.
    rememberArrival(clean);
  }
  return { loaded: titles.length, titles, campaign };
}
