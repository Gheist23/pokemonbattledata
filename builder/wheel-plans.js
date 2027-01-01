// The plans page, for somebody with a discount from the milestone wheel waiting in this browser
// (wheel-gift.js): both Pro cards show the price they will really pay, and their buttons open a
// checkout that charges it. For the main gift this is the only page that says so.
//
// Everybody else gets the page exactly as it is written: this file reads one localStorage key,
// finds nothing and stops. It is a module of its own, beside the page's inline script, so that a
// fault in here can never take the ordinary payment links down with it.
//
// ONCE A CARD SHOWS THE LOWER PRICE, NOTHING ON IT MAY LEAD TO THE FULL ONE. That is why the
// Payment Link is taken off the button and not only overridden on click -- a middle click or
// "open in new tab" would follow the address -- and why a checkout that cannot be opened says so
// and stays put instead of falling back to the ordinary link.

import { PLANS, discountedCents, euros } from "./milestones.js";
import { isPro } from "./pro.js";
import { claimGift, waitingGift } from "./wheel-gift.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function showDiscount(off) {
  const cards = [];
  for (const [plan, { cents, per }] of Object.entries(PLANS)) {
    const button = document.querySelector(`a[data-plan="${plan}"]`);
    const card = button?.closest(".plan-card");
    const amount = card?.querySelector(".plan-amount");
    const note = card?.querySelector(".plan-price-note");
    if (!amount || !note) return;  // the page has changed shape: leave it alone
    cards.push({ plan, per, was: euros(cents), now: euros(discountedCents(plan, off)), button, amount, note });
  }

  // The sentence at the top of the page quotes both prices too.
  const terms = document.querySelector(".hero-terms strong");
  const now = (plan) => cards.find((card) => card.plan === plan).now;
  if (terms) terms.textContent = `Free for 7 days, then ${now("monthly")} a month or ${now("yearly")} a year with your ${off}% off.`;

  for (const card of cards) {
    const was = element("s", "wg-was");
    was.append(element("span", "wg-hidden", "instead of "), card.was);
    card.amount.before(was);
    card.amount.textContent = card.now;
    card.note.textContent = `${off}% off, for as long as you keep this plan`;
    const label = `Start free, then ${card.now} a ${card.per}`;
    const message = element("p", "wg-message");
    message.setAttribute("role", "alert");
    card.button.after(message);
    card.button.textContent = label;
    card.button.setAttribute("href", "#planCards");
    card.button.addEventListener("click", async (event) => {
      event.preventDefault();
      if (card.button.getAttribute("aria-busy") === "true") return;
      const wait = (busy) => {
        card.button.setAttribute("aria-busy", String(busy));
        card.button.textContent = busy ? "Opening checkout…" : label;
      };
      message.textContent = "";
      wait(true);
      addEventListener("pageshow", (back) => { if (back.persisted) wait(false); }, { once: true });
      try {
        location.assign(await claimGift({ plan: card.plan, off, from: "plans" }));
      } catch (error) {
        wait(false);
        message.textContent = error.gone ? `${error.message} Reload the page for the regular price.` : error.message;
      }
    });
  }

  const banner = element("p", "wg-banner");
  banner.append(
    element("strong", "", `Your ${off}% off is on both Pro plans below.`),
    element("span", "", "It goes on the plan you choose and stays on it for as long as you keep that plan. Both still start with 7 days free."),
  );
  document.querySelector("#planCards .plan-grid")?.before(banner);
}

const gift = isPro() ? null : waitingGift();
if (gift?.off) showDiscount(gift.off);
