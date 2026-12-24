// The milestone wheel itself: the popup a Team Builder user without Pro gets once at 3 weeks,
// 3 months and 1 year. What it gives and who gets it are in milestones.js, what this browser
// remembers of it is in wheel-gift.js; this file is only what is on screen.
//
// Loaded with import() on the day it is needed, so nobody else downloads it.
//
//   a free spin     -> 10% off: put it on a plan now, or take the second free spin
//   the second spin -> 75% off, the main gift, with confetti
//   a plan          -> Stripe's checkout with the discount already on it
//
// IT NEVER TRAPS ANYBODY. The cross and Escape close it at every point, including while the wheel
// is turning, and what has been spun so far stays in this browser behind a button in the
// toolbar. A click beside the popup does not close it, because this one is shown once and a
// click meant for the page underneath should not be what ends it.
//
// PREVIEW (`/team-builder/?wheel=demo`) is the same popup for looking at: it keeps nothing,
// counts nothing and its plan buttons say what would happen instead of doing it. The owner has
// Pro, so without it the one person who has to see this never could.

import { trackSite } from "./campaign-track.js";
import { PLANS, SLICES, SPINS, discountedCents, euros } from "./milestones.js";
import { clear, h } from "./ui.js";
import { claimGift, recordSpin, wheelShown } from "./wheel-gift.js";

const STEP = 360 / SLICES.length;
const MAIN = SPINS[SPINS.length - 1];

// --- where it stops --------------------------------------------------------------------------

/** The turn that leaves `off` under the pointer: on from `from`, `turns` whole turns further,
 *  resting `lean` degrees away from the middle of the slice. */
export function restingAngle(from, off, turns = 0, lean = 0) {
  const target = lean - SLICES.indexOf(off) * STEP;
  return from + ((((target - from) % 360) + 360) % 360) + turns * 360;
}

/** The number under the pointer when the wheel stands at `angle`. */
export function sliceAt(angle) {
  const index = Math.round(-angle / STEP) % SLICES.length;
  return SLICES[(index + SLICES.length) % SLICES.length];
}

/** How far through its turn the wheel is, 0 to 1: a short push and a long roll-out, with no
 *  jolt between them. */
export function rollOut(time) {
  const push = 0.09;
  const drag = 2.5;
  const whole = push / 2 + (1 - push) / (drag + 1);
  if (time <= push) return (time * time) / (2 * push) / whole;
  const left = 1 - (time - push) / (1 - push);
  return (push / 2 + ((1 - push) / (drag + 1)) * (1 - left ** (drag + 1))) / whole;
}

// --- drawing ---------------------------------------------------------------------------------

const MID = 200;
const point = (radius, degrees) => {
  const angle = ((degrees - 90) * Math.PI) / 180;
  return `${(MID + radius * Math.cos(angle)).toFixed(1)} ${(MID + radius * Math.sin(angle)).toFixed(1)}`;
};

/** The bigger the discount, the brighter the green. The main gift is the one gold slice. */
function sliceColour(off) {
  const share = Math.min(1, off / 50);
  const from = [16, 41, 27];
  const to = [40, 128, 78];
  return `rgb(${from.map((value, index) => Math.round(value + (to[index] - value) * share)).join(" ")})`;
}

function discSvg() {
  const slices = SLICES.map((off, index) => {
    const middle = index * STEP;
    const main = off === MAIN;
    return `<g class="wg-slice ${main ? "wg-slice-main" : ""}" data-off="${off}">
      <path d="M200 200L${point(166, middle - STEP / 2)}A166 166 0 0 1 ${point(166, middle + STEP / 2)}Z" fill="${main ? "url(#wgGold)" : sliceColour(off)}"/>
      <text x="200" y="${main ? 92 : 86}" transform="rotate(${middle} 200 200)">${off}<tspan>%</tspan></text>
    </g>`;
  }).join("");
  const pegs = SLICES.map((_, index) => {
    const [x, y] = point(163, (index + 0.5) * STEP).split(" ");
    return `<circle cx="${x}" cy="${y}" r="4.2"/>`;
  }).join("");
  return `<svg viewBox="0 0 400 400" aria-hidden="true" focusable="false">
    <defs><radialGradient id="wgGold" gradientUnits="userSpaceOnUse" cx="200" cy="200" r="166">
      <stop offset="0.2" stop-color="#e09a1f"/><stop offset="1" stop-color="#ffdc6b"/></radialGradient></defs>
    ${slices}<g class="wg-pegs">${pegs}</g></svg>`;
}

// The Pro flame from the site's own navigation, so the wheel is recognisably about Pro.
const FLAME = '<path fill="#ff4d2e" d="M13 1.4c-.5 2.6.3 4.2 1.6 5.6 1.7 1.8 3.7 3.5 3.7 6.6 0 3.6-2.9 6.6-6.4 6.6s-6.4-3-6.4-6.6c0-2.3 1-4.2 2.5-5.8-.3 1.7 0 3.1 1 3.8.7.5 1.6.1 1.7-.8.1-.7-.1-1.6-.3-2.6-.5-2.7.6-5 2.6-6.8Z"/><path fill="#ffc21a" d="M12.2 11.9c1.1 1.2 1.8 2.2 1.8 3.5 0 1.8-1.4 3.2-3.1 3.2-1.6 0-2.9-1.3-2.9-3 0-1 .4-1.9 1.1-2.7.1.9.5 1.5 1.2 1.5.8 0 1.2-.7 1.2-1.7 0-.5.2-.8.7-.8Z"/>';

function frameSvg() {
  const bulbs = Array.from({ length: 24 }, (_, index) => {
    const [x, y] = point(182, index * 15 + 7.5).split(" ");
    return `<circle cx="${x}" cy="${y}" r="4.6"/>`;
  }).join("");
  return `<svg viewBox="0 0 400 400" aria-hidden="true" focusable="false">
    <circle class="wg-rim" cx="200" cy="200" r="182"/>
    <circle class="wg-rim-line" cx="200" cy="200" r="197"/>
    <circle class="wg-rim-line" cx="200" cy="200" r="167"/>
    <g class="wg-bulbs">${bulbs}</g>
    <circle class="wg-hub" cx="200" cy="200" r="41"/>
    <g transform="translate(173.5 176) scale(2.2)">${FLAME}</g>
    <g class="wg-pointer"><path d="M200 58 181 13a7 7 0 0 1 6.500-9.700h25a7 7 0 0 1 6.500 9.700Z"/></g>
  </svg>`;
}

// --- confetti --------------------------------------------------------------------------------

const CONFETTI = ["#72ffab", "#32c86b", "#f2cf5b", "#ffc21a", "#ff4d2e", "#eff8ee", "#7ee8c8"];

/** About four seconds of paper from both lower corners and from the wheel. Drawn on a canvas
 *  inside the dialog, because a modal dialog is above everything else on the page. */
function throwConfetti(dialog, wheel) {
  const canvas = h("canvas", { class: "wg-confetti", "aria-hidden": "true" });
  const pen = canvas.getContext("2d");
  if (!pen) return;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = width * scale;
  canvas.height = height * scale;
  pen.scale(scale, scale);
  dialog.append(canvas);

  const box = wheel.getBoundingClientRect();
  const reach = Math.sqrt(height) * 42;
  const burst = (count, x, y, towards, spread, wait) => Array.from({ length: count }, () => {
    const angle = ((towards + (Math.random() - 0.5) * spread) * Math.PI) / 180;
    const speed = reach * (0.45 + Math.random() * 0.75);
    return {
      wait, x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 6 + Math.random() * 7,
      round: Math.random() < 0.25,
      turn: Math.random() * 6.3,
      turning: (Math.random() - 0.5) * 9,
      flip: Math.random() * 6.3,
      flipping: 5 + Math.random() * 8,
      colour: CONFETTI[Math.floor(Math.random() * CONFETTI.length)],
    };
  });
  const edge = Math.min(40, width * 0.04);
  const pieces = [
    ...burst(70, box.left + box.width / 2, box.top + box.height / 2, -90, 300, 0),
    ...burst(60, -edge, height * 0.9, -58, 38, 0.12),
    ...burst(60, width + edge, height * 0.9, -122, 38, 0.12),
    ...burst(45, -edge, height * 0.75, -48, 40, 0.75),
    ...burst(45, width + edge, height * 0.75, -132, 40, 0.75),
  ];

  let last = performance.now();
  let age = 0;
  const frame = (now) => {
    const passed = Math.min(0.1, (now - last) / 1000);
    last = now;
    age += passed;
    pen.clearRect(0, 0, width, height);
    pen.globalAlpha = Math.max(0, Math.min(1, (4.6 - age) / 0.9));
    let alive = false;
    for (const piece of pieces) {
      if (age < piece.wait) { alive = true; continue; }
      const air = Math.exp(-1.9 * passed);
      piece.vx *= air;
      piece.vy = piece.vy * air + 720 * passed;
      piece.x += piece.vx * passed;
      piece.y += piece.vy * passed;
      piece.turn += piece.turning * passed;
      piece.flip += piece.flipping * passed;
      if (piece.y > height + 20) continue;
      alive = true;
      pen.save();
      pen.translate(piece.x, piece.y);
      pen.rotate(piece.turn);
      pen.scale(1, Math.cos(piece.flip));
      pen.fillStyle = piece.colour;
      if (piece.round) {
        pen.beginPath();
        pen.arc(0, 0, piece.size / 2, 0, 6.3);
        pen.fill();
      } else {
        pen.fillRect(-piece.size / 2, -piece.size / 3, piece.size, piece.size / 1.5);
      }
      pen.restore();
    }
    if (alive && age < 4.6 && canvas.isConnected) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

// --- the popup -------------------------------------------------------------------------------

/**
 * Open the wheel.
 *
 * @param {object}   options
 * @param {object}   options.milestone  from milestones.js; its label is in the heading
 * @param {number}  [options.off]       a discount already spun: 0 starts with the first spin,
 *                                      10 offers the second, 75 goes straight to the plans
 * @param {boolean} [options.preview]   look, do not touch (see the top of this file)
 * @param {Function} [options.onChange] the gift in this browser changed, or the popup closed
 * @param {Function} [options.onHaveKey] "I already have Pro" was pressed
 */
export function openWheel({ milestone, off = 0, preview = false, onChange, onHaveKey } = {}) {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const disc = h("div", { class: "wg-disc", html: discSvg() });
  const wheel = h("div", { class: "wg-wheel", onclick: () => spinButton?.click() },
    disc, h("div", { class: "wg-frame", html: frameSvg() }));
  const pointer = wheel.querySelector(".wg-pointer");
  const status = h("p", { class: "wg-hidden", role: "status" });
  const side = h("div", { class: "wg-side" });
  // Only the body scrolls, so on a small screen the cross stays where it is.
  const body = h("div", { class: "wg-body" },
    preview ? h("p", { class: "wg-preview" }, "Preview: nothing is saved or charged") : null,
    h("div", { class: "wg-stage" }, wheel), side);
  const dialog = h("dialog", { class: "wg", "aria-labelledby": "wgTitle" },
    h("button", { type: "button", class: "wg-close", "aria-label": "Close", onclick: () => dialog.close() }, "×"),
    body, status);
  const gone = new AbortController();
  let spinButton = null;
  let angle = 0;

  const turn = (degrees) => {
    angle = degrees;
    disc.style.transform = `rotate(${degrees}deg)`;
  };

  /** Everything on the right, replaced at once. The heading takes the focus, so a screen reader
   *  hears the result, and Enter pressed once too often buys nothing. */
  const say = (...content) => {
    spinButton = null;
    clear(side).append(...content.flat().filter(Boolean));
    wheel.classList.toggle("can-spin", Boolean(side.querySelector("[data-spin]")));
    spinButton = side.querySelector("[data-spin]");
    body.scrollTop = 0;
    side.querySelector("h2")?.focus({ preventScroll: true });
  };
  const heading = (small, big) => [
    h("p", { class: "wg-eyebrow" }, small),
    h("h2", { id: "wgTitle", tabindex: "-1" }, big),
  ];
  const spinAction = (label, number) => h("button", {
    type: "button", class: "primary-button", "data-spin": String(number), autofocus: number === 0, onclick: () => spin(number),
  }, label);

  // --- the wheel turns ---

  function stopOn(value, number) {
    const lean = (Math.random() - 0.5) * STEP * 0.55;
    if (calm) {
      turn(restingAngle(angle, value) % 360);
      return new Promise((resolve) => setTimeout(resolve, 500));
    }
    const from = angle;
    const distance = restingAngle(from, value, number ? 7 : 5, lean) - from;
    const length = number ? 6200 : 4800;
    return new Promise((resolve) => {
      const start = performance.now();
      let before = from;
      let over = false;
      const finish = () => {
        if (over) return;
        over = true;
        clearTimeout(late);
        turn((from + distance) % 360);
        pointer.style.transform = "";
        resolve();
      };
      // A tab in the background gets no animation frames; the result must not wait for it.
      const late = setTimeout(finish, length + 600);
      const frame = (now) => {
        if (over) return;
        const time = Math.max(0, Math.min(1, (now - start) / length));
        turn(from + distance * rollOut(time));
        // The pointer is flicked aside by each peg and falls back before the next one.
        const pace = angle - before;
        before = angle;
        const sincePeg = (((angle + STEP / 2) % STEP) + STEP) % STEP;
        pointer.style.transform = `rotate(${-22 * Math.max(0, 1 - sincePeg / 11) * Math.min(1, pace / 1.2)}deg)`;
        if (time >= 1) finish();
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }

  async function spin(number) {
    if (dialog.classList.contains("is-spinning")) return;
    if (!preview) {
      recordSpin(number);
      if (number) trackSite("wheel_won");
      else trackSite("wheel_spin");
    }
    dialog.classList.remove("is-result", "is-main");
    dialog.classList.add("is-spinning");
    for (const button of side.querySelectorAll("button")) button.disabled = true;
    wheel.classList.remove("can-spin");
    body.scrollTop = 0;  // on a phone the button can be a screen below the wheel
    status.textContent = "The wheel is spinning.";
    await stopOn(SPINS[number], number);
    status.textContent = "";
    dialog.classList.remove("is-spinning");
    if (!dialog.open) return;
    mark(SPINS[number]);
    if (number) mainGift({ fresh: true });
    else firstResult();
    onChange?.();
  }

  /** Light up the slice the pointer is on. */
  function mark(value) {
    dialog.classList.add("is-result");
    dialog.classList.toggle("is-main", value === MAIN);
    for (const slice of disc.querySelectorAll(".wg-slice")) slice.classList.toggle("is-on", Number(slice.dataset.off) === value);
  }

  // --- what the right-hand side says ---

  function intro() {
    say(
      heading(`${milestone.label} of team building`, "You have a free spin"),
      h("p", { class: "wg-text" }, "Thank you for sticking with the Team Builder. Spin the wheel for a discount on Pro. It lasts for as long as you keep the plan."),
      h("div", { class: "wg-actions" }, spinAction("Spin the wheel", 0)),
      h("p", { class: "wg-note" }, "Pro makes Team Evaluation, Auto Build, the Tournament Test and the Solver unlimited, and adds Live Mode in the Companion app."),
      haveKey());
  }

  function firstResult() {
    const value = SPINS[0];
    say(
      heading("First spin", `${value}% off Pro`),
      h("p", { class: "wg-text" }, `Put your ${value}% on a plan now, or take your second free spin. You keep the better of the two.`),
      h("div", { class: "wg-actions" },
        spinAction("Spin again for free", 1),
        h("button", { type: "button", class: "ghost-button", onclick: () => firstPlans() }, `Use my ${value}% now`)));
  }

  function firstPlans() {
    const value = SPINS[0];
    say(
      heading("First spin", `${value}% off Pro`),
      h("p", { class: "wg-text" }, `Pick a plan. The ${value}% stays on it for as long as you keep it.`),
      planCards(value),
      h("div", { class: "wg-actions wg-actions-quiet" },
        h("button", { type: "button", class: "wg-link", "data-spin": "1", onclick: () => spin(1) }, "Take my second free spin instead")));
  }

  function mainGift({ fresh = false } = {}) {
    say(
      heading(fresh ? "Second spin: the main gift" : "Your main gift", `${MAIN}% off Pro`),
      h("p", { class: "wg-text" }, `It goes on the plan you pick next, and it stays for as long as you keep that plan.`),
      planCards(MAIN),
      h("div", { class: "wg-actions wg-actions-quiet" },
        h("button", { type: "button", class: "wg-link", onclick: () => dialog.close() }, "Decide later"),
        preview ? h("button", { type: "button", class: "wg-link", onclick: startOver }, "Play it again") : null),
      h("p", { class: "wg-note" }, `If you decide later, your ${MAIN}% waits in this browser, under "${MAIN}% off" in the toolbar.`));
    if (fresh && !calm) throwConfetti(dialog, wheel);
  }

  function haveKey() {
    if (!onHaveKey) return null;
    return h("button", { type: "button", class: "wg-link", onclick: () => { dialog.close(); onHaveKey(); } }, "I already have Pro");
  }

  function startOver() {
    dialog.classList.remove("is-result", "is-main");
    intro();
  }

  // --- the plans ---

  function planCards(value) {
    const message = h("p", { class: "wg-message", role: "alert" });
    const cards = Object.keys(PLANS).map((plan) => {
      const { cents, per } = PLANS[plan];
      const now = discountedCents(plan, value);
      const go = h("span", { class: "wg-plan-go" }, `Choose ${plan}`);
      const card = h("button", {
        type: "button", class: "wg-plan",
        "aria-label": `Pro ${plan} for ${euros(now)} a ${per} instead of ${euros(cents)}, after 7 days free`,
        onclick: () => choose(plan, value, { card, cards, go, message }),
      },
      h("span", { class: "wg-plan-name" }, `Pro ${plan}`),
      h("span", { class: "wg-plan-price" }, h("s", {}, euros(cents)), h("strong", {}, euros(now)), h("small", {}, `a ${per}`),
        h("small", { class: "wg-plan-trial" }, "after 7 days free")),
      go);
      return card;
    });
    return h("div", { class: "wg-buy" },
      h("div", { class: "wg-plans" }, cards),
      message,
      h("p", { class: "wg-note" }, "Cancel any time. The discount ends when the plan does. ",
        h("a", { class: "wg-keep", href: "/pro-tool/plans/?from=wheel", target: "_blank", rel: "noopener" }, "What Pro includes")));
  }

  async function choose(plan, value, { card, cards, go, message }) {
    if (preview) {
      message.textContent = `Preview: a visitor now goes to Stripe's checkout, with ${value}% off already on the ${plan} plan.`;
      return;
    }
    const label = go.textContent;
    const wait = (busy) => {
      for (const each of cards) each.disabled = busy;
      card.setAttribute("aria-busy", String(busy));
      go.textContent = busy ? "Opening…" : label;
    };
    message.textContent = "";
    wait(true);
    // Coming back from Stripe with the back button can restore this page exactly as it was left.
    addEventListener("pageshow", (event) => { if (event.persisted) wait(false); }, { signal: gone.signal });
    try {
      const url = await claimGift({ plan, off: value, from: "builder" });
      trackSite("checkout");
      location.assign(url);
    } catch (error) {
      wait(false);
      message.textContent = error.message;
      if (!error.gone) return;
      // Used in another tab, or the offer is over: nothing here may promise a discount any more.
      say(
        heading("Milestone wheel", "Nothing left to claim"),
        h("p", { class: "wg-text" }, error.message),
        h("div", { class: "wg-actions" }, h("button", { type: "button", class: "ghost-button", onclick: () => dialog.close() }, "Close")));
      onChange?.();
    }
  }

  // --- open ---

  dialog.addEventListener("close", () => {
    gone.abort();
    document.body.classList.remove("bd-modal-open");
    dialog.remove();
    onChange?.();
  });
  if (off === MAIN) {
    turn(restingAngle(0, MAIN));
    mark(MAIN);
    mainGift();
  } else if (off) {
    turn(restingAngle(0, off));
    mark(off);
    firstResult();
  } else {
    turn(restingAngle(0, SLICES[2]));
    intro();
  }
  document.body.append(dialog);
  document.body.classList.add("bd-modal-open");
  dialog.showModal();
  if (!preview && !off) {
    wheelShown(milestone);
    trackSite("wheel");
    onChange?.();
  }
  return dialog;
}
