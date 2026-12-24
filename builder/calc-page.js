// Damage Calculator page: draws CalcModel and wires the controls.

import { BuilderData, NATURE_ORDER, STAT_LABELS, bonusTotal, makeSet, parseShowdown, setFromCommon } from "./common.js";
import { loadSetLibrary, setsFor } from "./pokemon-sets.js";
import { CalcModel, FIELD_LABELS, GENDERS, LEFT, RIGHT, STATUSES, defaultCalcState, defaultMonState, other } from "./calc-model.js";
import { MAX_BONUS_POINTS_PER_STAT, MAX_BONUS_STAT_POINTS } from "./engine.js";
import { clear, h, openDialog, pickPokemon, searchSelect, select, sprite, toast, typeChip } from "./ui.js";
// `import *`, NOT `{ jumpTo, keepPlace }`: a NAMED import of a name that a CACHED
// copy of scroll-anchor.js does not export makes the browser refuse the ENTIRE
// module graph, so this page would not run at all. The zone serves /builder/*.js
// with `max-age=14400`, this file and that one are cached independently, and
// builder-page.js imports the same module -- so a visitor who opened the Team
// Builder before `jumpTo` gained its `export` holds a copy that declares it
// without one, and a named import here would hand them a dead calculator for up
// to four hours. A namespace import yields `undefined` for a missing name.
import * as scrollAnchor from "./scroll-anchor.js";
import { trackSite } from "./campaign-track.js";
import { currentTeam, getState, subscribe, teamSets } from "./store.js";


// The stale-module guard in the page's HTML watches for the module graph being refused
// wholesale, which is what a cached module with mismatched exports causes. It cannot see that
// from the DOM alone -- a page mid-analysis looks the same as a page that never started -- so it
// reads this instead. An import that fails takes the whole graph with it and this never runs,
// which is exactly the case the guard is for.
try { window.__bdPageModuleRan = true; } catch { /* no window: nothing to guard */ }

const STORAGE_KEY = "cbd.calc.v1";
// How many ranked Pokemon the "Top Doubles/Singles meta" row offers. The chips
// wrap and the block scrolls (builder.css), so the row stays usable on a phone.
const META_IMPORT_CHIPS = 30;
const STAT_KEYS = ["hp", "attack", "defense", "sp_attack", "sp_defense", "speed"];
const STAGE_ATTRS = { attack: "attack_stage", defense: "defense_stage", sp_attack: "sp_attack_stage", sp_defense: "sp_defense_stage", speed: "speed_stage" };

let data;
let model;
// The sets each Pokemon is really played with, for the picker. Loaded in the background: the
// picker falls back to the blank and the most common set until it arrives, which is what it
// offered before this file existed.
let setLibrary = null;
const root = document.getElementById("calcApp");

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(model.state));
  } catch {
    // storage unavailable: the page still works for this visit
  }
}

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (raw && raw.mons?.left?.set && raw.mons?.right?.set) return { ...defaultCalcState(), ...raw };
  } catch {
    // ignore a damaged saved state
  }
  return null;
}

function formatQuery() {
  const params = new URLSearchParams(location.search);
  const format = params.get("format");
  return format === "Singles" || format === "Doubles" ? format : null;
}

async function initialSets(format) {
  const meta = await data.loadMeta(format);
  const top = meta.pokemon.slice(0, 2);
  const params = new URLSearchParams(location.search);
  const want = params.get("attacker") || params.get("pokemon");
  const target = params.get("defender");
  const fromName = (name, fallback) => {
    if (!name) return fallback;
    const [species, form] = data.resolveName(name);
    return data.speciesEntry(species) ? setFromCommon(data.commonSet(format, species, form)) : fallback;
  };
  const a = top[0] ? setFromCommon(data.commonSet(format, top[0].species, top[0].form)) : makeSet();
  const b = top[1] ? setFromCommon(data.commonSet(format, top[1].species, top[1].form)) : makeSet();
  return [fromName(want, a), fromName(target, b)];
}

// --- rendering ------------------------------------------------------------------

/* ---- collapsing the big cards on a phone -------------------------------------------
 *
 * Stacked on a 375px screen the calculator is four full screens of controls before the
 * first damage number: our Pokemon, the field, the opposing Pokemon, then the results.
 * Our own set and the field are usually already right -- the thing being changed is the
 * opponent -- so those two start folded and the answer moves up to where it can be seen.
 *
 * The fold is MOBILE ONLY and decided once, at load: resizing a desktop window narrow
 * does not fold a card the reader has open, and resizing back does not throw away a
 * choice they made. On a desktop nothing here does anything -- `collapsed` stays false
 * for every card and the toggle itself is display:none.
 *
 * State lives out here because render() runs on every keystroke and would otherwise
 * refold the card being typed into.
 */
const PHONE = (() => {
  try { return window.matchMedia("(max-width: 760px)").matches; } catch { return false; }
})();
const collapsed = { [LEFT]: PHONE, [RIGHT]: false, field: PHONE };

/** Which card's own top the next render has to hold still, set by `foldCard`. */
let foldAnchor = null;
const CARD_SELECTOR = {
  [LEFT]: ".bd-mon.bd-side-left",
  [RIGHT]: ".bd-mon.bd-side-right",
  field: ".bd-field-panel",
};

/**
 * Fold or unfold one card, and hold THAT CARD'S TOP still across the redraw.
 *
 * Not `keepPlace`'s median (scroll-anchor.js), which is right for every other
 * redraw and wrong for this one. Unfolding a card moves everything below it down,
 * and below it is most of what is on screen, so the median follows that content
 * and the page scrolls past the card that just opened -- the Field opened and the
 * phone showed its BOTTOM. The card the player tapped is the one anchor that means
 * anything here: hold its top and it grows downwards, which is also what makes
 * folding leave the view exactly where it was.
 */
function foldCard(key, next) {
  if (collapsed[key] === next) return;
  collapsed[key] = next;
  foldAnchor = key;
  render();
}

/**
 * The chevron that folds a card. Hidden on desktop by builder.css.
 *
 * IT IS A `ghost-button compact`, exactly like Swap and Paste set, which it now
 * sits beside at the right-hand end of the title row. That is not decoration:
 * styles.css settles the colour of a `.ghost-button` in several append-only
 * `!important` layers, so a colour written on `.bd-card-toggle` alone would lose
 * to them -- being the SAME colour as Paste set means being the same kind of
 * button. `bd-card-toggle` only adds the phone-only display and the square.
 */
function collapseToggle(key, label) {
  const open = !collapsed[key];
  return h("button", {
    type: "button",
    class: "ghost-button compact bd-card-toggle",
    "aria-expanded": open ? "true" : "false",
    "aria-label": `${open ? "Collapse" : "Expand"} ${label}`,
    onclick: () => foldCard(key, open),
  }, h("span", { "aria-hidden": "true" }, open ? "▴" : "▾"));
}

/**
 * The card's own heading, and ON A PHONE A BUTTON that opens the species picker.
 *
 * A phone has no other way left: every tap on the card that is not a control
 * folds it (`tapToFold`), so the three places that change the Pokemon are this
 * heading, the sprite and the name -- which is why all three stay live while the
 * card is shut. On a desktop the heading is plain text, as it has always been.
 */
function cardHeading(text, onOpen) {
  if (!PHONE || !onOpen) return h("span", { class: "bd-card-heading" }, text);
  return h("button", {
    type: "button",
    class: "bd-card-heading bd-card-heading-open",
    "aria-label": `Change ${text}`,
    onclick: onOpen,
  }, text);
}

/**
 * A click on one of these is somebody USING the card, so it leaves the fold
 * alone; everything else on the card is the fold's own target (`tapToFold`).
 *
 * Buttons cover most of it -- Swap, Paste set, the chevron, the sprite, the
 * name, the import chips, every field toggle, Max. The rest are the controls
 * that are not buttons: the selects and number inputs, the HP slider, the
 * labels that focus them, the combo boxes for the item and the moves (a tap on
 * the padding of one is still aimed at the control inside it) and the option
 * rows they drop down.
 *
 * Attribute values are double-quoted on purpose: the test DOM's selector parser
 * keeps single quotes as part of the value.
 */
const CARD_CONTROLS = [
  "button", "a", "input", "select", "textarea", "label",
  ".bd-combo", "[role=\"listbox\"]", "[role=\"option\"]",
].join(", ");

/**
 * A TAP ON THE CARD FOLDS IT, AND UNFOLDS IT -- phones only.
 *
 * A folded card is a thing to open, so the whole of it is the target and not a
 * 40px chevron; an open card is a thing to get out of the way once it has been
 * read, and on a phone screen that is most of what is on it. So the one tap
 * does both, and the card stops being a one-way trip into the chevron.
 *
 * What it must not do is fire when the tap was aimed at something IN the card:
 * `CARD_CONTROLS` is that list. The heading, the sprite and the name are buttons
 * on this list and open the species picker instead -- on a phone they are the
 * only way to change the Pokemon, so they keep that job while the card is shut.
 *
 * Desktop gets no handler at all: the chevron is not rendered as a control there
 * and nothing is ever folded, so a toggle would close a card with nothing on
 * screen to open it again.
 */
function tapToFold(key) {
  if (!PHONE) return undefined;
  return (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest(CARD_CONTROLS)) return;
    foldCard(key, !collapsed[key]);
  };
}

/** Everything the field currently has switched on, as one readable line.
 *  Shown under the title while the field is folded, so folding it does not
 *  hide the thing a damage number most often turns on. */
function fieldSummary() {
  const state = model.state;
  const parts = [];
  const weather = model.effectiveWeather();
  const terrain = model.effectiveTerrain();
  if (weather && weather !== "None") parts.push(weather);
  const shownTerrain = state.terrain !== "None" ? state.terrain : terrain;
  if (shownTerrain && shownTerrain !== "None") parts.push(`${shownTerrain} Terrain`);
  for (const side of [LEFT, RIGHT]) {
    const field = state.field[side] || {};
    const who = side === LEFT ? "Our" : "Opposing";
    for (const [key, label] of Object.entries(FIELD_LABELS)) {
      if (field[key]) parts.push(`${who} ${label}`);
    }
    const spikes = Number(field.spikes || 0);
    if (spikes) parts.push(`${who} ${spikes} Spikes`);
  }
  return parts;
}

function render() {
  // The whole page is rebuilt, so the browser cannot hold the reading position
  // itself: note where the top of the screen is and put it back (scroll-anchor.js).
  // A FOLD IS THE ONE REDRAW THAT DOES NOT WANT THE MEDIAN -- see `foldCard`.
  const folded = foldAnchor;
  foldAnchor = null;
  const anchor = folded ? root.querySelector(CARD_SELECTOR[folded]) : null;
  const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;
  const keepPosition = anchor ? null : scrollAnchor.keepPlace("calc");
  clear(root);
  root.append(
    renderResults(),
    h("div", { class: "bd-calc-body" }, renderMon(LEFT), renderField(), renderMon(RIGHT)),
  );
  syncFormatSwitch();
  save();
  if (anchor) {
    const again = root.querySelector(CARD_SELECTOR[folded]);
    const moved = again ? again.getBoundingClientRect().top - anchorTop : 0;
    // `jumpTo`, NOT `scrollBy`: styles.css asks for smooth scrolling site-wide, so a
    // plain scrollBy ANIMATES the correction -- the card slid into place over about
    // a third of a second instead of never appearing to move, which is the whole
    // point of holding its top. tests/run-scroll-anchor.mjs measured it mid-glide at
    // -83px; scroll-anchor.js had the opt-out already and this was not using it.
    if (Math.abs(moved) >= 1) {
      const top = window.scrollY + moved;
      // Degrades to the old ANIMATED correction rather than throwing, for a
      // visitor whose cached scroll-anchor.js predates `jumpTo` (see the import).
      if (scrollAnchor.jumpTo) scrollAnchor.jumpTo(top);
      else window.scrollTo(window.scrollX, top);
    }
  } else keepPosition();
}

function monName(side) {
  const mon = model.mon(side);
  const [, form] = data.battleForm(mon.pokemon_name, mon.form_name, mon.item);
  return data.displayName(mon.pokemon_name, form, mon.form_name) || "Pokémon";
}

function renderResults() {
  const state = model.state;
  const moveList = (side) => {
    const mon = model.mon(side);
    const rows = [0, 1, 2, 3].map((index) => {
      const move = mon.moves[index];
      const selected = state.selectedSide === side && state.selectedIndex === index;
      if (!move) return h("div", { class: "bd-result-row empty" }, h("span", { class: "bd-result-move" }, "—"), h("span"), h("span", { class: "bd-result-pct" }, "—"));
      const result = model.calculate(side, index, selected ? state.critical : false);
      const meta = data.move(move) || {};
      return h("div", { class: `bd-result-row ${selected ? "selected" : ""}` },
        h("button", {
          type: "button",
          class: "bd-result-move",
          "aria-pressed": selected ? "true" : "false",
          onclick: () => selectMove(side, index),
        }, meta.type ? h("img", { src: `/pokemon_champions_assets/types/${meta.type}.png`, alt: "", width: 14, height: 14 }) : null, move),
        h("button", {
          type: "button",
          class: `bd-crit ${selected && state.critical ? "on" : ""}`,
          "aria-pressed": selected && state.critical ? "true" : "false",
          "aria-label": `Critical hit for ${move}`,
          onclick: () => toggleCrit(side, index),
        }, "Crit"),
        resultPercent(result));
    });
    return h("section", { class: `bd-card bd-results-side bd-side-${side}`, "aria-label": `${side === LEFT ? "Our" : "Opposing"} move results` },
      h("h2", { class: "bd-card-title" }, side === LEFT ? "Our moves" : "Opposing moves", h("small", {}, monName(side))),
      rows);
  };

  const verdict = h("section", { class: "bd-card bd-verdict", "aria-live": "polite" });
  const [selectedSide, selectedMove] = model.selectedMove();
  let result = null;
  if (selectedMove) {
    result = model.calculate(selectedSide, state.selectedIndex, state.critical);
    const attackerName = monName(selectedSide);
    const defenderName = monName(other(selectedSide));
    verdict.append(
      h("p", { class: "bd-verdict-eyebrow" }, `${selectedSide === LEFT ? "Our" : "Opposing"} ${attackerName} → ${defenderName}`),
      h("h2", { class: "bd-verdict-title" }, koHeading(selectedSide, selectedMove)),
      h("p", { class: "bd-verdict-ko" }, model.formatKoOdds(result)),
      h("p", { class: "bd-verdict-damage" }, `Damage: ${result.range} HP  |  ${result.percent}`, result.recoil_text ? h("span", { class: "bd-recoil" }, ` · ${result.recoil_text}`) : null),
      // V548: the modifiers behind that number, named. The engine publishes them as
      // `modifier_line` (and one `details` entry each) exactly when it applied them, so a
      // suppressed weather and a refused critical hit are absent rather than announced.
      //
      // Spread, because `append(null)` writes the word "null" into the card, which is what
      // every move with no modifier to name showed here from 1 Nov to 24 Dec 2026.
      ...(result.modifier_line ? [h("p", { class: "bd-verdict-mods" }, result.modifier_line)] : []),
      h("p", { class: "bd-verdict-note" }, [result.ko, ...(result.warnings || []).slice(0, 2).map((w) => `Missing exact data: ${w}`)].filter(Boolean).join("  |  ")),
      h("p", { class: "bd-verdict-speed" }, speedLine(result, selectedSide)));
  } else {
    const outcome = model.matchup();
    verdict.append(
      h("p", { class: "bd-verdict-eyebrow" }, "Matchup — no move selected"),
      h("h2", { class: "bd-verdict-title" }, outcome.headline || outcome.text),
      ...(outcome.detail ? [h("p", { class: "bd-verdict-ko" }, outcome.detail)] : []),
      h("p", { class: "bd-verdict-note" }, "Each side uses its best move every turn. Select a move to see its KO odds."));
  }
  const chips = model.effectChips(result);
  const counts = model.countControls();
  if (chips.length || counts.length) {
    verdict.append(h("div", { class: "bd-effects", role: "group", "aria-label": "Effects included in the calculation" },
      chips.map((chip) => {
        const button = h("button", {
          type: "button",
          class: `bd-effect ${chip.active ? "on" : ""}`,
          "aria-pressed": chip.active ? "true" : "false",
          title: `${chip.side === LEFT ? "Our" : "Opposing"} ${chip.kind}: ${chip.name}. ${chip.reason || "Click to include or exclude it."}`,
          disabled: chip.locked,
          onclick: () => {
            model.setEffect(chip.side, chip.kind, chip.name, !chip.active);
            render();
          },
        }, chip.label);
        if (!chip.options) return button;
        // The chip stays the on/off switch; the amount sits beside it, and is
        // out of reach while the effect is switched off.
        const picker = select(chip.options.map(([label, value]) => [String(value), label]), String(chip.value ?? 0), (value) => {
          model.setEffectValue(chip.side, chip.name, Number(value));
          render();
        }, { class: "bd-select bd-effect-select", "aria-label": `${chip.label} amount`, disabled: !chip.active });
        return h("span", { class: "bd-effect-group" }, button, picker);
      }),
      counts.map((row) => h("label", { class: "bd-effect-group bd-count", title: row.spec.tip },
        h("span", { class: "bd-count-name" }, row.label),
        select(row.spec.options.map(([label, value]) => [String(value), label]), String(row.value), (value) => {
          model.setCountValue(row.spec.storeKey, Number(value), row.spec.default);
          render();
        }, { class: "bd-select bd-effect-select" })))));
  }
  return h("div", { class: "bd-calc-results" }, moveList(LEFT), verdict, moveList(RIGHT));
}

/** "Kowtow Cleave KO odds (2 fainted allies)": the heading names the amounts
 *  the number below it was worked out with. */
function koHeading(side, move) {
  const notes = model.headerNotes(side, move);
  return `${move} KO odds${notes.length ? ` (${notes.join(", ")})` : ""}`;
}

/** "80.8 - 95.5% (20.3 - 24.2% recoil)" as the app shows it, recoil on its own line. */
function resultPercent(result) {
  const text = String(result?.display_percent || result?.percent || "—");
  const match = text.match(/^(.*?)\s*\((.+ recoil)\)$/);
  if (!match) return h("span", { class: "bd-result-pct" }, text);
  return h("span", { class: "bd-result-pct" }, match[1], h("small", { class: "bd-recoil" }, `${match[2]}`));
}

function speedLine(result, side) {
  if (!result) return "";
  const attacker = monName(side);
  const defender = monName(other(side));
  const a = model.boostedStats(side).boosted.speed;
  const d = model.boostedStats(other(side)).boosted.speed;
  const who = a === d ? "Speed tie" : a > d ? `${attacker} moves first` : `${defender} moves first`;
  return `Speed ${attacker} ${a} · ${defender} ${d} — ${who}`;
}

function renderMon(side) {
  const state = model.state;
  const entry = state.mons[side];
  const set = entry.set;
  const mon = model.mon(side);
  const [battleSpecies, battleForm, forcedAbility] = data.battleForm(mon.pokemon_name, mon.form_name, mon.item);
  const types = data.types(set.species, set.form, set.item);
  const { total, boosted } = model.boostedStats(side);
  const maxHp = total.hp;
  const currentHp = Math.max(1, Math.ceil((maxHp * entry.hp) / 100));

  const changePokemon = async (event) => {
    // Opened OVER this side's own card, so the list is plainly the one for that side rather than
    // centred between the two with nothing to say which it belongs to.
    const anchorTo = event?.currentTarget?.closest(".bd-mon") || null;
    const choice = await pickPokemon(data, {
      format: state.format,
      title: side === LEFT ? "Our Pokémon" : "Opposing Pokémon",
      anchorTo,
      sets: (row) => setsFor(data, state.format, row.species, row.form, setLibrary),
    });
    if (!choice) return;
    const { row, set } = choice;
    entry.set = set
      ? JSON.parse(JSON.stringify(set))
      : setFromCommon(data.commonSet(state.format, row.species, row.form));
    resetMonState(side);
    render();
  };

  const abilityOptions = [...new Set([...data.abilities(set.species, set.form), set.ability].filter(Boolean))];
  const abilityField = forcedAbility && battleForm !== set.form
    ? h("span", { class: "bd-forced" }, forcedAbility)
    : select(abilityOptions, set.ability, (value) => { set.ability = value; render(); }, { "aria-label": "Ability" });
  // THE FORM SHOWN IS THE FORM USED. A Mega Stone makes its holder Mega Evolve, so everything
  // else on this card already answers about the Mega -- the sprite, the name, the types, the
  // base stats and, just above, the Ability. The Form control alone still read the form the set
  // was built from, so a Tyranitar holding a Tyranitarite was drawn and calculated as Mega
  // Tyranitar while this said "Tyranitar".
  //
  // Shown as text rather than a control, for the same reason the Ability is: the stone decides
  // it, so a dropdown here would snap back to the Mega the moment it was changed. Take the
  // stone off and the choice comes back.
  const formField = battleForm !== set.form
    ? h("span", { class: "bd-forced" }, data.displayName(battleSpecies, battleForm) || battleForm)
    : select(data.legalForms(set.species, set.form), set.form, (value) => {
      set.form = value;
      const legal = data.abilities(set.species, value);
      if (!legal.includes(set.ability)) set.ability = legal[0] || set.ability;
      render();
    }, { "aria-label": "Form" });
  const usage = data.usage(state.format, set.species, set.form);
  const itemUsage = new Map((usage?.items || []).map(([name, pct]) => [name.toLowerCase(), pct]));
  const itemCombo = searchSelect({
    options: data.itemNames.map((name) => ({ value: name, label: name, icon: data.itemIcon(name), badge: itemUsage.has(name.toLowerCase()) ? `${itemUsage.get(name.toLowerCase())}%` : "" }))
      .sort((a, b) => (itemUsage.get(b.value.toLowerCase()) || 0) - (itemUsage.get(a.value.toLowerCase()) || 0)),
    value: set.item,
    placeholder: "Held item",
    label: "Held item",
    onChange: (value) => { set.item = value; render(); },
  });
  const moveUsage = new Map((usage?.moves || []).map(([name, pct]) => [name.toLowerCase(), pct]));
  const pool = [...new Set([...data.learnset(set.species, set.form), ...set.moves])];
  const moveOptions = pool.map((name) => {
    const meta = data.move(name) || {};
    return {
      value: name,
      label: name,
      icon: meta.type ? `/pokemon_champions_assets/types/${meta.type}.png` : "",
      hint: [meta.category ? meta.category[0].toUpperCase() + meta.category.slice(1) : "", Number(meta.power) > 0 ? `${meta.power}` : ""].filter(Boolean).join(" "),
      badge: moveUsage.has(name.toLowerCase()) ? `${moveUsage.get(name.toLowerCase())}%` : "",
    };
  }).sort((a, b) => (moveUsage.get(b.value.toLowerCase()) || 0) - (moveUsage.get(a.value.toLowerCase()) || 0) || a.label.localeCompare(b.label));
  const moves = h("div", { class: "bd-mon-moves" }, [0, 1, 2, 3].map((index) => searchSelect({
    options: moveOptions,
    value: set.moves[index] || "",
    placeholder: `Move ${index + 1}`,
    label: `Move ${index + 1}`,
    onChange: (value) => {
      const next = [...set.moves];
      next[index] = value;
      set.moves = next.filter((move, i) => move && next.indexOf(move) === i);
      if (state.selectedSide === side && state.selectedIndex >= set.moves.length) {
        state.selectedSide = "";
        state.selectedIndex = -1;
      }
      render();
    },
  })));

  const header = h("div", { class: "bd-mon-head" },
    // THESE TWO ALWAYS OPEN THE PICKER, folded or not. They used to open the card
    // instead while it was shut, which left a phone with no way to change the Pokemon
    // at all once a tap anywhere else folds and unfolds the card: the sprite, the name
    // and the heading above them are now that way, and the rest of the card is the
    // fold's.
    h("button", { type: "button", class: "bd-mon-art", onclick: changePokemon, "aria-label": "Change Pokémon" },
      sprite(data.sprite(set.species, set.form, set.item, { full: true }), "", 84, "bd-sprite bd-sprite-lg")),
    h("div", { class: "bd-mon-id" },
      h("button", { type: "button", class: "bd-mon-name", onclick: changePokemon }, data.displayName(battleSpecies, battleForm, set.form) || "Choose Pokémon", h("span", { "aria-hidden": "true" }, " ▾")),
      h("div", { class: "bd-type-row" }, types.map(typeChip)),
      h("label", { class: "bd-inline-field" }, h("span", {}, "Ability"), abilityField),
      h("div", { class: "bd-inline-field" }, h("span", {}, "Item"), itemCombo)));

  const hpRange = h("input", { type: "range", min: 1, max: 100, value: entry.hp, "aria-label": "Current HP percent" });
  const hpText = h("span", { class: "bd-hp-text" }, `${currentHp} / ${maxHp} HP`, h("b", {}, `${entry.hp}%`));
  hpRange.addEventListener("input", () => {
    const pct = Number(hpRange.value);
    hpText.firstChild.textContent = `${Math.max(1, Math.ceil((maxHp * pct) / 100))} / ${maxHp} HP`;
    hpText.lastChild.textContent = `${pct}%`;
  });
  hpRange.addEventListener("change", () => { entry.hp = Number(hpRange.value); render(); });
  const hp = h("div", { class: "bd-hp" }, h("div", { class: "bd-hp-head" }, h("span", {}, "Current HP"), hpText), hpRange);

  const record = data.formRecord(battleSpecies, battleForm) || data.formRecord(set.species, set.form);
  const [up, down] = data.natures[set.nature] || ["", ""];
  const left = MAX_BONUS_STAT_POINTS - bonusTotal(set.bonuses);
  const statRows = STAT_KEYS.map((key, index) => {
    const short = ["HP", "ATK", "DEF", "SPA", "SPD", "SPE"][index];
    const mark = short === up ? "up" : short === down ? "down" : "";
    const input = h("input", { type: "number", min: 0, max: MAX_BONUS_POINTS_PER_STAT, value: set.bonuses[index] || 0, inputmode: "numeric", "aria-label": `${STAT_LABELS[index]} stat points` });
    input.addEventListener("change", () => {
      const bonuses = [...set.bonuses];
      bonuses[index] = Math.max(0, Math.min(MAX_BONUS_POINTS_PER_STAT, Number(input.value) || 0));
      set.bonuses = bonuses;
      render();
    });
    const max = h("button", { type: "button", class: "bd-max", onclick: () => {
      const bonuses = [...set.bonuses];
      const room = MAX_BONUS_STAT_POINTS - bonusTotal(bonuses) + (bonuses[index] || 0);
      bonuses[index] = Math.max(0, Math.min(MAX_BONUS_POINTS_PER_STAT, room));
      set.bonuses = bonuses;
      render();
    } }, "Max");
    const stageCell = key === "hp" ? h("span", { class: "bd-stage-none" }, "—") : select(
      [6, 5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6].map((n) => [String(n), n > 0 ? `+${n}` : String(n)]),
      String(entry.stages[STAGE_ATTRS[key]] || 0),
      (value) => { entry.stages[STAGE_ATTRS[key]] = Number(value); render(); },
      { "aria-label": `${STAT_LABELS[index]} stage`, class: "bd-select bd-stage" },
    );
    const boostedValue = boosted[key];
    const changed = boostedValue !== total[key];
    return h("tr", { class: mark },
      h("th", { scope: "row" }, STAT_LABELS[index], mark ? h("b", { class: "bd-nature-mark" }, mark === "up" ? "+" : "−") : null),
      h("td", { class: "bd-col-base" }, record?.stats?.[key] ?? "–"),
      h("td", { class: "bd-col-sp" }, h("div", { class: "bd-sp-cell" }, input, max)),
      h("td", { class: "bd-col-total" }, total[key]),
      h("td", { class: "bd-col-stage" }, stageCell),
      h("td", { class: `bd-col-boost ${changed ? (boostedValue > total[key] ? "raised" : "lowered") : ""}` }, boostedValue));
  });
  const stats = h("div", { class: "bd-stat-table-wrap" },
    h("table", { class: "bd-stat-table" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, ""), h("th", { scope: "col", class: "bd-col-base" }, "Base"), h("th", { scope: "col", class: "bd-col-sp" }, "SPs"), h("th", { scope: "col", class: "bd-col-total" }, "Total"), h("th", { scope: "col", class: "bd-col-stage" }, "Stage"), h("th", { scope: "col", class: "bd-col-boost" }, "Boost"))),
      h("tbody", {}, statRows)),
    h("p", { class: `bd-points-left ${left < 0 ? "over" : ""}` }, `Stat Points ${bonusTotal(set.bonuses)} / ${MAX_BONUS_STAT_POINTS}`, h("small", {}, left >= 0 ? ` · ${left} left` : ` · ${-left} over`)));

  const details = h("div", { class: "bd-mon-details" },
    h("label", { class: "bd-field" }, h("span", {}, "Nature"), select(NATURE_ORDER.map((name) => [name, data.natureLabel(name)]), set.nature, (value) => { set.nature = value; render(); }, { "aria-label": "Nature" })),
    h("label", { class: "bd-field" }, h("span", {}, "Form"), formField),
    h("label", { class: "bd-field" }, h("span", {}, "Status"), select(STATUSES, entry.status || "Healthy", (value) => { entry.status = value === "Healthy" ? "" : value; render(); }, { "aria-label": "Status" })),
    h("label", { class: "bd-field" }, h("span", {}, "Gender"), select(GENDERS, entry.gender || "Unspecified", (value) => { entry.gender = value; render(); }, { "aria-label": "Gender" })));

  const title = side === LEFT ? "Our Pokémon" : "Opposing Pokémon";
  // `header` stays in the DOM when folded, so the sprite and the name keep the
  // exact position they have open -- only the rows under them are hidden
  // (builder.css). Folding a card that moved its own title would read as a
  // different card rather than the same one closed.
  return h("section", {
    class: `bd-card bd-mon bd-side-${side} ${collapsed[side] ? "is-collapsed" : ""}`,
    "aria-label": title,
    onclick: tapToFold(side),
  },
    // THE CHEVRON IS LAST IN THE ROW, to the right of Paste set, and is the same kind
    // of button as the two beside it so it is the same colour. It sat next to the title
    // while the row was pushed apart by `justify-content`, where flex shrank it out of
    // its own 40px square; the three now travel together as one cluster at the right-hand
    // end (`bd-card-heading` takes the free space, builder.css), so nothing shrinks.
    h("h2", { class: "bd-card-title" }, cardHeading(title, changePokemon),
      h("button", { type: "button", class: "ghost-button compact bd-card-action", title: "Swap our and opposing Pokémon", onclick: swapSides }, "⇄ Swap"),
      h("button", { type: "button", class: "ghost-button compact bd-card-action", title: "Paste a set as text", onclick: (event) => pasteSet(side, event) }, "Paste set"),
      collapseToggle(side, title)),
    header, moves, hp, stats, details, renderImport(side));
}

/** Every team the Team Builder has saved, read through the store (which
 *  repairs a document written by an older version or by the Companion). */
function savedTeams() {
  return (getState().teams || []).filter((team) => team && team.id);
}

/** The team the import row is showing. The calculator remembers its own pick,
 *  so choosing a team here does not move the Team Builder's selection; with no
 *  pick (or after that team is deleted) it follows the selected team. */
function importSource() {
  const teams = savedTeams();
  return teams.find((team) => team.id === model.state.importTeamId) || currentTeam() || teams[0] || null;
}

function renderImport(side) {
  const teams = savedTeams();
  const team = importSource();
  // A team saved elsewhere can name a Pokemon this site's tables do not hold;
  // such a slot gets no chip rather than a chip that loads nothing.
  const sets = teamSets(team, data).filter((set) => set.species && data.speciesEntry(set.species));
  const meta = data.meta[model.state.format]?.pokemon || [];
  const chip = (set, label) => h("button", {
    type: "button",
    class: "bd-import-chip",
    title: `Load ${label}`,
    onclick: () => {
      model.state.mons[side].set = JSON.parse(JSON.stringify(set));
      resetMonState(side);
      render();
    },
  }, sprite(data.sprite(set.species, set.form, set.item), label, 36));
  const teamRow = sets.length
    ? sets.map((set) => chip(set, data.displayName(set.species, set.form)))
    : [h("a", { class: "bd-import-empty", href: "/team-builder/" }, teams.length > 1 ? "This team is empty. Fill it in the Team Builder" : "Build a team to import it here")];
  const metaRow = meta.slice(0, META_IMPORT_CHIPS).map((row) => {
    const set = setFromCommon(data.commonSet(model.state.format, row.species, row.form));
    return chip(set, `${row.name} (most common set)`);
  });
  // The picker sits next to the label so any saved team can be imported, not
  // only the one the Team Builder happens to have open.
  const picker = teams.length
    ? select(teams.map((entry) => [entry.id, entry.title || "Team"]), team?.id || "", (value) => {
      model.state.importTeamId = value;
      render();
    }, { class: "bd-select bd-import-team", "aria-label": `Team to import from, ${side === LEFT ? "our" : "opposing"} Pokémon` })
    : null;
  // THE BATTLE'S OWN TEAMS FIRST, when there is a battle. Each side gets ITS side's six, so
  // opening the calculator from a game puts both teams one click away instead of asking the
  // player to rebuild the opponent's from memory.
  const battle = model.state.battle;
  const battleSets = battle ? (side === LEFT ? battle.ours : battle.theirs) || [] : [];
  const battleRow = battleSets.length
    ? h("div", { class: "bd-import-row" },
      h("div", { class: "bd-import-head" },
        h("span", { class: "bd-field-label" },
          side === LEFT ? (battle.ourName || "Your team") : (battle.theirName || "The Solver")),
        h("button", {
          type: "button",
          class: "bd-import-forget",
          title: "Forget the teams from that battle",
          onclick: () => { model.state.battle = null; render(); },
        }, "Clear")),
      h("div", { class: "bd-import-chips" },
        battleSets.map((set) => chip(set, data.displayName(set.species, set.form)))))
    : null;
  return h("div", { class: "bd-import" },
    battleRow,
    h("div", { class: "bd-import-row" },
      h("div", { class: "bd-import-head" }, h("span", { class: "bd-field-label" }, "Import from"), picker),
      h("div", { class: "bd-import-chips" }, teamRow)),
    h("div", { class: "bd-import-row" },
      h("div", { class: "bd-import-head" }, h("span", { class: "bd-field-label" }, `Top ${model.state.format} meta`)),
      h("div", { class: "bd-import-chips bd-import-meta" }, metaRow)));
}

/** Paste one set as text, the way it is written on a team sheet. */
function pasteSet(side, event) {
  const anchorTo = event?.currentTarget?.closest(".bd-mon") || null;
  const area = h("textarea", {
    class: "bd-paste", rows: "12", spellcheck: "false",
    placeholder: "Incineroar @ Sitrus Berry\nAbility: Intimidate\nAdamant Nature\nStat Points: 32 HP / 2 Def / 32 SpD\n- Fake Out\n- Flare Blitz\n- Knock Off\n- Parting Shot",
  });
  const load = () => {
    const sets = parseShowdown(area.value, data).filter((set) => set.species && data.speciesEntry(set.species));
    if (!sets.length) {
      toast("No set could be read from that text.", "warn");
      return;
    }
    model.state.mons[side].set = sets[0];
    resetMonState(side);
    render();
    toast(`${data.displayName(sets[0].species, sets[0].form) || sets[0].species} loaded${sets.length > 1 ? " (the first of them)" : ""}.`);
    close();
  };
  const { close } = openDialog({
    title: side === LEFT ? "Paste our Pokémon's set" : "Paste the opposing Pokémon's set",
    wide: true,
    anchorTo,
    body: h("div", { class: "bd-paste-body" },
      h("p", { class: "bd-note" }, "Item, ability, nature, Stat Points and moves are all read if they are there; anything missing keeps what the slot already has for it."),
      area),
    actions: [
      h("span", { class: "bd-spacer" }),
      h("button", { class: "ghost-button", type: "button", onclick: () => close() }, "Cancel"),
      h("button", { class: "primary-button", type: "button", onclick: load }, "Load the set"),
    ],
  });
  setTimeout(() => area.focus(), 30);
}

function renderField() {
  const state = model.state;
  const weather = model.effectiveWeather();
  const terrain = model.effectiveTerrain();
  const buttons = (values, current, onPick, label) => h("div", { class: "bd-segment", role: "group", "aria-label": label },
    values.map((value) => h("button", {
      type: "button",
      class: value === current ? "on" : "",
      "aria-pressed": value === current ? "true" : "false",
      onclick: () => onPick(value),
    }, value)));
  const sideToggles = (side) => {
    const field = state.field[side];
    const toggle = (key) => h("button", {
      type: "button",
      class: `bd-toggle ${field[key] ? "on" : ""}`,
      "aria-pressed": field[key] ? "true" : "false",
      onclick: () => { field[key] = !field[key]; render(); },
    }, FIELD_LABELS[key]);
    // Helping Hand and Friend Guard come from a partner, which Singles does not have
    // (the calculation ignores them there), so Singles does not offer them.
    const doubles = state.format === "Doubles";
    return h("div", { class: "bd-side-toggles" },
      h("h3", {}, side === LEFT ? "Our side" : "Opposing side"),
      toggle("protect"), doubles ? toggle("helping_hand") : null, toggle("aurora_veil"),
      h("div", { class: "bd-toggle-pair" }, toggle("reflect"), toggle("light_screen")),
      toggle("tailwind"), doubles ? toggle("friend_guard") : null, toggle("stealth_rock"),
      h("div", { class: "bd-segment bd-spikes", role: "group", "aria-label": "Spikes layers" },
        [0, 1, 2, 3].map((n) => h("button", {
          type: "button",
          class: Number(field.spikes || 0) === n ? "on" : "",
          "aria-pressed": Number(field.spikes || 0) === n ? "true" : "false",
          onclick: () => { field.spikes = n; render(); },
        }, n === 3 ? "3 Spikes" : String(n)))),
      toggle("salt_cure"));
  };
  const active = fieldSummary();
  return h("section", {
    class: `bd-card bd-field-panel ${collapsed.field ? "is-collapsed" : ""}`,
    "aria-label": "Field",
    onclick: tapToFold("field"),
  },
    h("h2", { class: "bd-card-title" }, cardHeading("Field"), collapseToggle("field", "Field")),
    h("p", { class: "bd-field-peek" }, active.length ? active.join(" · ") : "Nothing set"),
    h("div", { class: "bd-field-settings" },
      h("span", { class: "bd-field-label" }, "Weather", state.weatherMode === "Auto" ? h("small", {}, " · auto from abilities") : h("button", { type: "button", class: "bd-link", onclick: () => { state.weatherMode = "Auto"; state.weather = "None"; render(); } }, " · back to auto")),
      buttons(["None", "Sun", "Rain", "Sand", "Snow"], weather, (value) => { state.weather = value; state.weatherMode = "Manual"; render(); }, "Weather"),
      h("span", { class: "bd-field-label" }, "Terrain"),
      buttons(["None", "Electric", "Grassy", "Psychic", "Misty"], state.terrain !== "None" ? state.terrain : terrain === "None" ? "None" : terrain, (value) => { state.terrain = value; render(); }, "Terrain"),
      h("span", { class: "bd-field-label" }, "Format"),
      buttons(["Singles", "Doubles"], state.format, (value) => setFormat(value), "Battle format")),
    h("div", { class: "bd-field-sides" }, sideToggles(LEFT), sideToggles(RIGHT)));
}

// --- actions ------------------------------------------------------------------------

function resetMonState(side) {
  const fresh = defaultMonState(model.state.mons[side].set);
  model.state.mons[side] = fresh;
  for (const key of Object.keys(model.state.effectOverrides)) if (key.startsWith(`${side}:`)) delete model.state.effectOverrides[key];
  model.clearSideValues(side);
  if (model.state.selectedSide === side) {
    model.state.selectedSide = "";
    model.state.selectedIndex = -1;
    model.state.critical = false;
  }
}

function selectMove(side, index) {
  const state = model.state;
  if (state.selectedSide === side && state.selectedIndex === index) {
    state.selectedSide = "";
    state.selectedIndex = -1;
    state.critical = false;
  } else {
    state.selectedSide = side;
    state.selectedIndex = index;
    state.critical = false;
  }
  render();
}

function toggleCrit(side, index) {
  const state = model.state;
  const wasOn = state.selectedSide === side && state.selectedIndex === index && state.critical;
  state.selectedSide = side;
  state.selectedIndex = index;
  state.critical = !wasOn;
  render();
}

function swapSides() {
  const state = model.state;
  [state.mons[LEFT], state.mons[RIGHT]] = [state.mons[RIGHT], state.mons[LEFT]];
  [state.field[LEFT], state.field[RIGHT]] = [state.field[RIGHT], state.field[LEFT]];
  state.effectOverrides = Object.fromEntries(Object.entries(state.effectOverrides).map(([key, value]) => [key.replace(/^left:/, "tmp:").replace(/^right:/, "left:").replace(/^tmp:/, "right:"), value]));
  state.effectValues = Object.fromEntries(Object.entries(state.effectValues).map(([key, value]) => [key.replace(/^left:/, "tmp:").replace(/^right:/, "left:").replace(/^tmp:/, "right:"), value]));
  if (state.selectedSide) state.selectedSide = other(state.selectedSide);
  render();
}

async function setFormat(format) {
  // Singles has one ally fewer, so a chosen "3 fainted allies" comes down to 2.
  model.setFormat(format);
  await data.loadMeta(format);
  render();
}

function syncFormatSwitch() {
  document.querySelectorAll("[data-format]").forEach((button) => {
    const active = button.dataset.format === model.state.format;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

async function main() {
  try {
    data = await BuilderData.load();
    const saved = load();
    const format = formatQuery() || saved?.format || getState().format || "Doubles";
    await data.loadMeta(format);
    const state = saved && !new URLSearchParams(location.search).has("attacker") ? saved : defaultCalcState();
    state.format = format;
    model = new CalcModel(data, state);
    model.normalizeEffectValues();
    if (!saved || new URLSearchParams(location.search).has("attacker")) {
      const [a, b] = await initialSets(format);
      state.mons[LEFT] = defaultMonState(a);
      state.mons[RIGHT] = defaultMonState(b);
    }
    document.querySelectorAll("[data-format]").forEach((button) => button.addEventListener("click", () => setFormat(button.dataset.format)));
    subscribe((_state, reason) => { if (reason === "team" || reason === "external" || reason === "sync") render(); });
    render();
    // The set library is 130 KB and only the picker needs it, so it is fetched after the page is
    // usable. Until it lands the picker offers the blank and the most common set, which is what
    // it offered before this existed.
    loadSetLibrary().then((library) => { setLibrary = library; });
  } catch (error) {
    console.error(error);
    clear(root).append(h("div", { class: "bd-card bd-error" }, h("h2", {}, "The calculator could not load its data."), h("p", {}, "Reload the page. If it keeps happening, tell us on Discord."), h("code", {}, String(error.message || error))));
    toast("Could not load the calculator data", "error");
  }
}

main();
trackSite("calc");
