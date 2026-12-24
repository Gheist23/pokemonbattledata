// Enough of Stripe for functions/api/wheel, in memory: the four things it asks for and nothing
// else. Used by tests/run-wheel.mjs and by the local server (tests/dev-server.mjs), so what is
// clicked through by hand and what the suite checks are the same stand-in.
//
// IT IS STRICT ON PURPOSE. A stub that says yes to everything proves nothing about a request, so
// this one answers the way Stripe's reference says Stripe does: an unknown parameter is an
// error, a coupon that was never made is an error, `line_items` is only there when it was asked
// for, and a checkout can only be expired while it is open.
//
// Not deployed: tests/ is in deploy.mjs's devOnlyPaths.

const SESSION_PARAMS = [
  "mode", "line_items[0][price]", "line_items[0][quantity]", "discounts[0][coupon]",
  "client_reference_id", "success_url", "cancel_url", "payment_method_collection",
  "billing_address_collection", "automatic_tax[enabled]", "tax_id_collection[enabled]",
  "consent_collection[terms_of_service]", "subscription_data[trial_period_days]",
  "subscription_data[trial_settings][end_behavior][missing_payment_method]",
];
const SESSION_PATTERNS = [
  /^metadata\[\w+\]$/, /^subscription_data\[metadata\]\[\w+\]$/,
  /^custom_text\[(?:after_submit|submit|shipping_address|terms_of_service_acceptance)\]\[message\]$/,
];

export function paymentLink(id, url, cents, interval, more = {}) {
  return {
    id, object: "payment_link", active: true, url,
    automatic_tax: { enabled: true, liability: { type: "self" } },
    billing_address_collection: "auto",
    consent_collection: null,
    custom_text: { after_submit: null, shipping_address: null, submit: null, terms_of_service_acceptance: null },
    payment_method_collection: "always",
    tax_id_collection: { enabled: false, required: "never" },
    subscription_data: { description: null, metadata: {}, trial_period_days: 7, trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } } },
    line_items: { object: "list", data: [{ id: `li_${id}`, quantity: 1, price: { id: `price_${id}`, currency: "eur", unit_amount: cents, recurring: { interval, interval_count: 1 } } }] },
    ...more,
  };
}

/**
 * @param {object}   options
 * @param {object[]} options.links     active payment links, from paymentLink()
 * @param {Function} [options.checkoutUrl]  session id -> the address the buyer is sent to
 */
export function stripeStub({ links, checkoutUrl = (id) => `https://checkout.stripe.com/c/pay/${id}` }) {
  const stub = { links, coupons: new Map(), sessions: new Map(), calls: [], down: false };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const refuse = (status, code, message, param) => answer({ error: { type: "invalid_request_error", code, message, param } }, status);

  function createSession(form) {
    for (const key of form.keys()) {
      if (!SESSION_PARAMS.includes(key) && !SESSION_PATTERNS.some((pattern) => pattern.test(key))) {
        return refuse(400, "parameter_unknown", `Received unknown parameter: ${key}`, key);
      }
    }
    const coupon = form.get("discounts[0][coupon]");
    if (coupon && !stub.coupons.has(coupon)) return refuse(400, "resource_missing", `No such coupon: '${coupon}'`, "discounts[0][coupon]");
    const price = form.get("line_items[0][price]");
    const known = links.flatMap((link) => link.line_items.data).find((item) => item.price.id === price);
    if (!known) return refuse(400, "resource_missing", `No such price: '${price}'`, "line_items[0][price]");
    if (String(form.get("client_reference_id") || "").length > 200) return refuse(400, "parameter_invalid_string_length", "too long");
    const id = `cs_live_stub${String(stub.sessions.size + 1).padStart(12, "0")}`;
    const session = { id, object: "checkout.session", status: "open", url: checkoutUrl(id), form: Object.fromEntries(form), price: known.price };
    stub.sessions.set(id, session);
    return answer(session);
  }

  stub.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    const method = init.method || "GET";
    const path = url.pathname.replace(/^\/v1\//, "");
    const form = new URLSearchParams(init.body || "");
    stub.calls.push(`${method} ${path}`);
    if (stub.down) throw new TypeError("fetch failed");
    if (!/^Bearer \S+$/.test(init.headers?.Authorization || "")) return refuse(401, "api_key_missing", "You did not provide an API key.");

    if (method === "GET" && path === "payment_links") {
      const expanded = url.searchParams.getAll("expand[]").includes("data.line_items");
      const data = links.filter((link) => link.active).map((link) => (expanded ? link : { ...link, line_items: undefined }));
      return answer({ object: "list", data, has_more: false });
    }
    const items = path.match(/^payment_links\/(\w+)\/line_items$/);
    if (method === "GET" && items) return answer(links.find((link) => link.id === items[1])?.line_items || { data: [] });

    if (method === "POST" && path === "coupons") {
      const id = form.get("id");
      if (stub.coupons.has(id)) return refuse(400, "resource_already_exists", `Coupon already exists: ${id}`, "id");
      if (String(form.get("name") || "").length > 40) return refuse(400, "parameter_invalid_string_length", "name", "name");
      const coupon = { id, object: "coupon", name: form.get("name"), percent_off: Number(form.get("percent_off")), duration: form.get("duration"), valid: true };
      stub.coupons.set(id, coupon);
      return answer(coupon);
    }
    const coupon = path.match(/^coupons\/([\w-]+)$/);
    if (method === "GET" && coupon) return stub.coupons.has(coupon[1]) ? answer(stub.coupons.get(coupon[1])) : refuse(404, "resource_missing", `No such coupon: '${coupon[1]}'`, "coupon");

    if (method === "POST" && path === "checkout/sessions") return createSession(form);
    const one = path.match(/^checkout\/sessions\/(\w+)(\/expire)?$/);
    if (one) {
      const session = stub.sessions.get(one[1]);
      if (!session) return refuse(404, "resource_missing", `No such checkout.session: ${one[1]}`, "session");
      if (method === "GET" && !one[2]) return answer(session);
      if (method === "POST" && one[2]) {
        if (session.status !== "open") return refuse(400, "", "Only Checkout Sessions with a status in [\"open\"] can be expired.");
        Object.assign(session, { status: "expired", url: null });
        return answer(session);
      }
    }
    return refuse(404, "", `Unrecognized request URL (${method}: /v1/${path}).`);
  };
  return stub;
}
