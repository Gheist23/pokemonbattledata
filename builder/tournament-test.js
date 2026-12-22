// Test against Tournament Teams: our team plays real tournament teams
// (data/builder/known-teams.json), one short game for every choice of Pokémon
// each side can bring.
//
// A game. Both sides bring BRING[format] Pokémon (four in Doubles, three in Singles)
// and lead with the ACTIVE[format] that do the most on turn 1 (kit().lead).
//   Entry    Intimidate and weather / terrain Abilities trigger in Speed order, so the
//            slower setter's weather or terrain stays.
//   Turn 1   each lead picks one action. First the plays that decide the turn: Fake Out
//            (on a target that can flinch, their Tailwind or Trick Room setter first),
//            Tailwind, Trick Room (when its side brought the slower Pokémon). Then Taunt on
//            their Trick Room / Tailwind setter, Follow Me / Rage Powder (when the partner
//            sets up, or there is nothing to put to sleep), sleep (Spore, Sleep Powder...),
//            a spread Speed drop (Icy Wind, Electroweb, Bulldoze) when the other leads are
//            faster, otherwise the most valuable of: its best attack (a knockout first,
//            else the most damage for the target's HP; First Impression counts here, at
//            +2), an Attack / Sp. Atk drop (Snarl, Parting Shot, Charm, Struggle Bug...),
//            Will-O-Wisp, Encore (on a Fake Out or other support user that moves first)
//            and Taunt. Helping Hand replaces an attack when the partner's boosted attack
//            is worth more. Finally, knowing what the other side plans: Protect for a lead
//            that would be knocked out, Wide Guard against spread moves and Quick Guard
//            against Fake Out and other priority moves when they save more than the lead's
//            own attack. Actions go by priority, then Speed; a Speed tie is decided by the two
//            Pokémon themselves and never by which side they are on, and two Pokémon that are the
//            same in every way act at the same time -- neither takes the other's action away, and
//            both strike with the stats they had before either moved. Taunt stops status moves,
//            Protect blocks everything aimed at its user, Prankster status moves fail on
//            Dark types, Good as Gold and Magic Bounce stop status moves.
//   Partner  Earthquake, Surf, Discharge, Bulldoze and the other "every Pokémon next to the
//            user" moves hit the user's partner too. Such a move is picked only when what
//            it does to the foes is worth more than what it does to the partner, and a
//            Speed drop is never used when it would hit the partner. A partner knocked out
//            this way does not count as a knockout for anyone.
//   Turns 2-4 three more PLANNED turns, each decided by the same machinery as turn 1
//            (TOURNAMENT_DEPTH): Protect, Wide and Quick Guard, Helping Hand, sleep, Taunt, Encore,
//            a stat drop, and a Trick Room or Tailwind that is not up yet are all available on them.
//            Fake Out and First Impression are not -- they work on the turn their user comes in, and
//            only turn 1's leads have come in. Protect fails when its user protected the turn before
//            (TOURNAMENT_GUARD), so a lead cannot refuse every turn of the game for nothing.
//   Turn 5+  every active Pokémon attacks on the board the first four turns left: Speed and Attack
//            drops stay (a move's guaranteed drop, like Snarl's or Icy Wind's, applies on every hit),
//            sleep costs its target kit.sleepTurns actions and Encore IDLE_TURNS, a burn
//            halves physical damage and takes 1/16 HP a turn, HP carries over, Focus Sash and
//            Sitrus Berry work once. Tailwind's 3 turns and Trick Room's 4 are counted from the turn
//            they went up and tick on every planned turn after it, so a turn-1 Tailwind is spent by
//            turn 5 and a turn-1 Trick Room has one turn left. A Pokémon that faints is replaced
//            from the back until one side is out or the turn cap is reached. Everyone replaced on the
//            same turn comes in together, in Speed order, so a replacement's Intimidate reaches the
//            other side's replacement too and the slower setter's weather stands whichever side it is on.
// Damage is the calc engine's exact expected damage (mean roll x accuracy, halved for
// moves that need a recharge turn) for the board's weather, terrain, stat stages, burn
// and Helping Hand. Eruption, Water Spout and Dragon Energy are as strong as the HP their user has
// left (TOURNAMENT_FALLOFF). Every game has a field of its own and the board is its only source, so the
// shared Field settings (Weather, Terrain, Trick Room, Tailwind, Reflect, Light Screen) do not
// apply here -- the results name the ones a run ignored (`ignoredField`).
// The game's value = 50 + 50 x (our HP left - their HP left), each side's HP as a share
// of what it brought, kept to 0..100.
//
// Every game is played nine times (TOURNAMENT_DEPTH). Each side picks one of three stances for turn
// 1 -- the line above, everyone who can Protect protecting, or everyone attacking -- and the game is
// played once for every pair of them. Each side then takes the stance that holds up best against all
// three of the other's, blind, by the same rule it brings by. So no side is credited for a turn the
// other side could simply refuse.
//
// A matchup is every bring of ours against every bring of theirs. Both sides bring blind: each
// takes the Pokémon that hold up best against every answer the other could make (ties to the
// better average, then the lower line-up), and the matchup's score is the one game those two
// choices play. Neither side sees the other's choice, and a Speed tie is decided by the two
// Pokémon themselves and not by which side they are on, so the same two teams score the same
// whichever of them is "ours": A against B and B against A add up to 100, and a team against
// itself scores exactly 50. That is why 50 is even.
//
// One Mega Evolution a side. Only one Pokémon per side may Mega-Evolve in a battle, so a
// bring carries one Mega Stone: a second stone is a dead item slot, and no bring that can
// avoid it is offered. When a side must bring two holders anyway -- a lead pair of the
// matrix, or a team with almost nothing else -- one of them Mega-Evolves and the other
// plays its own base form, with the stone still in hand: base stats, base Ability, base
// Speed. Which one it is, is a choice: the holder that gains the most by Mega-Evolving,
// counting the extra stats, a new Ability, a new typing, and a lead that can Mega-Evolve on
// turn 1. This is the Companion's rule (lead_optimizer/mega_rule.py).
//
// The lead matrix: in Doubles every pair of ours plays the pairs they lead with most often,
// a full 2 vs 2 game of just those four (the four planned turns and the fight after them,
// searched exactly as the scoring game is -- TOURNAMENT_DEPTH version 2), each of their
// Pokémon on its most common tournament set; in Singles every Pokémon of ours plays their
// most common Pokémon 1 vs 1.
//
// Variable-power attacks: a physical or special move the move table lists at 0 power is still an
// attack when the engine prices it -- Gyro Ball, Electro Ball, Reversal and the rest of the named
// set (TOURNAMENT_VAR_POWER).

import { compact, intimidateOffsets, makeMon, RESIST_BERRIES, TERRAIN_SEEDS } from "./engine.js";
import { mostSimilarTeam } from "./known-teams.js";
import { resultRecoilShare } from "./self-cost.js";
import { classifyArchetype, tailwindBeneficiaries } from "./team-checks.js";
import { ORB_IMMUNITY, ROLLOUT_ITEM_STATUS, rolloutItemKey } from "./rollout-status-items.js";
import {
  BURN_FED, BURN_IMMUNE, POISON_FED, POISON_HEAL_SHARE, POISON_IMMUNE, STATUS_PROFIT,
  poisonFeeds, proofSet, statusProfitOption,
} from "./status-profit.js";
import { MAGIC_GUARD, guardsAgainstResidual, magicGuardOption } from "./magic-guard.js";
import {
  BLACK_SLUDGE, BLACK_SLUDGE_HEAL, BLACK_SLUDGE_HURT,
  blackSludgeHeals, blackSludgeHurts, blackSludgeOption,
} from "./black-sludge.js";
import {
  QUICK_FEET,
  ignoresParalysisSpeedDrop, quickFeetOption, speedFedByStatus, speedGain, statusShare,
} from "./quick-feet.js";
import {
  MID_RUN_DAMAGE, MON_STATUS,
  burnWasHandedToTheCalculator, damageFedBy, midRunDamageOption,
} from "./mid-run-damage.js";
import {
  CHAMPIONS_RULES, TAILWIND_SET, TRICK_ROOM_SET,
  championsRulesOption, paralysisLoss, thawsOnTry,
} from "./champions-rules.js";
import {
  ITEM_TRIGGERS, itemTriggersOption, UNBURDEN_SPEED, TERRAIN_SEED_STAGE, HERB_RESTORES,
} from "./item-triggers.js";
import {
  CHAMPIONS_MOVE_OPS, CHAMPIONS_MOVE_OP_NAMES, SELF_KO_ATTACKS, SELF_KO_IF_HIT, SUB_BYPASS,
  INSTRUCT_REFUSES, DISABLE_TICKS_MOVED, DISABLE_TICKS_WAITING, YAWN_TICKS, PERISH_TICKS, DISABLE_IGNORES,
  RECHARGE_MOVES, RECHARGE_TICKS, THROAT_CHOP_TICKS, GUARD_CONTACT, GUARD_LETS_STATUS,
} from "./champions-moves.js";

/** Which slot of `st` a condition lives in, or "" for a word this model has no slot for.
 *
 * Extracted from `applyStatus`, which held the only copy inline. The cure side added by
 * `cure_status` reads the same table rather than carrying a second one that can drift from it,
 * and `STATUS_SLOTS` is the whole list for the moves that cure everything at once.
 *
 * A condition in this engine is a PROBABILITY and not a flag, so both sides work in shares of
 * one: a 30% burn is three tenths of the slot, and curing it gives three tenths back. */
export function statusField(status) {
  const kind = String(status || "").toLowerCase();
  if (kind === "burn") return "brn";
  if (kind === "poison") return "psn";
  if (kind === "badly_poisoned" || kind === "toxic") return "tox";
  if (kind === "paralysis") return "par";
  if (kind === "sleep") return "slp";
  if (kind === "freeze") return "frz";
  return "";
}

/** Which stage field a registry stat name lives in, or "" for one this model has no field for.
 *
 * Extracted from `shiftStages`, which held the only copy inline. `set_stage` needs to READ the
 * current stage before it can work out the step that reaches the one it wants, and a second copy
 * of this table beside it would be a second thing to keep in step with the first. */
export function stageField(stat) {
  const name = String(stat || "").toLowerCase();
  if (name === "attack") return "atk";
  if (name === "special_attack" || name === "sp_attack" || name === "spatk") return "spa";
  if (name === "defense") return "def";
  if (name === "special_defense" || name === "sp_defense" || name === "spdef") return "spd";
  if (name === "speed") return "spe";
  return "";
}

/** Every major condition, in slot order. What a move that names none of them cures. */
export const STATUS_SLOTS = Object.freeze(["brn", "psn", "tox", "par", "slp", "frz"]);

const BRING = { Singles: 3, Doubles: 4 };
const ACTIVE = { Singles: 1, Doubles: 2 };
const TURN_CAP = { Singles: 12, Doubles: 10 };
// Bring options the results list: the recommended one and the next strong choices.
const BRING_OPTIONS = { Singles: 3, Doubles: 4 };
const TAILWIND_TURNS = 3; // the turns after the one it is set on (4 counting that turn)
const TRICK_ROOM_TURNS = 4; // the turns after the one it is set on (5 counting that turn)
// Encore costs its target the next two actions. Sleep does NOT use this: a sleep move costs
// `kit.sleepTurns` actions, which is its own entry in SLEEP_MOVES (Spore 2, every other one 1).
const IDLE_TURNS = 2;
const BATCH = 8;
const MATRIX_ROWS = 40;
const MATRIX_EVERY = 8; // snapshots between lead-matrix refreshes while running (64 teams)
const ID_SPAN = 1 << 16;
const MAX_CACHED_HITS = 1500000;
export const MATCHUP_BANDS = { favourable: 55, unfavourable: 45 };
// v11: the compiled move and Ability effects are modelled (TOURNAMENT_EFFECTS). Counter, Metal
// Burst and Mirror Coat deal damage at all for the first time -- all three scored exactly 0
// before, because the Test never recorded the damage they are made of; Defense and Sp. Def stages
// exist at all for the first time (`def` was read when pricing a hit and written nowhere, so
// every defensive stat change in the game was invisible); the secondary effects damaging moves
// carry -- flinch, burn, poison, paralysis, stat drops -- are modelled as expectations; poison and
// the weather chip, Leftovers, draining moves and the Abilities that answer a contact move (Rough
// Skin, Iron Barbs, Rocky Helmet) are settled at the end of the turn; and paralysis halves Speed.
// Every one of those changes what a cell IS, so every score a v10 snapshot holds is a different
// number and a restored one would be drawn beside these as though they were comparable.
//
// None of it changes how a bring or a stance is CHOSEN, and the test stays even: measured
// bit-exact with the registry loaded, 208 of 208 mirrors score exactly 50 and 432 of 432 seat
// swaps make exactly 100. That is what the expectations are FOR. The first attempt applied a
// flinch the moment the hit landed, which made the loss depend on who acted first -- in a mirror
// the Pokemon listed first flinched the other and was never flinched back, and 9 of 42 Doubles
// mirrors stopped being exactly 50. It is accumulated and read through `freezeRun` now.
// v10: the scoring game is FOUR planned turns, not two, and the lead matrix is that same searched
// game (TOURNAMENT_DEPTH version 2); Protect fails when its user protected the turn before
// (TOURNAMENT_GUARD); and a physical or special move the move table lists at 0 power is still an
// attack when the engine prices it (TOURNAMENT_VAR_POWER). All three change what a cell IS, so every
// score a v9 snapshot holds is a different number and a restored one would be drawn beside these as
// though they were comparable. None of them changes how a bring or a stance is CHOSEN, which is why
// the test stays even (measured bit-exact: a team scores exactly 50 against itself and A against B
// plus B against A make exactly 100, at every version of every stamp).
// v9: the game that scores is played TWO planned turns deep and searched (TOURNAMENT_DEPTH), and
// Eruption, Water Spout and Dragon Energy weaken as their user is hurt (TOURNAMENT_FALLOFF), so every
// score a v8 snapshot holds is a different number and a restored one would be drawn beside these as
// though they were comparable. Both rules change what the grid cell IS, not how it is chosen: the
// bring is still the maximin of the grid and the score is still one of its cells, which is why the
// test stays even (a team scores exactly 50 against itself and A against B plus B against A make
// exactly 100, both measured bit-exact under the new rules).
// v8: `unevenStages` names a stat stage pinned on ONE side, because then a team does not score 50
// against itself and the results have to say so; and each slot's quick duel is priced in the form
// the one-Mega rule gives it in the line-up that fights that duel (TOURNAMENT_MEGA version 2), so
// the duel column of a team carrying two Mega Stones reads differently. A restored v7 snapshot has
// no `unevenStages` at all, which is why the version moves: it would draw a run with a one-sided
// stage as though 50 were even. v7: the duels were priced for one Mega over the whole team
// (TOURNAMENT_MEGA version 1), a setter is weighed against every alternative its own chain offers
// (TOURNAMENT_ALT), the shared Field settings no longer reach the board (TOURNAMENT_FIELD) and
// `ignoredField` names the ones it ignored, so every earlier snapshot is a different number. v6
// scored under the bring rule (TOURNAMENT_BRING) on top of the seat rule (TOURNAMENT_SEAT).
export const SNAPSHOT_VERSION = 11;

/** The turn-1 rule as a version: 2 keeps turn 1 out of the duel board, 1 prices Tailwind and
 *  Trick Room, 0 forces them.
 *
 *  Before version 1 a lead that carried Trick Room simply USED it on turn 1 whenever its side
 *  was the slower one, and a lead that carried Tailwind always used it. The move was never
 *  weighed against attacking, so a Trick Room team got its defining condition for free in every
 *  match -- measured at +11 points of headline average on the subject side, and it made "Trick
 *  Room" the hardest column of the By-archetype card on the opponent side. Version 1 replaces
 *  both forced branches with `planSetup`, which prices each condition and commits only when it
 *  beats the setter's own best alternative.
 *
 *  Version 2 stops turn 1 leaking into the quick duels (`duel`, `duelBoard`). Before it,
 *  `playTeam` duelled on the board the chosen game left AFTER turn 1, so a Trick Room that went
 *  up on turn 1 inverted `duel`'s Speed comparison and a Tailwind sped up every one of that
 *  side's slots -- including the ones the game never brought. That is a reporting bias only (the
 *  headline average comes from `play`, the lead matrix from `cellValue` on a fresh board), but it
 *  reached the "answer" the biggest-threats card names, the `duel` column and the `duels` table.
 *  Version 2 duels on a fresh board carrying nothing but the two duellists' own
 *  weather and terrain Abilities, so a duel is a property of the pair and nothing else.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before a rule replays
 *  byte-identically at its own stamp: version 1 restores the post-turn-1 duel board and version
 *  0 the forced setup branches as well. */
export const TOURNAMENT_TURN_ONE = 2;

/** The seat rule as a version: 1 takes the SEAT out of the battle model, 0 is the shipped model.
 *
 *  Under version 0 a Speed tie is broken by `(turn % 2 ? b.s - a.s : a.s - b.s)`, i.e. by which
 *  side the Pokémon sits on and the parity of the turn number, and Protect is decided in one pass
 *  over both sides' plans. Both make the value of a game depend on the seat: a team played against
 *  ITSELF did not score 50 (measured on the first 20 tournament teams: every one of them off 50,
 *  up to 41.43 points on one bring), and A against B plus B against A did not add up to 100.
 *
 *  Version 1 decides both without the seat:
 *    - a Speed tie goes to the Pokémon whose own set hashes lower (`tieRank` / `tieKey`, set in
 *      `prepare`), so the same two Pokémon break their tie the same way whichever side they are
 *      on. A tie in the real game is a coin flip, so no winner is "correct"; what must not happen
 *      is that the seat decides it.
 *    - two INDISTINGUISHABLE Pokémon (same priority, same Speed, same set) cannot be ordered at
 *      all, and there both act (`tieRuns`, `freezeRun`): neither takes the other's action away by
 *      knocking it out, making it flinch, putting it to sleep, Taunting or Encoring it first, and
 *      both strike with the stats they had before either moved. That is the only seat-free answer
 *      to a coin flip between twins, and it is what makes a mirror come out at exactly 50.
 *    - Protect, Wide Guard and Quick Guard are decided for both sides against the plans as they
 *      stood BEFORE any guard was chosen, so side 0's Protect no longer removes its attack from
 *      the damage side 1 prices its own Protect against.
 *    - everyone replaced on the same turn comes in together, in Speed order (`refill`), instead of
 *      side 0's replacements and then side 1's.
 *  Measured after, on the same 20 teams: all 210 mirror games (every bring) score exactly 50.00,
 *  and all 4,050 seat swaps measured -- within a team and across teams -- add up to exactly 100.
 *  The headline barely moves (Doubles 48.41 -> 48.46 on 150 teams), which is why a per-matchup
 *  bias of up to 75 points could sit here unnoticed.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before the rule replays
 *  byte-identically at its own stamp: version 0 restores the seat-dependent order and the
 *  one-pass Protect. */
export const TOURNAMENT_SEAT = 1;

/** The bring rule as a version: 1 has both sides commit blind, 0 is the shipped best response.
 *
 *  Under version 0 our bring is the one whose WORST answer is best (`max` over ours of `min` over
 *  theirs) and their bring is the answer that hurts that choice most -- a best response to a
 *  commitment they can see. Since `max min <= min max`, the number reported is the value of a game
 *  we play blind and they play knowing our line-up, so it is systematically below even: measured on
 *  a round robin of the first 20 tournament teams (380 ordered pairs, every bring against every
 *  bring, Doubles, default settings) the reported average is 45.17 while the average over every
 *  bring pair -- the value with no decision in it at all -- is exactly 50.0000, and 170 of the 190
 *  unordered pairs do not add up to 100 (mean 10.80, max 31.55 points). That is what made the
 *  page's own "A score of 50 is even" untrue.
 *
 *  Version 1 gives their bring the same rule ours has: the bring whose worst case is best, chosen
 *  without seeing what the other side brings. Their seat's maximin is `argmin` over theirs of `max`
 *  over ours, which needs no extra game -- it reads the very grid the loop already builds, because
 *  the seat rule (TOURNAMENT_SEAT) makes V(ours=c, theirs=d) + V(ours=d, theirs=c) exactly 100. The
 *  tie-break is the mirror of ours: ours takes the better worst case, then the better average, then
 *  the lower plan index; theirs takes the better worst case FOR THEM (our lower one), then the
 *  better average for them (our lower one), then the lower plan index -- their own index in their
 *  own plan list, which is the same list whichever seat they sit on, so the pick is the same after a
 *  seat swap. Measured on the same round robin: the reported average is exactly 50.00, all 190
 *  pairs add up to 100 exactly, and the bands go 25.3 / 21.3 / 53.4 -> 38.2 / 23.7 / 38.2.
 *
 *  Our own recommended bring is the same under both versions -- only the game it is scored in
 *  changes, and with it which of THEIR Pokémon are recorded as brought against us (the threats
 *  card's `brought`, `kosPerGame`, `survived` and their pairs). `bringTotals` follows the same
 *  rule, so the bring options card prints the average of what each bring scores against every
 *  team's own committed bring, which is what its copy claims.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before the rule replays
 *  byte-identically at its own stamp: version 0 restores the best-response answer and the
 *  per-team worst case in `bringTotals`. */
export const TOURNAMENT_BRING = 1;

/** The field rule as a version: 1 makes the board the only source of the field, 0 lets the shared
 *  Team Evaluation settings through.
 *
 *  Every game has a field of its own: weather and terrain come in with the Pokémon that set them
 *  (`enter`), Tailwind and Trick Room are turn-1 choices with their own counters, and screens are
 *  not modelled at all. The shared settings of the Field panel (builder/evaluation-view.js) are a
 *  different thing: one field pinned for every calculation of Team Evaluation. Under version 0 five
 *  of the six reached tournament damage. `calc` overrode the settings' weather only when it was
 *  "None" and terrain only when it was "None", and `freshBoard` started every board on them, so a
 *  pinned field REPLACED the board's own -- and `prepare` then dropped the Pokémon's own weather /
 *  terrain Ability from its kit, so nothing could set the real one. Reflect and Light Screen were
 *  worse than replaced: `calcContext` applies them by SIDE (team-eval.js `screenOn`, keyed on
 *  `analysis_side`), so "My Team" halved every hit into our side of every game, and the board has no
 *  screen, no turn count and no Light Clay to price that with. Measured on team1 against the first
 *  120 tournament teams (Doubles, every other setting default): Reflect "My Team" +7.47 headline
 *  points, "Threat Team" -5.50, "Both" +2.83; Light Screen "My Team" +5.82, "Threat Team" -6.05,
 *  "Both" +0.45; weather Rain +5.15, Sand +3.02, Snow +2.50, Sun +1.24; terrain Psychic +1.21,
 *  Misty -0.46, Grassy -0.45, Electric -0.03. Trick Room and Tailwind moved it by exactly +0.0000,
 *  because the engine reads them only in `effectiveSpeed` (builder/engine.js:721) and the board
 *  passes its own Speed state there, never the settings'.
 *
 *  Version 1 neutralises all six: the board's weather and terrain are used whatever the settings
 *  say, `reflect`, `light_screen` and `trick_room` are forced off in the calc context, both sides'
 *  `tailwind` with them, and `freshBoard` starts empty. A Pokémon's own weather / terrain Ability is
 *  honoured again whatever is pinned -- "Weather Abilities" in the Rules panel still turns it off,
 *  because that is a rule about the model and not a field. The snapshot lists what it ignored
 *  (`ignoredField`) and the results say so, because a silently ignored setting is its own bug.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before the rule replays
 *  byte-identically at its own stamp: version 0 restores the settings-first field. Under the
 *  default settings (no field pinned) the two versions are the same run. */
export const TOURNAMENT_FIELD = 1;

/** The Mega rule of the quick duels as a version: 2 duels in the form the one-Mega rule gives the
 *  slot in the line-up that FIGHTS the duel, 1 commits one Mega over the whole team, 0 prices every
 *  Mega Stone holder as its Mega.
 *
 *  One Mega Stone a side is all a bring can spend (`committedMega`, the Companion's
 *  lead_optimizer/mega_rule.py), and the games honour it per LINE-UP: `membersOf` is asked about the
 *  Pokémon that stand on the field together, so `plansFor` offers no bring with two stones it could
 *  avoid and `fixedPlan` plays the second holder of a named lead pair in its own base form.
 *
 *  Version 0 duelled with `state.ours[o].unit`, the set as registered. Version 1 asked
 *  `committedMega` about the WHOLE TEAM and duelled every other holder as its base form -- which is
 *  not the question a 1-on-1 poses, and it made the duel column depend on a teammate that is not in
 *  the duel. Measured on tests/run-tournament-smoke.mjs's own TWO_STONES fixture against 150 teams in
 *  Doubles: the column committed slot 0 ([Mega Salamence, Arcanine, Blastoise+Blastoisinite, Milotic,
 *  Gholdengo, Rillaboom]) while the recommended bring is [Arcanine, Mega Blastoise, Milotic,
 *  Gholdengo], which commits slot 2 -- so the column priced the one Pokémon the recommended games
 *  really do Mega-Evolve as a base form, and spent its Mega on a Salamence that bring never brings.
 *  On 30 library teams holding two or more stones (played as ours, Doubles, 60 opponents each) it
 *  priced the recommended bring's own Mega slot as a base form in 14 of 30. It also contradicted the
 *  report's own 1 vs 1 games: in Singles the Matchups card plays each of our Pokémon as a line-up of
 *  one (`fixedPlan`), so its column for that slot IS Mega Blastoise, while the same page priced base
 *  Blastoise in the duels. The claim version 1 was written on -- that the card answered with "a form
 *  no recommended game ever fielded" -- does not hold for that fixture: the recommended bring fields
 *  Mega Blastoise.
 *
 *  Version 2 asks the one-Mega rule the question the duel actually poses: which form does this slot
 *  play in the line-up that fights this game? A 1-on-1 holds one Pokémon of ours, so nothing else can
 *  spend the stone and the holder Mega-Evolves -- `membersOf([slot])`, the very call the games make.
 *  The duel is a property of the pair again, like the field it is fought on (`duelBoard`), and the
 *  duel column agrees with the Singles matrix column for the same slot. It fields the same forms
 *  version 0 did, by asking the rule instead of reading the set; the one-Mega rule keeps its bite
 *  where it belongs, in the GAMES (`plansFor`, `membersOf`, `fixedPlan`), and an empty commitment is
 *  still empty -- a slot with no stone has nothing to spend, exactly as `mega_allowed` of `()` means
 *  "no commitment" in the Companion.
 *
 *  It moves no score: the duels reach the duel column, the `duels` table, `weakTo` where the matrix
 *  has no cell of its own, and the biggest-threats answer (tests/run-tournament-smoke.mjs proves the
 *  headline cannot come from them). Measured version 1 against version 2 on TWO_STONES against 150
 *  teams: the headline is 56.2996 in Doubles and 54.7169 in Singles under both, and 0 of 150 matchups
 *  move in either format. On the 30 two-stone library teams above: 0 of 30 headlines and 0 of 1,800
 *  matchups move; 25 snapshot threat answers change and none of them is drawn (a Doubles answer comes
 *  from the duels only when there is no pair answer, which in practice needs a one-Pokémon team, and
 *  such a team has at most one stone); the Biggest-threats list is the same on 30 of 30 and so is its
 *  High / Medium pill; `weakTo` changes on 18 of 30 in Doubles, where the card draws `weakPairs`
 *  instead, and on 0 of 30 in Singles, where it is drawn.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before the rule replays
 *  byte-identically at its own stamp: version 1 restores the team-wide commitment and version 0 the
 *  registered form, which is also what an ABSENT stamp means. A team with at most one stone holder is
 *  the same run under all three. */
export const TOURNAMENT_MEGA = 2;

/** The setter's alternatives as a version: 1 prices every action the chain would offer IN PLACE of
 *  the condition, 0 only a Taunt and an attack. (Three of the chain are out on purpose; the list at
 *  the end of this comment says which and why, so it is not read as everything `planSide` can do.)
 *
 *  `altValue` is what setting Tailwind or Trick Room is weighed against (`planSetup`): the lead has
 *  one action, so the condition must beat the best thing that lead would otherwise do. Version 0
 *  asked only for a pre-empting Taunt and the lead's best attack, while `planSide`'s own chain would
 *  also give that lead Spore or another sleep move, Follow Me / Rage Powder, a spread Speed drop,
 *  Snarl and the other Attack / Sp. Atk drops, Will-O-Wisp and Encore. So the alternative was
 *  under-priced and setting up was chosen against a turn the model itself would not have played.
 *
 *  Version 1 takes the best of every option the chain offers that lead, each at the price the chain
 *  puts on it. Measured on the bench team of tests/run-tournament-smoke.mjs against 150 teams: the
 *  headline moves +0.0195 in Doubles (53.3546 -> 53.3742) and 0.0000 in Singles, but 12 of the 150
 *  matchups change and 11 of them by more than a point (biggest 22.28), and their Trick Room rate
 *  falls 4.0% -> 2.7% with our Tailwind 18.0% -> 17.3%. On eight real Trick Room teams played as the
 *  subject against the first 100 teams the move is -2.28 to +0.99 (mean -0.51), and the committed
 *  one still commits: team685 sets Trick Room in 67 of 100 recommended games (66 before) and scores
 *  58.03 (58.07 before). Helping Hand is deliberately not among the alternatives: what it is worth
 *  depends on the partner's chosen action, which is not settled while a bid is being priced.
 *
 *  Two more of the chain are out, on purpose, so this list is not read as everything `planSide` can
 *  give a lead:
 *    - FAKE OUT, because it is not an alternative to setting up at all: `planSide` takes it BEFORE it
 *      reads the committed setup (`planSide`'s Fake Out branch `continue`s past it), so a lead that
 *      can flinch something never uses a setup move whatever the bid says. Pricing the bid against
 *      Fake Out would not change what THAT lead does; it would only stop it reserving the condition
 *      from a partner (`taken` in `planSetup`), which is a separate defect this list cannot fix.
 *      Measured, with Fake Out's own price (1 + 10 for a setter + `threatTo`) added to the bids
 *      below: exactly +0.0000 on the bench team against 150 teams in both formats, 0 of 150 matchups
 *      moved; +0.0000 and 0 matchups on a hand-made team whose lead carries Fake Out and Trick Room;
 *      +0.0000 on all three library teams that hold such a member, played as ours against 60 teams
 *      each, and on the bench against those three. Of 16,962 library members exactly 3 carry Fake Out
 *      and a setup move (team98 and team587 Meowstic, team568 Indeedee, all Trick Room). It is only
 *      ever worth anything when the SAME side has a second carrier of the same condition: on a
 *      manufactured team (Meowstic with Fake Out + Trick Room beside an Indeedee with Trick Room) it
 *      is +0.3334 over 150 teams with 6 matchups moved, the biggest by 40.02 -- which is the
 *      reservation defect, not this price.
 *    - WIDE GUARD, QUICK GUARD and PROTECT, because `planGuards` runs after both sides have planned
 *      and only ever replaces an action that is `replaceable` -- nothing, an attack or a stat drop. A
 *      lead that committed a condition is never one of them, so a guard cannot take its turn.
 *
 *  Kept as a stamp on the `team_checks` pattern so a recording made before the rule replays
 *  byte-identically at its own stamp: version 0 restores the Taunt-or-attack alternative. */
export const TOURNAMENT_ALT = 1;

/**
 * How deeply the game that SCORES is played.
 *
 * Version 0 is one planned turn: `turnOne` decides everything -- Fake Out, Trick Room, Tailwind,
 * Protect, Wide and Quick Guard, sleep, Taunt, Encore, Helping Hand -- and then every turn after it
 * is `pickTarget` only, so from turn 2 on NOBODY protects, switches, sets a condition or uses a
 * status move again. A side that wins turn 1 therefore meets no answer for the nine turns that
 * follow: a Trick Room that goes up on turn 1 runs its full five turns unopposed, the foe never
 * Protects the attack it is about to die to, and its own Trick Room or Tailwind can never go up
 * because a status move is not something turn 2 can choose. Measured on a Trick Room + Drought team
 * (Farigiraf / Torkoal / Dragonite-Mega / Incineroar / Golisopod-Mega / Kingambit): 67.53 against 150
 * teams where twelve library teams played as ours average 50.68, and taking Trick Room off that team
 * alone costs it 10.81 of those points.
 *
 * Version 1 plays TWO planned turns and searches them, for the one game whose value becomes the
 * matchup score:
 *   - Turn 2 is planned by the same `planSide` / `planGuards` machinery as turn 1, so Protect, the
 *     guards, sleep, Taunt, Encore, Helping Hand and a second side's Trick Room or Tailwind are all
 *     available on it. Fake Out and First Impression are not: they are the turn a Pokémon enters,
 *     and only turn 1's leads have entered (`firstTurn`).
 *   - Both sides choose a STANCE for turn 1 and the game is played once for every pair of them, so
 *     the same matchup is played several times instead of once. The stances are the three a side
 *     really has: the line `planSide` decides, everyone who can Protect protecting, and everyone
 *     attacking.
 *   - Each side then takes its best path, by the same maximin `chooseBrings` already uses for the
 *     bring: ours is the stance whose WORST case against their three is highest, and theirs is
 *     chosen BLIND, by its own minimax over its own side of the grid -- not as an answer to ours.
 *     (The sentence that used to stand here, "theirs is their best answer to it", described the
 *     first attempt, which `playDeep`'s own comment records as the thing that broke the test's
 *     evenness: read as a reply, the search is one-sided and a team stops scoring 50 against
 *     itself.) So a side is never credited for a line the other side can simply refuse.
 *
 * Version 2 plays FOUR planned turns, and makes the lead matrix the same searched game:
 *   - Turns 2, 3 and 4 all go through `plannedTurn` (`play`'s loop over `plannedTurns`), because
 *     version 1 still left turns 3+ as `pickTarget` and nothing else -- so the ability to Protect or
 *     use a support move after turn 2 was worth exactly nothing. The TURN BUDGET is unchanged
 *     (TURN_CAP: 10 in Doubles, 12 in Singles): a deeper plan does not buy a longer game, it
 *     replaces attack-only turns with planned ones.
 *     Measured on 20 library teams spread evenly across the library, 60 opponents each, Doubles,
 *     budget held at 10, the other two new rules off: four planned turns move the headline against
 *     two by mean 1.62 and up to 4.90 points and reorder 16 of the 20; planning EVERY turn
 *     (plannedTurns = the turn cap) moves them by mean 4.11, max 14.17, 19 of 20. So four turns take
 *     39% of the full-depth correction for +25% of the run time, where every turn costs +84%. The
 *     production run at limit 1000 goes 56.8 s -> 73.2, 73.9 and 75.3 s over three runs on the bench
 *     team (+29% to +33%), which is the order the owner already tolerates.
 *   - `cellValue`, the lead matrix's cell, is the searched game too (see it for the numbers): the same
 *     nine playouts and the same four planned turns as the score, so the Matchups card and the
 *     headline stop being two different models of one game. It is gated on version >= 2 and not on the
 *     search being on at all, so a recording at version 1 still gets the unsearched one-turn matrix it
 *     was drawn with, byte for byte -- a matrix cell is a number in the snapshot like any other, and
 *     that is what the stamp is for.
 * It ships with TOURNAMENT_GUARD, because four planned turns amplify the free consecutive Protect
 * that version 1 could only ever hand out once: a team of six Protect carriers against 150 teams goes
 * 59.65 (two planned turns) -> 64.73 (four) and back to 61.30 once repeat Protect fails.
 *
 * The bring grid is NOT shallow and has not been since version 1: `cellFor` plays the searched game
 * for every cell, because the bring rule's guarantee is that their blind bring is never a better
 * answer for them than their best reply, and that only holds while the cell and the score are one
 * model (tests/run-tournament-bring.mjs). Measured on the bench team against 150 teams: 176.7
 * searched games a matchup, and searching the grid instead of playing it once costs +84% of the run
 * at two planned turns and +163% at four -- not the "about four times the whole run" this comment
 * used to claim for a deepening that had in fact already happened.
 *
 * Kept as a stamp so a recording made before the rule replays at its own stamp: version 1 restores
 * the two planned turns, version 0 the single planned turn and the unsearched lead matrix.
 */
export const TOURNAMENT_DEPTH = 2;

/**
 * Whether Eruption, Water Spout and Dragon Energy weaken as their user is hurt.
 *
 * Version 0 is the defect: the test never set `current_hp_percent`, so the engine read its default
 * of 100 and those three moves were priced at full 150 base power however little HP their user had
 * left. Measured, Torkoal's Eruption into an Amoonguss in its own Sun: the test returned the same
 * 3.71786 of the target's HP at 100%, 50% AND 10% HP, while the engine asked properly returns
 * 371.8%, 186.4% and 36.8%. A Torkoal on a sliver was credited with ten times the damage it can do,
 * every turn, for up to ten turns.
 *
 * Version 1 passes the attacker's live HP to the engine, which already models the falloff
 * (engine.js's `special === "eruption"`). The HP share is quantised into HP_BUCKETS steps and enters
 * the damage cache key, but ONLY for the moves that read it -- a cache that ignored HP would hand
 * back the full-power number for a hurt attacker, which is the very defect being fixed.
 *
 * Kept as a stamp so a recording made before the rule replays at its own stamp.
 */
export const TOURNAMENT_FALLOFF = 1;

/**
 * Whether Protect fails when its user protected the turn before.
 *
 * Version 0 is free: `planGuards` gives Protect to any lead that would otherwise be knocked out, and
 * asks nothing about last turn. With one planned turn that could happen once and cost nothing; with
 * four (TOURNAMENT_DEPTH version 2) the same Pokémon simply refuses every turn of the game. Counted
 * inside the games, on a team of six Protect carriers against 60 teams in Doubles at four planned
 * turns: 662,971 Protects over 390,528 planned turns, and 363,856 of them -- 54.9% -- by a Pokémon
 * that had protected the turn before. That is not a rare edge; it is the majority of every Protect the
 * model plays. What it is worth, on the same team against 150 teams: 59.65 at two planned turns, 64.73
 * at four, which is the free refusal being paid for.
 *
 * Version 1 records `guardedLast` in `refill` (the one place `guard` is cleared, and it runs at the
 * end of every turn, so it is exactly "last turn") and refuses the repeat in the two places a Protect
 * can be chosen: `planGuards`, and `applyStance`'s STANCE_GUARD. Counted the same way: 407,670
 * Protects and 0 repeats -- so it takes the repeats and not Protect itself -- and the team comes back
 * to 61.30 against 150 teams.
 *
 * AN OUTRIGHT BLOCK IS SLIGHTLY HARSH, and knowingly so. The real game gives a consecutive Protect a
 * 1/3 success chance (it is 1/3 again on the third turn, and so on), not zero. Pricing it at a third
 * of its effect was considered and rejected as the less clean of the two: `guard` is a boolean that
 * every consumer reads as an absolute -- `deal` drops the hit entirely, `statusBlock` returns the word
 * "Protect", the Fake Out branch turns the flinch off, and the story says the move "is blocked by
 * Protect". A third of an effect would mean a partial block threaded through all four, a flinch that
 * half happens, and a story line that has to hedge; and the choice `planGuards` makes is not a value
 * comparison it could scale (it protects when the lead would DIE, which either happens or does not).
 * So the model refuses the repeat outright, which errs against the Protect user, and the direction of
 * the error is stated here rather than hidden. Wide Guard and Quick Guard share Protect's counter in
 * the real game and do not here, because `guard` is only ever set by Protect and the board keeps no
 * record of a Wide Guard turn to count -- a separate defect, not fixed by this rule.
 *
 * Kept as a stamp so a recording made before the rule replays byte-identically at its own stamp:
 * version 0 restores the free consecutive Protect.
 */
export const TOURNAMENT_GUARD = 1;

/**
 * Whether a physical or special move the move table lists at 0 power is still an attack.
 *
 * Version 0 reads `attack` straight off `ev.damagingMove`, whose test is "physical or special AND
 * power > 0". Eleven moves fail it for a reason that has nothing to do with being an attack: their
 * power is not in the table because it is worked out from the board -- the target's weight (Low Kick,
 * Grass Knot), the two weights (Heavy Slam, Heat Crash), the two Speeds (Gyro Ball, Electro Ball),
 * the user's own HP (Reversal, Flail), the target's (Hard Press), the user's party (Beat Up) or its
 * held item (Fling). The engine prices nine of the eleven perfectly well, so the test was fielding
 * Pokémon whose real attack it treated as a blank move slot. Measured into a Snorlax as a share of
 * its HP: Machamp's Low Kick 1.2350 (its Close Combat is 1.4167), Archaludon's Hard Press 0.4422,
 * Venusaur's Grass Knot 0.2718, Machamp's Reversal 0.2193, Raichu's Electro Ball 0.1711, Steelix's
 * Heavy Slam 0.1573, Emboar's Heat Crash 0.1035, Forretress's Gyro Ball and Tauros's Flail 0.0899.
 * Beat Up and Fling still come back at 0.0000 -- the party and the item they read are not on this
 * board -- so they are named here and cost nothing until the engine can price them.
 *
 * Version 1 makes exactly those eleven attacks, by name (VAR_POWER_MOVES). A NAMED SET and not a
 * general relaxation: `damagingMove`'s `power > 0` is also what keeps Protect, Trick Room and every
 * other status move out of `unit.attacks`, so widening the test would put them in. `damaging` itself
 * is left alone -- it is a different question (it gates the stat-drop and Speed-drop bookkeeping) and
 * none of the eleven is one of those moves.
 *
 * Measured against 150 teams in Doubles: a team built so that every attack it owns is one of the
 * eleven (Forretress, Steelix, Machamp, Raichu, Archaludon, Venusaur) goes 9.82 -> 26.27 (+16.45),
 * because under version 0 five of its six Pokémon had no attack at all -- 0, 0, 0, 0, 1, 0 attacks a
 * slot against 1, 2, 2, 1, 2, 1 under version 1. On an ordinary six with one Low Kick carrier that
 * also holds Knock Off it is -0.0002, because that Machamp picks Knock Off anyway -- the rule pays
 * where a Pokémon has nothing else, which is the case it was wrong about. Of today's 16,962
 * library members 611 (3.6%) carry one: Low Kick 547, Beat Up 16, Heavy Slam 16, Grass Knot 13, Hard
 * Press 7, Fling 5, Gyro Ball 3, Reversal 2, Heat Crash 1, Electro Ball 1.
 *
 * Kept as a stamp so a recording made before the rule replays byte-identically at its own stamp:
 * version 0 restores the blank move slot.
 */
export const TOURNAMENT_VAR_POWER = 1;

/**
 * The compiled move and Ability effects, as a version: 1 models them, 0 replays a run made
 * before them.
 *
 * What version 1 adds, all of it from the same compiled registry the Companion's own battle
 * simulation reads (`data/builder/move-effects.json`):
 *
 *   * the three retaliation moves. Counter, Metal Burst and Mirror Coat are priced from the
 *     damage their user took this turn, which the Test never recorded -- so all three dealt
 *     exactly 0 and a Pokemon carrying one was playing with three moves.
 *   * Defense and Sp. Def stages. `def` was READ when pricing a hit and never written anywhere,
 *     so every defensive stat change in the game was invisible: Iron Defense did nothing and
 *     Crunch's drop did nothing.
 *   * stat-boosting moves -- Swords Dance, Nasty Plot, Calm Mind, Bulk Up, Dragon Dance.
 *   * residual damage and healing settled at end of turn: poison, Leftovers, the weather chip,
 *     Grassy Terrain, draining moves, and the Abilities that answer a contact move (Rough Skin,
 *     Iron Barbs, Rocky Helmet).
 *   * a status move's accuracy. Hypnosis, Sing, Will-O-Wisp, Thunder Wave and Toxic all landed
 *     with certainty while every attack was discounted by its own accuracy.
 *   * the secondary effects every damaging move carries, as expectations: a 30% burn is 0.3 of a
 *     burn, a 30% flinch is 0.3 of an action lost. Never a coin flip -- see `effectsRule` in the
 *     README and the note on `deal`. A roll would break the two properties the whole test rests
 *     on, measured: with the Solver's own rolls installed, 41 of 66 mirrors stopped being exactly
 *     50 and only 15 of 135 seat swaps still summed to 100.
 *
 * Expectation, not sampling, is the load-bearing choice. It keeps a team's score against itself
 * exactly 50 and a seat swap exactly 100, which is what "a score of 50 is even" means on the page.
 */
export const TOURNAMENT_EFFECTS = 1;

/**
 * Whether a hit is priced against the Pokemon ACTUALLY STANDING THERE -- its live HP and its
 * status -- rather than against the full-health, status-free Pokemon its team sheet describes.
 *
 * 0 by default, ON PURPOSE. Turning it on moves every damage number the Tournament Test produces,
 * and those numbers are published: the site's evaluation scores, several thousand recorded parity
 * vectors and the Companion desktop app all agree on the current ones. The played game asks for
 * version 1, because a battle should price a Dragonite at 3% HP as a Dragonite at 3% HP; nothing
 * there is recorded or compared against the app.
 *
 * What version 1 turns on:
 *   * the defender's live HP, so Multiscale and Shadow Shield stop halving damage below full;
 *   * the attacker's live HP, so Blaze, Torrent, Overgrow and Swarm can finally activate;
 *   * the defender's status, so a burned or poisoned defender is priced as one.
 */
export const TOURNAMENT_LIVE_HP = 0;

/**
 * Whether a move that does not finish in one turn actually takes two: the charging moves
 * (`charge_then`), the ones that vanish while they charge (`semi_invulnerable`) and
 * `two_turn_carry`.
 *
 * 0 by default, ON PURPOSE, for the reason TOURNAMENT_LIVE_HP is: the Tournament Test's numbers
 * are published and compared against the Companion, and it prices a two-turn move by halving its
 * damage instead (`hasCooldown` in team-eval.js, applied in `calc`). The PLAYED game asks for
 * version 1, because halving the damage is an average over two turns and a battle happens on one
 * of them -- which is how Archaludon's Electro Shot came to fire on the spot with no rain up.
 *
 * What version 1 turns on, all of it gated on `effectsOn` as well because the rule is read out
 * of the compiled registry:
 *   * a first use spends the turn charging and deals no damage, unless the move's own
 *     `skip_weather` is up (Rain for Electro Shot, Sun for Solar Beam and Solar Blade) or the
 *     user holds a Power Herb, which is spent;
 *   * `on_charge` still happens on the charging turn -- Electro Shot's +1 Sp. Atk and Meteor
 *     Beam's are paid when the move is STARTED, which is what their own text says;
 *   * a `semi_invulnerable` user cannot be hit at all while it is away (Fly, Dig, Dive, Bounce,
 *     Phantom Force);
 *   * the user is locked to the move it started, so the release cannot be swapped for something
 *     else (enforced in the action generators, solver.js `slotCandidates` and play-game.js
 *     `slotActions`).
 */
export const TOURNAMENT_CHARGE = 0;

/**
 * Whether the berries other than the Sitrus Berry exist: the Oran Berry, and the six that
 * cure a status condition (Lum, Chesto, Cheri, Pecha, Rawst, Aspear).
 *
 * The game has exactly 28 berries -- one item icon each, and game8's Pokemon Champions berry
 * list names the same 28 and none besides. 18 of them halve a super-effective hit of their
 * type (Chilan halves any Normal hit) and are applied by the damage engine; the other 10
 * heal, cure or restore, and of those this engine knew exactly ONE: the Sitrus Berry.
 *
 * What that cost, summed usage share across every species and format in the shipped battle
 * data: Sitrus 4867 on 400 species, then the resistance berries (Chople 293, Colbur 292,
 * Shuca 195, Occa 133, Roseli 114, ...), then Lum 290 on 79 species and Chesto 140 on 29. So
 * the third and fourth most carried berries in the format did nothing whatsoever: a Lum Berry
 * holder sat through a Spore it should have shrugged off, and a Chesto holder stayed asleep.
 *
 * 0 by default, ON PURPOSE, for the reason TOURNAMENT_LIVE_HP and TOURNAMENT_CHARGE are: a
 * cured Spore or a healed Oran moves the Tournament Test's numbers, and those numbers are
 * published -- the site's evaluation scores, several thousand recorded parity vectors and the
 * Companion desktop app all agree on the current ones. The PLAYED game asks for version 1,
 * because a battle should let a Lum Berry do what the item says it does.
 *
 * What version 1 turns on:
 *   * the Oran Berry: a FLAT 10 HP at half health or below, which is a different share for
 *     every holder (10 of 160 is a sixteenth, 10 of 110 nearly a tenth) and is therefore NOT
 *     the 10% that a percentage scale reads off the number, nor Sitrus's quarter;
 *   * the six cure berries, each clearing only its own condition, spent IN PROPORTION because
 *     a condition here is a probability -- see `applyStatus`.
 *
 * NOT here, and not anywhere: the Persim Berry, which cures confusion only. This engine does
 * not model confusion -- `st` has no `cnf` field -- so its holder gets no cure, which is the
 * truth rather than a pretence. Nor the Leppa Berry, which restores PP where there is no PP.
 * The resistance berries are the damage engine's (`RESIST_BERRIES` in engine.js) and are
 * applied to every qualifying hit rather than to the first one only; consuming them after one
 * hit needs a second damage store, the way the Electric Boost needed one, and is not this.
 */
export const TOURNAMENT_BERRY = 0;

/**
 * Whether a DEFENSIVE stat change is priced on the stat it actually changed.
 *
 * `shiftStages` has written `unit.spd` since TOURNAMENT_EFFECTS added it, and nothing has
 * ever read it: `hitOn` passed `target.def` whatever the move was, and `calc` wrote it to
 * `defense_stage`. So an Acid Spray, the Sp. Def half of a Calm Mind and the self-drop of a
 * Close Combat were all tracked on the row and then ignored by every number -- the stage was
 * there, and a special attack went through it as though the Pokemon had not moved.
 *
 * TOURNAMENT_EFFECTS's own note says it turns on "Defense and Sp. Def stages". It turned on
 * half of that: the bookkeeping. This is the other half.
 *
 * 0 by default, ON PURPOSE, for the reason TOURNAMENT_LIVE_HP and TOURNAMENT_CHARGE are: it
 * moves damage numbers the Tournament Test publishes, and the site's evaluation scores,
 * several thousand recorded parity vectors and the Companion all agree on the current ones.
 * The PLAYED game asks for version 1, because a Pokemon whose Sp. Def has been dropped two
 * stages should take a special hit like one.
 *
 * What version 1 turns on: a special move reads the defender's Sp. Def stage and a physical
 * one its Defense stage, each written to its own field. Under rule 0 both read the Defense
 * stage, which is bit-identical to what every existing caller already gets.
 */
export const TOURNAMENT_STAGES = 0;

/**
 * Whether CONFUSION exists.
 *
 * Twenty moves ship a `volatile` confusion op to the browser -- Axe Kick, Confuse Ray,
 * Dynamic Punch, Water Pulse and the rest -- and this engine did nothing with `volatile`
 * ops at all, so the secondary effect of all twenty was inert and the Persim Berry had
 * nothing to cure. `st` had no field for it.
 *
 * CONFUSION IS NOT A MAJOR STATUS, and that is the thing to get right: it stacks with one.
 * A burned Pokemon can be confused as well, so `cnf` is kept out of `statusFree` -- putting
 * it in the sum would have let a confusion block a Will-O-Wisp, which the game does not do.
 * It has its own room instead: `confuse` fills at most one whole confusion.
 *
 * WHAT IS MODELLED is the lost action: a confused Pokemon hurts itself instead of acting one
 * time in three, so `actionScale` keeps a third of `cnf` back. It wears off the way a sleep
 * does, as a share each turn.
 *
 * WHAT IS NOT MODELLED is the self-hit's own damage. A confusion hit is a 40-power typeless
 * physical attack on itself, and pricing it would mean a damage calculation for a move that
 * is not in anyone's move list -- the engine prices a hit from a move SLOT. The lost action
 * is the larger of the two effects by a long way, and the smaller one is left out rather
 * than guessed at. Stated here so it is a known gap and not a surprise.
 *
 * 0 by default, ON PURPOSE, for the reason the four rules above are: it moves numbers the
 * Tournament Test publishes. The PLAYED game asks for version 1.
 */
export const TOURNAMENT_CONFUSION = 0;

/**
 * Whether a move runs out of PP.
 *
 * `app-data.json` has carried a `pp` for all 955 moves since it was first exported, and
 * nothing here looked at it: `moveInfo` dropped the field, the row had no counter, and every
 * move could be used for ever. The Leppa Berry therefore had nothing to restore, which is
 * why it was documented as unmodellable.
 *
 * IT REALLY BINDS. A played game runs to TURN_LIMIT = 40 turns, and 177 of the game's moves
 * have 8 PP (185 have 12, 231 have 16). Eight uses of an 8-PP move is well inside 40 turns,
 * so this is not bookkeeping for its own sake.
 *
 * WHAT VERSION 1 TURNS ON:
 *   * a per-move counter on the row, seeded from the move's own PP;
 *   * one spent per action, on the turn a two-turn move is STARTED and not again when it
 *     lands -- which is what the Companion does (`_consume_move_use_resources`);
 *   * a move at 0 is not offered, by either action generator;
 *   * the Leppa Berry restores 10 PP to a move that has just run out, capped at that move's
 *     own maximum, and is then gone.
 *
 * NO STRUGGLE. A Pokemon whose every move is out keeps its switches and otherwise waits,
 * which `slotCandidates` already answers with when it has nothing to offer. Four moves at
 * the 8-PP floor is 32 uses against 40 turns, so the case is reachable but rare, and a
 * Struggle nobody can model correctly would be worse than a turn spent doing nothing.
 *
 * 0 by default, ON PURPOSE: it changes which actions the Tournament Test can choose, and
 * its numbers are published. The PLAYED game asks for version 1.
 */
export const TOURNAMENT_PP = 0;

/**
 * Whether a TYPE RESISTANCE BERRY is eaten after the one hit it halves.
 *
 * The 18 of them work off the defender's item inside the damage engine, so they applied to
 * every qualifying hit for the whole game: a Chople Berry holder took half from every
 * Fighting move it ever met, where the game gives it half from one. After Sitrus they are the
 * most carried berries in the format -- Chople 293 usage points, Colbur 292, Shuca 195,
 * Occa 133, Roseli 114, around 1,030 together -- so this was the largest berry defect left.
 *
 * HOW THE UN-HALVED NUMBER IS ASKED FOR. The engine applies the berry from `defender.item`,
 * and the only way to get the number without it is to hand it a defender with no item. That
 * is safe because a Pokemon holding a resistance berry holds nothing else, so clearing the
 * item removes exactly the berry. It needs a SECOND damage store, because the cache key is
 * already past the integer range a double holds exactly and cannot take another factor --
 * the same reason Charge's Electric Boost got `chargedHits` instead of a wider key.
 *
 * WHICH hit the berry halved is not worked out here: `builder/engine.js` reports it as
 * `resist_berry_active`, because deciding it means knowing type effectiveness and that is
 * the engine's job, not this file's.
 *
 * 0 by default, ON PURPOSE: it moves damage numbers the Tournament Test publishes. The
 * PLAYED game asks for version 1.
 */
export const TOURNAMENT_RBERRY = 0;

/**
 * Whether EMERGENCY EXIT takes its holder off the field.
 *
 * The game: "When the Pokemon's HP drops below half, it switches out." Its holder is
 * Golisopod, which is rank 8 in Doubles and rank 5 in Singles and stands in 164 of the 1,946
 * registered teams -- so this is not a corner. It was one of twelve Abilities missing from
 * the compiled registry and the only expensive one.
 *
 * AT THE END OF THE TURN, NOT THE MOMENT OF THE HIT, and that is a deliberate approximation.
 * This engine has no forced switch at all, and one in the middle of a turn breaks seat
 * rule 1: every decision is taken against the state as it stands before ANY action and the
 * choices are applied together, which is what keeps a team's score against itself exactly 50
 * and a seat swap exactly 100. Moving a Pokemon off the field after the targets were chosen
 * would undo that for a mechanic one Pokemon has.
 *
 * WHAT THE APPROXIMATION LOSES: the holder does not escape a SECOND hit landing in the same
 * turn. In the game it would be gone before the next attacker moved.
 * WHAT IT MODELS: the switch itself -- Golisopod leaves, somebody comes in, and that arrival
 * triggers like any other (its Intimidate, its weather). That is what makes Golisopod a
 * pivot, and it was entirely absent.
 *
 * The Companion gets it exactly, at the moment of the hit, because the Eject Button already
 * resolved there (`mcts/engine.py _after_hit_items`). The two therefore differ by one turn of
 * timing on this one Ability; no recorded number compares them, because the parity suites do
 * not run this turn engine.
 *
 * 0 by default, ON PURPOSE, like every rule above it. The PLAYED game asks for version 1.
 */
export const TOURNAMENT_BAIL = 0;

/**
 * Disguise: the first hit a Mimikyu takes costs it an eighth of its maximum instead
 * (TOURNAMENT_SHIELD).
 *
 * The Companion has modelled it since the registry shipped -- `first_damage_shield` in
 * `mcts/data/ability_effects.json`, read by `_survival_adjust_damage` -- and this engine had
 * no idea: the op was not on the exporter's WEB_ABILITY_OPS whitelist, so Disguise reached
 * the website as an Ability with no effects at all and a Mimikyu took the first hit in full.
 * Reported 3 Nov 2026 from a played game.
 *
 * The damage is capped at what the Pokemon actually has, exactly as the Companion caps it:
 * `min(before, hp_cost_fraction)`. A Mimikyu already below an eighth therefore still goes
 * down to the hit that breaks the disguise, which is what the app does and what the game does.
 *
 * This game has no Busted form in its own data (`species` lists one Mimikyu form), so nothing
 * is renamed; the broken disguise is a flag on the Pokemon and the stats never change -- which
 * is also true of the real Busted Form.
 *
 * 0 by default, ON PURPOSE, like every rule above it. The PLAYED game and the Solver both ask
 * for version 1.
 */
export const TOURNAMENT_SHIELD = 0;

/**
 * Whether weather and terrain RUN OUT, and whether the moves that set them do anything
 * (TOURNAMENT_FIELD_TURNS).
 *
 * Two halves of one gap, both measured 3 Nov 2026 in a played game:
 *
 *   * nothing ever counted `board.w` or `board.t` down. Tailwind and Trick Room have had
 *     timers all along, so a Pelipper's Rain simply never stopped -- nine turns in, still
 *     raining. The Companion gets this right (`weather_turns`, `terrain_turns`).
 *   * the weather and terrain MOVES -- Rain Dance, Sunny Day, Sandstorm, Snowscape and the
 *     four terrain moves -- compiled to `weather` / `terrain` ops that `runEffectOps` had no
 *     branch for, so using one did nothing at all. They were not even offered: `play-game.js`
 *     only offers a status move whose every op is runnable, so they came out greyed.
 *
 * Five turns, or EIGHT when whoever set it holds the matching rock (Damp, Heat, Smooth, Icy)
 * or a Terrain Extender -- the Companion's own numbers (`mcts/engine.py`, `_WEATHER_ROCKS`).
 *
 * A count of 0 means NO TIMER rather than "gone", which is what keeps a pinned field (the
 * Rules panel's own weather, `freshBoard`) permanent and what makes rule 0 a no-op: under it
 * every count stays 0 and nothing anywhere expires.
 *
 * 0 by default, ON PURPOSE, like every rule above it. The played game and the Solver ask for 1.
 */
export const TOURNAMENT_FIELD_TURNS = 0;

/**
 * Whether the turn engine READS the Ability registry it is shipped (TOURNAMENT_ABILITY_OPS).
 *
 * Measured 3 Nov 2026, and the number is the finding: **62 of the game's 215 Abilities did
 * nothing at all in a played game**, 935 appearances across the registered teams. Two causes,
 * and the first is the surprising one:
 *
 *   * of the 19 Ability ops the exporter ships, the engine read SIX. The other thirteen --
 *     `on_hit_status_attacker`, `stat_drop_immunity`, `damage_taken`, `stat_multiplier` and
 *     the rest -- arrived in `move-effects.json` every day and no line of code ever looked at
 *     them. Flame Body is the biggest single Ability in the library at 329 appearances and it
 *     was inert;
 *   * and 22 more Abilities the Companion models were not on the whitelist at all
 *     ([[champions-web-effects-whitelist]] -- the Disguise shape).
 *
 * This rule is the reader. Each op is applied at the seam that already exists for its kind:
 * a contact answer beside Rough Skin's, a stat refusal beside Clear Body's, an accuracy
 * multiplier in `accuracyOf`.
 *
 * 0 by default, ON PURPOSE, like every rule above it: it moves numbers, and the Tournament
 * Test's are published. The played game and the Solver ask for 1.
 */
export const TOURNAMENT_ABILITY_OPS = 0;

/**
 * Entry hazards (TOURNAMENT_HAZARDS).
 *
 * The turn engine had NO hazard model at all -- not a layer, not a counter, nothing. Stealth
 * Rock, Spikes, Toxic Spikes, Sticky Web, Stone Axe and Ceaseless Edge all compile to a
 * `hazard` op that `runEffectOps` had no branch for, so using one did nothing and the move was
 * not even offered; and Toxic Debris, the 56-appearance Ability that lays Toxic Spikes when
 * its holder is hit, had nothing to lay them into. (Hazards do exist in the DAMAGE calculator,
 * as a described board state -- `engine.js hazardAdjustedHp` -- which is a different thing:
 * that is the Solver being told what is already on the field, not a game putting it there.)
 *
 * 0 by default, ON PURPOSE, like every rule above it.
 */
export const TOURNAMENT_HAZARDS = 0;

/**
 * A pivot move switches its user out (TOURNAMENT_PIVOT).
 *
 * THE BIGGEST ONE OF ALL, measured 3 Nov 2026: **1,530 appearances across the registered
 * teams** -- Parting Shot 856, U-turn 515, Flip Turn 110, Volt Switch 25, Baton Pass 20,
 * Chilly Reception 3, Shed Tail 1 -- and not one of them left the field. The `pivot` op was
 * never on the exporter's WEB_MOVE_OPS list, so the website was not sent it, and a U-turn was
 * an ordinary 70 BP attack that just stood there afterwards.
 *
 * It is flagged and NOT swapped on the spot, which is how Emergency Exit already does it
 * (TOURNAMENT_BAIL): a Pokemon taken off the field in the middle of a turn breaks seat rule 1,
 * and `refill` is the one place that moves Pokemon safely. Both flags are read by the same
 * loop there, so a pivot and a bail-out cannot fight over the same seat.
 *
 * Baton Pass carries `pass_state`, and is the one that KEEPS its stat stages.
 *
 * 0 by default, ON PURPOSE, like every rule above it.
 */
export const TOURNAMENT_PIVOT = 0;

/**
 * What a move costs ITS OWN USER is charged IN FULL when it lands (TOURNAMENT_SELF_ROLL).
 *
 * `hit.self` is an EXPECTATION: the share the move costs its user, multiplied by `rate` -- the
 * move's accuracy and its cooldown. That is exactly right for the Tournament Test, which fires
 * every move every turn and never rolls anything: a 90% move recoils 90% as often, so charging
 * 0.9 of the cost every turn is the mean.
 *
 * It is WRONG the moment the same number is handed to an engine that rolls, and both live ones
 * do. `Solver.rollDamage` rolls the accuracy itself (`hit.odds`) and returns 0 on a miss, `deal`
 * then returns false and `oweSelf` is never reached -- so a miss already costs nothing. A LANDED
 * hit was still charged the discounted share, which is the same discount applied twice.
 *
 * MEASURED 4 Nov 2026, and it is what the user saw: a meta Mimikyu (Life Orb) used Play Rough,
 * 90% accurate, and was charged 0.1 * 0.9 = 9% instead of 10%. With the Disguise absorbing an
 * Armor Cannon (-12.5%) and Grassy Terrain healing (+6.25%) it stood at 84.75%, shown as 85%,
 * where the game has it at 83.75% -- 84%. Every Life Orb holder in /play/ and on the Solver
 * board was paying 0.9x to 0.99x of its item, and a recoil move the same.
 *
 * `selfFull` is that share with no `rate` in it at all. The cooldown half of `rate` is rolled in
 * the same place and by the same number (`odds` IS `rate`), so a move on cooldown that fires has
 * also already paid for its turn off and must not be discounted for it either.
 *
 * 0 by default, like every rule above it: the recorded Tournament Test never rolls, so it keeps
 * asking for `self` and replays byte for byte.
 */
export const TOURNAMENT_SELF_ROLL = 0;

/**
 * A turn is either HAD or LOST, not discounted (TOURNAMENT_ACTION_ROLL).
 *
 * `actionScale` prices an action as an EXPECTATION and `outScale` multiplies the damage by it.
 * For the Tournament Test that is exactly right. For a played game it is wrong twice over.
 *
 * MEASURED 4 Nov 2026, with the rule off:
 *
 *   * a PARALYSED Pokemon did 0.75x damage every single turn, instead of acting in full and
 *     losing one turn in four;
 *   * a CONFUSED one did 0.667x every turn, instead of hurting itself one turn in three;
 *   * a 30% chance to FLINCH cost 0.7x damage for the rest of the game -- `flinchP` is
 *     accumulated as a probability and NOTHING ever rolled it into a flinch;
 *   * and a FROZEN one did no damage but still acted, because of the second fault:
 *
 * `outScale` HAS EXACTLY ONE READER (`deal`, on damage). The action dispatch never consults it,
 * so Protect, Trick Room, Tailwind, Follow Me, Will-O-Wisp, Spore and every hazard landed at
 * full effect from a Pokemon that was frozen solid or had just been made to flinch. No scale
 * factor can express that: you cannot set three quarters of a Trick Room.
 *
 * So the rule does not scale anything -- it SKIPS THE ACTION, which is the only thing that
 * costs a status move too.
 *
 * SLEEP IS DELIBERATELY NOT ROLLED HERE. It already runs through `idle`, and the loop above
 * `continue`s on that before this is reached (`applyStatus` sets `idle` when it lands a sleep),
 * so rolling it again would charge the same lost turn twice.
 *
 * Rolled through `effectRoll`, the seam the played game provides and the same one Curse and the
 * secondary effects already use; with no roller to hand -- the Solver board and the expectation
 * engine -- the caller keeps `actionScale` and nothing changes.
 *
 * 0 by default, like every rule above it.
 */
export const TOURNAMENT_ACTION_ROLL = 0;

/**
 * A MOVE THAT LOWERS ITS OWN USER'S STATS DOES SO (TOURNAMENT_SELF_STAT).
 *
 * The owner's report: "Make it Rain doesn't reduce the attacker's special attack." It did not,
 * and nor did eleven other moves. `secondaries` -- the one place a DAMAGING move's registry ops
 * are read -- applied `stage` aimed at the user only when the amount was POSITIVE:
 *
 *     } else if (fx.op === "stage" && fx.target === "user" && Number(fx.amount) > 0) {
 *
 * so every self-boost worked and every self-drop was dropped on the floor. Measured across the
 * 1,945 registered teams: Close Combat 1,094 appearances, Make It Rain 584, Draco Meteor 488,
 * Overheat 267, Leaf Storm 103, Clanging Scales 89, Armor Cannon 59, Superpower 34, Hammer Arm 8,
 * Scale Shot 7, Headlong Rush 6, Ice Hammer 2 -- 2,741 in all, none of them paying their cost.
 * A Close Combat was a free 120 BP Fighting move and a Make It Rain a free 120 BP spread.
 *
 * FOUR THINGS THAT MAKE IT CORRECT RATHER THAN MERELY PRESENT, and each was wrong before:
 *
 *   * ONE CHANGE PER MOVE USE, not one per Pokemon hit. Make It Rain is a spread move, so the
 *     per-target loop in `secondaries` would have dropped Sp. Atk TWICE in Doubles. This is
 *     applied where `oweSelf` is -- the site that already exists for "what this move cost its
 *     user, once, however many it hit" -- for exactly that reason.
 *   * IT IS NOT A SECONDARY EFFECT. Sheer Force, Shield Dust and a Covert Cloak remove added
 *     effects; the drop written into Close Combat's own text is not one, and the target's items
 *     have nothing to say about what the attacker does to itself. `secondaries` returns early on
 *     all three and on a target that the hit has just KNOCKED OUT, and a Close Combat that
 *     faints something still lowers its Defense.
 *   * CLEAR BODY DOES NOT STOP IT. `shiftStages` refuses a drop on a `statProof` holder, which
 *     is right for a drop coming from the other side and wrong for one a Pokemon does to itself
 *     -- the app's rollout exempts it for the same reason (`mcts/engine.py _apply_stage`), and
 *     so does this site's own calculator (`engine.js selfStatChangeAfterAbility`).
 *   * ONE SOURCE WITH THE CALCULATOR. The stages come from `engine.selfStatChangeFor`, the V525
 *     table (`appData.selfStatChanges`, 71 moves compiled from the game's own move archive) that
 *     the Damage Calculator and the Threat Calcs already read, so Contrary inverting the change,
 *     Simple doubling it and a White Herb refusing it are answered once rather than twice. The
 *     registry op is the same data; the table is the side both codebases already agree on.
 *
 * The White Herb is then SPENT, which the calculator has no turns to do. 291 Pokemon in the
 * library hold one and the move they hold it for is nearly always the self-dropper -- a herb
 * that cancelled every Close Combat for ever would have been further from the game than no
 * drop at all.
 *
 * 0 by default, like every rule above it: the Tournament Test's numbers are published and
 * compared against the Companion. `analysis-worker.js` turns it on for the played game and for
 * the Solver, which must answer with the same rules (see builder/play-game.js).
 */
export const TOURNAMENT_SELF_STAT = 0;

/**
 * LAST RESORT: "This move fails unless the user has already used all the other moves it knows."
 *
 * Nothing on the website asked. Last Resort was a 140 BP Normal attack from turn one, so a Mega
 * Kangaskhan carrying it beside Fake Out, Double-Edge and Sucker Punch -- which in the game cannot
 * use it before turn four -- was searched, played and priced as if it led with it. The Companion's
 * engine has always checked (`mcts/engine.py _basic_move_requirements`).
 *
 * The rule, as the game's own text states it:
 *   * every OTHER move the Pokemon knows must have been used since it last came in. `used` is a
 *     bit per move slot on the Pokemon's state, set when a move is used and cleared by `enter`,
 *     which every arrival passes through -- and not by `megaEnter`, so Mega Evolving on turn two
 *     does not forget the Fake Out of turn one;
 *   * a Pokemon whose only move is Last Resort has no other move to wait for and may use it at
 *     once -- which is why it is run alone, or beside Fake Out with the two other slots empty;
 *   * offered by no action generator until ready (`solver.js slotCandidates`), skipped by the
 *     planner's `strike` until ready, and refused at the moment of play if it gets there anyway.
 *
 * 0 by default, ON PURPOSE: it changes which actions the Tournament Test can choose, and its
 * numbers are published. The Solver and the played game ask for version 1.
 */
export const TOURNAMENT_LAST_RESORT = 0;

/**
 * V573: COMMANDER. "When the Pokemon enters a battle, it goes inside the mouth of an ally Dondozo
 * if one is on the field. The Pokemon then issues commands from there."
 *
 * Tatsugiri and Dondozo arrived with Regulation M-D (2 Dec 2026). What the game does, and what
 * this models, the same way the Companion's rollout does (`mcts/engine.py _commander_check`):
 *   * the moment a Tatsugiri with Commander and an allied Dondozo stand together -- either one
 *     arriving second -- Tatsugiri goes in (`m.commanding`, a scalar, so every board copy keeps it)
 *     and Dondozo's Attack, Defense, Sp. Atk, Sp. Def and Speed each rise by 2 stages, ONCE;
 *   * a commanding Tatsugiri cannot be hit or targeted (`deal`, `dartLands`, `statusBlock`, and no
 *     action generator offers it as a target) and does not act (`plannedTurn`, the attack-only
 *     loop, and `slotCandidates` offers it only a wait);
 *   * neither of the two can switch out;
 *   * it ends the moment Dondozo is gone (`commanderRelease`, at the top of every action and
 *     before every refill), so a Tatsugiri can be hit later in the very turn Dondozo fell.
 *
 * 0 by default for the reason every newer rule is: the Tournament Test's numbers are published,
 * and the Solver and the played game ask for version 1. No registered team brings the pair yet,
 * so turning it on there would move nothing today -- it is still a decision of its own.
 */
export const TOURNAMENT_COMMANDER = 0;

/**
 * V577: A TOXIC ORB BADLY POISONS ITS HOLDER, and a Flame Orb burns it, at the end of the turn
 * it is first held. See `builder/rollout-status-items.js` for the whole reasoning and the
 * measurement; what matters here is why this rule needed two changes rather than one.
 *
 * `endOfTurn` self-inflicts the orb, AND the holder is swapped onto a status twin unit
 * (`statusUnit`) so the damage engine is told. Without the twin the status could only subtract:
 * `moveHit`'s cache key carries the DEFENDER's live condition and the attacker's only through
 * `att.id`, so a status landed mid-run changed no damage number at all while `deal`'s halving
 * and this method's own chip charged it in full. Measured: a mid-run poison left Zangoose's
 * Facade at 1.000x where the same poison on the BOARD made it 3.968x, while costing it up to
 * 31% of a bar a turn. Inflicting it without the twin would have been a penalty, not the rule.
 *
 * 0 by default, for the reason every newer rule is: the Tournament Test's numbers are published
 * and compared against the Companion, and this moves them for any team bringing an orb holder.
 * The Solver and the played game ask for version 1. On the live Doubles ladder that is Zangoose
 * (#42, a Toxic Orb in 95.8% of its games) and Conkeldurr (#85, a Flame Orb in 87%).
 */
export const TOURNAMENT_STATUS_ITEMS = 0;

/**
 * V579: MAGIC GUARD STOPS INDIRECT DAMAGE. `builder/magic-guard.js` carries the measurement
 * and the enumeration of what that means; what matters here is why this one opts out where
 * V578 did not.
 *
 * V578 defaulted ON because it provably could not reach a published number. This one can:
 * `endOfTurn`, `hazardDamage`, `answerContact` and `oweSelf` are all this class's own code,
 * and a Magic Guard holder in a Tournament Test game simply stops paying. On the live Doubles
 * ladder that is Reuniclus (#241, the Ability in 100% of its games AND a Life Orb in 100% of
 * them), Clefable (#79, 13.4%) and Alakazam (#124, 12.6%).
 *
 * 0 here, and the Solver and /play/ ask for 1 -- exactly what TOURNAMENT_STATUS_ITEMS does.
 */
export const TOURNAMENT_MAGIC_GUARD = 0;

/**
 * The four hazards, packed into ONE integer a side.
 *
 * Packed rather than an object because the board is COPIED in four places and every copy
 * spreads it shallowly (`{ ...board, tw: [...board.tw] }`). A nested object would be shared
 * by reference between a searched line and the board it came from, so one line's Stealth Rock
 * would appear in every other -- the worst kind of bug to find. An array of two numbers
 * copies exactly the way `tw` already does, so it joins the same `[...]` at each site.
 */
const HAZARD_SPEC = Object.freeze({
  stealth_rock: Object.freeze({ shift: 0, bits: 1, max: 1 }),
  spikes: Object.freeze({ shift: 1, bits: 2, max: 3 }),
  toxic_spikes: Object.freeze({ shift: 3, bits: 2, max: 2 }),
  sticky_web: Object.freeze({ shift: 5, bits: 1, max: 1 }),
});

/** How many layers of one hazard a side is carrying. */
export function hazardLayers(packed, kind) {
  const spec = HAZARD_SPEC[kind];
  if (!spec) return 0;
  return (Math.trunc(packed || 0) >> spec.shift) & ((1 << spec.bits) - 1);
}

/** The same side with one hazard set to `layers`, capped at what the game allows. */
export function setHazardLayers(packed, kind, layers) {
  const spec = HAZARD_SPEC[kind];
  if (!spec) return Math.trunc(packed || 0);
  const mask = ((1 << spec.bits) - 1) << spec.shift;
  const value = Math.max(0, Math.min(spec.max, Math.trunc(layers || 0)));
  return ((Math.trunc(packed || 0) & ~mask) | (value << spec.shift)) >>> 0;
}

/**
 * THE SCREENS, packed one integer a side exactly as the hazards are, and for the same reasons.
 *
 * They were not modelled at all -- this file's own TOURNAMENT_FIELD note says so: "the board has
 * no screen, no turn count and no Light Clay to price that with". `screen` and `clear_screen`
 * were therefore not runnable, which on the website means a player on /play/ COULD NOT CLICK
 * REFLECT: `Solver.effectActions` refuses a status move unless every one of its ops is runnable,
 * so Reflect, Light Screen, Aurora Veil, Glitzy Glow and Baddy Bad were all off the sheet.
 * Measured usage on their own carriers: Aurora Veil 94.9%, Light Screen 89.3%, Reflect 87.7%.
 *
 * TURNS AND NOT FLAGS, like `tw` and `tr`: five turns normally and eight behind a Light Clay, so
 * whether a line can outlast a screen is a question the board can answer. Four bits each covers
 * both and puts a whole side in twelve.
 */
const SCREEN_SPEC = Object.freeze({
  reflect: Object.freeze({ shift: 0, bits: 4, max: 8 }),
  light_screen: Object.freeze({ shift: 4, bits: 4, max: 8 }),
  aurora_veil: Object.freeze({ shift: 8, bits: 4, max: 8 }),
});

/** Every screen, in packing order. */
export const SCREEN_KINDS = Object.freeze(["reflect", "light_screen", "aurora_veil"]);

/** How many turns of one screen a side has left. */
export function screenTurns(packed, kind) {
  const spec = SCREEN_SPEC[kind];
  if (!spec) return 0;
  return (Math.trunc(packed || 0) >> spec.shift) & ((1 << spec.bits) - 1);
}

/** The same side with one screen set to `turns`, capped at what a Light Clay can buy. */
export function setScreenTurns(packed, kind, turns) {
  const spec = SCREEN_SPEC[kind];
  if (!spec) return Math.trunc(packed || 0);
  const mask = ((1 << spec.bits) - 1) << spec.shift;
  const value = Math.max(0, Math.min(spec.max, Math.trunc(turns || 0)));
  return ((Math.trunc(packed || 0) & ~mask) | (value << spec.shift)) >>> 0;
}

/** A Light Clay holder's screens last eight turns instead of five. */
const LIGHT_CLAY = "lightclay";
const SCREEN_TURNS_PLAIN = 5;
const SCREEN_TURNS_EXTENDED = 8;

/** What Spikes costs on the way in, by how many layers are down. */
const SPIKE_SHARE = Object.freeze([0, 1 / 8, 1 / 6, 1 / 4]);
/** What a Stealth Rock costs at neutral effectiveness. */
const STEALTH_ROCK_SHARE = 1 / 8;

/** Which weather each rock extends, and the item that extends a terrain. The Companion's
 *  table (`mcts/engine.py _WEATHER_ROCKS`), keyed the way `compact` keys an item. */
const WEATHER_ROCKS = Object.freeze({ heatrock: "Sun", damprock: "Rain", smoothrock: "Sand", icyrock: "Snow" });
const TERRAIN_EXTENDER = "terrainextender";
const FIELD_TURNS_PLAIN = 5;
const FIELD_TURNS_EXTENDED = 8;

/** What a Leppa Berry gives back. The game: "Restores 10 PP to a move when its PP is fully
 *  depleted." */
const LEPPA_PP = 10;

/** The registry ops that mean "this move does not finish this turn". `two_turn_carry` is here
 *  because it is the same shape; the list is what `moveInfo` looks for and what the exporter's
 *  WEB_MOVE_OPS must ship, or `fx` arrives without them and the rule is inert. */
const CHARGE_OPS = new Set(["charge_then", "semi_invulnerable", "two_turn_carry"]);

/** The six conditions, as the damage calculator names them. Mirrors solver.js's STATUS_EFFECTS;
 *  kept here as a plain index so a row's condition can go in a cache key as a small number. */
const LIVE_STATUS = ["", "Burned", "Poisoned", "Badly Poisoned", "Asleep", "Frozen"];

/** The physical and special moves whose LISTED power is 0 because the power is worked out from the
 *  board -- the target's weight, the two Speeds, the user's HP, its item or its party. A NAMED set
 *  and not a general relaxation of `damagingMove`: that function's `power > 0` test is also what
 *  keeps status moves out of `attacks`, so widening it would make Protect an attack
 *  (TOURNAMENT_VAR_POWER). */
const VAR_POWER_MOVES = new Set([
  "lowkick", "grassknot", "heavyslam", "heatcrash", "gyroball", "electroball",
  "reversal", "flail", "beatup", "hardpress", "fling",
]);

/** A rule stamp as a version: 0 (off) for null / undefined / false / "" / "0".
 *
 *  Coerces as `teamCheckRulesOption` does (team-checks.js): a version is a non-negative integer,
 *  so it is truncated and a non-positive one is off. An ABSENT value on a recording means "no
 *  stamp", i.e. a recording made before the rule, so it is off -- but a stamp option's own
 *  default is `current`, the version production runs, which is also what an unreadable value
 *  falls back to. */
function ruleVersion(value, current) {
  if (value === null || value === undefined || value === false) return 0;
  const text = String(value).trim().toLowerCase();
  if (!text || text === "0" || text === "off" || text === "false" || text === "no" || text === "none") return 0;
  const n = Number(text);
  if (!Number.isFinite(n)) return current;
  const version = Math.trunc(n);
  return version > 0 ? version : 0;
}

/** A `tournament_turn_one` stamp as a version (`ruleVersion` against TOURNAMENT_TURN_ONE). */
export function tournamentTurnOneOption(value) {
  return ruleVersion(value, TOURNAMENT_TURN_ONE);
}

/** A `tournament_seat` stamp as a version (`ruleVersion` against TOURNAMENT_SEAT), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentSeatOption(value) {
  return ruleVersion(value, TOURNAMENT_SEAT);
}

/** A `tournament_bring` stamp as a version (`ruleVersion` against TOURNAMENT_BRING), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentBringOption(value) {
  return ruleVersion(value, TOURNAMENT_BRING);
}

/** A `tournament_field` stamp as a version (`ruleVersion` against TOURNAMENT_FIELD), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentFieldOption(value) {
  return ruleVersion(value, TOURNAMENT_FIELD);
}

/** A `tournament_mega` stamp as a version (`ruleVersion` against TOURNAMENT_MEGA), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentMegaOption(value) {
  return ruleVersion(value, TOURNAMENT_MEGA);
}

/** A `tournament_alt` stamp as a version (`ruleVersion` against TOURNAMENT_ALT), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentAltOption(value) {
  return ruleVersion(value, TOURNAMENT_ALT);
}

/** A `tournament_depth` stamp as a version (`ruleVersion` against TOURNAMENT_DEPTH), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentDepthOption(value) {
  return ruleVersion(value, TOURNAMENT_DEPTH);
}

/** A `tournament_falloff` stamp as a version (`ruleVersion` against TOURNAMENT_FALLOFF), so it
 *  coerces exactly as `tournamentTurnOneOption` does. */
export function tournamentFalloffOption(value) {
  return ruleVersion(value, TOURNAMENT_FALLOFF);
}

/** A `tournament_guard` stamp as a version (`ruleVersion` against TOURNAMENT_GUARD), so it coerces
 *  exactly as `tournamentTurnOneOption` does. */
export function tournamentGuardOption(value) {
  return ruleVersion(value, TOURNAMENT_GUARD);
}

/** A `tournament_var_power` stamp as a version (`ruleVersion` against TOURNAMENT_VAR_POWER), so it
 *  coerces exactly as `tournamentTurnOneOption` does. */
export function tournamentVarPowerOption(value) {
  return ruleVersion(value, TOURNAMENT_VAR_POWER);
}

/** A `tournament_effects` stamp as a version (`ruleVersion` against TOURNAMENT_EFFECTS), so it
 *  coerces exactly as `tournamentTurnOneOption` does. */
/** A `tournament_charge` stamp as a version (`ruleVersion` against TOURNAMENT_CHARGE). */
export function tournamentChargeOption(value) {
  return ruleVersion(value, TOURNAMENT_CHARGE);
}

export function tournamentBerryOption(value) {
  return ruleVersion(value, TOURNAMENT_BERRY);
}

export function tournamentStagesOption(value) {
  return ruleVersion(value, TOURNAMENT_STAGES);
}

export function tournamentConfusionOption(value) {
  return ruleVersion(value, TOURNAMENT_CONFUSION);
}

export function tournamentPpOption(value) {
  return ruleVersion(value, TOURNAMENT_PP);
}

export function tournamentRberryOption(value) {
  return ruleVersion(value, TOURNAMENT_RBERRY);
}

export function tournamentBailOption(value) {
  return ruleVersion(value, TOURNAMENT_BAIL);
}

export function tournamentShieldOption(value) {
  return ruleVersion(value, TOURNAMENT_SHIELD);
}

export function tournamentFieldTurnsOption(value) {
  return ruleVersion(value, TOURNAMENT_FIELD_TURNS);
}

export function tournamentAbilityOpsOption(value) {
  return ruleVersion(value, TOURNAMENT_ABILITY_OPS);
}

export function tournamentHazardsOption(value) {
  return ruleVersion(value, TOURNAMENT_HAZARDS);
}

export function tournamentPivotOption(value) {
  return ruleVersion(value, TOURNAMENT_PIVOT);
}

/** A `self_roll` stamp as a version; coerces exactly as `tournamentPivotOption`. */
export function tournamentSelfRollOption(value) {
  return ruleVersion(value, TOURNAMENT_SELF_ROLL);
}

/** An `action_roll` stamp as a version; coerces exactly as `tournamentPivotOption`. */
export function tournamentActionRollOption(value) {
  return ruleVersion(value, TOURNAMENT_ACTION_ROLL);
}

export function tournamentSelfStatOption(value) {
  return ruleVersion(value, TOURNAMENT_SELF_STAT);
}

export function tournamentLastResortOption(value) {
  return ruleVersion(value, TOURNAMENT_LAST_RESORT);
}

/** V577's rule as a version: absent means `TOURNAMENT_STATUS_ITEMS`, 0 means off. */
export function tournamentStatusItemsOption(value) {
  return ruleVersion(value, TOURNAMENT_STATUS_ITEMS);
}

/** V579's rule as a version: absent means `TOURNAMENT_MAGIC_GUARD`, 0 means off. */
export function tournamentMagicGuardOption(value) {
  return ruleVersion(value, TOURNAMENT_MAGIC_GUARD);
}

export function tournamentCommanderOption(value) {
  return ruleVersion(value, TOURNAMENT_COMMANDER);
}

export function tournamentEffectsOption(value) {
  return ruleVersion(value, TOURNAMENT_EFFECTS);
}

/**
 * The Field settings a run ignores, named as the Settings dialog names them
 * (builder/evaluation-view.js "Field"). Every game has a field of its own, so a pinned one does not
 * apply (TOURNAMENT_FIELD) -- and the results have to say so, because a setting that is silently
 * ignored is its own bug. Empty under the default settings, and empty under field rule 0, which
 * honours them.
 */
export function ignoredFieldSettings(settings) {
  const s = settings || {};
  const out = [];
  const side = (value) => (value === "Both" ? "both sides" : value === "My Team" ? "your team" : "their team");
  const on = (value) => value && value !== "None";
  if (on(s.weather)) out.push(`Weather (${s.weather})`);
  if (on(s.terrain)) out.push(`Terrain (${s.terrain})`);
  if (s.trick_room) out.push("Trick Room");
  if (on(s.tailwind)) out.push(`Tailwind (${side(s.tailwind)})`);
  if (on(s.reflect)) out.push(`Reflect (${side(s.reflect)})`);
  if (on(s.light_screen)) out.push(`Light Screen (${side(s.light_screen)})`);
  return out;
}

// The stat stages the Settings dialog's "Your stat stages" / "Threat stat stages" can set, named as
// the results name a stat (builder/evaluation-view.js, team-eval.js `applyStages`).
const STAGE_NAMES = [["attack_stage", "Attack"], ["defense_stage", "Defense"], ["sp_attack_stage", "Sp. Atk"], ["sp_defense_stage", "Sp. Def"], ["speed_stage", "Speed"]];

/**
 * A stat stage pinned on ONE side, for the results to own up to.
 *
 * Unlike the Field settings, the stat stages are NOT taken out of the board: a stage is part of what
 * the user says their Pokémon is (`ourUnit` through `teamMon`, `opponentMon`), and dropping it would
 * be its own bug. But the page's own "50 is even, because that is what a team scores against itself"
 * is only true while both sides get the same treatment. Measured through the production path on 20
 * library teams played as ours (Doubles, every bring, the reported `chooseBrings` value): with the
 * default settings 0 of 20 teams are off 50; with `my_stages` "attack: +2" 20 of 20 are off, worst
 * +32.6234 (every one of the 210 bring mirrors off, worst +47.9424); with `threat_stages` "attack:
 * +2" 20 of 20 off with the sign flipped, worst -32.6234; with "attack: +2" on BOTH sides 0 of 20
 * again; with `my_stages` "spe: -1" 20 of 20 off, worst -31.2962. So what matters is not that a stage
 * is set but that the two sides are set differently.
 *
 * `readStages` parses one settings string the way the evaluator does -- pass
 * `(text) => ev.applyStages({}, text)`, so this cannot drift from the stages the battle really gets.
 * Without it (or if it throws) the two settings strings are compared as text instead, which can
 * over-report but never falls silent.
 * Returns null when both sides are given the same stages (including none at all, and including two
 * different spellings of the same thing), otherwise each side's stages in the words the results use.
 * It is not behind a rule version: every version of every rule here applies the stages, so every one
 * of them needs the sentence.
 *
 * @param {object} settings
 * @param {(text:string)=>object} readStages
 * @returns {{you:string[], them:string[]}|null}
 */
export function unevenStagePins(settings, readStages) {
  const s = settings || {};
  const mineText = String(s.my_stages || "").trim();
  const theirsText = String(s.threat_stages || "").trim();
  // The text the two sides were given, compared as text. Used when there is no reader to parse them
  // with, or when the reader fails: it can over-report (two spellings of one stage read as two pins),
  // and that is the safe direction, because claiming 50 is even when it is not is the bug this
  // function exists to stop. Falling silent is the one thing it must never do.
  const asText = () => (mineText.toLowerCase() === theirsText.toLowerCase()
    ? null
    : { you: mineText ? [mineText] : [], them: theirsText ? [theirsText] : [] });
  if (typeof readStages !== "function") return asText();
  let failed = false;
  const read = (text) => {
    try {
      return readStages(text) || {};
    } catch {
      failed = true;
      return {};
    }
  };
  const mine = read(mineText);
  const theirs = read(theirsText);
  if (failed) return asText();
  const stage = (stages, key) => {
    const value = Number(stages?.[key]);
    return Number.isFinite(value) ? value : 0;
  };
  if (STAGE_NAMES.every(([key]) => stage(mine, key) === stage(theirs, key))) return null;
  const named = (stages) => STAGE_NAMES.filter(([key]) => stage(stages, key) !== 0)
    .map(([key, name]) => `${name} ${stage(stages, key) > 0 ? "+" : ""}${stage(stages, key)}`);
  return { you: named(mine), them: named(theirs) };
}

// Exported because they are an ORDER, not a list: `board.w` and `board.t` are indices into them,
// so anything that builds a board has to use these and not a list of its own that happens to hold
// the same words. The Solver kept its own with Psychic and Misty the other way round, which made
// choosing Psychic Terrain play Misty and choosing Misty play Psychic.
export const WEATHERS = ["None", "Sun", "Rain", "Sand", "Snow", "Strong Winds"];
export const TERRAINS = ["None", "Electric", "Grassy", "Psychic", "Misty"];
const ANY = 7; // a move the board's weather or terrain does not change
// The field Abilities the evaluator's autoField honours (team-eval.js WEATHER_SETTERS /
// TERRAIN_SETTERS; Hadron Engine's terrain is left to the engine there as well).
const WEATHER_SETTERS = { drizzle: "Rain", drought: "Sun", sandstream: "Sand", snowwarning: "Snow", frostwarning: "Snow", desolateland: "Sun", primordialsea: "Rain", deltastream: "Strong Winds", orichalcumpulse: "Sun" };
const TERRAIN_SETTERS = { electricsurge: "Electric", grassysurge: "Grassy", psychicsurge: "Psychic", mistysurge: "Misty" };
const WEATHER_MOVES = new Set(["weatherball", "solarbeam", "solarblade", "hydrosteam", "thunder", "hurricane", "blizzard", "electroshot", "morningsun", "synthesis"]);
const WEATHER_ABILITIES = /solarpower|sandforce|protosynthesis|flowergift|orichalcumpulse|drought|drizzle|sandstream|snowwarning/;
const TERRAIN_TYPES = new Set(["Electric", "Grass", "Psychic", "Dragon"]);
const TERRAIN_MOVES = new Set(["expandingforce", "risingvoltage", "grassyglide", "psyblade", "terrainpulse", "earthquake", "bulldoze", "magnitude", "mistyexplosion"]);
const TERRAIN_ABILITIES = /quarkdrive|hadronengine|surgesurfer|grassysurge|psychicsurge|electricsurge|mistysurge|mimicry/;
const PRIORITY_BLOCKERS = new Set(["armortail", "dazzling", "queenlymajesty"]);
const MOLD_BREAKERS = new Set(["moldbreaker", "teravolt", "turboblaze"]);
const FLINCH_PROOF = new Set(["innerfocus", "shielddust"]);
const FIRST_TURN_ONLY = new Set(["fakeout", "firstimpression"]);

/** How many bits are set: the moves a Last Resort still waits for. */
function bitCount(bits) {
  let n = 0;
  for (let b = bits >>> 0; b; b &= b - 1) n += 1;
  return n;
}
// Priorities the move table lists as 0: First Impression is +2, Helping Hand +5, Quick Guard +3.
const PRIORITY_FIX = { firstimpression: 2, helpinghand: 5, quickguard: 3, wideguard: 3 };
const ELECTRIC = TERRAINS.indexOf("Electric");
const GRASSY = TERRAINS.indexOf("Grassy");
const PSYCHIC = TERRAINS.indexOf("Psychic");
const MISTY = TERRAINS.indexOf("Misty");
// Status moves the move table lists as 80-power attacks.
const NOT_ATTACKS = new Set(["spore", "matblock", "tarshot", "floralhealing", "aromatherapy", "luckychant", "junglehealing", "confide", "softboiled", "playnice", "lovelykiss", "grasswhistle"]);
const LOWERED_STAT_BOOST = { defiant: [2, 0], competitive: [0, 2] };
const STAT_DROP_PROOF = new Set(["clearbody", "whitesmoke", "fullmetalbody", "mirrorarmor"]);
// The stat stages a move surely lowers on its target: [Attack, Sp. Atk, Speed]. On an attack
// it is a secondary effect (Sheer Force, Shield Dust and Covert Cloak remove it).
const STAT_DROPS = {
  snarl: [0, -1, 0], strugglebug: [0, -1, 0], mysticalfire: [0, -1, 0], skittersmack: [0, -1, 0], spiritbreak: [0, -1, 0],
  breakingswipe: [-1, 0, 0], lunge: [-1, 0, 0], tropkick: [-1, 0, 0], chillingwater: [-1, 0, 0], bittermalice: [-1, 0, 0],
  icywind: [0, 0, -1], electroweb: [0, 0, -1], bulldoze: [0, 0, -1], rocktomb: [0, 0, -1], mudshot: [0, 0, -1],
  lowsweep: [0, 0, -1], pounce: [0, 0, -1], glaciate: [0, 0, -1], drumbeating: [0, 0, -1],
  charm: [-2, 0, 0], featherdance: [-2, 0, 0], babydolleyes: [-1, 0, 0], tickle: [-1, 0, 0], playnice: [-1, 0, 0], growl: [-1, 0, 0],
  partingshot: [-1, -1, 0], nobleroar: [-1, -1, 0], eerieimpulse: [0, -2, 0], confide: [0, -1, 0],
};
// Sleep moves and how many actions the target loses (sure hits two, the rest one).
/**
 * The berries that cure a status condition, and the `st` fields each one clears.
 *
 * Verbatim from the game: Lum "Cures any status condition or confusion", Chesto "Cures being
 * sleep", Cheri "Cures being paralyzed", Pecha "Cures being poisoned or badly poisoned",
 * Rawst "Cures being burned", Aspear "Cures being frozen". Each one adds "Disappears for the
 * duration of the battle after a single use."
 *
 * The Persim Berry is here now. It was deliberately absent while `st` had no `cnf` field --
 * mapping it to an empty list would have read as "modelled, and does nothing" -- and
 * TOURNAMENT_CONFUSION gave it one, so it cures what it says it cures. A holder only gets
 * the cure with BOTH rules on, because with no confusion in the model there is nothing to
 * cure. See TOURNAMENT_BERRY and TOURNAMENT_CONFUSION.
 */
const CURE_BERRIES = {
  // "Cures any status condition OR CONFUSION" -- `cnf` is why Lum is worth more than any of
  // the single-condition berries.
  lumberry: ["brn", "psn", "tox", "par", "slp", "frz", "cnf"],
  chestoberry: ["slp"],
  cheriberry: ["par"],
  pechaberry: ["psn", "tox"],
  rawstberry: ["brn"],
  aspearberry: ["frz"],
  // "Cures being confused." It used to be deliberately absent, because there was no `cnf`
  // for it to clear; TOURNAMENT_CONFUSION gave it one.
  persimberry: ["cnf"],
};

const SLEEP_MOVES = { spore: 2, sleeppowder: 1, hypnosis: 1, sing: 1, lovelykiss: 1, grasswhistle: 1 };
const POWDER_MOVES = new Set(["spore", "sleeppowder"]);
const SLEEP_PROOF = new Set(["insomnia", "vitalspirit", "sweetveil", "comatose", "purifyingsalt"]);
/**
 * THE ABILITIES THAT TAKE A MOVE IN (CHAMPIONS_RULES): the damage engine already makes the
 * holder immune; this is what it gains. A quarter back, a stage, or Flash Fire's power.
 */
const ABSORB = {
  voltabsorb: { type: "Electric", heal: 0.25 }, waterabsorb: { type: "Water", heal: 0.25 },
  dryskin: { type: "Water", heal: 0.25 }, eartheater: { type: "Ground", heal: 0.25 },
  lightningrod: { type: "Electric", stat: "spa", by: 1 }, stormdrain: { type: "Water", stat: "spa", by: 1 },
  motordrive: { type: "Electric", stat: "spe", by: 1 }, sapsipper: { type: "Grass", stat: "atk", by: 1 },
  wellbakedbody: { type: "Fire", stat: "def", by: 2 }, flashfire: { type: "Fire", flash: true },
};
// The Abilities that draw a single-target move of their type to their holder.
const DRAWS = { Electric: "lightningrod", Water: "stormdrain" };
// The Abilities sand cannot chip (CHAMPIONS_RULES; Magic Guard is asked separately, V579).
const SAND_PROOF = new Set(["sandrush", "sandforce", "sandveil", "overcoat"]);
// The items that lock their holder into the first move it uses (CHAMPIONS_RULES).
const CHOICE_ITEMS = new Set(["choicescarf", "choiceband", "choicespecs"]);
// The moves Encore refuses to repeat (CHAMPIONS_RULES): the game's "fails Encore" list.
const ENCORE_REFUSES = new Set(["encore", "struggle", "transform", "mimic", "sketch", "sleeptalk", "assist",
  "copycat", "mirrormove", "mefirst", "metronome", "naturepower", "behemothblade", "behemothbash", "dynamaxcannon"]);
/**
 * "THIS ENGINE WILL NOT BURN THIS POKEMON" -- which is not the same as "it cannot be burned",
 * and V578 is the release that stopped spelling them the same way. The union of the game's
 * immunity (`BURN_IMMUNE`) and the Abilities a burn is a GIFT to (`BURN_FED`: Guts), so this
 * set holds exactly what it always held and every caller that CHOOSES a move is unchanged.
 * `status-profit.js` carries the measurement and the reasoning; `k.burnImmune` beside this is
 * the narrower question, asked only where a condition comes from outside a run.
 */
const BURN_PROOF = proofSet(BURN_IMMUNE, BURN_FED);
/**
 * The same, for poison. `POISON_IMMUNE` is Comatose -- permanently asleep, so nothing else can
 * land -- and `POISON_FED` is Poison Heal, which is fed by poison rather than hurt by it. The
 * Steel and Poison types and the registry's own `status_immunity` are added at the kit.
 */
const POISON_PROOF = proofSet(POISON_IMMUNE, POISON_FED);
const PARA_PROOF = new Set(["comatose"]);
/** Magma Armor says so outright; Comatose is already asleep so nothing else lands. */
const FREEZE_PROOF = new Set(["magmaarmor", "comatose"]);
/** Iron Barbs is Rough Skin by another name and the registry has no entry for it. */
const CONTACT_ANSWER = new Map([["ironbarbs", 1 / 8]]);
/** The Rocky Helmet's share of the attacker's max HP. Named because `answerContact` has to be
 *  able to tell the helmet's part of a contact answer from the Ability's when it says which one
 *  took the HP, and two copies of `1 / 6` could not. */
const ROCKY_HELMET = 1 / 6;
/** The Life Orb's share of its holder's max HP, from `self-cost.js` (`share += 1 / 10`). */
const LIFE_ORB = 1 / 10;
const NO_HIT = Object.freeze({ slot: -1, frac: 0, lo: 0, hi: 0, priority: 0, spread: false, self: 0 });

// The stances a side chooses between on turn 1 when the scoring game is searched
// (TOURNAMENT_DEPTH). Three, because these are the three a side really has: play the line the model
// decides, refuse the turn behind Protect, or spend it all on damage.
const STANCE_PLAN = 0;
const STANCE_GUARD = 1;
const STANCE_ATTACK = 2;
const STANCES = [STANCE_PLAN, STANCE_GUARD, STANCE_ATTACK];
const STANCE_NAMES = ["planned", "guarded", "all-out"];
// How finely the attacker's own HP is quantised for the moves whose power reads it (Eruption, Water
// Spout, Dragon Energy). Eight steps put every bucket inside 12.5% of the true share, and the bucket
// is only ever part of a cache key for those moves, so nothing else pays for it (TOURNAMENT_FALLOFF).
const HP_BUCKETS = 8;
/** An attacker's HP share as one of HP_BUCKETS steps; full HP is the top bucket, whose own top edge
 *  is 100%, so a healthy attacker reads exactly as it did before the rule. */
function hpBucket(hp) {
  const share = Number.isFinite(hp) ? Math.max(0, Math.min(1, hp)) : 1;
  return Math.max(0, Math.min(HP_BUCKETS - 1, Math.ceil(share * HP_BUCKETS) - 1));
}
// The moves whose base power is their user's remaining HP share (engine.js `special === "eruption"`).
const HP_POWER_MOVES = new Set(["eruption", "waterspout", "dragonenergy"]);

// Turn-1 actions.
const FAKE_OUT = 1;
const TAILWIND = 2;
const TRICK_ROOM = 3;
const REDIRECT = 4;
const SPEED_DROP = 5;
const ATTACK = 6;
const PROTECT = 7;
const HELPING_HAND = 8;
const WIDE_GUARD = 9;
const QUICK_GUARD = 10;
const SLEEP = 11;
const TAUNT = 12;
const ENCORE = 13;
const LOWER = 14;
const BURN = 15;
/**
 * ANY OTHER MOVE, run straight off the effects registry.
 *
 * The kinds above are the ones the SEARCH can price -- it bids them against each other, so each
 * needs a value. A Thunder Wave, a Nasty Plot, a Toxic or a Recover has no bid, and the
 * consequence was not that the search played them badly but that they did not exist: a slot
 * offered no action for them, so the move was absent from the four on the sheet and a player
 * could not choose it at all.
 *
 * This kind closes that gap from the other end. It is never generated by `planSide` or
 * `slotCandidates`, so no board the Tournament Test scores can contain one and every recorded
 * vector and evenness invariant is untouched. It exists for a PLAYED turn, where a human picks
 * the move and the registry's own ops -- the same ops `secondaries` runs for a move that hit --
 * say what it does.
 */
const EFFECT = 16;
/**
 * A turn spent recharging after a Hyper Beam, a Giga Impact or a Meteor Assault landed
 * (CHAMPIONS_RULES, `RECHARGE_MOVES`). Not a move: the Pokemon is asked nothing, and its place in
 * the order is where the game says "X must recharge!". `Solver.planFor` makes one of the wait a
 * recharging Pokemon is given, `planSide` of a planned one.
 */
const RECHARGE = 17;
/** The stat stages a row really carries, for telling whether a stat change did anything. */
const STAGE_FIELDS = ["atk", "spa", "def", "spd", "spe"];
/** The V525 table's stat names as the five fields a stage lives in (TOURNAMENT_SELF_STAT). */
const STAT_FIELD = Object.freeze({
  attack: "atk", sp_attack: "spa", defense: "def", sp_defense: "spd", speed: "spe",
});
// The actions that are status moves (Taunt stops them; Encore locks a Pokémon that used one).
/** The registry's words for an op aimed at the other side. Shared with the action generator. */
// `any` is `champions-moves.js`'s word for a move aimed at ONE chosen Pokemon on either side --
// After You, Quash and Instruct, used on a partner as often as on a foe. It is aimed, so it is
// resolved against a target like the rest; `Solver.effectActions` adds the partner as a choice.
export const AIMED_AT_FOE = new Set(["target", "foe_side", "all_others", "any"]);
// The words the moves of `champions-moves.js` put in `did`: they say the move worked, and their
// own events say what it did, so the move's line does not repeat them.
const QUIET_DID = new Set(["haze", "perish", "yawn", "disable", "veiled", "substitute", "nosub",
  "allyswitch", "quash", "after_you", "instruct", "trick"]);
/**
 * The registry ops a played turn can carry out, and so the ones that make a move choosable.
 *
 * A screen and a hazard are deliberately absent: this model has no Reflect and no Stealth Rock,
 * and offering the move would be offering one that does nothing. The move is still DRAWN on the
 * sheet -- all four always are -- and says it cannot be used.
 */
// `electric_boost` is here for a reason worth stating: `:549` requires EVERY op of a move to
// be runnable, and Charge's ops are now [electric_boost, stage]. Shipping the op without adding
// it here would have taken Charge OUT of the played game's move sheet -- a data-only change
// would have been strictly worse than not shipping it at all.
// `weather` and `terrain` joined when TOURNAMENT_FIELD_TURNS gave `runEffectOps` a branch for
// them; before that Rain Dance and the terrain moves were refused on the sheet, which is how
// a move that does nothing shows up to a player.
export const RUNNABLE_OPS = new Set(["status", "stage", "heal", "weather_heal", "flinch", "electric_boost",
  // THE SCREENS. Reflect 87.7%, Light Screen 89.3% and Aurora Veil 94.9% of the Pokemon that
  // carry them -- and not one of them could be CLICKED, because this set had no word for the op
  // and `Solver.effectActions` refuses a status move unless every op of it is runnable. The
  // board carries them now (`board.sc`), so there is something for the move to do.
  "screen", "clear_screen",
  // `hp_cost` and `set_stage` joined together, and they had to: Belly Drum is the two of them,
  // and the website's registry carried only the cost until the exporter's whitelist learnt
  // `set_stage`, so making `hp_cost` runnable on its own would have put a move on the sheet that
  // spends half a health bar for nothing. With both, the four moves that buy what they do with
  // HP are choosable -- Belly Drum, Clangorous Soul (45% of Kommo-o), Fillet Away, Shed Tail.
  "hp_cost", "set_stage",
  // `cure_status` joined when `TournamentTest.clearStatus` was written. Until then Rest, Heal
  // Bell, Aromatherapy, Refresh, Purify, Jungle Healing, Lunar Blessing, Sparkly Swirl and Take
  // Heart were all refused outright by `Solver.effectActions`, which requires EVERY op of a
  // status move to be runnable. Rest is 29.3% of the Pokemon that carry it.
  "cure_status",
  "weather", "terrain",
  // ...and the entry hazards, laid and swept (TOURNAMENT_HAZARDS). Stealth Rock, Spikes,
  // Toxic Spikes, Sticky Web, Rapid Spin, Mortal Spin, Defog and Tidy Up were all refused
  // on the sheet while the engine had no branch for their ops.
  "hazard", "clear_user_hazards", "clear_field_conditions", "clear_substitutes_hazards",
  "clear_user_bindings",
  // ...and the six that act on the board rather than on a slot: Psych Up, Topsy-Turvy,
  // Pain Split, Aqua Ring, Leech Seed and Revival Blessing.
  "copy_stages", "invert_stages", "pain_split", "aqua_ring", "leech_seed", "revive_ally",
  // Parting Shot, Baton Pass, Chilly Reception and Teleport (TOURNAMENT_PIVOT). The
  // damaging pivots -- U-turn, Flip Turn, Volt Switch -- are ATTACKS and were always
  // offered; they just never switched anybody out.
  "pivot",
  // Skill Swap, Entrainment and Role Play, which rebuild the unit to change its Ability.
  "swap_abilities", "set_ability", "copy_ability",
  // Trick and Switcheroo.
  "swap_items",
  // Speed Swap, Magnet Rise and Destiny Bond.
  "swap_stats", "magnet_rise", "destiny_bond",
  // Magic Powder and Soak.
  "set_type",
  // Copycat.
  "repeat_last_move",
  // Haze, Perish Song, Yawn, Disable, Substitute, Ally Switch, Quash, After You and Instruct
  // (CHAMPIONS_RULES). Never in the shipped registry: `moveInfo` writes them onto the move for an
  // engine with the rule on, from `champions-moves.js`, so with the rule off nothing carries them.
  ...CHAMPIONS_MOVE_OP_NAMES]);
const STATUS_ACTIONS = new Set([TAILWIND, TRICK_ROOM, REDIRECT, PROTECT, HELPING_HAND, WIDE_GUARD, QUICK_GUARD, SLEEP, TAUNT, ENCORE, BURN, EFFECT]);

/**
 * The same action kinds, for a second searcher that drives this turn machinery with actions of its
 * own choosing rather than the ones `planSide` decides (builder/solver.js). Exported rather than
 * duplicated, so the Solver and the Tournament Test can never disagree about what an action IS.
 */
export const ACTION_KINDS = Object.freeze({
  FAKE_OUT, TAILWIND, TRICK_ROOM, REDIRECT, SPEED_DROP, ATTACK, PROTECT,
  HELPING_HAND, WIDE_GUARD, QUICK_GUARD, SLEEP, TAUNT, ENCORE, LOWER, BURN, EFFECT, RECHARGE,
});

/** How many each side brings and how many stand on the field, by format. */
export const BRING_BY_FORMAT = Object.freeze({ ...BRING });
export const ACTIVE_BY_FORMAT = Object.freeze({ ...ACTIVE });
export const TURN_CAP_BY_FORMAT = Object.freeze({ ...TURN_CAP });

// What owning the Speed order is worth, on the same currency as hitScore (a knockout is 10).
// Hand-set, like the Taunt value of 3 and the Wide Guard margin of 0.3 below: a full inversion
// against a field that can take a whole Pokémon (swing 1, stakes 2) prices at 12, just above a
// knockout; against chip damage (stakes 0.5) at 3, which loses to a knockout and beats a weak
// attack. Trick Room is worth more than Tailwind because it lasts a turn longer AND slows the
// other side down as well. Measured from 4 to 9 the Trick Room weight moves the manufactured
// Trick Room advantage only 0.86 -> 2.86 points and the turn-1 landing rate 30% -> 42%, so no
// conclusion rests on the exact figure.
const TRICK_ROOM_WEIGHT = 6;
const TAILWIND_WEIGHT = 4.5;
const SETUP_MARGIN = 0; // how far setting up must beat the setter's own best alternative
const NO_SETUP = Object.freeze({ setup: new Map(), held: new Map() });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const teamNumber = (name) => Number((String(name).match(/\d+/) || [0])[0]) || 0;
const clampStage = (value) => Math.max(-6, Math.min(6, value));
const stageFactor = (stage) => (stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage));
const hitsFor = (frac) => (frac > 1e-9 ? Math.min(99, Math.ceil(1 / frac - 1e-9)) : 99);
// A Pokémon as the results name it. A stone holder that does not Mega-Evolve this game is
// named by its base form, so `item` is empty (the item decides the name and the sprite) and
// `stone` says which Mega Stone it is still holding.
const who = (unit) => (unit.stone
  ? { species: unit.species, form: unit.form, item: "", stone: unit.stone }
  : { species: unit.species, form: unit.form, item: unit.item });
const alive = (m) => Boolean(m && !m.out);

/**
 * HEALTH AS A PERCENTAGE, with a floor of 1 for anything still standing.
 *
 * Only a share of exactly 0 is 0%, and `deal` writes exactly that on a knockout
 * (`if (target.hp <= 1e-9) { target.hp = 0; target.out = true; }`), so a faint reads 0% and
 * nothing else can.
 *
 * THE FLOOR IS THE WHOLE POINT, and it lives here rather than beside any one reader because the
 * same line had been written out by hand in four places and the fourth did not have it:
 * `Solver.snapshot` rounded instead, so a Pokemon clinging on under half a percent was reported
 * at 0%. That snapshot is a turn's `before`, which is read twice -- the played game's log draws
 * its health bars from it, and the OPPONENT'S SEARCH is handed it as the board it is playing on.
 * So the one survivor on the field both produced a phantom "recovered" line every turn, as the
 * log's end-of-turn pass found 1% where the snapshot had said 0%, and told the opponent it was
 * already dead.
 */
export const hpPercent = (share) => {
  const value = Number(share) || 0;
  if (value <= 0) return 0;
  return Math.min(100, Math.max(1, Math.round(value * 100)));
};

export { alive, clampStage };

function combinations(size, k) {
  const out = [];
  const pick = (start, chosen) => {
    if (chosen.length === k) {
      out.push([...chosen]);
      return;
    }
    for (let i = start; i < size; i += 1) pick(i + 1, [...chosen, i]);
  };
  pick(0, []);
  return out;
}

/** FNV-1a, so a set's tie rank is the same number in every run and on every machine. */
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Two Pokémon in Speed order without the seat (seat rule 1): the lower `tieRank` of the set each
 * one plays goes first, the key itself settling the rare hash collision. A hash rather than the
 * name so no species is handed every tie it takes part in, and a total order (never a per-pair
 * coin flip) so `sort` stays consistent. 0 means the two are the same Pokémon and the tie cannot
 * be broken at all -- see `tieRuns`.
 */
const byIdentity = (a, b) => a.tieRank - b.tieRank || (a.tieKey < b.tieKey ? -1 : a.tieKey > b.tieKey ? 1 : 0);

/** Priority first, then Speed (reversed under Trick Room); a tie by the Pokémon themselves under
 *  seat rule 1 (`byIdentity`), and by the seat and the turn's parity under version 0. */
function orderActions(actions, trickRoom, turn, seatRule = 0) {
  if (seatRule >= 1) return actions.sort((a, b) => b.pr - a.pr || (trickRoom ? a.sp - b.sp : b.sp - a.sp) || byIdentity(a.m.u, b.m.u));
  return actions.sort((a, b) => b.pr - a.pr || (trickRoom ? a.sp - b.sp : b.sp - a.sp) || (turn % 2 ? b.s - a.s : a.s - b.s));
}

/**
 * Where each action's run of actions the order could not separate starts (seat rule 1): the same
 * priority, the same Speed and the same Pokémon, which after `orderActions` is a block of
 * neighbours. A run of one is every ordinary action. A longer run is a Speed tie between twins --
 * the same set on both sides -- and all of it acts on the state the run began with, so neither
 * twin can take the other's action away.
 */
function tieRuns(actions) {
  const runs = new Array(actions.length);
  for (let i = 0; i < actions.length;) {
    let j = i + 1;
    while (j < actions.length && actions[j].pr === actions[i].pr && actions[j].sp === actions[i].sp && byIdentity(actions[j].m.u, actions[i].m.u) === 0) j += 1;
    for (let k = i; k < j; k += 1) runs[k] = i;
    i = j;
  }
  return runs;
}

let runTag = 0;

/** The state an action is judged by: what its Pokémon was when its run began. The run's `tag`
 *  also marks its Pokémon (`m.runTag`), so an action can tell a twin of its own run -- which has
 *  not moved yet, whatever order the two were listed in -- from a Pokémon that really has moved. */
/**
 * What a `weather_heal` restores under this weather, as a share of max HP.
 *
 * Two shapes exist in the registry and both are honoured. Moonlight, Morning Sun and Synthesis
 * carry `sun_fraction` / `other_weather_fraction` (a half normally, two thirds in sun, a quarter
 * in anything else). Shore Up instead names its own weather -- `weather: "Sand"` with
 * `weather_fraction` -- and reading that one through the sun fields would have it heal its best
 * in the one weather it does not care about. Shore Up is not learnable in this game, so this
 * costs nothing today; it is here so the next move that uses that shape is not silently wrong.
 */
function weatherHealShare(fx, weather) {
  const normal = Number(fx.normal_fraction ?? fx.fraction ?? 0.5);
  const named = String(fx.weather || "");
  if (named) return weather === named ? Number(fx.weather_fraction ?? 2 / 3) : normal;
  if (weather === "Sun") return Number(fx.sun_fraction ?? 2 / 3);
  if (weather === "None") return normal;
  return Number(fx.other_weather_fraction ?? 0.25);
}

function freezeRun(actions, runs, i, live = false) {
  const tag = (runTag += 1);
  for (let j = i; j < actions.length && runs[j] === i; j += 1) {
    const m = actions[j].m;
    // atk / spa / burn as well, so twins strike with the stats they had before either moved: a
    // Mystical Fire between two identical Indeedee lowered only the one listed second otherwise.
    actions[j].pre = { tag, out: m.out, flinch: m.flinch, idle: m.idle, taunted: m.taunted, atk: m.atk, spa: m.spa, def: m.def, burn: m.burn,
      // The expectations join the snapshot for the same reason the stages did: a run of
      // simultaneous actions must see the state as it was before any of them moved.
      flinchP: m.flinchP || 0, took: m.took || 0,
      // A copy, not the object: the run must see the conditions as they stood before any of its
      // actions landed one.
      // The charge state joins the snapshot for the same reason: within a run of simultaneous
      // actions, whether a Pokemon was already charging is a fact about the state BEFORE the run.
      charging: m.charging || "", chargeSlot: m.chargeSlot ?? -1,
      chargeTarget: m.chargeTarget ?? -1, hidden: Boolean(m.hidden),
      // Likewise for the Electric Boost: whether the user was already charged is a fact about
      // the state BEFORE the run, and `hitOn` prices every hit from this snapshot.
      charged: Boolean(m.charged),
      st: m.st ? { ...m.st } : null };
    // CHAMPIONS_RULES: the user's own health and a Flash Fire that has gone up are facts about
    // the state before the run too. Without `hp` here every frozen action -- every action of a
    // played turn -- was priced at full health: an Eruption at 150 whatever was left, a Blaze
    // that never came on.
    if (live) {
      actions[j].pre.hp = m.hp;
      actions[j].pre.flashFire = Boolean(m.flashFire);
    }
    m.runTag = tag;
  }
}

export class TournamentTest {
  /**
   * @param {TeamEvaluation} evaluation   its evaluator does every calculation
   * @param {KnownTeams} known            the tournament-team library
   * @param {TeamSuggestions} suggestions for the Stat Points that go with a Nature
   * @param {{turnOneRule?:number|string, seatRule?:number|string, bringRule?:number|string,
   *          fieldRule?:number|string, megaRule?:number|string, altRule?:number|string}} options
   *   `turnOneRule`: the turn-1 rule (TOURNAMENT_TURN_ONE); 1 replays the post-turn-1 duel board of
   *   a recording made before version 2, and 0 the forced Tailwind / Trick Room of one made before
   *   version 1 as well. `seatRule`: the seat rule (TOURNAMENT_SEAT); 0 replays the seat-dependent
   *   Speed tie and one-pass Protect of a recording made before it. `bringRule`: the bring rule
   *   (TOURNAMENT_BRING); 0 replays the best-response answer of a recording made before it.
   *   `fieldRule`: the field rule (TOURNAMENT_FIELD); 0 replays the settings-first field of a
   *   recording made before it. `megaRule`: the duels' Mega rule (TOURNAMENT_MEGA); 1 replays the
   *   team-wide Mega commitment of a recording made before version 2, and 0 the registered form of
   *   one made before version 1 as well. `altRule`: the setter's alternatives (TOURNAMENT_ALT); 0
   *   replays the Taunt-or-attack alternative of a recording made before it. `depthRule`: how deep
   *   the scoring game is (TOURNAMENT_DEPTH); 1 replays the two planned turns of a recording made
   *   before version 2, and 0 the single planned turn and the unsearched lead matrix of one made
   *   before version 1 as well. `falloffRule`: the HP falloff (TOURNAMENT_FALLOFF); 0 replays the
   *   full-power Eruption of a recording made before it. `guardRule`: the repeat-Protect rule
   *   (TOURNAMENT_GUARD); 0 replays the free consecutive Protect of a recording made before it.
   *   `varPowerRule`: the variable-power attacks (TOURNAMENT_VAR_POWER); 0 replays a recording made
   *   before it, where a 0-power attack was no attack at all.
   */
  constructor(evaluation, known, suggestions, { turnOneRule = TOURNAMENT_TURN_ONE, seatRule = TOURNAMENT_SEAT, bringRule = TOURNAMENT_BRING, fieldRule = TOURNAMENT_FIELD, megaRule = TOURNAMENT_MEGA, altRule = TOURNAMENT_ALT, depthRule = TOURNAMENT_DEPTH, falloffRule = TOURNAMENT_FALLOFF, guardRule = TOURNAMENT_GUARD, varPowerRule = TOURNAMENT_VAR_POWER, effectsRule = TOURNAMENT_EFFECTS, liveHpRule = TOURNAMENT_LIVE_HP, chargeRule = TOURNAMENT_CHARGE, berryRule = TOURNAMENT_BERRY, stagesRule = TOURNAMENT_STAGES, confusionRule = TOURNAMENT_CONFUSION, ppRule = TOURNAMENT_PP, rberryRule = TOURNAMENT_RBERRY, bailRule = TOURNAMENT_BAIL, shieldRule = TOURNAMENT_SHIELD, fieldTurnsRule = TOURNAMENT_FIELD_TURNS, abilityOpsRule = TOURNAMENT_ABILITY_OPS, hazardsRule = TOURNAMENT_HAZARDS, pivotRule = TOURNAMENT_PIVOT, selfRollRule = TOURNAMENT_SELF_ROLL, actionRollRule = TOURNAMENT_ACTION_ROLL, selfStatRule = TOURNAMENT_SELF_STAT, lastResortRule = TOURNAMENT_LAST_RESORT, commanderRule = TOURNAMENT_COMMANDER, statusItemsRule = TOURNAMENT_STATUS_ITEMS, statusProfitRule = STATUS_PROFIT, magicGuardRule = TOURNAMENT_MAGIC_GUARD, blackSludgeRule = BLACK_SLUDGE, quickFeetRule = QUICK_FEET, midRunDamageRule = MID_RUN_DAMAGE, championsRule = CHAMPIONS_RULES, itemTriggerRule = ITEM_TRIGGERS, effects = null } = {}) {
    this.turnOneRule = tournamentTurnOneOption(turnOneRule);
    this.seatRule = tournamentSeatOption(seatRule);
    this.bringRule = tournamentBringOption(bringRule);
    this.fieldRule = tournamentFieldOption(fieldRule);
    this.megaRule = tournamentMegaOption(megaRule);
    this.altRule = tournamentAltOption(altRule);
    this.depthRule = tournamentDepthOption(depthRule);
    this.falloffRule = tournamentFalloffOption(falloffRule);
    this.guardRule = tournamentGuardOption(guardRule);
    this.varPowerRule = tournamentVarPowerOption(varPowerRule);
    this.effectsRule = tournamentEffectsOption(effectsRule);
    this.liveHpRule = ruleVersion(liveHpRule, 1);
    this.chargeRule = tournamentChargeOption(chargeRule);
    this.berryRule = tournamentBerryOption(berryRule);
    this.stagesRule = tournamentStagesOption(stagesRule);
    this.confusionRule = tournamentConfusionOption(confusionRule);
    this.ppRule = tournamentPpOption(ppRule);
    this.rberryRule = tournamentRberryOption(rberryRule);
    this.bailRule = tournamentBailOption(bailRule);
    this.shieldRule = tournamentShieldOption(shieldRule);
    this.fieldTurnsRule = tournamentFieldTurnsOption(fieldTurnsRule);
    this.abilityOpsRule = tournamentAbilityOpsOption(abilityOpsRule);
    this.hazardsRule = tournamentHazardsOption(hazardsRule);
    this.pivotRule = tournamentPivotOption(pivotRule);
    this.selfRollRule = tournamentSelfRollOption(selfRollRule);
    this.actionRollRule = tournamentActionRollOption(actionRollRule);
    this.selfStatRule = tournamentSelfStatOption(selfStatRule);
    this.lastResortRule = tournamentLastResortOption(lastResortRule);
    this.statusItemsRule = tournamentStatusItemsOption(statusItemsRule);
    // V578, and NOT a `TOURNAMENT_*` rule: it defaults ON because it cannot reach a published
    // number. `Solver.buildState` is the Solver page and /play/ only, and Poison Heal's healing
    // is only reachable by a poisoned Poison Heal holder -- which needs `poisonProof` false
    // (unchanged here) or V577's orb (0 in the Tournament Test). The option exists so a suite
    // can make the rule inert and show the world before it.
    this.statusProfitRule = statusProfitOption(statusProfitRule);
    this.magicGuardRule = tournamentMagicGuardOption(magicGuardRule);
    this.blackSludgeRule = blackSludgeOption(blackSludgeRule);
    this.quickFeetRule = quickFeetOption(quickFeetRule);
    this.midRunDamageRule = midRunDamageOption(midRunDamageRule);
    // The battle rules Pokemon Champions changed (champions-rules.js): Tailwind and Trick Room
    // for their full four and five turns, paralysis one turn in eight, sleep and freeze as
    // Champions times them. 0 in the Tournament Test, whose numbers are published.
    this.championsRule = championsRulesOption(championsRule);
    // Held items that fire, and Unburden (item-triggers.js): a seed eaten when its terrain goes
    // up, a White Herb spent on Intimidate and on the other side's drops, a Sash and a berry that
    // say so -- and the Speed an Unburden holder gets for the item it lost. 0 in the Tournament
    // Test, whose numbers are published.
    this.itemTriggerRule = itemTriggersOption(itemTriggerRule);
    this.commanderRule = tournamentCommanderOption(commanderRule);
    // The compiled move and Ability effects. Handed in rather than fetched, because this file is
    // run from a Worker, from node and from six suites; `effectsOn` is the one gate every new
    // rule below asks, so a run with no registry behaves exactly as it did before them.
    this.effects = effects && typeof effects === "object" ? effects : null;
    this.moveEffects = this.effects?.moves || null;
    this.abilityEffects = this.effects?.abilities || null;
    this.effectsOn = this.effectsRule >= 1 && Boolean(this.moveEffects);
    // Two-turn moves are read out of the registry, so they need it as well as their own rule.
    this.chargeOn = this.chargeRule >= 1 && this.effectsOn;
    // The berries need no registry: an Oran heals off the holder's own max HP and a cure berry
    // clears a field of `st`, both of which this file owns. So this one rule is the whole gate,
    // and the cure half is additionally inside `applyStatus`, which already requires `st`.
    this.berryOn = this.berryRule >= 1;
    // The defensive stage a special move really goes through. Needs no registry: the stage
    // is on the row and the field name is the engine's own.
    this.stagesOn = this.stagesRule >= 1;
    // Confusion is read out of the registry's `volatile` ops, so it needs those as well as
    // its own rule -- the same shape `chargeOn` has.
    this.confusionOn = this.confusionRule >= 1 && this.effectsOn;
    // PP need no registry: the number is on the move record.
    this.ppOn = this.ppRule >= 1;
    // The resistance berries need no registry either: the type table is engine.js's.
    this.resistBerryOn = this.rberryRule >= 1;
    // Emergency Exit needs no registry: the Ability is read off the set by name, the way
    // every other kit entry is.
    this.bailOn = this.bailRule >= 1;
    this.shieldOn = this.shieldRule >= 1;
    this.fieldTurnsOn = this.fieldTurnsRule >= 1;
    this.abilityOpsOn = this.abilityOpsRule >= 1;
    this.hazardsOn = this.hazardsRule >= 1;
    this.pivotOn = this.pivotRule >= 1;
    this.selfRollOn = this.selfRollRule >= 1;
    this.actionRollOn = this.actionRollRule >= 1;
    this.selfStatOn = this.selfStatRule >= 1 && this.effectsOn;
    // Last Resort needs no registry: the rule is the move's own text, and the key is enough.
    this.lastResortOn = this.lastResortRule >= 1;
    this.statusItemsOn = this.statusItemsRule >= 1;
    this.statusProfitOn = this.statusProfitRule >= 1;
    this.magicGuardOn = this.magicGuardRule >= 1;
    this.blackSludgeOn = this.blackSludgeRule >= 1;
    this.quickFeetOn = this.quickFeetRule >= 1;
    this.midRunDamageOn = this.midRunDamageRule >= 1;
    this.championsOn = this.championsRule >= 1;
    this.itemTriggersOn = this.itemTriggerRule >= 1;
    // A paralysed Pokemon's lost share of its turns: one in eight under Champions, one in four
    // in the mainline games. Read by `actionScale` (the search's price) and `actionLost` (the
    // played game's roll), so the two can never disagree.
    this.parLoss = paralysisLoss(this.championsOn);
    // Nor does Commander (TOURNAMENT_COMMANDER): the Ability's name and Dondozo's are the rule.
    this.commanderOn = this.commanderRule >= 1;
    /**
     * WHETHER TO RECORD WHY A POKEMON'S HEALTH MOVED AT THE END OF A TURN.
     *
     * `endOfTurn` settles everything owed into one number and keeps none of the reasons, so a
     * reader was left to work them out again from the board afterwards -- and two of them leave
     * no mark on a board at all. A Gholdengo paying its Life Orb and a Sneasler killed by a
     * Rocky Helmet both read "was worn down" over an empty field, which is what a player
     * reported. See `chargeWhy`.
     *
     * OFF by default and on for one thing only, the played game, which settles one turn at a
     * time and shows every one of them. The search settles millions and reads none, so it pays
     * nothing for this.
     */
    this.explainResiduals = false;
    this.evaluation = evaluation;
    this.ev = evaluation.ev;
    this.known = known;
    this.suggestions = suggestions;
    this.format = this.ev.format === "Singles" ? "Singles" : "Doubles";
    this.bring = BRING[this.format];
    this.active = ACTIVE[this.format];
    this.turnCap = TURN_CAP[this.format];
    const tables = this.ev.engine.data?.analysisTables || {};
    this.protectMoves = new Set((tables._SIMPLE_PROTECT_V187 || ["protect", "detect"]).map(compact));
    this.redirectMoves = new Set((tables._V250_REDIRECTION_MOVES || ["follow me", "rage powder"]).map(compact).filter((k) => k !== "spotlight"));
    this.speedDropMoves = new Map(Object.entries(tables._V252_SPEED_DROP_MOVES || {}).map(([name, [, spread]]) => [compact(name), Boolean(spread)]));
    const s = this.ev.settings;
    // The board's own field starts empty (TOURNAMENT_FIELD); version 0 starts it on the shared
    // settings' weather and terrain, which a Pokémon's Ability then could not replace.
    this.fixedWeather = this.fieldRule >= 1 ? 0 : Math.max(0, WEATHERS.indexOf(s.weather));
    this.fixedTerrain = this.fieldRule >= 1 ? 0 : Math.max(0, TERRAINS.indexOf(s.terrain));
    this.monCache = new Map();
    this.ourCache = new Map();
    this.archetypeCache = new Map();
    this.moveInfoCache = new Map();
    this.resetCaches();
    const aliases = this.ev.engine.data?.usageAliases || {};
    this.usageStem = new Map(Object.entries(aliases).map(([stem, [species, form]]) => [`${compact(species)}|${compact(form)}`, stem]));
  }

  resetCaches() {
    this.gen = (this.gen || 0) + 1;
    this.nextId = 0;
    this.hits = new Map();
    // A charged attacker's Electric move is a DIFFERENT number for the same key, and the key is
    // already past the integer range a double holds exactly, so it gets a store of its own
    // rather than a wider key. See `moveHit`.
    this.chargedHits = new Map();
    // The same numbers with the defender's resistance berry already eaten
    // (TOURNAMENT_RBERRY). Two more stores rather than two more key factors, for the reason
    // `chargedHits` exists: the key is already past what a double holds exactly.
    this.spentBerryHits = new Map();
    this.chargedSpentBerryHits = new Map();
    // AND THE SAME NUMBERS BEHIND A SCREEN. A screen halves the damage, so it is a different
    // answer for the same key -- and the key cannot take another factor: `att.id` is a unit id
    // off `Solver.unitCache`, which grows all session, and the mixed radix already overflows
    // exact integer arithmetic somewhere around the 2,000th unit. So a screened hit gets its own
    // store, exactly as the Electric Boost and the eaten resistance berry do.
    //
    // Made on demand and indexed rather than named: a hit can meet four screen states (the
    // screen for its own category, an Aurora Veil, both, neither) across the four stores above,
    // and twelve named fields would be twelve names to keep in step. EVERY Tournament Test run
    // and every recorded suite has no screen at all, so they never leave the four above.
    this.screenedHits = [];
    this.best = new Map();
    this.bestSafe = new Map();
    this.bestNoLr = new Map();
    this.bestSafeNoLr = new Map();
    this.speeds = new Map();
    this.cells = new Map();
    this.calcs = 0;
  }

  /** The tournament teams in file order (team1, team2, ...), the first `limit` of them. */
  teams(limit) {
    return [...this.known.teams].sort((a, b) => teamNumber(a.name) - teamNumber(b.name)).slice(0, Math.max(1, limit));
  }

  // --- the Pokémon -----------------------------------------------------------------------

  /** A tournament member as a calculation mon: its own set, and the Stat Points usage pairs with its Nature. */
  opponentMon(member) {
    const key = [member.species, member.form, member.item, member.ability, member.nature, (member.moves || []).join("+")].join("|");
    const cached = this.monCache.get(key);
    if (cached) return this.prepare(cached);
    const usage = this.usageStem.get(`${compact(member.species)}|${compact(member.form)}`) || member.species;
    const spread = this.suggestions.spreadForNature(usage, member.nature || "") || this.suggestions.spreadForNature(member.species, member.nature || "");
    const mon = makeMon({
      pokemon_name: member.species,
      form_name: member.form || member.species,
      item: member.item || "",
      ability: member.ability || "",
      nature_name: member.nature || spread?.nature_name || "Serious",
      bonuses: [...(spread?.bonuses || [0, 0, 0, 0, 0, 0])],
      moves: (member.moves || []).slice(0, 4),
    });
    if (compact(mon.item) && this.ev.engine.isMegaStone(mon.item)) {
      const megaForm = this.ev.megaFormForItem(mon.pokemon_name, mon.item);
      if (megaForm && compact(megaForm) !== compact(mon.pokemon_name)) {
        mon.form_name = megaForm;
        mon.ability = this.ev.megaAbility(mon.pokemon_name, megaForm, mon.ability);
      }
    }
    mon.analysis_side = "threat";
    this.ev.applyStages(mon, this.ev.settings.threat_stages);
    const entry = {
      key, mon, species: member.species, form: mon.form_name, item: mon.item, display: `${compact(member.species)}|${compact(mon.form_name)}`,
      // The form and Ability it walks in with: a Mega Stone holder Mega-Evolves during the turn.
      baseForm: member.form || member.species, baseAbility: member.ability || "",
    };
    this.monCache.set(key, entry);
    return this.prepare(entry);
  }

  /** One of our slots as a unit (cached by its set, so the damage caches outlive a run). */
  ourUnit(set, index) {
    const mon = this.ev.teamMon(set, index);
    // The Ability on the set is part of the key: a Mega Stone overwrites it with the Mega's,
    // but the base one is what fires as it comes in.
    const baseForm = set.form || set.species;
    const baseAbility = set.ability || "";
    const key = ["team", mon.pokemon_name, mon.form_name, mon.item, mon.ability, baseForm, baseAbility, mon.nature_name, (mon.bonuses || []).join(","), (mon.moves || []).join("+")].join("|");
    let unit = this.ourCache.get(key);
    if (!unit) {
      unit = { key, mon, species: set.species, form: mon.form_name, item: set.item || "", display: `${compact(set.species)}|${compact(mon.form_name)}`, baseForm, baseAbility };
      this.ourCache.set(key, unit);
    }
    return this.prepare(unit);
  }

  /**
   * The mon a Mega Stone holder comes in as, before it Mega-Evolves during the turn:
   * its base form and the base form's Ability. null when it is not a Mega Stone holder.
   */
  baseFormMon(unit) {
    const mon = unit.mon;
    if (!compact(mon.item) || !this.ev.engine.isMegaStone(mon.item)) return null;
    // A set usually names the base form and its Ability, and the stone turns both into the
    // Mega's. Some already name the Mega form, and then the base form is the species itself
    // and the Ability on the set is the Mega's, so the species' own first Ability stands in.
    const named = String(unit.baseForm || "").trim();
    const ownForm = named && compact(named) !== compact(mon.form_name);
    const form = ownForm ? named : mon.pokemon_name;
    if (compact(form) === compact(mon.form_name)) return null;
    let ability = ownForm ? String(unit.baseAbility || "").trim() : "";
    if (!ability) {
      const data = this.ev.engine.pokemon(mon.pokemon_name, form) || {};
      ability = (data.abilities || []).map((a) => String(a || "").trim()).find(Boolean) || mon.ability;
    }
    // Without the stone the engine leaves the form alone, so this reads the base form's stats.
    return { ...mon, bonuses: [...(mon.bonuses || [])], form_name: form, ability, item: "" };
  }

  /** What one move does in the model (cached by name). */
  /**
   * Is this Ability's holder immune to a status?
   *
   * UNCONDITIONAL entries only. Leaf Guard works in sun and Flower Veil protects Grass allies;
   * both depend on the board, and claiming either unconditionally would be a worse answer than
   * leaving it out -- a Pokemon that cannot be burned when it can be is a Pokemon the model will
   * never try to burn.
   */
  abilityImmunity(ability, status) {
    const list = this.abilityEffects?.[ability];
    if (!list) return false;
    for (const fx of list) {
      if (fx.op !== "status_immunity" || fx.condition || fx.scope) continue;
      const statuses = (fx.statuses || []).map((entry) => String(entry).toLowerCase());
      if (statuses.includes("all") || statuses.includes(status)) return true;
    }
    return false;
  }

  /**
   * What the first hit costs this Ability's holder instead of the damage, as a share of its
   * maximum, or 0. Disguise is the only one: `{op: "first_damage_shield", hp_cost_fraction: 0.125}`.
   */
  damageShieldOf(ability) {
    const list = this.abilityEffects?.[ability];
    if (!list) return 0;
    for (const fx of list) {
      if (fx.op === "first_damage_shield") return Math.max(0, Number(fx.hp_cost_fraction) || 0);
    }
    return 0;
  }

  /** One op off an Ability's registry row, or null. */
  abilityOp(ability, op) {
    const list = this.abilityEffects?.[ability];
    if (!list) return null;
    return list.find((fx) => fx.op === op) || null;
  }

  /**
   * The status this Ability gives whoever touches its holder: Flame Body, Static, Poison
   * Point, Cute Charm's cousins. `chance` is a PERCENTAGE in the registry and a share here,
   * because a condition in this engine is a probability (see `applyStatus`).
   */
  contactStatusOf(ability) {
    const fx = this.abilityOp(ability, "on_hit_status_attacker");
    if (!fx || String(fx.trigger || "contact") !== "contact") return null;
    return { status: String(fx.status || ""), chance: Math.max(0, Math.min(1, (Number(fx.chance) || 0) / 100)) };
  }

  /** The mirror: the status its holder gives what IT touches (Poison Touch). */
  touchStatusOf(ability) {
    const fx = this.abilityOp(ability, "on_contact_status_target");
    if (!fx) return null;
    return { status: String(fx.status || ""), chance: Math.max(0, Math.min(1, (Number(fx.chance) || 0) / 100)) };
  }

  /** How much this Ability multiplies its holder's accuracy by (Compound Eyes). */
  accuracyBoostOf(ability) {
    const fx = this.abilityOp(ability, "accuracy_multiplier");
    return fx ? Math.max(0, Number(fx.multiplier) || 1) : 1;
  }

  /**
   * The stats this Ability will not let anyone lower (Big Pecks, Keen Eye, Illuminate).
   * Named in the engine's own spelling, so `shiftStages` can compare without translating.
   */
  dropProofOf(ability) {
    const fx = this.abilityOp(ability, "stat_drop_immunity");
    if (!fx) return null;
    const fields = new Set();
    for (const raw of fx.stats || []) {
      const stat = String(raw || "").toLowerCase();
      const field = stat === "attack" ? "atk"
        : stat === "special_attack" || stat === "sp_attack" || stat === "spatk" ? "spa"
          : stat === "defense" ? "def"
            : stat === "special_defense" || stat === "sp_defense" || stat === "spdef" ? "spd"
              : stat === "speed" ? "spe" : "";
      if (field) fields.add(field);
    }
    return fields.size ? fields : null;
  }

  /** Whether this Ability takes the item off whoever touches its holder (Pickpocket). */
  pickpocketsOf(ability) {
    return Boolean(this.abilityOp(ability, "steal_attacker_item_on_contact"));
  }

  /** Whether this Ability takes the item off whatever its holder damages (Magician). */
  magicianOf(ability) {
    return Boolean(this.abilityOp(ability, "steal_item_on_damage"));
  }

  /** The Ability this one puts on whoever touches its holder (Mummy). */
  contactAbilityOf(ability) {
    const fx = this.abilityOp(ability, "contact_set_attacker_ability");
    return fx ? String(fx.ability || "") : null;
  }

  /** The stat this Ability drops on whoever touches its holder (Gooey). */
  contactStageOf(ability) {
    const fx = this.abilityOp(ability, "on_hit_stage_attacker");
    if (!fx || String(fx.trigger || "contact") !== "contact") return null;
    return { stat: String(fx.stat || ""), amount: Number(fx.amount) || 0,
      chance: Math.max(0, Math.min(1, (Number(fx.chance) ?? 100) / 100)) };
  }

  /** The conditions this Ability sends back to whoever inflicted them (Synchronize). */
  reflectsStatus(ability) {
    const fx = this.abilityOp(ability, "reflect_major_status");
    if (!fx) return null;
    return new Set((fx.statuses || []).map((s) => String(s).toLowerCase()));
  }

  /** The statuses this Ability may inflict THROUGH a type immunity (Corrosion). */
  bypassesTypeImmunity(ability) {
    const fx = this.abilityOp(ability, "bypass_status_type_immunity");
    if (!fx) return null;
    const list = Array.isArray(fx.status) ? fx.status : [fx.status];
    return new Set(list.filter(Boolean).map((s) => String(s).toLowerCase()));
  }

  /**
   * Whether this Ability raises the priority of its holder's Flying moves at full HP.
   *
   * The registry row is prose (`priority_modifier` with a `description` and no numbers), so
   * the RULE is here and only the membership is data: an Ability that does not carry the op
   * is not Gale Wings however it is spelled.
   */
  galeWingsOf(ability) {
    return ability === "galewings" && Boolean(this.abilityOp(ability, "priority_modifier"));
  }

  /** The move this Ability shuts off on whoever damaged its holder (Cursed Body). */
  disableOnDamageOf(ability) {
    const fx = this.abilityOp(ability, "on_damage_disable_attacker");
    if (!fx) return null;
    return {
      chance: Math.max(0, Math.min(1, (Number(fx.chance) ?? 0) / 100)),
      turns: Math.max(1, Math.trunc(Number(fx.turns) || 1)),
    };
  }

  /** Whether this Ability cures its holder's condition as it leaves the field (Natural Cure). */
  curesOnSwitchOut(ability) {
    return Boolean(this.abilityOp(ability, "switch_out_cure"));
  }

  /** Whose stat stages this Ability clears when it arrives (Curious Medicine). */
  entryClearsStages(ability) {
    const fx = this.abilityOp(ability, "entry_clear_stages");
    return fx ? String(fx.target || "allies") : null;
  }

  /** Whether arriving sweeps the screens off both sides (Screen Cleaner). */
  entryClearsScreens(ability) {
    return Boolean(this.abilityOp(ability, "entry_screen_cleaner"));
  }

  /**
   * V573: the stage an Ability raises on its OWN holder as it arrives -- Mega Tatsugiri's new
   * Ability, +1 Sp. Atk on entry. `entry_stage` was already on WEB_ABILITY_OPS with no reader on
   * this page (Intimidate is applied by name, `intimidateFrom`), so only the "self" form is read
   * here: Supersweet Syrup's foe-side evasion drop keeps doing exactly what it did before.
   */
  entrySelfStageOf(ability) {
    const fx = this.abilityOp(ability, "entry_stage");
    if (!fx || !["self", "user"].includes(String(fx.target || ""))) return null;
    const field = { attack: "atk", defense: "def", sp_attack: "spa", sp_defense: "spd", speed: "spe" }[String(fx.stat || "")];
    const by = Math.trunc(Number(fx.amount) || 0);
    return field && by ? { field, by } : null;
  }

  /** Apply `entrySelfStageOf` to the Pokemon that just arrived or just Mega-Evolved. */
  raiseOnEntry(m, events) {
    const boost = m.k.entrySelfStage;
    if (!this.abilityOpsOn || !boost || !alive(m)) return;
    const before = Number(m[boost.field]) || 0;
    m[boost.field] = clampStage(before + boost.by);
    if (m[boost.field] === before) return;
    const moved = [{ stat: boost.field, by: m[boost.field] - before, to: m[boost.field] }];
    events?.push({ s: m.s, kind: "entryboost", actor: m.u, stages: [{ s: m.s, tag: m.tag, moved }] });
  }

  /** How much this Ability raises one random stat and lowers another by, at end of turn (Moody). */
  moodyOf(ability) {
    const fx = this.abilityOp(ability, "end_turn_random_stages");
    if (!fx) return null;
    return { raise: Number(fx.raise) || 0, lower: Number(fx.lower) || 0 };
  }

  /** The hazard this Ability lays on whoever hit its holder with a physical move (Toxic Debris). */
  hazardOnDamageOf(ability) {
    const fx = this.abilityOp(ability, "on_physical_damage_hazard");
    if (!fx) return null;
    return { hazard: String(fx.hazard || ""), max: Math.max(1, Math.trunc(Number(fx.max_layers) || 1)) };
  }

  /** The two forms this Ability flips between, and the move that flips it back (Stance Change). */
  stanceChangeOf(ability) {
    const fx = this.abilityOp(ability, "move_form_change");
    if (!fx) return null;
    return {
      attackForm: String(fx.attack_form || ""),
      shieldForm: String(fx.shield_form || ""),
      shieldMove: compact(String(fx.shield_move || "")),
    };
  }

  /**
   * The same Pokemon in another of its own forms.
   *
   * The registry names the form in one word -- "Blade", "Shield" -- and the species data
   * spells it out ("Aegislash Blade Forme"), so the word is matched against the forms this
   * species actually has. Built the way `baseFormUnit` builds a Mega holder's base form, and
   * cached on the unit for the same reason: `prepare` is not free and this is asked every turn.
   */
  stanceUnit(unit, word) {
    const wanted = compact(word);
    if (!wanted) return null;
    const cacheKey = `_stance_${wanted}`;
    if (unit[cacheKey] === undefined) {
      // `speciesByName` is the engine's own index, keyed the way `compact` keys a name.
      const entry = this.ev.engine.speciesByName?.get(compact(unit.species));
      const named = ((entry && entry.forms) || [])
        .map((f) => String(f.form || ""))
        .find((name) => compact(name).includes(wanted));
      if (!named || compact(named) === compact(unit.mon.form_name)) {
        unit[cacheKey] = null;
      } else {
        const mon = { ...unit.mon, bonuses: [...(unit.mon.bonuses || [])], form_name: named };
        unit[cacheKey] = {
          key: `${unit.key}|${wanted}`, mon, species: unit.species, form: named,
          item: unit.item || "", display: `${compact(unit.species)}|${compact(named)}`,
          baseForm: unit.baseForm, baseAbility: unit.baseAbility, side: unit.side,
          faintedAllies: unit.faintedAllies, timesHit: unit.timesHit,
        };
      }
    }
    return unit[cacheKey] ? this.prepare(unit[cacheKey]) : null;
  }

  /**
   * The same Pokemon with a different Ability.
   *
   * `stanceUnit` for a FORM; this is the same trick for an Ability, and it is what Skill Swap,
   * Entrainment, Role Play and Mummy need: the kit -- every proof, every multiplier, every
   * flag this engine reads -- is computed from the Ability when the unit is built, so there is
   * no way to change one without building the unit again. Cached on the unit, because a turn
   * can ask for the same swap twice and `prepare` is not free.
   */
  abilityUnit(unit, abilityName) {
    const wanted = String(abilityName || "").trim();
    if (!wanted || compact(wanted) === compact(unit.mon.ability)) return null;
    const cacheKey = `_ability_${compact(wanted)}`;
    if (unit[cacheKey] === undefined) {
      const mon = { ...unit.mon, bonuses: [...(unit.mon.bonuses || [])], ability: wanted };
      unit[cacheKey] = {
        key: `${unit.key}|ab:${compact(wanted)}`, mon, species: unit.species, form: unit.form,
        item: unit.item || "", display: unit.display,
        baseForm: unit.baseForm, baseAbility: unit.baseAbility, side: unit.side,
        faintedAllies: unit.faintedAllies, timesHit: unit.timesHit,
      };
    }
    return unit[cacheKey] ? this.prepare(unit[cacheKey]) : null;
  }

  /**
   * The same Pokemon holding something else, or nothing.
   *
   * `abilityUnit` for an Ability; this is the same trick for the ITEM, and Knock Off, Trick,
   * Thief and Covet all need it: a Focus Sash, a Sitrus, a Leppa, a resistance berry, a
   * weather rock and Heavy-Duty Boots are all read off the kit, so taking an item away means
   * building the unit again.
   */
  itemUnit(unit, itemName) {
    const wanted = String(itemName || "");
    if (compact(wanted) === compact(unit.mon.item || "")) return null;
    const cacheKey = `_item_${compact(wanted) || "none"}`;
    if (unit[cacheKey] === undefined) {
      const mon = { ...unit.mon, bonuses: [...(unit.mon.bonuses || [])], item: wanted };
      unit[cacheKey] = {
        key: `${unit.key}|it:${compact(wanted) || "none"}`, mon, species: unit.species,
        form: unit.form, item: wanted, display: unit.display,
        baseForm: unit.baseForm, baseAbility: unit.baseAbility, side: unit.side,
        faintedAllies: unit.faintedAllies, timesHit: unit.timesHit,
      };
    }
    return unit[cacheKey] ? this.prepare(unit[cacheKey]) : null;
  }

  /**
   * Put a different item on a Pokemon that is standing, and reseat the flags that came off
   * the old one. Returns what it was holding.
   *
   * The flags matter as much as the kit: `fresh` copies `sash`, `berry`, `oran`, `cure`,
   * `leppa` and `rberry` onto the live Pokemon when it is built, so a unit swapped underneath
   * them would leave a Focus Sash that is no longer held still saving its holder.
   */
  setItem(m, itemName) {
    if (!this.abilityOpsOn || !m || m.out) return null;
    const next = this.itemUnit(m.u, itemName);
    if (!next) return null;
    const had = m.u.mon.item || "";
    m.u = next;
    m.k = next.kit;
    m.sash = next.kit.sash;
    m.berry = next.kit.sitrus;
    m.oran = next.kit.oran > 0;
    m.cure = next.kit.cures ? 1 : 0;
    m.leppa = Boolean(next.kit.leppa);
    m.rberry = Boolean(next.kit.rberry);
    return had;
  }

  // ---- ITEM_TRIGGERS: held items that fire, and Unburden (item-triggers.js) -------------------

  /**
   * A held item has just been used up. It is gone for the battle (`itemGone`), and an Unburden
   * holder is twice as fast for the rest of this stay (`speed`).
   *
   * `event` is the step the log says it with, pushed with the seat on it: `setItem` rebuilds the
   * unit, so an event that named the Pokemon only by its unit would name one nothing stands on.
   * Left out where another line already says it -- a Sitrus Berry's healing has its own reason.
   */
  itemSpent(m, events = null, event = null) {
    if (!this.itemTriggersOn || !m || m.out) return;
    m.itemGone = true;
    // AND OFF THE POKEMON (CHAMPIONS_RULES). A used Focus Sash or Sitrus Berry stayed on the
    // unit, so a Knock Off still hit it half as hard again and an Acrobatics was not doubled.
    // The event below names the item it still had, read before the unit is rebuilt.
    if (this.championsOn && m.u?.mon?.item) {
      const had = m.u.mon.item;
      this.setItem(m, "");
      if (event && !event.item) event = { ...event, item: had };
    }
    if (compact(m.u?.mon?.ability || "") === "unburden") m.unburden = true;
    if (event && events) events.push({ s: m.s, tag: m.tag, actor: m.u, kind: "item", ...event });
  }

  /**
   * TERRAIN SEEDS: every grounded holder on the field whose seed matches the terrain now up eats
   * it -- one stage up, the item gone, and Unburden's Speed earned with it. Called wherever a
   * terrain can appear (an entry Ability, a Mega's, a move) and from `enter`, which asks the
   * whole field and so also covers a holder arriving into a terrain that was already up.
   *
   * The stage goes on the BOARD and the seed comes off the unit (`setItem`), so the calculator's
   * own seed term (`engine.js terrainSeedMon`, which adds the stage whenever holder and terrain
   * meet) has no seed left to add it from: counted once, and still there when the terrain ends.
   */
  seedsFire(active, board, events = null) {
    if (!this.itemTriggersOn || !this.abilityOpsOn || !board || !(board.t > 0)) return;
    const terrain = TERRAINS[board.t];
    for (const row of active || []) {
      for (const m of row || []) {
        if (!alive(m) || m.hidden || m.commanding) continue;
        const seed = TERRAIN_SEED_STAGE[compact(m.u?.mon?.item || "")];
        if (!seed || seed.terrain !== terrain || !this.grounded(m)) continue;
        const item = m.u.mon.item;
        const before = m[seed.stat] || 0;
        m[seed.stat] = clampStage(before + 1);
        if (this.setItem(m, "") === null) continue;
        const moved = m[seed.stat] !== before ? [{ stat: seed.stat, by: m[seed.stat] - before, to: m[seed.stat] }] : [];
        this.itemSpent(m, events, { what: "seed", item, stat: seed.stat, stages: moved.length ? [{ s: m.s, tag: m.tag, moved }] : [] });
      }
    }
  }

  /**
   * WHITE HERB after a drop the OTHER side caused (Intimidate, Icy Wind, Snarl, Parting Shot):
   * every stage below zero goes back to zero and the herb is gone. `lowerStats` and
   * `intimidateFrom` call this the moment the drop lands; the sentence waits in `herbSaid` for
   * the caller to push it AFTER the drop's own line, so the log reads the way the game does --
   * the stat fell, and then the herb put it back.
   */
  herbRestores(m) {
    if (!this.itemTriggersOn || !alive(m) || m.whiteHerbUsed) return false;
    if (compact(m.u?.mon?.item || "") !== "whiteherb") return false;
    const moved = [];
    for (const field of HERB_RESTORES) {
      if ((m[field] || 0) >= 0) continue;
      moved.push({ stat: field, by: -m[field], to: 0 });
      m[field] = 0;
    }
    if (!moved.length) return false;
    m.whiteHerbUsed = true;
    const item = m.u.mon.item;
    this.setItem(m, "");
    this.itemSpent(m);
    m.herbSaid = { what: "herb", item, stages: [{ s: m.s, tag: m.tag, moved }] };
    return true;
  }

  /** The herb sentences `herbRestores` left waiting, said now and cleared either way. */
  sayHerbs(list, events = null) {
    for (const m of list || []) {
      if (!m || !m.herbSaid) continue;
      const said = m.herbSaid;
      m.herbSaid = null;
      if (events) events.push({ s: m.s, tag: m.tag, actor: m.u, kind: "item", ...said });
    }
  }

  /**
   * The same Pokemon as a different type (Magic Powder, Soak).
   *
   * `types_override` rides on the MON, because that object is what the damage engine is
   * handed and the species record it would otherwise read knows nothing about a move used
   * two turns ago. The kit's own `types` is rebuilt with it, so the hazards and everything
   * else that asks the kit agree with the damage calculation.
   */
  typedUnit(unit, types) {
    const wanted = (types || []).map((x) => String(x)).filter(Boolean);
    if (!wanted.length) return null;
    const cacheKey = `_types_${wanted.join('/').toLowerCase()}`;
    if (unit[cacheKey] === undefined) {
      const mon = { ...unit.mon, bonuses: [...(unit.mon.bonuses || [])], types_override: wanted };
      unit[cacheKey] = {
        key: `${unit.key}|ty:${wanted.join('/')}`, mon, species: unit.species, form: unit.form,
        item: unit.item || "", display: unit.display,
        baseForm: unit.baseForm, baseAbility: unit.baseAbility, side: unit.side,
        faintedAllies: unit.faintedAllies, timesHit: unit.timesHit,
      };
    }
    return unit[cacheKey] ? this.prepare(unit[cacheKey]) : null;
  }

  /**
   * THE SAME POKEMON AS A STATUSED ONE (V577), for the damage engine's benefit.
   *
   * `calc` builds its attacker out of `att.mon` and never writes a condition onto it; only the
   * DEFENDER's condition is live (`defCond` in the cache key, `defender.status` in `calc`). So a
   * status landed mid-run could not reach Guts, Facade, Toxic Boost, Flare Boost or the burn's
   * own halving of a physical attack -- measured, a mid-run poison left Zangoose's Facade at
   * exactly 1.000x while the same poison on the board made it 3.968x.
   *
   * A TWIN AND NOT A CACHE FACTOR. `moveHit`'s key is "already past the integer range a double
   * holds exactly", as its own comment says, so another factor of six is not available. A twin
   * goes through `prepare`, which gives it an `id` of its own -- and the id is already in the
   * key, so the statused Pokemon simply gets its own cache slot and no existing key moves at
   * all. Exactly what `itemUnit` does for an item and `typedUnit` for a type, cached on the base
   * unit the same way so one twin is built per Pokemon per status for a whole run.
   *
   * The kit does not depend on a condition, so the twin's rebuilt kit is the same kit; it is
   * still read off `next.kit` by the caller, as `setItem` and `setAbility` do, so the row and
   * its unit can never fall out of step.
   */
  statusUnit(unit, status) {
    const wanted = String(status || "").trim();
    if (!wanted || !unit) return null;
    if (String(unit.mon?.status || "").trim() === wanted) return null;
    const cacheKey = `_status_${wanted.toLowerCase().replace(/[^a-z0-9]+/g, "")}`;
    if (unit[cacheKey] === undefined) {
      const mon = { ...unit.mon, bonuses: [...(unit.mon.bonuses || [])], status: wanted };
      unit[cacheKey] = {
        key: `${unit.key}|st:${wanted}`, mon, species: unit.species,
        form: unit.form, item: unit.item || "", display: unit.display,
        baseForm: unit.baseForm, baseAbility: unit.baseAbility, side: unit.side,
        faintedAllies: unit.faintedAllies, timesHit: unit.timesHit,
      };
    }
    return unit[cacheKey] ? this.prepare(unit[cacheKey]) : null;
  }

  /**
   * Does the status an ORB inflicts land on this holder? (V577)
   *
   * Asked of `ORB_IMMUNITY` and the registry, and NOT of the `burnProof` / `poisonProof` kit
   * flags, because those are built from `BURN_PROOF` and `POISON_PROOF` -- and those two lists
   * contain `guts` and `poisonheal`, which are not immunities but the two Abilities orbs exist
   * to feed. A Flame Orb Conkeldurr and a Toxic Orb Breloom are the two most-played orb sets
   * there are and both flags refuse them. (That those flags refuse a MOVE's burn on a Guts
   * holder is a defect of its own, named in `rollout-status-items.js` and left alone here: it
   * moves published numbers and changes what Will-O-Wisp does across the site.)
   */
  orbStatusLands(m, slot) {
    const spec = ORB_IMMUNITY[slot];
    if (!spec) return false;
    const types = m?.k?.types || m?.u?.kit?.types || [];
    if (spec.types.some((type) => types.includes(type))) return false;
    const ability = compact(m?.u?.mon?.ability || "");
    if (spec.ability.has(ability)) return false;
    return !this.abilityImmunity(ability, spec.kind);
  }

  /**
   * THE ORB STATUSES ITS OWN HOLDER (V577), called at the end of a turn beside Leftovers.
   *
   * The game's timing: the end of the turn the orb is first held, so turn one is clean and turn
   * two onwards is not. Nothing is written over a condition that is already there -- the same
   * precedence `status-items.js`'s `statusFor` uses and the Companion's rollout has always had.
   *
   * ALL FOUR WRITES OR NONE, which is the lesson `Solver.buildState` paid for:
   *
   *   * `st[slot] = 1` -- the probability slot, which `statusFree`, `Solver.drag`, `actionScale`
   *     and `cure_status` are the only readers of;
   *   * the legacy boolean -- what the board's OWN per-turn path pays (`Solver.residual` chips
   *     `m.psn` and `m.tox`, this method pays `m.burn`);
   *   * `bakedStatus = slot` -- which stands the per-turn readers of the slot down, so the
   *     condition is paid ONCE. Writing the slot without it is how a burn came to take an eighth
   *     a turn instead of a sixteenth and `statusFree` went negative;
   *   * and the STATUS TWIN, so the damage engine is told. Without it the condition could only
   *     subtract.
   *
   * Returns the slot it pinned, or "".
   */
  inflictItemStatus(m) {
    if (!this.statusItemsOn || !m || m.out || !alive(m)) return "";
    const seat = ROLLOUT_ITEM_STATUS[rolloutItemKey(m.u?.mon?.item)];
    if (!seat || !seat.slot) return "";
    // Already carrying something: an orb inflicts nothing on a Pokemon that is already
    // statused, and `statusFree` is the engine's own answer to "is the slot open".
    if (this.statusFree(m) <= 0 || m.bakedStatus) return "";
    if (!this.orbStatusLands(m, seat.slot)) return "";
    const next = this.statusUnit(m.u, seat.status);
    if (!next) return "";
    m.u = next;
    m.k = next.kit;
    m.st[seat.slot] = 1;
    if (seat.flag) m[seat.flag] = true;
    m.bakedStatus = seat.slot;
    // A bad poison that has just landed has been on for no turns. `Solver.residual` counts it
    // from here exactly as it counts a board's -- which starts at 1 and takes two sixteenths on
    // its first charged turn. That one-sixteenth head start is the engine's own convention for
    // every bad poison it has ever carried, not this rule's choice, and the Companion's rollout
    // has a half-turn of its own in the other direction (`max(1, counter)` gives two turns at a
    // sixteenth). Both are pre-existing and neither is V577's to move.
    if (seat.slot === "tox") m.toxTurns = 0;
    // THE LANDING TURN IS FREE. Only for the two slots the Solver pays, because the burn is
    // settled above this call and placement already spares it.
    if (seat.slot === "tox" || seat.slot === "psn") m.orbFresh = true;
    return seat.slot;
  }

  /** Put a different Ability on a Pokemon that is standing. Returns what it had. */
  setAbility(m, abilityName) {
    if (!this.abilityOpsOn || !m || m.out) return null;
    const next = this.abilityUnit(m.u, abilityName);
    if (!next) return null;
    const had = m.u.mon.ability;
    m.u = next;
    m.k = next.kit;
    return had;
  }

  /** The form this Ability leaves the field in, for good (Zero to Hero). */
  switchOutFormOf(ability) {
    const fx = this.abilityOp(ability, "switch_out_form");
    return fx ? String(fx.form || "") : null;
  }

  /** Whether this Ability stops the other side eating its berries (Unnerve). */
  unnervesOf(ability) {
    return Boolean(this.abilityOp(ability, "unnerve"));
  }

  /** What a contact move costs its user against this Ability, as a share of the attacker's HP. */
  contactAnswerOf(ability) {
    const list = this.abilityEffects?.[ability];
    if (list) {
      for (const fx of list) {
        if (fx.op === "on_contact_damage_attacker") return Math.max(0, Number(fx.fraction) || 0);
      }
    }
    return CONTACT_ANSWER.get(ability) || 0;
  }

  /**
   * The compiled effects of one move, or null. Keyed the way the registry is keyed.
   *
   * The registry is phrase-matched from the game's own move text, so it was audited rather than
   * trusted before any of it was wired in: all 151 probabilistic effects carry a chance that
   * appears as a percentage in that same text, and all 185 stat changes agree with it on which
   * side they point at and which way they go.
   */
  effectsOf(name) {
    return this.moveEffects?.[compact(name)] || null;
  }

  moveInfo(name) {
    let info = this.moveInfoCache.get(name);
    if (info) return info;
    const meta = this.ev.meta(name);
    const k = compact(name);
    const type = String(meta.type || "");
    const category = String(meta.category || "").toLowerCase();
    const listed = this.ev.movePriority(name);
    const priority = PRIORITY_FIX[k] ?? listed;
    const solar = k === "solarbeam" || k === "solarblade";
    // The compiled effects, and the two things read straight off the move rather than out of them.
    // `contact` decides whether Rough Skin answers; `counter` is the three moves priced from the
    // damage their user took, which have to miss the damage cache because that changes within a turn.
    // THE TEN MOVES A PLAYED GAME COULD NOT USE (CHAMPIONS_RULES): Haze, Yawn, Perish Song, Ally
    // Switch, Quash, Instruct, Disable, Substitute and After You run the ops `champions-moves.js`
    // writes for them, in place of the registry's (nothing, or Yawn's unrunnable `volatile`).
    const own = this.championsOn ? CHAMPIONS_MOVE_OPS[k] : null;
    const fx = own ? own.map((op) => ({ ...op })) : this.effectsOf(name);
    const flags = new Set((meta.flags || []).map((flag) => String(flag).toLowerCase().replace(/[^a-z0-9]+/g, "")));
    const contact = flags.has("contact");
    const counter = String(meta.special || "").toLowerCase() === "counter_damage";
    // A MOVE THAT KNOCKS OUT ITS OWN USER (CHAMPIONS_RULES): "always" for Explosion, Self-Destruct
    // and Misty Explosion, "ifHit" for Memento. The three attacks hit every Pokemon next to their
    // user, the partner included -- the move table lists them as single-target, which they are
    // not in any game. They stay OUT of `attack`, so the planner never throws its user away;
    // `Solver.slotCandidates` offers them, to the player and to the search's first turn.
    const selfKo = !this.championsOn ? "" : SELF_KO_ATTACKS.has(k) ? "always" : SELF_KO_IF_HIT.has(k) ? "ifHit" : "";
    const spread = (Boolean(meta.spread) || selfKo === "always") && this.format === "Doubles";
    const damaging = this.ev.damagingMove(name) && !NOT_ATTACKS.has(k);
    // A named variable-power attack (TOURNAMENT_VAR_POWER): the move table lists 0 power because the
    // power comes off the board, so `damagingMove` says no and the move was not an attack at all.
    // `damaging` itself is left alone on purpose -- it is a different question (it gates the stat-drop
    // and Speed-drop bookkeeping) and none of the named set is one of those moves.
    const varPower = this.varPowerRule >= 1 && !damaging && VAR_POWER_MOVES.has(k)
      && (category === "physical" || category === "special");
    info = {
      name, key: k, type, priority, listed, solar, spread,
      // The move's own PP (TOURNAMENT_PP). It has always been on the move record and this
      // dropped it, so nothing downstream could count uses.
      pp: Math.max(0, Math.trunc(Number(meta.pp) || 0)),
      // "allAdjacent" (Earthquake, Surf, Discharge, Bulldoze...) hits the user's partner too.
      allyHit: spread && (meta.target === "allAdjacent" || selfKo === "always"),
      selfKo,
      // How many times it strikes, for a Substitute that breaks part-way through (CHAMPIONS_RULES):
      // a fixed count, or the 2-5 range `hitsOf` reads the way the damage engine's `hitCount` does.
      hits: Math.max(0, Math.trunc(Number(meta.hits) || 0)),
      hitRange: Array.isArray(meta.hit_range) && meta.hit_range.length >= 2 ? meta.hit_range.map(Number) : null,
      physical: category === "physical",
      special: category === "special",
      attack: (damaging || varPower) && !FIRST_TURN_ONLY.has(k) && !this.ev.selfDestructs(name) && !this.ev.excludedMoves.has(name.toLowerCase()),
      damaging,
      varPower,
      drop: STAT_DROPS[k] || null,
      sound: (meta.flags || []).map((f) => String(f).toLowerCase()).includes("sound"),
      weather: type === "Fire" || type === "Water" || WEATHER_MOVES.has(k),
      terrain: TERRAIN_TYPES.has(type) || TERRAIN_MOVES.has(k) || priority > 0,
      cooldown: solar ? null : this.ev.hasCooldown(name, {}),
      // Its base power IS its user's remaining HP share (TOURNAMENT_FALLOFF).
      hpPower: HP_POWER_MOVES.has(k),
      // The compiled registry's own answer for this move (TOURNAMENT_EFFECTS), plus the two
      // things read off the move itself rather than out of its effects.
      fx, contact, counter,
      // The op that makes this move take two turns, or null. Read here so the lookup is cached
      // with the rest of the move; whether the delay actually APPLIES depends on the board's
      // weather and the user's item, so that is decided per action in `chargeDelay`.
      charge: Array.isArray(fx) ? fx.find((op) => CHARGE_OPS.has(String(op?.op || ""))) || null : null,
      // "can hit a target using a move such as Protect" (Feint, Phantom Force, Tearful Look) and
      // "Cannot be redirected" (Snipe Shot). `bypass_protect` was shipped to the browser and read
      // by nothing at all; `ignore_redirection` had no op on a move anywhere until now.
      bypassProtect: Array.isArray(fx) ? fx.some((op) => String(op?.op || "") === "bypass_protect") : false,
      ignoreRedirect: Array.isArray(fx) ? fx.some((op) => String(op?.op || "") === "ignore_redirection") : false,
      // Dragon Darts: "If there are 2 opposing Pokemon each of them is attacked once." The two
      // darts were already fired -- the move table carries `hits: 2` and the damage engine
      // multiplies by it -- but both landed on one foe. This says to share them out instead.
      splitHits: Array.isArray(fx) ? fx.some((op) => String(op?.op || "") === "split_hits_across_targets") : false,
    };
    this.moveInfoCache.set(name, info);
    return info;
  }

  /** Gives a unit its id, its moves' info and its turn-1 kit (once per cache generation). */
  prepare(unit) {
    if (unit.gen === this.gen) return unit;
    unit.gen = this.gen;
    unit.id = ++this.nextId;
    if (unit.kit) return unit;
    const mon = unit.mon;
    const engine = this.ev.engine;
    const data = engine.pokemon(mon.pokemon_name, mon.form_name) || {};
    // `types_override` first: Magic Powder and Soak rewrite what a Pokemon is, and the
    // species record cannot know that. The kit has to agree with the damage engine, which
    // reads the same field off the mon.
    const types = (mon.types_override?.length ? mon.types_override : data.types) || [];
    const ability = compact(mon.ability);
    const item = compact(mon.item);
    unit.moves = (mon.moves || []).map((move) => this.moveInfo(move));
    unit.attacks = unit.moves.map((info, slot) => (info.attack ? slot : -1)).filter((slot) => slot >= 0);
    // The attacks that leave the partner alone, and whether any does not.
    unit.safeAttacks = unit.attacks.filter((slot) => !unit.moves[slot].allyHit);
    unit.allyHits = unit.safeAttacks.length < unit.attacks.length;
    // LAST RESORT (TOURNAMENT_LAST_RESORT): its slot, the bits of every OTHER move it waits for,
    // and the two attack lists without it, for `strike` while it is not yet ready. `lrReach`
    // is the static answer for a caller with no Pokemon state to ask -- reachable when it has
    // at most one other move, which is how the move is run.
    unit.lastResortSlot = unit.moves.findIndex((info) => info?.key === "lastresort");
    unit.lrOthers = 0;
    if (unit.lastResortSlot >= 0) {
      unit.moves.forEach((info, slot) => { if (info?.name && slot !== unit.lastResortSlot) unit.lrOthers |= 1 << slot; });
      unit.attacksNoLr = unit.attacks.filter((slot) => slot !== unit.lastResortSlot);
      unit.safeAttacksNoLr = unit.safeAttacks.filter((slot) => slot !== unit.lastResortSlot);
    }
    unit.lrReach = unit.lastResortSlot < 0 || bitCount(unit.lrOthers) <= 1;
    // Whether ANY of its attacks reads its own HP, so `strike`'s cache key only widens for the
    // units that need it (TOURNAMENT_FALLOFF).
    unit.readsOwnHp = unit.attacks.some((slot) => unit.moves[slot].hpPower);
    unit.grounded = engine.isGrounded(mon, data, null);
    unit.moldBreaker = MOLD_BREAKERS.has(ability);
    unit.grass = types.includes("Grass");
    unit.weatherSense = types.includes("Rock") || types.includes("Ice") || WEATHER_ABILITIES.test(ability);
    // A terrain seed holder's defence depends on the board's terrain too, so the damage
    // cache must key on it; without this the calc made on a terrainless board is reused.
    unit.terrainSense = TERRAIN_ABILITIES.test(ability) || Boolean(TERRAIN_SEEDS[item]);
    const keys = unit.moves.map((info) => info.key);
    const field = compact(this.ev.fieldAbility(mon));
    const s = this.ev.settings;
    const stats = engine.finalStats(mon);
    const doubles = this.active > 1;
    // Sheer Force removes the Speed drop (it is the move's secondary effect).
    const speedDrop = ability === "sheerforce" ? -1 : keys.findIndex((k, slot) => this.speedDropMoves.get(k) && unit.moves[slot].damaging);
    const redirect = keys.findIndex((k) => this.redirectMoves.has(k));
    const sleep = keys.findIndex((k) => SLEEP_MOVES[k]);
    // A Mega Stone holder walks in as its base form and Mega-Evolves during the turn, so the
    // base form's Ability and Speed are what count as it comes in.
    const base = this.baseFormMon(unit);
    unit.base = base;
    unit.entrySpeed = base ? engine.effectiveSpeed({ ...base, speed_stage: clampStage(base.speed_stage || 0) }, { weather: WEATHERS[0], tailwind: false }) : null;
    // Intimidate fires once on turn 1: from the base form as it enters, or from the Mega's own
    // Ability as it Mega-Evolves (Mega Salamence keeps Salamence's, Mega Manectric gains one).
    const baseAbility = base ? compact(base.ability) : ability;
    unit.intimidateMon = baseAbility === "intimidate" ? base || mon : ability === "intimidate" ? mon : null;
    const kit = {
      fakeOut: keys.indexOf("fakeout"),
      firstImpression: keys.findIndex((k, slot) => k === "firstimpression" && unit.moves[slot].damaging),
      tailwind: keys.includes("tailwind"),
      trickRoom: keys.includes("trickroom"),
      protect: keys.some((k) => this.protectMoves.has(k)),
      redirect: doubles && redirect >= 0 ? unit.moves[redirect].name : "",
      rage: redirect >= 0 && keys[redirect] === "ragepowder",
      speedDrop,
      helpingHand: doubles && keys.includes("helpinghand"),
      wideGuard: doubles && keys.includes("wideguard"),
      quickGuard: keys.includes("quickguard"),
      sleep,
      sleepTurns: sleep >= 0 ? SLEEP_MOVES[keys[sleep]] : 0,
      powder: sleep >= 0 && POWDER_MOVES.has(keys[sleep]),
      taunt: keys.indexOf("taunt"),
      encore: keys.indexOf("encore"),
      wisp: keys.indexOf("willowisp"),
      // Moves that lower the target's Attack or Sp. Atk (Snarl, Parting Shot, Charm...).
      // (an attack's drop is its secondary effect, which Sheer Force removes).
      lowers: unit.moves.map((info, slot) => (info.drop && (info.drop[0] < 0 || info.drop[1] < 0) && (info.attack || !info.damaging) ? slot : -1))
        .filter((slot) => slot >= 0 && !(unit.moves[slot].damaging && ability === "sheerforce")),
      prankster: ability === "prankster",
      // GALE WINGS: +1 priority on a Flying move while its holder is at FULL HP
      // (TOURNAMENT_ABILITY_OPS). Keyed by name like Prankster above, and for the same reason
      // the Companion keys it by name (`PRIORITY_ABILITIES_APPLIED_BY_KEY`): the registry's
      // `priority_modifier` op carries a sentence of prose and no numbers, so there is nothing
      // in the data to read. The registry still decides WHO has it -- see `galeWingsOf`.
      galeWings: this.galeWingsOf(ability),
      intimidate: Boolean(unit.intimidateMon),
      flinchProof: FLINCH_PROOF.has(ability) || item === "covertcloak",
      // Clear Body and friends stop every stat drop; Shield Dust and Covert Cloak stop the ones
      // that come with an attack (Icy Wind's, Snarl's); Hyper Cutter keeps its Attack.
      statProof: STAT_DROP_PROOF.has(ability),
      secondaryProof: ability === "shielddust" || item === "covertcloak",
      hyperCutter: ability === "hypercutter",
      sheerForce: ability === "sheerforce",
      priorityBlock: PRIORITY_BLOCKERS.has(ability),
      // Good as Gold and Magic Bounce stop status moves aimed at it.
      statusProof: ability === "goodasgold" || ability === "magicbounce",
      tauntProof: ability === "oblivious" || ability === "aromaveil",
      sleepProof: SLEEP_PROOF.has(ability),
      powderProof: types.includes("Grass") || ability === "overcoat" || item === "safetygoggles",
      burnProof: types.includes("Fire") || BURN_PROOF.has(ability),
      // THE GAME'S IMMUNITY, which `burnProof` above is not (V578): it also holds the Abilities
      // a burn is a gift to, because every caller that CHOOSES a move should decline those.
      // This one is asked by `Solver.buildState` alone -- the one place a condition arrives
      // from outside a run, where `unitFor` has ALREADY told the calculator and refusing the
      // slot can only drop the condition's cost. A Guts Conkeldurr a board called burned took
      // +45.2% damage and paid nothing until this existed.
      burnImmune: types.includes("Fire") || BURN_IMMUNE.has(ability),
      // V579: "takes damage only from attacks". Read once here, because nine separate
      // chargers ask it and the Ability name is the whole rule (see `magic-guard.js` for
      // why the registry op is asked as well although this site does not export it).
      magicGuard: guardsAgainstResidual(ability, this.abilityEffects, this.magicGuardOn),
      // Its own max HP in whole points. `hp` on the board is a SHARE of it, and the engine prices
      // a retaliation move from whole points, so the two have to be converted somewhere.
      maxHp: Math.max(1, Number(stats.hp) || 1),
      // Whether any of its moves is priced from the damage it has taken. Asked once so the hot
      // cache key can skip the extra field for the Pokemon that do not carry one.
      hasCounter: unit.moves.some((move) => move.counter),
      // Steel and Poison cannot be poisoned, and Immunity says so outright; Electric types and
      // Limber cannot be paralysed. Both are in the registry as `status_immunity`, read here so
      // the two codebases cannot drift.
      poisonProof: types.includes("Steel") || types.includes("Poison")
        || this.abilityImmunity(ability, "poison") || POISON_PROOF.has(ability),
      // The same split for poison (V578). Poison Heal is in `poisonProof` and not here, which
      // is what lets a board -- and V577's Toxic Orb -- poison a Breloom at last.
      poisonImmune: types.includes("Steel") || types.includes("Poison")
        || this.abilityImmunity(ability, "poison") || POISON_IMMUNE.has(ability),
      paraProof: types.includes("Electric") || this.abilityImmunity(ability, "paralysis") || PARA_PROOF.has(ability),
      // Its OWN immunity, not sleep's: an Ice type cannot be frozen, and Insomnia -- which keeps a
      // Pokemon awake -- does nothing about ice.
      freezeProof: types.includes("Ice") || this.abilityImmunity(ability, "freeze") || FREEZE_PROOF.has(ability),
      // What a contact move costs its user against this Pokemon: Rough Skin and Iron Barbs take
      // an eighth, Rocky Helmet a sixth. A share of the ATTACKER's own max HP.
      contactAnswer: (item === "rockyhelmet" ? ROCKY_HELMET : 0) + this.contactAnswerOf(ability),
      // The helmet's part of it, kept apart from the Ability's for one reason only: `answerContact`
      // names which of the two took the HP, and a single total cannot be split back up.
      contactHelmet: item === "rockyhelmet" ? ROCKY_HELMET : 0,
      // Own Tempo. Read from the registry rather than hand-listed, because that is where the
      // immunity already ships: `{op: "status_immunity", statuses: ["confusion"]}`, the same
      // shape `paraProof` and `freezeProof` above read for their own conditions.
      confusionProof: this.abilityImmunity(ability, "confusion"),
      soundProof: ability === "soundproof",
      dark: types.includes("Dark"),
      // The Pokemon's own types. `dark` above was the only thing the kit knew about them, and
      // Stealth Rock is priced against the whole list (TOURNAMENT_HAZARDS).
      types: [...types],
      // Its own weather / terrain Ability, whatever the shared settings pin (TOURNAMENT_FIELD);
      // "Weather Abilities" in the Rules panel still turns the weather half off, because that is a
      // rule about the model and not a field. Version 0 drops both when a field is pinned.
      weather: (this.fieldRule >= 1 || s.weather === "None") && s.use_weather_abilities ? WEATHER_SETTERS[field] || "" : "",
      terrain: this.fieldRule >= 1 || s.terrain === "None" ? TERRAIN_SETTERS[field] || "" : "",
      // A Choice item is NOT modelled, and the reason matters: it does not forbid status moves, it
      // locks its user into the first move it uses, so dropping Protect or Snarl from a holder's kit
      // would be modelling the wrong rule. Nor are the sets that pair the two an artefact of the
      // >=95% guaranteed-moves rule (guaranteed-moves.js is in the Auto Build and Suggestions path
      // only; this library is registered teams, imported as they were registered): measured on
      // today's 2,827 teams, 678 of 16,962 members hold a Choice item (4.0%), and of those 34 carry
      // Snarl, 26 Protect, 23 Icy Wind, 15 Trick Room, 9 Helping Hand, 7 Encore, 5 Taunt, 4
      // Will-O-Wisp, 3 Sleep Powder and 3 Tailwind. Modelling the lock itself (from turn 2, in
      // `play`) is the honest change and is not made here.
      // The Ability registry, read at last (TOURNAMENT_ABILITY_OPS). All of these are null or
      // 1 for an Ability that does not carry the op, so each rule is self-gating.
      contactStatus: this.contactStatusOf(ability),
      touchStatus: this.touchStatusOf(ability),
      accuracyBoost: this.accuracyBoostOf(ability),
      dropProof: this.dropProofOf(ability),
      unnerve: this.unnervesOf(ability),
      switchOutForm: this.switchOutFormOf(ability),
      itemProof: Boolean(this.abilityOp(ability, "item_removal_immunity")),
      stanceChange: this.stanceChangeOf(ability),
      hazardOnDamage: this.hazardOnDamageOf(ability),
      moody: this.moodyOf(ability),
      cureOnSwitchOut: this.curesOnSwitchOut(ability),
      entryClearStages: this.entryClearsStages(ability),
      entryScreenCleaner: this.entryClearsScreens(ability),
      entrySelfStage: this.entrySelfStageOf(ability),
      // V573: goes into an allied Dondozo's mouth (TOURNAMENT_COMMANDER). By name, as the
      // Companion reads it: the registry's `commander` op is not shipped, because this is its
      // only reader and the name is the whole rule.
      commander: ability === "commander",
      disableOnDamage: this.disableOnDamageOf(ability),
      contactStage: this.contactStageOf(ability),
      contactAbility: this.contactAbilityOf(ability),
      pickpocket: this.pickpocketsOf(ability),
      magician: this.magicianOf(ability),
      reflectStatus: this.reflectsStatus(ability),
      bypassTypeImmunity: this.bypassesTypeImmunity(ability),
      // Whether the poison immunity is the TYPE's rather than the Ability's: Corrosion goes
      // through a Steel or Poison type and not through Immunity.
      poisonProofByType: types.includes("Steel") || types.includes("Poison"),
      sash: item === "focussash",
      // Disguise (TOURNAMENT_SHIELD): what the first hit costs instead of the damage, as a
      // share of this Pokemon's maximum. 0 for everyone else, so the rule is self-gating.
      shield: this.damageShieldOf(ability),
      sitrus: item === "sitrusberry",
      // Oran restores a FLAT 10 HP, so what it is worth is a question about THIS holder: 10
      // of 160 is a sixteenth, 10 of 110 nearly a tenth. Stored as the share of its own
      // maximum it heals, because a share is the only currency `hp` has here. Sitrus beside it
      // is a quarter of the maximum whoever holds it, which is why that one needs no stat.
      oran: item === "oranberry" ? 10 / Math.max(1, Number(stats.hp) || 1) : 0,
      // A Leppa Berry, which restores PP to a move that has run out (TOURNAMENT_PP).
      leppa: item === "leppaberry",
      // The type a resistance berry answers, or "" (TOURNAMENT_RBERRY). The table is
      // engine.js's own, so the two halves cannot drift apart over which berry answers what.
      rberry: RESIST_BERRIES[String(mon.item || "").trim().toLowerCase()] || "",
      // Emergency Exit (Golisopod): leaves the field when a hit takes it below half
      // (TOURNAMENT_BAIL).
      // `ability` here is the COMPACT form (`compact(mon.ability)`), so there is no space in it:
      // the spaced spelling matched nothing and this flag was false for every Golisopod.
      //
      // IT IS THE BASE FORM'S. Mega Golisopod has Tough Claws, and all 164 registered teams that
      // bring a Golisopod also bring Golisopite -- so this fires on the turns before the stone
      // is used, and for the whole game on a side that spends its one Mega Evolution elsewhere.
      // `prepare` rebuilds the kit from the Mega's own set when it evolves, so the flag goes
      // away by itself and nothing here has to undo it.
      emergencyExit: ability === "emergencyexit",
      // Which fields of `st` a cure berry clears, or null for every other item.
      cures: CURE_BERRIES[item] || null,
      // A sixteenth back at the end of every turn.
      //
      // V580: AND BLACK SLUDGE IS NOT LEFTOVERS. It used to be an alias here, which healed
      // every holder a sixteenth; the game heals only a Poison one and takes an eighth from
      // everything else. Three flags rather than one, because the two halves are different
      // fractions AND because `causeOf` and the log name the cause off the flag -- folding
      // the mend back into `leftovers` would have a Black Sludge holder told it "restored a
      // little health" with the wrong item named.
      leftovers: item === "leftovers",
      sludgeHeals: blackSludgeHeals(item, types, this.blackSludgeOn),
      sludgeHurts: blackSludgeHurts(item, types, this.blackSludgeOn),
      // V582: QUICK FEET NEVER GOT ITS SPEED HERE. Two flags because the game's text is two
      // sentences -- "+50% Speed while statused" and "being paralyzed does not lower it" -- and
      // a future Ability may have one without the other. `builder/quick-feet.js` carries the
      // measurement: every mid-run figure was identical to the same Jolteon without the
      // Ability, and a mid-run paralysis made it SLOWER.
      quickFeet: speedFedByStatus(ability, this.quickFeetOn),
      paraSpeedProof: ignoresParalysisSpeedDrop(ability, this.quickFeetOn),
      // THREE ITEMS THE ENGINE HAD NEVER HEARD OF.
      //
      // Audited 20 Nov 2026 the way the move ops were: every item the meta actually brings, set
      // against the engine's whole vocabulary. The Mega stones that audit reports are a false
      // positive -- `isMegaStone` reads them from the item table and a suffix rule, so a new one
      // needs no code -- but these three are named NOWHERE in builder/, and the Companion models
      // all of them. The numbers below are ITS numbers (`mcts/engine.py`), so the two engines
      // cannot drift over them:
      //
      //   Wide Lens                    the user's accuracy x 1.1       64.1% of Maushold-Four
      //   Bright Powder / Lax Incense  the attacker's accuracy x 0.9   47.7% of Glaceon
      //   King's Rock / Razor Fang     a tenth of a flinch, as a FLOOR 18.5% of Maushold-Four
      wideLens: item === "widelens",
      dimming: item === "brightpowder" || item === "laxincense",
      flinchItem: item === "kingsrock" || item === "razorfang",
      // ...AND THREE MORE the same audit turned up on its second run, once the first three
      // stopped burying them. The Companion has all three and these are its numbers again:
      //
      //   Big Root     a draining move gives back 1.3x as much   16.2% of Vileplume
      //   Focus Band   one hit in ten is survived on 1 HP         9.4% of Stunfisk
      //   Shell Bell   an eighth of the damage dealt, back        6.7% of Tauros-Paldea-Combat
      //
      // Focus Band is the Focus Sash's machinery with a roll in front of it, so it rides on
      // `sash` rather than growing a second copy -- but it is a CHANCE, so it cannot be seeded
      // as a flag the way the Sash is; `band` is the chance and `deal` rolls it.
      bigRoot: item === "bigroot",
      band: item === "focusband",
      shellBell: item === "shellbell",
      // ASSAULT VEST: no status moves while it is held (CHAMPIONS_RULES, `slotCandidates`).
      assaultVest: item === "assaultvest",
      // The weather that hurts it, if any: sand spares Rock, Ground and Steel, snow spares Ice.
      // CHAMPIONS_RULES: snow does no damage at all -- Snow Warning and Snowscape set snow, not
      // the old hail -- and sand also spares Sand Rush, Sand Force, Sand Veil, Overcoat and a
      // Safety Goggles holder. The rule's own branch, so the published numbers keep theirs.
      chippedBy: this.championsOn
        ? (!types.includes("Rock") && !types.includes("Ground") && !types.includes("Steel")
          && !SAND_PROOF.has(ability) && item !== "safetygoggles" ? WEATHERS.indexOf("Sand") : 0)
        : !types.includes("Rock") && !types.includes("Ground") && !types.includes("Steel")
          ? WEATHERS.indexOf("Sand")
          : !types.includes("Ice") ? WEATHERS.indexOf("Snow") : 0,
      power: Math.max(Number(stats.attack) || 0, Number(stats.sp_attack) || 0),
    };
    kit.lead = (kit.fakeOut >= 0 ? 3 : 0) + (kit.tailwind ? 3 : 0) + (kit.trickRoom ? 3 : 0) + (kit.intimidate ? 2 : 0)
      + (kit.redirect ? 1.5 : 0) + (kit.speedDrop >= 0 ? 1.5 : 0) + (kit.firstImpression >= 0 ? 1.5 : 0)
      + (kit.weather || kit.terrain ? 1.5 : 0) + (kit.sleep >= 0 ? kit.sleepTurns : 0)
      + (kit.helpingHand ? 1 : 0) + (kit.wideGuard ? 1 : 0) + (kit.quickGuard ? 0.5 : 0)
      + (kit.taunt >= 0 ? 1 : 0) + (kit.encore >= 0 ? 1 : 0) + (kit.lowers.length ? 1 : 0) + (kit.wisp >= 0 ? 0.5 : 0)
      + kit.power / 150;
    unit.kit = kit;
    // What this Pokémon IS to the model, and nothing about the side it sits on: the set as it
    // plays (a stone holder that does not Mega-Evolve is its own base form here, with no item),
    // plus the stat stages the settings gave it, because those change what it does. Two units
    // with the same key are indistinguishable, so a Speed tie between them cannot be broken.
    unit.tieKey = [
      compact(mon.pokemon_name), compact(mon.form_name), item, ability, compact(mon.nature_name),
      (mon.bonuses || []).map((b) => Number(b) || 0).join(","), keys.join("+"),
      [mon.attack_stage, mon.defense_stage, mon.sp_attack_stage, mon.sp_defense_stage, mon.speed_stage].map((v) => Number(v) || 0).join(","),
    ].join("|");
    unit.tieRank = hash32(unit.tieKey);
    return unit;
  }

  /** The team's archetype by the Team Building Checks' own detection (team_evaluation_v462). */
  archetypeOf(team, theirs) {
    if (this.archetypeCache.has(team.name)) return this.archetypeCache.get(team.name);
    let label = "Balanced";
    try {
      const slots = theirs.map((t) => ({ entry: { pokemon: t.species, item: t.mon.item, form: t.mon.form_name, ability: t.mon.ability, moves: [...t.mon.moves] }, mon: t.mon }));
      const { checks, synergy } = this.evaluation;
      const profiles = slots.map(({ entry, mon }) => synergy.profile(entry, mon));
      const features = checks.archetypeFeatures(checks.profiles(slots), { tailwind: tailwindBeneficiaries(profiles, synergy.metaSpeedRows()) });
      label = classifyArchetype(features)[0] || "Balanced";
    } catch {
      label = "Balanced";
    }
    this.archetypeCache.set(team.name, label);
    return label;
  }

  // --- damage and Speed ----------------------------------------------------------------------

  /**
   * One move into one defender on this board, cached with only the parts of the board it depends on.
   * `fx`: 1 = Helping Hand (Doubles), 2 = the attacker is burned (physical moves),
   * 4 = the attacker has the Electric Boost (Electric moves only).
   */
  moveHit(att, def, slot, board, atk, spa, fx = 0, hp = 1, defStage = 0, took = 0, critical = false,
    defHp = 1, defStatus = 0, defSpStage = 0, berrySpent = false) {
    const info = att.moves[slot];
    if (!info) return NO_HIT;
    // THE STAGE THE MOVE ACTUALLY GOES THROUGH (TOURNAMENT_STAGES). A special move reads the
    // defender's Sp. Def stage, a physical one its Defense stage. Under rule 0 both read the
    // Defense stage, which is what every caller got before and keeps getting -- so the cache
    // key below does not widen and no existing number moves.
    const defending = this.stagesOn && info.special ? defSpStage : defStage;
    const w = info.weather || att.weatherSense || def.weatherSense ? board.w : ANY;
    const t = info.terrain || att.terrainSense || def.terrainSense ? board.t : ANY;
    const stage = info.physical ? atk : info.special ? spa : 0;
    const f = (this.active > 1 ? fx & 1 : 0) | (info.physical ? fx & 2 : 0)
      | (this.effectsOn && (info.type === "Electric" || (this.championsOn && info.type === "Fire")) ? fx & 4 : 0);
    // Eruption, Water Spout and Dragon Energy are as strong as their user's remaining HP
    // (TOURNAMENT_FALLOFF). The share is quantised to HP_BUCKETS steps and joins the cache key for
    // exactly those moves -- a key that ignored it would hand a hurt attacker the full-power number,
    // which is the defect. Every other move, and every move under rule 0, keeps the top bucket, so
    // its key only shifts and its number does not move at all.
    const bucket = (this.liveHpRule >= 1 || (this.falloffRule >= 1 && info.hpPower))
      ? hpBucket(hp) : HP_BUCKETS - 1;
    // Under the old rule the defender is always a full-health, status-free team-sheet Pokemon, so
    // these are pinned and the key merely widens by a constant: every existing caller keeps the
    // number it had.
    const live = this.liveHpRule >= 1;
    const defBucket = live ? hpBucket(defHp) : HP_BUCKETS - 1;
    const defCond = live ? (Number(defStatus) || 0) : 0;
    // `defStage` is the defender's Defense stage as it stands NOW, which only a Solver line moves
    // (Stamina). It has to be in the key for the same reason the attacker's stage is: the cache is
    // what the whole search reads, and a Pokemon at +1 Defense must not be handed the +0 answer.
    // Nothing outside the Solver ever passes it, so every other caller keeps a key that merely
    // shifts and a number that does not move.
    // A critical hit is not cached, for the same reason a counter move is not: it is asked for
    // a handful of times a turn by a played game, never by the search, so a factor in the key
    // would cost every other caller a wider key to buy nothing. Going straight to `calc` leaves
    // the key -- and therefore every cached number in the run -- exactly as it was.
    // Which of the DEFENDER's screens this hit meets. Zero for every Tournament Test run -- no
    // board there carries one -- so everything below keeps the store and the key it had.
    const screens = this.screensAgainst(board, info, def.side === 1 ? 1 : 0);
    if (critical || (this.effectsOn && info.counter)) {
      return this.calc(att, def, info, slot, w, t, stage, f, bucket, defending, took, critical, defBucket, defCond, berrySpent, screens,
        this.exactHpNow() ? { att: hp, def: defHp } : null);
    }
    // A PLAYED TURN PRICES THE HEALTH THAT IS THERE (CHAMPIONS_RULES), not its eighth: a Blaze
    // at 30% is on, an Eruption at 60% is 90 power, a Multiscale at 99% is off. A played turn
    // asks for a handful of hits, so it goes past the cache the way a critical hit does.
    if (this.exactHpNow()) {
      return this.calc(att, def, info, slot, w, t, stage, f, bucket, defending, took, critical, defBucket, defCond, berrySpent, screens,
        { att: hp, def: defHp });
    }
    // Mixed radix, one factor a line. It was a single nested expression and grew a tenth level
    // of parentheses that did not close; written this way the arithmetic is the same and the
    // nesting cannot be miscounted. Every factor that changes the answer has to be in here --
    // a key blind to one of them hands back the first answer for every value of it.
    let key = att.id * ID_SPAN + def.id;
    key = key * 4 + slot;
    key = key * 8 + w;
    key = key * 8 + t;
    key = key * 13 + stage + 6;
    key = key * 13 + clampStage(defending) + 6;
    // Bits 1 and 2 only. The Electric Boost (bit 4) selects a SEPARATE store below instead of
    // widening this key: a charged attacker now reaches the search as well as the played game
    // (the live board carries the flag through `rowOf`), so bypassing the cache for it made the
    // opponent's search re-price every Electric hit while a charged Pokemon was on the field --
    // and this key is already past the integer range a double holds exactly, so `* 8 + f` is
    // not available either.
    key = key * 4 + (f & 3);
    key = key * HP_BUCKETS + bucket;
    key = key * HP_BUCKETS + defBucket;
    key = key * LIVE_STATUS.length + defCond;
    // Four stores, two bits: the Electric Boost and the eaten resistance berry. Each is a
    // separate store rather than a wider key, for the reason stated above the key.
    const spent = this.resistBerryOn && berrySpent;
    // A screened hit is a different number for the same key, so it gets a store of its own --
    // the third thing to do that, after the Electric Boost and the eaten resistance berry, and
    // for the same stated reason: the key cannot take another factor. With no screen up the
    // four stores below are exactly the four that were always used.
    const base = screens
      ? this.screenedStore(screens, spent, Boolean(f & 4))
      : (spent
        ? ((f & 4) ? this.chargedSpentBerryHits : this.spentBerryHits)
        : ((f & 4) ? this.chargedHits : this.hits));
    // A spread move with one target left is a different number for the same key -- no x0.75 --
    // so it is one more store beside each of the others, for the reason they exist (`loneHit`).
    const store = this.loneSpread ? this.loneStore(base) : base;
    let hit = store.get(key);
    if (hit === undefined) {
      hit = this.calc(att, def, info, slot, w, t, stage, f, bucket, defending, 0, false, defBucket, defCond, berrySpent, screens);
      store.set(key, hit);
    }
    return this.galeWings(att, def, info, hit, hp, t);
  }

  /**
   * GALE WINGS, applied to a finished hit.
   *
   * HERE and not in `calc`, because `calc` is the cached one and its key carries the
   * attacker's HP only as one of eight BUCKETS -- the top bucket is everything above 87.5%,
   * and this Ability wants exactly full. `hp` is the real share, so the question is asked of
   * the number the caller actually passed.
   *
   * The priority blocks are re-asked for the same reason `calc` asks them: a move lifted to
   * +1 can be refused by Psychic Terrain or by Armor Tail, Dazzling and Queenly Majesty, and
   * a boost that ignored them would let a Pokemon move first through a block that exists to
   * stop exactly that.
   */
  galeWings(att, def, info, hit, hp, t) {
    if (!this.abilityOpsOn || !att.kit?.galeWings || !hit || hit.frac <= 0) return hit;
    if (info.type !== "Flying" || !(Number(hp) >= 1)) return hit;
    if ((t === PSYCHIC && def.grounded) || (def.kit?.priorityBlock && !att.moldBreaker)) return hit;
    return { ...hit, priority: (hit.priority || 0) + 1 };
  }

  calc(att, def, info, slot, w, t, stage, f, bucket = HP_BUCKETS - 1, defStage = 0, took = 0, critical = false,
    defBucket = HP_BUCKETS - 1, defCond = 0, berrySpent = false, screens = 0, exact = null) {
    // Grassy Glide is +1 in Grassy Terrain when its user is on the ground.
    const priority = info.priority + (info.key === "grassyglide" && t === GRASSY && att.grounded ? 1 : 0);
    // Priority the move table does not list is priority the engine cannot see, so its
    // blocks are applied here: Psychic Terrain for a grounded target, and Armor Tail,
    // Dazzling and Queenly Majesty (unless the attacker has Mold Breaker).
    if (priority > 0 && priority > info.listed && ((t === PSYCHIC && def.grounded) || (def.kit?.priorityBlock && !att.moldBreaker))) return NO_HIT;
    // The board applies Intimidate on entry, so the engine must not apply it again.
    const attacker = { ...att.mon, _white_herb_restored_v314: true };
    // The engine already models the falloff; it just needs telling. The bucket's own top edge is
    // used, so a full-HP attacker is exactly 100 and reads precisely as it did before the rule.
    // The bucket's own top edge, so a full-health Pokemon is exactly 100 and reads precisely as
    // it did before either rule.
    if (info.hpPower || this.liveHpRule >= 1) {
      attacker.current_hp_percent = Math.round(((bucket + 1) / HP_BUCKETS) * 100);
    }
    // The health itself, in a played turn (`exactHpNow`). Rounded for the attacker -- the
    // engine reads a whole percent -- and floored for the defender, so 99.6% is not "full" for
    // a Multiscale.
    if (exact) attacker.current_hp_percent = Math.max(1, Math.min(100, Math.round((Number(exact.att) || 1) * 100)));
    const pressing = this.championsOn && info.key === "bodypress";
    if (stage && info.physical && !pressing) attacker.attack_stage = clampStage((att.mon.attack_stage || 0) + stage);
    if (stage && pressing) attacker.defense_stage = clampStage((att.mon.defense_stage || 0) + stage);
    if (stage && info.special) attacker.sp_attack_stage = clampStage((att.mon.sp_attack_stage || 0) + stage);
    const s = this.ev.settings;
    // The engine reads the defender's Defense stage off the Pokemon object -- there is no context
    // key for it -- so a Pokemon that has been raised during the line is a cloned one. Cloned only
    // when it has been: every Tournament Test call passes 0 and hands over `def.mon` itself.
    // Cloned only when something has to be written onto it: every Tournament Test call under the
    // old rule passes a zero stage and hands over `def.mon` itself.
    const live = this.liveHpRule >= 1;
    // THE FIELD THE STAGE BELONGS TO. `defStage` arrives already chosen by category in
    // `moveHit`; writing it to `defense_stage` for a special move would have put a Sp. Def
    // drop on the wrong stat, which is worse than ignoring it. Under rule 0 the stage is
    // always the Defense one and this is the field it always was.
    const stageField = this.stagesOn && info.special ? "sp_defense_stage" : "defense_stage";
    // THE BERRY IS ALREADY GONE (TOURNAMENT_RBERRY): the engine halves from the defender's
    // item, so the un-halved number is asked for by handing it a defender with no item. A
    // Pokemon holding a resistance berry holds nothing else, so this removes exactly the
    // berry and no other effect with it.
    const spentBerry = this.resistBerryOn && berrySpent && Boolean(def.kit?.rberry);
    const defender = (defStage || live || spentBerry)
      ? { ...def.mon, [stageField]: clampStage((def.mon[stageField] || 0) + defStage) }
      : def.mon;
    if (spentBerry) defender.item = "";
    if (live) {
      // Multiscale and Shadow Shield halve damage at FULL health only; without this they halved
      // it all game. And a burned or poisoned defender was priced as a healthy one.
      defender.current_hp_percent = Math.round(((defBucket + 1) / HP_BUCKETS) * 100);
      defender.status = LIVE_STATUS[defCond] || "";
      if (exact) {
        const share = Number.isFinite(Number(exact.def)) ? Number(exact.def) : 1;
        defender.current_hp_percent = share >= 1 ? 100 : Math.max(1, Math.min(99, Math.floor(share * 100)));
      }
    }
    try {
      const ctx = this.ev.calcContext(attacker, defender, info.name);
      // The engine does the rest: x1.5, x2.25 under Sniper, screens skipped, and in `stageFor`
      // the attacker's negative stages and the defender's positive ones ignored.
      if (critical) ctx.critical = true;
      // A spread move used into one target takes no x0.75 (`loneHit`). Its own flag, because
      // the calculator's `actual_spread_targets_v445` is set to 1 on every calculator context and
      // the engine deliberately keeps the 0.75 there (V547).
      if (this.loneSpread) ctx.lone_target_v600 = true;
      // EXPLOSION IS A SPREAD MOVE (CHAMPIONS_RULES): x0.75 with more than one target, like an
      // Earthquake. The move table calls it single-target, so the damage engine would not know.
      if (info.selfKo === "always" && this.format === "Doubles") ctx.spread_move = true;
      // The board is the only source of the field (TOURNAMENT_FIELD). Version 0 keeps a pinned
      // weather or terrain instead of the board's, and keeps the screens, Trick Room and Tailwind
      // the shared settings apply -- by settings SIDE, which the board has no way to model.
      const own = this.fieldRule >= 1;
      if (own || s.weather === "None") {
        const weather = WEATHERS[w === ANY ? 0 : w];
        ctx.weather = weather;
        ctx.attacker_state.weather = weather;
        ctx.defender_state.weather = weather;
      }
      if (own || s.terrain === "None") ctx.terrain = TERRAINS[t === ANY ? 0 : t];
      if (own) {
        ctx.trick_room = false;
        ctx.reflect = false;
        ctx.light_screen = false;
        ctx.attacker_state.tailwind = false;
        ctx.defender_state.tailwind = false;
      }
      // THE SCREENS, from the BOARD and not from `solverField` any more.
      //
      // They used to come off `solverField`, which is set once for a whole Solver run -- so they
      // could not change, and `screen` / `clear_screen` could not be run, and Reflect could not
      // be clicked. They are on `board.sc` now (turns a side, packed), and they arrive here as
      // `screens` BECAUSE THEY ARE PART OF THE ANSWER: a cached number blind to the screen that
      // halved it would be handed back for the turn after it broke. `moveHit` picks a separate
      // store per screen state rather than widening the key, which it cannot take.
      //
      // Which one the move meets was worked out by `screensAgainst`, which knows the category;
      // all this has to do is say so. An Aurora Veil halves both.
      if (screens & 1) {
        if (info.physical) ctx.reflect = true;
        else if (info.special) ctx.light_screen = true;
      }
      if (screens & 2) ctx.aurora_veil = true;
      // The Solver sets a board that the Tournament Test never does: it starts mid-game, so the
      // screens, Friend Guard and the two conditional counters CAN already be up, and the player
      // may want the rules themselves switched (items off, abilities off). `solverField` is unset
      // for every Tournament Test run, so nothing above this line changes for it.
      const solver = this.solverField;
      if (solver) {
        const attackSide = att.side === 1 ? 1 : 0;
        // The side that is being HIT, which is not always the other one: Earthquake catches the
        // attacker's own partner, and the screen that protects it is its own side's. Taking it as
        // `1 - attackSide` applied the opponent's Reflect to your partner and left yours off.
        const defendSide = def.side === 1 ? 1 : 0;
        if (solver.friendGuard[defendSide]) ctx.friend_guard = true;
        // Supreme Overlord and Last Respects read how many of the user's own side are down,
        // and Rage Fist how many times its user has been hit. Both are facts about one Pokemon
        // rather than about a side, so they are carried on the attacking unit -- which is also
        // what makes them part of the damage cache key, through `Solver.unitFor`.
        //
        // `ctx.times_hit` was the wrong name: the only Rage Fist site in engine.js reads
        // `ctx.attacker_state.times_hit`, so the counter did nothing and Rage Fist always
        // priced at its 50 base power. The Damage Calculator writes the working key.
        ctx.fainted_allies = Math.max(0, Math.min(5, Number(att.faintedAllies) || 0));
        if (ctx.attacker_state) {
          ctx.attacker_state.times_hit = Math.max(0, Math.min(6, Number(att.timesHit) || 0));
        }
      }
      // A PLAYED TURN COUNTS AS IT GOES (CHAMPIONS_RULES): a partner knocked out earlier this
      // turn already powers a Last Respects, and a hit taken already powers a Rage Fist. The
      // played game lends the counts (`liveCounts`); the unit's own are the turn's start.
      if (exact && typeof this.liveCounts === "function") {
        const counts = this.liveCounts(att);
        if (counts) {
          ctx.fainted_allies = Math.max(0, Math.min(5, Number(counts.fainted) || 0));
          if (ctx.attacker_state) ctx.attacker_state.times_hit = Math.max(0, Math.min(6, Number(counts.hits) || 0));
          // Stomping Tantrum and Temper Flare: its move last turn failed (`noteFailures`).
          ctx.last_move_failed = Boolean(counts.failed);
        }
      }
      if (f & 1) ctx.helping_hand = true;
      if (f & 2) ctx.burned = true;
      // The key `builder/engine.js` reads for Charge's doubling. Safe to write onto
      // `ctx.attacker_state`: `team-eval.js` creates it fresh per call and re-spreads it before
      // handing it to the engine.
      if (f & 4) ctx.attacker_state.charged = true;
      // ...and for a Fire move it is a Flash Fire that has gone up (`boostBit`).
      if ((f & 4) && info.type === "Fire") ctx.attacker_state.flash_fire = true;
      // What the attacker took this turn, in whole HP, which is the only thing Counter, Metal
      // Burst and Mirror Coat are made of. `took` is a share of the attacker's own max HP.
      if (this.effectsOn && info.counter && took > 0) {
        ctx.last_damage = Math.max(1, Math.round(took * (att.kit?.maxHp || 1)));
      }
      const result = this.ev.calculate(attacker, defender, ctx);
      this.calcs += 1;
      const rolls = result.rolls || [];
      const maxHp = Number(result.max_hp) || 1;
      if (!rolls.length) return NO_HIT;
      let lo = Infinity;
      let hi = 0;
      let sum = 0;
      for (const roll of rolls) {
        sum += roll;
        if (roll < lo) lo = roll;
        if (roll > hi) hi = roll;
      }
      if (hi <= 0) return NO_HIT;
      const raw = result.move_accuracy_factor;
      let scale = raw === undefined || raw === null ? 1 : Math.max(0, Math.min(1, Number(raw)));
      // Halving the damage is an AMORTIZATION: it exists because the turn engine fires the move
      // every turn and the real one does not. When TOURNAMENT_CHARGE is on, the engine spends
      // the charging turn for real -- so applying both charges the move twice over, and in the
      // Solver's rolling mode the halved `scale` becomes a 50% chance of doing nothing at all.
      // ...and a RECHARGE move (CHAMPIONS_RULES) is not halved either: the turn it costs is
      // spent for real (`mustRecharge`), so a played Hyper Beam lands at its own accuracy and the
      // search plays the lost turn out instead of pricing half a move.
      const amortize = (this.chargeOn && info.charge) || (this.championsOn && RECHARGE_MOVES.has(info.key))
        ? false
        : (info.cooldown === null ? this.ev.hasCooldown(info.name, result) : info.cooldown);
      if (amortize) scale /= 2;
      // What this move costs ITS OWN USER, as a share of the ATTACKER's max HP (`self_cost`).
      // `frac` is a share of the DEFENDER's HP, so the recoil cannot ride on it -- and the engine
      // used to publish its recoil as strings only, which is why this game charged Life Orb's 1.3x
      // and Flare Blitz's power at nothing (builder/self-cost.js). `rate` is the accuracy and
      // cooldown part of `scale` WITHOUT the defender's max HP: a move that misses half the time
      // recoils half as often, and one that fires every other turn recoils every other turn.
      const rate = scale;
      scale /= maxHp;
      const self = this.ev.selfCost >= 1 ? resultRecoilShare(result) * rate : 0;
    // ...and the same share with NO `rate` in it, for an engine that rolls the accuracy and the
    // cooldown for itself (TOURNAMENT_SELF_ROLL, `selfShare`).
    const selfFull = this.ev.selfCost >= 1 ? resultRecoilShare(result) : 0;
      // `frac` is the EXPECTED share -- the mean roll, scaled by accuracy and by the cooldown --
      // and every planning decision is made on it, which is right: you choose on expectation.
      // `odds` and the unscaled roll range are what a caller needs to play the hit out as the
      // game plays it instead: roll to hit, then roll the damage. `rollHit` is where that
      // happens, and the Tournament Test leaves it alone.
      return {
        slot, frac: (sum / rolls.length) * scale, lo: lo * scale, hi: hi * scale,
        odds: rate, rollLo: lo / maxHp, rollHigh: hi / maxHp,
        priority, spread: info.spread, self, selfFull,
        // Was the defender's resistance berry what halved this hit (TOURNAMENT_RBERRY)?
        // The damage engine answers it, because deciding it means knowing type
        // effectiveness -- `deal` reads this and eats the berry, consulting no type chart.
        rberry: Boolean(result.resist_berry_active),
      };
    } catch {
      return NO_HIT;
    }
  }

  /**
   * A Pokémon's move into another on this board, with its stages, burn and Helping Hand.
   * `pre` is the attacker's own state to strike with, which is the attacker itself everywhere
   * except inside a run of tied twins (seat rule 1), where it is what it was before the run began.
   */
  /**
   * @param {boolean} [critical] price this hit as a critical hit. Only a played game asks for
   *   this; every search and every evaluation leaves it false and is unaffected.
   */
  /**
   * How many Pokemon a spread move from `m` takes as targets right now: every foe standing,
   * and its partner too when the move hits all around it (Earthquake, Surf). A Protect does not
   * remove a target -- the game counts the targets before it asks who is protected -- and a
   * fainted one is not there to count (CHAMPIONS_RULES).
   */
  spreadTargets(m, foes, allies, info) {
    let n = foes.filter(alive).length;
    if (allies && info?.allyHit) n += allies.filter((x) => alive(x) && x !== m).length;
    return n;
  }

  /**
   * ARMOR TAIL, QUEENLY MAJESTY and DAZZLING stop a foe's priority move aimed at the holder OR
   * ITS PARTNER (CHAMPIONS_RULES). The damage engine asks only the target's own Ability, so a
   * Sucker Punch or a Fake Out into the partner of a Farigiraf landed. Returns the Ability that
   * stopped it, or "". Mold Breaker walks through it.
   */
  priorityShield(m, target, side, priority) {
    if (!this.championsOn || !(priority > 0) || !target || target.s === m.s || m.u.moldBreaker) return "";
    const holder = (side || []).find((x) => alive(x) && x.k.priorityBlock);
    return holder ? String(holder.u.mon.ability || "Armor Tail") : "";
  }

  /**
   * Bit 4 of a hit's flags: the Electric Boost for an Electric move, and -- under
   * CHAMPIONS_RULES -- a Flash Fire that has gone up, for a Fire move. One bit with two
   * meanings, because a move is one type or the other; `moveHit` and `calc` read it by type.
   */
  boostBit(m, slot, pre = m) {
    const type = m.u.moves[slot]?.type;
    if (this.championsOn && type === "Fire") return Boolean(pre.flashFire);
    return Boolean(pre.charged);
  }

  /**
   * Whether hits are priced at the exact health standing there: a played turn under
   * CHAMPIONS_RULES (one is being played when the game lends its roll, `effectRoll`).
   */
  exactHpNow() {
    return Boolean(this.championsOn && this.effectRoll);
  }

  /** `hitOn` for a spread move that has ONE target as it is used: no x0.75 (`spreadTargets`). */
  loneHit(m, target, slot, board, helped = m.helped, pre = m) {
    this.loneSpread = true;
    try {
      return this.hitOn(m, target, slot, board, helped, pre);
    } finally {
      this.loneSpread = false;
    }
  }

  hitOn(m, target, slot, board, helped = m.helped, pre = m, critical = false) {
    const hit = this.hitOnly(m, target, slot, board, helped, pre, critical);
    // A HIT THAT IS NOTHING still knows which move it was (CHAMPIONS_RULES): `NO_HIT` is one
    // shared answer with no move on it, and the Ability that took the move in (`absorbs`) has
    // to know what it took.
    return this.championsOn && hit === NO_HIT ? { ...NO_HIT, moveSlot: slot } : hit;
  }

  /** `hitOn` itself, before the move is written onto an empty answer. */
  hitOnly(m, target, slot, board, helped = m.helped, pre = m, critical = false) {
    // BODY PRESS hits with its user's Defense (CHAMPIONS_RULES), so the stage handed over in the
    // Attack's place is the Defense one -- `calc` puts it where the engine reads it. An Iron
    // Defense or a Stamina boost did nothing for it before.
    const pressing = this.championsOn && m.u.moves[slot]?.key === "bodypress";
    return this.moveHit(m.u, target.u, slot, board, pressing ? ((pre.def ?? m.def) || 0) : pre.atk, pre.spa,
      // 4 is the Electric Boost. Read from the frozen run like `burn` and the stages, so a
      // Charge used inside a run of simultaneous actions cannot reach the actions in that run.
      (helped ? 1 : 0) | (pre.burn ? 2 : 0) | (this.boostBit(m, slot, pre) ? 4 : 0), pre.hp, target.def || 0, pre.took || 0, critical,
      // What is actually standing there (TOURNAMENT_LIVE_HP). Read off the row even when the
      // rule is off, because `moveHit` then pins them to the old constants itself -- one place
      // to look rather than two.
      target.hp, this.conditionOf(target),
      // The Sp. Def stage, for a special move (TOURNAMENT_STAGES). Passed always and chosen
      // inside `moveHit`, which is the only place that knows whether the move is special.
      target.spd || 0,
      // Whether this target's resistance berry has already been eaten (TOURNAMENT_RBERRY).
      Boolean(target.k.rberry) && !target.rberry);
  }

  /**
   * The cache store for a hit that meets a screen, made the first time it is asked for.
   *
   * `bits` is 1 for the screen that matches the move's own category (Reflect for a physical move,
   * Light Screen for a special one) and 2 for an Aurora Veil, which halves both. A move is one
   * category or the other, so the two never collide and four states cover every hit.
   */
  screenedStore(bits, spent, charged) {
    const index = ((Math.trunc(bits) & 3) << 2) | (spent ? 2 : 0) | (charged ? 1 : 0);
    let store = this.screenedHits[index];
    if (!store) {
      store = new Map();
      this.screenedHits[index] = store;
    }
    return store;
  }

  /** The lone-target twin of a hit store (`loneHit`), made on first use and dropped with it. */
  loneStore(base) {
    if (!this.loneStores) this.loneStores = new WeakMap();
    let store = this.loneStores.get(base);
    if (!store) {
      store = new Map();
      this.loneStores.set(base, store);
    }
    return store;
  }

  /**
   * Which of the defending side's screens this hit actually meets, as `screenedStore`'s bits.
   *
   * NOT GATED ON `fieldTurnsOn`, and the difference matters. That rule governs how long a field
   * condition LASTS, and it already does so here: with it off `tickField` returns early, so a
   * screen a board arrived with never counts down and stands for the whole run -- which is
   * exactly what `solverField` used to do, set once and never changed. What the rule must not
   * do is stop a screen HALVING: a board that says Reflect is up has always halved the physical
   * moves into that side, and gating this turned it off for every caller that builds a Solver
   * without rules. Setting one is a different thing again and is gated, in `runEffectOps`.
   */
  screensAgainst(board, info, defSide) {
    if (!board || !board.sc) return 0;
    const packed = Number(board.sc[defSide === 1 ? 1 : 0]) || 0;
    if (!packed) return 0;
    const own = info.physical ? "reflect" : info.special ? "light_screen" : "";
    return (own && screenTurns(packed, own) > 0 ? 1 : 0)
      | ((info.physical || info.special) && screenTurns(packed, "aurora_veil") > 0 ? 2 : 0);
  }

  /** How long a screen this unit sets lasts: five turns, or eight behind a Light Clay. */
  screenLength(unit) {
    if (!this.fieldTurnsOn) return 0;
    const item = compact(unit?.mon?.item || unit?.item || "");
    return item === LIGHT_CLAY ? SCREEN_TURNS_EXTENDED : SCREEN_TURNS_PLAIN;
  }

  /**
   * A row's condition as an index into LIVE_STATUS, so it can go in a cache key.
   *
   * `m.burn` and `m.sleep` are the booleans the engine uses when the effects registry is OFF.
   * With it on, a condition lives in the probability slot -- and in a PLAYED game that slot is
   * pinned to 1, because there either is a burn or there is not. Both are read, in that order,
   * so this answers correctly whichever representation is in use. Reading only the booleans gave
   * a burned Pokemon the clean Pokemon's cache entry.
   */
  conditionOf(m) {
    if (!m) return 0;
    const st = m.st;
    if (st) {
      if (st.brn >= 1) return 1;
      if (st.tox >= 1) return 3;
      if (st.psn >= 1) return 2;
      if (st.slp >= 1) return 4;
      if (st.frz >= 1) return 5;
    }
    if (m.burn) return 1;
    if (m.tox) return 3;
    if (m.psn) return 2;
    if (m.sleep) return 4;
    if (m.frozen) return 5;
    return 0;
  }

  /**
   * The attacker's best attack into the defender on this board (ties go to the higher priority).
   * `safe`: only the attacks that leave the attacker's partner alone. `burned`: the attacker is burned.
   */
  strike(att, def, board, atk = 0, spa = 0, safe = false, burned = false, hp = 1, took = 0, lr = undefined) {
    // `took` joins the key, bucketed the way the HP share is: a retaliation move is worth what
    // its user has taken, so a key that ignored it would hand back the answer for an untouched
    // Pokemon for the rest of the run. Every other move ignores it, so their key merely shifts.
    const tookBucket = this.effectsOn && att.kit?.hasCounter ? hpBucket(Math.max(0, Math.min(1, took))) : HP_BUCKETS - 1;
    const key = ((((((att.id * ID_SPAN + def.id) * 8 + board.w) * 8 + board.t) * 169 + (atk + 6) * 13 + spa + 6) * 2 + (burned ? 1 : 0)) * HP_BUCKETS + (this.falloffRule >= 1 && att.readsOwnHp ? hpBucket(hp) : HP_BUCKETS - 1)) * HP_BUCKETS + tookBucket;
    // LAST RESORT not yet ready (TOURNAMENT_LAST_RESORT): the same search over the list without
    // it, filed in its own caches so the key above needs no new factor. `lr` is the Pokemon's own
    // answer where the caller has one; without it the unit's static reach decides.
    const lrBlocked = this.lastResortOn && att.lastResortSlot >= 0 && !(lr ?? att.lrReach);
    const cache = lrBlocked ? (safe ? this.bestSafeNoLr : this.bestNoLr) : (safe ? this.bestSafe : this.best);
    let best = cache.get(key);
    if (best !== undefined) return best;
    best = NO_HIT;
    const fx = burned ? 2 : 0;
    const list = lrBlocked ? (safe ? att.safeAttacksNoLr : att.attacksNoLr) : (safe ? att.safeAttacks : att.attacks);
    // Body Press takes its stage from `calc` as the user's DEFENSE one (CHAMPIONS_RULES), which this
    // estimate does not know, so it is priced unboosted, as it always was -- never at the Attack stage.
    for (const slot of list) {
      const pressing = this.championsOn && att.moves[slot]?.key === "bodypress";
      best = this.better(best, this.moveHit(att, def, slot, board, pressing ? 0 : atk, spa, fx, hp, 0, took));
    }
    cache.set(key, best);
    return best;
  }

  better(best, hit) {
    return hit.frac > best.frac + 1e-9 || (hit.frac > 0 && Math.abs(hit.frac - best.frac) <= 1e-9 && hit.priority > best.priority) ? hit : best;
  }

  /**
   * Is this Pokemon on the ground RIGHT NOW?
   *
   * `unit.grounded` is a fact about the set and is shared by every Pokemon built from it;
   * Magnet Rise is a fact about one Pokemon for five turns, so it has to be asked here. Every
   * reader of `grounded` goes through this.
   */
  grounded(m) {
    if (!m || !m.u) return false;
    if (this.abilityOpsOn && m.levitateTurns > 0) return false;
    return Boolean(m.u.grounded);
  }

  speedOf(unit, w, tailwind, stage) {
    const key = ((unit.id * 8 + w) * 2 + (tailwind ? 1 : 0)) * 13 + stage + 6;
    let speed = this.speeds.get(key);
    if (speed === undefined) {
      const mon = unit.mon;
      speed = this.ev.engine.effectiveSpeed({ ...mon, speed_stage: clampStage((mon.speed_stage || 0) + stage) }, { weather: WEATHERS[w], tailwind });
      this.speeds.set(key, speed);
    }
    return speed;
  }

  speed(m, board) {
    // SPEED SWAP put somebody else's raw Speed on this Pokemon. The stage, the weather and a
    // Tailwind still apply to it, so the swap is folded in as the ratio between the two raw
    // numbers rather than replacing the finished figure.
    const swapped = this.abilityOpsOn && m.speedSwap > 0
      ? m.speedSwap / Math.max(1, this.speedOf(m.u, 0, false, 0)) : 1;
    const base = this.speedOf(m.u, board.w, board.tw[m.s] > 0, m.spe) * swapped;
    // Paralysis halves Speed. As an expectation it halves the share of it that is paralysed,
    // which is also what makes Nuzzle and Thunder Wave worth anything to the planner: before
    // this they inflicted a condition that did not slow anybody down.
    // Not a paralysis the board arrived with: `speedOf` read it off the prepared unit, which the
    // calculator built with "Paralyzed" on it and already halved (engine.js, the Speed
    // modifiers). `bakedStatus` is how the two representations stay out of each other's way.
    //
    // V582: and a Quick Feet holder is never slowed by one -- the game's second sentence -- so
    // the term is dropped for it rather than being cancelled afterwards.
    const par = m.k?.paraSpeedProof ? 0 : (m.bakedStatus === "par" ? 0 : (m.st?.par || 0));
    let speed = this.effectsOn && par > 0 ? base * (1 - 0.5 * par) : base;
    // V582: a status condition is worth half again as much Speed to a Quick Feet holder. Only
    // the share this engine OWNS: a condition the board arrived with is already in `base`,
    // because `unitFor` put it on `mon.status` and `engine.js` applied the Ability to it, so
    // counting it again would hand a board-burned holder 2.25x. `statusShare` excludes it the
    // same way `par` above does.
    if (this.effectsOn && m.k?.quickFeet) {
      speed *= speedGain(statusShare(m.st, m.bakedStatus), this.quickFeetOn);
    }
    // UNBURDEN (ITEM_TRIGGERS): twice as fast for the rest of this stay once the item it held
    // is used or lost. After every other term, as a plain doubling: the calculator chains it with
    // the rest (`engine.js effectiveSpeed`), and the only terms it could round against -- a
    // Choice Scarf, an Iron Ball -- are items, which a Pokemon with this flag no longer holds.
    if (this.itemTriggersOn && m.unburden) speed *= UNBURDEN_SPEED;
    return speed;
  }

  /** The Speed a unit has as it comes in (a Mega Stone holder's base form). */
  entrySpeedOf(unit) {
    return unit.entrySpeed ?? this.speedOf(unit, 0, false, 0);
  }

  /** The most damage a Pokémon's best attack does to any of these (a share of their HP). */
  threatTo(foe, list, board) {
    let danger = 0;
    for (const own of list) if (alive(own)) danger = Math.max(danger, Math.min(own.hp, this.strike(foe.u, own.u, board, foe.atk, foe.spa, false, foe.burn, foe.hp, foe.took || 0, this.lastResortReadyFor(foe)).frac));
    return danger;
  }

  // --- one Mega Evolution a side ---------------------------------------------------------

  /** Is this unit holding a Mega Stone that would turn it into another form? */
  megaHolder(unit) {
    return Boolean(unit && unit.base);
  }

  /**
   * What a holder gains by Mega-Evolving: the Top Lead optimizer's rule (mega_rule.mega_value)
   * -- the extra base stats over 8, plus 16 for an Ability the base form does not have (5 for
   * the same one) and 7 for a new typing. Static, so it is worked out once per unit.
   */
  megaValue(unit) {
    if (!this.megaHolder(unit)) return -1e9;
    if (unit._megaValue !== undefined) return unit._megaValue;
    const engine = this.ev.engine;
    const record = (mon) => engine.pokemon(mon.pokemon_name, mon.form_name) || {};
    const total = (mon) => {
      const stats = record(mon).stats || {};
      return ["hp", "attack", "defense", "sp_attack", "sp_defense", "speed"].reduce((sum, key) => sum + (Number(stats[key]) || 0), 0);
    };
    const baseTypes = (record(unit.base).types || []).join("/");
    const megaTypes = (record(unit.mon).types || []).join("/");
    const ability = compact(unit.mon.ability) && compact(unit.mon.ability) !== compact(unit.base.ability) ? 16 : 5;
    unit._megaValue = (total(unit.mon) - total(unit.base)) / 8 + ability + (megaTypes && megaTypes !== baseTypes ? 7 : 0);
    return unit._megaValue;
  }

  /** The stone holders among these indices, in the order given. */
  stoneHolders(idx, units) {
    return idx.filter((i) => this.megaHolder(units[i]));
  }

  /**
   * How many stone holders one bring may carry: one, unless the side has too few Pokémon
   * without a stone to fill the rest of the bring (mega_rule.allowed_stone_count).
   */
  allowedStones(units, size) {
    const withoutStone = units.filter((unit) => !this.megaHolder(unit)).length;
    return Math.max(1, size - withoutStone);
  }

  /**
   * Which holder of a bring Mega-Evolves, or -1 when it brings no stone
   * (mega_rule.committed_mega). A leading holder gets the optimizer's +7, since it can
   * Mega-Evolve on turn 1; ties go to the lower slot, so the answer is stable.
   */
  committedMega(idx, units, lead = []) {
    const leading = new Set(lead);
    let best = -1;
    let bestValue = 0;
    for (const i of idx) {
      if (!this.megaHolder(units[i])) continue;
      const value = this.megaValue(units[i]) + (leading.has(i) ? 7 : 0);
      if (best < 0 || value > bestValue + 1e-9) {
        best = i;
        bestValue = value;
      }
    }
    return best;
  }

  /**
   * A stone holder that is not the one Mega-Evolving, as its own base form: base stats,
   * base Ability, base Speed, the stone still in hand but doing nothing. Cached on the unit,
   * so its damage caches outlive a run like every other unit's.
   */
  baseFormUnit(unit) {
    if (!this.megaHolder(unit)) return unit;
    if (!unit.baseUnit) {
      const mon = unit.base;
      unit.baseUnit = {
        key: `${unit.key}|base`, mon, species: unit.species, form: mon.form_name,
        // The name and the sprite follow the item, so the base form needs none; `stone` is
        // what it is holding, for the results to say so.
        item: "", stone: unit.item || unit.mon.item || "",
        display: `${compact(unit.species)}|${compact(mon.form_name)}`,
        baseForm: mon.form_name, baseAbility: mon.ability,
      };
    }
    return this.prepare(unit.baseUnit);
  }

  /**
   * Our slots as the quick duels price them (TOURNAMENT_MEGA version 2): the form the one-Mega rule
   * leaves this slot in for the line-up that FIGHTS the duel, which is this slot alone -- so nothing
   * else is there to spend the stone and a holder duels as its own Mega. It is the same call the
   * games make for a bring (`membersOf`), asked about the one Pokémon in the duel, so the duel is a
   * property of the pair like the field it is fought on, and the column agrees with the Singles
   * matrix column for the same slot (`fixedPlan` of one of ours, which is this same question).
   * Version 1 committed one Mega over the whole TEAM, so a second holder duelled as its base form
   * with the stone in hand -- including the holder the recommended bring really Mega-Evolves.
   * Version 0 duels with the set as registered, which is what version 2 ends up fielding.
   * The results name the form each slot duelled as, whichever version is in force.
   */
  duelUnits(units) {
    if (this.megaRule >= 2) return units.map((_, i) => this.membersOf([i], units, [i]).get(i));
    if (this.megaRule < 1) return units.map((unit) => unit);
    const committed = this.committedMega(units.map((_, i) => i), units);
    return units.map((unit, i) => (i === committed ? unit : this.baseFormUnit(unit)));
  }

  /** These Pokémon as they play: one Mega at most, every other holder in its base form. */
  membersOf(idx, units, lead) {
    const committed = this.committedMega(idx, units, lead);
    return new Map(idx.map((i) => [i, i === committed ? units[i] : this.baseFormUnit(units[i])]));
  }

  // --- one game --------------------------------------------------------------------------

  /**
   * Our brings (or theirs): members lead first, then the back in team order.
   * A bring carries one Mega Stone, and the holder that gains the most Mega-Evolves; the
   * leads are then picked from the forms that really play, so a base form's own turn-1 kit
   * decides whether it leads.
   */
  plansFor(units) {
    const size = Math.min(this.bring, units.length);
    const allowed = this.allowedStones(units, size);
    const every = combinations(units.length, size);
    const kept = every.filter((idx) => this.stoneHolders(idx, units).length <= allowed);
    return (kept.length ? kept : every).map((idx) => {
      const opening = [...idx].sort((a, b) => units[b].kit.lead - units[a].kit.lead || a - b).slice(0, Math.min(this.active, size));
      const played = this.membersOf(idx, units, opening);
      const leads = [...idx].sort((a, b) => played.get(b).kit.lead - played.get(a).kit.lead || a - b).slice(0, Math.min(this.active, size)).sort((a, b) => a - b);
      const order = [...leads, ...idx.filter((i) => !leads.includes(i))];
      const members = order.map((i) => played.get(i));
      const mean = members.reduce((sum, u) => sum + this.speedOf(u, 0, false, 0), 0) / Math.max(1, members.length);
      return {
        idx, order, members, unitAt: played, leads: leads.length,
        leadKey: members.slice(0, leads.length).map((u) => u.id).join(","),
        // EVERY member it brings, in the order it brings them: a whole game depends on the two in
        // reserve as well, so a game cached by `leadKey` alone would be handed to a different bring
        // that happens to lead with the same pair (`cellFor`).
        bringKey: members.map((u) => u.id).join(","),
        mean,
      };
    });
  }

  /**
   * A line-up that is all leads (the lead matrix): these Pokémon and no one behind them.
   * The caller names them, so two stone holders can stand here -- one Mega-Evolves and the
   * other leads in its base form.
   */
  fixedPlan(units) {
    const idx = units.map((_, i) => i);
    const played = this.membersOf(idx, units, idx.slice(0, Math.min(this.active, units.length)));
    const members = idx.map((i) => played.get(i));
    const leads = Math.min(this.active, members.length);
    const mean = members.reduce((sum, u) => sum + this.speedOf(u, 0, false, 0), 0) / Math.max(1, members.length);
    return { idx, order: idx, members, unitAt: played, leads, leadKey: members.map((u) => u.id).join(","), mean };
  }

  fresh(unit, s, lead) {
    return {
      u: unit, k: unit.kit, s, hp: 1, spe: 0, atk: 0, spa: 0, sash: unit.kit.sash, berry: unit.kit.sitrus, out: false, kos: 0,
      // Disguise, still whole. Spent once and never again, like the sash beside it.
      busted: false,
      // CURSED BODY: which of its four moves is shut off, and for how many more turns.
      // -1 is none, which is what every Pokemon starts and almost all of them stay.
      disabledSlot: -1,
      disabledTurns: 0,
      // An Oran Berry still uneaten, and how much of a cure berry is left. `cure` is a SHARE
      // and not a flag, because a condition here is a probability and the berry is spent in
      // the same proportion: see `applyStatus`. Both are set whatever TOURNAMENT_BERRY says,
      // so a round trip through a described board is the same shape either way; with the rule
      // off nothing reads them.
      oran: unit.kit.oran > 0, cure: unit.kit.cures ? 1 : 0,
      // PP per move slot, from each move's own maximum, and whether the Leppa Berry is still
      // in hand (TOURNAMENT_PP). Seeded whatever the rule says, so a round trip through a
      // described board is the same shape either way; with the rule off nothing reads them.
      pp: (unit.moves || []).map((info) => Math.max(0, Math.trunc(Number(info?.pp) || 0))),
      leppa: Boolean(unit.kit.leppa),
      // A bit per move slot used since this Pokemon last came in (TOURNAMENT_LAST_RESORT).
      // Seeded whatever the rule says, like `pp`; with the rule off nothing reads it.
      used: 0,
      // Whether the resistance berry is still uneaten (TOURNAMENT_RBERRY).
      rberry: Boolean(unit.kit.rberry),
      // Set by a hit that took this Pokemon below half and consumed by `refill` at the end
      // of the same turn (TOURNAMENT_BAIL). Within-turn only, so it never has to survive a
      // round trip through a described board.
      bailing: false,
      // A pivot move has been used and this one leaves at the end of the turn, the same way
      // and through the same loop as a bail-out (TOURNAMENT_PIVOT).
      pivoting: false,
      pivotKeepsState: false,
      // MAGNET RISE: turns left off the ground. SPEED SWAP: a raw Speed that is not this
      // Pokemon's own. DESTINY BOND: it takes its killer with it. All three are per-POKEMON
      // and not per-unit, because a unit is shared between everything built from the same set.
      levitateTurns: 0,
      speedSwap: 0,
      destinyBond: false,
      flinch: false, guard: false, intimidated: false, lead,
      // Whether it protected on the turn just ended, so the next one cannot (TOURNAMENT_GUARD).
      // Set in `refill`, which is the one place `guard` is cleared.
      guardedLast: false,
      // CHAMPIONS_RULES: the protecting moves in an unbroken run (`guardChain`) and whether one
      // was used this turn (`stalled`); the move slot a Choice item holds it to (-1 for none);
      // that it switched in by choice this turn, so its first turn is still to come (`switchedIn`);
      // the turns of Taunt and Throat Chop still to run.
      guardChain: 0, stalled: false, choiceLock: -1, switchedIn: false, tauntTurns: 0, throatChop: 0,
      // CHAMPIONS_RULES: end-of-turn ticks left before a Hyper Beam's recharge turn is over
      // (`RECHARGE_TICKS`), and which protecting move is up this turn (`guardKind`: Spiky Shield
      // and the rest answer a contact move they stop, and four of them let a status move through).
      mustRecharge: 0, guardKind: "",
      // CHAMPIONS_RULES: the move it used last since it came in (`lastMove`, what an Encore
      // repeats), and the move an Encore holds it to with the turns of it still to run.
      lastMove: "", encoreMove: "", encoreTurns: 0,
      // CHAMPIONS_RULES, the moves of `champions-moves.js`. End-of-turn ticks left on a Perish
      // Song count (0: none) and on a Yawn's drowsiness; a Substitute's health as a share of its
      // user's max HP; and how its last move was used -- the action kind, the slot, and the side
      // and seat it was aimed at -- which is what Instruct has it do again. All scalars, for the
      // reason `charging` is one: `solver.js cloneState` copies a row with `{ ...m }`.
      perish: 0, drowsy: 0, subHp: 0, lastKind: 0, lastSlot: -1, lastAimS: -1, lastAimSeat: -1,
      allySwitchChain: 0, allySwitched: false,
      idle: 0, sleep: false, burn: false, helped: false, taunted: false, acted: 0, runTag: 0,
      // What this turn's own moves owe their user, paid in `endOfTurn` (`oweSelf`, `self_cost`).
      selfOwed: 0,
      // --- the compiled effects (TOURNAMENT_EFFECTS) ---------------------------------------
      // Defence stages. `def` was already READ when a hit was priced and written NOWHERE, so
      // every defensive stat change in the game was invisible; `spd` never existed at all.
      def: 0, spd: 0,
      // Damage taken THIS turn, as a share of this Pokemon's own max HP. Counter, Metal Burst and
      // Mirror Coat are priced from it; without it all three dealt exactly 0.
      took: 0,
      // Residual damage owed, settled in `endOfTurn`: poison, the weather chip, a contact
      // Ability's answer. Negative heals (Leftovers, Grassy Terrain, a draining move).
      resid: 0,
      // How much of its action this Pokemon still has when it acts. Set from the FROZEN run
      // state at the top of its action, never while another Pokemon is mid-move.
      outScale: 1,
      // The chance it has been made to flinch this turn, accumulated as independent chances.
      // Read through `freezeRun`, so a flinch caused inside a run of simultaneous actions cannot
      // reach the actions in that same run -- which is what keeps two twins even.
      flinchP: 0,
      // The status slot, as probabilities. A Pokemon carries ONE condition, so these can never
      // add up to more than 1 -- `applyStatus` is the only thing that writes them and it only
      // ever fills the share that is still free. `toxTurns` counts how long the bad poison has
      // been on, because that damage grows.
      // `cnf` is a VOLATILE and sits in the same object only for convenience: it is
      // deliberately absent from `statusFree`, because a confusion does not fill the major
      // status slot and must not block a burn.
      st: { brn: 0, psn: 0, tox: 0, par: 0, slp: 0, frz: 0, cnf: 0 },
      toxTurns: 0,
      // --- two-turn moves (TOURNAMENT_CHARGE) ----------------------------------------------
      // The move this Pokemon is part-way through, as a move KEY ("" when it is not charging),
      // and the slot it was used from. Scalars, not an object, because `solver.js cloneState`
      // shallow-copies a mon state and an object would be shared between search lines.
      charging: "", chargeSlot: -1,
      // WHICH foe the charge was aimed at. The move is locked to the target it was started
      // against, not re-chosen when it lands; -1 is a spread move or no target.
      chargeTarget: -1,
      // Away from the field while it charges (Fly, Dig, Dive, Bounce, Phantom Force): `deal`
      // refuses every hit on it, the same line that refuses a hit on a Protect.
      hidden: false,
      // A Power Herb is spent on the charge it pays for, so it can only do that once.
      herbUsed: false,
      // ...and a White Herb on the self-inflicted stat drop it refuses (TOURNAMENT_SELF_STAT).
      // The item itself is taken off the Pokemon when that happens, so this is the second lock
      // and not the only one: it holds for a caller that has the rule on and `abilityOpsOn`
      // off, where `setItem` declines to rebuild the unit.
      whiteHerbUsed: false,
      // ITEM_TRIGGERS: whether its held item has been used up (a Sash, a berry, a herb, a seed),
      // and whether Unburden is doubling its Speed for that. `itemGone` lasts the battle;
      // `unburden` lasts the stay (`leaveField`).
      itemGone: false,
      unburden: false,
      // CHARGE: "The user gains the Electric Boost status", which doubles its next Electric
      // move and is spent on it. A scalar for the same reason `charging` is one: `solver.js
      // cloneState` shallow-copies a row with `{ ...m }`, so an object would be shared between
      // search lines.
      charged: false,
      // COMMANDER (TOURNAMENT_COMMANDER): inside an allied Dondozo's mouth. A boolean and not a
      // reference to the Dondozo, for the reason `charged` is a scalar: a clone would keep
      // pointing at the PARENT line's Dondozo. Who the partner is is asked of the field.
      commanding: false,
      // Whether `enter` has run for it where it stands. Commander forms only between two that
      // have BOTH arrived: leads are seated before any of them enters, so without this a faster
      // Tatsugiri went into a Dondozo the log had not yet sent out.
      entryFired: false,
    };
  }

  // ---- V573: Commander (TOURNAMENT_COMMANDER) -------------------------------------------------

  /** The allied Dondozo standing beside `m`, or null. */
  commanderPartner(m, active) {
    for (const mate of active[m.s] || []) {
      if (mate && mate !== m && alive(mate) && compact(mate.u.species) === "dondozo") return mate;
    }
    return null;
  }

  /**
   * Put a Tatsugiri with Commander into the mouth of the Dondozo beside it, if the two stand
   * together and it is not in there already: Dondozo's five stats rise by 2 stages, once.
   * `boost: false` is for a board that already carries the stages (a rebuilt board says so).
   */
  formCommand(active, s, events, { boost = true } = {}) {
    if (!this.commanderOn) return;
    const row = active[s] || [];
    if (row.some((m) => m && m.commanding)) return;
    for (const m of row) {
      if (!m || !alive(m) || !m.k.commander || !m.entryFired) continue;
      const partner = this.commanderPartner(m, active);
      // Both have to have ARRIVED (`entryFired`), not merely be seated: see `fresh`.
      if (!partner || !partner.entryFired) continue;
      m.commanding = true;
      // Whatever it was doing is over: a Tatsugiri part-way through a two-turn move does not
      // finish it from inside Dondozo.
      m.charging = "";
      m.chargeSlot = -1;
      m.chargeTarget = -1;
      m.hidden = false;
      const moved = [];
      if (boost) {
        for (const stat of ["atk", "def", "spa", "spd", "spe"]) {
          const before = Number(partner[stat]) || 0;
          partner[stat] = clampStage(before + 2);
          if (partner[stat] !== before) moved.push({ stat, by: partner[stat] - before, to: partner[stat] });
        }
      }
      events?.push({ s, kind: "commander", actor: m.u, target: partner.u,
        stages: moved.length ? [{ s, tag: partner.tag, moved }] : [] });
      return;
    }
  }

  /** A commanding Tatsugiri whose Dondozo is gone comes back out, at once. */
  commanderRelease(active, events) {
    if (!this.commanderOn) return;
    for (let s = 0; s < 2; s += 1) {
      for (const m of active[s] || []) {
        if (!m || !m.commanding) continue;
        if (alive(m) && this.commanderPartner(m, active)) continue;
        m.commanding = false;
        if (alive(m)) events?.push({ s, kind: "commanderend", actor: m.u });
      }
    }
  }

  /** Neither half of a Commander pair can switch out. */
  commandLocked(m, active) {
    if (!this.commanderOn || !m) return false;
    if (m.commanding) return true;
    return compact(m.u.species) === "dondozo"
      && (active[m.s] || []).some((mate) => mate && mate !== m && mate.commanding && alive(mate));
  }

  /**
   * A Pokémon comes in: its weather or terrain, and its Intimidate.
   * A Mega Stone holder is still its base form here, so Intimidate reads the base form's
   * Ability on both sides (Mega Salamence lowers Attack; Mega Mawile's Hyper Cutter still
   * blocks it). It Mega-Evolves during the turn, and the Mega's Ability takes it from there.
   */
  enter(m, active, board, events) {
    if (board) this.currentBoard = board;
    const k = m.k;
    // It has arrived where it stands (TOURNAMENT_COMMANDER reads this; see `fresh`).
    m.entryFired = true;
    // Nothing has been used since it came in (TOURNAMENT_LAST_RESORT). Every arrival passes
    // through here and a Mega Evolution does not, so the Fake Out of its first turn survives it.
    m.used = 0;
    if (k.weather) {
      board.w = WEATHERS.indexOf(k.weather);
      board.wt = this.fieldLength(m.u, k.weather);
      events?.push({ s: m.s, kind: "weather", actor: m.u, value: k.weather });
    }
    if (k.terrain) {
      board.t = TERRAINS.indexOf(k.terrain);
      board.tt = this.fieldLength(m.u, null);
      events?.push({ s: m.s, kind: "terrain", actor: m.u, value: k.terrain });
    }
    // TERRAIN SEEDS (ITEM_TRIGGERS): the terrain it just set, or the one it walked into.
    this.seedsFire(active, board, events);
    this.takeHazards(m, board, events);
    if (this.abilityOpsOn) {
      // CURIOUS MEDICINE wipes its own side's stat stages as it arrives.
      if (k.entryClearStages) {
        const row = k.entryClearStages === "allies" || k.entryClearStages === "ally"
          ? (active[m.s] || []).filter((x) => x && x !== m) : (active[m.s] || []);
        for (const at of row) {
          if (!alive(at)) continue;
          at.atk = 0; at.spa = 0; at.spe = 0; at.def = 0; at.spd = 0;
        }
        events?.push({ s: m.s, kind: "clearstages", actor: m.u });
      }
      // SCREEN CLEANER takes the screens off BOTH sides as it arrives. On the BOARD now: it used
      // to blank `solverField`, which is the static side-channel, so the sweep lasted for the
      // whole Solver run rather than for the game -- and nothing could put a screen back up,
      // because nothing could put one up at all.
      if (k.entryScreenCleaner && board && board.sc) {
        if (board.sc[0] || board.sc[1]) {
          board.sc[0] = 0;
          board.sc[1] = 0;
          events?.push({ s: m.s, kind: "screenclean", actor: m.u });
        }
      }
    }
    this.raiseOnEntry(m, events);
    // HOSPITALITY (CHAMPIONS_RULES): on entry its partner gets back a quarter of its HP. Unknown
    // to the engine until now.
    if (this.championsOn && compact(m.u.mon.ability || "") === "hospitality") {
      const partner = (active[m.s] || []).find((x) => x && x !== m && alive(x));
      if (partner && partner.hp < 1) {
        const from = partner.hp;
        partner.hp = Math.min(1, partner.hp + 0.25);
        events?.push({ s: m.s, kind: "abilityhp", actor: partner.u, cause: "hospitality", from, to: partner.hp });
      }
    }
    // THE ABILITY IT HAS NOW (CHAMPIONS_RULES). A live board stands each Pokemon in its real
    // form -- the base form until it Mega-Evolves, the Mega after -- so a Mega Gyarados coming
    // back in has Mold Breaker and no Intimidate. `k.intimidate` is the Tournament Test's
    // answer, where a stone holder's unit is the Mega from the start and enters as its base.
    const intimidates = this.championsOn ? compact(m.u.mon.ability || "") === "intimidate" : k.intimidate;
    if (intimidates) this.intimidateFrom(m, active, events);
    // V573: Tatsugiri arriving beside a Dondozo, or a Dondozo arriving beside a Tatsugiri. Every
    // arrival passes through here, so both orders are caught by the one call.
    this.formCommand(active, m.s, events);
  }

  /**
   * A Pokemon that has just Mega-Evolved, arriving in its new form.
   *
   * Weather and terrain are set again, because that is the whole point: Mega Charizard Y's
   * Drought replaces the Rain a Drizzle holder put up a moment earlier. Intimidate is NOT fired
   * again when the Pokemon already had it before the stone was used -- Mega Salamence keeps
   * Salamence's, and lowering one Attack twice for a single entry is not what the game does.
   * Mega Manectric, which GAINS Intimidate, does fire it.
   */
  megaEnter(m, active, board, events, hadIntimidate) {
    const k = m.k;
    if (k.weather) {
      board.w = WEATHERS.indexOf(k.weather);
      board.wt = this.fieldLength(m.u, k.weather);
      events?.push({ s: m.s, kind: "weather", actor: m.u, value: k.weather });
    }
    if (k.terrain) {
      board.t = TERRAINS.indexOf(k.terrain);
      board.tt = this.fieldLength(m.u, null);
      events?.push({ s: m.s, kind: "terrain", actor: m.u, value: k.terrain });
      this.seedsFire(active, board, events);
    }
    if (k.intimidate && !hadIntimidate) this.intimidateFrom(m, active, events);
    // V573: Mega Tatsugiri gains its Ability by Mega Evolving, so this is where it first fires
    // -- the same rule the Companion's rollout follows (`_mega_evolve` re-runs the entry effects).
    this.raiseOnEntry(m, events);
  }

  /** The Attack drop itself, shared by an entry and a Mega Evolution. */
  intimidateFrom(m, active, events) {
    const source = this.championsOn ? m.u.mon : m.u.intimidateMon || m.u.mon;
    const lowered = [];
    // WHAT IT DID NOT DO IS ALSO NEWS. Intimidate hits BOTH foes, so a doubles log naming only
    // one of them reads as a bug -- and the commonest reason it names one is that the other
    // holds Inner Focus, Clear Body, Own Tempo or Oblivious and was legitimately immune.
    // Reported by a player as "why is Dragonite's Attack not lowered?", where that Dragonite
    // had Inner Focus (44.9% of them run it) and the engine was exactly right and said nothing.
    // Defiant, Competitive and Guard Dog turn it into a RAISE, which was equally silent.
    const unmoved = [];
    const raised = [];
    /** Every stage this entry really moved, by seat: what the page draws with. */
    const stages = [];
    for (const foe of active[1 - m.s]) {
      if (!alive(foe)) continue;
      // The form that stands (CHAMPIONS_RULES): a Mega Metagross has Tough Claws, not Clear
      // Body, and a Mega Gallade has Inner Focus. `u.base` is the base form even after the
      // Mega Evolution, so every Mega answered Intimidate with its base form's Ability.
      const target = this.championsOn ? foe.u.mon : foe.u.base || foe.u.mon;
      const ability = compact(target.ability);
      // BEHIND A SUBSTITUTE it is not reached at all, before any Ability is asked (CHAMPIONS_RULES;
      // Showdown's Intimidate stops at `target.volatiles['substitute']` and says "-immune").
      if (this.championsOn && foe.subHp > 0) { unmoved.push(foe.u); continue; }
      if (ability === "hypercutter" || ability === "mirrorarmor") { unmoved.push(foe.u); continue; }
      if (ability === "guarddog") {
        foe.atk = clampStage(foe.atk + 1);
        raised.push(foe.u);
        continue;
      }
      // WHITE HERB (ITEM_TRIGGERS): the drop LANDS and the herb puts it back. `intimidateOffsets`
      // answers for a herb holder as though the herb were a blocker -- the calculator's shortcut
      // for one damage line, and why the herb was never spent and the log said "was not
      // affected". Asked without the herb, the offsets are the real ones; `herbRestores` below
      // then spends it. A blocker Ability still blocks, and keeps the herb, as in the game.
      const herbHeld = this.itemTriggersOn && !foe.whiteHerbUsed && compact(target.item || "") === "whiteherb";
      // DEFIANT AND COMPETITIVE ANSWER THE DROP (CHAMPIONS_RULES): Intimidate lowers the
      // Attack first and the Ability raises a stat by two after it, each said on its own --
      // the engine's offsets net the two into one "+1", which read "its Attack rose".
      const answer = this.championsOn ? LOWERED_STAT_BOOST[ability] || null : null;
      const asked = answer ? { ...target, ability: "" } : target;
      const offsets = intimidateOffsets(source, herbHeld ? { ...asked, item: "" } : asked);
      if (!offsets.attack_stage && !offsets.sp_attack_stage) { unmoved.push(foe.u); continue; }
      // WHAT ACTUALLY MOVED, AND ON WHICH SEAT, carried beside the units. The event said only
      // WHO was intimidated, so the page could write the sentence and had nothing to draw with:
      // the Attack drop appeared on the tile when the whole turn finished rendering, and a
      // player reading the board reasonably concluded it had not happened yet. A step needs the
      // seat (`tag`) and the real offsets -- Contrary and Simple change them, so -1 is an
      // assumption and this is the measurement.
      const before = { atk: foe.atk, spa: foe.spa };
      foe.atk = clampStage(foe.atk + offsets.attack_stage);
      foe.spa = clampStage(foe.spa + offsets.sp_attack_stage);
      const moved = [];
      if (foe.atk !== before.atk) moved.push({ stat: "atk", by: foe.atk - before.atk, to: foe.atk });
      if (foe.spa !== before.spa) moved.push({ stat: "spa", by: foe.spa - before.spa, to: foe.spa });
      if (answer && offsets.attack_stage < 0) {
        for (const [field, by] of [["atk", answer[0]], ["spa", answer[1]]]) {
          if (!by) continue;
          const was = foe[field];
          foe[field] = clampStage(was + by);
          if (foe[field] !== was) moved.push({ stat: field, by: foe[field] - was, to: foe[field], cause: target.ability });
        }
      }
      if (moved.length) stages.push({ s: foe.s, tag: foe.tag, moved });
      if (offsets.attack_stage < 0) {
        lowered.push(foe.u);
        foe.intimidated = true;
      } else {
        raised.push(foe.u);
      }
      if (herbHeld) this.herbRestores(foe);
    }
    if (lowered.length) events?.push({ s: m.s, kind: "intimidate", actor: m.u, targets: lowered, stages });
    // ...and the herbs it spent, after the drop they answered.
    this.sayHerbs(active[1 - m.s], events);
    // Each stage once (CHAMPIONS_RULES): the list went on BOTH events, so a board with one
    // Pokemon lowered and one raised drew every chip twice. With something lowered, the raised
    // event carries only its own.
    const raisedStages = this.championsOn && lowered.length
      ? stages.filter((change) => raised.some((u) => active[1 - m.s].some((x) => x && x.u === u && x.tag === change.tag)))
      : stages;
    if (raised.length) events?.push({ s: m.s, kind: "intimidateraised", actor: m.u, targets: raised, stages: raisedStages });
    if (unmoved.length) events?.push({ s: m.s, kind: "intimidateblocked", actor: m.u, targets: unmoved });
  }

  /**
   * Damage from one hit: Focus Sash holds at 1% from full HP, Sitrus Berry heals 25% at half HP.
   * `partner`: the attacker hit its own partner, so a knockout is not the attacker's.
   * True when the hit landed.
   */
  /**
   * The share of the defender's HP this hit actually takes off.
   *
   * The expected share, which is what the Tournament Test wants: its games are scored by
   * comparing teams, and a comparison made on averages needs no repetition to be stable.
   * builder/solver.js replaces this with one that rolls to hit and then rolls the damage,
   * because a Solver is answering a different question -- whether a line WORKS, which turns on
   * whether a roll reaches a knockout and whether a 70% move lands at all.
   */
  rollHit(hit) {
    return hit.frac;
  }

  /**
   * What happens to a Pokemon the moment a move lands on it, beyond the damage.
   *
   * Unset here, so the Tournament Test behaves exactly as it always has. The Solver sets it, the
   * way it sets `rollHit`: it is playing one board out rather than comparing teams, so an Ability
   * that answers a hit -- Stamina raising its Defense -- changes what the rest of the line costs.
   */
  onHit = null;

  deal(att, target, hit, events, partner = false, pre = null, attackers = null, board = null) {
    // `target.hidden` is a Pokemon part-way through Fly, Dig, Dive, Bounce or Phantom Force: it
    // is not on the field to be hit. The narrowest seam for it -- every landed hit of every
    // caller passes through here, exactly as `target.guard` does for a Protect.
    // TAKEN IN BY AN ABILITY (CHAMPIONS_RULES): the hit is nothing, and the holder gains.
    if (this.championsOn && hit.frac <= 0 && alive(target) && !target.hidden && !target.guard
      && !(target.commanding && this.commanderOn)) {
      this.absorbs(att, target, att.u.moves[hit.slot >= 0 ? hit.slot : hit.moveSlot], events);
    }
    if (!target || target.out || target.hidden || hit.frac <= 0) return false;
    // AN ATTACKER THAT FELL PART-WAY THROUGH ITS OWN MOVE -- to a Rough Skin or a Rocky Helmet
    // after the second of three Surging Strikes -- lands nothing more (CHAMPIONS_RULES).
    if (this.championsOn && !alive(att)) return false;
    // ...and a Tatsugiri inside Dondozo's mouth (TOURNAMENT_COMMANDER), by the same door.
    if (target.commanding && this.commanderOn) return false;
    // A Protect stops it unless the move's own text says it can hit through one.
    if (target.guard && !(this.effectsOn && att.u.moves[hit.slot]?.bypassProtect)) {
      // SPIKY SHIELD, KING'S SHIELD, BANEFUL BUNKER, OBSTRUCT (CHAMPIONS_RULES): what the move
      // that stopped this one does to a contact attacker.
      if (this.championsOn) this.guardAnswer(att, target, att.u.moves[hit.slot >= 0 ? hit.slot : hit.moveSlot], events);
      return false;
    }
    let damage = this.hitDamage(att, hit, pre);
    // A SUBSTITUTE (CHAMPIONS_RULES) takes the hit in its holder's place: no berry is eaten, no
    // contact answers, no secondary lands, and the holder's health does not move. `"sub"` tells
    // the caller the move landed -- its recoil and its own stat drops still happen -- on the
    // substitute. A multi-hit move that breaks it hits the holder with the strikes left over.
    if (this.championsOn && target.subHp > 0 && att !== target
      && !this.passesSub(att, att.u.moves[hit.slot >= 0 ? hit.slot : hit.moveSlot])) {
      if (damage <= 0) return false;
      const left = this.hitSubstitute(att, target, hit, damage, events);
      if (!(left > 0)) return "sub";
      damage = left;
    }
    // THE BERRY IS EATEN BY THE HIT IT HALVED (TOURNAMENT_RBERRY). `hit.rberry` is the damage
    // engine's own answer to "was the berry what halved this one", so no type chart is
    // consulted here. Spent once the damage is known, which does not change this hit -- the
    // number already has the halving in it -- and makes every later one full.
    const rberryEaten = Boolean(this.resistBerryOn && hit.rberry && target.rberry);
    if (this.resistBerryOn && hit.rberry && target.rberry) target.rberry = false;
    // Said, and gone for the battle (ITEM_TRIGGERS): "The Occa Berry weakened the damage".
    if (rberryEaten) this.itemSpent(target, events, { what: "rberry", item: target.u.mon.item || "" });
    // EMERGENCY EXIT: the share before this hit, because the threshold has to be CROSSED and
    // not merely stood below -- a holder already under half must not bail out of every later
    // hit as well. Read here, before the damage is taken off.
    const wasAboveHalf = this.bailOn && target.k.emergencyExit && target.hp > 0.5;
    if (damage <= 0) return false;
    // DISGUISE, and before the sash: the hit does not land at all, so there is nothing for a
    // Focus Sash to survive. Capped at what it has left, exactly as the Companion caps it
    // (`_survival_adjust_damage`), so a Mimikyu already under an eighth goes down to the hit
    // that breaks the disguise.
    if (this.shieldOn && target.k.shield > 0 && !target.busted) {
      target.busted = true;
      damage = Math.min(target.hp, target.k.shield);
      events?.push({ s: target.s, kind: "disguise", actor: target.u, target: target.u });
    }
    if (target.sash && target.hp >= 0.999 && damage >= target.hp) {
      damage = target.hp - 0.01;
      target.sash = false;
      this.itemSpent(target, events, { what: "sash", item: target.u.mon.item || "Focus Sash" });
    } else if (this.abilityOpsOn && target.k.band && damage >= target.hp && alive(target)
      && this.effectRoll && this.effectRoll() < 0.1) {
      // FOCUS BAND: one hit in ten is survived on a sliver, from ANY health rather than only
      // from full -- which is the difference from the Sash above and why it cannot set the same
      // flag. Not consumed, as the Companion does not consume it either (`mcts/engine.py`).
      //
      // ROLLED, NEVER PRICED. Every other effect here is weighed as an expectation, and this one
      // must not be: "a tenth of a survival" on an HP axis is a Pokemon left standing at a
      // thousandth of a bar, and a Pokemon at a thousandth of a bar is ALIVE to every reader in
      // this engine and on the page -- nine times in ten a lie, and the live board feeds the
      // displayed HP straight back into the search as truth. With no roll to hand the search
      // simply prices the knockout, which is right nine times in ten and never invents a
      // Pokemon that is not there.
      damage = target.hp - 0.01;
    }
    // WHAT THE ATTACKER GETS BACK, settled here and not below, because the knockout branch
    // under this line RETURNS -- so a Giga Drain that knocked its target out gave its user
    // nothing at all, which is the normal case for a draining move and the opposite of what the
    // game does. Capped at the damage actually DEALT for the same reason: half of an overkill is
    // not half of what was taken off, and the uncapped figure was healing a Drain Punch user for
    // a bar the target never had.
    //
    // Credited to the owed pile like everything else, so nothing moves the board mid-turn.
    const dealtNow = Math.min(damage, target.hp);
    const intoOwn = target.k.maxHp / Math.max(1, att.k.maxHp);
    if (this.effectsOn && alive(att)) {
      const drain = (att.u.moves[hit.slot]?.fx || []).find((fx) => fx.op === "drain");
      if (drain) {
        // BIG ROOT gives a draining move back a third again as much (the Companion's 1.3).
        const rooted = this.abilityOpsOn && att.k.bigRoot ? 1.3 : 1;
        const drained = dealtNow * intoOwn * Math.max(0, Number(drain.fraction) || 0.5) * rooted;
        att.resid -= drained;
        this.chargeWhy(att, "drain", -drained);
      }
      // SHELL BELL gives an EIGHTH of what ANY hit dealt, draining or not.
      if (this.abilityOpsOn && att.k.shellBell) {
        const belled = (dealtNow * intoOwn) / 8;
        att.resid -= belled;
        this.chargeWhy(att, "shellbell", -belled);
      }
    }
    target.hp -= damage;
    if (target.hp <= 1e-9) {
      target.hp = 0;
      target.out = true;
      if (partner) {
        events?.push({ s: att.s, kind: "partnerko", actor: att.u, target: target.u, move: att.u.moves[hit.slot]?.name || "" });
        return true;
      }
      // DESTINY BOND: the Pokemon that just went down takes its killer with it.
      if (this.abilityOpsOn && target.destinyBond && alive(att)) {
        target.destinyBond = false;
        att.hp = 0;
        att.out = true;
        events?.push({ s: target.s, kind: "destinybond", actor: target.u, target: att.u });
      }
      att.kos += 1;
      events?.push({ s: att.s, kind: "ko", actor: att.u, target: target.u });
      // THE FALLEN STILL ANSWER (CHAMPIONS_RULES): Rough Skin, Iron Barbs and a Rocky Helmet
      // hurt whoever knocked their holder out, Static and Flame Body can still land, Toxic
      // Debris still scatters and Cursed Body can still disable. The knockout returned before
      // any of it, so finishing a Garchomp with a punch cost nothing.
      if (this.championsOn && this.effectsOn) {
        this.answerContact(att, target, hit, events, true);
        this.answerAnyHit(att, target, hit, board, true);
      }
      return true;
    }
    // MAGICIAN: the attacker takes the item off whatever it just damaged.
    if (this.abilityOpsOn && att.k.magician && alive(target) && alive(att)
      && target.u.mon.item && !att.u.mon.item && !target.k.itemProof) {
      const taken = target.u.mon.item;
      this.setItem(target, "");
      this.setItem(att, taken);
    }
    this.answerAnyHit(att, target, hit, board, false);
    // CURSED BODY shuts off the move that hit it. HERE and not in `answerContact`, which is
    // the contact-only path: this Ability answers ANY damaging move, and putting it there
    // meant a Rock Slide into a Cursed Body holder was perfectly safe.
    //
    // ROLLED, not priced: a move is either on the sheet next turn or it is not, and there is
    // no half of it to offer. The roll is the one a played turn lends the engine
    // (`effectRoll`); with none to hand -- the expectation engine, where this rule is off
    // anyway -- nothing happens, which is honest rather than a 30%-disabled move that no
    // action list can represent.
    // (Now in `answerAnyHit`, with Toxic Debris, so the knockout path can run them too.)
    // `attackers` is the attacking SIDE, not just `att`: Unnerve works from either seat.
    this.berry(target, attackers || [att]);
    // WEAKNESS POLICY (CHAMPIONS_RULES): a super-effective hit its holder survives raises its
    // Attack and Sp. Atk by two, and the policy is used up. Unknown to the engine until now --
    // two in three Armarouge carry one.
    if (this.championsOn && this.itemTriggersOn && alive(target) && compact(target.u.mon.item || "") === "weaknesspolicy") {
      const info = att.u.moves[hit.slot >= 0 ? hit.slot : hit.moveSlot];
      const types = target.k.types || [];
      if (info && types.length && this.ev.engine.typeEffectiveness(info.name, info.type, att.u.mon, target.u.mon, { types }) > 1) {
        const item = target.u.mon.item;
        this.raiseFor(target, "atk", 2, item);
        this.raiseFor(target, "spa", 2, item);
        this.itemSpent(target, events, { what: "policy", item });
      }
    }
    if (this.effectsOn) {
      // Counter, Metal Burst and Mirror Coat read this.
      target.took += damage;
      // ...and now it is below half, so it leaves at the end of the turn. Flagged rather
      // than moved: a Pokemon taken off the field in the middle of a turn breaks seat
      // rule 1, and `refill` is the one place that already moves Pokemon safely.
      if (wasAboveHalf && target.hp > 0 && target.hp <= 0.5) target.bailing = true;
      this.answerContact(att, target, hit, events);
      this.secondaries(att, target, hit, board, events);
      // AFTER the move's own ops, because the item is a floor under whatever they said and
      // `secondaries` never runs at all for a move with no ops.
      this.itemFlinch(att, target, att.u.moves[hit.slot]);
    }
    // `events` goes with it so an Ability that answers a hit can SAY so. Stamina has been raising
    // Archaludon's Defense correctly all along -- measured, four hits took 6.66%, 4.42%, 3.29%,
    // 2.77%, which is the Defense-stage ladder exactly -- and the log said nothing, so from the
    // outside it looked as though nothing happened.
    if (this.onHit) this.onHit(target, att, hit, events);
    return true;
  }

  /**
   * The share of its max HP a landed hit takes off its target, before anything on the target's
   * side answers it: the roll, what the attacker has left of its action, and a burn. Split out of
   * `deal` unchanged, so a Substitute can be handed the same number (CHAMPIONS_RULES).
   */
  hitDamage(att, hit, pre) {
    let damage = this.rollHit(hit);
    // What the attacker has left of its action. A Pokemon with a 30% chance of flinching does
    // 70% of what it would have done -- the same multiplication accuracy has always used, applied
    // at the one place every landed hit passes through.
    if (this.effectsOn && att.outScale < 1) damage *= Math.max(0, att.outScale);
    // A burn halves what a physical move does, in proportion to how burned its user is. Read
    // from the FROZEN run, like `outScale` and `pre.atk` before it: a burn landed by the first
    // action of a run must not reach the second one, or the two stop being simultaneous.
    // ...and NOT a burn the board arrived with. `bakedStatus` says the condition was handed to
    // the damage CALCULATOR as well (`Solver.unitFor` -> `mon.status = "Burned"`), and the
    // calculator halves a burned physical attack itself -- and knows the two exceptions this
    // line does not, Guts and Facade. Halving again here would price a board-burned attacker at
    // a quarter and would halve Facade. A burn LANDED during the run has no baked side, so this
    // is the only halving it gets.
    // V583: ...or a burn a TWIN has handed to it, which is the same fact and was not possible
    // before. Without this the twin and this line halve the same burn twice -- measured, a
    // Facade user's hit read 0.1732 where the board's answer is 0.3463.
    const burn = att.bakedStatus === "brn" || burnWasHandedToTheCalculator(att.u, this.midRunDamageOn)
      ? 0 : ((pre || att).st?.brn || 0);
    if (this.effectsOn && burn > 0 && att.u.moves[hit.slot]?.physical) {
      damage *= 1 - 0.5 * burn;
    }
    return damage;
  }

  /** How many times this move strikes: a fixed count, else the damage engine's reading of 2-5. */
  hitsOf(att, info) {
    if (!info) return 1;
    if (info.hits > 0) return Math.min(10, info.hits);
    const range = info.hitRange;
    if (!range) return 1;
    const ability = compact(att?.u?.mon?.ability || "");
    if (ability === "skilllink") return Math.trunc(range[1]);
    if (compact(att?.u?.mon?.item || "") === "loadeddice") return Math.max(Math.trunc(range[0]), Math.trunc(range[1]) - 1);
    return 3;
  }

  /**
   * A SUBSTITUTE TAKES A HIT (CHAMPIONS_RULES). `damage` is what the hit would have taken off its
   * holder, a share of the holder's max HP -- the substitute's own health is on the same scale.
   * It takes all of it up to what it has left; a multi-hit move that breaks it hits the holder
   * with the strikes still to come, which is the number returned (0: nothing gets through).
   *
   * Recoil and a drain are worked out from what the substitute took, as the game does
   * (`hit.subSelf`, read by `selfShare`); a Life Orb costs its tenth whatever it hit.
   */
  hitSubstitute(att, target, hit, damage, events) {
    const info = att.u.moves[hit.slot >= 0 ? hit.slot : hit.moveSlot];
    // A resist berry halved the number, and a substitute does not eat one: the full hit.
    const full = this.resistBerryOn && hit.rberry && target.rberry ? damage * 2 : damage;
    const n = hit.dart ? 1 : this.hitsOf(att, info);
    const per = full / n;
    const had = target.subHp;
    const breaksOn = per > 0 ? Math.ceil(had / per - 1e-9) : n + 1;
    const intoSub = Math.min(full, had);
    const left = breaksOn < n ? (n - breaksOn) * (damage / n) : 0;
    target.subHp = had - intoSub <= 1e-9 ? 0 : had - intoSub;
    const self = this.selfShare(hit);
    const orb = compact(att.u.mon.item || "") === "lifeorb" ? Math.min(self, LIFE_ORB) : 0;
    hit.subSelf = orb + Math.max(0, self - orb) * Math.min(1, (intoSub + left) / Math.max(1e-9, full));
    hit.subTook = true;
    if (this.effectsOn && alive(att)) {
      const drain = (info?.fx || []).find((fx) => fx.op === "drain");
      if (drain) {
        const rooted = this.abilityOpsOn && att.k.bigRoot ? 1.3 : 1;
        const drained = intoSub * (target.k.maxHp / Math.max(1, att.k.maxHp)) * Math.max(0, Number(drain.fraction) || 0.5) * rooted;
        att.resid -= drained;
        this.chargeWhy(att, "drain", -drained);
      }
    }
    events?.push({ s: target.s, kind: target.subHp > 0 ? "subhit" : "subbroke", actor: target.u, user: att.u, move: info?.name || "" });
    return left;
  }

  /**
   * An Ability that takes a move in (`ABSORB`): Volt Absorb heals, Lightning Rod raises Sp. Atk,
   * Flash Fire powers up its own Fire moves until it leaves. Mold Breaker walks through it --
   * the damage engine prices that hit, so it never reaches here. True when the move was taken.
   */
  absorbs(att, target, info, events = null) {
    if (!this.championsOn || !info || !alive(target) || att === target || att.u.moldBreaker) return false;
    const key = compact(target.u.mon.ability || "");
    const take = ABSORB[key];
    if (!take || take.type !== info.type) return false;
    const ability = target.u.mon.ability;
    if (take.heal) {
      const from = target.hp;
      target.hp = Math.min(1, target.hp + take.heal);
      if (target.hp > from) events?.push({ s: target.s, kind: "abilityhp", actor: target.u, cause: key, from, to: target.hp });
      else events?.push({ s: target.s, kind: "absorbed", actor: target.u, ability, move: info.name });
    } else if (take.stat) {
      const was = target[take.stat] || 0;
      this.raiseFor(target, take.stat, take.by, ability);
      if ((target[take.stat] || 0) === was) events?.push({ s: target.s, kind: "absorbed", actor: target.u, ability, move: info.name });
    } else if (take.flash) {
      target.flashFire = true;
      events?.push({ s: target.s, kind: "flashfire", actor: target.u, ability });
    }
    target.absorbedNow = true;
    return true;
  }

  /**
   * LIGHTNING ROD and STORM DRAIN draw a single-target Electric or Water move -- an ally's too
   * -- to their holder (CHAMPIONS_RULES). Follow Me and Rage Powder come first; Snipe Shot,
   * Stalwart and Propeller Tail ignore it. `sides` is both rows: foes first.
   */
  drawnTo(m, aim, info, sides) {
    const want = DRAWS[info?.type || ""];
    if (!this.championsOn || !want || !aim || (this.effectsOn && info.ignoreRedirect)) return aim;
    if (compact(aim.u.mon.ability || "") === want) return aim;
    for (const row of sides) {
      for (const x of row || []) {
        if (!x || x === m || !alive(x) || x.hidden || (x.commanding && this.commanderOn)) continue;
        if (compact(x.u.mon.ability || "") === want) return x;
      }
    }
    return aim;
  }

  /**
   * TOXIC DEBRIS and CURSED BODY: the two answers to ANY damaging hit, contact or not. `fallen`
   * is a holder the hit knocked out, which still answers (CHAMPIONS_RULES).
   */
  answerAnyHit(att, target, hit, board, fallen = false) {
    const standing = fallen || alive(target);
    // TOXIC DEBRIS lays Toxic Spikes on whoever hit it with a PHYSICAL move.
    const debris = target.k.hazardOnDamage;
    if (this.hazardsOn && debris && board && att.u.moves[hit.slot]?.physical && standing) {
      const at = att.s;
      const have = hazardLayers(board.hz[at], debris.hazard);
      if (have < debris.max) board.hz[at] = setHazardLayers(board.hz[at], debris.hazard, have + 1);
    }
    // CURSED BODY shuts off the move that hit it. Not in `answerContact`, which is the
    // contact-only path: this Ability answers ANY damaging move, and putting it there meant a
    // Rock Slide into a Cursed Body holder was perfectly safe.
    //
    // ROLLED, not priced: a move is either on the sheet next turn or it is not, and there is
    // no half of it to offer. The roll is the one a played turn lends the engine
    // (`effectRoll`); with none to hand -- the expectation engine, where this rule is off
    // anyway -- nothing happens, which is honest rather than a 30%-disabled move that no
    // action list can represent.
    const curse = target.k.disableOnDamage;
    if (this.abilityOpsOn && curse && curse.chance > 0 && alive(att) && att.disabledTurns <= 0
      && hit.slot >= 0) {
      const curseRoll = this.effectRoll;
      if (curseRoll && curseRoll() < curse.chance) {
        att.disabledSlot = hit.slot;
        att.disabledTurns = curse.turns;
        att.cursedBy = target.u;
      }
    }
  }

  /**
   * CONTACT DAMAGE PAID AT ONCE (CHAMPIONS_RULES): "The opposing Dragonite was hurt by
   * Garchomp's Rough Skin!" straight after the hit, and a knockout there and then -- not an
   * owed share settled at the end of the turn, where a Leftovers could net it away.
   */
  contactHurt(att, cause, share, by, events) {
    if (!(share > 0) || !alive(att)) return;
    const from = att.hp;
    att.hp = Math.max(0, att.hp - share);
    events?.push({ s: att.s, kind: "contacthurt", actor: att.u, by, cause, from, to: att.hp });
    if (att.hp <= 1e-9) {
      att.hp = 0;
      att.out = true;
    }
  }

  /**
   * What a contact move costs its user: Rough Skin, Iron Barbs and Rocky Helmet.
   *
   * OWED, never paid here. Taking HP off the attacker in the middle of a turn can knock it out
   * mid-turn, and that moves the other side's targets -- the recorded failure took a mirror from
   * 50.00 to 46.44 for exactly this reason. `endOfTurn` settles it, walking both sides the same way.
   */
  answerContact(att, target, hit, events = null, fallen = false) {
    const info = att.u.moves[hit.slot];
    if (!info?.contact || !alive(att)) return;
    // A holder the hit knocked out still answers (CHAMPIONS_RULES; see `deal`).
    const standing = (x) => alive(x) || (fallen && x === target);
    // MAGIC GUARD IS NOT HURT BY TOUCHING IT (V579): a Rocky Helmet, Rough Skin and Iron Barbs
    // all take HP without attacking, so the holder of the Ability pays none of it. Only the
    // DAMAGE is spared -- Flame Body, Static and Poison Point below still land their condition,
    // because the Ability stops what is taken and not what is applied.
    const share = att.k?.magicGuard ? 0 : (target.k.contactAnswer || 0);
    // Which of the two it was. `contactHelmet` is the helmet's part of the total above, so the
    // remainder is the Ability's -- and a Pokemon carrying a Rocky Helmet AND Rough Skin charges
    // both, which is a sentence that names both.
    const helmet = Math.min(share, target.k.contactHelmet || 0);
    if (this.championsOn) {
      // The Ability, then the item, each its own line (CHAMPIONS_RULES; `contactHurt`).
      const barbs = compact(target.u.mon.ability || "") === "ironbarbs" ? "ironbarbs" : "roughskin";
      this.contactHurt(att, barbs, share - helmet, target.u, events);
      this.contactHurt(att, "helmet", helmet, target.u, events);
      // A Sitrus Berry answers the drop at once, as it does a hit.
      if (alive(att) && share > 0) this.berry(att, [target]);
    } else {
      if (share > 0) att.resid += share;
      this.chargeWhy(att, "helmet", helmet);
      this.chargeWhy(att, "roughskin", share - helmet);
    }
    if (!this.abilityOpsOn) return;
    // FLAME BODY, STATIC, POISON POINT (`on_hit_status_attacker`) -- the biggest Ability in
    // the library at 329 appearances, and inert until now: the op has been shipped in
    // `move-effects.json` all along and nothing read it. A 30% burn is 0.3 of a burn here,
    // the same expectation every other chance in this engine is (see `applyStatus`).
    //
    // Shield Dust and a Covert Cloak answer secondaries, not an Ability's own contact answer,
    // so they are deliberately not consulted -- `contactAnswer` above does not consult them
    // either, and Rough Skin hurts through both.
    const theirs = target.k.contactStatus;
    if (theirs && theirs.chance > 0 && standing(target) && alive(att)) {
      this.applyStatus(att, theirs.status, theirs.chance, target);
    }
    // POISON TOUCH, the mirror: the ATTACKER's Ability statuses what it touched.
    const ours = att.k.touchStatus;
    if (ours && ours.chance > 0 && alive(target) && alive(att)) {
      this.applyStatus(target, ours.status, ours.chance, att);
    }
    // PICKPOCKET: touching it costs the attacker its item, if the thief has a free hand.
    if (this.abilityOpsOn && target.k.pickpocket && alive(target) && alive(att)
      && att.u.mon.item && !target.u.mon.item && !att.k.itemProof) {
      const taken = att.u.mon.item;
      this.setItem(att, "");
      this.setItem(target, taken);
    }
    // MUMMY: touching it makes the attacker a Mummy too.
    const spread = target.k.contactAbility;
    if (spread && alive(target) && alive(att)) this.setAbility(att, spread);
    // GOOEY: touching it costs the attacker a stage of Speed.
    const drop = target.k.contactStage;
    if (drop && drop.amount && drop.chance > 0 && standing(target) && alive(att)) {
      this.shiftStages(att, [drop.stat], drop.amount * drop.chance);
    }
  }

  /**
   * TRICK AND SWITCHEROO under CHAMPIONS_RULES: the user and its target trade held items. Fails
   * when neither holds one, when either holds a Mega Stone (the game will not let one go) and
   * against Sticky Hold. Each item's Start runs on its new holder, so a Choice item's lock is gone
   * from both -- one that receives a Choice item is locked by its NEXT move -- and Unburden wakes
   * on a Pokemon that lost an item and got none back. Said after the move's own line, in the
   * game's words: "X switched items with its target!", then "Y obtained one Z." for each.
   */
  swapItems(m, target, later = null) {
    if (!this.abilityOpsOn || !alive(m) || !alive(target)) return false;
    if (this.swapRefused(m, target)) return false;
    const mine = m.u.mon.item || "";
    const theirs = target.u.mon.item || "";
    if (this.setItem(m, theirs) === null) return false;
    if (this.setItem(target, mine) === null) {
      this.setItem(m, mine);
      return false;
    }
    for (const [x, had, got] of [[m, mine, theirs], [target, theirs, mine]]) {
      // The new item's Start: a Choice item's lock is gone, and the next move sets a new one.
      x.choiceLock = -1;
      // Holding nothing now is holding nothing for the rest of the battle unless handed more.
      x.itemGone = !got;
      if (got) x.unburden = false;
      else if (had && compact(x.u.mon.ability || "") === "unburden") x.unburden = true;
    }
    later?.push({ s: m.s, tag: m.tag, kind: "trick", actor: m.u, target: target.u, targetS: target.s,
      targetTag: target.tag, gave: mine, got: theirs });
    if (mine) later?.push({ s: target.s, tag: target.tag, kind: "obtained", actor: target.u, item: mine });
    if (theirs) later?.push({ s: m.s, tag: m.tag, kind: "obtained", actor: m.u, item: theirs });
    return true;
  }

  /**
   * Whether the game refuses Trick or Switcheroo between these two: neither holds anything, the
   * target's Sticky Hold, or a Mega Stone on either side. The Solver's `swapValue` asks the same
   * question, so a swap the turn refuses is never priced as one that lands.
   *
   * A STONE IS HELD IN TWO PLACES. Before its holder Mega Evolves the unit carries it as `stone`
   * and its item field is EMPTY; only the evolved unit holds it as the item. Reading the item
   * field alone let Trick hand a Choice Scarf to a Charizard and take nothing -- a Charizardite Y
   * the game never lets go of, and a Charizard that then could not Mega Evolve.
   */
  swapRefused(m, target) {
    const mine = m.u.mon.item || "";
    const theirs = target.u.mon.item || "";
    if (!mine && !theirs) return true;
    if (target.k.itemProof) return true;
    const stone = (x, item) => Boolean(x.u.stone) || (Boolean(item) && this.ev.engine.isMegaStone(item));
    return stone(m, mine) || stone(target, theirs);
  }

  /**
   * Which protecting move this action is (CHAMPIONS_RULES): the registry's `protect` op names it
   * -- "protect" for Protect and Detect, "spikyshield", "kingsshield" and so on. A planner's
   * "Protect" names no slot, so it is the first protecting move the Pokemon has.
   */
  guardKindOf(m, a) {
    const info = (a.slot >= 0 ? m.u.moves[a.slot] : null)
      || m.u.moves.find((x) => x?.name && x.name === a.move)
      || m.u.moves.find((x) => x && this.protectMoves.has(x.key));
    const op = (info?.fx || []).find((fx) => fx?.op === "protect");
    return String(op?.kind || info?.key || "protect");
  }

  /**
   * WHAT A PROTECTING MOVE DOES TO A CONTACT MOVE IT STOPPED (CHAMPIONS_RULES, `GUARD_CONTACT`):
   * an eighth of the attacker's max HP for Spiky Shield (none from a Magic Guard holder, which
   * no indirect damage touches), a stage off for King's Shield, Obstruct and Silk Trap -- the
   * other side's drop, so Clear Body, Defiant and a White Herb answer it -- and a poison or a
   * burn for Baneful Bunker and Burning Bulwark, which an immunity refuses as it refuses any.
   * Once per move per target: a stopped move reaches `deal` once for each Pokemon it was aimed at.
   */
  guardAnswer(att, target, info, events = null) {
    if (!this.championsOn || !info?.contact || !alive(att) || !target) return;
    const answer = GUARD_CONTACT[target.guardKind || ""];
    if (!answer) return;
    if (answer.hurt) {
      if (att.k?.magicGuard) return;
      const maxHp = Math.max(1, Number(att.k?.maxHp) || 1);
      this.contactHurt(att, target.guardKind, Math.max(1, Math.floor(maxHp * answer.hurt)) / maxHp, target.u, events);
      if (alive(att)) this.berry(att, [target]);
    } else if (answer.stat) {
      this.shiftStages(att, [answer.stat], answer.by);
      this.sayHerbs([att], events);
    } else if (answer.status) {
      this.applyStatus(att, answer.status, 1, target);
    }
  }

  /**
   * KNOCK OFF and THIEF under CHAMPIONS_RULES. A Mega Stone cannot be taken (the Pokemon can use
   * it), Sticky Hold keeps its item, and a user knocked out by the hit's own Rocky Helmet takes
   * nothing. The loss is said, and it wakes Unburden. Thief needs a free hand.
   */
  takeItem(att, target, op, events = null) {
    if (!this.abilityOpsOn || !alive(att) || !target || target.k.itemProof) return;
    const item = target.u.mon.item || "";
    if (!item || this.ev.engine.isMegaStone(item)) return;
    if (op === "steal_item" && att.u.mon.item) return;
    const before = target.u;
    if (this.setItem(target, "") === null) return;
    if (op === "steal_item") this.setItem(att, item);
    events?.push({ s: att.s, kind: op === "steal_item" ? "stole" : "knockoff", actor: att.u, target: before, item });
    target.itemGone = true;
    if (compact(target.u.mon.ability || "") === "unburden") target.unburden = true;
  }

  /**
   * The secondary effects of the move that just landed, as expectations.
   *
   * A 30% burn is three tenths of a burn, not a coin flip: `p` scales what the effect DOES. That
   * is what keeps a team's score against itself exactly 50 -- a sampled effect lands on whichever
   * hit happens to be nth in a shared stream, so swapping the two seats gives the same hits
   * different numbers.
   */
  secondaries(att, target, hit, board = null, events = null) {
    const info = att.u.moves[hit.slot];
    const list = info?.fx;
    if (!list || !alive(target)) return;
    if (att.k.sheerForce || target.k.secondaryProof) {
      // KNOCK OFF'S AND THIEF'S ITEM ARE NOT SECONDARY EFFECTS (CHAMPIONS_RULES): Sheer Force,
      // Shield Dust and a Covert Cloak leave them alone, so a Covert Cloak is knocked off.
      if (this.championsOn) {
        for (const fx of list) {
          if (fx.op === "remove_item" || fx.op === "steal_item") this.takeItem(att, target, fx.op, events);
        }
      }
      return;
    }
    // THE SAME TWO LAYERS AS `runEffectOps`, AND FOR THE SAME REASON.
    //
    // A TURN BEING PLAYED rolls: the secondary happens or it does not, once, and then it is a
    // fact at FULL strength. Pricing it as a fraction instead reaches `shiftStages`, which
    // spends WHOLE stages and banks the rest -- so a 30% Attack drop moved nothing visible and
    // quietly left -0.30 on the carry. Two of those, and the next Bulk Up put Defense up by one
    // and Attack by NOTHING, because its +1 went into paying the carry off. With both stats
    // carrying, the whole move vanished: `did` stays empty and the log says only
    // "Corviknight used Bulk Up", with no effect after it. That is the bug this fixes.
    //
    // A SEARCH does not roll -- it prices -- so with no roll lent `p` is the chance exactly as
    // before and every expectation this engine is built on is unchanged.
    const roll = this.effectRoll;
    for (const fx of list) {
      const chance = Math.max(0, Math.min(1, (Number(fx.chance) || 100) / 100));
      if (chance <= 0) continue;
      if (roll && roll() >= chance) continue;
      const p = roll ? 1 : chance;
      // KNOCK OFF and THIEF are DAMAGING moves, so their registry ops arrive HERE and not in
      // `runEffectOps` -- the same trap Cursed Body fell into. Trick and Switcheroo are status
      // moves and are handled there; these two are handled here, and both call `setItem`.
      if (this.championsOn && (fx.op === "remove_item" || fx.op === "steal_item")) {
        this.takeItem(att, target, fx.op, events);
        continue;
      }
      // THROAT CHOP (CHAMPIONS_RULES, `champions-moves.js`): no sound move for the rest of this
      // turn and the whole of the next. Reached only by a hit that landed on a Pokemon still
      // standing, past Sheer Force, Shield Dust and a Covert Cloak -- the games' own conditions.
      if (fx.op === "throat_chop") {
        if (this.championsOn) target.throatChop = THROAT_CHOP_TICKS;
        continue;
      }
      if (fx.op === "remove_item") {
        if (this.abilityOpsOn && !target.k.itemProof && target.u.mon.item) this.setItem(target, "");
        continue;
      }
      if (fx.op === "steal_item") {
        if (this.abilityOpsOn && !target.k.itemProof && target.u.mon.item && !att.u.mon.item) {
          const taken = target.u.mon.item;
          this.setItem(target, "");
          this.setItem(att, taken);
        }
        continue;
      }
      if (fx.op === "clear_screen") {
        // BRICK BREAK, PSYCHIC FANGS (93.6% of the Metagross that bring it) and RAGING BULL
        // (88.8% of Tauros-Paldea) break the screens on the side they hit -- and they are
        // DAMAGING, so their ops arrive here and never reach `runEffectOps`, the same trap Dire
        // Claw and Knock Off were in. The move still does its damage THROUGH the screen it is
        // breaking, which is why this runs after the hit rather than before it.
        if (this.fieldTurnsOn && board && board.sc && target) {
          const kind = String(fx.screen || "");
          const at = target.s === 1 ? 1 : 0;
          if (SCREEN_KINDS.includes(kind) && screenTurns(board.sc[at], kind) > 0) {
            board.sc[at] = setScreenTurns(board.sc[at], kind, 0);
          }
        }
        continue;
      }
      if (fx.op === "hazard") {
        // STONE AXE and CEASELESS EDGE lay their layer on the side they hit, and both are
        // DAMAGING, so their ops arrive here and never reach `runEffectOps` -- the same trap
        // `clear_screen` above was in. The branch there is the status-move one; this is its
        // twin for a move that does damage first.
        if (!this.hazardsOn || !board || !target) continue;
        const kind = String(fx.hazard || "");
        if (!HAZARD_SPEC[kind]) continue;
        const at = target.s === 1 ? 1 : 0;
        const have = hazardLayers(board.hz[at], kind);
        const cap = Math.max(1, Math.trunc(Number(fx.max_layers) || 1));
        if (have >= cap) continue;
        board.hz[at] = setHazardLayers(board.hz[at], kind, have + 1);
        continue;
      }
      if (fx.op === "clear_user_hazards" || fx.op === "clear_field_conditions"
        || fx.op === "clear_substitutes_hazards") {
        // RAPID SPIN -- which is the common one -- and MORTAL SPIN sweep the user's own side,
        // and they are damaging too, so the reader in `runEffectOps` was out of their reach and
        // a Rapid Spin cleared nothing at all.
        if (!this.hazardsOn || !board) continue;
        const scope = String(fx.scope || "");
        const sides = fx.op === "clear_user_hazards" && scope !== "all" ? [att.s] : [0, 1];
        for (const side of sides) {
          if (board.hz[side]) board.hz[side] = 0;
        }
        continue;
      }
      if (fx.op === "break_protect") {
        // FEINT (70.1% of the Pinsir that bring it), HYPERSPACE HOLE and HYPERSPACE FURY: the
        // Protect does not merely fail to stop them, it is GONE afterwards -- so the partner's
        // move lands too, which is the whole reason Feint is in a Doubles team. `bypass_protect`
        // was implemented and this half was not, so Feint hit through a Protect and then left it
        // standing for everything that followed it in the turn.
        //
        // `m.guard` is Protect alone: Wide Guard and Quick Guard are action kinds of their own
        // (`plans`, not a flag on the Pokemon), and Feint does not break either of those in the
        // real game, so clearing this flag is exactly as much as the move does.
        //
        // Not scaled by `p`: a Protect is standing or it is not, and the flag cannot be
        // three-tenths cleared. Every holder carries the op at 100% anyway.
        if (this.effectsOn) target.guard = false;
        continue;
      }
      if (fx.op === "flinch" && fx.target === "target") {
        // INNER FOCUS cannot be flinched by anything (CHAMPIONS_RULES). Fake Out and King's
        // Rock already asked `flinchProof`; a Rock Slide or an Iron Head did not, so an Inner
        // Focus Dragonite flinched at the ordinary rate. Shield Dust and Covert Cloak returned
        // above, with every other secondary effect.
        if (this.championsOn && target.k.flinchProof) continue;
        // Accumulated, not applied: `freezeRun` decides which actions can see it.
        target.flinchP = 1 - (1 - target.flinchP) * (1 - p);
      } else if (fx.op === "status" && fx.target === "target") {
        this.inflict(target, String(fx.status || ""), p);
      } else if (fx.op === "stage" && fx.target === "target" && Number(fx.amount) < 0) {
        // `afterHit` already applies this move's sure drop from the model's own table, and that
        // path knows about Defiant and Competitive answering it. Applying the registry's copy as
        // well made one Snarl -2 Sp. Atk and one Icy Wind -2 Speed.
        if (info.drop) continue;
        this.shiftStages(target, fx.stats, Number(fx.amount) * p);
      } else if (fx.op === "stage" && fx.target === "user") {
        // ONCE PER MOVE USE AND NOT ONCE PER TARGET, with the rule on (TOURNAMENT_SELF_STAT):
        // `applySelfStat` owns every change a move makes to its own user, so this branch steps
        // aside rather than applying a second copy -- a spread Make It Rain reaches here twice.
        // With the rule off it is the line it always was, positive amounts only, so a recording
        // made before the rule replays byte-identically: `+ 0` self-boosts were applied per
        // target and self-DROPS were silently dropped on the floor, which is the bug.
        if (this.selfStatOn) continue;
        if (Number(fx.amount) > 0) this.shiftStages(att, fx.stats, Number(fx.amount) * p);
      } else if (fx.op === "volatile" && fx.target === "target"
        && String(fx.status || "").toLowerCase() === "confusion") {
        // Twenty moves carry this and the engine read none of them.
        this.confuse(target, p);
      } else if (fx.op === "cure_status") {
        // SCALD, FLARE BLITZ, PYRO BALL, SACRED FIRE, SCORCHING SANDS, STEAM ERUPTION, FLAME
        // WHEEL and BURN UP thaw; SPARKLING ARIA takes a burn off what it hits; SMELLING SALTS
        // and WAKE-UP SLAP wake theirs. All of them are DAMAGING, so their ops arrive here and
        // never reach `runEffectOps` -- the same trap Dire Claw was in.
        //
        // `fx.target` decides whose, and the fire moves' own-thaw (`target: "user"`,
        // `before_action: true`) is read here as what it is: by the time a hit has landed the
        // user was not frozen for it.
        const who = String(fx.target || "user") === "target" ? target : att;
        const names = (fx.statuses || []).map((entry) => statusField(entry)).filter(Boolean);
        if (who) this.clearStatus(who, p, names);
      } else if (fx.op === "random_status" && fx.target === "target") {
        // DIRE CLAW: a 30% chance of ONE of poison, paralysis or sleep -- not all three, and
        // not none. 93.7% of Sneaslers carry it and nothing anywhere read the op, so the move
        // was 80 BP and silence. Found by tests/run-op-coverage.mjs.
        //
        // The two layers, as everywhere else in this method. A turn being PLAYED has already
        // spent its roll on the 30% above, so exactly one of the three happens and it happens
        // whole; a SEARCH is pricing, and "one of three" is worth a third of the chance each.
        // Splitting it evenly rather than picking is what keeps the opponent answering the
        // same question the same way twice.
        const names = (fx.statuses || []).map((entry) => String(entry || "")).filter(Boolean);
        if (names.length) {
          if (roll) {
            const pick = names[Math.min(names.length - 1, Math.floor(roll() * names.length))];
            this.inflict(target, pick, p);
          } else {
            for (const name of names) this.inflict(target, name, p / names.length);
          }
        }
      }
    }
  }

  /**
   * How much of an action a Pokemon has, given what it is carrying. Read from the FROZEN run
   * state, so a condition inflicted inside a run of simultaneous actions cannot reach them.
   */
  /**
   * SLEEP AND FREEZE AS POKEMON CHAMPIONS TIMES THEM, in a played turn (champions-rules.js).
   * True when the turn is lost.
   *
   * Asked before a flinch and before `actionLost`, which is the game's own order. Both are
   * decided AS THE POKEMON TRIES TO MOVE, and a Pokemon that wakes up or thaws out acts on that
   * same turn:
   *   * sleep -- `idle` holds the tries the sleep still takes, rolled when it landed
   *     (`sleepTriesRolled`: one a third of the time, two otherwise). Once they are spent the
   *     next try wakes it. The condition stays on until then, so a second Spore still fails on
   *     a Pokemon that has slept its turns and not yet woken, as it does in the game.
   *   * freeze -- each try thaws it one time in four, and the third always does.
   * `pre` is read (the state the action's run began with) and `m` is written.
   */
  conditionHolds(pre, m, s, events) {
    const st = pre.st || null;
    const asleep = (st?.slp || 0) >= 1;
    if (pre.idle > 0) {
      m.idle -= 1;
      // A sleep says so. An idle that is not a sleep -- Encore's, which this model counts the
      // same way -- stays as silent as it always was.
      if (asleep) events?.push({ s, kind: "lostturn", actor: m.u, why: "sleep" });
      return true;
    }
    if (asleep && m.st) {
      m.st.slp = 0;
      m.sleep = false;
      events?.push({ s, kind: "woke", actor: m.u });
    }
    if ((st?.frz || 0) >= 1 && m.st && !this.baked(pre, "frz")) {
      m.frzTries = (m.frzTries || 0) + 1;
      if (!thawsOnTry(m.frzTries, this.effectRoll)) {
        events?.push({ s, kind: "lostturn", actor: m.u, why: "freeze" });
        return true;
      }
      m.st.frz = 0;
      m.frozen = false;
      m.frzTries = 0;
      events?.push({ s, kind: "thawed", actor: m.u });
    }
    return false;
  }

  /**
   * Was this turn LOST (TOURNAMENT_ACTION_ROLL)?
   *
   * Returns the reason it was lost, "" when the Pokemon acts in full, and `null` when there is
   * no roller to ask -- in which case the caller keeps `actionScale`'s expectation and behaves
   * exactly as it always has.
   *
   * Each cause is an INDEPENDENT draw with the same mean as the factor it replaces, so the
   * average over many turns is unchanged and only the variance appears -- which is the whole
   * point: a played game has to pick one outcome, not average them.
   *
   * Sleep is absent on purpose; see TOURNAMENT_ACTION_ROLL. `idle` already took that turn.
   */
  actionLost(pre) {
    const roll = this.effectRoll;
    if (!roll || !pre) return null;
    if (roll() < (pre.flinchP || 0)) return "flinch";
    const st = pre.st;
    if (!st) return "";
    // A board freeze belongs to `Solver.thaw`, which draws its own one-in-five and sets `idle`.
    // Under the Champions rule a freeze is tried in `conditionHolds`, which has already run --
    // and thawed or not -- by the time this is asked; `pre.st` is a copy from before it.
    if (!this.championsOn && !this.baked(pre, "frz") && roll() < (st.frz || 0)) return "freeze";
    // A paralysed Pokemon loses one turn in four (one in eight under Champions), a confused one
    // one in three.
    if (roll() < this.parLoss * (st.par || 0)) return "paralysis";
    if (roll() < (st.cnf || 0) / 3) return "confusion";
    return "";
  }

  actionScale(pre) {
    const st = pre.st;
    const flinch = 1 - (pre.flinchP || 0);
    if (!st) return Math.max(0, flinch);
    // A confused Pokemon hurts itself instead of acting one time in three, so a third of the
    // confusion is an action it does not get. Its own factor beside the others, because a
    // confusion is independent of them: a Pokemon can be both asleep and confused.
    // A BOARD SLEEP AND A BOARD FREEZE ARE ALREADY COUNTED, in turns: `m.idle` is the counter
    // the turn machinery skips a Pokemon by, and `Solver.thaw` sets it. Multiplying by the slot
    // as well took the turn away twice. A board PARALYSIS is the opposite case and the reason
    // the slot is pinned at all -- nothing anywhere took its one turn in four, which the
    // Solver's own note admitted.
    const slp = this.baked(pre, "slp") ? 0 : st.slp;
    const frz = this.baked(pre, "frz") ? 0 : st.frz;
    return Math.max(0, flinch * (1 - slp) * (1 - frz) * (1 - this.parLoss * st.par)
      * (1 - (st.cnf || 0) / 3));
  }

  /**
   * Is this slot's condition the BOARD's own, rather than one landed during the run?
   *
   * A board condition is written to BOTH representations by `Solver.buildState`: to the boolean,
   * which is what the board's own per-turn path reads (`Solver.residual` chips a poison,
   * `Solver.thaw` runs a freeze, `endOfTurn` pays a burn, `m.idle` counts a sleep, and the
   * damage CALCULATOR already halved a burned attack and a paralysed Speed from `mon.status`),
   * and to the probability slot, which is what `statusFree`, `Solver.drag`, `actionScale`'s
   * paralysis term and `cure_status` read and which used to be empty.
   *
   * So the slot is there to be SEEN, not to be charged for a second time. Every per-turn reader
   * of it asks this first. A condition landed mid-run has no `bakedStatus` and is paid here as
   * it always was.
   */
  baked(m, slot) {
    return Boolean(m) && m.bakedStatus === slot;
  }

  /** How much of the status slot is still free: 1 on a clean Pokemon, 0 on a fully statused one. */
  statusFree(unit) {
    const st = unit.st;
    if (!st) return unit.burn || unit.sleep ? 0 : 1;
    const filled = st.brn + st.psn + st.tox + st.par + st.slp + st.frz;
    // The boolean is a WHOLE condition -- but only where the slot beside it is empty. A board
    // condition is written to both now, and adding both drove this NEGATIVE (1 - 1 - 1), which
    // no caller expects: `applyStatus` takes `Math.min(chance, free)` and the callers ask
    // `<= 0`. Clamped once at the end rather than on the first term, for the same reason.
    const loose = (unit.burn && st.brn <= 0) || (unit.sleep && st.slp <= 0) ? 1 : 0;
    return Math.max(0, 1 - filled - loose);
  }

  /**
   * One status condition, as the chance of carrying it.
   *
   * Only the share of the slot that is FREE can be filled: a Pokemon already certainly burned
   * cannot also be poisoned, and two 60% sleeps are not a 120% sleep. The immunities are asked
   * first, and they are the same ones the boolean path has always asked.
   */
  /**
   * Put a condition on a Pokemon, as a share.
   *
   * `source` is optional and new (TOURNAMENT_ABILITY_OPS): Corrosion poisons THROUGH a Steel
   * or Poison type, and Synchronize sends what it is given straight back. A caller that does
   * not pass one gets exactly what it always got.
   */
  /**
   * TELL THE DAMAGE SIDE (V583), for a condition this engine inflicted itself.
   *
   * `applyStatus` writes `st[slot]` and nothing else, so Guts, Toxic Boost, Flare Boost and
   * Facade never saw a condition a move or a hazard landed -- measured, a Guts holder did 0.50x
   * its clean damage where the game gives it 1.50x, because it took the burn's halving and lost
   * the gain. `builder/mid-run-damage.js` carries the whole measurement.
   *
   * V577's STATUS TWIN is the mechanism, and the only one available: `moveHit`'s key is already
   * past the integer range a double holds exactly, so a sixth factor is not on offer. The twin
   * has an `id` of its own and the id is already in the key.
   *
   * AT CERTAINTY ONLY, which is `conditionOf`'s own convention for the DEFENDER's condition in
   * that same key. Toxic Spikes reaches it in one step; a move's status reaches it on a second
   * application.
   *
   * THREE WRITES AND NOT FOUR. `inflictItemStatus` also writes `bakedStatus`, and this must
   * not: measured, with it set `endOfTurn` charged a poison 0.0000 instead of 0.1250, because
   * `bakedStatus` stands the per-turn payer down in favour of `Solver.residual` -- and a
   * Tournament Test has no residual, so the chip would go unpaid. `deal` is told by
   * `burnWasHandedToTheCalculator` instead, which is the question it always meant to ask.
   */
  tellTheDamageSide(target, field) {
    if (!this.midRunDamageOn || !target || !field) return false;
    // Already handed over, by a board (`unitFor`) or by an orb (`inflictItemStatus`).
    if (target.bakedStatus) return false;
    if (!(Number(target.st?.[field]) >= 1)) return false;
    if (!damageFedBy(field, target.u?.mon?.ability, target.u?.moves, this.midRunDamageOn)) return false;
    const next = this.statusUnit(target.u, MON_STATUS[field]);
    if (!next) return false;
    // The row and its unit can never fall out of step: the kit is re-read off the twin, exactly
    // as `setItem` and `setAbility` do.
    target.u = next;
    target.k = next.kit;
    return true;
  }

  /**
   * Did a PLAYED turn roll this status move's chance and miss? Its chance is the move's accuracy
   * (`accuracyOf`), so that is a miss -- "Sleep Powder missed" -- and not a failure, which the
   * log reserves for a target that could not be affected. Set only by `PlayGame`'s decorated
   * `applyStatus`; read once, and cleared by reading.
   */
  rolledMiss(target) {
    const missed = Boolean(target) && this.statusRollMissed === target;
    this.statusRollMissed = null;
    return missed;
  }

  applyStatus(target, status, chance, source = null) {
    if (!alive(target) || !target.st) return 0;
    const kind = String(status || "").toLowerCase();
    const field = statusField(status);
    if (!field) return 0;
    // THE GAME'S IMMUNITY under CHAMPIONS_RULES, not "the engine will not": a Guts holder CAN be
    // burned and a Poison Heal holder CAN be poisoned -- both want it -- and `burnProof` and
    // `poisonProof` refused every burn and poison the move or a secondary tried to land.
    const burnBlock = this.championsOn ? target.k.burnImmune : target.k.burnProof;
    if (field === "brn" && burnBlock) return 0;
    // CORROSION goes through the TYPE's immunity and not through an Ability's.
    const corrodes = this.abilityOpsOn && source?.k?.bypassTypeImmunity?.has(kind)
      && target.k.poisonProofByType;
    const poisonBlock = this.championsOn ? target.k.poisonImmune : target.k.poisonProof;
    if ((field === "psn" || field === "tox") && poisonBlock && !corrodes) return 0;
    // MISTY TERRAIN keeps every major status off a grounded Pokemon, and Electric Terrain keeps
    // sleep off one (CHAMPIONS_RULES). Only a SLEEP move asked either; a Will-O-Wisp, a Thunder
    // Wave, a Toxic and every secondary effect landed in Misty Terrain.
    const ground = this.currentBoard;
    if (this.championsOn && ground && this.grounded(target)
      && (ground.t === MISTY || (field === "slp" && ground.t === ELECTRIC))) return 0;
    if (field === "par" && target.k.paraProof) return 0;
    if (field === "slp" && target.k.sleepProof) return 0;
    if (field === "frz" && target.k.freezeProof) return 0;
    const room = Math.min(Math.max(0, Number(chance) || 0), this.statusFree(target));
    if (room <= 0) return 0;
    target.st[field] += room;
    // A cure berry eats the condition the moment it lands and is then gone (TOURNAMENT_BERRY).
    // A condition here is a PROBABILITY, so the berry is spent in the same proportion: a 30%
    // burn uses 0.3 of a Rawst and leaves 0.7 for a later one. That IS the expectation of
    // "cures the first status and disappears" -- with chance 0.3 the berry was the thing that
    // got used. A boolean would instead cure a 30% burn outright AND throw the whole berry
    // away, which is wrong in both directions at once, and it would break the two properties
    // the whole test rests on the way a coin flip does (see TOURNAMENT_EFFECTS).
    const cures = this.berryOn ? target.k.cures : null;
    if (cures && target.cure > 0 && cures.includes(field)) {
      const eaten = Math.min(room, target.cure);
      target.st[field] -= eaten;
      target.cure -= eaten;
      if (target.cure <= 1e-9) this.itemSpent(target);
      // What actually STUCK, which is what the callers report: a status the berry ate did not
      // land, and `landed <= 0` is already their word for that.
      // ...and the damage side is told only of what is left, which after a berry is normally
      // nothing at all (V583). Asked here as well as below because this path returns early.
      this.tellTheDamageSide(target, field);
      return room - eaten;
    }
    this.synchronize(target, source, kind, room);
    // AFTER `synchronize`, which sends the condition back and lands it through this same method,
    // so a Synchronize holder's own twin is built by that call rather than by this line (V583).
    this.tellTheDamageSide(target, field);
    return room;
  }

  /**
   * SYNCHRONIZE: what it is given, whoever gave it gets.
   *
   * `reflecting` guards the one-step recursion -- two Synchronize holders would otherwise
   * send a burn back and forth for ever -- and the reflected copy carries no source, so it
   * cannot bounce again from the other end either.
   */
  synchronize(target, source, kind, room) {
    if (!this.abilityOpsOn || this.reflecting || room <= 0) return;
    if (!source || source === target || source.s === target.s) return;
    if (!target.k.reflectStatus?.has(kind)) return;
    this.reflecting = true;
    try {
      this.applyStatus(source, kind, room);
    } finally {
      this.reflecting = false;
    }
  }

  /** A status condition as an expectation. Nothing here ever exceeds one whole condition. */
  inflict(target, status, p) {
    this.applyStatus(target, status, p);
  }

  /**
   * THE CURE SIDE of `applyStatus`, and the only place `cure_status` is carried out.
   *
   * `share` is how much of the condition this use is worth -- all of it on a played turn, the
   * move's likelihood in a search -- exactly as `weight` is on the way in. So a 100% Heal Bell
   * takes a whole burn off and a half-likely one takes half of it, which is the same convention
   * the cure BERRIES already use (`applyStatus`, where a 30% burn eats 0.3 of a Rawst).
   *
   * `slots` is the list to clear, or nothing for every one of them -- which is what Rest, Heal
   * Bell, Aromatherapy, Jungle Healing, Sparkly Swirl and Take Heart carry: the registry gives
   * them no `statuses` at all, and "no list" there means "all of them", not "none".
   *
   * The legacy booleans go with the slot. `m.burn` and `m.sleep` are the representation the
   * engine uses with the effects registry OFF, and a cure that cleared only the slot left a
   * Pokemon the end-of-turn chip still read as burned.
   *
   * WHAT IT CANNOT UNDO, stated because it is a real limit and not an oversight: a condition the
   * BOARD arrived with was handed to the damage calculator as well (`Solver.unitFor` sets
   * `mon.status`), and that is what halves a burned Pokemon's physical attack and a paralysed
   * one's Speed. Those numbers are baked into the prepared unit, so curing frees the slot and
   * stops the per-turn cost but does not hand the attack or the Speed back. That under-values
   * the cure; it does not misreport the board. A condition LANDED during the run has no baked
   * side and is undone whole. See `bakedStatus`.
   */
  clearStatus(unit, share, slots = null) {
    if (!unit || !unit.st) return 0;
    const want = (slots && slots.length ? slots : STATUS_SLOTS);
    const amount = Math.max(0, Math.min(1, Number(share) || 0));
    if (amount <= 0) return 0;
    let freed = 0;
    for (const slot of want) {
      if (!slot || !(slot in unit.st)) continue;
      const had = Number(unit.st[slot]) || 0;
      if (had <= 0) continue;
      const taken = Math.min(had, amount);
      unit.st[slot] = had - taken;
      if (unit.st[slot] < 1e-9) unit.st[slot] = 0;
      freed += taken;
      // The slot is empty now, so the boolean beside it and the two counters that belong to it
      // go as well. A partial cure leaves both alone: half a sleep is still a sleep that has a
      // turn left to run.
      if (unit.st[slot] > 0) continue;
      if (slot === "brn") unit.burn = false;
      if (slot === "slp") { unit.sleep = false; unit.idle = 0; }
      if (slot === "psn") unit.psn = false;
      if (slot === "tox") { unit.tox = false; unit.toxTurns = 0; }
      if (slot === "frz") unit.frozen = false;
      // ...and it is no longer the board's condition, so the per-turn readers that stood down
      // for it (`baked`) have nothing left to stand down from. A PARTIAL cure does not reach
      // here: half a board poison still chips its whole eighth, because the boolean the chip
      // reads cannot be half set. That under-values a partial cure, which is the safe direction.
      if (unit.bakedStatus === slot) unit.bakedStatus = "";
    }
    return freed;
  }

  /**
   * Confusion, as the chance of carrying it (TOURNAMENT_CONFUSION).
   *
   * Its own room, not the major status slot: a confusion stacks with a burn, so the share
   * that can be filled is whatever is left of ONE confusion rather than of one condition.
   * Own Tempo refuses it, the way the proofs refuse the others.
   */
  confuse(target, chance) {
    if (!this.confusionOn || !alive(target) || !target.st) return 0;
    if (target.k.confusionProof) return 0;
    // Misty Terrain keeps confusion off a grounded Pokemon too (CHAMPIONS_RULES).
    const ground = this.currentBoard;
    if (this.championsOn && ground && ground.t === MISTY && this.grounded(target)) return 0;
    const room = Math.min(Math.max(0, Number(chance) || 0), Math.max(0, 1 - (target.st.cnf || 0)));
    if (room <= 0) return 0;
    target.st.cnf = (target.st.cnf || 0) + room;
    // A cure berry eats it the moment it lands, exactly as it does a major status, and in
    // the same proportion -- the Persim Berry cures confusion and nothing else, which is why
    // it was the one cure berry with no entry before this.
    const cures = this.berryOn ? target.k.cures : null;
    if (cures && target.cure > 0 && cures.includes("cnf")) {
      const eaten = Math.min(room, target.cure);
      target.st.cnf -= eaten;
      target.cure -= eaten;
      if (target.cure <= 1e-9) this.itemSpent(target);
      return room - eaten;
    }
    return room;
  }

  /**
   * One move's registry ops, applied.
   *
   * The same four ops `secondaries` understands, and applied through the same two methods, so a
   * Thunder Wave chosen by a player and a Nuzzle's secondary paralysis go through one code path
   * and cannot disagree. A move's own accuracy is folded into every chance, exactly as the BURN
   * branch folds it: there is no separate roll to hit for a status move in this model.
   *
   * Returns what it DID, in words, so the turn can be reported. An op this model does not carry
   * -- a screen, a hazard -- is left out of that list rather than silently counted as done.
   */
  runEffectOps(m, target, a, active, events, board = null) {
    const info = m.u.moves[a.slot];
    const roll = this.effectRoll;
    const did = [];
    // Events to tell AFTER the move's own line (`statusMove` pushes them): what the moves of
    // `champions-moves.js` did, which the game says once the move has been announced.
    const later = [];
    // THE TWO LAYERS, IN ONE METHOD, AND THE RULE IS WHICHEVER ONE LENT US A ROLL.
    //
    // A TURN BEING PLAYED rolls: the move hits or it does not, once, for the whole move, and
    // what happens then happens at FULL strength. Folding accuracy into each op's magnitude
    // instead made a 90%-accurate Nasty Plot worth +1.8 Sp. Atk, and `shiftStages` spends whole
    // stages, so it gave +1 and quietly carried the rest.
    //
    // A SEARCH does not roll -- it prices. Every other effect this engine weighs is an
    // expectation there, and it has to be, or the opponent would answer a different move each
    // time it was asked the same question and the evenness this model is built on would go. So
    // with no roll lent to it a 90%-accurate Thunder Wave is nine tenths of a paralysis, which
    // is exactly how a 10% secondary burn has always been priced.
    const acc = this.accuracyOf(info, m, target);
    if (roll && roll() >= acc) return { did, missed: true, later };
    // REST FAILS AT FULL HEALTH, and on a Pokemon that cannot sleep. A rule of the game rather
    // than a scoring question: the search prices Rest at nothing there and drops it
    // (`Solver.effectValue`), but /play/ hands the player every legal move, and without this a
    // player who chose Rest on a healthy Pokemon was put to sleep for nothing in return.
    //
    // Read off the OPS and not off the move's name: a heal that restores the whole bar together
    // with a sleep laid on its own user is what Rest is, and nothing else in the registry has
    // that shape.
    const ops = a.ops || [];
    const restLike = ops.some((fx) => (fx.op === "heal") && Number(fx.fraction) >= 1
      && String(fx.target || "user") === "user")
      && ops.some((fx) => fx.op === "status" && String(fx.status || "").toLowerCase() === "sleep"
        && String(fx.target || "user") === "user");
    if (restLike && (m.hp >= 1 || m.k.sleepProof)) return { did, missed: false, later };
    // AND A MOVE PAID FOR IN HP FAILS WHEN THE USER CANNOT PAY. Belly Drum and Clangorous Soul
    // both say so in their own text -- "This move fails if the user doesn't have enough
    // remaining HP" -- and without it the move knocked its own user out to buy a stat boost,
    // which is not a trade the game offers. Strictly more than the cost is needed: at exactly
    // half a bar Belly Drum fails.
    //
    // `after_damage` is the damaging moves' spelling (Steel Beam, Mind Blown, Chloroblast,
    // Struggle); those do knock their user out when they must, and are not refused here. They
    // are damaging, so they never reach this method anyway -- the clause is in the condition
    // rather than in a comment because that is cheaper to keep true.
    for (const fx of ops) {
      if (fx.op !== "hp_cost" || fx.after_damage) continue;
      const share = Math.max(0, Math.min(1, Number(fx.fraction) || 0));
      if (share > 0 && m.hp <= share) return { did, missed: false, later };
    }
    // How much condition this move has actually taken off, for the one op that is paid for it:
    // Purify heals its user only if the Pokemon it cured HAD something to cure.
    let cured = 0;
    for (const fx of ops) {
      // PURIFY: "the user restores half its HP, but only if the target had a status". The
      // registry says so in the op (`condition: "target_had_status"`) and nothing read it, so
      // Purify healed half a bar off a perfectly healthy Pokemon. `cured` is filled by the
      // cure_status op that stands before it in the same list.
      if (String(fx.condition || "") === "target_had_status" && cured <= 0) continue;
      const chance = Math.max(0, Math.min(1, (Number(fx.chance) || 100) / 100));
      if (chance <= 0) continue;
      if (roll && roll() >= chance) continue;
      // What one application is worth: all of it when it was rolled for, its likelihood when
      // it was not. NOT named `share` -- the heal branch below already has one of its own, and
      // shadowing it would have made a recovery move ignore the layer it is running in.
      const weight = roll ? 1 : chance * acc;
      // THE FIELD IS NOT A TARGET. Weather and terrain are set on the board, so they are
      // handled HERE and not inside the per-target loop below: a `weather` op carries no
      // target word, `effectTargets` hands back nothing for it, and a branch down there
      // would never run at all. (It did not, the first time this was written.)
      //
      // Rain Dance, Sunny Day, Sandstorm, Snowscape, Hail, Chilly Reception and the four
      // terrain moves (TOURNAMENT_FIELD_TURNS). They have been shipped in the registry for as
      // long as it has existed and there was no branch for either op, so using one did
      // nothing -- and `play-game.js` offers only a status move whose every op is runnable,
      // so they were refused on the sheet rather than failing visibly.
      // ENTRY HAZARDS, laid on a SIDE and not on a target, so they are handled up here with
      // the field for the same reason (TOURNAMENT_HAZARDS).
      // SIX MOVES THAT ACT ON THE BOARD RATHER THAN ON A TARGET SLOT, so they are handled
      // here with the field ops and not inside the per-target loop below
      // (TOURNAMENT_ABILITY_OPS). Each one compiled to an op the engine had no branch for, so
      // the move did nothing and was refused on the sheet.
      // THE THREE THAT CHANGE AN ABILITY. Each rebuilds the unit, because the kit is computed
      // from the Ability when the unit is built (TOURNAMENT_ABILITY_OPS).
      // ---- THE MOVES OF `champions-moves.js` (CHAMPIONS_RULES) ---------------------------------
      // What each one did to the board is said by its own event, AFTER the line that announces
      // the move (`later`, which `statusMove` pushes once its "used" line is out).
      if (fx.op === "haze") {
        // Every stat change on the field, both sides, the user's own included.
        if (!this.championsOn) continue;
        for (const row of active || []) {
          for (const x of row || []) {
            if (!alive(x)) continue;
            for (const field of STAGE_FIELDS) {
              const was = x[field] || 0;
              x[field] = 0;
              x[`${field}Part`] = 0;
              if (was) this.stageMoved(x, field, was, "haze");
            }
          }
        }
        later.push({ s: m.s, kind: "haze", actor: m.u });
        did.push("haze");
        continue;
      }
      if (fx.op === "perish_song") {
        // Every Pokemon that hears it, the singer included, faints at the end of the third turn
        // after this one -- unless it leaves the field first. One already counting keeps its own
        // count; Soundproof does not hear it. Nobody left to hear it: the move fails.
        if (!this.championsOn) continue;
        const deaf = [];
        let heard = 0;
        for (const row of active || []) {
          for (const x of row || []) {
            if (!alive(x) || x.perish > 0) continue;
            if (x.k.soundProof) { deaf.push(x); continue; }
            x.perish = PERISH_TICKS;
            heard += 1;
          }
        }
        if (!heard) continue;
        later.push({ s: m.s, kind: "perishsong", actor: m.u });
        for (const x of deaf) later.push({ s: x.s, kind: "blocked", actor: m.u, target: x.u, move: info?.name || "Perish Song", by: x.u.mon.ability });
        did.push("perish");
        continue;
      }
      if (fx.op === "yawn") {
        // Drowsy now; asleep at the end of the NEXT turn (`endOfTurn`), if it can still fall
        // asleep then. Fails on a Pokemon already drowsy, already with a condition, or that
        // cannot sleep -- the terrains are refused earlier, by name (`statusBlock`).
        if (!this.championsOn || !target || !alive(target)) continue;
        if (target.drowsy > 0 || this.statusFree(target) <= 0 || target.k.sleepProof) continue;
        target.drowsy = YAWN_TICKS;
        later.push({ s: m.s, kind: "yawn", actor: m.u, target: target.u });
        did.push("yawn");
        continue;
      }
      if (fx.op === "disable") {
        // The last move its target used, for four of its turns; fails on a Pokemon that has used
        // nothing since it came in, on one already disabled, on a move with no PP left, and
        // behind Aroma Veil (its holder's or its partner's).
        if (!this.championsOn || !target || !alive(target)) continue;
        const last = target.lastMove || "";
        const slot = last ? target.u.moves.findIndex((x) => x?.name === last) : -1;
        if (slot < 0 || compact(last) === "struggle" || target.disabledTurns > 0 || !this.hasPp(target, slot)) continue;
        const veil = (active?.[target.s] || []).find((x) => x && alive(x) && compact(x.u.mon.ability || "") === "aromaveil");
        if (veil && !m.u.moldBreaker) {
          later.push({ s: m.s, kind: "blocked", actor: m.u, target: target.u, move: info?.name || "Disable", by: veil.u.mon.ability });
          did.push("veiled");
          continue;
        }
        target.disabledSlot = slot;
        target.disabledTurns = this.pendingAction(target) ? DISABLE_TICKS_WAITING : DISABLE_TICKS_MOVED;
        later.push({ s: m.s, kind: "disable", actor: m.u, target: target.u, move: last });
        did.push("disable");
        continue;
      }
      if (fx.op === "substitute") {
        // A quarter of its max HP, rounded down, into a substitute that takes the hits for it
        // (`deal`) until that much damage is done. Fails with one already up, and when the user
        // has a quarter or less left.
        if (!this.championsOn || !alive(m)) continue;
        const maxHp = Math.max(1, Number(m.k.maxHp) || 1);
        const cost = Math.max(1, Math.floor(maxHp / 4)) / maxHp;
        if (m.subHp > 0) { later.push({ s: m.s, kind: "subfail", actor: m.u, why: "has" }); did.push("nosub"); continue; }
        if (m.hp <= 0.25 + 1e-9) { later.push({ s: m.s, kind: "subfail", actor: m.u, why: "weak" }); did.push("nosub"); continue; }
        // Paid at once and said at once: the `substitute` event carries the bar from and to, so
        // it is not also charged to the end of the turn (`chargeWhy`), where it would be named
        // a second time beside a Leftovers.
        const was = m.hp;
        m.hp = Math.max(0, m.hp - cost);
        m.subHp = cost;
        later.push({ s: m.s, kind: "substitute", actor: m.u, from: was, to: m.hp });
        did.push("substitute");
        continue;
      }
      if (fx.op === "ally_switch") {
        // The user and its partner trade places. +2, and -- Champions' own text -- "with each
        // consecutive use this move's chance of success becomes 1/3 of what it was before". The
        // run is its own (`allySwitchChain`), not Protect's: the game keeps the two apart, and a
        // turn without Ally Switch ends it. The roll comes first, so a use with no partner to
        // trade with still counts towards the run -- and then fails.
        //
        // A move already aimed at either seat lands on whoever stands there now -- which is what
        // the move is for. The partner's own move aimed at the user now points at itself, and
        // fails ("just like in Scarlet/Violet", measured in Champions).
        if (!this.championsOn) continue;
        const row = active?.[m.s] || [];
        const here = row.indexOf(m);
        if (row.length < 2 || here < 0) continue;
        const chain = m.allySwitchChain || 0;
        if (chain > 0 && !(roll && roll() < 1 / 3 ** chain)) { m.allySwitchChain = 0; continue; }
        m.allySwitched = true;
        const there = 1 - here;
        const ally = row[there] || null;
        if (!ally || !alive(ally)) continue;
        row[here] = ally;
        row[there] = m;
        const q = this.turnQueue;
        for (let j = q ? q.i + 1 : 0; q && j < q.actions.length; j += 1) {
          const x = q.actions[j];
          if (!x.target || x.target.s !== m.s) continue;
          if (x.target === m) x.target = ally;
          else if (x.target === ally) x.target = m;
        }
        later.push({ s: m.s, kind: "allyswitch", actor: m.u, target: ally.u });
        did.push("allyswitch");
        continue;
      }
      if (fx.op === "quash" || fx.op === "after_you") {
        // QUASH: the target moves after every other move this turn. AFTER YOU: it moves straight
        // after the user. Both fail in Singles and on a Pokemon with no move still to come.
        if (!this.championsOn || !target || !alive(target) || target === m) continue;
        if ((active?.[m.s] || []).length < 2) continue;
        const pending = this.pendingAction(target);
        if (!pending || !this.placeAction(pending, fx.op === "quash" ? "last" : "next")) continue;
        later.push({ s: m.s, kind: fx.op === "quash" ? "quashed" : "afteryou", actor: m.u, target: target.u });
        did.push(fx.op);
        continue;
      }
      if (fx.op === "instruct") {
        // The target uses the last move it used again, straight away, at the seat it aimed at
        // last time. Fails on a move Instruct will not repeat, one that charges or needs a
        // recharge, one out of PP or disabled, and on a Pokemon that has used nothing.
        if (!this.championsOn || !target || !alive(target) || target === m) continue;
        const action = this.instructedAction(target, active);
        if (!action || !this.placeAction(action, "next")) continue;
        later.push({ s: m.s, kind: "instruct", actor: m.u, target: target.u, move: action.move });
        did.push("instruct");
        continue;
      }
      // KNOCK OFF, TRICK, THIEF, COVET: the item changes hands, or goes altogether.
      if (fx.op === "remove_item") {
        if (!this.abilityOpsOn || !target) continue;
        if (target.k.itemProof) { did.push("it would not let go"); continue; }
        const had = this.setItem(target, "");
        if (had) did.push(`knocked off its ${had}`);
        continue;
      }
      if (fx.op === "steal_item") {
        if (!this.abilityOpsOn || !target) continue;
        if (m.u.mon.item || target.k.itemProof || !target.u.mon.item) continue;
        const taken = target.u.mon.item;
        this.setItem(target, "");
        this.setItem(m, taken);
        did.push(`took its ${taken}`);
        continue;
      }
      if (fx.op === "swap_items") {
        // TRICK AND SWITCHEROO under CHAMPIONS_RULES: the game's rules and its own lines.
        if (this.championsOn) {
          if (target && target !== m && this.swapItems(m, target, later)) did.push("trick");
          continue;
        }
        if (!this.abilityOpsOn || !target) continue;
        if (target.k.itemProof) continue;
        const mineItem = m.u.mon.item || "";
        const theirItem = target.u.mon.item || "";
        if (!mineItem && !theirItem) continue;
        this.setItem(m, theirItem);
        this.setItem(target, mineItem);
        did.push("swapped items");
        continue;
      }
      if (fx.op === "repeat_last_move") {
        // COPYCAT runs the last move used on the field again.
        //
        // WHAT IT DOES AND WHAT IT DOES NOT. The copied move's registry ops are run, which is
        // what Copycat is brought for -- a second Fake Out, Protect, Tailwind or Trick Room.
        // A copied move that deals DAMAGE is not re-dispatched: damage is resolved by the
        // action loop from a plan built before this move ran, and there is no way to inject
        // an extra attack into it from here. That half is still missing and is said so out
        // loud rather than left to look like it works.
        if (!this.abilityOpsOn || !board?.lastMove) continue;
        const copied = this.moveInfo(board.lastMove);
        const copiedOps = (copied?.fx || []).filter((e) => e.op !== "repeat_last_move");
        if (!copiedOps.length) { did.push(`could not copy ${board.lastMove}`); continue; }
        const out = this.runEffectOps(m, target, { slot: a.slot, ops: copiedOps }, active, events, board);
        did.push(`copied ${board.lastMove}`, ...(out.did || []));
        later.push(...(out.later || []));
        continue;
      }
      if (fx.op === "set_type") {
        // MAGIC POWDER and Soak: the target becomes one type and nothing else.
        if (!this.abilityOpsOn || !target) continue;
        const next = this.typedUnit(target.u, fx.types || []);
        if (!next) continue;
        target.u = next;
        target.k = next.kit;
        did.push(`made it ${(fx.types || []).join("/")}`);
        continue;
      }
      if (fx.op === "swap_stats") {
        // SPEED SWAP trades the two raw Speeds.
        if (!this.abilityOpsOn || !target) continue;
        if (!(fx.stats || []).map((s) => String(s).toLowerCase()).includes("speed")) continue;
        const mineRaw = m.speedSwap || this.speedOf(m.u, 0, false, 0);
        const theirRaw = target.speedSwap || this.speedOf(target.u, 0, false, 0);
        m.speedSwap = theirRaw;
        target.speedSwap = mineRaw;
        did.push("swapped Speed");
        continue;
      }
      if (fx.op === "magnet_rise") {
        // MAGNET RISE lifts its user off the ground for five turns.
        if (!this.abilityOpsOn) continue;
        m.levitateTurns = Math.max(1, Math.trunc(Number(fx.turns) || 5));
        did.push("rose off the ground");
        continue;
      }
      if (fx.op === "destiny_bond") {
        // DESTINY BOND: whoever knocks it out this turn goes with it.
        if (!this.abilityOpsOn) continue;
        m.destinyBond = true;
        did.push("is bonded");
        continue;
      }
      if (fx.op === "swap_abilities") {
        // SKILL SWAP: the two trade.
        if (!this.abilityOpsOn || !target) continue;
        const mine = m.u.mon.ability;
        const theirs = target.u.mon.ability;
        this.setAbility(m, theirs);
        this.setAbility(target, mine);
        did.push("swapped Abilities");
        continue;
      }
      if (fx.op === "set_ability") {
        // ENTRAINMENT: the target is given the USER's Ability.
        if (!this.abilityOpsOn || !target) continue;
        const from = String(fx.source || "user") === "user" ? m : target;
        if (this.setAbility(target, from.u.mon.ability)) did.push(`gave it ${from.u.mon.ability}`);
        continue;
      }
      if (fx.op === "copy_ability") {
        // ROLE PLAY: the USER takes the target's.
        if (!this.abilityOpsOn || !target) continue;
        const from = String(fx.source || "target") === "target" ? target : m;
        if (this.setAbility(m, from.u.mon.ability)) did.push(`copied ${from.u.mon.ability}`);
        continue;
      }
      if (fx.op === "copy_stages") {
        // PSYCH UP: the user takes the target's stat stages, exactly as they stand.
        if (!this.abilityOpsOn || !target) continue;
        for (const field of STAGE_FIELDS) m[field] = target[field] || 0;
        did.push("copied the stages");
        continue;
      }
      if (fx.op === "invert_stages") {
        // TOPSY-TURVY: every stage the target has, the other way round.
        if (!this.abilityOpsOn || !target) continue;
        for (const field of STAGE_FIELDS) target[field] = -(target[field] || 0);
        did.push("turned the stages round");
        continue;
      }
      if (fx.op === "pain_split") {
        // PAIN SPLIT averages the two ABSOLUTE HP totals, so it is worked out in points and
        // put back as each one's own share -- `hp` here is a fraction of that Pokemon's
        // maximum, and averaging the fractions would be a different move.
        if (!this.abilityOpsOn || !target || !alive(m) || !alive(target)) continue;
        const mine = Math.max(1, m.k.maxHp || 1);
        const theirs = Math.max(1, target.k.maxHp || 1);
        const pool = (m.hp * mine + target.hp * theirs) / 2;
        const wasMine = m.hp;
        const wasTheirs = target.hp;
        m.hp = Math.max(0, Math.min(1, pool / mine));
        target.hp = Math.max(0, Math.min(1, pool / theirs));
        // Both ends, because Pain Split moves BOTH and either one can be the one that ends the
        // turn looking unexplained.
        this.chargeWhy(m, "painsplit", wasMine - m.hp);
        this.chargeWhy(target, "painsplit", wasTheirs - target.hp);
        did.push("split the pain");
        continue;
      }
      if (fx.op === "aqua_ring") {
        // AQUA RING: a sixteenth back at the end of every turn, for as long as it stands.
        if (!this.abilityOpsOn) continue;
        m.aquaRing = true;
        did.push("surrounded itself in water");
        continue;
      }
      if (fx.op === "leech_seed") {
        // LEECH SEED: a seeded Pokemon gives an eighth a turn to the side that seeded it.
        // A Grass type cannot be seeded.
        if (!this.abilityOpsOn || !target || !alive(target)) continue;
        if ((target.k.types || []).includes("Grass")) { did.push("it had no effect"); continue; }
        target.seededBy = m.s;
        did.push("seeded it");
        continue;
      }
      if (fx.op === "revive_ally") {
        // REVIVAL BLESSING brings one knocked-out team-mate back, at a share of its maximum.
        if (!this.abilityOpsOn) continue;
        const share = Math.max(0, Math.min(1, Number(fx.fraction) || 0.5));
        const bench = (this.benchPool?.[m.s] || []).find((x) => x && x.out);
        if (!bench) { did.push("but there was nobody to bring back"); continue; }
        bench.out = false;
        bench.hp = share;
        if (bench.st) for (const key of Object.keys(bench.st)) bench.st[key] = 0;
        did.push("brought a team-mate back");
        continue;
      }
      if (fx.op === "hazard") {
        if (!this.hazardsOn || !board) continue;
        const kind = String(fx.hazard || "");
        // `side: "foe"` is the registry's own word; Stone Axe and Ceaseless Edge carry no
        // side at all and lay them on the side they hit, which is the same side.
        const at = 1 - m.s;
        const have = hazardLayers(board.hz[at], kind);
        const cap = Math.max(1, Math.trunc(Number(fx.max_layers) || 1));
        if (have >= cap) continue;
        board.hz[at] = setHazardLayers(board.hz[at], kind, have + 1);
        did.push(kind.replace(/_/g, " "));
        continue;
      }
      if (fx.op === "clear_user_hazards" || fx.op === "clear_field_conditions"
        || fx.op === "clear_substitutes_hazards") {
        if (!this.hazardsOn || !board) continue;
        // Rapid Spin and Mortal Spin sweep the USER's side; Defog and Tidy Up sweep both.
        const scope = String(fx.scope || "");
        const sides = fx.op === "clear_user_hazards" && scope !== "all" ? [m.s] : [0, 1];
        let swept = false;
        for (const side of sides) {
          if (!board.hz[side]) continue;
          board.hz[side] = 0;
          swept = true;
        }
        if (swept) did.push("cleared the hazards");
        continue;
      }
      if (fx.op === "screen" || fx.op === "clear_screen") {
        // REFLECT, LIGHT SCREEN, AURORA VEIL, GLITZY GLOW and BADDY BAD put one up; BRICK BREAK,
        // PSYCHIC FANGS and RAGING BULL take one down. THE FIELD IS NOT A TARGET, so these are
        // handled here with the weather and the terrain rather than inside the per-target loop,
        // which is handed nothing for an op with no target word.
        //
        // Gated on the same rule as the weather and the terrain, because that is what they are:
        // a field condition with a turn count. Under rule 0 nothing expires and nothing is set,
        // which is the board every caller older than the rule was getting.
        if (!this.fieldTurnsOn || !board || !board.sc) continue;
        const kind = String(fx.screen || "");
        if (!SCREEN_KINDS.includes(kind)) continue;
        if (fx.op === "screen") {
          // AURORA VEIL NEEDS THE SNOW, which is its own entry's word (`requires_weather`) and
          // the one clause that makes it fail. Without it the move is simply refused, exactly
          // as the game refuses it.
          const needs = String(fx.requires_weather || "");
          if (needs && WEATHERS[board.w] !== needs) {
            did.push("but there was no snow");
            continue;
          }
          // Already up: the move fails rather than resetting the counter, which is the game's
          // own rule and also what stops a searched line spending every turn on it.
          if (screenTurns(board.sc[m.s], kind) > 0) continue;
          // HOW LONG IS THE HOLDER'S QUESTION, not the registry's. Every screen entry says
          // `turns: 5`, which is the plain length; a Light Clay buys eight, and `screenLength`
          // is the one place that knows which -- the same shape as `fieldLength` for the
          // weather rocks beside it.
          board.sc[m.s] = setScreenTurns(board.sc[m.s], kind, this.screenLength(m.u));
          did.push(kind.replace(/_/g, " "));
        } else {
          // `target_side` is the registry's own word for the side being hit, which for a
          // damaging move is the other one. These three are damaging, so they arrive through
          // `secondaries` -- this branch is here for completeness and for a status move that
          // ever carries the op.
          const at = String(fx.target || "target_side") === "user_side" ? m.s : 1 - m.s;
          if (screenTurns(board.sc[at], kind) <= 0) continue;
          board.sc[at] = setScreenTurns(board.sc[at], kind, 0);
          did.push(`broke the ${kind.replace(/_/g, " ")}`);
        }
        continue;
      }
      if (fx.op === "weather" || fx.op === "terrain") {
        if (!this.fieldTurnsOn || !board) continue;
        if (fx.op === "weather") {
          const weather = String(fx.weather || "");
          const index = WEATHERS.indexOf(weather);
          if (index < 0 || board.w === index) continue;
          board.w = index;
          board.wt = this.fieldLength(m.u, weather);
          did.push(weather);
        } else {
          const terrain = String(fx.terrain || "");
          const index = TERRAINS.indexOf(terrain);
          if (index < 0 || board.t === index) continue;
          board.t = index;
          board.tt = this.fieldLength(m.u, null);
          did.push(`${terrain} Terrain`);
          this.seedsFire(active, board, events);
        }
        continue;
      }
      // EVERY TARGET WORD THE REGISTRY USES, not the two that were recognised. `target` and
      // everything else was read as "the user", so a Cotton Spore dropped its OWN Speed and a
      // Coaching boosted the user instead of the ally it is for.
      for (const at of this.effectTargets(fx, m, target, active)) {
        if (!alive(at)) continue;
        if (fx.op === "status") {
          // The same gate a modelled status move passes: a Pokemon it cannot touch is not
          // statused by it. Without this a Thunder Wave paralysed a Ground type.
          if (at !== m && !this.canStatus(m, at, info, active[1 - m.s] || [])) continue;
          if (this.applyStatus(at, String(fx.status || ""), weight) > 0) did.push(String(fx.status || "status"));
        } else if (fx.op === "stage") {
          const amount = Number(fx.amount) || 0;
          if (!amount) continue;
          const before = STAGE_FIELDS.map((key) => at[key] || 0).join(",");
          this.shiftStages(at, fx.stats, amount * weight);
          // Reported only if it MOVED. `shiftStages` maps no field for evasion or accuracy and
          // refuses a drop on a Clear Body holder, and `did` claimed it anyway.
          if (STAGE_FIELDS.map((key) => at[key] || 0).join(",") !== before) {
            did.push(`${amount > 0 ? "+" : ""}${amount} ${(fx.stats || []).join("/")}`);
          }
        } else if (fx.op === "heal" || fx.op === "weather_heal") {
          // Moonlight, Morning Sun and Synthesis restore a half normally, two thirds in sun and
          // only a QUARTER in any other weather -- which is the difference between a recovery
          // move and a wasted turn under an opposing Rain or Sand. They compiled to a flat half
          // until the registry learnt the clause, and the three fractions are read here exactly
          // as the Companion reads them (mcts/engine.py).
          const share = fx.op === "weather_heal"
            ? Math.max(0, Math.min(1, weatherHealShare(fx, WEATHERS[board ? board.w : this.fixedWeather])))
            : Math.max(0, Math.min(1, Number(fx.fraction) || 0));
          if (share <= 0 || at.hp >= 1) continue;
          const was = at.hp;
          at.hp = Math.min(1, at.hp + share * weight);
          // Not owed, PAID -- a recovery move moves health the moment it is used, and the stream
          // has no step for it, so the page finds it at the end of the turn like any other
          // residual. Recorded for the same reason: without this a Roost read "Staraptor
          // recovered" with nothing to say which of the turn's half-dozen reasons it was.
          this.chargeWhy(at, "heal", -(at.hp - was));
          did.push("heal");
        } else if (fx.op === "hp_cost") {
          // BELLY DRUM, CLANGOROUS SOUL, FILLET AWAY and SHED TAIL buy what they do with HP, and
          // the cost was never charged -- the op was not runnable, so none of the four could be
          // chosen at all. Clangorous Soul is 45% of the Kommo-o in the current meta, which is
          // what `tests/run-op-coverage.mjs` ranked it by.
          //
          // The DAMAGING ones are not here and must not be: Steel Beam, Mind Blown and
          // Chloroblast carry the same op, but they are charged by NAME in the damage calculator
          // (`engine.js`, MAX_HP_RECOIL_FRACTIONS), which reaches every consumer and knows Rock
          // Head. Charging them here as well would take their half twice. They are damaging, so
          // they never reach this method at all -- but they do reach `secondaries`, which is
          // deliberately left without a branch for the same reason.
          const share = Math.max(0, Math.min(1, Number(fx.fraction) || 0));
          if (share <= 0) continue;
          const was = at.hp;
          at.hp = Math.max(0, at.hp - share * weight);
          if (at.hp <= 1e-9) { at.hp = 0; at.out = true; }
          this.chargeWhy(at, "hpcost", was - at.hp);
          did.push("spent its own HP");
        } else if (fx.op === "set_stage") {
          // BELLY DRUM, AND ONLY BELLY DRUM: it does not raise Attack by six, it SETS it to the
          // sixth stage, so a Pokemon already at +2 gains four and one already at +6 gains
          // nothing. A `stage` op cannot say that, which is why the registry has its own word.
          //
          // It reached the website late: the exporter's whitelist shipped Belly Drum's `hp_cost`
          // and not this, so the site had a move that spends half a health bar for nothing --
          // which is exactly why `hp_cost` could not be made runnable on its own.
          const field = stageField(fx.stat);
          if (!field) continue;
          const want = clampStage(Math.trunc(Number(fx.value) || 0));
          const step = want - (Number(at[field]) || 0);
          if (!step) continue;
          // Through `shiftStages`, which is the one place that knows Clear Body, Contrary,
          // Hyper Cutter and the carried remainder, rather than writing the field and going
          // round all of them.
          this.shiftStages(at, [String(fx.stat || "")], step * weight);
          did.push("maximised its Attack");
        } else if (fx.op === "cure_status") {
          // REST, HEAL BELL, AROMATHERAPY, REFRESH, PURIFY, JUNGLE HEALING, LUNAR BLESSING,
          // SPARKLY SWIRL and TAKE HEART. None of them could be CHOSEN before this branch
          // existed: `Solver.effectActions` refuses a status move unless EVERY one of its ops is
          // runnable, so one unread op took the whole move off the sheet rather than running the
          // rest of it. Rest is the clearest case -- cure_status + heal + sleep, and the comment
          // there says exactly why running two of the three would be worse than running none.
          const names = (fx.statuses || []).map((entry) => statusField(entry)).filter(Boolean);
          const freed = this.clearStatus(at, weight, names);
          if (freed > 0) { cured += freed; did.push("cured its status"); }
        } else if (fx.op === "electric_boost") {
          // Charge. Its other op is the +1 Sp. Def, applied by the `stage` branch as usual.
          at.charged = true;
          did.push("charged itself");
        } else if (fx.op === "flinch") {
          if (at.k.flinchProof || at.k.secondaryProof) continue;
          at.flinchP = 1 - (1 - at.flinchP) * (1 - weight);
          did.push("flinch");
        }
      }
    }
    return { did, missed: false, later };
  }

  /**
   * Who one registry op is aimed at. The registry's own words, all of them.
   *
   * `user_or_ally` is a choice the player does not get to make here, so it goes to the user,
   * which is what every move carrying it is normally used for.
   */
  effectTargets(fx, m, target, active) {
    const word = String(fx.target || "user");
    const mine = active?.[m.s] || [];
    const foes = active?.[1 - m.s] || [];
    const ally = mine.filter((x) => x && x !== m);
    switch (word) {
      case "target": return target ? [target] : [];
      // After You, Quash, Instruct (`champions-moves.js`): the one Pokemon chosen, either side.
      case "any": return target ? [target] : [];
      case "foe_side": return foes.filter(Boolean);
      case "all_others": return [...foes, ...ally].filter(Boolean);
      case "ally_side": return [m, ...ally];
      case "party": {
        // HEAL BELL AND AROMATHERAPY cure the whole PARTY, bench included -- and `party` was a
        // word this method had never been told, so it fell through `default` and both moves
        // cured their own user and nobody else.
        //
        // The bench is already handed to the engine for two other things that need it
        // (`benchPool`: who is down, for Revival Blessing, and whether a pivot has anybody to
        // go to). Where it is not set -- the recorded tournament path never sets it -- the move
        // reaches our side of the field, which is the half that can matter inside a four-turn
        // search anyway. A fainted team-mate is dropped by the `alive` check in the caller.
        const pool = this.benchPool?.[m.s];
        if (!pool || !pool.length) return [m, ...ally];
        const standing = new Set([m, ...ally]);
        return [m, ...ally, ...pool.filter((x) => x && !standing.has(x))];
      }
      case "ally": return ally;
      case "user":
      case "user_or_ally":
      default: return [m];
    }
  }

  /** A stat change spread over the five stages this model carries, in whole steps only. */
  /**
   * Whether a two-turn move must spend THIS turn charging, for a user not already charging it.
   *
   * Two things release it at once, the same two the Companion checks
   * (mcts/engine.py `_charge_skips_delay`): the move's own weather is up -- Rain for Electro
   * Shot, Sun for Solar Beam and Solar Blade -- or the user holds a Power Herb, which pays for
   * one charge and is spent doing it.
   */
  chargeDelay(m, info, board) {
    const op = info?.charge;
    if (!op) return false;
    const skip = String(op.skip_weather || "");
    if (skip && WEATHERS[board.w] === skip) return false;
    if (!m.herbUsed && compact(m.u.mon?.item || "") === "powerherb") {
      m.herbUsed = true;
      this.itemSpent(m);
      return false;
    }
    return true;
  }

  /**
   * The charging turn. `on_charge` is paid HERE and not on the release, because the move's own
   * text says so ("The user's Sp. Atk stat is boosted by 1 stage on the turn this move is used"
   * -- Electro Shot, Meteor Beam), and a `semi_invulnerable` user goes away until it lands.
   */
  beginCharge(m, info, slot, events, s, target = -1) {
    const op = info.charge;
    const nested = op.on_charge;
    if (nested && String(nested.op || "") === "stage") {
      this.shiftStages(m, nested.stats || [], Number(nested.amount) || 0);
    }
    m.charging = info.key;
    m.chargeSlot = slot;
    // THE SEAT IT WAS AIMED AT. A charging Pokemon attacks the slot it chose, and the
    // action list offers that one target when it lands -- see `slotCandidates`. Kept as a
    // number so -1 means "no single target" (a spread move) rather than "seat 0".
    m.chargeTarget = Number.isInteger(target) && target >= 0 ? target : -1;
    // `charge_then` stands there and can be hit; the others are away (Fly, Dig, Dive, Bounce,
    // Phantom Force), which `deal` reads as a refusal on every hit aimed at them.
    m.hidden = String(op.op || "") !== "charge_then";
    events?.push({ s, kind: "charging", actor: m.u, move: info.name, away: m.hidden });
  }

  /**
   * The one place both action loops ask "does this move use finish this turn?".
   * Returns true when the action was spent charging and the caller must move on.
   */
  chargeStep(m, pre, slot, board, events, s, target = -1) {
    const info = m.u.moves[slot];
    if (!info?.charge) return false;
    if (pre.charging === info.key) {
      m.charging = "";
      m.chargeSlot = -1;
      m.chargeTarget = -1;
      m.hidden = false;
      // `effect` is the op's OTHER nested slot, and the opposite of `on_charge`: what the move
      // does when it lands rather than when it is started (Geomancy's +2 Sp. Atk / Sp. Def /
      // Speed). A damaging move's release goes on to deal its damage below; Geomancy has no
      // damage, so without this its release would do nothing at all.
      const landed = info.charge.effect;
      if (landed && String(landed.op || "") === "stage") {
        this.shiftStages(m, landed.stats || [], Number(landed.amount) || 0);
      }
      events?.push({ s, kind: "release", actor: m.u, move: info.name });
      return false;
    }
    if (!this.chargeDelay(m, info, board)) {
      // THE CHARGE TURN IS SKIPPED, NOT THE CHARGING EFFECT. Electro Shot's own text is "in the
      // first turn the user raises its Sp. Atk by one stage and in the second turn it attacks;
      // in rain the user needs no charge turn, and the same with a Power Herb" -- so in rain it
      // raises Sp. Atk AND attacks on the same turn. Paying `on_charge` only inside
      // `beginCharge` lost the boost in exactly the cases the move is built for.
      const nested = info.charge.on_charge;
      if (nested && String(nested.op || "") === "stage") {
        const before = { atk: m.atk, spa: m.spa };
        this.shiftStages(m, nested.stats || [], Number(nested.amount) || 0);
        // ...and THIS turn's hit has to be priced with it. Damage reads the frozen run state
        // (`pre.atk` / `pre.spa`), which was taken before the action began, so the raise would
        // otherwise only reach the NEXT turn -- which is the one case this move never has.
        // Each action owns its own `pre` (`freezeRun`), so this reaches nothing else in the run.
        if (pre && pre !== m) {
          if (m.atk !== before.atk) pre.atk = m.atk;
          if (m.spa !== before.spa) pre.spa = m.spa;
        }
        events?.push({ s, kind: "charge-boost", actor: m.u, move: info.name });
      }
      return false;
    }
    this.beginCharge(m, info, slot, events, s, target);
    return true;
  }

  shiftStages(unit, stats, amount, self = false) {
    if (!alive(unit) || !Array.isArray(stats) || !amount) return;
    // `self` is a change a Pokemon does to ITSELF (TOURNAMENT_SELF_STAT). Clear Body, White
    // Smoke, Full Metal Body and Hyper Cutter refuse a drop coming from the other side and do
    // NOT refuse this one -- Superpower lowers a Hyper Cutter holder's Attack, and the app's
    // rollout and this site's own calculator both exempt it (`engine.js
    // selfStatChangeAfterAbility`). Every existing caller omits the argument and is unchanged.
    if (amount < 0 && !self && unit.k.statProof) return;
    let fell = 0;
    for (const raw of stats) {
      const field = stageField(raw);
      if (!field) continue;
      if (field === "atk" && amount < 0 && !self && unit.k.hyperCutter) continue;
      // Big Pecks keeps its Defense, Keen Eye and Illuminate their accuracy
      // (TOURNAMENT_ABILITY_OPS). `stat_drop_immunity` has been shipped since the registry
      // existed and had no reader; `statProof` above is the all-stats one and is hand-listed.
      if (amount < 0 && !self && this.abilityOpsOn && unit.k.dropProof?.has(field)) continue;
      // The REMAINDER is carried and only whole stages are spent. A fractional stage would land
      // in the damage cache key and multiply the number of entries -- measured at +147% engine
      // calls -- for a difference smaller than one step of the stage table.
      const carry = `${field}Part`;
      const total = (unit[carry] || 0) + amount;
      const whole = total < 0 ? Math.ceil(total) : Math.floor(total);
      unit[carry] = total - whole;
      const was = unit[field] || 0;
      if (whole) unit[field] = clampStage(was + whole);
      if ((unit[field] || 0) < was) fell += 1;
      this.stageMoved(unit, field, was);
    }
    // DEFIANT AND COMPETITIVE answer EVERY drop the other side causes (CHAMPIONS_RULES): a
    // Parting Shot, a Fire Lash, a Tickle -- +2 for each stat that fell, so a Parting Shot gives
    // a Kingambit +4. Only `lowerStats`' [Attack, Sp. Atk, Speed] table answered before. A
    // White Herb then puts back whatever is still below zero.
    if (this.championsOn && amount < 0 && !self && fell) {
      const boost = LOWERED_STAT_BOOST[compact(unit.u?.mon?.ability || "")];
      // Once per stat that fell, and said once per stat, as the game does.
      for (let i = 0; boost && i < fell; i += 1) {
        this.raiseFor(unit, "atk", boost[0], unit.u.mon.ability);
        this.raiseFor(unit, "spa", boost[1], unit.u.mon.ability);
      }
      this.herbRestores(unit);
    }
  }

  /**
   * A stage that moved, told to whoever is listening (`onStage`, set only by a played turn:
   * `PlayGame.watchTurn`). Nothing listens in a search or in the Tournament Test, so this is
   * one property read there. `cause` is the Ability that moved it, when one did.
   */
  stageMoved(unit, field, was, cause = "") {
    if (this.onStage && (unit[field] || 0) !== was) this.onStage(unit, field, was, unit[field] || 0, cause);
  }

  /** `by` stages onto one field, and reported (`stageMoved`). */
  raiseFor(unit, field, by, cause = "") {
    if (!by) return;
    const was = unit[field] || 0;
    unit[field] = clampStage(was + by);
    this.stageMoved(unit, field, was, cause);
  }

  /**
   * Can this Pokemon still use the move in `slot`? (TOURNAMENT_PP)
   *
   * True whenever the rule is off or the slot has no counter, so every existing caller keeps
   * the list it had.
   */
  /**
   * Whether this slot is shut off right now (Cursed Body, TOURNAMENT_ABILITY_OPS).
   *
   * Asked beside `hasPp` by every action generator there is -- `solver.js slotCandidates`,
   * `play-game.js slotActions` and the planner -- because a move the game will not let you
   * use has to be missing from ALL of them or the search plans a turn the board refuses.
   */
  slotDisabled(m, slot) {
    // Disable itself (CHAMPIONS_RULES) uses the same two fields as Cursed Body.
    return Boolean((this.abilityOpsOn || this.championsOn) && m && m.disabledTurns > 0 && m.disabledSlot === slot);
  }

  /**
   * MOODY: one stat up two stages, another down one, at the end of every turn.
   *
   * ROLLED, like Cursed Body and for the same reason: there is no half of a stat stage to
   * carry, and `shiftStages` spends whole ones. With no roll lent to it -- the expectation
   * engine, where this rule is off anyway -- nothing happens, which beats inventing an
   * average Pokemon that is permanently +0.4 in everything.
   */
  moodyStages(m) {
    if (!this.abilityOpsOn || !m?.k?.moody || !alive(m)) return;
    const roll = this.effectRoll;
    if (!roll) return;
    const names = ["attack", "defense", "special_attack", "special_defense", "speed"];
    const pick = (list) => list[Math.min(list.length - 1, Math.floor(roll() * list.length))];
    const up = pick(names);
    const down = pick(names.filter((n) => n !== up));
    if (m.k.moody.raise) this.shiftStages(m, [up], m.k.moody.raise);
    if (m.k.moody.lower) this.shiftStages(m, [down], m.k.moody.lower);
  }

  /**
   * LEECH SEED, settled BEFORE the residual loop and not inside it.
   *
   * The loop walks side 0 and then side 1, spending each Pokemon's `resid` as it reaches it.
   * A seeded Pokemon on side 1 crediting a drinker on side 0 therefore credited somebody
   * whose residual had already been paid, and the heal vanished -- measured: the target lost
   * its eighth and the seeder gained nothing. Both sides are owed here, before either is paid.
   *
   * The drinker gains the same number of POINTS the seeded one loses, which is a different
   * SHARE for each of them.
   */
  leechSeed(active) {
    if (!this.abilityOpsOn) return;
    for (const side of active) {
      for (const m of side) {
        if (!m || m.out) continue;
        if (m.seededBy !== 0 && m.seededBy !== 1) continue;
        // MAGIC GUARD (V579): the move does NOTHING to its holder -- so the drinker gets nothing
        // either, rather than nobody being hurt and somebody being fed. `continue` before the
        // charge is what says both at once.
        if (m.k.magicGuard) continue;
        m.resid = (m.resid || 0) + 1 / 8;
        this.chargeWhy(m, "seed", 1 / 8);
        const drinker = (active[m.seededBy] || []).find((x) => x && !x.out);
        if (!drinker) continue;
        const points = (1 / 8) * (m.k.maxHp || 1);
        const sapped = points / Math.max(1, drinker.k.maxHp || 1);
        drinker.resid = (drinker.resid || 0) - sapped;
        this.chargeWhy(drinker, "sapped", -sapped);
      }
    }
  }

  /**
   * Does this move take its user off the field, and does it carry its stages with it?
   *
   * One reader for both kinds: U-turn, Flip Turn and Volt Switch are ATTACKS and go through
   * `attack`; Parting Shot, Baton Pass, Chilly Reception and Teleport are status moves and go
   * through `runEffectOps`. Both ask here.
   */
  pivotOf(info) {
    if (!this.pivotOn) return null;
    const fx = (info?.fx || []).find((e) => e.op === "pivot");
    return fx ? { keepsState: Boolean(fx.pass_state) } : null;
  }

  /** Flag the user to leave at the end of the turn -- but only if it has somewhere to go. */
  markPivot(m, info, sides, active) {
    const pivot = this.pivotOf(info);
    if (!pivot || !alive(m)) return false;
    // Nothing ON THE BENCH, nothing to switch to, so the move simply does its damage. It is
    // `refill`'s own test, asked here so the flag never outlives the turn that set it -- and
    // it has to exclude whoever is STANDING, or a Doubles partner counts as a bench Pokemon
    // and a side down to its last two flags a switch that `refill` then cannot make.
    const standing = active?.[m.s] || [];
    const bench = (sides?.[m.s] || []).some((x) => x && x !== m && !x.out && x.hp > 0
      && !standing.includes(x));
    if (!bench) return false;
    m.pivoting = true;
    m.pivotKeepsState = pivot.keepsState;
    return true;
  }

  /**
   * ZERO TO HERO: Palafin comes back from the bench as its Hero Form, and stays that way.
   *
   * Called wherever a Pokemon leaves the field -- a chosen switch, a pivot, a bail-out -- and
   * it swaps the unit the way `stanceUnit` does for Aegislash. Once only: the Hero Form has no
   * `switch_out_form` of its own, so the second trip through here finds nothing to do.
   */
  leaveField(m) {
    // Unburden's Speed lasts for the stay it was earned in (ITEM_TRIGGERS). The item does NOT
    // come back -- it was used -- so a Pokemon that returns is itemless and at its plain Speed.
    if (m) m.unburden = false;
    if (m && this.championsOn) {
      // A run of protecting moves ends when its user leaves, and so do a Choice item's lock and
      // every stat stage -- Sp. Def included, which the chosen-switch path left behind, so a
      // Calm Mind Latias came back still at +1 (CHAMPIONS_RULES).
      m.guardChain = 0;
      m.stalled = false;
      m.choiceLock = -1;
      m.spd = 0;
      m.taunted = false;
      m.tauntTurns = 0;
      m.throatChop = 0;
      // ...and a recharge it still owed: the Pokemon that comes back is not tired (CHAMPIONS_RULES).
      m.mustRecharge = 0;
      m.flashFire = false;
      m.lastMove = "";
      m.encoreMove = "";
      m.encoreTurns = 0;
      // A Perish Song count, a Yawn, a Substitute and a Disable all end when their Pokemon leaves
      // the field (`champions-moves.js`) -- Cursed Body's disable included, which outlived a
      // switch until now.
      m.perish = 0;
      m.drowsy = 0;
      m.subHp = 0;
      m.disabledSlot = -1;
      m.disabledTurns = 0;
      m.lastKind = 0;
      m.lastSlot = -1;
      m.lastAimS = -1;
      m.lastAimSeat = -1;
      if (alive(m)) {
        const ability = compact(m.u.mon.ability || "");
        // REGENERATOR: a third of its health back as it goes, by switch or by pivot.
        if (ability === "regenerator") m.hp = Math.min(1, m.hp + 1 / 3);
        // NATURAL CURE on EVERY way off the field. `applySwitches` cured on a chosen switch
        // only, so a U-turn or a Parting Shot left the burn on.
        if (this.abilityOpsOn && m.k?.cureOnSwitchOut && m.st) {
          for (const key of Object.keys(m.st)) m.st[key] = 0;
          m.burn = false;
          m.sleep = false;
          m.idle = 0;
        }
      }
    }
    if (!this.abilityOpsOn || !m || !m.k?.switchOutForm) return false;
    const next = this.stanceUnit(m.u, m.k.switchOutForm);
    if (!next || next === m.u) return false;
    m.u = next;
    m.k = next.kit;
    return true;
  }

  /**
   * DYNAMIC SPEED ORDER, as Pokemon Champions plays a turn (and every game since Sword and
   * Shield): once an action is done, the ones still to come are put in order again by the Speed
   * their Pokemon has NOW. That is how a Prankster Tailwind lets its partner outspeed in the very
   * turn it went up, how an Icy Wind slows what it hit for the rest of that turn, and how a
   * paralysis or an Unburden takes effect before the turn is over. The engine ordered a turn
   * once, from the Speeds it began with, so none of those touched the turn they happened in.
   *
   * Priority does not move: the game decides a move's bracket when the turn starts. Trick Room is
   * read off the board as it stands, so one set this turn turns the rest of it round. Twins are
   * found again in what is left (`tieRuns`), and a run is never split -- this is only called
   * where one ends. The entries are the turn's own (`planFor`, `planSide` build them fresh), so
   * writing `sp` back changes nothing outside this turn.
   */
  reorderRest(actions, from, board, turn, runs) {
    if (from >= actions.length - 1) return;
    for (let j = from; j < actions.length; j += 1) {
      const a = actions[j];
      if (a.m && !a.m.out) a.sp = this.speed(a.m, board);
    }
    let rest = this.playedTies()
      ? this.orderPlayed(actions.slice(from), board.tr > 0)
      : orderActions(actions.slice(from), board.tr > 0, turn, this.seatRule);
    // AN ACTION AFTER YOU, INSTRUCT OR QUASH MOVED KEEPS ITS PLACE (CHAMPIONS_RULES): "next" at
    // the front, in the order they were put there, and "last" behind everything else -- in
    // Speed order among themselves, as the game's queue puts every quashed Pokemon after every
    // other move. Only `placeAction` sets `order`, so without those moves this is the sort above.
    const pinned = rest.some((a) => a.order);
    if (pinned) {
      const next = rest.filter((a) => a.order === "next").sort((a, b) => a.orderSeq - b.orderSeq);
      rest = [...next, ...rest.filter((a) => !a.order), ...rest.filter((a) => a.order === "last")];
    }
    for (let j = from; j < actions.length; j += 1) actions[j] = rest[j - from];
    if (runs && this.playedTies()) {
      for (let j = from; j < actions.length; j += 1) runs[j] = j;
    } else if (runs && pinned) {
      this.recutRuns(actions, runs, from);
    } else if (runs) {
      const tail = tieRuns(rest);
      for (let j = from; j < actions.length; j += 1) runs[j] = tail[j - from] + from;
    }
  }

  /**
   * The runs from `from` on, cut the way `tieRuns` cuts them -- twins of one priority and Speed
   * act together -- except that an action placed by After You, Instruct or Quash is always a run
   * of its own (CHAMPIONS_RULES). In a played turn every action is its own run anyway.
   */
  recutRuns(actions, runs, from) {
    const played = this.playedTies();
    for (let k = from; k < actions.length; k += 1) {
      const a = actions[k];
      const b = actions[k - 1];
      const fresh = played || k === from || !b || a.order || b.order
        || !(a.pr === b.pr && a.sp === b.sp && byIdentity(a.m.u, b.m.u) === 0);
      runs[k] = fresh ? k : runs[k - 1];
    }
  }

  /**
   * AFTER YOU, INSTRUCT AND QUASH (CHAMPIONS_RULES): put `moved` -- an action still to come in
   * the turn `plannedTurn` is playing, or a new one -- straight after the action being played
   * (`"next"`, the game's "prioritise") or behind every other move (`"last"`). False when the
   * action has already been played, or there is no turn being played to move it in.
   */
  placeAction(moved, where) {
    const q = this.turnQueue;
    if (!q || !moved) return false;
    const { actions, runs } = q;
    const at = actions.indexOf(moved);
    if (at >= 0 && at <= q.i) return false;
    if (at > q.i) {
      actions.splice(at, 1);
      if (runs) runs.splice(at, 1);
    }
    moved.order = where;
    this.orderSeq = (this.orderSeq || 0) + 1;
    moved.orderSeq = this.orderSeq;
    const into = where === "next" ? q.i + 1 : actions.length;
    actions.splice(into, 0, moved);
    if (runs) {
      runs.splice(into, 0, into);
      this.recutRuns(actions, runs, q.i + 1);
    }
    return true;
  }

  /** The action `m` still has to play this turn, or null (it has moved, or it is not moving). */
  pendingAction(m) {
    const q = this.turnQueue;
    if (!q || !m) return null;
    for (let j = q.i + 1; j < q.actions.length; j += 1) if (q.actions[j].m === m) return q.actions[j];
    return null;
  }

  /** Whether Speed ties are rolled: a played turn (`effectRoll`) under CHAMPIONS_RULES. */
  playedTies() {
    return Boolean(this.championsOn && this.effectRoll && this.seatRule >= 1);
  }

  /**
   * `orderActions` for a played turn: priority, then Speed, then a coin for a tie. The coin is
   * drawn only when there IS a tie, and once per action per turn, so a game without a tie rolls
   * exactly what it rolled before and a re-sort in the middle of the turn keeps the toss.
   */
  orderPlayed(actions, trickRoom) {
    const ahead = (a, b) => b.pr - a.pr || (trickRoom ? a.sp - b.sp : b.sp - a.sp);
    actions.sort((a, b) => ahead(a, b) || byIdentity(a.m.u, b.m.u));
    for (let i = 0; i < actions.length;) {
      let j = i + 1;
      while (j < actions.length && ahead(actions[i], actions[j]) === 0) j += 1;
      if (j - i > 1) {
        const tied = actions.slice(i, j);
        for (const a of tied) if (a.coin === undefined) a.coin = this.effectRoll();
        tied.sort((a, b) => a.coin - b.coin);
        for (let k = i; k < j; k += 1) actions[k] = tied[k - i];
      }
      i = j;
    }
    return actions;
  }

  /**
   * `out` leaves the field for `into`, which takes its seat: the swap a bail-out and a pivot
   * make (TOURNAMENT_BAIL, TOURNAMENT_PIVOT), at the end of a turn in `refill` -- or, in a
   * played turn under CHAMPIONS_RULES, the moment the move is done (`pivotNow`).
   */
  swapOff(out, into, s, slot, active, sides, events, bails, keepsState) {
    const outIx = out.ix;
    const intoIx = into.ix;
    sides[s][outIx] = into;
    sides[s][intoIx] = out;
    out.ix = intoIx;
    into.ix = outIx;
    into.justIn = true;
    // It happened HERE, at the end of the turn, and not with the chosen switches at the
    // start of it. Without this the stream worked the switch out from the `ix` it can see
    // afterwards and put the step at the top, so a log read "Golisopod went back, and out
    // came Rillaboom" and then showed Golisopod taking both of that turn's Rock Slides.
    // By TAG, which is the row's own index and needs no lookup. `label` lives on the
    // Solver, not here.
    events?.push({ s, kind: bails ? "bailout" : "pivotout", actor: out.u, into: into.u,
                   outTag: out.tag, inTag: into.tag,
                   // The Ability that did it, so the line can say so. Only a bail-out has
                   // one -- a pivot is a move, and its own "used U-turn" line came first.
                   ability: bails ? (out.u?.mon?.ability || "") : "" });
    // Stat stages are lost the moment a Pokemon leaves the field, exactly as in
    // `applySwitches`, and so are its volatiles -- unless this is a BATON PASS, whose
    // whole point is that they go to whoever comes in.
    if (keepsState) {
      into.atk = out.atk || 0;
      into.spa = out.spa || 0;
      into.spe = out.spe || 0;
      into.def = out.def || 0;
      into.spd = out.spd || 0;
    }
    out.atk = 0;
    out.spa = 0;
    out.spe = 0;
    out.def = 0;
    out.spd = 0;
    out.charged = false;
    out.charging = "";
    out.chargeSlot = -1;
    out.chargeTarget = -1;
    out.hidden = false;
    out.commanding = false;
    out.entryFired = false;
    if (out.st) out.st.cnf = 0;
    // Off the field, so its entry Ability has not fired where it stands next. Only the
    // Solver and the played game read this (`Solver.applyChosenTurn`); `refill` calls
    // `enter` on arrivals itself and never asks. Cleared here so a Pokemon that pivots or
    // bails out and is later switched back in sets its weather again, which is what the
    // game does -- the same defect `applySwitches` had, through the other door off the
    // field. `entered` is left alone: see the note there.
    out.entryDone = false;
    this.leaveField(out);
    // The per-TURN bookkeeping the loop below would have done for it. It is on the
    // bench now, so that loop never reaches it, and it must not come back next turn
    // still holding this turn's flinch or counted as having protected.
    out.flinch = false;
    out.guardedLast = out.guard;
    // Leaving the field ends a run of protecting moves (CHAMPIONS_RULES).
    out.guardChain = 0;
    out.allySwitchChain = 0;
    out.allySwitched = false;
    out.stalled = false;
    out.guard = false;
    out.helped = false;
    out.taunted = false;
    out.tauntTurns = 0;
    out.acted = 0;
    out.outScale = 1;
    out.flinchP = 0;
    out.took = 0;
    active[s][slot] = into;
  }

  /**
   * A PIVOT IN A PLAYED TURN LEAVES AT ONCE (CHAMPIONS_RULES): U-turn, Volt Switch, Flip Turn,
   * Parting Shot, Baton Pass, Chilly Reception and Teleport send their user back the moment
   * the move is done. Whoever comes in stands in that seat for the rest of the turn -- the moves
   * still to come that were aimed at the seat land on it (`replacedBy`) -- and its entry
   * Ability goes off there and then. Only with a roller to hand: the search keeps the end-of-
   * turn swap, whose seat rule it was written around.
   *
   * `m.pivotInto` is who the player picked, when the pick is still free; otherwise the first
   * Pokemon on the bench.
   */
  pivotNow(m, active, board, events) {
    if (!this.championsOn || !this.effectRoll || !m || !m.pivoting) return false;
    const s = m.s;
    const slot = active[s].indexOf(m);
    const sides = this.benchPool;
    if (slot < 0 || !sides?.[s]) return false;
    const free = (x) => Boolean(x) && x !== m && !x.out && x.hp > 0 && !active[s].includes(x);
    const into = free(m.pivotInto) ? m.pivotInto : sides[s].find(free) || null;
    const keepsState = Boolean(m.pivotKeepsState);
    m.pivoting = false;
    m.pivotKeepsState = false;
    m.pivotInto = null;
    if (!into) return false;
    this.swapOff(m, into, s, slot, active, sides, events, false, keepsState);
    m.replacedBy = into;
    into.entryDone = true;
    into.entered = true;
    // Its first turn on the field is the NEXT one, so it keeps `justIn` through this turn's end
    // (Fake Out next turn), as a Pokemon switched in by choice does.
    into.switchedIn = true;
    this.enter(into, active, board, events);
    return true;
  }

  /** One turn off a Magnet Rise, and a Destiny Bond lasts only the turn it was set. */
  tickVolatiles(m) {
    if (!m) return;
    if (m.levitateTurns > 0) m.levitateTurns -= 1;
    m.destinyBond = false;
  }

  /** One turn off a Cursed Body or a Disable, at the end of the turn, beside the field's own
   *  counts. Its end is said under CHAMPIONS_RULES, as the game says it. */
  tickDisable(m, events = null) {
    if (!m || !(m.disabledTurns > 0)) return;
    m.disabledTurns -= 1;
    if (m.disabledTurns <= 0) {
      m.disabledTurns = 0;
      m.disabledSlot = -1;
      if (this.championsOn && alive(m)) events?.push({ s: m.s, kind: "disableend", actor: m.u });
    }
  }

  /**
   * Can Last Resort be used from `slot` now? (TOURNAMENT_LAST_RESORT)
   *
   * True for every other slot and whenever the rule is off, so every caller keeps the list it
   * had. A Pokemon whose only move is Last Resort waits for nothing.
   */
  lastResortReady(m, slot) {
    if (!this.lastResortOn || !m || !m.u) return true;
    const lr = m.u.lastResortSlot;
    if (!(lr >= 0) || slot !== lr) return true;
    const others = m.u.lrOthers || 0;
    return ((m.used || 0) & others) === others;
  }

  /** Whether this Pokemon's Last Resort, if it has one, may be used now. */
  lastResortReadyFor(m) {
    return !m || !m.u || !(m.u.lastResortSlot >= 0) ? true : this.lastResortReady(m, m.u.lastResortSlot);
  }

  /** A Choice item's lock, by move NAME: rows and rolled sets do not share slots. */
  lockChoice(m, a) {
    if (!this.championsOn || !m || !m.u || !a || !a.move) return;
    if (!CHOICE_ITEMS.has(compact(m.u.mon.item || ""))) return;
    if (typeof m.choiceLock !== "string" || !m.choiceLock) m.choiceLock = a.move;
  }

  /** The move this Pokemon is locked into by its Choice item, or "" (CHAMPIONS_RULES). */
  choiceLockOf(m) {
    if (!this.championsOn || !m || !m.u || typeof m.choiceLock !== "string" || !m.choiceLock) return "";
    return CHOICE_ITEMS.has(compact(m.u.mon.item || "")) ? m.choiceLock : "";
  }

  /** The move behind this action counts as used since entry (TOURNAMENT_LAST_RESORT). */
  markUsed(m, a) {
    if (!this.lastResortOn || !m || !m.u || !a) return;
    let slot = a.hit ? a.hit.slot : a.slot;
    if (!(slot >= 0) && a.move) slot = m.u.moves.findIndex((info) => info?.name === a.move);
    if (slot >= 0) m.used = (m.used || 0) | (1 << slot);
  }

  hasPp(m, slot) {
    if (!this.ppOn || !m || !Array.isArray(m.pp)) return true;
    const left = m.pp[slot];
    return left === undefined ? true : left > 0;
  }

  /**
   * One PP off the move just used, and the Leppa Berry if that emptied it.
   *
   * "Restores 10 PP to a move when its PP is fully depleted" -- capped at the move's own
   * maximum, because 10 into a 8-PP move cannot leave it above full, and the berry is then
   * gone. `play-game.js` reveals it by comparing `leppa` across the turn, the same way it
   * reveals a broken Sash or an eaten Sitrus.
   */
  spendPp(m, slot) {
    if (!this.ppOn || !m || !Array.isArray(m.pp) || !(slot >= 0)) return;
    if (m.pp[slot] === undefined) return;
    m.pp[slot] = Math.max(0, m.pp[slot] - 1);
    if (m.pp[slot] > 0 || !m.leppa) return;
    const max = Math.max(0, Math.trunc(Number(m.u.moves?.[slot]?.pp) || 0));
    m.pp[slot] = Math.min(max, LEPPA_PP);
    m.leppa = false;
    this.itemSpent(m);
  }

  /**
   * A berry eaten AT THE END OF THE TURN, recorded.
   *
   * Only the end-of-turn calls need this. Mid-turn the berry is already inside the hit's own
   * numbers -- `deal` reads `target.hp` for its event after `berry` has run -- so tagging those
   * would say it twice. Measured rather than assumed, so it is exactly what the berry gave back
   * whichever berry it was, and 0 when `berry` declined to fire (Unnerve, above half, none left).
   *
   * Found by arithmetic: a Farigiraf in a sandstorm went from 54% to 72% and the only reason on
   * record was the sandstorm, so the log said it had been buffeted while its health bar went up.
   */
  berryOwed(target, foes = null) {
    if (!this.explainResiduals) { this.berry(target, foes); return; }
    const was = target.hp;
    const sitrus = Boolean(target.berry);
    this.berry(target, foes);
    this.chargeWhy(target, sitrus ? "sitrus" : "oran", -(target.hp - was));
  }

  berry(target, foes = null) {
    if (target.out || target.hp > 0.5) return;
    // UNNERVE: while it is standing, the other side cannot eat a berry at all
    // (TOURNAMENT_ABILITY_OPS). `foes` is optional -- a caller that does not know the other
    // side gets exactly the behaviour it always had.
    if (this.abilityOpsOn && foes && foes.some((f) => f && !f.out && f.k.unnerve)) return;
    if (target.berry) {
      target.hp = Math.min(1, target.hp + 0.25);
      target.berry = false;
      this.itemSpent(target);
    } else if (this.berryOn && target.oran) {
      // A flat 10 HP, as the share of its own maximum the kit worked out. No Pokemon holds
      // two items, so this and the Sitrus above are never both available.
      target.hp = Math.min(1, target.hp + target.k.oran);
      target.oran = false;
      this.itemSpent(target);
    }
  }

  /**
   * The attacker OWES what its own move costs it: recoil and Life Orb, as a share of ITS OWN
   * max HP (`self_cost`, `calc`'s `self`). Owed ONCE per move use, after the hit or hits it
   * landed -- which is why it is here and not in `deal`, since a spread move calls `deal` for
   * every Pokemon it hits and would otherwise pay its recoil two or three times over.
   *
   * It is OWED and not paid on the spot, because paying it inside the turn breaks the seat
   * invariants and those are not negotiable. A turn is ordered and every target chosen before
   * anything moves, and the mirror holds today because inside a turn each side only ever
   * damages the OTHER side: whoever moves first still meets a pristine opponent. Recoil is the
   * first damage a side does to ITSELF mid-turn, and measured on team4 in Doubles it moved a
   * mirror to 46.44 -- the faster Rillaboom's Life Orb killed it at 3.2% HP, which took it off
   * the board, which sent the other Rillaboom's Grassy Glide into an Archaludon instead, for
   * different damage. A Focus Sash goes the same way: its holder is no longer "at full HP" once
   * its own Life Orb has fired. Paid in `endOfTurn` beside the burn, both sides are charged at
   * the same point and nothing about it reads the side index, so a team against itself still
   * scores exactly 50 and a pair of line-ups still 100 together
   * (tests/run-tournament-symmetry.mjs).
   *
   * A move that faints its own user never reaches this: `moveInfo` keeps a self-KO move out of
   * `attacks` altogether.
   */
  /**
   * What THIS hit costs its user, for the engine asking (TOURNAMENT_SELF_ROLL).
   *
   * The Tournament Test wants the expectation, `self`. An engine that rolls the accuracy and the
   * cooldown itself -- the Solver and the played game, the only two the rule is on for -- wants
   * the undiscounted `selfFull`, because a miss already costs it nothing: `rollDamage` returns 0,
   * `deal` returns false, and no owe site is reached at all.
   */
  selfShare(hit) {
    if (!hit) return 0;
    // Into a Substitute (CHAMPIONS_RULES): recoil from what it took, worked out in `hitSubstitute`.
    if (hit.subTook) return hit.subSelf || 0;
    return this.selfRollOn ? (hit.selfFull || 0) : (hit.self || 0);
  }

  /**
   * WHY this Pokemon is about to lose (or gain) health at the end of the turn.
   *
   * Recorded at the site that CHARGES it, because that is the only place the reason exists.
   * `endOfTurn` adds a self cost, a Leech Seed, a contact answer, a Leftovers, an Aqua Ring, a
   * Grassy Terrain, a weather chip and three kinds of status chip into two numbers and then
   * spends them, and the page has nothing left to read. Working the reasons out again from the
   * board afterwards cannot be made to work, for two reasons that each produced a wrong line in
   * a real game:
   *
   *   * a Life Orb and a Rocky Helmet are not on the board. They are on a Pokemon that may have
   *     already left it, and the field they fire over is empty -- which is exactly the report
   *     this exists for: "Gholdengo was worn down because there was no field condition at all";
   *   * a Pokemon with Leftovers AND a burn has ONE number and TWO reasons, and the one the old
   *     reconstruction named was whichever came first in its list. A net heal was announced as
   *     a burn while the health bar went up.
   *
   * The amounts are shares of that Pokemon's own max HP, signed the way `resid` is: positive
   * takes health, negative gives it back. Collected across the whole turn and handed over by
   * `endOfTurn` as `paid`.
   */
  chargeWhy(m, cause, amount) {
    if (!this.explainResiduals || !m || !cause) return;
    const share = Number(amount) || 0;
    if (!share) return;
    (m.why || (m.why = [])).push({ cause, amount: share });
  }

  oweSelf(att, share) {
    const cost = Number(share) || 0;
    if (!(cost > 0) || !att) return;
    // MAGIC GUARD OWES NOTHING FOR ITS OWN MOVE (V579): neither the Life Orb's tenth nor the
    // move's recoil is an attack on its user. The single most expensive channel the Ability was
    // missing -- a Life Orb Reuniclus is Magic Guard in 100% of its games and holds the orb in
    // 100% of them, and paid a tenth of its bar for every attack it landed. This engine has no
    // Struggle (see `magic-guard.js`), so it needs no exception for the one recoil that stays.
    if (att.k?.magicGuard) return;
    att.selfOwed = (att.selfOwed || 0) + cost;
    // A LIFE ORB OR THE MOVE'S OWN RECOIL, told apart rather than lumped together as "recoil".
    // `resultRecoilShare` hands over one number for both (`self-cost.js` adds the orb's tenth to
    // the move's recoil and the engine publishes the sum), and every call here sits behind a
    // `deal` that returned true -- a landed damaging hit, which is exactly when the orb charges.
    // So a holder's tenth is in this cost by construction; `min` keeps the split honest when the
    // engine's own number came in under it.
    if (!this.explainResiduals) return;
    const orb = compact(att.u?.mon?.item) === "lifeorb" ? Math.min(cost, LIFE_ORB) : 0;
    this.chargeWhy(att, "lifeorb", orb);
    this.chargeWhy(att, "recoil", cost - orb);
  }

  /**
   * WHAT A MOVE DOES TO ITS OWN USER'S STATS, ONCE PER USE (TOURNAMENT_SELF_STAT).
   *
   * Beside `oweSelf` and called from the same four places for the same reason: a spread move
   * hits two Pokemon and lowers its own Sp. Atk once. See the rule's note for why this is not
   * a secondary effect and why Clear Body has nothing to say about it.
   *
   * The stages are `engine.selfStatChangeFor`'s, so Contrary, Simple and the White Herb are
   * already answered -- the one source the Damage Calculator and the Threat Calcs read. The
   * herb is then SPENT, which a static calculation has no turns to do: asked again without the
   * item, a move the table knows comes back with its drop intact, and that difference is the
   * herb having been the thing that refused it.
   *
   * A drop the opponent causes (`lowerStats`) deliberately does NOT spend the herb here. That
   * is the same simplification the calculator makes and it is the conservative one: the herb is
   * kept for the move its holder is carrying it for.
   *
   * Returns null when nothing moved, so the caller knows whether there is anything to say.
   */
  applySelfStat(m, info, events = null) {
    if (!this.selfStatOn || !m || !info || !alive(m)) return null;
    const mon = m.u?.mon || {};
    const base = this.ev.engine.selfStatChangeFor(info.name, mon.ability, "") || {};
    const entries = Object.entries(base).filter(([, amount]) => Number(amount) || 0);
    if (!entries.length) return null;
    const herb = !m.whiteHerbUsed && compact(mon.item) === "whiteherb"
      && entries.some(([, amount]) => Number(amount) < 0);
    const raised = [];
    const lowered = [];
    for (const [stat, amount] of entries) {
      const value = Number(amount) || 0;
      if (value < 0 && herb) continue;
      const before = STAGE_FIELDS.map((key) => m[key] || 0).join(",");
      this.shiftStages(m, [stat], value, true);
      if (STAGE_FIELDS.map((key) => m[key] || 0).join(",") === before) continue;
      (value > 0 ? raised : lowered).push(STAT_FIELD[stat] || stat);
    }
    const herbName = herb ? (mon.item || "White Herb") : "";
    if (herb) {
      m.whiteHerbUsed = true;
      this.setItem(m, "");
      this.itemSpent(m);
    }
    if (!raised.length && !lowered.length) {
      if (herb && this.itemTriggersOn) events?.push({ s: m.s, tag: m.tag, actor: m.u, kind: "item", what: "herb", item: herbName });
      return null;
    }
    const done = { raised, lowered, herb };
    events?.push({ s: m.s, kind: "selfstat", actor: m.u, move: info.name, raised, lowered });
    // The drops it refused, in the game's words: the herb that refused them is spent, and said.
    if (herb && this.itemTriggersOn) events?.push({ s: m.s, tag: m.tag, actor: m.u, kind: "item", what: "herb", item: herbName });
    return done;
  }

  /**
   * Lowers a Pokémon's stats ([Attack, Sp. Atk, Speed] stages). Clear Body and friends stop it,
   * Hyper Cutter keeps its Attack, Defiant / Competitive answer a drop from the other side.
   * Returns the stats that went down (an empty list when none did).
   */
  lowerStats(target, drop, fromFoe = true) {
    if (!alive(target) || target.k.statProof) return [];
    const done = [];
    if (drop[0] < 0 && !target.k.hyperCutter && target.atk > -6) {
      this.raiseFor(target, "atk", drop[0]);
      done.push("atk");
    }
    if (drop[1] < 0 && target.spa > -6) {
      this.raiseFor(target, "spa", drop[1]);
      done.push("spa");
    }
    if (drop[2] < 0 && target.spe > -6) {
      this.raiseFor(target, "spe", drop[2]);
      done.push("spe");
    }
    const boost = fromFoe && done.length ? LOWERED_STAT_BOOST[compact(target.u.mon.ability)] : null;
    if (boost && this.championsOn) {
      // Once per stat that fell, and said each time (CHAMPIONS_RULES): an Icy Wind is one +2.
      for (let i = 0; i < done.length; i += 1) {
        this.raiseFor(target, "atk", boost[0], target.u.mon.ability);
        this.raiseFor(target, "spa", boost[1], target.u.mon.ability);
      }
    } else if (boost) {
      target.atk = clampStage(target.atk + boost[0] * done.length);
      target.spa = clampStage(target.spa + boost[1] * done.length);
    }
    // A WHITE HERB answers the drop (ITEM_TRIGGERS), after Defiant and Competitive have had
    // theirs -- so a Defiant holder whose Attack ended up above zero keeps the herb for the
    // Speed an Icy Wind took. Said by the caller, after the drop's own line (`sayHerbs`).
    if (done.length) this.herbRestores(target);
    return done;
  }

  /**
   * How often this move lands, as a share of 1.
   *
   * A move the table gives no accuracy for cannot miss, which is what "--" means in the game's
   * own move list, so it is 1. Attacks have always been discounted by this through the engine's
   * `move_accuracy_factor`; this is the same number for the moves that do not deal damage.
   */
  /**
   * How likely this move is to land, for its user.
   *
   * `user` is optional and new: Compound Eyes multiplies its holder's accuracy by 1.3
   * (TOURNAMENT_ABILITY_OPS, `accuracy_multiplier`). A caller that does not pass one gets
   * exactly the number it always got.
   */
  /**
   * How often this move lands, as a share of one.
   *
   * `target` is OPTIONAL, and every caller written before the items below omits it -- which is
   * what keeps their numbers where they were: with no target there is no Bright Powder to find.
   * The two factors are the Companion's own (`mcts/engine.py`: `widelens` x 1.1,
   * `brightpowder`/`laxincense` x 0.9), so the two engines cannot drift over them.
   */
  accuracyOf(info, user = null, target = null) {
    const raw = this.ev.meta(info?.name || "")?.accuracy;
    if (raw === undefined || raw === null || raw === "") return 1;
    const value = Number(String(raw).replace("%", ""));
    if (!Number.isFinite(value) || value <= 0) return 1;
    const boost = this.abilityOpsOn ? (user?.k?.accuracyBoost || 1) : 1;
    // Gated on the same rule as the Abilities beside them: an ITEM that changes a number is the
    // same kind of thing as an Ability that does, and a run recorded before either replays with
    // both off.
    const lens = this.abilityOpsOn && user?.k?.wideLens ? 1.1 : 1;
    const dim = this.abilityOpsOn && target?.k?.dimming ? 0.9 : 1;
    return Math.max(0, Math.min(1, (value / 100) * boost * lens * dim));
  }

  /**
   * KING'S ROCK AND RAZOR FANG, applied to a hit that has already landed.
   *
   * A FLOOR AND NOT A SUM: the item gives a move with no flinch of its own a tenth of one, and a
   * move that already flinches keeps the larger of the two. That is the Companion's rule
   * (`max(move.flinch_chance, extra_flinch)`), and `secondaries` cannot do it -- it returns
   * early for a move with no registry ops at all, which is most moves, and the item works on
   * every damaging move.
   *
   * Inner Focus refuses it, which is the only thing the Companion checks. `flinchP` is
   * accumulated everywhere else; here it is raised, because two sources of the same flinch are
   * not two flinches.
   */
  itemFlinch(att, target, info) {
    if (!this.abilityOpsOn || !att?.k?.flinchItem || !info?.damaging) return;
    if (!alive(target) || target.k.flinchProof) return;
    const roll = this.effectRoll;
    const share = roll ? (roll() < 0.1 ? 1 : 0) : 0.1;
    target.flinchP = Math.max(Number(target.flinchP) || 0, share);
  }

  /** An attack's sure stat drop after it landed (Sheer Force, Shield Dust and Covert Cloak remove it). */
  afterHit(m, target, info) {
    if (!info.drop || !alive(target) || m.k.sheerForce || target.k.secondaryProof) return [];
    return this.lowerStats(target, info.drop, m.s !== target.s);
  }

  /** What a hit is worth against one Pokémon: a knockout first, then the share of its HP. */
  hitScore(frac, target) {
    if (frac <= 0) return 0;
    const ko = frac >= target.hp && !(target.sash && target.hp >= 0.999) ? 10 : 0;
    return ko + Math.min(frac, target.hp) / Math.max(0.05, target.hp);
  }

  /** The attacker's partner that is still in (Doubles has one). */
  partnerOf(m, allies) {
    for (const ally of allies) if (ally && ally !== m && !ally.out) return ally;
    return null;
  }

  /**
   * Does this move share its hits out over the foes, here, now?
   *
   * Three things have to be true, and the last two are why this is a method and not the flag:
   * the registry has to be on (without it the move has no ops at all), the move has to carry
   * the op, and there has to be more than one Pokemon a side -- in Singles "each of them is
   * attacked once" is one Pokemon attacked twice, which is what the move already did.
   */
  splitsHits(info) {
    return Boolean(this.effectsOn && info && info.splitHits && this.active > 1);
  }

  /**
   * One of two darts: the whole hit, halved.
   *
   * `calc` priced this hit as BOTH darts into one defender (it reads the move table's `hits: 2`),
   * so a single dart is half of it -- and halving the priced hit rather than re-pricing one dart
   * is what keeps the two darts summing to exactly what the Damage Calculator still shows.
   * Every roll field has to be halved, not just `frac`: a played game reads `rollLo`/`rollHigh`
   * and ignores `frac` once `odds` is set (builder/solver.js rollDamage), so halving `frac`
   * alone would have left the played game hitting full strength twice.
   * `odds`, `priority` and `self` are per move USE, not per dart, and stay as they are.
   */
  dart(hit) {
    if (!hit || !(hit.frac > 0)) return hit;
    return { ...hit, frac: hit.frac / 2, lo: hit.lo / 2, hi: hit.hi / 2,
      rollLo: hit.rollLo / 2, rollHigh: hit.rollHigh / 2, dart: true };
  }

  /**
   * What the target has to be ABOUT TO do for this move to work, or "" when it does not care.
   *
   * Two moves ask (Sucker Punch, Upper Hand) and both are priority attacks, so the question is
   * only ever asked of a move that is already going first.
   */
  requirementOf(info) {
    const fx = info?.fx;
    if (!Array.isArray(fx)) return "";
    for (const op of fx) {
      const name = String(op?.op || "");
      if (name === "requires_target_damaging_move" || name === "requires_target_priority_move") return name;
    }
    return "";
  }

  /**
   * Is that requirement met, on this board, at this moment?
   *
   * Sucker Punch's own text: "This move fails unless the target has chosen an attack AND HAS
   * NOT YET ATTACKED during the turn this move is used." Both halves matter, and the second is
   * the one that is easy to miss: a target that already moved -- because it was faster at the
   * same priority, or used Fake Out, Extreme Speed or Protect first -- makes the move fail,
   * however good it looks. Upper Hand asks the same question of a PRIORITY move.
   *
   * The target's intention is read off the ordered action list rather than from its row,
   * because that is the only thing that knows what it chose and has not done yet. A target
   * that is switching has no entry there at all, which is a failure too.
   */
  requirementMet(need, action, actions) {
    const target = action.target;
    if (!target || !alive(target) || target.acted) return false;
    const theirs = actions.find((x) => x.m === target && x.kind);
    if (!theirs) return false;
    const slot = theirs.hit ? theirs.hit.slot : theirs.slot;
    const info = slot >= 0 ? target.u.moves[slot] : null;
    if (!info) return false;
    // "chosen an attack": judged on the MOVE and not on the action's kind, so a damaging move
    // that the planner filed as a stat drop or a Fake Out still counts as one. `varPower` is in
    // it because Eruption and friends are listed at 0 power and are attacks all the same.
    if (need === "requires_target_damaging_move") return Boolean(info.damaging || info.varPower);
    return Number(info.priority || 0) > 0;
  }

  /**
   * Can this foe actually take a dart?
   *
   * The three refusals are `deal`'s own, in the same order: it is not there (fainted, or away
   * mid-Fly), it is behind a Protect this move cannot bypass, or the move does nothing to it.
   * A dart `deal` refuses is thrown away rather than given to the other foe, so a split has to
   * be decided on this and not on `alive` alone.
   */
  dartLands(m, foe, slot, board, info, pre = m) {
    if (!alive(foe) || foe.hidden || (foe.commanding && this.commanderOn)) return false;
    if (foe.guard && !(this.effectsOn && info.bypassProtect)) return false;
    return this.hitOn(m, foe, slot, board, m.helped, pre).frac > 0;
  }

  /**
   * The foe this attacker hits hardest: a knockout first, then the most damage for the target's HP.
   * `allies` is the attacker's own side (for moves that hit the partner too); `firstTurn` lets a
   * lead use First Impression.
   */
  pickTarget(m, foes, board, allies = null, firstTurn = false) {
    const partner = allies && m.u.allyHits ? this.partnerOf(m, allies) : null;
    const first = firstTurn && m.k.firstImpression >= 0 && !foes.some((f) => alive(f) && f.k.priorityBlock) ? m.k.firstImpression : -1;
    let best = null;
    let bestScore = -1;
    for (const foe of foes) {
      if (!alive(foe)) continue;
      // Not a target while it is inside Dondozo's mouth (TOURNAMENT_COMMANDER).
      if (foe.commanding && this.commanderOn) continue;
      let hit = this.strike(m.u, foe.u, board, m.atk, m.spa, false, m.burn, m.hp, m.took || 0, this.lastResortReadyFor(m));
      if (partner && hit.frac > 0 && m.u.moves[hit.slot].allyHit) hit = this.spareThePartner(m, foe, hit, foes, partner, board);
      if (first >= 0) hit = this.better(hit, this.hitOn(m, foe, first, board, false));
      if (hit.frac <= 0) continue;
      const score = this.hitScore(hit.frac, foe);
      if (score > bestScore) {
        bestScore = score;
        best = { foe, hit };
      }
    }
    return best;
  }

  /**
   * A move that also hits the partner (Earthquake next to a grounded partner) is kept only when
   * what it does to the foes is worth more than what it does to the partner; otherwise the
   * best attack that leaves the partner alone (NO_HIT when there is none).
   */
  spareThePartner(m, foe, hit, foes, partner, board) {
    const own = this.hitOn(m, partner, hit.slot, board, false).frac;
    if (own <= 0) return hit;
    const worth = (h) => {
      if (h.frac <= 0) return 0;
      let value = this.hitScore(h.frac, foe);
      if (h.spread) for (const other of foes) if (alive(other) && other !== foe) value += this.hitScore(this.hitOn(m, other, h.slot, board, false).frac, other);
      return value;
    };
    const safe = this.strike(m.u, foe.u, board, m.atk, m.spa, true, m.burn, m.hp, m.took || 0, this.lastResortReadyFor(m));
    return worth(hit) - this.hitScore(own, partner) > worth(safe) ? hit : safe;
  }

  /** What a planned attack is worth: the target's share, plus the other foes a spread move hits. */
  attackValue(m, pick, foes, board, helped = false) {
    const hit = helped ? this.hitOn(m, pick.foe, pick.hit.slot, board, true) : pick.hit;
    // A split move is worth a HALF of itself on each foe rather than all of itself on one. The
    // two halves add up to about what one whole dart pair was worth, so the planner goes on
    // choosing the move about as often as it did; what changes is that the value now follows the
    // foes' own HP, which is the whole point of sharing the darts out. Priced here and not in
    // `pickTarget`, which still ranks the move's slots by both darts into one foe: that is the
    // move's total damage and the right number to rank slots by.
    if (this.splitsHits(m.u.moves[hit.slot])) {
      // The same basis resolution uses (`dartLands`), so the planner prices what will actually
      // happen: with one foe unable to take a dart the other takes both, which is the ordinary
      // single-target value below.
      const takers = foes.filter((foe) => this.dartLands(m, foe, hit.slot, board, m.u.moves[hit.slot]));
      if (takers.length > 1) {
        let shared = 0;
        for (const foe of takers) shared += this.hitScore(this.dart(this.hitOn(m, foe, hit.slot, board, helped)).frac, foe);
        return shared;
      }
    }
    let value = this.hitScore(hit.frac, pick.foe);
    if (hit.spread) for (const other of foes) if (alive(other) && other !== pick.foe) value += this.hitScore(this.hitOn(m, other, hit.slot, board, helped).frac, other);
    return value;
  }

  meanSpeed(list, board) {
    let sum = 0;
    let n = 0;
    for (const m of list) {
      if (!alive(m)) continue;
      sum += this.speed(m, board);
      n += 1;
    }
    return n ? sum / n : 0;
  }

  /** A single-target move after a Follow Me / Rage Powder goes to the redirector. */
  redirected(m, target, redirector, info = null) {
    if (!redirector || redirector.out || redirector === target) return target;
    if (redirector.k.rage && m.u.grass) return target;
    // Snipe Shot says so itself; Stalwart and Propeller Tail say it as an Ability.
    if (this.effectsOn && info?.ignoreRedirect) return target;
    return redirector;
  }

  /**
   * Whether a status move of this Pokémon can affect that one: Good as Gold and Magic Bounce stop
   * it, a Prankster status move fails on a Dark type and on a side with Armor Tail / Dazzling /
   * Queenly Majesty, Soundproof stops sound moves.
   */
  canStatus(m, target, info, foes) {
    if (!alive(target) || target.k.statusProof) return false;
    // THUNDER WAVE is the one status move a type is immune to: Ground (CHAMPIONS_RULES).
    if (this.championsOn && info?.key === "thunderwave" && (target.k.types || []).includes("Ground")) return false;
    // Prankster's Dark-type immunity and Armor Tail's guard are against the OTHER side: a
    // Prankster After You on a Dark-type partner works (CHAMPIONS_RULES).
    const ally = this.championsOn && target.s === m.s;
    if (m.k.prankster && !ally && (target.k.dark || foes.some((f) => alive(f) && f.k.priorityBlock))) return false;
    return !(info?.sound && target.k.soundProof);
  }

  /** Does this user's move go through a Substitute? Sound moves, `SUB_BYPASS`, Infiltrator. */
  passesSub(user, info) {
    if (!info) return false;
    if (info.sound || SUB_BYPASS.has(info.key)) return true;
    return compact(user?.u?.mon?.ability || "") === "infiltrator";
  }

  /** The Pokemon whose Damp stops an Explosion this turn, or null (Mold Breaker walks past it). */
  dampHolder(m, active) {
    if (m.u.moldBreaker) return null;
    for (const row of active || []) {
      for (const x of row || []) if (x && alive(x) && compact(x.u.mon.ability || "") === "damp") return x;
    }
    return null;
  }

  /**
   * A Pokemon knocks itself out with its own move (CHAMPIONS_RULES): Explosion, Self-Destruct,
   * Misty Explosion and Memento. Its faint is told BEFORE the knockouts the move caused (the
   * events from `mark` on): the game faints the user first, so when both sides' last Pokemon go
   * down together the user's side is the one that loses (`PlayGame.over`, last faint wins).
   */
  selfKnockOut(m, info, events, mark) {
    if (!alive(m)) return;
    m.hp = 0;
    m.out = true;
    if (!events) return;
    const kos = [];
    for (let j = events.length - 1; j >= mark; j -= 1) {
      const kind = events[j]?.kind;
      if (kind === "ko" || kind === "partnerko") kos.unshift(events.splice(j, 1)[0]);
    }
    events.push({ s: m.s, kind: "selfko", actor: m.u, move: info?.name || "" });
    for (const e of kos) events.push(e);
  }

  /**
   * INSTRUCT's action: `target`'s last move again, as it was used -- the same kind, the same
   * slot, at the seat it aimed at then (a fainted one falls to the first foe standing, as an
   * attack does). Null when Instruct fails: nothing used yet, a move Instruct refuses, a charge
   * or recharge move, one out of PP, or a Pokemon in the middle of a charge. A DISABLED move is
   * not a failure of Instruct's: the order is given, and Disable stops the move when it comes to
   * be used (`plannedTurn`), as the game does.
   */
  instructedAction(target, active) {
    const last = target.lastMove || "";
    if (!last || target.charging) return null;
    let slot = target.lastSlot >= 0 && target.u.moves[target.lastSlot]?.name === last ? target.lastSlot : -1;
    if (slot < 0) slot = target.u.moves.findIndex((x) => x?.name === last);
    const info = slot >= 0 ? target.u.moves[slot] : null;
    if (!info || INSTRUCT_REFUSES.has(info.key) || info.charge || info.cooldown) return null;
    if (!this.hasPp(target, slot)) return null;
    const attack = info.attack || info.varPower || info.selfKo === "always";
    // The kind it was used as; a board rebuilt for a search does not carry that, and then the
    // move itself says -- an attack, or a move the registry runs.
    const kind = target.lastKind || (attack ? ATTACK : EFFECT);
    if (kind === EFFECT && !(info.fx || []).length) return null;
    const seat = target.lastAimS >= 0 && target.lastAimSeat >= 0 ? (active[target.lastAimS] || [])[target.lastAimSeat] : null;
    const aim = seat && alive(seat) ? seat : null;
    const entry = {
      m: target, s: target.s, kind, slot, move: info.name, target: aim, hit: null,
      value: 0, pr: info.priority || 0, sp: this.speed(target, this.currentBoard), instructed: true,
    };
    if (kind === ATTACK || kind === SPEED_DROP) entry.hit = { slot, spread: Boolean(info.spread) };
    if (kind === EFFECT) entry.ops = info.fx || [];
    if (kind === PROTECT) entry.pr = 4;
    if (kind === FAKE_OUT || kind === WIDE_GUARD || kind === QUICK_GUARD) entry.pr = 3;
    if (kind === HELPING_HAND) {
      entry.pr = 5;
      entry.partner = (active[target.s] || []).find((x) => x && x !== target && alive(x)) || null;
      if (!entry.partner) return null;
    }
    // A single-target move with nobody left at its seat goes to the first foe standing.
    if (!entry.target && (kind === FAKE_OUT || kind === SLEEP || kind === TAUNT || kind === ENCORE || kind === BURN
      || (kind === LOWER && !info.spread)
      || (kind === EFFECT && entry.ops.some((fx) => AIMED_AT_FOE.has(String(fx.target || "")))))) {
      entry.target = (active[1 - target.s] || []).find(alive) || null;
      if (!entry.target) return null;
    }
    return entry;
  }

  /**
   * Which of `canStatus`'s gates turned a status move away, for the log: "immune" for a type
   * (Thunder Wave into Ground, a Prankster move into a Dark type), else the Ability that did it.
   */
  statusRefusal(m, target, info, foes) {
    if (!alive(target)) return "";
    if (target.k.statusProof) return String(target.u.mon.ability || "");
    if (info?.key === "thunderwave" && (target.k.types || []).includes("Ground")) return "immune";
    const ally = this.championsOn && target.s === m.s;
    if (m.k.prankster && target.k.dark && !ally) return "immune";
    const holder = m.k.prankster && !ally ? foes.find((f) => alive(f) && f.k.priorityBlock) : null;
    if (holder) return String(holder.u.mon.ability || "");
    if (info?.sound && target.k.soundProof) return String(target.u.mon.ability || "");
    return "";
  }

  /** Whether a spread Speed drop is worth using: it lowers a foe, and it does not hit the partner. */
  speedDropUseful(m, mine, foes, board) {
    const slot = m.k.speedDrop;
    if (m.u.moves[slot].allyHit) {
      const partner = this.partnerOf(m, mine);
      if (partner && this.hitOn(m, partner, slot, board, false).frac > 0) return false;
    }
    return foes.some((foe) => alive(foe) && !foe.k.statProof && !foe.k.secondaryProof && this.hitOn(m, foe, slot, board, false).frac > 0);
  }

  /** The foe to put to sleep: the one that hurts us most (their Tailwind / Trick Room setter first). */
  sleepTarget(m, foes, mine, board) {
    const info = m.u.moves[m.k.sleep];
    let best = null;
    let bestScore = -1;
    for (const foe of foes) {
      if (!this.canStatus(m, foe, info, foes) || foe.idle > 0 || foe.k.sleepProof) continue;
      if (this.effectsOn ? this.statusFree(foe) <= 0 : (foe.sleep || foe.burn)) continue;
      if (m.k.powder && foe.k.powderProof) continue;
      if (this.grounded(foe) && (board.t === ELECTRIC || board.t === MISTY)) continue;
      const score = (foe.k.tailwind || foe.k.trickRoom ? 1 : 0) + this.threatTo(foe, mine, board);
      if (score > bestScore) {
        bestScore = score;
        best = foe;
      }
    }
    return best;
  }

  /**
   * Taunt: worth most on a foe about to set Trick Room (when its side is slower) or Tailwind,
   * then on sleep and other support moves, and only when Taunt goes first.
   */
  tauntTarget(m, foes, board, foeSlower) {
    const pr = m.k.prankster ? 1 : 0;
    const sp = this.speed(m, board);
    const first = (foe) => pr > (foe.k.prankster ? 1 : 0) || (pr === (foe.k.prankster ? 1 : 0) && sp > this.speed(foe, board));
    const info = m.u.moves[m.k.taunt];
    let best = null;
    for (const foe of foes) {
      if (!this.canStatus(m, foe, info, foes) || foe.k.tauntProof) continue;
      let value = 0;
      if (foe.k.trickRoom && foeSlower) value = 3;
      else if (foe.k.tailwind && !board.tw[foe.s] && first(foe)) value = 2.5;
      else if (foe.k.sleep >= 0 && first(foe)) value = 1.2;
      else if ((foe.k.lowers.some((slot) => !foe.u.moves[slot].damaging) || foe.k.wisp >= 0) && first(foe)) value = 0.6;
      if (value > (best?.value || 0)) best = { foe, value };
    }
    return best;
  }

  /**
   * Encore only works on a Pokémon that has already moved this turn, and only hurts one that
   * used a status move or Fake Out (it is then stuck with a move that does nothing).
   */
  encoreTarget(m, foes, board) {
    const pr = m.k.prankster ? 1 : 0;
    const sp = this.speed(m, board);
    const before = (foe, foePr) => foePr > pr || (foePr === pr && this.speed(foe, board) > sp);
    const info = m.u.moves[m.k.encore];
    let best = null;
    for (const foe of foes) {
      if (!this.canStatus(m, foe, info, foes) || foe.k.tauntProof) continue;
      let value = 0;
      if (foe.k.fakeOut >= 0) value = 1.5;
      else if (foe.k.helpingHand || foe.k.redirect) value = 1;
      else if (foe.k.tailwind && !board.tw[foe.s] && before(foe, foe.k.prankster ? 1 : 0)) value = 1.2;
      if (value > (best?.value || 0)) best = { foe, value };
    }
    return best;
  }

  /**
   * An Attack / Sp. Atk drop: what it saves over the next two turns (the target's best hit into
   * us, less what the lower stage leaves), plus the damage when it is an attack. A Defiant or
   * Competitive target makes it a bad idea. Returns { value, target } (target null for spread).
   */
  lowerPlan(m, slot, mine, foes, board) {
    const info = m.u.moves[slot];
    const drop = info.drop;
    const worth = (foe) => {
      if (!alive(foe) || foe.k.statProof) return 0;
      if (info.damaging ? foe.k.secondaryProof : !this.canStatus(m, foe, info, foes)) return 0;
      if (LOWERED_STAT_BOOST[compact(foe.u.mon.ability)]) return -2;
      let saved = 0;
      for (const own of mine) {
        if (!alive(own)) continue;
        const hit = this.strike(foe.u, own.u, board, foe.atk, foe.spa, false, foe.burn, foe.hp, foe.took || 0, this.lastResortReadyFor(foe));
        if (hit.frac <= 0) continue;
        const move = foe.u.moves[hit.slot];
        let cut = 0;
        if (move.physical && drop[0] < 0 && !foe.k.hyperCutter) cut = 1 - stageFactor(clampStage(foe.atk + drop[0])) / stageFactor(foe.atk);
        if (move.special && drop[1] < 0) cut = 1 - stageFactor(clampStage(foe.spa + drop[1])) / stageFactor(foe.spa);
        saved = Math.max(saved, Math.min(hit.frac, own.hp) * cut * 2);
      }
      const damage = info.damaging ? this.hitScore(this.hitOn(m, foe, slot, board, false).frac, foe) : 0;
      return saved + damage;
    };
    if (info.spread) {
      let value = 0;
      for (const foe of foes) value += worth(foe);
      return { value, target: null };
    }
    let best = { value: 0, target: null };
    for (const foe of foes) {
      const value = worth(foe);
      if (value > best.value) best = { value, target: foe };
    }
    return best;
  }

  /** Will-O-Wisp: halves the target's physical damage for the next two turns, plus the burn's chip. */
  burnPlan(m, mine, foes, board) {
    const info = m.u.moves[m.k.wisp];
    let best = { value: 0, target: null };
    for (const foe of foes) {
      if (!this.canStatus(m, foe, info, foes) || foe.k.burnProof) continue;
      if (this.effectsOn ? this.statusFree(foe) <= 0 : (foe.burn || foe.sleep)) continue;
      let saved = 0;
      for (const own of mine) {
        if (!alive(own)) continue;
        const hit = this.strike(foe.u, own.u, board, foe.atk, foe.spa, false, false, foe.hp, 0, this.lastResortReadyFor(foe));
        if (hit.frac > 0 && foe.u.moves[hit.slot].physical) saved = Math.max(saved, Math.min(hit.frac, own.hp) * 0.5 * 2);
      }
      const value = saved + 0.12;
      if (saved > 0 && value > best.value) best = { value, target: foe };
    }
    return best;
  }

  /**
   * How many (mine, theirs) pairs my side wins the Speed order on, under a hypothetical condition.
   *
   * `mul` doubles my Speed (Tailwind), `tr` is the Trick Room flag to judge it under. The
   * comparison is the strict one `orderActions` itself makes, both ways round, so a Speed tie
   * counts for neither side.
   */
  orderWins(mine, foes, board, mul, tr) {
    let wins = 0;
    let pairs = 0;
    for (const a of mine) {
      if (!alive(a)) continue;
      const sa = this.speed(a, board) * mul;
      for (const b of foes) {
        if (!alive(b)) continue;
        const sb = this.speed(b, board);
        pairs += 1;
        if (tr ? sa < sb : sa > sb) wins += 1;
      }
    }
    return { wins, pairs };
  }

  /**
   * What the setter would do instead of setting up: the best of everything `planSide`'s own chain
   * would offer that lead IN PLACE of the condition, at the price the chain puts on it
   * (TOURNAMENT_ALT). Version 0 asks only for a pre-empting Taunt and the lead's best attack, which
   * under-prices the turn a Spore or a Snarl carrier gives up -- the lead has one action, so the
   * condition has to beat the best of them, not one of them.
   *
   * Three of the chain are deliberately not among them, and TOURNAMENT_ALT says why for each:
   * Helping Hand (its worth depends on the partner's chosen action, which `helpGain` cannot know
   * while a bid is being priced -- and a partner boosting this lead's attack is not a lead that just
   * set up), Fake Out (taken before the setup branch is read at all, so it is a pre-emption and not
   * an alternative: measured at exactly +0.0000 everywhere it could be priced here), and the guards
   * (`planGuards` never replaces a committed condition).
   */
  altValue(m, mine, foes, board, slower, s) {
    const k = m.k;
    let best = 0;
    const bid = (value) => { if (value > best) best = value; };
    bid(k.taunt >= 0 ? this.tauntTarget(m, foes, board, slower[1 - s])?.value || 0 : 0);
    const pick = this.pickTarget(m, foes, board, mine, true);
    bid(pick ? this.attackValue(m, pick, foes, board) : 0);
    if (this.altRule < 1) return best;
    // The rest of the chain, in its own order: sleep, redirection, a spread Speed drop, then the
    // stat drops, Will-O-Wisp and Encore it weighs against its attack.
    if (k.sleep >= 0 && this.sleepTarget(m, foes, mine, board)) bid(1.5);
    if (k.redirect && mine.filter(alive).length > 1) bid(1);
    if (k.speedDrop >= 0 && this.meanSpeed(foes, board) > this.meanSpeed(mine, board) && this.speedDropUseful(m, mine, foes, board)) bid(1);
    for (const slot of k.lowers) {
      const lower = this.lowerPlan(m, slot, mine, foes, board);
      if (m.u.moves[slot].spread || lower.target) bid(lower.value);
    }
    if (k.wisp >= 0) {
      const burn = this.burnPlan(m, mine, foes, board);
      if (burn.target) bid(burn.value);
    }
    if (k.encore >= 0) {
      const encore = this.encoreTarget(m, foes, board);
      if (encore) bid(encore.value);
    }
    return best;
  }

  /**
   * Which of this side's setup moves are worth their turn, best bid first.
   *
   * One bid per (lead, condition), priced on the current board, then committed greedily: a second
   * condition is RE-priced on the board the first one leaves, so a side never sets Tailwind into
   * its own Trick Room and then fights its own Speed plan. Returns the committed actions by lead
   * and, for the rest, why the move stayed unused.
   */
  planSetup(s, mine, foes, board, slower) {
    const setup = new Map();
    const held = new Map();
    const bids = [];
    for (const m of mine) {
      if (!alive(m)) continue;
      if (m.k.tailwind && !(board.tw[s] > 0)) bids.push({ m, kind: TAILWIND, pr: m.k.prankster ? 1 : 0, move: "Tailwind" });
      if (m.k.trickRoom) bids.push({ m, kind: TRICK_ROOM, pr: m.k.prankster ? -6 : -7, move: "Trick Room" });
    }
    if (!bids.length) return NO_SETUP;
    for (const bid of bids) bid.first = this.setupBid(bid.kind, bid.m, mine, foes, board, bid.pr, slower, s);
    // Descending by price. Array sort is stable, so equal prices keep the order the leads are in.
    bids.sort((a, b) => b.first.value - a.first.value);
    let tr = board.tr;
    const tw = [...board.tw];
    const taken = new Set();
    for (const bid of bids) {
      // One condition per side and one action per lead: a second bid for either is already decided.
      if (setup.has(bid.m) || taken.has(bid.kind)) {
        if (!held.has(bid.m)) held.set(bid.m, { move: bid.move, why: "taken" });
        continue;
      }
      const assumed = tr === board.tr && tw[s] === board.tw[s] ? board : { ...board, tr, tw };
      const now = assumed === board ? bid.first : this.setupBid(bid.kind, bid.m, mine, foes, assumed, bid.pr, slower, s);
      if (now.value > this.altValue(bid.m, mine, foes, assumed, slower, s) + SETUP_MARGIN) {
        setup.set(bid.m, { kind: bid.kind, pr: bid.pr, value: now.value, move: bid.move });
        taken.add(bid.kind);
        if (bid.kind === TRICK_ROOM) tr = this.trickRoomSet();
        else tw[s] = this.tailwindSet();
      } else {
        held.set(bid.m, { move: bid.move, why: now.why === "ok" ? "notworth" : now.why });
      }
    }
    return { setup, held };
  }

  /**
   * What setting this condition is worth: the order it buys x what that order is worth x how
   * likely the setter is to get to use it.
   */
  setupBid(kind, m, mine, foes, board, pr, slower, s) {
    const tr = kind === TRICK_ROOM;
    const now = board.tr > 0;
    const base = this.orderWins(mine, foes, board, 1, now);
    const pairs = Math.max(1, base.pairs);
    // Trick Room's hypothetical is the inverted flag; Tailwind's is double Speed with the flag
    // unchanged, so doubling Speed under an existing Trick Room correctly scores as a LOSS.
    const after = tr ? this.orderWins(mine, foes, board, 1, !now).wins : this.orderWins(mine, foes, board, 2, now).wins;
    const lead = (after - base.wins) / pairs;
    // Half the field, half the bring behind it: Trick Room is set for the slow Pokémon that come
    // in later, not only for the two on the field. `slower` is the bring-level signal `play`
    // already computes and already keys the turn-1 memo on, so this adds no new input. Tailwind is
    // judged on the field alone (it is one-sided and shorter, and the field is what it buys).
    const bring = slower[s] ? 1 : slower[1 - s] ? -1 : 0;
    const swing = tr ? 0.5 * lead + 0.5 * bring : lead;
    // The test that replaces the old `slower` gate -- and what lets the mirror exist at all,
    // because both sides may now bid.
    if (swing <= 0) return { value: 0, why: "nogain" };
    if (tr && foes.some((f) => alive(f) && f.k.trickRoom)) {
      // Whoever moves second at -7 turns it straight off again, so neither side should spend the
      // turn on it. Only when the inversion would suit them too: an inversion that hurts them is
      // one they will not undo.
      const theirs = this.orderWins(foes, mine, board, 1, now);
      if (this.orderWins(foes, mine, board, 1, !now).wins > theirs.wins) return { value: 0, why: "mirror" };
    }
    // What the order is worth this turn: what the foes can actually do to us, on the same 0..1
    // HP-share-per-foe threat Fake Out already targets by.
    let stakes = 0;
    for (const foe of foes) if (alive(foe)) stakes += this.threatTo(foe, mine, board);
    const risk = this.setupRisk(m, mine, foes, board, pr);
    return { value: swing * stakes * (tr ? TRICK_ROOM_WEIGHT : TAILWIND_WEIGHT) * (1 - risk.p), why: risk.p >= 0.5 ? risk.why : "ok" };
  }

  /**
   * The single likeliest thing that stops this setter before it moves -- never a product, so the
   * reason stays explainable.
   *
   * Counts only what the turn does ANYWAY, never what the other side could CHOOSE. In particular
   * NOT Taunt: a Taunt is a simultaneous choice and the model already plays it out (tauntTarget
   * scores their setter at 3 and a taunted setter loses its action), so pricing it here as well
   * would let the setter fold against a threat that is then never spent, and the "Taunt stopped
   * their Trick Room" line would vanish from the results.
   */
  setupRisk(m, mine, foes, board, pr) {
    const sp = this.speed(m, board);
    const blocked = mine.some((x) => alive(x) && x.k.priorityBlock);
    let p = 0;
    let why = "ok";
    const bump = (q, w) => { if (q > p) { p = q; why = w; } };
    // Fake Out is forced on the other side and its target score puts a setup carrier first, so it
    // lands on one of ours -- but with two carriers only one of them is hit.
    let carriers = 0;
    for (const x of mine) if (alive(x) && (x.k.trickRoom || x.k.tailwind) && !x.k.flinchProof) carriers += 1;
    let incoming = 0;
    for (const foe of foes) {
      if (!alive(foe)) continue;
      if (foe.k.fakeOut >= 0 && !m.k.flinchProof && !blocked && pr < 3 && this.hitOn(foe, m, foe.k.fakeOut, board, false).frac > 0) {
        bump(1 / Math.max(1, carriers), "fakeout");
      }
      // Knocked out first: only the foes that move before this lead at this priority count.
      const best = this.strike(foe.u, m.u, board, foe.atk, foe.spa, false, foe.burn, foe.hp, foe.took || 0, this.lastResortReadyFor(foe));
      const before = best.priority > pr || (best.priority === pr && this.speed(foe, board) > sp);
      // `strike` is cached per attacker/defender and has no idea how many of OUR side are
      // standing, so a split move comes back as both darts into this one lead. It is not:
      // with two of us able to take a dart this lead takes one, and counting both here
      // inflated the knockout risk enough to change which setup move a lead is bid for.
      const incomingInfo = best.frac > 0 ? foe.u.moves[best.slot] : null;
      let share = best.frac;
      if (incomingInfo && this.splitsHits(incomingInfo)
          && mine.filter((x) => this.dartLands(foe, x, best.slot, board, incomingInfo)).length > 1) {
        share = this.dart(best).frac;
      }
      if (share > 0 && before) incoming += share;
    }
    if (incoming >= m.hp && !(m.sash && m.hp >= 0.999)) bump(0.9, "ko");
    return { p, why };
  }

  /** One side's turn-1 plan: one action per lead. */
  planSide(s, active, board, slower, firstTurn = true) {
    const mine = active[s];
    const foes = active[1 - s];
    const foeBlocks = foes.some((f) => alive(f) && f.k.priorityBlock);
    const partners = mine.filter(alive).length;
    const plan = [];
    const faked = [];
    let tailwindTaken = board.tw[s] > 0;
    let roomTaken = false;
    let redirectTaken = false;
    // Which setup moves are worth their turn (rule 1), or none of them (rule 0, which forces both
    // below exactly as every recording made before the rule saw them).
    const { setup, held } = this.turnOneRule >= 1 ? this.planSetup(s, mine, foes, board, slower) : NO_SETUP;
    // The plays that decide the turn: Fake Out, Tailwind, Trick Room.
    for (const m of mine) {
      if (!alive(m)) continue;
      const k = m.k;
      const a = { m, s, kind: 0, pr: 0, sp: this.speed(m, board), value: 0, target: null, hit: null, slot: -1, move: "" };
      plan.push(a);
      // RECHARGING (CHAMPIONS_RULES): nothing to plan, and nothing a partner should plan around.
      if (this.championsOn && m.mustRecharge === 1) {
        a.kind = RECHARGE;
        continue;
      }
      if (firstTurn && k.fakeOut >= 0 && !foeBlocks) {
        let target = null;
        let targetScore = -1;
        for (const foe of foes) {
          if (!alive(foe) || faked.includes(foe) || foe.k.flinchProof) continue;
          // No damage means no flinch: a Ghost type, or a grounded target under Psychic Terrain.
          if (this.hitOn(m, foe, k.fakeOut, board, false).frac <= 0) continue;
          const score = (foe.k.tailwind || foe.k.trickRoom ? 10 : 0) + this.threatTo(foe, mine, board);
          if (score > targetScore) {
            targetScore = score;
            target = foe;
          }
        }
        if (target) {
          faked.push(target);
          Object.assign(a, { kind: FAKE_OUT, target, pr: 3, value: 1 + targetScore, move: "Fake Out" });
          continue;
        }
      }
      if (this.turnOneRule >= 1) {
        const chosen = setup.get(m);
        if (chosen) {
          Object.assign(a, chosen);
          if (chosen.kind === TAILWIND) tailwindTaken = true;
          else roomTaken = true;
          continue;
        }
        // It carries a setup move and is not using it: say so, then fall through to the rest of
        // the chain, which gives it an attack, a Taunt or whatever else is worth more.
        const back = held.get(m);
        if (back) a.held = back;
      } else {
        if (k.tailwind && !tailwindTaken) {
          tailwindTaken = true;
          Object.assign(a, { kind: TAILWIND, pr: k.prankster ? 1 : 0, value: 3, move: "Tailwind" });
          continue;
        }
        if (k.trickRoom && !roomTaken && slower[s]) {
          roomTaken = true;
          Object.assign(a, { kind: TRICK_ROOM, pr: k.prankster ? -6 : -7, value: 3, move: "Trick Room" });
        }
      }
    }
    // The rest: Taunt on their speed control, redirection, sleep, a Speed drop, else the best of
    // an attack, a stat drop, Will-O-Wisp, Encore and Taunt.
    const status = (m, slot) => (m.k.prankster ? 1 : 0) + (m.u.moves[slot]?.priority || 0);
    for (const a of plan) {
      if (a.kind) continue;
      const m = a.m;
      const k = m.k;
      const partnerSetsUp = plan.some((b) => b !== a && (b.kind === TAILWIND || b.kind === TRICK_ROOM));
      const taunt = k.taunt >= 0 ? this.tauntTarget(m, foes, board, slower[1 - s]) : null;
      if (taunt && taunt.value >= 2) {
        Object.assign(a, { kind: TAUNT, target: taunt.foe, pr: status(m, k.taunt), value: taunt.value, move: "Taunt" });
        continue;
      }
      const sleepy = k.sleep >= 0 ? this.sleepTarget(m, foes, mine, board) : null;
      if (k.redirect && !redirectTaken && partners > 1 && (partnerSetsUp || !sleepy)) {
        redirectTaken = true;
        Object.assign(a, { kind: REDIRECT, pr: k.prankster && !k.rage ? 3 : 2, value: 1, move: k.redirect });
        continue;
      }
      if (sleepy) {
        Object.assign(a, { kind: SLEEP, target: sleepy, slot: k.sleep, pr: status(m, k.sleep), value: 1.5, move: m.u.moves[k.sleep].name });
        continue;
      }
      if (k.speedDrop >= 0 && this.meanSpeed(foes, board) > this.meanSpeed(mine, board) && this.speedDropUseful(m, mine, foes, board)) {
        Object.assign(a, { kind: SPEED_DROP, slot: k.speedDrop, pr: m.u.moves[k.speedDrop].priority, value: 1, move: m.u.moves[k.speedDrop].name });
        continue;
      }
      const pick = this.pickTarget(m, foes, board, mine, firstTurn);
      if (pick) Object.assign(a, { kind: ATTACK, target: pick.foe, hit: pick.hit, slot: pick.hit.slot, pr: pick.hit.priority, value: this.attackValue(m, pick, foes, board), move: m.u.moves[pick.hit.slot].name });
      for (const slot of k.lowers) {
        const lower = this.lowerPlan(m, slot, mine, foes, board);
        const info = m.u.moves[slot];
        if (lower.value > a.value + 1e-9 && (info.spread || lower.target)) {
          Object.assign(a, { kind: LOWER, target: lower.target, hit: null, slot, pr: info.damaging ? info.priority : status(m, slot), value: lower.value, move: info.name });
        }
      }
      if (k.wisp >= 0) {
        const burn = this.burnPlan(m, mine, foes, board);
        if (burn.target && burn.value > a.value + 1e-9) Object.assign(a, { kind: BURN, target: burn.target, hit: null, slot: k.wisp, pr: status(m, k.wisp), value: burn.value, move: m.u.moves[k.wisp].name });
      }
      if (k.encore >= 0) {
        const encore = this.encoreTarget(m, foes, board);
        if (encore && encore.value > a.value + 1e-9) Object.assign(a, { kind: ENCORE, target: encore.foe, hit: null, slot: k.encore, pr: status(m, k.encore), value: encore.value, move: "Encore" });
      }
      if (taunt && taunt.value > a.value + 1e-9) Object.assign(a, { kind: TAUNT, target: taunt.foe, hit: null, slot: k.taunt, pr: status(m, k.taunt), value: taunt.value, move: "Taunt" });
    }
    // Helping Hand: when the partner's attack gains more from it than this lead's own attack is worth.
    for (const a of plan) {
      if (!a.m.k.helpingHand || (a.kind && a.kind !== ATTACK)) continue;
      const b = plan.find((x) => x !== a && (x.kind === ATTACK || (x.kind === LOWER && x.m.u.moves[x.slot].damaging) || x.kind === SPEED_DROP));
      if (!b) continue;
      const gain = this.helpGain(b, foes, board);
      if (gain > a.value + 1e-9) Object.assign(a, { kind: HELPING_HAND, partner: b.m, target: null, hit: null, pr: 5, value: gain, move: "Helping Hand" });
    }
    for (const a of plan) if (a.kind === HELPING_HAND) plan.find((x) => x.m === a.partner).helped = true;
    return plan;
  }

  /** What Helping Hand adds to a partner's planned attack. */
  helpGain(b, foes, board) {
    const m = b.m;
    const info = m.u.moves[b.slot];
    // A split move is helped on every dart, so its gain is counted over the foes that take one
    // and each dart is the halved hit -- the same basis `attack()` resolves it on.
    const takers = this.splitsHits(info)
      ? foes.filter((foe) => this.dartLands(m, foe, b.slot, board, info)) : [];
    const split = takers.length > 1;
    const targets = split ? takers : info.spread ? foes.filter(alive) : b.target ? [b.target] : [];
    const share = (hit) => (split ? this.dart(hit) : hit).frac;
    let gain = 0;
    for (const foe of targets) gain += this.hitScore(share(this.hitOn(m, foe, b.slot, board, true)), foe) - this.hitScore(share(this.hitOn(m, foe, b.slot, board, false)), foe);
    return gain;
  }

  /**
   * What planned action x does to Pokemon `target` (0 when it cannot reach it).
   *
   * `foes` is x's own opposing side, and only a SPLIT move needs it: Dragon Darts reaches every
   * foe that can take a dart whoever `pickTarget` named, so without it the Protect planner read
   * both darts into the named foe and nothing at all into the other one. Callers that cannot
   * reach a split move leave it out (the Wide Guard loop filters to `info.spread`, which a split
   * move deliberately is not; the Quick Guard loop filters to `x.pr > 0`, and it is priority 0).
   */
  plannedDamage(x, target, board, foes = null) {
    if (x.kind === FAKE_OUT) return x.target === target ? this.hitOn(x.m, target, x.m.k.fakeOut, board, x.helped).frac : 0;
    if (x.kind !== ATTACK && x.kind !== SPEED_DROP && !(x.kind === LOWER && x.m.u.moves[x.slot].damaging)) return 0;
    const info = x.m.u.moves[x.slot];
    if (x.s !== target.s) {
      if (foes && this.splitsHits(info)) {
        // KNOWN AND ACCEPTED: `planGuards` asks this while it is still DECIDING who Protects, so
        // no planned Protect has reached `m.guard` yet and both foes look like takers. If one
        // of them then Protects, resolution collapses the darts onto the survivor and deals it
        // twice what was predicted here. The guard planner is a bid, not a promise -- it
        // already ignores the other side's Protect for every other move -- and the alternative
        // is to resolve the Protect decisions twice.
        const takers = foes.filter((foe) => this.dartLands(x.m, foe, x.slot, board, info));
        if (takers.length > 1) {
          return takers.includes(target) ? this.dart(this.hitOn(x.m, target, x.slot, board, x.helped)).frac : 0;
        }
        // One taker gets BOTH darts; nobody else is touched.
        return takers.length === 1 && takers[0] === target
          ? this.hitOn(x.m, target, x.slot, board, x.helped).frac : 0;
      }
      if (info.spread || x.target === target) return this.hitOn(x.m, target, x.slot, board, x.helped).frac;
      return 0;
    }
    return info.allyHit && x.m !== target ? this.hitOn(x.m, target, x.slot, board, x.helped).frac : 0;
  }

  /**
   * After both sides planned: Wide Guard and Quick Guard when what they block is worth more than
   * the lead's own action, then Protect for a lead that would still be knocked out (an attacker,
   * or a lead about to use sleep, Taunt, Encore, Will-O-Wisp or a stat drop).
   */
  planGuards(plans, board) {
    const all = [...plans[0], ...plans[1]];
    const replaceable = (a) => !a.kind || a.kind === ATTACK || a.kind === LOWER;
    this.planSideGuards(plans, board, replaceable);
    const guarded = (x, target) => {
      const g = plans[target.s].find((b) => b.kind === WIDE_GUARD || b.kind === QUICK_GUARD);
      if (!g) return false;
      const slot = x.kind === FAKE_OUT ? x.m.k.fakeOut : x.slot;
      if (g.kind === WIDE_GUARD) return Boolean(x.m.u.moves[slot]?.spread);
      return x.pr > 0 && (x.pr < g.pr || (x.pr === g.pr && x.sp < g.sp));
    };
    const protectable = (a) => replaceable(a) || a.kind === SLEEP || a.kind === TAUNT || a.kind === ENCORE
      || a.kind === BURN || a.kind === EFFECT;
    // Seat rule 1: every lead is judged against the plans as they stand before ANY of them
    // Protects, and the choices are applied together. In one sequential pass side 0's Protect
    // takes its own attack out of the damage side 1 then prices its Protect against, so in a
    // mirror side 0's Salamence Protected and side 1's identical Salamence did not.
    // x's opposing side, for `plannedDamage`'s split branch. Derived from the plans rather than
    // from `active`, which this method is not given; every Pokemon that can attack has an entry.
    const sideMons = (s) => all.filter((y) => y.s === s).map((y) => y.m);
    const decided = [];
    for (const a of all) {
      if (!a.m.k.protect || !protectable(a)) continue;
      // Protect fails when its user protected the turn before (TOURNAMENT_GUARD). Without this, four
      // planned turns let a lead refuse every one of them for nothing.
      if (this.guardRule >= 1 && a.m.guardedLast) continue;
      let incoming = 0;
      let hits = 0;
      for (const x of all) {
        if (x.m === a.m || guarded(x, a.m)) continue;
        const frac = this.plannedDamage(x, a.m, board, sideMons(1 - x.s));
        if (frac <= 0) continue;
        incoming += frac;
        hits += 1;
      }
      const sashHolds = a.m.sash && hits === 1;
      if (!(incoming >= a.m.hp) || sashHolds) continue;
      if (this.seatRule >= 1) decided.push(a);
      else Object.assign(a, { kind: PROTECT, pr: 4, target: null, move: "Protect" });
    }
    for (const a of decided) Object.assign(a, { kind: PROTECT, pr: 4, target: null, move: "Protect" });
  }

  /** Wide Guard and Quick Guard, one of each per side. Seat rule 1 decides both sides against the
   *  plans as they stand before either has guarded, then applies the choices together, so which
   *  side is asked first cannot change the answer. */
  planSideGuards(plans, board, replaceable) {
    const decided = [];
    const take = (a, patch) => {
      if (this.seatRule >= 1) decided.push([a, patch]);
      else Object.assign(a, patch);
    };
    for (let s = 0; s < 2; s += 1) {
      const mine = plans[s];
      const foes = plans[1 - s];
      const own = mine.map((a) => a.m);
      // One of each per side: under the two-pass rule the choice is not on the action yet, so the
      // count is kept here. Nothing else in the turn sets either guard, so this reads the same.
      let wideTaken = mine.some((b) => b.kind === WIDE_GUARD);
      let quickTaken = mine.some((b) => b.kind === QUICK_GUARD);
      for (const a of mine) {
        if (!replaceable(a) || (!a.m.k.wideGuard && !a.m.k.quickGuard)) continue;
        if (a.m.k.wideGuard && !wideTaken) {
          let blocked = 0;
          for (const x of [...foes, ...mine]) {
            const slot = x.kind === ATTACK || x.kind === SPEED_DROP || x.kind === LOWER ? x.slot : -1;
            const info = slot >= 0 ? x.m.u.moves[slot] : null;
            if (!info?.spread || (x.s === s && !info.allyHit)) continue;
            for (const target of own) if (alive(target) && target !== x.m) blocked += this.hitScore(this.plannedDamage(x, target, board), target);
          }
          if (blocked > a.value + 0.3) {
            take(a, { kind: WIDE_GUARD, pr: 3 + (a.m.k.prankster ? 1 : 0), target: null, value: blocked, move: "Wide Guard" });
            wideTaken = true;
            continue;
          }
        }
        if (a.m.k.quickGuard && !quickTaken) {
          const pr = 3 + (a.m.k.prankster ? 1 : 0);
          let blocked = 0;
          for (const x of foes) {
            if (x.pr <= 0 || !x.target || x.target.s !== s || x.pr > pr || (x.pr === pr && x.sp >= a.sp)) continue;
            if (x.kind === FAKE_OUT) blocked += Math.max(0.8, mine.find((b) => b.m === x.target)?.value || 0);
            else blocked += this.hitScore(this.plannedDamage(x, x.target, board), x.target);
          }
          if (blocked > a.value + 0.3) {
            take(a, { kind: QUICK_GUARD, pr, target: null, value: blocked, move: "Quick Guard" });
            quickTaken = true;
          }
        }
      }
    }
    for (const [a, patch] of decided) Object.assign(a, patch);
  }

  /** Why a status move aimed at a Pokémon fails now ("" when it lands). */
  statusBlock(a, target, board) {
    if (!alive(target)) return "gone";
    // Inside Dondozo's mouth it cannot be targeted at all (TOURNAMENT_COMMANDER).
    if (target.commanding && this.commanderOn) return "Commander";
    // AFTER YOU goes through a Protect and a Quick Guard: it has no Protect flag
    // (`champions-moves.js` marks it `unblockable`).
    const unblockable = this.championsOn && a.kind === EFFECT && (a.ops || []).length > 0
      && a.ops.every((fx) => fx.unblockable);
    // KING'S SHIELD, OBSTRUCT, SILK TRAP AND BURNING BULWARK stop attacks only (CHAMPIONS_RULES):
    // a status move goes through them as though nothing stood there.
    const letsStatus = this.championsOn && GUARD_LETS_STATUS.has(target.guardKind || "");
    if (target.guard && !unblockable && !letsStatus) return "Protect";
    if (a.pr > 0 && board.quick & (1 << target.s) && !unblockable) return "Quick Guard";
    // A SUBSTITUTE turns away a status move aimed at its holder, unless the move goes through
    // one: a sound move, the short list in `champions-moves.js`, or a user with Infiltrator.
    if (this.championsOn && target.subHp > 0 && target !== a.m
      && !this.passesSub(a.m, a.m?.u?.moves?.[a.slot] || null)) return "Substitute";
    // PSYCHIC TERRAIN stops a move with raised priority aimed at a grounded foe, a Prankster
    // status move included (CHAMPIONS_RULES). Only the damaging ones were refused, inside the
    // damage engine; a Prankster Thunder Wave or Taunt went straight through.
    if (this.championsOn && a.pr > 0 && board.t === PSYCHIC && target.s !== a.s && this.grounded(target)) return "Psychic Terrain";
    // MISTY TERRAIN keeps a status off a grounded Pokemon, and ELECTRIC TERRAIN sleep
    // (CHAMPIONS_RULES). `applyStatus` refuses the status itself; this is what lets the log
    // name the terrain instead of a bare "failed".
    if (this.championsOn && this.grounded(target)) {
      // A registry move (Thunder Wave, Toxic, Yawn, Confuse Ray...) is an EFFECT whose ops say
      // what it does: it is refused when everything it does to the target is a condition.
      const aimed = a.kind === EFFECT ? (a.ops || []).filter((fx) => AIMED_AT_FOE.has(String(fx.target || ""))) : [];
      // `yawn` is `champions-moves.js`'s own op for Yawn, which runs in place of the registry's.
      const inflicts = aimed.length > 0 && aimed.every((fx) => fx.op === "status" || fx.op === "yawn"
        || (fx.op === "volatile" && ["confusion", "yawn", "drowsy"].includes(String(fx.status || "").toLowerCase())));
      const sleeps = a.kind === SLEEP || (inflicts && aimed.every((fx) => fx.op === "yawn" || /sleep|yawn|drowsy/i.test(String(fx.status || ""))));
      if (board.t === MISTY && (a.kind === SLEEP || a.kind === BURN || inflicts)) return "Misty Terrain";
      if (board.t === ELECTRIC && sleeps) return "Electric Terrain";
    }
    return "";
  }

  /** Turn 1 for the leads: entry, then one action each. `slower[s]` = side s brought the slower Pokémon. */
  turnOne(active, board, slower, events, stances = null) {
    // Entry order is by the Speed each one has as it comes in: a Mega Stone holder is still
    // its base form until it Mega-Evolves later in the turn.
    const entrants = [...active[0], ...active[1]].filter(Boolean)
      .sort((a, b) => this.entrySpeedOf(b.u) - this.entrySpeedOf(a.u) || (this.seatRule >= 1 ? byIdentity(a.u, b.u) : a.s - b.s));
    for (const m of entrants) this.enter(m, active, board, events);
    board.wide = 0;
    board.quick = 0;

    this.plannedTurn(active, board, slower, 1, events, stances);
  }

  /**
   * One PLANNED turn: both sides plan with the full chain (`planSide`), the guards answer what the
   * other side planned (`planGuards`), and the actions go in priority-then-Speed order.
   *
   * Turn 1 is this with the entry Abilities in front of it, and it is what version 0 of
   * TOURNAMENT_DEPTH plays exactly once -- every turn after it was `pickTarget` and nothing else.
   * Version 1 plays turn 2 through here too and version 2 turns 3 and 4 as well, so Protect, the
   * guards, sleep, Taunt, Encore, Helping Hand and a second Trick Room or Tailwind are available on
   * every one of them. Protect is the one action that is not simply available again: it fails when its
   * user protected the turn before (TOURNAMENT_GUARD), which is what stops four planned turns from
   * paying a lead four times for refusing.
   *
   * `firstTurn` is `turn <= 1`: Fake Out and First Impression only work on the turn their user came
   * in, and only turn 1's leads have come in here (a replacement entering later is refilled by
   * `refill`, which does not plan a turn for it).
   *
   * `stances` is null for the ordinary turn, or `[ourStance, theirStance]` while the scoring game is
   * searched; `board.tr` is 0 on turn 1 for every field rule (`freshBoard`), so passing it to
   * `orderActions` leaves turn 1 exactly as it was.
   */
  /**
   * Bend a planned side into one of the three stances the search tries (TOURNAMENT_DEPTH).
   *
   * STANCE_PLAN is the line `planSide` decided, untouched. STANCE_GUARD has everyone who carries
   * Protect use it -- the turn a side refuses, which is the answer version 0 could never give to a
   * lead about to be knocked out from turn 2 on. STANCE_ATTACK has everyone attack, which is the
   * line that gives up its support to end the game faster.
   *
   * `helped` is cleared first on both the plan entry and the Pokemon: Helping Hand is chosen inside
   * `planSide` and marks its partner there, so overwriting the helper without clearing the mark
   * would leave a boosted attack with nothing boosting it.
   */
  applyStance(plan, stance, active, board) {
    if (stance === STANCE_PLAN) return plan;
    for (const a of plan) {
      a.helped = false;
      if (a.m) a.m.helped = false;
    }
    for (const a of plan) {
      const m = a.m;
      if (!m || !alive(m)) continue;
      if (stance === STANCE_GUARD) {
        // A Pokemon that protected last turn cannot protect again (TOURNAMENT_GUARD), so the stance
        // may not hand it a Protect either. Stances are only ever applied to turn 1, where nothing has
        // protected yet, so this bites nowhere today -- it is here so the stance can never offer a
        // Protect the turn itself would refuse.
        if (m.k.protect && !(this.guardRule >= 1 && m.guardedLast)) Object.assign(a, { kind: PROTECT, pr: 4, target: null, hit: null, slot: -1, move: "Protect" });
        continue;
      }
      // STANCE_ATTACK: its best attack, with Fake Out and First Impression out (this is turn 1 of a
      // searched game, so `pickTarget`'s first-turn moves are the ones `planSide` already offered;
      // the stance is the all-out line, not a different first-turn trick).
      const foes = active[1 - a.s];
      const pick = this.pickTarget(m, foes, board, active[a.s], false);
      if (pick) {
        Object.assign(a, {
          kind: ATTACK, target: pick.foe, hit: pick.hit, slot: pick.hit.slot, pr: pick.hit.priority,
          value: this.attackValue(m, pick, foes, board), move: m.u.moves[pick.hit.slot].name,
        });
      }
    }
    return plan;
  }

  /**
   * `given` is `[ourPlan, theirPlan]` when the caller has ALREADY decided both sides' actions --
   * which is what the Solver does for the turn it is searching (builder/solver.js). The planning
   * chain is then skipped entirely: `planSide` would overwrite the chosen actions and `planGuards`
   * would answer a plan nobody made. Everything after it is the ordinary turn, so a searched turn
   * and a played turn resolve through one piece of code. Null everywhere else, so nothing that
   * existed before this reads differently.
   */
  plannedTurn(active, board, slower, turn, events, stances, given = null) {
    // The board this turn is played on, for the checks that are reached with no board in hand
    // (`applyStatus`, `confuse`). Written at the start of every turn, so a searched line and
    // the played turn never read each other's.
    this.currentBoard = board;
    board.wide = 0;
    board.quick = 0;
    const firstTurn = turn <= 1;
    const plans = given || [this.planSide(0, active, board, slower, firstTurn), this.planSide(1, active, board, slower, firstTurn)];
    if (!given) {
      if (stances) for (let s = 0; s < 2; s += 1) this.applyStance(plans[s], stances[s], active, board);
      this.planGuards(plans, board);
    }
    // A setup move that was priced and left unused is part of what happened this turn, so the
    // results can say why the condition never went up.
    if (events) for (const plan of plans) for (const a of plan) if (a.held) events.push({ s: a.s, kind: "heldback", actor: a.m.u, move: a.held.move, why: a.held.why });
    // A PLAYED TURN (CHAMPIONS_RULES) breaks a Speed tie with a coin, and every action is its
    // own run: in the game nothing acts "at the same time" -- one of two tied Pokemon goes
    // first, and can knock the other out before it moves.
    const played = this.playedTies();
    const listed = [...plans[0], ...plans[1]].filter((a) => a.kind);
    if (played) for (const a of listed) a.coin = undefined;
    const actions = played ? this.orderPlayed(listed, board.tr > 0) : orderActions(listed, board.tr > 0, turn, this.seatRule);
    // Twins the order cannot separate act on the state their run began with (seat rule 1).
    const runs = played ? actions.map((_, i) => i) : this.seatRule >= 1 ? tieRuns(actions) : null;
    const redirector = [null, null];
    // Who stood in for whom (`pivotNow`) is this turn's only.
    if (this.championsOn) for (const row of this.benchPool || []) for (const x of row || []) if (x) x.replacedBy = null;
    // THE TURN BEING PLAYED, for the moves that change it (CHAMPIONS_RULES): After You, Instruct
    // and Quash move an action in this queue (`placeAction`), Disable asks whether its target
    // has still to move, and Ally Switch points the moves still to come at the seats' new holders.
    this.turnQueue = this.championsOn ? { actions, runs, i: 0 } : null;
    for (let i = 0; i < actions.length; i += 1) {
      // THE ORDER IS DECIDED AS THE TURN IS PLAYED (champions-rules.js), between runs and never
      // inside one: see `reorderRest`.
      if (this.championsOn && i > 0 && (!runs || runs[i] !== runs[i - 1])) this.reorderRest(actions, i, board, turn, runs);
      if (this.turnQueue) this.turnQueue.i = i;
      const a = actions[i];
      const { m, s } = a;
      // AIMED AT A SEAT, NOT AT A POKEMON (CHAMPIONS_RULES): a move chosen against a Pokemon
      // that has since pivoted out lands on the one that took its place.
      if (this.championsOn && a.target && a.target.replacedBy) {
        let aim = a.target;
        for (let hop = 0; hop < 4 && aim.replacedBy && !(active[aim.s] || []).includes(aim); hop += 1) aim = aim.replacedBy;
        a.target = aim;
      }
      if (runs && runs[i] === i) freezeRun(actions, runs, i, this.championsOn);
      const pre = a.pre || m;
      if (pre.out) continue;
      // RECHARGING (CHAMPIONS_RULES): the turn after a Hyper Beam landed. First of every check,
      // as in the games (`mustrecharge` is the first thing asked before a move): a sleep does not
      // count down on it and a flinch has nothing to stop. Whatever was planned for a recharging
      // Pokemon -- the search hands it a wait, which `planFor` makes a `RECHARGE` -- is spent here.
      if (a.kind === RECHARGE || (this.championsOn && m.mustRecharge === 1)) {
        if (this.championsOn) events?.push({ s, kind: "recharge", actor: m.u });
        m.mustRecharge = 0;
        m.acted = a.kind || RECHARGE;
        continue;
      }
      // A SECOND ACTION IN ONE TURN (CHAMPIONS_RULES): a move Instruct had it use again, or its
      // own move after one. A played turn's page says "X used Y" once per Pokemon per turn, so
      // it is told this is a new move, and which (`again`).
      if (this.championsOn && this.turnQueue) {
        const done = this.turnQueue.acted || (this.turnQueue.acted = new Set());
        if (done.has(m)) {
          const slot = a.hit ? a.hit.slot : a.slot;
          events?.push({ s, kind: "again", actor: m.u, move: a.move || m.u.moves[slot]?.name || "",
            target: a.target?.u || null, targetS: a.target ? a.target.s : -1, spread: Boolean(a.hit?.spread) });
        }
        done.add(m);
      }
      // ENCORED BEFORE IT MOVED (CHAMPIONS_RULES, played turns): the move it chose gives way to
      // the one it must repeat, aimed at random as the game aims it, in the place in the order
      // its own move had (`encoreOverride`, which the played game lends the engine).
      // A move it must repeat that cannot be used now -- a Fake Out after its first turn out --
      // is used and fails, as in the game.
      if (this.championsOn && this.effectRoll && m.encoreTurns > 0 && m.encoreMove && a.move !== m.encoreMove
        && typeof this.encoreOverride === "function") {
        if (!this.encoreOverride(m, a)) {
          events?.push({ s, kind: "fails", actor: m.u, move: m.encoreMove });
          m.acted = a.kind;
          continue;
        }
        // The page announces the move it now uses, not the one that was chosen.
        events?.push({ s, kind: "encored", actor: m.u, move: a.move, target: a.target?.u || null, spread: Boolean(a.hit?.spread) });
      }
      // SLEEP AND FREEZE ARE ASKED FIRST in a played game under the Champions rule, as the game
      // asks them: before a flinch, so a Fake Out into a sleeping Pokemon does not add a turn to
      // its sleep. Only with a roller (`effectRoll`), i.e. only in a played turn: the search
      // keeps pricing both as the expectations it always has.
      if (this.championsOn && this.effectRoll && this.conditionHolds(pre, m, s, events)) continue;
      if (pre.flinch) {
        // SAID WHERE IT HAPPENS (CHAMPIONS_RULES, played turns): a Fake Out's flinch is told
        // when the flinched Pokemon's turn comes, as the game tells it, and never for one that
        // fainted before then.
        if (this.championsOn && this.effectRoll) events?.push({ s, kind: "lostturn", actor: m.u, why: "flinch" });
        continue;
      }
      // COMMANDER (TOURNAMENT_COMMANDER): a Tatsugiri whose Dondozo fell earlier this turn is out
      // again before anyone else acts, and one still inside does not act at all.
      if (this.commanderOn) {
        this.commanderRelease(active, events);
        if (m.commanding) continue;
      }
      // DISABLED BEFORE ITS TURN CAME (CHAMPIONS_RULES): a move Disable shut off earlier this
      // turn is not used, and costs no PP. After sleep and flinch, before paralysis -- the game's
      // order. A charge already under way lands; only a move being chosen can be refused. Gigaton
      // Hammer and Blood Moon go through (`DISABLE_IGNORES`), as they do in the game.
      if (this.championsOn && !m.charging) {
        const chosen = a.hit ? a.hit.slot : a.slot;
        if (chosen >= 0 && this.slotDisabled(m, chosen) && !DISABLE_IGNORES.has(m.u.moves[chosen]?.key)) {
          events?.push({ s, kind: "disabled", actor: m.u, move: m.u.moves[chosen]?.name || a.move });
          m.acted = a.kind;
          continue;
        }
      }
      // THROAT CHOP (CHAMPIONS_RULES): a sound move chosen before the chop landed is refused when
      // its turn comes -- after Disable's check and before Taunt's, the order the games ask them.
      if (this.championsOn && m.throatChop > 0) {
        const chosen = a.hit ? a.hit.slot : a.slot;
        const info = chosen >= 0 ? m.u.moves[chosen] : null;
        if (info?.sound) {
          events?.push({ s, kind: "throatchopped", actor: m.u, move: info.name || a.move });
          m.acted = a.kind;
          continue;
        }
      }
      // What this action is worth, from the state as it stood before its run began: the chance
      // it was made to flinch, and every condition that costs it an action. Sleep and freeze
      // cost the whole thing, paralysis a quarter of it.
      m.outScale = this.effectsOn ? this.actionScale(pre) : 1;
      // TOURNAMENT_ACTION_ROLL: with a roller to hand the turn is had or lost outright, and a
      // lost one costs the WHOLE action -- the Protect, the Trick Room, the Tailwind -- which is
      // why this `continue`s instead of scaling anything. Below `idle`, so a sleep that already
      // took the turn is not charged for a second time.
      if (this.effectsOn && this.actionRollOn) {
        const lost = this.actionLost(pre);
        if (lost !== null) {
          if (lost) {
            m.outScale = 0;
            events?.push({ s, kind: "lostturn", actor: m.u, why: lost });
            continue;
          }
          // It acts, and it acts IN FULL: no expectation discount on top of a roll.
          m.outScale = 1;
        }
      }
      if (pre.idle > 0) {
        m.idle -= 1;
        continue;
      }
      const foes = active[1 - s];
      if (pre.taunted && (STATUS_ACTIONS.has(a.kind) || (a.kind === LOWER && !m.u.moves[a.slot].damaging))) {
        events?.push({ s, kind: "taunted", actor: m.u, move: a.move });
        m.acted = a.kind;
        continue;
      }
      // ONE PP OFF THE MOVE (TOURNAMENT_PP). Before the charge branch on purpose: a two-turn
      // move pays on the turn it is STARTED and not again when it lands, which is what the
      // Companion does. An action reached with `m.charging` already set IS that landing, so
      // it is skipped -- the charge turn, where `charging` is not yet set, is the one that
      // paid.
      if (this.ppOn && !m.charging) this.spendPp(m, a.hit ? a.hit.slot : a.slot);
      // A CHOICE ITEM LOCKS ITS HOLDER into the move it has just used (CHAMPIONS_RULES), until
      // it leaves the field or loses the item. Here, past the sleep and the flinch: a Pokemon
      // that never got to move is not locked into anything.
      this.lockChoice(m, a);
      // The move an Encore would repeat (CHAMPIONS_RULES): the last one it USED, from the same
      // place -- one that slept or flinched used nothing.
      if (this.championsOn && a.move) {
        m.lastMove = a.move;
        // ...and how it was used, which is what Instruct repeats: the kind, the slot, and the
        // seat it was aimed at (a seat, because a seat is what the game remembers).
        m.lastKind = a.kind;
        m.lastSlot = a.hit ? a.hit.slot : a.slot;
        const aim = a.target || null;
        m.lastAimS = aim ? aim.s : -1;
        m.lastAimSeat = aim ? (active[aim.s] || []).indexOf(aim) : -1;
      }
      // LAST RESORT (TOURNAMENT_LAST_RESORT): refused if it got here before every other move
      // was used -- no generator offers it, but a cached or planned action can still arrive --
      // and otherwise this move now counts as used. Read before the mark, so Last Resort's own
      // use never satisfies itself.
      if (this.lastResortOn) {
        const slot = a.hit ? a.hit.slot : a.slot;
        if (slot >= 0 && !this.lastResortReady(m, slot)) {
          events?.push({ s, kind: "fails", actor: m.u, target: a.target?.u, move: m.u.moves[slot]?.name || a.move });
          m.acted = a.kind;
          continue;
        }
        if (!m.charging) this.markUsed(m, a);
      }
      // A move that does not finish this turn (TOURNAMENT_CHARGE). The charge turn is ordered
      // and spent exactly like any other action -- it simply deals no damage. Read from `pre`,
      // like every other condition, so a run of simultaneous actions sees the state its run
      // began with. The move is picked from the same place the ATTACK branch below picks it.
      if (this.chargeOn) {
        const slot = a.hit ? a.hit.slot : a.slot;
        // `a.target` is the seat the action was aimed at, which is what the charge locks to.
        if (slot >= 0 && this.chargeStep(m, pre, slot, board, events, s,
          a.target === null || a.target === undefined ? -1 : Number(a.target))) {
          m.acted = a.kind;
          continue;
        }
      }
      // The Electric Boost is spent by the user's next ELECTRIC move, whatever that move does:
      // the Companion clears it on any move whose type is Electric regardless of category
      // (`mcts/engine.py _consume_move_use_resources`), so Thunder Wave, Volt Switch, Electroweb
      // and Charge itself all spend it. Cleared HERE, before the kind dispatch, which reproduces
      // that ordering exactly -- the Companion clears before the ops are applied, so Charge
      // clears then sets and two Charges running keep the boost.
      if (this.chargeOn && m.charged) {
        const used = a.hit ? a.hit.slot : a.slot;
        if (used >= 0 && m.u.moves[used]?.type === "Electric") m.charged = false;
      }
      // SUCKER PUNCH / UPPER HAND fail when the target is not about to do what they need. The
      // website never asked: the ops reach the browser only now, and without them Sucker Punch
      // was a 70 BP priority move that could not fail at all.
      if (this.effectsOn) {
        const need = this.requirementOf(m.u.moves[a.hit ? a.hit.slot : a.slot]);
        if (need && !this.requirementMet(need, a, actions)) {
          events?.push({ s, kind: "fails", actor: m.u, target: a.target?.u,
                         move: m.u.moves[a.hit ? a.hit.slot : a.slot]?.name || a.move });
          m.acted = a.kind;
          continue;
        }
      }
      m.acted = a.kind;
      // The last move used on the field, for Copycat. Written before the move resolves, so a
      // Copycat later in the same turn copies what went before it and never itself.
      {
        const usedSlot = a.hit ? a.hit.slot : a.slot;
        const usedName = usedSlot >= 0 ? (m.u.moves[usedSlot]?.name || "") : "";
        if (board && usedName && m.u.moves[usedSlot]?.key !== "copycat") board.lastMove = usedName;
      }
      // THE LAST TO MOVE IS NOT PROTECTED (CHAMPIONS_RULES, played turns): Protect, Wide Guard
      // and Quick Guard fail when no action is left to come after them -- which an Encore's
      // repeated Protect, keeping the place of the move it replaced, often is.
      if ((a.kind === PROTECT || a.kind === WIDE_GUARD || a.kind === QUICK_GUARD) && this.championsOn && this.effectRoll
        && i === actions.length - 1) {
        if (a.kind === PROTECT) m.guardChain = 0;
        events?.push({ s, kind: "fails", actor: m.u, move: a.move || "Protect" });
        continue;
      }
      if (a.kind === PROTECT) {
        // A PROTECT STRAIGHT AFTER ONE (CHAMPIONS_RULES) works one time in three, then one in
        // nine: the chance is a third for every protecting move in an unbroken run before it,
        // Wide Guard and Quick Guard included. A played turn rolls it; anything else, which has
        // no roll to hand, counts it as failing -- the search is never offered the choice.
        const chain = this.championsOn ? (m.guardChain || 0) : 0;
        if (chain > 0) {
          const roll = this.effectRoll;
          if (!(roll && roll() < 1 / 3 ** chain)) {
            m.guardChain = 0;
            events?.push({ s, kind: "fails", actor: m.u, move: a.move || "Protect" });
            continue;
          }
        }
        m.guard = true;
        m.stalled = true;
        // WHICH protecting move (CHAMPIONS_RULES): what it does to a contact move it stops
        // (`guardAnswer`), and whether a status move goes through it (`statusBlock`).
        m.guardKind = this.championsOn ? this.guardKindOf(m, a) : "";
        events?.push({ s, kind: "protect", actor: m.u });
      } else if (a.kind === WIDE_GUARD) {
        board.wide |= 1 << s;
        // Wide Guard and Quick Guard never fail for being used twice, but they count towards
        // the run a Protect after them is measured against.
        m.stalled = true;
        events?.push({ s, kind: "wideguard", actor: m.u });
      } else if (a.kind === QUICK_GUARD) {
        board.quick |= 1 << s;
        m.stalled = true;
        events?.push({ s, kind: "quickguard", actor: m.u });
      } else if (a.kind === HELPING_HAND) {
        if (alive(a.partner)) {
          a.partner.helped = true;
          events?.push({ s, kind: "helpinghand", actor: m.u, target: a.partner.u });
        }
      } else if (a.kind === FAKE_OUT) {
        const target = a.target;
        if (target.out) continue;
        // FIRST TURN OUT ONLY (CHAMPIONS_RULES). The list never offers it later, but an Encore
        // can hold a Pokemon to it, and then the game has it used and fail. An INSTRUCTED one is
        // not its user's first action of the turn either, and fails the same way.
        if (this.championsOn && (!m.justIn || a.instructed)) {
          events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: "Fake Out" });
          continue;
        }
        const by = target.guard ? "Protect" : board.quick & (1 << target.s) ? "Quick Guard" : "";
        if (by) {
          events?.push({ s, kind: "blocked", actor: m.u, target: target.u, move: "Fake Out", by });
          // Fake Out makes contact, so a Spiky Shield answers it like any other (CHAMPIONS_RULES).
          if (by === "Protect" && this.championsOn) {
            this.guardAnswer(m, target, m.u.moves[a.slot] || m.u.moves.find((info) => info?.key === "fakeout"), events);
          }
          continue;
        }
        const shieldBy = this.priorityShield(m, target, active[1 - s], 3);
        if (shieldBy) {
          events?.push({ s, kind: "blocked", actor: m.u, target: target.u, move: "Fake Out", by: shieldBy });
          continue;
        }
        const fakeHit = this.hitOn(m, target, m.k.fakeOut, board, m.helped, pre);
        const fakeLanded = this.deal(m, target, fakeHit, events);
        if (fakeLanded) this.oweSelf(m, this.selfShare(fakeHit));
        // NO HIT, NO FLINCH (CHAMPIONS_RULES). A Fake Out a Ghost type is immune to, or that
        // Psychic Terrain or Armor Tail refused, did nothing at all -- the log said "had no
        // effect" and then "flinched", and the target lost its turn to a move that missed it.
        if (this.championsOn && !fakeLanded) continue;
        // ...and none into a SUBSTITUTE, which took the hit (CHAMPIONS_RULES).
        if (fakeLanded === "sub") continue;
        // INNER FOCUS, OWN TEMPO, SHIELD DUST, COVERT CLOAK: the 40 BP lands on all of them and
        // only the FLINCH is stopped. This was unconditional, and the only reason it never
        // showed was that slotCandidates refused to generate a Fake Out at a flinch-proof foe
        // at all -- so the move could not be used on one, and the moment it could it would have
        // flinched it. Both halves are fixed in the same commit on purpose: either one alone is
        // worse than neither.
        if (target.k.flinchProof) {
          events?.push({ s, kind: "flinchproof", actor: m.u, target: target.u, move: "Fake Out" });
        } else {
          target.flinch = true;
          events?.push({ s, kind: "fakeout", actor: m.u, target: target.u });
        }
      } else if (a.kind === TAILWIND) {
        board.tw[s] = this.tailwindSet();
        events?.push({ s, kind: "tailwind", actor: m.u });
      } else if (a.kind === TRICK_ROOM) {
        board.tr = board.tr ? 0 : this.trickRoomSet();
        board.trBy = board.tr ? s : -1;
        events?.push({ s, kind: "trickroom", actor: m.u, on: board.tr > 0 });
      } else if (a.kind === REDIRECT) {
        redirector[s] = m;
        events?.push({ s, kind: "redirect", actor: m.u, move: m.k.redirect });
      } else if (a.kind === SLEEP || a.kind === TAUNT || a.kind === ENCORE || a.kind === BURN || a.kind === EFFECT
        || (a.kind === LOWER && !m.u.moves[a.slot].damaging)) {
        this.statusMove(a, active, board, redirector[1 - s], events);
      } else if (a.kind === SPEED_DROP) {
        const done = this.attack(m, null, { slot: a.slot, spread: m.u.moves[a.slot].spread }, foes, active[s], board, null, events, pre);
        events?.push({ s, kind: "speeddrop", actor: m.u, move: a.move, targets: done.lowered.map((x) => x.m.u), own: done.own.map((x) => x.m.u) });
        this.sayHerbs([...done.lowered, ...done.own].map((x) => x.m), events);
      } else if (a.kind === ATTACK || a.kind === LOWER) {
        const hit = a.hit || { slot: a.slot, spread: m.u.moves[a.slot].spread };
        // EXPLOSION, SELF-DESTRUCT, MISTY EXPLOSION (CHAMPIONS_RULES): Damp anywhere on the field
        // stops the move and nobody faints. Otherwise its user faints whatever the move does -- a
        // miss, a Protect, an immunity, nobody left to hit (it fails, and the user faints anyway)
        // -- and the faint is told before the knockouts it caused (`selfKnockOut`).
        // FIRST IMPRESSION, INSTRUCTED (CHAMPIONS_RULES): not the first thing its user did on
        // this turn, so it fails, as an instructed Fake Out does.
        if (this.championsOn && a.instructed && m.u.moves[hit.slot]?.key === "firstimpression") {
          events?.push({ s, kind: "fails", actor: m.u, move: m.u.moves[hit.slot].name });
          continue;
        }
        const boom = this.championsOn && m.u.moves[hit.slot]?.selfKo === "always";
        if (boom) {
          const damp = this.dampHolder(m, active);
          const name = a.move || m.u.moves[hit.slot].name;
          if (damp) {
            events?.push({ s, kind: "blocked", actor: m.u, move: name, by: damp.u.mon.ability });
            continue;
          }
          if (![...foes, ...active[s]].some((x) => x && x !== m && alive(x))) {
            events?.push({ s, kind: "fails", actor: m.u, move: name });
            this.selfKnockOut(m, m.u.moves[hit.slot], events, events ? events.length : 0);
            continue;
          }
        }
        const mark = events ? events.length : 0;
        const done = this.attack(m, a.target || foes.find(alive) || null, hit, foes, active[s], board, redirector[1 - s], events, pre);
        if (boom) this.selfKnockOut(m, m.u.moves[hit.slot], events, mark);
        // U-TURN, FLIP TURN, VOLT SWITCH: the attack lands and then its user leaves.
        if (this.markPivot(m, m.u.moves[hit.slot], this.benchPool, active)) {
          events?.push({ s, kind: "pivot", actor: m.u, move: m.u.moves[hit.slot]?.name || a.move });
          this.pivotNow(m, active, board, events);
        }
        const drops = [...done.lowered, ...done.own];
        if (drops.length) events?.push({ s, kind: "lower", actor: m.u, move: m.u.moves[hit.slot].name, targets: done.lowered.map((x) => x.m.u), own: done.own.map((x) => x.m.u), stats: drops[0].stats });
        this.sayHerbs(drops.map((x) => x.m), events);
      }
    }
    // The queue the moves above could rearrange is this turn's only.
    this.turnQueue = null;
    board.wide = 0;
    board.quick = 0;
    // The last action of the turn can be the one that felled Dondozo.
    this.commanderRelease(active, events);
    this.endOfTurn(active, events, board);
    // ...and the end of the turn can be (a poison, a Life Orb, a Rocky Helmet).
    this.commanderRelease(active, events);
    // What each side actually did, for a caller that wants to report the turn. The Tournament
    // Test ignores it -- every call site drops it -- so this is observationally inert for the
    // recorded vectors; it exists because the Solver's trace has no other way to learn what the
    // planner chose, and the entries are the guard-corrected ones (`planGuards` rewrites them in
    // place before the action loop), which is what the turn really did rather than what it meant
    // to do.
    return plans;
  }

  /** Sleep, Taunt, Encore, Will-O-Wisp and the status stat drops (Charm, Parting Shot...). */
  statusMove(a, active, board, redirector, events) {
    const { m, s } = a;
    const info = m.u.moves[a.slot];
    const foes = active[1 - s];
    if (a.kind === LOWER && info.spread) {
      if (board.wide & (1 << (1 - s))) {
        events?.push({ s, kind: "blocked", actor: m.u, move: a.move, by: "Wide Guard" });
        return;
      }
      const lowered = [];
      for (const foe of foes) {
        if (this.statusBlock(a, foe, board) || !this.canStatus(m, foe, info, foes)) continue;
        const stats = this.lowerStats(foe, info.drop, true);
        if (stats.length) lowered.push({ u: foe.u, stats });
      }
      if (lowered.length) events?.push({ s, kind: "lower", actor: m.u, move: a.move, targets: lowered.map((x) => x.u), own: null, stats: lowered[0].stats });
      this.sayHerbs(foes, events);
      return;
    }
    // A move whose every op is aimed at its user -- a Nasty Plot, a Swords Dance, a Recover --
    // has no target to resolve, redirect or be blocked by, so it is settled before any of that
    // is attempted. `redirected` on a null target would have aimed it at a foe.
    if (a.kind === EFFECT && !(a.ops || []).some((fx) => AIMED_AT_FOE.has(String(fx.target || "")))) {
      const { did, missed, later } = this.runEffectOps(m, null, a, active, events, board);
      if (missed) events?.push({ s, kind: "missed", actor: m.u, target: null, move: a.move });
      // Haze, Perish Song, Substitute and Ally Switch (CHAMPIONS_RULES) say what they did with
      // events of their own (`later`); with nothing done, the move failed.
      else if (!did.length && this.championsOn && CHAMPIONS_MOVE_OPS[info?.key]) {
        events?.push({ s, kind: "fails", actor: m.u, target: null, move: a.move });
      } else events?.push({ s, kind: "effect", actor: m.u, target: null, move: a.move, did: did.filter((word) => !QUIET_DID.has(word)) });
      for (const e of later || []) events?.push(e);
      return;
    }
    // Follow Me and Rage Powder draw single-target status moves too -- aimed at the other side.
    // A move aimed at the user's own partner (After You, Instruct, Quash) is not drawn away.
    let target = this.championsOn && a.target && a.target.s === m.s ? a.target : this.redirected(m, a.target, redirector);
    // ...and Lightning Rod a Thunder Wave (CHAMPIONS_RULES), which it then takes in.
    if (this.championsOn && target && target === a.target && target.s !== m.s) {
      const drawn = this.drawnTo(m, target, info, [foes, active[s]]);
      if (drawn !== target) {
        events?.push({ s: drawn.s, kind: "drawn", actor: drawn.u, ability: drawn.u.mon.ability, move: a.move, user: m.u, userS: m.s });
        target = drawn;
      }
    }
    const by = this.statusBlock(a, target, board);
    if (by === "gone") return;
    if (by) {
      events?.push({ s, kind: "blocked", actor: m.u, target: target.u, move: a.move, by });
      return;
    }
    if (this.championsOn && target.s !== m.s && (!target.guard || GUARD_LETS_STATUS.has(target.guardKind || ""))
      && this.absorbs(m, target, info, events)) return;
    if (!this.canStatus(m, target, info, foes)) {
      // WHY, where the game says why (CHAMPIONS_RULES): a type that is immune ("It doesn't
      // affect..."), or the Ability that stopped it. Without the rule, the bare "failed".
      const why = this.championsOn ? this.statusRefusal(m, target, info, foes) : "";
      if (why && why !== "immune") events?.push({ s, kind: "blocked", actor: m.u, target: target.u, move: a.move, by: why });
      else events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: a.move, immune: why === "immune" });
      return;
    }
    if (a.kind === SLEEP) {
      const blocked = target.k.sleepProof || (m.k.powder && target.k.powderProof)
        || (this.grounded(target) && (board.t === ELECTRIC || board.t === MISTY));
      if (blocked || (this.effectsOn ? this.statusFree(target) <= 0 : (target.sleep || target.burn))) {
        events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: a.move });
        return;
      }
      if (this.effectsOn) {
        // Sleep Powder lands three times in four, Hypnosis three times in five. The target is
        // that much asleep, and it wears off over the next turns the way a sleep does.
        const landed = this.applyStatus(target, "sleep", this.accuracyOf(info, m, target));
        if (landed <= 0) {
          events?.push({ s, kind: this.rolledMiss(target) ? "missed" : "fails", actor: m.u, target: target.u, move: a.move });
          return;
        }
        events?.push({ s, kind: "sleep", actor: m.u, target: target.u, move: a.move, value: String(m.k.sleepTurns) });
        return;
      }
      target.sleep = true;
      target.idle = Math.max(target.idle, m.k.sleepTurns);
      events?.push({ s, kind: "sleep", actor: m.u, target: target.u, move: a.move, value: String(m.k.sleepTurns) });
    } else if (a.kind === TAUNT) {
      if (target.k.tauntProof) return;
      target.taunted = true;
      // THREE TURNS, counting this one -- four when it has already moved this turn, because
      // then this one cannot count (CHAMPIONS_RULES). It lasted to the end of this turn only.
      if (this.championsOn) target.tauntTurns = target.acted ? 4 : 3;
      events?.push({ s, kind: "taunt", actor: m.u, target: target.u });
    } else if (a.kind === ENCORE && this.championsOn) {
      // ENCORE AS THE GAME PLAYS IT (CHAMPIONS_RULES): it repeats the last move its target USED
      // since it came in -- this turn's or an earlier one's -- for three turns, four when the
      // target has already moved this turn. The model below cost a status-move user two silent
      // turns and did nothing at all to an attacker. It fails on a Pokemon that has used
      // nothing yet, on a move the game will not repeat or that is out of PP, on one already
      // under an Encore, and behind Aroma Veil (its holder's or its partner's) -- and Oblivious,
      // which stops a Taunt, does not stop this.
      const last = target.lastMove || "";
      const slot = last ? target.u.moves.findIndex((info) => info?.name === last) : -1;
      const veiled = (active[target.s] || []).some((x) => x && alive(x) && compact(x.u.mon.ability || "") === "aromaveil");
      if (!last || slot < 0 || ENCORE_REFUSES.has(compact(last)) || !this.hasPp(target, slot) || target.encoreTurns > 0 || veiled) {
        events?.push({ s, kind: "encorefail", actor: m.u, target: target.u });
        return;
      }
      target.encoreMove = last;
      target.encoreTurns = target.acted ? 4 : 3;
      events?.push({ s, kind: "encore", actor: m.u, target: target.u, move: last });
    } else if (a.kind === ENCORE) {
      // Encore needs a move to repeat: it fails on a Pokémon that has not moved yet, and an
      // attack repeated changes little. A status move or Fake Out repeated does nothing.
      // A twin of the user's own run counts as not having moved (seat rule 1): the two are the
      // same Pokémon at the same Speed, so whichever was listed first only moved first by chance
      // -- and Encoring that would hand the whole exchange to one seat (measured on team10's
      // mirror: two Mega Raichu Y, one Encore-locked and one not, 43.56 instead of 50.00).
      const acted = a.pre && target.runTag === a.pre.tag ? 0 : target.acted;
      if (!acted || target.k.tauntProof) {
        events?.push({ s, kind: "encorefail", actor: m.u, target: target.u });
        return;
      }
      if (acted === ATTACK || acted === SPEED_DROP || acted === LOWER) return;
      target.idle = Math.max(target.idle, IDLE_TURNS);
      events?.push({ s, kind: "encore", actor: m.u, target: target.u, value: String(IDLE_TURNS) });
    } else if (a.kind === BURN) {
      // The move's own compiled effect decides WHICH condition it leaves: the slot is called
      // BURN because Will-O-Wisp is the one the planner looks for, but Thunder Wave, Toxic and
      // Poison Powder reach the same branch and are not burns.
      if (this.effectsOn) {
        const wanted = (info?.fx || []).find((fx) => fx.op === "status" && fx.target === "target");
        const kind = String(wanted?.status || "burn").toLowerCase();
        if (this.statusFree(target) <= 0) {
          events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: a.move });
          return;
        }
        const landed = this.applyStatus(target, kind, this.accuracyOf(info, m, target));
        if (landed <= 0) {
          events?.push({ s, kind: this.rolledMiss(target) ? "missed" : "fails", actor: m.u, target: target.u, move: a.move });
          return;
        }
        events?.push({ s, kind: "burn", actor: m.u, target: target.u, move: a.move });
        return;
      }
      if (target.burn || target.sleep || target.k.burnProof) {
        events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: a.move });
        return;
      }
      target.burn = true;
      events?.push({ s, kind: "burn", actor: m.u, target: target.u, move: a.move });
    } else if (a.kind === EFFECT) {
      const { did, missed, later } = this.runEffectOps(m, target, a, active, events, board);
      // PARTING SHOT, BATON PASS, CHILLY RECEPTION, TELEPORT: the move resolves and then its
      // user leaves. Not on a miss -- a move that did not happen does not switch anybody.
      if (!missed && this.markPivot(m, m.u.moves[a.slot], this.benchPool, active)) {
        events?.push({ s: m.s, kind: "pivot", actor: m.u, move: m.u.moves[a.slot]?.name || a.move });
        this.pivotNow(m, active, this.currentBoard, events);
      }
      if (missed) events?.push({ s, kind: "missed", actor: m.u, target: target.u, move: a.move });
      else if (!did.length) events?.push({ s, kind: "fails", actor: m.u, target: target.u, move: a.move });
      else events?.push({ s, kind: "effect", actor: m.u, target: target.u, move: a.move, did: did.filter((word) => !QUIET_DID.has(word)) });
      for (const e of later || []) events?.push(e);
      // MEMENTO (CHAMPIONS_RULES): its user faints once the move has landed -- not on a miss,
      // and not when a Protect or a Substitute turned it away (those returned above).
      if (!missed && info?.selfKo === "ifHit") this.selfKnockOut(m, info, events, events ? events.length : 0);
    } else if (a.kind === LOWER) {
      const stats = this.lowerStats(target, info.drop, true);
      if (stats.length) events?.push({ s, kind: "lower", actor: m.u, move: a.move, targets: [target.u], own: null, stats });
      this.sayHerbs([target], events);
      if (info?.selfKo === "ifHit") this.selfKnockOut(m, info, events, events ? events.length : 0);
      // PARTING SHOT IS A `LOWER`, NOT AN `EFFECT`. It carries a `drop`, so slotCandidates files
      // it as a plain stat-drop move and it never reached the EFFECT branch above, which is the
      // only place `markPivot` was called from. The result: it lowered the target's Attack and
      // Sp. Atk and then stood exactly where it was, with the rule switched on and the op in the
      // data. The switch happens whether or not the drop landed -- a Clear Body target refuses
      // the stats and the user still leaves -- but not if the move was blocked or missed, which
      // the branches above have already returned on.
      if (this.markPivot(m, info, this.benchPool, active)) {
        events?.push({ s: m.s, kind: "pivot", actor: m.u, move: info?.name || a.move });
        this.pivotNow(m, active, this.currentBoard, events);
      }
    }
  }

  /**
   * One attack: spread moves hit every active foe (and the partner, for Earthquake and the other
   * "every Pokémon next to the user" moves); a single-target move follows redirection or a fainted
   * target. Wide Guard stops spread moves, Quick Guard priority moves. A sure stat drop (Icy Wind,
   * Snarl) follows each landed hit. Returns the Pokémon whose stats went down: { lowered, own }.
   */
  attack(m, target, hit, foes, allies, board, redirector, events, pre = m) {
    const slot = hit.slot;
    const info = m.u.moves[slot];
    const out = { lowered: [], own: [] };
    if (!info) return out;
    const wide = board.wide || 0;
    const quick = board.quick || 0;
    // One move use owes its own cost once, however many Pokemon it hits (`oweSelf`), and
    // lowers its own user's stats once for the same reason (`applySelfStat`).
    let selfCost = 0;
    let landed = false;
    // EXPANDING FORCE from a grounded user in Psychic Terrain hits BOTH foes (CHAMPIONS_RULES).
    // The damage engine already priced it as the spread move it becomes -- x1.5 and x0.75 --
    // and this branch then hit only the one foe that was named.
    const spreadNow = hit.spread || (this.championsOn && info.key === "expandingforce"
      && board.t === PSYCHIC && this.grounded(m));
    if (spreadNow) {
      // THE x0.75 IS FOR A MOVE WITH MORE THAN ONE TARGET (CHAMPIONS_RULES), counted as it is
      // used: a Heat Wave into the one foe left standing, beside no partner an Earthquake would
      // touch, does full damage. It kept the 0.75 whatever was left.
      const lone = this.championsOn && this.spreadTargets(m, foes, allies, info) === 1;
      const strike = (x) => (lone ? this.loneHit(m, x, slot, board, m.helped, pre) : this.hitOn(m, x, slot, board, m.helped, pre));
      if (wide & (1 << (1 - m.s))) events?.push({ s: m.s, kind: "blocked", actor: m.u, move: info.name, by: "Wide Guard" });
      else {
        for (const foe of foes) {
          if (!alive(foe)) continue;
          const h = strike(foe);
          if (h.priority > 0 && quick & (1 << foe.s)) continue;
          // "sub": a Substitute took it (CHAMPIONS_RULES) -- landed, so its recoil and its own
          // stat drops count, but a drop it carries for the target does not reach the holder.
          const res = this.deal(m, foe, h, events, false, pre, allies, board);
          if (!res) continue;
          selfCost = Math.max(selfCost, this.selfShare(h));
          landed = true;
          const stats = res === "sub" ? [] : this.afterHit(m, foe, info);
          if (stats.length) out.lowered.push({ m: foe, stats });
        }
      }
      if (allies && info.allyHit && !(wide & (1 << m.s))) {
        for (const ally of allies) {
          if (!alive(ally) || ally === m) continue;
          const h = strike(ally);
          const res = this.deal(m, ally, h, events, true, pre, allies, board);
          if (!res) continue;
          selfCost = Math.max(selfCost, this.selfShare(h));
          landed = true;
          const stats = res === "sub" ? [] : this.afterHit(m, ally, info);
          if (stats.length) out.own.push({ m: ally, stats });
        }
      }
      this.oweSelf(m, selfCost);
      if (landed) this.applySelfStat(m, info, events);
      if (landed) this.owesRecharge(m, info);
      return out;
    }
    // REDIRECTION IS RESOLVED FIRST, above the split. Follow Me and Rage Powder pull a
    // single-target move onto their user, and Dragon Darts is a single-target move -- splitting
    // before this asked the redirector nothing at all, so it could not protect its partner from
    // the move, and `ignore_redirection` would have been honoured for a move that does not
    // carry it.
    let aim = target ? this.redirected(m, target, redirector, info) : null;
    if (!aim || aim.out) aim = foes.find(alive) || null;
    if (this.championsOn && aim && aim === target) {
      const drawn = this.drawnTo(m, aim, info, [foes, allies || []]);
      if (drawn !== aim) {
        events?.push({ s: drawn.s, kind: "drawn", actor: drawn.u, ability: drawn.u.mon.ability, move: info.name, user: m.u, userS: m.s });
        aim = drawn;
      }
    }
    // DRAGON DARTS, and deliberately NOT through `hit.spread`: this move is not a spread move,
    // so it takes neither the 0.75 multiplier a spread move takes nor the Wide Guard that blocks
    // one. A redirected one is not shared out at all: both darts follow the redirect.
    if (this.splitsHits(info) && aim !== redirector) {
      // Decided on the foes that can actually TAKE a dart, not on the ones merely standing. A
      // dart `deal` refuses -- a Fairy type against this Dragon move, a Protect, a Pokemon
      // part-way through Fly -- used to be dropped on the floor, so one immune foe halved the
      // move instead of the other foe taking both darts, which is what the games do.
      const takers = foes.filter((foe) => this.dartLands(m, foe, slot, board, info, pre));
      if (takers.length > 1) {
        for (const foe of takers) {
          const h = this.dart(this.hitOn(m, foe, slot, board, m.helped, pre));
          if (h.priority > 0 && quick & (1 << foe.s)) continue;
          const res = this.deal(m, foe, h, events, false, pre, allies, board);
          if (!res) continue;
          // Owed once for the move, not once per dart -- the same `Math.max` the spread branch
          // above uses, for the same reason.
          selfCost = Math.max(selfCost, this.selfShare(h));
          landed = true;
          const stats = res === "sub" ? [] : this.afterHit(m, foe, info);
          if (stats.length) out.lowered.push({ m: foe, stats });
        }
        this.oweSelf(m, selfCost);
        if (landed) this.applySelfStat(m, info, events);
        if (landed) this.owesRecharge(m, info);
        return out;
      }
      // Exactly one foe can take them, so it takes BOTH -- the single-target path below, aimed
      // at that foe rather than at whoever `pickTarget` named, which may be the Protecting one.
      if (takers.length === 1) aim = takers[0];
    }
    if (!aim) return out;
    const h = this.hitOn(m, aim, slot, board, m.helped, pre);
    if (h.priority > 0 && quick & (1 << aim.s)) {
      events?.push({ s: m.s, kind: "blocked", actor: m.u, target: aim.u, move: info.name, by: "Quick Guard" });
      return out;
    }
    const shield = this.priorityShield(m, aim, foes, h.priority);
    if (shield) {
      events?.push({ s: m.s, kind: "blocked", actor: m.u, target: aim.u, move: info.name, by: shield });
      return out;
    }
    const res = this.deal(m, aim, h, events, false, pre, allies, board);
    if (res) {
      this.oweSelf(m, this.selfShare(h));
      const stats = res === "sub" ? [] : this.afterHit(m, aim, info);
      if (stats.length) out.lowered.push({ m: aim, stats });
      this.applySelfStat(m, info, events);
      this.owesRecharge(m, info);
    }
    return out;
  }

  /**
   * HYPER BEAM AND ITS KIND (CHAMPIONS_RULES, `RECHARGE_MOVES`): a move that LANDED -- on the
   * Pokemon, on its Substitute, or for a knockout -- costs its user the next turn. Called only
   * from the three places an attack is known to have landed; a miss and a Protect reach none.
   */
  owesRecharge(m, info) {
    if (this.championsOn && info && RECHARGE_MOVES.has(info.key) && alive(m)) m.mustRecharge = RECHARGE_TICKS;
  }

  /** The end of a turn: what this turn's own moves cost their user (`oweSelf`), then a burn
   *  takes 1/16 of its HP. */
  endOfTurn(active, events, board = null) {
    if (board) this.currentBoard = board;
    this.leechSeed(active);
    for (const side of active) {
      for (const m of side) {
        // An empty slot is a null here, so the owed cost is read after that check and not before.
        if (!m) continue;
        const owed = m.selfOwed || 0;
        if (owed) {
          m.selfOwed = 0;
          if (alive(m)) {
            m.hp -= owed;
            if (m.hp <= 1e-9) {
              m.hp = 0;
              m.out = true;
              events?.push({ s: m.s, kind: "recoil", actor: m.u });
            } else this.berryOwed(m, active[1 - m.s]);
          }
        }
        // Residuals and the answers to contact moves, settled together and only now: poison and
        // the weather chip take HP, Leftovers and a drain give it back. Both sides are walked the
        // same way by the loop above, which is what keeps the turn even.
        if (this.effectsOn && alive(m)) {
          // Leftovers and Black Sludge give a sixteenth back; Grassy Terrain gives a sixteenth to
          // everything standing on the ground; sand and hail take a sixteenth from everything not
          // built for them. These are the four the comments promised and nothing delivered.
          if (m.k.leftovers) { m.resid -= 1 / 16; this.chargeWhy(m, "leftovers", -1 / 16); }
          // V580. BLACK SLUDGE, both halves. The chip is residual damage, so V579's Magic
          // Guard stands in front of it exactly as it does for the burn and the sandstorm;
          // the MEND is not damage and is not gated, the same way Poison Heal is not.
          if (m.k.sludgeHeals) {
            m.resid -= BLACK_SLUDGE_HEAL;
            this.chargeWhy(m, "sludgeheal", -BLACK_SLUDGE_HEAL);
          }
          if (m.k.sludgeHurts && !m.k.magicGuard) {
            m.resid += BLACK_SLUDGE_HURT;
            this.chargeWhy(m, "blacksludge", BLACK_SLUDGE_HURT);
          }
          // AQUA RING, beside Leftovers and settled the same way.
          if (this.abilityOpsOn && m.aquaRing) { m.resid -= 1 / 16; this.chargeWhy(m, "aquaring", -1 / 16); }
          if (board && board.t === GRASSY && this.grounded(m)) {
            m.resid -= 1 / 16;
            this.chargeWhy(m, "grassy", -1 / 16);
          }
          // ...AND NOT A MAGIC GUARD HOLDER (V579): the sandstorm is not an attack. Its own
          // immunity list (`chippedBy`) is built from TYPES and the weather Abilities, so the
          // question has to be asked here as well.
          if (board && m.k.chippedBy && board.w === m.k.chippedBy && !m.k.magicGuard) {
            m.resid += 1 / 16;
            // NAMED BY THE WEATHER, not by the word "weather": the sandstorm and the hail say
            // different things, and `WEATHERS` is the one list both ends of this already read.
            this.chargeWhy(m, WEATHERS[board.w] || "weather", 1 / 16);
          }
          const st = m.st;
          // Poison takes an eighth; a bad poison grows by a sixteenth every turn it has been on,
          // which is what makes it worth more than plain poison on a long game. A burn takes a
          // sixteenth. All of them in proportion to how likely the condition is.
          //
          // NOT A CONDITION THE BOARD ARRIVED WITH (`baked`): the board's own path already
          // charges for those -- `Solver.residual` the poison and the bad poison, the burn line
          // at the foot of this method the burn -- and charging here as well took an eighth a
          // turn off a burned Pokemon and a quarter off a poisoned one.
          const own = (slot) => (this.baked(m, slot) ? 0 : Number(st[slot]) || 0);
          m.toxTurns = own("tox") > 0 ? (m.toxTurns || 0) + 1 : m.toxTurns;
          // POISON HEAL IS FED BY IT (V578), so the two poison terms become a GAIN of an eighth
          // -- flat, whatever the bad-poison counter says, which is the game's rule and the same
          // number the Companion's `_end_turn` pays (`+12.5`). Scaled by the share because a
          // condition here is a probability, exactly as `applyStatus` spends a cure berry in
          // proportion. Without this the Ability was modelled NOWHERE on the site, so V577's
          // Toxic Orb took 43.75% of a Breloom's bar by turn four and handed it nothing.
          const fedByPoison = poisonFeeds(m.u?.mon?.ability, this.statusProfitOn);
          // MAGIC GUARD TAKES NONE OF THE THREE (V579) -- and still HEALS if it is a Poison Heal
          // holder, because that is a gain and not damage. The condition itself is untouched:
          // the Ability stops what a status costs, not the status.
          const guarded = Boolean(m.k.magicGuard);
          const psnChip = fedByPoison || guarded ? 0 : (1 / 8) * own("psn");
          const toxChip = fedByPoison || guarded ? 0 : (1 / 16) * own("tox") * Math.min(15, m.toxTurns);
          const burnChip = guarded ? 0 : (1 / 16) * own("brn");
          const healed = fedByPoison ? POISON_HEAL_SHARE * (own("psn") + own("tox")) : 0;
          const chip = psnChip + toxChip + burnChip - healed;
          this.chargeWhy(m, "psn", psnChip);
          this.chargeWhy(m, "tox", toxChip);
          // Negative, which is this channel's own sign for a gain ("positive took health,
          // negative gave it back" -- `play-game.js`'s `whyOf`).
          this.chargeWhy(m, "poisonheal", -healed);
          this.chargeWhy(m, "burn", burnChip);
          const owed = (m.resid || 0) + chip;
          m.resid = 0;
          // Sleep wears off -- one to three turns, so about half of it goes each turn -- and a
          // freeze thaws a fifth of the way. Neither is cleared outright: the share that has
          // woken up is simply no longer asleep.
          // Confusion runs one to four turns, so rather more than half of it is still there
          // after one -- 0.6 against sleep's 0.5, which is one to three.
          st.cnf *= 0.6;
          if (st.cnf < 1e-6) st.cnf = 0;
          // AND NEITHER DECAY TOUCHES A BOARD CONDITION. A board sleep is counted in TURNS
          // (`m.idle`) and a board freeze thaws one turn in five (`Solver.thaw`); decaying the
          // slot underneath them left a Pokemon half asleep -- which `statusFree` then read as a
          // half-free slot, so the next Thunder Wave landed on it.
          if (!this.baked(m, "slp")) {
            st.slp *= 0.5;
            if (st.slp < 1e-6) st.slp = 0;
          }
          if (!this.baked(m, "frz")) {
            st.frz *= 0.8;
            if (st.frz < 1e-6) st.frz = 0;
          }
          if (owed > 0) {
            m.hp -= owed;
            if (m.hp <= 1e-9) {
              m.hp = 0;
              m.out = true;
              events?.push({ s: m.s, kind: "residual", actor: m.u });
            } else this.berryOwed(m, active[1 - m.s]);
          } else if (owed < 0) {
            m.hp = Math.min(1, m.hp - owed);
          }
        }
        this.moodyStages(m);
        // THE BURN THE BOARD ARRIVED WITH, which is what `m.burn` means: `Solver.buildState`
        // sets it and `Solver.residual`'s own note points here for it ("Burn is paid by
        // `TournamentTest.endOfTurn`"). The `st` chip above skips exactly this one (`baked`), so
        // between them the sixteenth is taken once; a burn LANDED mid-run has no boolean and is
        // paid there instead.
        if (alive(m) && m.burn && !m.k.magicGuard) {
          m.hp -= 1 / 16;
          this.chargeWhy(m, "burn", 1 / 16);
          if (m.hp <= 1e-9) {
            m.hp = 0;
            m.out = true;
            events?.push({ s: m.s, kind: "burnout", actor: m.u });
          } else this.berryOwed(m, active[1 - m.s]);
        }
        // THE ORB STATUSES ITS OWN HOLDER (V577), and LAST: in the game a Toxic Orb badly
        // poisons its holder at the END of the turn it is first held, so the turn it lands on is
        // free and the first chip is paid at the end of the next one. Every charger above has
        // already run, so a burn this pins cannot be taken on its own landing turn -- placement
        // alone does it, and no flag is needed for the burn.
        //
        // The POISON needs telling, because the Solver took half of the residual: `endOfTurn`
        // pays the burn (just above) while `Solver.residual` pays `m.psn` and `m.tox`, and that
        // runs LATER in the same turn, from `tickBoard`. `orbFresh` is how it knows to let the
        // landing turn go -- one flag, set here and consumed there.
        this.inflictItemStatus(m);
        // AND HANDED OVER, last, as `paid`. Everything charged since the previous end of turn
        // (`chargeWhy`), which is the same window the two numbers spent above cover. Replaced
        // rather than appended, so a Pokemon that paid nothing this turn is not still carrying
        // last turn's reasons; `null` when there is nothing to say, which is what a reader
        // tells "no reasons recorded" from "this engine is not recording them" by.
        if (this.explainResiduals) {
          m.paid = m.why && m.why.length ? m.why : null;
          m.why = null;
        }
      }
    }
    if (this.championsOn) this.drowsyAndPerish(active, events, board);
  }

  /**
   * YAWN AND PERISH SONG at the end of the turn (CHAMPIONS_RULES), after the conditions' chip
   * and in the game's order: every Yawn first, then every perish count, each in Speed order --
   * the fastest first, the slowest first under Trick Room. The order is the result when both
   * sides' last Pokemon reach 0 together: the one that faints last wins (`PlayGame.over`).
   *
   * A drowsy Pokemon falls asleep if it still can -- a condition since, or an Electric or Misty
   * Terrain under it, and it stays awake (`applyStatus` refuses both); a played game rolls the
   * sleep's length there. A perish count is told each turn, and at 0 its Pokemon faints.
   */
  drowsyAndPerish(active, events, board) {
    const standing = [];
    for (const row of active || []) for (const m of row || []) if (m && alive(m)) standing.push(m);
    if (!standing.some((m) => m.drowsy > 0 || m.perish > 0)) return;
    const field = board || this.currentBoard;
    const pace = (m) => (field ? this.speed(m, field) : 0);
    standing.sort((a, b) => (field?.tr > 0 ? pace(a) - pace(b) : pace(b) - pace(a)) || byIdentity(a.u, b.u));
    for (const m of standing) {
      if (!(m.drowsy > 0) || !alive(m)) continue;
      m.drowsy -= 1;
      if (m.drowsy > 0) continue;
      m.drowsy = 0;
      this.applyStatus(m, "sleep", 1);
    }
    for (const m of standing) {
      if (!(m.perish > 0) || !alive(m)) continue;
      m.perish -= 1;
      events?.push({ s: m.s, kind: "perish", actor: m.u, value: m.perish });
      if (m.perish > 0) continue;
      m.hp = 0;
      m.out = true;
    }
  }

  /**
   * Empty slots take the next Pokémon from the back, which then enters (Intimidate, weather, terrain).
   *
   * Seat rule 1: everyone replaced this turn is on the field before ANY of them triggers, and they
   * trigger in the Speed order they come in at, as on turn 1. Under version 0 each side was filled
   * in turn, so side 1's replacement walked into side 0's -- its Intimidate lowered the Attack of
   * a Pokémon that had already come in -- while side 0's replacement met an empty slot. In a mirror
   * that alone cost side 0 an Attack stage on every simultaneous replacement (measured: team11's
   * bring [1,2,3,4] came out at 44.21 instead of 50.00), and it put the weather of whichever side
   * refilled second on the board whatever the Speed.
   */
  /**
   * `skipSpent` makes the pick below step over anyone already knocked out or already standing,
   * instead of handing them out. OFF by default, and every caller inside this class leaves it
   * off: `refill` takes whatever is next off the bench without asking, `enter` then fires that
   * Pokemon's entry Ability, and so the bodies walked onto the field one a turn, each setting its
   * weather and its Intimidate. That is a real defect of the Tournament Test, but its numbers are
   * published and compared against the Companion -- measured on one board, fixing it moved the
   * value from 32.04 to 29.93 and changed which Pokemon the top line aimed at -- so it is fixed
   * for the Solver and the played game and left exactly as recorded here.
   *
   * The Solver used to get that by handing over a COPY of its side lists with the fainted and the
   * standing filtered out (`benchFor`). A copy cannot work, because this method both reads the
   * list and writes to it:
   *
   *   * the bail-out and pivot SWAP below wrote into the copy, which was thrown away, while the
   *     `ix` it writes went onto the rows and survived -- so `state.sides` kept its old order
   *     while the rows carried swapped indices, and `ix`, which every reader takes to mean "where
   *     this Pokemon sits in its side's list", was wrong from then on;
   *   * and the copy was taken BEFORE that swap, so a Pokemon the swap had just brought onto the
   *     field was still listed as available and was handed out a second time. Measured: Rillaboom
   *     standing in both of one side's seats at once.
   *
   * So the live list is passed, and the filtering happens at the moment of the pick instead.
   * Over 120 games this took 291 turns with a broken `ix`, 74 turns that left a seat empty with a
   * healthy Pokemon on the bench, 39 turns whose log said a Pokemon had gone back and then showed
   * it taking a hit, and 4 boards with one Pokemon in two seats, down to none.
   *
   * `events` is optional for the same reason it is everywhere else in here: the search runs
   * millions of these turns and wants none of it. With an array to hand, a bail-out says so, which
   * is how the stream can put the step at the end of the turn, where it actually happened.
   */
  refill(active, sides, next, board, { events = null, skipSpent = false } = {}) {
    if (board) this.currentBoard = board;
    const arriving = [];
    // A Dondozo that fell lets its Tatsugiri out before anybody replaces it, so a replacement
    // Dondozo arriving now is a NEW pairing that `enter` forms (TOURNAMENT_COMMANDER).
    this.commanderRelease(active, events);
    // EMERGENCY EXIT, before the fainted are replaced (TOURNAMENT_BAIL). The swap is the one
    // `applySwitches` makes -- the leaver goes to the BENCH and keeps its HP, so it can come
    // back -- rather than `refill`'s own replacement, which only ever advances `next[s]` and
    // loses the Pokemon for good. A fainted holder is not bailing anywhere, and one with
    // nothing left on the bench stays where it is.
    // ...and a PIVOT move's user leaves through the very same loop (TOURNAMENT_PIVOT), so a
    // bail-out and a U-turn cannot fight over one seat. Baton Pass is the one that keeps its
    // stages, which is the only difference between the two.
    if (this.bailOn || this.pivotOn) {
      for (let s = 0; s < 2; s += 1) {
        for (let slot = 0; slot < active[s].length; slot += 1) {
          const out = active[s][slot];
          const bails = Boolean(out && out.bailing && this.bailOn);
          const pivots = Boolean(out && out.pivoting && this.pivotOn);
          if (!out || (!bails && !pivots)) continue;
          const keepsState = pivots && out.pivotKeepsState;
          out.bailing = false;
          out.pivoting = false;
          out.pivotKeepsState = false;
          if (out.out || out.hp <= 0) continue;
          let into = null;
          for (let j = next[s]; j < sides[s].length; j += 1) {
            const bench = sides[s][j];
            if (bench && !bench.out && bench.hp > 0 && !active[s].includes(bench)) { into = bench; break; }
          }
          if (!into) continue;
          this.swapOff(out, into, s, slot, active, sides, events, bails, keepsState);
          // It arrives with the rest, so seat rule 1 still holds: everyone replaced this turn
          // is on the field before ANY of them triggers.
          arriving.push(into);
        }
      }
    }
    for (let s = 0; s < 2; s += 1) {
      for (let slot = 0; slot < active[s].length; slot += 1) {
        const m = active[s][slot];
        if (m) {
          m.flinch = false;
          // Read before `guard` is cleared: this is what the next turn's Protect is refused for
          // (TOURNAMENT_GUARD). `refill` runs at the end of every turn, so it is exactly "last turn".
          m.guardedLast = m.guard;
          // How many protecting moves in a row it has used, ending with this turn's: the next
          // Protect works one time in 3 ** guardChain (CHAMPIONS_RULES). A turn spent on
          // anything else, or a Protect that failed, ends the run.
          m.guardChain = m.stalled ? (m.guardChain || 0) + 1 : 0;
          m.stalled = false;
          // Ally Switch's run, the same way and apart from Protect's (CHAMPIONS_RULES).
          m.allySwitchChain = m.allySwitched ? (m.allySwitchChain || 0) + 1 : 0;
          m.allySwitched = false;
          m.guard = false;
          m.helped = false;
          // A Taunt counts down a turn at a time (CHAMPIONS_RULES); without the rule it is over.
          if (this.championsOn && m.tauntTurns > 0) {
            m.tauntTurns -= 1;
            m.taunted = m.tauntTurns > 0;
          } else m.taunted = false;
          // A recharge and a Throat Chop count down at the end of each turn (CHAMPIONS_RULES):
          // two ticks each, so each covers the turn it began on and the one after.
          if (this.championsOn && m.mustRecharge > 0) m.mustRecharge -= 1;
          if (this.championsOn && m.throatChop > 0) m.throatChop -= 1;
          m.guardKind = "";
          // AN ENCORE counts down the same way, and ends early once the move it repeats is out
          // of PP; the game says when it ends (CHAMPIONS_RULES).
          if (this.championsOn && m.encoreTurns > 0) {
            const held = m.u.moves.findIndex((info) => info?.name === m.encoreMove);
            m.encoreTurns = held >= 0 && this.hasPp(m, held) ? m.encoreTurns - 1 : 0;
            if (m.encoreTurns <= 0) {
              m.encoreTurns = 0;
              m.encoreMove = "";
              if (alive(m)) events?.push({ s, kind: "encoreend", actor: m.u });
            }
          }
          m.acted = 0;
          // Per-TURN only. A flinch is spent on the turn it was caused and the damage a
          // retaliation move answers is this turn's; poison and paralysis are conditions and stay.
          m.outScale = 1;
          m.flinchP = 0;
          m.took = 0;
          if (!m.out) continue;
          // It is leaving the field, so whatever it was charging is abandoned -- and it must not
          // come back still locked to that move, nor to that target, nor still counted as away.
          m.charging = "";
          m.chargeSlot = -1;
          m.chargeTarget = -1;
          m.hidden = false;
          // A fallen Tatsugiri is not commanding anything (TOURNAMENT_COMMANDER).
          m.commanding = false;
          m.entryFired = false;
          // And the Electric Boost goes with it: it is a volatile, and a Pokemon that leaves the
          // field loses its volatiles. The Companion does NOT clear it here -- `_switch` zeroes
          // thirteen other volatiles and not this one -- so this is the website being right and
          // the Companion being wrong; `mcts/engine.py` is corrected in the same change rather
          // than this line being left faithful to a defect.
          m.charged = false;
        }
        let incoming = null;
        while (next[s] < sides[s].length) {
          const candidate = sides[s][next[s]];
          next[s] += 1;
          // `skipSpent` off is the recorded behaviour: take it whatever state it is in.
          if (!skipSpent || (candidate && !candidate.out && candidate.hp > 0 && !active[s].includes(candidate))) {
            incoming = candidate;
            break;
          }
        }
        // LAST RESORT, and only reachable where the loop above comes back empty while somebody is
        // plainly still available. `next[s]` is a watermark -- it counts replacements rather than
        // naming them -- and it walks forward over a list that a switch or a bail-out reorders
        // underneath it, so it can run off the end with a healthy Pokemon still on the bench. The
        // seat then stays empty for the rest of the game: measured, Archaludon went down and
        // Salamence, alive on the bench, was never sent out. Under `skipSpent` the swap now keeps
        // the leaver behind the watermark and this should never fire -- it is here because a seat
        // left empty is a game that cannot be finished, which is the worst way to be wrong.
        if (!incoming && skipSpent) {
          incoming = sides[s].find((b) => b && !b.out && b.hp > 0 && !active[s].includes(b)) || null;
        }
        active[s][slot] = incoming;
        if (!incoming) continue;
        if (this.seatRule >= 1) arriving.push(incoming);
        else this.enter(incoming, active, board, null);
      }
    }
    arriving.sort((a, b) => this.entrySpeedOf(b.u) - this.entrySpeedOf(a.u) || byIdentity(a.u, b.u));
    for (const m of arriving) this.enter(m, active, board, null);
  }

  /** An empty field: no weather, no terrain, nobody's Tailwind, no Trick Room. Under field rule 0 it
   *  starts on the shared settings' weather and terrain instead (TOURNAMENT_FIELD). */
  freshBoard() {
    // `wt`/`tt` start at 0, which means NO TIMER: a field pinned in the Rules panel must not
    // rain itself off after five turns (TOURNAMENT_FIELD_TURNS).
    return { w: this.fixedWeather, t: this.fixedTerrain, tw: [0, 0], tr: 0, trBy: -1, wide: 0, quick: 0, wt: 0, tt: 0, hz: [0, 0], sc: [0, 0] };
  }

  /**
   * What the field already holds, paid by whoever has just walked into it (TOURNAMENT_HAZARDS).
   *
   * Called from `enter`, which is the one door onto the field: a lead, a chosen switch and a
   * replacement after a knockout all come through it.
   *
   * Heavy-Duty Boots steps over all four. Magic Guard pays no DAMAGE but is still poisoned and
   * still caught by the web, because neither of those is damage. Spikes, Toxic Spikes and
   * Sticky Web reach the ground only; Stealth Rock reaches everyone and is priced against the
   * Rock type chart, exactly as `engine.js hazardAdjustedHp` prices it for a described board.
   */
  takeHazards(m, board, events) {
    if (!this.hazardsOn || !board || !alive(m)) return;
    const packed = board.hz?.[m.s] || 0;
    if (!packed) return;
    if (compact(m.u.mon?.item || "") === "heavydutyboots") return;
    const grounded = this.grounded(m);
    const magicGuard = Boolean(m.k.magicGuard);

    const rocks = hazardLayers(packed, "stealth_rock");
    if (rocks && !magicGuard) {
      const multiplier = this.ev.engine.typeMultiplier("Rock", m.k.types || []);
      const share = STEALTH_ROCK_SHARE * (Number(multiplier) || 1);
      if (share > 0) this.hazardDamage(m, share, events, "stealth rock");
    }
    if (grounded) {
      const spikes = hazardLayers(packed, "spikes");
      if (spikes && !magicGuard) this.hazardDamage(m, SPIKE_SHARE[spikes] || 0, events, "spikes");
      const toxic = hazardLayers(packed, "toxic_spikes");
      if (toxic) {
        // A grounded POISON type soaks them up instead of being poisoned by them.
        if ((m.k.types || []).includes("Poison")) {
          board.hz[m.s] = setHazardLayers(board.hz[m.s], "toxic_spikes", 0);
        } else {
          this.applyStatus(m, toxic >= 2 ? "toxic" : "poison", 1);
        }
      }
      if (hazardLayers(packed, "sticky_web")) this.shiftStages(m, ["speed"], -1);
    }
  }

  /** One share of a Pokemon's maximum, taken on the way in. */
  hazardDamage(m, share, events, what) {
    if (!(share > 0) || !alive(m)) return;
    // MAGIC GUARD WALKS THROUGH THEM (V579). `builder/engine.js` has had this right all along
    // (`if (hazards && ability === "magic guard")`); the turn engine never asked.
    if (m.k?.magicGuard) return;
    m.hp -= share;
    // A REPLACEMENT WALKING INTO A HAZARD. `refill` is also the moment the page settles the
    // turn's health, so this lands in the same end-of-turn pass as a burn and used to come out
    // of it as the bare "was worn down" -- the hazard it stepped on is on the board, but the
    // old reconstruction only ever asked about weather, terrain and status.
    this.chargeWhy(m, String(what || "hazard"), share);
    if (m.hp <= 1e-9) {
      m.hp = 0;
      m.out = true;
      events?.push({ s: m.s, kind: "hazardko", actor: m.u, value: what });
      return;
    }
    events?.push({ s: m.s, kind: "hazard", actor: m.u, value: what });
  }

  /** How long a field this unit sets lasts: five turns, or eight with the right item. */
  fieldLength(unit, weather) {
    if (!this.fieldTurnsOn) return 0;
    const item = compact(unit?.mon?.item || unit?.item || "");
    if (weather) return WEATHER_ROCKS[item] === weather ? FIELD_TURNS_EXTENDED : FIELD_TURNS_PLAIN;
    return item === TERRAIN_EXTENDER ? FIELD_TURNS_EXTENDED : FIELD_TURNS_PLAIN;
  }

  /**
   * One turn off the weather and the terrain, and blow out whichever has run its course.
   *
   * Called from `Solver.tickBoard` (every searched and every played turn) and from the two
   * long-game loops below. A count of 0 is left alone -- that is a field with no timer.
   */
  tickField(board) {
    if (!this.fieldTurnsOn || !board) return;
    if (board.wt > 0) {
      board.wt -= 1;
      if (board.wt <= 0) { board.w = 0; board.wt = 0; }
    }
    if (board.tt > 0) {
      board.tt -= 1;
      if (board.tt <= 0) { board.t = 0; board.tt = 0; }
    }
    // AND THE SCREENS, each side's three counted down together. A screen that runs out simply
    // stops halving: there is no state left over, so the slot going to zero is the whole of it.
    if (board.sc) {
      for (let side = 0; side < 2; side += 1) {
        let packed = Number(board.sc[side]) || 0;
        if (!packed) continue;
        for (const kind of SCREEN_KINDS) {
          const left = screenTurns(packed, kind);
          if (left > 0) packed = setScreenTurns(packed, kind, left - 1);
        }
        board.sc[side] = packed;
      }
    }
  }

  /**
   * The count Tailwind and Trick Room go up with.
   *
   * Without the Champions rule: the turns that remain AFTER the one they are set on, which is
   * right only where that turn is not ticked -- the Tournament Test's turn one. Every other turn
   * IS ticked, here and in `Solver.tickBoard`, so a Tailwind set there lasted three turns
   * counting its own and a Trick Room four (champions-rules.js). With the rule: the game's own
   * four and five, counting the turn they go up on, and `play` ticks turn one like every other.
   */
  tailwindSet() {
    return this.championsOn ? TAILWIND_SET : TAILWIND_TURNS;
  }

  trickRoomSet() {
    return this.championsOn ? TRICK_ROOM_SET : TRICK_ROOM_TURNS;
  }

  /** How many turns of the scoring game are PLANNED rather than attack-only (TOURNAMENT_DEPTH):
   *  four under version 2, two under version 1. One number, read by every caller that builds a
   *  `deep` argument (`playDeep` for the search, `playTeam` for the recorded game), because the
   *  recorded game must be the very game the score came from -- a recorded game one turn shallower
   *  than the searched one would tell a story that does not add up to the number beside it. */
  plannedTurns() {
    return this.depthRule >= 2 ? 4 : 2;
  }

  /**
   * The scoring game, searched (TOURNAMENT_DEPTH).
   *
   * Both sides pick a turn-1 stance and the game is played once for every pair, `plannedTurns()` deep
   * (four turns under version 2, two under version 1), so one matchup is played STANCES.length squared
   * times instead of once. Nine playouts, whatever the depth: the stances are a turn-1 choice, so
   * deepening the game lengthens each playout and does not add any. Each side then takes
   * its best path by the same rule `chooseBrings` uses for the bring, and INDEPENDENTLY of the
   * other: ours is the stance whose worst case against their three is highest, theirs is the stance
   * whose best case for us is lowest (each ties to the better average, then the lower stance). They
   * choose blind, exactly as they bring blind -- read as a reply to ours the search would be
   * one-sided and a team would stop scoring 50 against itself. A side is therefore never credited
   * for a line the other side can simply refuse, which is what an unanswerable turn 1 was worth
   * under version 0.
   *
   * @returns {{value:number, mean:number, a:number, b:number, grid:number[][]}} the chosen pair
   */
  playDeep(ours, theirs) {
    const grid = STANCES.map((a) => STANCES.map((b) => this.play(ours, theirs, null, false, { stances: [a, b], plannedTurns: this.plannedTurns() }).value));
    const count = Math.max(1, grid[0]?.length || 0);
    // Ours: the stance whose WORST case is highest (ties to the better average, then the lower
    // stance) -- `chooseBrings`'s own rule, on the same grid shape.
    let best = { value: -1, mean: -1, a: 0 };
    for (let a = 0; a < grid.length; a += 1) {
      let low = 101;
      let sum = 0;
      for (let b = 0; b < count; b += 1) {
        const value = grid[a][b];
        sum += value;
        if (value < low) low = value;
      }
      const mean = sum / count;
      if (low > best.value + 1e-9 || (Math.abs(low - best.value) <= 1e-9 && (mean > best.mean + 1e-9 || (Math.abs(mean - best.mean) <= 1e-9 && a < best.a)))) {
        best = { value: low, mean, a };
      }
    }
    // Theirs, computed the same way from their own side of the grid and NOT as an answer to ours:
    // both sides choose blind, which is what keeps the test even. A stance pair read as a reply
    // would make the search one-sided, and then a team would stop scoring 50 against itself.
    let theirBest = { value: 101, mean: 101, b: 0 };
    for (let b = 0; b < count; b += 1) {
      let top = -1;
      let sum = 0;
      for (let a = 0; a < grid.length; a += 1) {
        const value = grid[a][b];
        sum += value;
        if (value > top) top = value;
      }
      const mean = sum / Math.max(1, grid.length);
      if (top < theirBest.value - 1e-9 || (Math.abs(top - theirBest.value) <= 1e-9 && (mean < theirBest.mean - 1e-9 || (Math.abs(mean - theirBest.mean) <= 1e-9 && b < theirBest.b)))) {
        theirBest = { value: top, mean, b };
      }
    }
    return { value: grid[best.a][theirBest.b], mean: best.mean, a: best.a, b: theirBest.b, grid };
  }

  /**
   * One game between two brings.
   * @param {object} ours    a plan from plansFor (our side)
   * @param {object} theirs  a plan from plansFor (their side)
   * @param {Map|null} memo  turn-1 outcomes by leads, for games of the same tournament team
   * @param {boolean} record return what happened on turn 1 and after it
   */
  play(ours, theirs, memo = null, record = false, deep = null) {
    const sides = [
      ours.members.map((u, i) => this.fresh(u, 0, i < ours.leads)),
      theirs.members.map((u, i) => this.fresh(u, 1, i < theirs.leads)),
    ];
    const active = [sides[0].slice(0, ours.leads), sides[1].slice(0, theirs.leads)];
    const next = [ours.leads, theirs.leads];
    const slower = [ours.mean < theirs.mean, theirs.mean < ours.mean];
    let board = this.freshBoard();
    const events = record ? [] : null;
    const memoKey = memo && !record && !deep ? `${ours.leadKey}|${theirs.leadKey}|${slower[0] ? 1 : slower[1] ? 2 : 0}` : "";
    const saved = memoKey ? memo.get(memoKey) : undefined;
    if (saved) {
      board = { ...saved.board, tw: [...saved.board.tw], hz: [...(saved.board.hz || [0, 0])], sc: [...(saved.board.sc || [0, 0])] };
      for (let s = 0; s < 2; s += 1) saved.leads[s].forEach((state, i) => Object.assign(active[s][i], state));
    } else {
      this.turnOne(active, board, slower, events, deep ? deep.stances : null);
      if (memoKey) {
        const keep = (m) => ({ hp: m.hp, spe: m.spe, atk: m.atk, spa: m.spa, sash: m.sash, berry: m.berry, oran: m.oran, cure: m.cure, out: m.out, kos: m.kos, flinch: m.flinch, guard: m.guard, intimidated: m.intimidated, idle: m.idle, sleep: m.sleep, burn: m.burn, busted: m.busted });
        memo.set(memoKey, { board: { ...board, tw: [...board.tw], hz: [...(board.hz || [0, 0])], sc: [...(board.sc || [0, 0])] }, leads: [active[0].map(keep), active[1].map(keep)] });
      }
    }
    const hpAfterTurnOne = record ? sides.map((list) => list.map((m) => Math.round(m.hp * 100))) : null;
    // UNDER THE CHAMPIONS RULE TURN ONE IS COUNTED LIKE EVERY OTHER: the conditions go up with
    // the game's own counts (`tailwindSet`), which include the turn they are set on, so leaving
    // this turn unticked would make them a turn too long instead of a turn too short.
    if (this.championsOn) {
      if (board.tw[0]) board.tw[0] -= 1;
      if (board.tw[1]) board.tw[1] -= 1;
      if (board.tr) board.tr -= 1;
      this.tickField(board);
    }
    this.refill(active, sides, next, board);
    const boardAfterTurnOne = record ? { ...board, tw: [...board.tw], hz: [...(board.hz || [0, 0])], sc: [...(board.sc || [0, 0])] } : null;
    const after = record ? this.afterTurnOne(active, board, hpAfterTurnOne, sides) : null;

    let turn = 2;
    // The PLANNED turns after turn 1 (TOURNAMENT_DEPTH: two of them under version 1, four under
    // version 2). Each one's bookkeeping is the attack-only loop's own: actions, endOfTurn (inside
    // plannedTurn), then the condition counters, then the refill. Turn 1 deliberately does not tick
    // the counters, which is what makes a Trick Room set on turn 1 last its five turns; every turn
    // after it does, planned or not. The loop leaves `turn` at plannedTurns + 1, so the attack-only
    // loop below finishes the same turn budget (TURN_CAP) it always did -- a deeper plan does not buy
    // a longer game, it only replaces attack-only turns with planned ones.
    const plannedTurns = deep ? Math.max(0, Math.trunc(Number(deep.plannedTurns) || 0)) : 0;
    for (; turn <= plannedTurns; turn += 1) {
      if (!active[0].some(alive) || !active[1].some(alive)) break;
      this.plannedTurn(active, board, slower, turn, events, null);
      if (board.tw[0]) board.tw[0] -= 1;
      if (board.tw[1]) board.tw[1] -= 1;
      if (board.tr) board.tr -= 1;
      this.tickField(board);
      this.refill(active, sides, next, board);
    }
    const actions = [];
    for (; turn <= this.turnCap; turn += 1) {
      if (!active[0].some(alive) || !active[1].some(alive)) break;
      actions.length = 0;
      let asleep = 0;
      for (let s = 0; s < 2; s += 1) {
        for (const m of active[s]) {
          if (!alive(m)) continue;
          // Inside Dondozo's mouth it picks nothing (TOURNAMENT_COMMANDER).
          if (m.commanding && this.commanderOn) continue;
          if (m.idle > 0) {
            m.idle -= 1;
            asleep += 1;
            continue;
          }
          const pick = this.pickTarget(m, active[1 - s], board, active[s]);
          if (pick) actions.push({ m, s, target: pick.foe, hit: pick.hit, pr: pick.hit.priority, sp: this.speed(m, board) });
        }
      }
      if (!actions.length && !asleep) {
        turn = this.turnCap + 1;
        break;
      }
      orderActions(actions, board.tr > 0, turn, this.seatRule);
      const runs = this.seatRule >= 1 ? tieRuns(actions) : null;
      for (let i = 0; i < actions.length; i += 1) {
        const a = actions[i];
        if (runs && runs[i] === i) freezeRun(actions, runs, i, this.championsOn);
        const pre = a.pre || a.m;
        if (pre.out) continue;
        // The same two lines `plannedTurn` has (TOURNAMENT_COMMANDER).
        if (this.commanderOn) {
          this.commanderRelease(active, null);
          if (a.m.commanding) continue;
        }
        // From turn 5 the game is attacks only, and this loop never set the action scale -- so
        // sleep, freeze and paralysis cost nothing for the whole back half of the game. The
        // planned turns set it at the top of each action; this is the same line.
        a.m.outScale = this.effectsOn ? this.actionScale(pre) : 1;
        // ...and the same roll for the back half of the game (TOURNAMENT_ACTION_ROLL).
        if (this.effectsOn && this.actionRollOn) {
          const lost = this.actionLost(pre);
          if (lost !== null) {
            if (lost) { a.m.outScale = 0; continue; }
            a.m.outScale = 1;
          }
        }
        // The second, attack-only loop runs turns 5..cap and never enters `plannedTurn`, so a
        // charge move would otherwise fire on the spot for the whole back half of a game.
        if (this.chargeOn && a.hit && a.hit.slot >= 0
          && this.chargeStep(a.m, pre, a.hit.slot, board, null, a.s)) continue;
        this.attack(a.m, a.target, a.hit, active[1 - a.s], active[a.s], board, null, null, pre);
      }
      this.endOfTurn(active, null, board);
      if (board.tw[0]) board.tw[0] -= 1;
      if (board.tw[1]) board.tw[1] -= 1;
      if (board.tr) board.tr -= 1;
      this.tickField(board);
      this.refill(active, sides, next, board);
    }
    let left0 = 0;
    let left1 = 0;
    for (const m of sides[0]) left0 += m.hp;
    for (const m of sides[1]) left1 += m.hp;
    const value = Math.max(0, Math.min(100, 50 + 50 * (left0 / sides[0].length - left1 / sides[1].length)));
    if (!record) return { value };
    const fainted = (list) => list.filter((m) => m.out).length;
    return {
      value,
      events,
      after,
      board: boardAfterTurnOne,
      result: { kos: [fainted(sides[1]), fainted(sides[0])], turns: Math.min(turn, this.turnCap + 1) - 1 },
      mons: sides.map((list) => list.map((m) => ({ kos: m.kos, out: m.out, lead: m.lead }))),
    };
  }

  /** The board turn 1 left, from our side: who moves first on turn 2, Tailwind, Trick Room, field, HP, who is in. */
  afterTurnOne(active, board, hp, sides) {
    let first = 0;
    let pairs = 0;
    for (const a of active[0]) {
      if (!alive(a)) continue;
      for (const b of active[1]) {
        if (!alive(b)) continue;
        const sa = this.speed(a, board);
        const sb = this.speed(b, board);
        first += sa === sb ? 0.5 : (board.tr > 0 ? sa < sb : sa > sb) ? 1 : 0;
        pairs += 1;
      }
    }
    const share = pairs ? first / pairs : 0.5;
    const state = (m) => {
      if (m.out) return "";
      if (m.sleep && m.idle > 0) return "asleep";
      if (m.idle > 0) return "stuck";
      if (m.burn) return "burned";
      // The condition it is most likely carrying, named only once it is more likely than not --
      // "half poisoned" is not a thing a reader can picture.
      const st = m.st;
      if (!st) return "";
      const worst = [["asleep", st.slp], ["frozen", st.frz], ["badly poisoned", st.tox],
        ["poisoned", st.psn], ["paralysed", st.par], ["burned", st.brn]]
        .reduce((best, row) => (row[1] > best[1] ? row : best), ["", 0]);
      return worst[1] > 0.5 ? worst[0] : "";
    };
    return {
      faster: share > 0.5 ? "you" : share < 0.5 ? "them" : "split",
      tailwind: { you: board.tw[0], them: board.tw[1] },
      trickRoom: board.tr,
      trickRoomBy: board.tr > 0 ? (board.trBy === 0 ? "you" : "them") : "",
      weather: WEATHERS[board.w],
      terrain: TERRAINS[board.t],
      hp: { you: hp[0], them: hp[1] },
      // Who starts turn 2 (indices into the brought lists) and any sleep, Encore or burn.
      field: { you: active[0].filter(alive).map((m) => sides[0].indexOf(m)), them: active[1].filter(alive).map((m) => sides[1].indexOf(m)) },
      status: { you: sides[0].map(state), them: sides[1].map(state) },
    };
  }

  /**
   * The field a 1-on-1 between these two is fought on (TOURNAMENT_TURN_ONE version 2): a fresh
   * board, plus the weather and terrain THESE TWO bring. A duel is averaged over every team the
   * defender appears on (`row.perSlot[slot] / row.count`), so it is only a number about the pair
   * if the field is decided by the pair: a Trick Room or a Tailwind from one chosen game belongs
   * to whoever led there, often neither duellist, and expires after 4 or 5 turns while `duel`
   * counts a race of up to 99 hits.
   *
   * Weather and terrain stay, because for these two they are not borrowed: a duellist's Drought
   * really is the field of this 1 vs 1 -- dropping it would score a Torkoal's Eruption or a
   * Pelipper's Hurricane out of the weather the threat list most needs them priced in. The board is
   * their only source now (TOURNAMENT_FIELD), so a pinned setting cannot stand here either; under
   * field rule 0 `freshBoard` brings the pinned field in and `kit.weather` is "" instead. They are applied in
   * `turnOne`'s own entry order (fastest in first, each setter overwriting), so the SLOWER
   * setter's field stands, exactly as in a real game; on an exact Speed tie the field of the
   * threat stands, because it is applied second here.
   *
   * That last tie is the one thing left in the file that a side decides: it is not part of the
   * battle model (the seat rule covers `turnOne`, `play` and `refill`, and a duel has no sides --
   * `duel` is always called with our unit first), and it reaches only the duel column and the
   * biggest-threats answer, never a score (tests/run-tournament-smoke.mjs proves the headline
   * cannot come from the duels). Deciding it by `byIdentity` too would move published duel
   * numbers for no gain in the test itself.
   */
  duelBoard(o, t) {
    const board = this.freshBoard();
    for (const unit of this.entrySpeedOf(t) > this.entrySpeedOf(o) ? [t, o] : [o, t]) {
      if (unit.kit.weather) board.w = WEATHERS.indexOf(unit.kit.weather);
      if (unit.kit.terrain) board.t = TERRAINS.indexOf(unit.kit.terrain);
    }
    return board;
  }

  /**
   * A 1-on-1 from full HP: hits to KO (lowest and highest roll) both ways, then who moves first.
   * `board` is the board the caller has; version 2 duels on `duelBoard` instead, and version 1
   * and below on the caller's, which is the board the chosen game left after turn 1.
   */
  duel(o, t, given) {
    const board = this.turnOneRule >= 2 ? this.duelBoard(o, t) : given;
    const a = this.strike(o, t, board, 0, 0);
    const b = this.strike(t, o, board, 0, 0);
    let first = 0.5;
    if (a.priority !== b.priority) first = a.priority > b.priority ? 1 : 0;
    else {
      const sa = this.speedOf(o, board.w, board.tw[0] > 0, 0);
      const sb = this.speedOf(t, board.w, board.tw[1] > 0, 0);
      if (sa !== sb) first = (board.tr > 0 ? sa < sb : sa > sb) ? 1 : 0;
    }
    const sashA = o.kit.sash;
    const sashT = t.kit.sash;
    let win = 0;
    for (const ours of [a.hi, a.lo]) {
      let x = hitsFor(ours);
      if (x === 1 && sashT) x = 2;
      for (const theirs of [b.hi, b.lo]) {
        let y = hitsFor(theirs);
        if (y === 1 && sashA) y = 2;
        win += x < y ? 1 : x > y ? 0 : x >= 99 ? 0.5 : first;
      }
    }
    return win / 4;
  }

  /**
   * A full game of just these Pokémon (all leading, no one behind): our line-up against
   * theirs. Both sides come in as plans, so the one Mega each of them commits to is already
   * settled and the cache is keyed by the forms that really play.
   *
   * This is the lead matrix's cell (`refreshMatrix`), and under TOURNAMENT_DEPTH version 2 it is the
   * SAME searched game the headline is scored by. Up to version 1 it was one unsearched game of one
   * planned turn, which made the Matchups card contradict the score beside it. Measured on the bench
   * team of tests/run-tournament-smoke.mjs against 150 teams in Doubles, 2,055 cells: the unsearched
   * cell and the searched game disagree by more than a point on 69.9% of them (72.5% by more than
   * 0.01), worst 76.96 points. The headline is 59.457959 either way -- it never reads a matrix cell --
   * and the run costs no measurable extra time, because `refreshMatrix` runs once every MATRIX_EVERY
   * snapshots and `this.cells` keeps every cell it has played: measured at limit 1000, 73.7 s with a
   * shallow matrix against 73.2 s with a searched one, headline 58.605610 in both (and 24.7 s against
   * 24.2 s at limit 300, headline 57.779901 in both), so the difference is noise in both directions.
   */
  cellValue(ourPlan, theirPlan) {
    const key = `${ourPlan.leadKey}|${theirPlan.leadKey}`;
    let value = this.cells.get(key);
    if (value === undefined) {
      value = this.depthRule >= 2 ? this.playDeep(ourPlan, theirPlan).value : this.play(ourPlan, theirPlan).value;
      this.cells.set(key, value);
    }
    return value;
  }

  // --- the run ---------------------------------------------------------------------------

  /**
   * Plays the tournament teams in order and reports a fresh analysis after every batch.
   * @param {Array<object|null>} sets     our builder slots
   * @param {{limit:number, onSnapshot:(s)=>void, shouldStop:()=>boolean}} options
   */
  async run(sets, { limit = 1000, onSnapshot, shouldStop } = {}) {
    const started = Date.now();
    if (this.nextId > 40000) {
      this.monCache.clear();
      this.ourCache.clear();
      this.resetCaches();
    }
    const ours = [];
    (sets || []).slice(0, 6).forEach((set, slot) => {
      if (!set || !String(set.species || "").trim()) return;
      ours.push({ slot, set, unit: this.ourUnit(set, ours.length) });
    });
    if (!ours.length) throw new Error("Add at least one Pokémon to the team first.");
    const plans = this.plansFor(ours.map((o) => o.unit));
    const teams = this.teams(limit);
    // The line-ups of the lead matrix: every pair of ours in Doubles, every Pokémon in Singles.
    const width = Math.min(this.active, ours.length);
    const lineups = combinations(ours.length, width).map((idx) => ({ idx, plan: this.fixedPlan(idx.map((i) => ours[i].unit)) }));
    const state = {
      ours, plans, lineups,
      duelUnits: this.duelUnits(ours.map((o) => o.unit)),
      bringTotals: plans.map(() => ({ value: 0, picked: 0 })),
      mons: ours.map(() => ({ brought: 0, lead: 0, kos: 0, faints: 0, duel: 0, faced: 0 })),
      species: new Map(),
      pairs: new Map(),
      ourLeads: new Map(),
      archetypes: new Map(),
      turnOne: { games: 0, ourTailwind: 0, theirTailwind: 0, ourTrickRoom: 0, theirTrickRoom: 0, weFakeOut: 0, fakedOut: 0, intimidated: 0, weFirst: 0, koFor: 0, koAgainst: 0 },
      results: [],
      values: new Map(),
      games: 0,
      matrix: null,
      similar: this.similarTeam(ours),
    };
    let stopped = false;
    let batches = 0;
    for (let index = 0; index < teams.length; index += 1) {
      this.playTeam(state, teams[index]);
      const last = index === teams.length - 1;
      if ((index + 1) % BATCH === 0 || last) {
        batches += 1;
        if (batches === 1 || batches % MATRIX_EVERY === 0 || last) this.refreshMatrix(state);
        onSnapshot?.(this.snapshot(state, teams.length, started, false));
        await tick();
        if (shouldStop?.()) {
          stopped = !last;
          break;
        }
      }
    }
    if (state.matrix?.tested !== state.results.length) this.refreshMatrix(state);
    return { ...this.snapshot(state, teams.length, started, true), stopped };
  }

  /** The tournament team closest to ours, with the Stat Points its Natures go with (so it can be loaded). */
  similarTeam(ours) {
    try {
      const entries = ours.map((o) => ({ pokemon: o.set.species, form: o.set.form || o.set.species, item: o.set.item || "", moves: [...(o.set.moves || [])] }));
      const similar = mostSimilarTeam(this.known, entries);
      if (!similar) return null;
      for (const member of similar.members) {
        const spread = this.suggestions.spreadForNature(member.species, member.nature || "");
        member.bonuses = [...(spread?.bonuses || [0, 0, 0, 0, 0, 0])];
      }
      return similar;
    } catch {
      return null;
    }
  }

  /**
   * Both sides' brings, read off the grid of every bring of ours (`c`) against every bring of
   * theirs (`d`): `grid[c][d]` is the value of that one game from our seat.
   *
   * OURS is the bring whose WORST answer is best -- what holds up whatever they bring -- with ties
   * going to the better average over their brings, then to the lower line-up. THEIRS depends on the
   * bring rule (TOURNAMENT_BRING):
   *   version 1  the same rule from their own seat, chosen without seeing ours. From our seat that
   *              is the column whose BEST case for us is worst, ties to their better worst case
   *              (our lower best), then their better average (our lower average), then their own
   *              lower line-up -- their index in their own plan list, which is the same list
   *              whichever seat they sit on, so a seat swap makes the same pick. With the seat rule
   *              making V(ours=c, theirs=d) + V(ours=d, theirs=c) exactly 100, this is their own
   *              maximin, so the two sides' reported scores add up to 100 and a team against itself
   *              reports exactly 50.
   *   version 0  the answer that hurts the bring we chose most, which only a side that could see
   *              our choice would find, so the number reported is below even.
   *
   * `totals[c]` is what the bring options card adds up for bring `c`: the game it plays against the
   * bring they commit to (version 1, so the card's "on average ... against every team" is what it
   * says), or its own worst case (version 0).
   *
   * @param {number[][]} grid
   * @returns {{c:number, d:number, value:number, mean:number, totals:number[]}}
   */
  chooseBrings(grid) {
    const theirCount = Math.max(1, grid[0]?.length || 0);
    const worst = [];
    let best = { value: -1, mean: -1, c: 0, d: 0 };
    for (let c = 0; c < grid.length; c += 1) {
      let low = 101;
      let lowD = 0;
      let sum = 0;
      for (let d = 0; d < theirCount; d += 1) {
        const value = grid[c][d];
        sum += value;
        if (value < low) {
          low = value;
          lowD = d;
        }
      }
      worst.push(low);
      const mean = sum / theirCount;
      if (low > best.value + 1e-9 || (Math.abs(low - best.value) <= 1e-9 && (mean > best.mean + 1e-9 || (Math.abs(mean - best.mean) <= 1e-9 && c < best.c)))) {
        best = { value: low, mean, c, d: lowD };
      }
    }
    if (this.bringRule < 1) return { ...best, totals: worst };
    let theirBest = { value: 101, mean: 101, d: 0 };
    for (let d = 0; d < theirCount; d += 1) {
      let top = -1;
      let sum = 0;
      for (let c = 0; c < grid.length; c += 1) {
        const value = grid[c][d];
        sum += value;
        if (value > top) top = value;
      }
      const mean = sum / Math.max(1, grid.length);
      if (top < theirBest.value - 1e-9 || (Math.abs(top - theirBest.value) <= 1e-9 && (mean < theirBest.mean - 1e-9 || (Math.abs(mean - theirBest.mean) <= 1e-9 && d < theirBest.d)))) {
        theirBest = { value: top, mean, d };
      }
    }
    return { value: grid[best.c][theirBest.d], mean: best.mean, c: best.c, d: theirBest.d, totals: grid.map((row) => row[theirBest.d]) };
  }

  /**
   * One cell of the bring grid. Under TOURNAMENT_DEPTH version 1 the cell is the SEARCHED game, the
   * same model the matchup is scored by -- the grid picks the bring and the score is one of its
   * cells, so the two must be the one model. Scoring a cell that a shallower model chose let the
   * bring rule's own guarantee go, that their blind bring is never a better answer for them than
   * their best reply (tests/run-tournament-bring.mjs).
   */
  cellFor(ours, theirs, memo) {
    if (this.depthRule < 1) return this.play(ours, theirs, memo).value;
    const key = `${ours.bringKey}|${theirs.bringKey}`;
    const saved = this.deepCells.get(key);
    if (saved !== undefined) return saved;
    const value = this.playDeep(ours, theirs).value;
    this.deepCells.set(key, value);
    return value;
  }

  /** One tournament team: every bring against every bring, then the chosen game once more with its story. */
  playTeam(state, team) {
    if (this.hits.size + this.chargedHits.size > MAX_CACHED_HITS) {
      this.hits.clear();
      this.chargedHits.clear();
      // The screened stores go with them: they are the same numbers behind a screen, so holding
      // them while the plain ones are dropped would keep a cache the run can no longer match.
      this.screenedHits = [];
      this.best.clear();
      this.bestSafe.clear();
    }
    const theirs = team.members.map((member) => this.opponentMon(member));
    const theirPlans = this.plansFor(theirs);
    const memo = new Map();
    this.deepCells = new Map();
    // Every bring of ours against every bring of theirs, kept as a grid: under the bring rule
    // (TOURNAMENT_BRING) their own blind choice is read off these very games, so it costs none.
    const grid = [];
    for (let c = 0; c < state.plans.length; c += 1) {
      const row = [];
      for (let d = 0; d < theirPlans.length; d += 1) row.push(this.cellFor(state.plans[c], theirPlans[d], memo));
      grid.push(row);
      state.games += theirPlans.length;
    }
    const best = this.chooseBrings(grid);
    for (let c = 0; c < state.plans.length; c += 1) state.bringTotals[c].value += best.totals[c];
    const ourPlan = state.plans[best.c];
    const theirPlan = theirPlans[best.d];
    state.bringTotals[best.c].picked += 1;
    // The game whose value IS the matchup score. Under TOURNAMENT_DEPTH version 1 it is searched
    // first, then replayed with the chosen stances so that what the results show and what the score
    // says are one and the same game; under version 0 the score stays the grid cell `chooseBrings`
    // picked, which is the same game the grid already played.
    const searched = this.depthRule >= 1 ? this.playDeep(ourPlan, theirPlan) : null;
    const game = this.play(ourPlan, theirPlan, null, true, searched ? { stances: [searched.a, searched.b], plannedTurns: this.plannedTurns() } : null);
    // The grid cell IS the searched game under version 1, so the score stays the cell `chooseBrings`
    // picked under both rules and the recorded game is that very game, replayed for its story.
    const score = best.value;

    // Our Pokémon in the chosen game, and the pair we lead with.
    ourPlan.order.forEach((o, i) => {
      const tally = state.mons[o];
      const mon = game.mons[0][i];
      tally.brought += 1;
      if (mon.lead) tally.lead += 1;
      tally.kos += mon.kos;
      if (mon.out) tally.faints += 1;
    });
    const ourLead = ourPlan.order.slice(0, ourPlan.leads).sort((a, b) => a - b).join(",");
    state.ourLeads.set(ourLead, (state.ourLeads.get(ourLead) || 0) + 1);
    // Their Pokémon: how often each is seen, brought against us, what it does, its sets, and our duels with it.
    const broughtBy = new Map(theirPlan.order.map((t, i) => [t, game.mons[1][i]]));
    // The board this game left after turn 1. Version 2 of the turn-1 rule duels on `duelBoard`
    // instead and ignores this one; it is still handed over so version 1 and below replay.
    const afterTurnOneBoard = game.board;
    theirs.forEach((t, i) => {
      const row = state.species.get(t.display) || { display: t.display, species: t.species, form: t.form, item: t.item, count: 0, brought: 0, kos: 0, survived: 0, perSlot: state.ours.map(() => 0), sets: new Map() };
      row.count += 1;
      const set = row.sets.get(t.key) || { count: 0, member: team.members[i] };
      set.count += 1;
      row.sets.set(t.key, set);
      const mon = broughtBy.get(i);
      if (mon) {
        row.brought += 1;
        row.kos += mon.kos;
        if (!mon.out) row.survived += 1;
      }
      state.ours.forEach((o, slot) => {
        // The form this slot plays in the line-up that fights this duel -- itself, so a stone holder
        // duels as its own Mega (TOURNAMENT_MEGA, `duelUnits`).
        const win = this.duel(state.duelUnits[slot], t, afterTurnOneBoard);
        row.perSlot[slot] += win;
        state.mons[slot].duel += win;
        state.mons[slot].faced += 1;
      });
      state.species.set(t.display, row);
    });
    // Their pairs (Doubles): the two they lead with, and every two they bring together.
    // Named by their own set (the Mega a stone holder is registered as), so the pairs, the
    // Pokémon rows and the matrix's most common sets all speak of the same Pokémon even when
    // this one bring played a holder in its base form.
    if (this.active > 1) {
      const brought = theirPlan.order.map((t) => theirs[t]);
      for (let a = 0; a < brought.length; a += 1) {
        for (let b = a + 1; b < brought.length; b += 1) {
          const [x, y] = [brought[a].display, brought[b].display].sort();
          const key = `${x}~${y}`;
          const pair = state.pairs.get(key) || { key, a: x, b: y, lead: 0, together: 0 };
          pair.together += 1;
          if (a < theirPlan.leads && b < theirPlan.leads) pair.lead += 1;
          state.pairs.set(key, pair);
        }
      }
    }
    // Turn 1.
    const t1 = state.turnOne;
    const events = game.events;
    const has = (s, kind) => events.some((e) => e.s === s && e.kind === kind);
    t1.games += 1;
    if (has(0, "tailwind")) t1.ourTailwind += 1;
    if (has(1, "tailwind")) t1.theirTailwind += 1;
    if (game.after.trickRoomBy === "you") t1.ourTrickRoom += 1;
    if (game.after.trickRoomBy === "them") t1.theirTrickRoom += 1;
    if (has(0, "fakeout")) t1.weFakeOut += 1;
    if (has(1, "fakeout")) t1.fakedOut += 1;
    if (events.some((e) => e.s === 1 && e.kind === "intimidate")) t1.intimidated += 1;
    if (game.after.faster === "you") t1.weFirst += 1;
    if (has(0, "ko")) t1.koFor += 1;
    // Losing one counts our own Earthquake knocking out our partner, too.
    if (has(1, "ko") || has(0, "partnerko")) t1.koAgainst += 1;
    // By archetype.
    const archetype = this.archetypeOf(team, theirs);
    const tally = state.archetypes.get(archetype) || { name: archetype, count: 0, value: 0, favourable: 0, even: 0, unfavourable: 0 };
    tally.count += 1;
    tally.value += score;
    if (score >= MATCHUP_BANDS.favourable) tally.favourable += 1;
    else if (score < MATCHUP_BANDS.unfavourable) tally.unfavourable += 1;
    else tally.even += 1;
    state.archetypes.set(archetype, tally);
    state.values.set(team.name, score);
    state.results.push({
      name: team.name,
      number: teamNumber(team.name),
      archetype,
      value: score,
      members: theirs.map(who),
      bring: best.c,
      against: theirPlan.members.map(who),
      theirLeads: theirPlan.leads,
      story: events.map((e) => ({
        side: e.s === 0 ? "you" : "them",
        kind: e.kind,
        actor: who(e.actor),
        target: e.target ? who(e.target) : null,
        targets: e.targets ? e.targets.map(who) : null,
        own: e.own?.length ? e.own.map(who) : null,
        move: e.move || "",
        value: e.value || "",
        by: e.by || "",
        why: e.why || "",
        stats: e.stats || null,
        on: e.on,
      })),
      after: game.after,
      result: game.result,
    });
  }

  /** A species' most common tournament set, as a unit. */
  commonSet(state, display) {
    const row = state.species.get(display);
    let best = null;
    for (const set of row.sets.values()) if (!best || set.count > best.count) best = set;
    return this.opponentMon(best.member);
  }

  /**
   * The lead matrix: rows are the pairs they lead with most (Doubles; then the pairs they bring
   * together) or their most common Pokémon (Singles); columns are our line-ups; each cell a full
   * game of just those Pokémon.
   */
  refreshMatrix(state) {
    let rows;
    if (this.active > 1) {
      rows = [...state.pairs.values()]
        .sort((x, y) => y.lead - x.lead || y.together - x.together || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
        .slice(0, MATRIX_ROWS)
        .map((pair) => {
          // A pair of two stone holders leads with one Mega and one base form, so the row
          // is the line-up that plays the cells, not the two sets on their own.
          const plan = this.fixedPlan([this.commonSet(state, pair.a), this.commonSet(state, pair.b)]);
          return { plan, lead: pair.lead, together: pair.together, weight: Math.max(pair.lead, pair.together / 6) };
        });
    } else {
      rows = [...state.species.entries()]
        .sort(([ka, a], [kb, b]) => b.count - a.count || (ka < kb ? -1 : ka > kb ? 1 : 0))
        .slice(0, MATRIX_ROWS)
        // `display` and `brought` let the snapshot quote these very cells in the Pokémon table,
        // the Trouble list and the biggest threats, so the page never contradicts itself.
        .map(([display, row]) => {
          return { display, plan: this.fixedPlan([this.commonSet(state, display)]), lead: row.brought, brought: row.brought, together: row.count, weight: row.count };
        });
    }
    const cells = rows.map((row) => state.lineups.map((line) => this.cellValue(line.plan, row.plan)));
    state.matrix = { rows, cells, tested: state.results.length };
  }

  snapshot(state, total, started, done) {
    const tested = state.results.length;
    const n = Math.max(1, tested);
    // One of our slots, by default as its own set battles. `unit` names the form it plays in
    // one particular line-up instead: a stone holder that does not Mega-Evolve there.
    const slotInfo = (o, unit = state.ours[o].unit) => (unit.stone
      ? { slot: state.ours[o].slot, species: state.ours[o].set.species, form: unit.form, item: "", stone: unit.stone }
      : { slot: state.ours[o].slot, species: state.ours[o].set.species, form: unit.form, item: state.ours[o].set.item || "" });
    // The same, for a line-up whose members are already settled (`unitAt` from the plan).
    const planInfo = (plan, list = plan.idx) => list.map((o) => slotInfo(o, plan.unitAt.get(o)));
    const doubles = this.active > 1;
    const values = state.results.map((r) => r.value);
    const average = values.reduce((a, b) => a + b, 0) / n;
    const bands = { favourable: 0, even: 0, unfavourable: 0 };
    for (const v of values) {
      if (v >= MATCHUP_BANDS.favourable) bands.favourable += 1;
      else if (v < MATCHUP_BANDS.unfavourable) bands.unfavourable += 1;
      else bands.even += 1;
    }
    const plan = (c) => ({
      members: planInfo(state.plans[c]),
      leads: planInfo(state.plans[c], state.plans[c].order.slice(0, state.plans[c].leads)),
      value: state.bringTotals[c].value / n,
      bestRate: state.bringTotals[c].picked / n,
    });
    const brings = state.plans.map((_, c) => c)
      .sort((a, b) => state.bringTotals[b].picked - state.bringTotals[a].picked || state.bringTotals[b].value - state.bringTotals[a].value || a - b);
    // The recommended bring, then the other strong choices (each the best one against some teams).
    const bestBrings = brings.slice(0, BRING_OPTIONS[this.format]).filter((c, i) => i === 0 || state.bringTotals[c].picked > 0).map(plan);

    // The lead matrix: columns sorted by how often we lead with them, then by their average.
    const m = state.matrix || { rows: [], cells: [] };
    const weightSum = m.rows.reduce((sum, row) => sum + row.weight, 0) || 1;
    const lineMean = state.lineups.map((_, c) => m.rows.reduce((sum, row, r) => sum + row.weight * m.cells[r][c], 0) / weightSum);
    const lineLeads = state.lineups.map((line) => (state.ourLeads.get(line.idx.join(",")) || 0) / n);
    const columnOrder = state.lineups.map((_, c) => c).sort((a, b) => lineLeads[b] - lineLeads[a] || lineMean[b] - lineMean[a] || a - b);
    // A line-up's members in the forms it leads with: its plan keeps them in the order its
    // own `idx` names them, so the slot and the form it plays line up one for one.
    const lineInfo = (line) => line.idx.map((o, i) => slotInfo(o, line.plan.members[i]));
    const matrix = {
      kind: doubles ? "pairs" : "single",
      columns: columnOrder.map((c) => ({ members: lineInfo(state.lineups[c]), leads: lineLeads[c], average: m.rows.length ? lineMean[c] : null })),
      rows: m.rows.map((row, r) => ({
        // The forms that play the cell's game, so a pair of two stone holders shows one Mega.
        members: row.plan.members.map(who),
        share: (doubles ? row.lead : row.together) / n,
        count: doubles ? row.lead : row.together,
        together: row.together / n,
        // Singles: how often they actually brought it against us, which is what the Pokémon
        // table's 1 vs 1 column weights these rows by. null for a pair (Doubles).
        brought: row.brought === undefined ? null : row.brought / n,
        cells: columnOrder.map((c) => m.cells[r][c]),
      })),
      tested: m.tested || 0,
    };

    const speciesRows = [...state.species.values()];
    // Singles: the 1 vs 1 game the matrix card draws for one of ours against one of theirs.
    // The Pokémon table, the Trouble list and the biggest threats all read these very cells,
    // so a "Trouble: X" never sits next to a Favoured cell for the same pair. null when that
    // Pokémon is not one of the rows the matrix holds (it keeps their most common 40).
    // Singles only: a line-up is one Pokémon of ours, so its column is that slot's column.
    const columnOf = doubles ? new Map() : new Map(state.lineups.map((line, c) => [line.idx[0], c]));
    const matrixCells = new Map();
    if (!doubles && m.rows.length) {
      m.rows.forEach((row, r) => {
        if (!row.display) return;
        for (const [o, c] of columnOf) matrixCells.set(`${row.display}|${o}`, m.cells[r][c]);
      });
    }
    const oneOnOne = (display, o) => {
      const value = matrixCells.get(`${display}|${o}`);
      return value === undefined ? null : value;
    };
    const answerOf = (row) => {
      const cells = doubles ? null : state.ours.map((_, o) => oneOnOne(row.display, o));
      if (cells && cells.every((value) => value !== null)) {
        let slot = 0;
        for (let o = 1; o < cells.length; o += 1) if (cells[o] > cells[slot]) slot = o;
        return { ...slotInfo(slot), win: row.perSlot[slot] / Math.max(1, row.count), value: cells[slot] };
      }
      let slot = 0;
      for (let o = 1; o < row.perSlot.length; o += 1) if (row.perSlot[o] > row.perSlot[slot]) slot = o;
      // From the quick duels, so named by the form that duelled (TOURNAMENT_MEGA): the form this
      // slot plays in a line-up of one, which is the form the branch above names as well.
      return { ...slotInfo(slot, state.duelUnits[slot]), win: row.perSlot[slot] / Math.max(1, row.count), value: null };
    };
    // Singles: how one of ours does over the 1 vs 1 games of the matrix, counting only the
    // Pokémon they actually brought against us and weighting each by how often they did.
    const oneOnOneScore = (o) => {
      if (doubles || !m.rows.length) return null;
      const c = columnOf.get(o);
      let sum = 0;
      let weight = 0;
      m.rows.forEach((row, r) => {
        if (!(row.brought > 0)) return;
        sum += row.brought * m.cells[r][c];
        weight += row.brought;
      });
      return weight > 0 ? sum / weight : null;
    };
    // Trouble: common enough to matter (2% of the teams, fewer early in a run).
    const minCount = Math.min(Math.max(2, Math.round(n * 0.02)), Math.max(1, ...speciesRows.map((row) => row.count)));
    // Doubles: each Pokémon of ours as one half of a lead pair, from the lead matrix.
    const pairOf = (a, b) => state.lineups.findIndex((line) => line.idx.includes(a) && line.idx.includes(b));
    const pairStats = (o) => {
      if (!doubles || !m.rows.length || state.ours.length < 2) return null;
      let best = null;
      for (let p = 0; p < state.ours.length; p += 1) {
        if (p === o) continue;
        const c = pairOf(o, p);
        if (c >= 0 && (!best || lineMean[c] > best.score)) best = { partner: p, c, score: lineMean[c] };
      }
      if (!best) return null;
      const weakPairs = m.rows.map((row, r) => ({ members: row.plan.members.map(who), value: m.cells[r][best.c], weight: row.weight }))
        .filter((row) => row.value < MATCHUP_BANDS.unfavourable)
        .sort((a, b) => a.value - b.value || b.weight - a.weight)
        .slice(0, 2)
        .map(({ weight, ...row }) => row);
      // The partner in the form it leads in beside this one: a pair of two stone holders
      // plays only one of them as its Mega, and the score comes from that game.
      const line = state.lineups[best.c];
      return { partner: slotInfo(best.partner, line.plan.members[line.idx.indexOf(best.partner)]), pairScore: best.score, weakPairs };
    };
    const pokemon = state.ours.map((_, o) => {
      const t = state.mons[o];
      // Behind in the 1 vs 1 game the matrix draws; without a cell, the quick duel's old rule.
      const weakTo = speciesRows.filter((row) => row.count >= minCount)
        .map((row) => {
          const cell = oneOnOne(row.display, o);
          const win = row.perSlot[o] / row.count;
          const value = cell === null ? win * 100 : cell;
          return { species: row.species, form: row.form, item: row.item, win, value, fromMatrix: cell !== null, weight: row.count * (1 - value / 100) };
        })
        .filter((row) => (row.fromMatrix ? row.value < MATCHUP_BANDS.unfavourable : row.win < 0.5))
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 2)
        .map(({ weight, ...row }) => row);
      const pairs = pairStats(o);
      return {
        ...slotInfo(o),
        brought: t.brought / n,
        lead: t.lead / n,
        kosPerGame: t.brought ? t.kos / t.brought : 0,
        faintRate: t.brought ? t.faints / t.brought : 0,
        duel: t.faced ? t.duel / t.faced : 0,
        oneOnOne: oneOnOneScore(o),
        weakTo,
        partner: pairs?.partner || null,
        pairScore: pairs ? pairs.pairScore : null,
        weakPairs: pairs?.weakPairs || [],
      };
    });

    // Doubles: a threat's usual partner (the one it leads with most, else the one it comes with).
    const partnerOf = (display) => {
      let best = null;
      for (const pair of state.pairs.values()) {
        if (pair.a !== display && pair.b !== display) continue;
        const score = pair.lead * 6 + pair.together;
        if (!best || score > best.score) best = { display: pair.a === display ? pair.b : pair.a, score };
      }
      return best?.display || null;
    };
    const threats = [...state.species.entries()].map(([display, row]) => {
      const brought = row.brought / row.count;
      const kosPerGame = row.brought ? row.kos / row.brought : 0;
      const survived = row.brought ? row.survived / row.brought : 0;
      const answer = answerOf(row);
      const share = row.count / n;
      return { display, species: row.species, form: row.form, item: row.item, count: row.count, share, brought, kosPerGame, survived, answer, danger: share * brought * (kosPerGame + survived) };
    })
      // Nothing to warn about when one of ours simply beats it and it knocks out almost nothing.
      .filter((row) => row.brought > 0 && !((row.answer.value === null ? row.answer.win >= 0.9 : row.answer.value >= 90) && row.kosPerGame < 0.3))
      .sort((a, b) => b.danger - a.danger)
      .slice(0, 6)
      .map(({ display, ...row }) => {
        let pairAnswer = null;
        const partner = doubles && state.ours.length > 1 ? partnerOf(display) : null;
        if (partner && state.species.has(partner)) {
          const units = [this.commonSet(state, display), this.commonSet(state, partner)];
          const theirPlan = this.fixedPlan(units);
          let best = null;
          for (const line of state.lineups) {
            const value = this.cellValue(line.plan, theirPlan);
            if (!best || value > best.value) best = { members: lineInfo(line), value };
          }
          // The two of them as they stand together: only one Mega-Evolves, so `subject` says
          // which form of this very Pokémon the score belongs to.
          pairAnswer = { ...best, partner: who(theirPlan.members[1]), subject: who(theirPlan.members[0]) };
        }
        const answerBehind = pairAnswer ? pairAnswer.value < MATCHUP_BANDS.unfavourable
          : row.answer.value === null ? row.answer.win < 0.5 : row.answer.value < MATCHUP_BANDS.unfavourable;
        return { ...row, pairAnswer, level: row.kosPerGame >= 1 || answerBehind ? "high" : "medium" };
      });

    const common = [...speciesRows].sort((a, b) => b.count - a.count || a.species.localeCompare(b.species)).slice(0, 10);
    // Nothing on the page draws this table (the biggest-threats answer and `weakTo` read `perSlot`
    // themselves), but it is what tests/run-tournament-smoke.mjs watches the duel numbers through --
    // both that turn 1 cannot reach them and that the headline cannot come from them -- so it stays:
    // deleting it would delete two guards, and it is ten rows of six numbers.
    const duels = {
      // Named by the forms that duelled (TOURNAMENT_MEGA), so the column head and the number below it
      // are the same Pokémon. Not a line-up: these are six separate 1-on-1s, each with one Pokémon of
      // ours in it, so two stone holders both duel as their own Megas -- where a bring, a lead pair
      // or a matrix row plays only one Mega, because those Pokémon stand on the field together.
      columns: state.ours.map((_, o) => slotInfo(o, state.duelUnits[o])),
      rows: common.map((row) => ({ species: row.species, form: row.form, item: row.item, share: row.count / n, cells: row.perSlot.map((sum) => sum / row.count) })),
    };

    // By archetype, from our best matchup to our worst.
    const archetypeRows = [...state.archetypes.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const shown = archetypeRows.filter((a) => a.count / n >= 0.02 || a.count >= 5);
    const rest = archetypeRows.filter((a) => !shown.includes(a));
    if (rest.length) {
      shown.push(rest.reduce((sum, a) => ({ name: "Other", count: sum.count + a.count, value: sum.value + a.value, favourable: sum.favourable + a.favourable, even: sum.even + a.even, unfavourable: sum.unfavourable + a.unfavourable }),
        { name: "Other", count: 0, value: 0, favourable: 0, even: 0, unfavourable: 0 }));
    }
    const archetypes = shown.map((a) => ({ name: a.name, count: a.count, share: a.count / n, average: a.value / a.count, favourable: a.favourable / a.count, even: a.even / a.count, unfavourable: a.unfavourable / a.count }))
      .sort((a, b) => b.average - a.average || b.count - a.count || a.name.localeCompare(b.name));

    const t1 = state.turnOne;
    const games = Math.max(1, t1.games);
    const turnOne = { games: t1.games };
    for (const key of Object.keys(t1)) if (key !== "games") turnOne[key] = t1[key] / games;

    const brief = (r) => {
      const plan = state.plans[r.bring];
      return {
        name: r.name, number: r.number, archetype: r.archetype, value: r.value, members: r.members,
        bring: planInfo(plan, plan.order), leads: plan.leads, against: r.against, theirLeads: r.theirLeads,
        story: r.story, after: r.after, result: r.result,
      };
    };
    const ranked = [...state.results].sort((a, b) => a.value - b.value || a.number - b.number);
    // The library holds some teams more than once (the same six registered for several
    // events): list each line-up once.
    const lineUp = (r) => (r.members || []).map((x) => String(x?.form || x?.species || x || "")).sort().join("|");
    const distinct = (list, count) => {
      const seen = new Set();
      const out = [];
      for (const r of list) {
        const key = lineUp(r);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(r);
        if (out.length >= count) break;
      }
      return out;
    };
    const hardest = distinct(ranked, 5);
    const hardSet = new Set(hardest.map(lineUp));
    const easiest = ranked.length > 5 ? distinct([...ranked].reverse().filter((r) => !hardSet.has(lineUp(r))), 3) : [];
    const similar = state.similar ? { ...state.similar, value: state.values.has(state.similar.name) ? state.values.get(state.similar.name) : null } : null;
    return {
      version: SNAPSHOT_VERSION,
      done, tested, total, library: this.known.teams.length, seconds: (Date.now() - started) / 1000,
      format: this.format, bring: Math.min(this.bring, state.ours.length), active: this.active, games: state.games,
      ours: state.ours.map((_, o) => slotInfo(o)),
      // The Field settings this run ignored, for the results to own up to (TOURNAMENT_FIELD).
      ignoredField: this.fieldRule >= 1 ? ignoredFieldSettings(this.ev.settings) : [],
      // A stat stage pinned on one side only, which the run DOES honour -- so 50 is not the even
      // score in it, and the results say so (`unevenStagePins`). null when both sides match.
      unevenStages: unevenStagePins(this.ev.settings, (text) => this.ev.applyStages({}, text)),
      average, bands,
      bestBrings, mostBrought: bestBrings[0] || null,
      turnOne, pokemon, threats, duels, matrix, archetypes,
      hardest: hardest.map(brief),
      easiest: easiest.map(brief),
      latest: state.results.slice(-1).map(brief),
      similar,
    };
  }
}
