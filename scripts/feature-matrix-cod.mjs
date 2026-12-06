// HTTP steps of the cash-on-delivery matrix modes (ADRs 0063 and 0066; scripts/feature-matrix-cod.sh starts the API and checks the
// database). Test only: talks to the API on 127.0.0.1 through its public and admin routes, never to the database.
// Usage: node scripts/feature-matrix-cod.mjs <on|off-prepare|off-drain|ineligible|manual-prepare|manual-complete|nova-post-profile> <port> <state file>
// The admin's credentials come from MATRIX_COD_ADMIN_EMAIL and MATRIX_COD_ADMIN_PASSWORD (never argv, never printed);
// MATRIX_COD_TTL_HOURS is the ORDER_COD_DISPATCH_TTL_HOURS the API was started with.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [phase, port, stateFile] = process.argv.slice(2);
if (!/^\d{1,5}$/.test(port ?? "") || stateFile === undefined) {
  throw new Error("usage: feature-matrix-cod.mjs <phase> <port> <state file>");
}
const base = `http://127.0.0.1:${port}`;

/** The test fixture's screwdriver (seeds/src/test-fixture): 18 900 UAH minor units, 120 on hand, no options. */
const PRODUCT_SLUG = "demo-screwdriver";
const ADDRESS = { countryCode: "UA", city: "Київ", line1: "вул. Хрещатик 1", postalCode: "01001" };
const PARCEL = {
  weightGrams: 1200,
  lengthMm: 300,
  widthMm: 200,
  heightMm: 100,
  description: "Matrix",
};

/** A cookie jar over fetch; every call sends the CSRF header the store and admin routes ask for. */
class Session {
  #cookies = new Map();

  async send(method, path, { body, headers = {} } = {}) {
    const cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await globalThis.fetch(`${base}${path}`, {
      method,
      headers: {
        "x-fluxkit-csrf": "1",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie === "" ? {} : { cookie }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const header of response.headers.getSetCookie()) {
      const [name, value] = header.split(";")[0].split("=");
      this.#cookies.set(name, value);
    }
    const text = await response.text();
    return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
  }
}

function expectStatus(result, status, label) {
  assert.equal(result.status, status, `${label}: ${JSON.stringify(result.body)}`);
  console.log(`${label} -> HTTP ${result.status}`);
  return result.body;
}

function expectRule(result, rule, label) {
  const body = expectStatus(result, 409, label);
  assert.equal(body.code, "rule_violation", label);
  assert.equal(body.rule, rule, `${label}: ${JSON.stringify(body)}`);
  console.log(`${label}: rule ${rule}`);
}

async function signIn() {
  const admin = new Session();
  const email = process.env.MATRIX_COD_ADMIN_EMAIL;
  const password = process.env.MATRIX_COD_ADMIN_PASSWORD;
  assert.ok(email && password, "MATRIX_COD_ADMIN_EMAIL and MATRIX_COD_ADMIN_PASSWORD must be set");
  expectStatus(
    await admin.send("POST", "/admin/auth/login", { body: { email, password } }),
    200,
    "admin sign-in",
  );
  return admin;
}

/** An active address method (flat 0) of `providerCode`; `expected` other than 201 asserts the refusal's rule. */
async function createMethod(
  admin,
  { providerCode, codEnabled, codMode, kind = "address" },
  expected = 201,
) {
  const code = `matrix_${kind}_${String(providerCode)}_${codMode ?? (codEnabled ? "cod" : "plain")}_${Date.now().toString(36)}`;
  const result = await admin.send("POST", "/admin/shipping/methods", {
    body: {
      code,
      title: { uk: "Матриця", en: "Matrix" },
      kind,
      providerCode,
      pricing: { type: "flat", amount: 0 },
      countryCodes: ["UA"],
      isActive: true,
      codEnabled,
      codMode,
    },
  });
  const label = `create method ${kind}/${String(providerCode)} codEnabled=${String(codEnabled)} codMode=${codMode ?? "default"}`;
  if (expected === 201) return expectStatus(result, 201, label);
  expectRule(result, expected, label);
  return undefined;
}

/** A guest cart of `quantity` screwdrivers; `total` is its subtotal (the methods here are free). */
async function cart(quantity) {
  const store = new Session();
  const product = expectStatus(
    await store.send("GET", `/store/products/${PRODUCT_SLUG}?locale=en`),
    200,
    "product",
  );
  const [variant] = product.variants;
  const added = await store.send("POST", "/store/cart/items", {
    body: { variantId: variant.id, quantity },
  });
  const body = expectStatus(added, 200, `cart of ${String(quantity)}`);
  assert.equal(body.total.amount, variant.price.amount * quantity, "the cart total");
  return { store, total: body.total.amount };
}

function discover(shopper, method) {
  return shopper.store.send("POST", "/store/checkout/payment-methods", {
    body:
      method === undefined
        ? {}
        : { shipping: { methodCode: method.code }, shippingAddress: ADDRESS },
  });
}

function place(shopper, method, paymentMethod) {
  return shopper.store.send("POST", "/store/checkout", {
    headers: { "idempotency-key": randomUUID() },
    body: {
      email: `matrix-cod-${randomUUID()}@example.test`,
      phone: "+380501234567",
      firstName: "Matrix",
      lastName: "Shopper",
      shippingAddress: ADDRESS,
      expectedTotal: { amount: shopper.total, currency: "UAH" },
      shipping: { methodCode: method.code },
      ...(paymentMethod === undefined ? {} : { paymentMethod }),
    },
  });
}

/** Places a COD order of one screwdriver and returns its admin id, number and total. */
async function placeCod(admin, method, discoveredShopper) {
  const shopper = discoveredShopper ?? (await cart(1));
  const placed = expectStatus(await place(shopper, method, "cod"), 201, "place cod");
  assert.equal(placed.order.paymentMethod, "cod");
  assert.equal(placed.order.payment.canPay, false, "a COD order has no online payment");
  const list = expectStatus(
    await admin.send("GET", `/admin/orders?q=${encodeURIComponent(placed.order.number)}`),
    200,
    "find order",
  );
  const [summary] = list.items.filter((item) => item.number === placed.order.number);
  assert.ok(summary, "the placed order is listed");
  if (method.codMode === "manual") assert.equal(summary.codCollection, "manual");
  return { id: summary.id, number: placed.order.number, total: shopper.total };
}

function adminOrder(admin, order) {
  return admin
    .send("GET", `/admin/orders/${order.id}`)
    .then((r) => expectStatus(r, 200, "admin order"));
}

/** The COD label: the carrier is asked for the order total and its echo is stored. */
async function label(admin, order) {
  const result = await admin.send("POST", `/admin/orders/${order.id}/shipments`, { body: PARCEL });
  const { shipment, failure } = expectStatus(result, 201, "COD label");
  assert.equal(failure, null);
  assert.equal(shipment.status, "created");
  assert.deepEqual(
    shipment.cod,
    { amount: order.total, currency: "UAH" },
    "COD claim = order total",
  );
  assert.deepEqual(shipment.codConfirmed, shipment.cod, "the carrier's echo is stored");
  assert.equal(shipment.operation, null, "no open carrier claim");
  return shipment;
}

async function dispatch(admin, order, shipment) {
  const result = await admin.send("POST", `/admin/orders/${order.id}/mark-fulfilled`);
  const view = expectStatus(result, 200, "COD dispatch");
  assert.equal(view.status, "fulfilled_unpaid");
  assert.equal(view.codShipmentId, shipment.id);
}

async function settle(admin, order) {
  const body = {
    payoutReference: `MATRIX-${order.number}`,
    gross: { amount: order.total, currency: "UAH" },
  };
  const view = expectStatus(
    await admin.send("POST", `/admin/orders/${order.id}/cod-settlement`, { body }),
    200,
    "COD settlement",
  );
  assert.equal(view.status, "fulfilled");
  assert.equal(view.codPayout?.payoutReference, body.payoutReference);
  assert.deepEqual(view.codPayout?.gross, body.gross);
  const replay = await admin.send("POST", `/admin/orders/${order.id}/cod-settlement`, { body });
  assert.equal(expectStatus(replay, 200, "COD settlement replay").status, "fulfilled");
}

function codEntries(answer) {
  return {
    methods: answer.methods.filter((entry) => entry.code === "cod"),
    reasons: answer.reasons.filter((entry) => entry.code === "cod"),
  };
}

async function on() {
  const admin = await signIn();
  const method = await createMethod(admin, { providerCode: "fake", codEnabled: true });
  const answer = expectStatus(await discover(await cart(1), method), 200, "discovery");
  assert.deepEqual(
    answer.methods,
    [{ code: "cod", kind: "cod", labelKey: "payment.method.cod" }],
    "only cod",
  );
  assert.equal(answer.manualFallback, false);
  const order = await placeCod(admin, method);
  const placed = await adminOrder(admin, order);
  assert.equal(placed.status, "awaiting_payment");
  const ttlMs = Number(process.env.MATRIX_COD_TTL_HOURS) * 3_600_000;
  assert.equal(
    Date.parse(placed.expiresAt) - Date.parse(placed.placedAt),
    ttlMs,
    "expires_at = placed + TTL",
  );
  const shipment = await label(admin, order);
  await dispatch(admin, order, shipment);
  await settle(admin, order);
  writeFileSync(stateFile, JSON.stringify({ orderId: order.id }));
}

// Only orders are placed while COD is on: the fake carrier's waybill numbers restart with every API process, so every
// label of this mode is made by the second (COD off) process.
async function offPrepare() {
  const admin = await signIn();
  const method = await createMethod(admin, { providerCode: "fake", codEnabled: true });
  const settled = await placeCod(admin, method);
  const closed = await placeCod(admin, method);
  writeFileSync(stateFile, JSON.stringify({ method, settled, closed }));
}

async function offDrain() {
  const { method, settled, closed } = JSON.parse(readFileSync(stateFile, "utf8"));
  const admin = await signIn();
  const shopper = await cart(1);
  const answer = expectStatus(await discover(shopper, method), 200, "discovery with COD off");
  assert.deepEqual(
    codEntries(answer),
    { methods: [], reasons: [] },
    "COD off: no cod entry, no cod reason",
  );
  assert.equal(
    answer.manualFallback,
    true,
    "COD off and no online provider: the manual fallback, as before COD",
  );
  expectRule(
    await place(shopper, method, "cod"),
    "payment_method_unavailable",
    "place cod with COD off",
  );
  // Draining: both orders placed while COD was on still get their label and dispatch; one settles, one is closed.
  for (const order of [settled, closed]) {
    await dispatch(admin, order, await label(admin, order));
  }
  await settle(admin, settled);
  const closure = {
    disposition: "lost",
    reason: "Matrix: parcel lost",
    evidenceReference: `MATRIX-${closed.number}`,
  };
  const view = expectStatus(
    await admin.send("POST", `/admin/orders/${closed.id}/cod-closure`, { body: closure }),
    200,
    "COD closure",
  );
  assert.equal(view.status, "cancelled");
  assert.equal(view.codClosureDisposition, "lost");
  assert.equal(view.codPayout, null);
  writeFileSync(stateFile, JSON.stringify({ orderIds: [settled.id, closed.id] }));
}

async function ineligible() {
  const admin = await signIn();
  const cod = await createMethod(admin, { providerCode: "fake", codEnabled: true });
  const plain = await createMethod(admin, { providerCode: "fake", codEnabled: false });
  await assertNovaPostProfileGate(admin);
  await createMethod(admin, { providerCode: null, codEnabled: true }, "carrier_no_cod");
  await createMethod(
    admin,
    { providerCode: null, codEnabled: true, kind: "store_pickup" },
    "store_pickup",
  );
  const moved = await admin.send("PATCH", `/admin/shipping/methods/${cod.id}`, {
    body: { providerCode: "nova_post" },
  });
  expectRule(moved, "carrier_no_cod", "move a COD method to a carrier without COD");

  const one = await cart(1);
  const eligible = expectStatus(await discover(one, cod), 200, "discovery, eligible");
  assert.equal(codEntries(eligible).methods.length, 1, "the eligible order lists cod");
  const notCod = expectStatus(
    await discover(one, plain),
    200,
    "discovery, method without codEnabled",
  );
  assert.deepEqual(notCod.methods, [], "a COD-only shop offers nothing else");
  assert.equal(
    notCod.manualFallback,
    false,
    "an ineligible COD order never falls back to manual payment",
  );
  assert.deepEqual(codEntries(notCod).reasons, [{ code: "cod", reason: "shipping_not_cod" }]);
  expectRule(
    await place(one, plain, "cod"),
    "payment_method_unavailable",
    "place cod, method without codEnabled",
  );
  expectRule(
    await place(one, plain),
    "payment_method_required",
    "place without paymentMethod, COD-only shop",
  );

  const three = await cart(3);
  const overCap = expectStatus(await discover(three, cod), 200, "discovery above the cap");
  assert.deepEqual(codEntries(overCap).reasons, [{ code: "cod", reason: "cod_amount_limit" }]);
  expectRule(await place(three, cod, "cod"), "cod_amount_limit", "place cod above the cap");
}

async function manualPrepare() {
  const admin = await signIn();
  // An address needs no directory lookup. A Nova Post branch needs a provider-resolved pickup point.
  const settings = { providerCode: "nova_post", kind: "address", codEnabled: true };
  await createMethod(admin, { ...settings, codMode: "carrier" }, "carrier_no_cod");
  const method = await createMethod(admin, { ...settings, codMode: "manual" });
  assert.equal(method.codMode, "manual");
  const shopper = await cart(1);
  const answer = expectStatus(await discover(shopper, method), 200, "manual COD discovery");
  assert.deepEqual(answer, {
    methods: [{ code: "cod", kind: "cod", labelKey: "payment.method.cod" }],
    manualFallback: false,
    reasons: [],
  });
  const order = await placeCod(admin, method, shopper);
  const placed = await adminOrder(admin, order);
  assert.equal(placed.status, "awaiting_payment");
  assert.equal(placed.codCollection, "manual");
  const path = `/admin/orders/${order.id}/shipments`;
  expectRule(
    await admin.send("POST", path, { body: PARCEL }),
    "cod_manual_waybill",
    "create an API waybill for a manual COD order",
  );
  const trackingNumber = String(randomInt(10_000_000_000_000, 100_000_000_000_000));
  expectRule(
    await admin.send("POST", `${path}/manual`, {
      body: { trackingNumber, codAmount: { amount: order.total - 1, currency: "UAH" } },
    }),
    "cod_amount_mismatch",
    "record the wrong COD amount",
  );
  writeFileSync(stateFile, JSON.stringify({ orderId: order.id, order, trackingNumber }));
}

async function manualComplete() {
  const { order, trackingNumber } = JSON.parse(readFileSync(stateFile, "utf8"));
  const admin = await signIn();
  const codAmount = { amount: order.total, currency: "UAH" };
  const shipment = expectStatus(
    await admin.send("POST", `/admin/orders/${order.id}/shipments/manual`, {
      body: { trackingNumber, codAmount },
    }),
    201,
    "record the cabinet waybill",
  );
  assert.equal(shipment.origin, "manual");
  assert.equal(shipment.status, "created");
  assert.equal(shipment.providerCode, "nova_post");
  assert.equal(shipment.trackingNumber, trackingNumber);
  assert.equal(shipment.operation, null);
  assert.deepEqual(shipment.cod, codAmount);
  assert.deepEqual(shipment.codConfirmed, codAmount);
  await dispatch(admin, order, shipment);
  await settle(admin, order);
}

/** Exercise the real env-mode adapter and the ID-only response without making any carrier call. */
async function assertNovaPostProfileGate(admin) {
  const settingsPath = "/admin/shipping/providers/nova_post/settings";
  const integrations = await admin.send("GET", "/admin/integrations");
  assert.equal(integrations.status, 200, "list integrations");
  const integration = integrations.body.items.find((row) => row.providerCode === "nova_post");
  assert.ok(integration, "Nova Post ships an installed integration");
  const profilePath = `/admin/integrations/${integration.id}/cod-bank-profile`;
  const before = await admin.send("GET", profilePath);
  assert.equal(before.status, 200, "read the owner profile");
  if (before.body.profile === null) {
    const empty = await admin.send("GET", settingsPath);
    assert.equal(empty.status, 200, "read empty Nova Post settings");
    assert.deepEqual(empty.body.codBankProfile, { status: "missing", versionId: null });
  }
  const saved = await admin.send("PUT", profilePath, {
    body: {
      expectedVersion: before.body.profile?.version ?? 0,
      currentPassword: process.env.MATRIX_COD_ADMIN_PASSWORD,
      contractNumber: "Synthetic matrix agreement",
      merchantTaxId: "0000000137",
      iban: "UA890000000000000000000000000",
      currency: "UAH",
    },
  });
  assert.equal(saved.status, 200, "save synthetic payout profile");
  const ready = await admin.send("GET", settingsPath);
  assert.equal(ready.status, 200, "read Nova Post settings with a saved profile");
  assert.deepEqual(ready.body.codBankProfile, {
    status: "ready",
    versionId: saved.body.profile.id,
  });
  for (const field of ["contractNumber", "merchantTaxId", "iban"]) {
    assert.ok(
      !JSON.stringify(ready.body).includes(saved.body.profile[field]),
      "settings do not echo payout values",
    );
  }
  const updated = await admin.send("PUT", settingsPath, {
    body: {
      settings: {
        senderName: "Synthetic Sender",
        senderPhone: "380501234567",
        senderDivisionId: 1,
        payerDefault: "Recipient",
        defaultParcel: { weightGrams: 500, lengthMm: 100, widthMm: 100, heightMm: 100 },
      },
    },
  });
  assert.equal(updated.status, 200, "replace only freight settings");
  assert.deepEqual(updated.body.codBankProfile, ready.body.codBankProfile);
  await createMethod(admin, { providerCode: "nova_post", codEnabled: true }, "carrier_no_cod");
}

const phases = {
  on,
  "off-prepare": offPrepare,
  "off-drain": offDrain,
  ineligible,
  "manual-prepare": manualPrepare,
  "manual-complete": manualComplete,
  "nova-post-profile": async () => assertNovaPostProfileGate(await signIn()),
};
const run = phases[phase];
if (run === undefined) throw new Error(`unknown phase: ${String(phase)}`);
await run();
console.log(`cod phase ${phase}: OK`);
