// V580: Black Sludge is not Leftovers -- and the game does not have it at all.
//
// V579 named this and scoped it out: `tournament-test.js` carried
// `leftovers: item === "leftovers" || item === "blacksludge"`, so a Black Sludge holder was
// HEALED a sixteenth whatever its type, where the game heals only a Poison one and takes an
// eighth from everything else. The Companion has had both halves right since its first commit
// (`mcts/engine.py`: -12.5 to a non-Poison holder, +6.25 to a Poison one).
//
// MEASURED FIRST, 4 Dec 2026, and the measurement moved the whole question:
//
//     POKEMON CHAMPIONS DOES NOT HAVE BLACK SLUDGE.
//
//     the game's own assets   pokemon_champions_assets/items/*.png   211 items, no Black Sludge
//     what the builder offers data/builder/app-data.json `items`     211 items, no Black Sludge
//     the site's item pages   items/                                 211 + index, no page
//
// `assets` and `app-data` agree name for name, so the list is not stale. And the item is in no
// data anywhere: 0 of 274 ranked Doubles sets, 0 of 282 Singles, 0 in `known-teams.json`, 0 in
// `pokemon-sets.json`. There is no Black Sludge, so there is no holder, so the old line could
// never fire. Nothing a player could reach was wrong.
//
// SO WHY FIX IT AT ALL, rather than delete the branch? Because deleting it would leave the two
// engines disagreeing BY DESIGN -- the Companion modelling the item, this side silently not --
// and the next person to find that has to work out which was deliberate. Made right instead,
// both halves, the Companion's own numbers: if Champions ever ships the item, both engines are
// already correct and neither has to be found again.
//
// THE REAL FINDING is in the suite, not here: asking which items the ENGINE knows that the GAME
// does not turns up eighteen -- five on this side, sixteen in the app. Two of them, Lax Incense
// and Razor Fang, were added by the 20 Nov 2026 item audit itself, which asked only the opposite
// question ("which items the meta brings does the engine not know?") and recorded that it had
// closed the drift. `tests/run-game-items.mjs` asks both directions.

/** The rule as a version, so a suite can make it inert. */
export const BLACK_SLUDGE = 1;

/**
 * THE ITEMS THIS MODULE IS ABOUT, declared rather than left to be grepped for.
 *
 * `tests/run-black-sludge.mjs` sets every item either engine names against the game's own list.
 * It finds a plain `item === "x"` by pattern, but a rule module compares a COMPACTED key
 * (`String(item).toLowerCase().replace(...) === "blacksludge"`), which no sane pattern catches --
 * so moving this comparison out of `tournament-test.js` and into here would have hidden it from
 * the very guard that is shipping beside it. Measured: it did, on the first run.
 *
 * Any rule module that names an item exports this, and the guard reads it.
 */
export const ITEMS_NAMED = Object.freeze(["blacksludge"]);

/** The stamp a recorded result carries when this rule shaped it. */
export const BLACK_SLUDGE_STAMP = "black_sludge";

/**
 * THE GAME'S TWO HALVES, and they are not the same fraction.
 *
 * A Poison-type holder is healed a SIXTEENTH; everything else loses an EIGHTH. Every release
 * since V577 has had to price both halves of a rule, and this is the clearest case of it: the
 * old line paid one half to everybody.
 */
export const BLACK_SLUDGE_HEAL = 1 / 16;
export const BLACK_SLUDGE_HURT = 1 / 8;

/** V580's rule as a version: absent means the fallback, 0 means off (the world before it). */
export function blackSludgeOption(value, fallback = BLACK_SLUDGE) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function isSludge(item) {
  return String(item || "").toLowerCase().replace(/[^a-z0-9]+/g, "") === "blacksludge";
}

/**
 * Does this holder get the sixteenth back? Only a Poison type.
 *
 * With the rule OFF this returns true for ANY holder, which is deliberately the world before
 * V580 -- the suite drives that path to prove the fix is what changed the numbers.
 */
export function blackSludgeHeals(item, types = [], on = true) {
  if (!isSludge(item)) return false;
  return on ? (types || []).includes("Poison") : true;
}

/** Does this holder lose the eighth? Everything that is not a Poison type. */
export function blackSludgeHurts(item, types = [], on = true) {
  if (!on || !isSludge(item)) return false;
  return !(types || []).includes("Poison");
}

/** The stamp, in the shape every other rule module on this side publishes it. */
export function blackSludgeStamp(on = true) {
  return on ? { [BLACK_SLUDGE_STAMP]: BLACK_SLUDGE } : {};
}
