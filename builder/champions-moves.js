// Ten moves a played game could not use at all, as Pokemon Champions plays them.
//
// Haze, Yawn, Perish Song, Ally Switch, Quash, Instruct, Disable, Substitute, After You and
// Explosion were drawn on the move sheet and could not be chosen, by the player or by the Solver.
// Measured on 21 Dec 2026 over the Doubles library: 41 sets carry one of them (Haze 12, Yawn 8,
// Perish Song 5, Ally Switch 4, Quash 3, Instruct 3, Disable 2, Substitute 2, After You 1,
// Explosion 1). Two causes:
//
//   * the effects registry the site ships (`data/builder/move-effects.json`) has nothing for nine
//     of them -- Yawn has an op, `volatile`, that no engine branch runs -- and `Solver.effectActions`
//     offers a status move only when every one of its ops is runnable;
//   * Explosion is an attack, and the move kit leaves out every move that knocks out its own
//     user (`TeamEvaluator.selfDestructs`), so the planner does not throw its user away.
//
// The ops below are written here rather than shipped in the registry, because the registry is
// compiled from the Companion and none of these has an engine branch there that the site could
// mirror. `TournamentTest.moveInfo` hands them out only to an engine with `championsRule` on --
// the played game and the Solver page -- so the published Tournament Test never sees them.
//
// The rules are Scarlet/Violet's, which Champions keeps for these moves; what Champions changed
// is in its own move data (`app-data.json`): the PP (Perish Song 8, Yawn and Substitute 12, Ally
// Switch, Quash, Instruct and After You 16), and Ally Switch's own text says the consecutive-use
// rule: "With each consecutive use this move's chance of success becomes 1/3 of what it was
// before."
//
// Not deployed as data: this is a builder module like `champions-rules.js`.

/**
 * The ops each move runs. The `target` words are the registry's, plus two of this file's:
 * `field` (every Pokemon standing, settled before the per-target loop) and `any` (the one
 * Pokemon chosen, ally OR foe: After You, Quash and Instruct are used on a partner as often as
 * on a foe). `unblockable` is a move Protect does not stop (After You has no Protect flag).
 */
export const CHAMPIONS_MOVE_OPS = Object.freeze({
  haze: Object.freeze([{ op: "haze", target: "field" }]),
  perishsong: Object.freeze([{ op: "perish_song", target: "field", count: 3 }]),
  yawn: Object.freeze([{ op: "yawn", target: "target" }]),
  disable: Object.freeze([{ op: "disable", target: "target" }]),
  substitute: Object.freeze([{ op: "substitute", target: "user", fraction: 0.25 }]),
  allyswitch: Object.freeze([{ op: "ally_switch", target: "user" }]),
  quash: Object.freeze([{ op: "quash", target: "any" }]),
  afteryou: Object.freeze([{ op: "after_you", target: "any", unblockable: true }]),
  instruct: Object.freeze([{ op: "instruct", target: "any" }]),
});

/** The op names above, for `RUNNABLE_OPS`. None of them appears in the shipped registry. */
export const CHAMPIONS_MOVE_OP_NAMES = Object.freeze(["haze", "perish_song", "yawn", "disable",
  "substitute", "ally_switch", "quash", "after_you", "instruct"]);

/**
 * Attacks that knock out their own user. "Always": Explosion, Self-Destruct and Misty Explosion
 * faint their user whether or not anything is hit, and hit every Pokemon next to it, the
 * partner included. Damp anywhere on the field stops the move, and then nobody faints.
 */
export const SELF_KO_ATTACKS = new Set(["explosion", "selfdestruct", "mistyexplosion"]);

/** Status moves that knock out their user only when they land ("if hit"). */
export const SELF_KO_IF_HIT = new Set(["memento"]);

/**
 * Status moves that go through a Substitute (the games' `bypasssub`). Every other status move
 * aimed at a Pokemon behind one fails; a sound move gets through whatever it is, and so does a
 * user with Infiltrator.
 */
export const SUB_BYPASS = new Set(["taunt", "encore", "disable", "torment", "instruct", "afteryou",
  "helpinghand", "psychup", "skillswap", "roleplay", "spite", "imprison", "curse", "foresight",
  "odorsleuth", "miracleeye", "transform", "sketch", "speedswap", "guardswap", "powerswap",
  "heartswap", "playnice", "conversion2", "reflecttype", "haze", "allyswitch", "perishsong"]);

/**
 * The moves Instruct will not make a Pokemon repeat: the games' `failinstruct` list, every move
 * that charges or needs a recharge turn, and the two that cannot be used twice in a row.
 */
export const INSTRUCT_REFUSES = new Set(["instruct", "assist", "beakblast", "belch", "bide",
  "celebrate", "copycat", "focuspunch", "iceball", "kingsshield", "mefirst", "mimic", "mirrormove",
  "naturepower", "obstruct", "outrage", "petaldance", "rollout", "shelltrap", "sketch", "sleeptalk",
  "struggle", "thrash", "transform", "uproar", "ragingfury",
  "bounce", "dig", "dive", "fly", "freezeshock", "geomancy", "iceburn", "meteorbeam", "phantomforce",
  "razorwind", "shadowforce", "skullbash", "skyattack", "skydrop", "solarbeam", "solarblade",
  "electroshot",
  "hyperbeam", "gigaimpact", "blastburn", "frenzyplant", "hydrocannon", "rockwrecker", "roaroftime",
  "prismaticlaser", "eternabeam", "meteorassault",
  "gigatonhammer", "bloodmoon"]);

/**
 * Disable: the target's last move, for four of its turns. Set as end-of-turn ticks: five when
 * the target has already moved this turn (this turn's end does not count), four when it has
 * still to move -- the turn it is disabled on is then the first of the four.
 */
export const DISABLE_TICKS_MOVED = 5;
export const DISABLE_TICKS_WAITING = 4;

/** Yawn: drowsy now, asleep at the end of the NEXT turn -- two end-of-turn ticks. */
export const YAWN_TICKS = 2;

/** Perish Song: a count of three, then it faints at the end of the turn the count reaches 0. */
export const PERISH_TICKS = 4;

// The two moves that cannot be used twice in a row. Champions' Disable lets one through when it
// was chosen before Disable landed (Showdown's `champions` mod, `disable.condition.onBeforeMove`:
// `!move.flags['cantusetwice']`); the research thread lists it as a probable bug of the game's,
// and it is the game's.
export const DISABLE_IGNORES = new Set(["gigatonhammer", "bloodmoon"]);
