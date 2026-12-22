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
  // TRICK AND SWITCHEROO. The registry's `swap_items` names no target, so the move was offered
  // with none and swapped nothing. The game lets either be used on the partner as well as on a
  // foe (Trick onto a Guts partner's Flame Orb), so they are `any`, like Quash.
  trick: Object.freeze([{ op: "swap_items", target: "any" }]),
  switcheroo: Object.freeze([{ op: "swap_items", target: "any" }]),
  // THROAT CHOP, a damaging move: its op is a secondary effect (`TournamentTest.secondaries`),
  // so Sheer Force, Shield Dust and a Substitute stop it as they stop any other.
  throatchop: Object.freeze([{ op: "throat_chop", target: "target", chance: 100 }]),
});

/** The op names above, for `RUNNABLE_OPS`. `swap_items` is the registry's own, listed there. */
export const CHAMPIONS_MOVE_OP_NAMES = Object.freeze(["haze", "perish_song", "yawn", "disable",
  "substitute", "ally_switch", "quash", "after_you", "instruct", "throat_chop"]);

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

// Four more, added on 21 Dec 2026 after the ten above: moves the game offered and the engine
// played wrong rather than not at all. Measured over the Doubles library: Trick is on 37.6% of
// Rotom-Heat, 26% of Gholdengo and 24.5% of Indeedee; Throat Chop on 25.7% of Flamigo and 22.8%
// of Incineroar; Spiky Shield on 78.6% of Glimmora and 76.3% of Chesnaught, King's Shield on
// 87.9% of Aegislash, Baneful Bunker on 85.3% of Toxapex; Hyper Beam on 53% of Sylveon and
// Meteor Assault on 71.4% of Sirfetch'd.

/**
 * HYPER BEAM AND ITS KIND: once one lands -- on the Pokemon, on its Substitute, or for a
 * knockout -- its user spends its next turn recharging, with nothing to choose and no switch.
 * A miss, or a Protect that stopped it, costs nothing. The games' `recharge` flag; the same ten
 * `INSTRUCT_REFUSES` lists.
 *
 * Counted in end-of-turn ticks, as the games' own `mustrecharge` is (duration 2): set when the
 * move lands, one tick at the end of that turn, and the turn after is the one it loses. The
 * engine used to price these moves at half their damage every turn instead, which a battle that
 * is played out turn by turn cannot be: a Hyper Beam missed one time in two and never recharged.
 */
export const RECHARGE_MOVES = new Set(["hyperbeam", "gigaimpact", "blastburn", "frenzyplant",
  "hydrocannon", "rockwrecker", "roaroftime", "prismaticlaser", "eternabeam", "meteorassault"]);
export const RECHARGE_TICKS = 2;

/**
 * THROAT CHOP: no sound move for the rest of the turn it lands on and the whole of the next
 * (the games' `throatchop` volatile, duration 2). A sound move chosen before the chop landed is
 * refused when its turn comes: "The effects of Throat Chop prevent X from using certain moves!"
 */
export const THROAT_CHOP_TICKS = 2;

/**
 * THE PROTECTING MOVES THAT ANSWER A CONTACT MOVE THEY STOP. Champions changes only their PP
 * (5 for Spiky Shield, King's Shield, Baneful Bunker and Obstruct); what they do is Scarlet and
 * Violet's: Spiky Shield takes an eighth of the attacker's max HP, King's Shield lowers its
 * Attack by one, Obstruct its Defense by two, Silk Trap its Speed by one; Baneful Bunker poisons
 * it and Burning Bulwark burns it. Silk Trap and Burning Bulwark are not in Champions and are
 * listed so a set that carries one anyway is played right.
 */
// The stat and condition words are the registry's (`stageField`, `statusField`).
export const GUARD_CONTACT = Object.freeze({
  spikyshield: Object.freeze({ hurt: 1 / 8 }),
  kingsshield: Object.freeze({ stat: "attack", by: -1 }),
  obstruct: Object.freeze({ stat: "defense", by: -2 }),
  silktrap: Object.freeze({ stat: "speed", by: -1 }),
  banefulbunker: Object.freeze({ status: "poison" }),
  burningbulwark: Object.freeze({ status: "burn" }),
});

/**
 * The protecting moves that stop attacks only: a status move goes through them as though
 * nothing stood there (the games' `checkMoveBypassesProtect(..., false)`). Protect, Detect,
 * Spiky Shield and Baneful Bunker stop both.
 */
export const GUARD_LETS_STATUS = new Set(["kingsshield", "obstruct", "silktrap", "burningbulwark"]);
