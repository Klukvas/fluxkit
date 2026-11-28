import { Injectable, Module, SetMetadata } from "@nestjs/common";
import { PAYMENT_PROVIDER_METADATA, paymentProviderMetadata } from "@fluxkit/core";
import { TestPaymentProvider, testPaymentProviders } from "../test/test-payment-provider.js";
import { createTestCustomer, deleteTestCustomers } from "../test/customer-fixtures.js";
import { reservationsOfOrder, checkoutAs, checkoutBody } from "../test/order-http.js";
import { startApp } from "../test/app.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PaymentWorld } from "../test/payment-world.js";
import { Shopper } from "../test/shopper.js";

describe("payment method intent (real Postgres)", () => {
  let world: PaymentWorld;
  beforeAll(async () => {
    world = await PaymentWorld.start();
  });
  beforeEach(() => {
    world.resetProvider();
    world.clock.advanceMinutes(1);
  });
  afterAll(async () => {
    await world.stop();
  });

  it("CAS selects an online method once, no-op is fresh, stale expectation is refused and TTL is unchanged", async () => {
    const order = await world.place();
    const who = new Shopper(world.app.baseUrl);
    const before = await world.orderStatus(order.id);
    const body = {
      number: order.number,
      accessToken: order.accessToken,
      paymentMethod: "fake",
      expectedPaymentMethod: null,
    };
    const changed = await who.post("/store/orders/payment-method", body);
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({ paymentMethod: "fake" });
    const noop = await who.post("/store/orders/payment-method", {
      ...body,
      expectedPaymentMethod: "fake",
    });
    expect(noop.status).toBe(200);
    const stale = await who.post("/store/orders/payment-method", body);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ rule: "payment_method_stale" });
    expect((await world.orderStatus(order.id)).expires_at).toEqual(before.expires_at);
    expect(
      (await world.eventTypes(order.id)).filter((type) => type === "order.payment_method_changed"),
    ).toHaveLength(1);
  });

  it("never exposes foreign orders, requires CSRF, refuses COD and paid/expired orders", async () => {
    const order = await world.place();
    const who = new Shopper(world.app.baseUrl);
    const body = {
      number: order.number,
      accessToken: order.accessToken,
      paymentMethod: "fake",
      expectedPaymentMethod: null,
    };
    expect(
      (await who.request("POST", "/store/orders/payment-method", { body, csrf: false })).status,
    ).toBe(403);
    for (const bad of [
      { ...body, number: "7K3M-9QX2" },
      { ...body, accessToken: "wrong" },
      { ...body, number: "bad" },
    ])
      expect((await who.post("/store/orders/payment-method", bad)).status).toBe(404);
    expect(
      (await who.post("/store/orders/payment-method", { ...body, paymentMethod: "cod" })).status,
    ).toBe(409);
    await world.orders.pay(order);
    expect((await who.post("/store/orders/payment-method", body)).status).toBe(409);
    const expiring = await world.place();
    const deadline = (await world.orderStatus(expiring.id)).expires_at;
    world.clock.set(deadline);
    expect(
      (
        await who.post("/store/orders/payment-method", {
          ...body,
          number: expiring.number,
          accessToken: expiring.accessToken,
        })
      ).status,
    ).toBe(409);
  });

  it("customer setter checks ownership in SQL and keeps reservations and TTL", async () => {
    const account = await createTestCustomer(world.orders.db, {
      password: "correct horse battery staple",
    });
    const other = await createTestCustomer(world.orders.db, {
      password: "correct horse battery staple",
    });
    try {
      const who = new Shopper(world.app.baseUrl);
      const foreign = new Shopper(world.app.baseUrl);
      await who.post("/store/account/login", {
        email: account.email,
        password: "correct horse battery staple",
      });
      await foreign.post("/store/account/login", {
        email: other.email,
        password: "correct horse battery staple",
      });
      const order = await world.orders.place([{ quantity: 1 }], {}, who);
      const before = await reservationsOfOrder(world.pool, order.id);
      const body = { paymentMethod: "fake", expectedPaymentMethod: null };
      const path = `/store/account/orders/${order.number}/payment-method`;
      expect((await foreign.post(path, body)).status).toBe(404);
      expect((await who.request("POST", path, { body, csrf: false })).status).toBe(403);
      expect((await who.post(path, body)).status).toBe(200);
      expect(await reservationsOfOrder(world.pool, order.id)).toEqual(before);
      const list = await who.get<{ items: { paymentMethod: string | null }[] }>(
        "/store/account/orders",
      );
      expect(list.body.items[0]?.paymentMethod).toBe("fake");
      const exported = await who.get<{ orders: { paymentMethod: string | null }[] }>(
        "/store/account/data-export",
      );
      expect(exported.status).toBe(200);
      expect(exported.body.orders[0]?.paymentMethod).toBe("fake");
    } finally {
      await deleteTestCustomers(world.orders.db, [account.id, other.id]);
    }
  });

  it("lists one online method, and distinguishes a shop with no configured methods", async () => {
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({
      price: 1000,
      trackInventory: true,
      onHand: 5,
    });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    expect((await who.post("/store/checkout/payment-methods", {})).body).toMatchObject({
      methods: [{ code: "fake" }],
      manualFallback: false,
    });
    const bare = await startApp();
    try {
      const manual = new Shopper(bare.baseUrl);
      const cookie = who.cookie("fluxkit_cart");
      if (cookie === undefined) throw new Error("missing cart cookie");
      manual.setCookie("fluxkit_cart", cookie);
      expect((await manual.post("/store/checkout/payment-methods", {})).body).toEqual({
        methods: [],
        manualFallback: true,
        reasons: [{ code: null, reason: "no_methods_configured" }],
      });
      const order = await checkoutAs(manual, checkoutBody(1000));
      expect(order.status).toBe(201);
      world.orders.placed.track(order.body.order?.number ?? "");
    } finally {
      await bare.app.close();
    }
  });

  it("rechecks supported currency for stale choices and omitted old-client intent", async () => {
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({
      price: 1000,
      trackInventory: true,
      onHand: 5,
    });
    await who.post("/store/cart/items", { variantId, quantity: 1 });
    const provider = world.provider();
    const capabilities = provider.capabilities;
    Object.defineProperty(provider, "capabilities", {
      configurable: true,
      get: () => ({ ...capabilities, currencies: ["USD"] }),
    });
    try {
      expect((await who.post("/store/checkout/payment-methods", {})).body).toEqual({
        methods: [],
        manualFallback: false,
        reasons: [{ code: "fake", reason: "currency_not_supported" }],
      });
      for (const paymentMethod of [undefined, "fake"])
        expect((await checkoutAs(who, checkoutBody(1000, { paymentMethod }))).status).toBe(409);
    } finally {
      Reflect.deleteProperty(provider, "capabilities");
    }
  });

  it("a newer contradictory provider fact makes closed history ambiguous again", async () => {
    const order = await world.place();
    const attempt = await world.created(order);
    world.provider().setStatus(attempt.invoiceId, "failed");
    await world.notify(attempt.invoiceId);
    world.provider().setStatus(attempt.invoiceId, "processing");
    await world.notify(attempt.invoiceId);
    // The state machine correctly keeps the closed status; that alone must not unlock another invoice.
    expect((await world.payment(attempt.paymentId)).status).toBe("failed");
    expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
  });

  it("refuses a method mutation while an invoice is collectible, while continue and key replay survive", async () => {
    const order = await world.place();
    const key = randomUUID();
    const first = await world.create(order, { key });
    const who = new Shopper(world.app.baseUrl);
    const result = await who.post("/store/orders/payment-method", {
      number: order.number,
      accessToken: order.accessToken,
      paymentMethod: "fake",
      expectedPaymentMethod: null,
    });
    expect(result.status).toBe(409);
    expect(result.body).toMatchObject({ rule: "payment_in_progress" });
    expect(await world.create(order, { key })).toMatchObject({ kind: "created", replay: true });
    expect(first).toMatchObject({ kind: "created", payment: { redirectUrl: expect.any(String) } });
  });
});

@Injectable()
@SetMetadata(PAYMENT_PROVIDER_METADATA, paymentProviderMetadata("liqpay"))
class SecondTestPaymentProvider extends TestPaymentProvider {
  override readonly code = "liqpay";
}
@Module({ providers: [SecondTestPaymentProvider], exports: [SecondTestPaymentProvider] })
class SecondPaymentModule {}

describe("checkout payment choice and competing Pay (real Postgres)", () => {
  let world: PaymentWorld;
  beforeAll(async () => {
    world = await PaymentWorld.start({
      extraPaymentProviders: [
        ...testPaymentProviders(),
        { code: "liqpay", module: SecondPaymentModule },
      ],
    });
  });
  beforeEach(() => {
    world.resetProvider();
    world.clock.advanceMinutes(1);
  });
  afterAll(async () => {
    await world.stop();
  });

  async function cart(price = 1000) {
    const who = new Shopper(world.app.baseUrl);
    const { variantId } = await world.orders.catalog.simple({
      price,
      trackInventory: true,
      onHand: 50,
    });
    expect((await who.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    return { who, variantId };
  }

  it("discovers ordered methods read-only from cart pricing, rejects supplied money and CSRF omissions", async () => {
    const { who } = await cart();
    const response = await who.post("/store/checkout/payment-methods", {});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      methods: [
        { code: "fake", kind: "online", labelKey: "payment.method.fake" },
        { code: "liqpay", kind: "online", labelKey: "payment.method.liqpay" },
      ],
      manualFallback: false,
      reasons: [],
    });
    expect(
      (await who.request("POST", "/store/checkout/payment-methods", { body: {}, csrf: false }))
        .status,
    ).toBe(403);
    for (const field of ["amount", "currency", "credentials"])
      expect(
        (await who.post("/store/checkout/payment-methods", { [field]: "forged" })).status,
      ).toBe(400);
    expect(world.provider().calls.createPayment).toBe(0);
    expect((await who.get<{ itemCount: number }>("/store/cart")).body.itemCount).toBe(1);
    expect(
      (await new Shopper(world.app.baseUrl).post("/store/checkout/payment-methods", {})).status,
    ).toBe(409);
  });

  it("stores explicit intent, preserves version-3 replays and rejects same key with a changed method", async () => {
    const { who } = await cart();
    const key = randomUUID();
    const body = checkoutBody(1000, { paymentMethod: "fake", email: `replay-${key}@example.test` });
    const result = await checkoutAs(who, body, key);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const number = world.orders.placed.track(result.body.order?.number ?? "");
    expect(result.body.order?.paymentMethod).toBe("fake");
    expect((await checkoutAs(who, body, key)).status).toBe(200);
    expect((await checkoutAs(who, { ...body, paymentMethod: "liqpay" }, key)).body.code).toBe(
      "idempotency_key_reused",
    );
    expect(
      (
        await who.post<{ paymentMethod: string }>("/store/orders/lookup", {
          number,
          accessToken: result.body.accessToken,
        })
      ).body.paymentMethod,
    ).toBe("fake");
  });

  it("rejects an unavailable explicit choice without reservation; zero total canonicalizes intent to null", async () => {
    const { who, variantId } = await cart();
    const refused = await checkoutAs(who, checkoutBody(1000, { paymentMethod: "cod" }));
    expect(refused.status).toBe(409);
    expect(
      (
        await world.pool.query("select reserved from inventory_level where variant_id=$1", [
          variantId,
        ])
      ).rows[0]?.reserved,
    ).toBe(0);
    const free = await cart(0);
    expect((await free.who.post("/store/checkout/payment-methods", {})).body).toEqual({
      methods: [],
      manualFallback: true,
      reasons: [{ code: null, reason: "zero_total" }],
    });
    const placed = await checkoutAs(free.who, checkoutBody(0, { paymentMethod: "fake" }));
    expect(placed.status).toBe(201);
    world.orders.placed.track(placed.body.order?.number ?? "");
    expect(placed.body.order?.paymentMethod).toBeNull();
    expect(placed.body.order?.payment.canPay).toBe(false);
  });

  it("a configured unavailable set refuses new old-client placement, while a legacy replay still survives", async () => {
    const { who } = await cart();
    const key = randomUUID();
    const body = checkoutBody(1000, { email: `legacy-${key}@example.test` });
    const result = await checkoutAs(who, body, key);
    expect(result.status).toBe(201);
    world.orders.placed.track(result.body.order?.number ?? "");
    const unavailable = await startApp({
      storefrontPublicUrl: null,
      extraPaymentProviders: testPaymentProviders(),
    });
    try {
      const browser = new Shopper(unavailable.baseUrl);
      const cookie = who.cookie("fluxkit_cart");
      if (cookie === undefined) throw new Error("missing cart cookie");
      browser.setCookie("fluxkit_cart", cookie);
      expect((await checkoutAs(browser, body, key)).status).toBe(200);
      const { variantId } = await world.orders.catalog.simple({
        price: 1000,
        onHand: 5,
        trackInventory: true,
      });
      await browser.post("/store/cart/items", { variantId, quantity: 1 });
      const preview = await browser.post("/store/checkout/payment-methods", {});
      expect(preview.body).toMatchObject({
        methods: [],
        manualFallback: false,
        reasons: [{ code: "fake", reason: "public_url_unavailable" }],
      });
      expect((await checkoutAs(browser, checkoutBody(1000))).status).toBe(409);
    } finally {
      await unavailable.app.close();
    }
  });

  it.each(["failed", "expired"] as const)(
    "a verified %s invoice unlocks a different online choice",
    async (status) => {
      const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
      const attempt = await world.created(order);
      world.provider().setStatus(attempt.invoiceId, status);
      await world.notify(attempt.invoiceId);
      const who = new Shopper(world.app.baseUrl);
      const switched = await who.post("/store/orders/payment-method", {
        number: order.number,
        accessToken: order.accessToken,
        paymentMethod: "liqpay",
        expectedPaymentMethod: "fake",
      });
      expect(switched.status, JSON.stringify(switched.body)).toBe(200);
      world.clock.advanceMinutes(1);
      const created = await world.create(order);
      expect(created.kind).toBe("created");
      if (created.kind !== "created") throw new Error("missing replacement");
      expect((await world.payment(created.payment.paymentId)).provider_code).toBe("liqpay");
    },
  );

  it.each([
    ["invalidated", "failed", "webhook"],
    ["invalidated", "expired", "poll"],
    ["failed", "failed", "webhook"],
  ] as const)(
    "a locally %s invoice accepts verified %s evidence via %s without a status transition",
    async (localStatus, terminal, source) => {
      const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
      const attempt = await world.created(order);
      await world.pool.query(
        "update payment set status=$2,redirect_url=null,next_check_at=$3,failure_code='create_unknown' where id=$1",
        [attempt.paymentId, localStatus, world.clock.now()],
      );
      expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      world.provider().setStatus(attempt.invoiceId, terminal);
      if (source === "webhook") await world.notify(attempt.invoiceId);
      else {
        const answer = await world
          .provider()
          .getPayment(attempt.invoiceId, new AbortController().signal);
        if (!answer.ok) throw new Error("missing provider fact");
        await world.facts.applyProviderFact({
          providerCode: "fake",
          fact: answer.value,
          source: "poll",
          polledPaymentId: attempt.paymentId,
          now: world.clock.now(),
        });
      }
      expect((await world.payment(attempt.paymentId)).status).toBe(localStatus);
      expect(
        (await world.eventsOf(attempt.paymentId)).filter((entry) => entry.source === source).at(-1),
      ).toMatchObject({
        applied: localStatus === "failed",
        to_status: null,
      });
      const switched = await new Shopper(world.app.baseUrl).post("/store/orders/payment-method", {
        number: order.number,
        accessToken: order.accessToken,
        paymentMethod: "liqpay",
        expectedPaymentMethod: "fake",
      });
      expect(switched.status, JSON.stringify(switched.body)).toBe(200);
      expect((await world.create(order)).kind).toBe("created");
      expect((await world.payment(attempt.paymentId)).next_check_at).toBeNull();
    },
  );

  it.each(["stale", "unbound", "unknown", "unsigned", "older than ignored processing"] as const)(
    "%s facts do not prove non-collection of a locally invalidated invoice",
    async (mode) => {
      const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
      const attempt = await world.created(order);
      const provider = world.provider();
      provider.setStatus(attempt.invoiceId, "processing");
      await world.notify(attempt.invoiceId);
      const watermark = provider.invoice(attempt.invoiceId).modifiedAt;
      await world.pool.query(
        "update payment set status='invalidated',redirect_url=null where id=$1",
        [attempt.paymentId],
      );
      provider.setStatus(attempt.invoiceId, "failed");
      if (mode === "stale")
        provider.override(attempt.invoiceId, { modifiedAt: new Date(watermark.getTime() - 1) });
      if (mode === "unbound") provider.override(attempt.invoiceId, { reference: randomUUID() });
      if (mode === "unknown") provider.setUnknownStatus(attempt.invoiceId, "not_mapped");
      if (mode === "older than ignored processing") {
        const older = provider.invoice(attempt.invoiceId).modifiedAt;
        provider.setStatus(attempt.invoiceId, "processing");
        await world.notify(attempt.invoiceId);
        provider.setStatus(attempt.invoiceId, "failed");
        provider.override(attempt.invoiceId, { modifiedAt: older });
      }
      const webhook = provider.webhookFor(attempt.invoiceId);
      const answer = await world.webhook(
        mode === "unsigned"
          ? { ...webhook, headers: { "content-type": "application/json" } }
          : webhook,
      );
      expect(answer.status).toBe(mode === "unsigned" ? 401 : 200);
      expect(
        (await world.eventsOf(attempt.paymentId)).filter((entry) =>
          entry.dedupe_key?.startsWith("system:non-collection-confirmed:"),
        ),
      ).toHaveLength(0);
      expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      const switched = await new Shopper(world.app.baseUrl).post("/store/orders/payment-method", {
        number: order.number,
        accessToken: order.accessToken,
        paymentMethod: "liqpay",
        expectedPaymentMethod: "fake",
      });
      expect(switched.status).toBe(409);
      expect(switched.body).toMatchObject({ rule: "payment_in_progress" });
    },
  );

  it.each(["created", "processing", "unknown", "tied processing"] as const)(
    "%s after terminal evidence blocks replacement and resumes observation",
    async (status) => {
      const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
      const { paymentId, invoiceId } = await world.created(order);
      const provider = world.provider();
      await world.pool.query(
        "update payment set status='invalidated',redirect_url=null where id=$1",
        [paymentId],
      );
      provider.setStatus(invoiceId, "failed");
      const terminal = provider.webhookFor(invoiceId);
      const timestamp = provider.invoice(invoiceId).modifiedAt;
      await world.notify(invoiceId);
      expect((await world.payment(paymentId)).next_check_at).toBeNull();
      if (status === "unknown") provider.setUnknownStatus(invoiceId, "not_mapped");
      else provider.setStatus(invoiceId, status === "created" ? "created" : "processing");
      if (status === "tied processing") provider.override(invoiceId, { modifiedAt: timestamp });
      await world.notify(invoiceId);
      expect((await world.payment(paymentId)).next_check_at).not.toBeNull();
      // A replay of the earlier terminal fact cannot erase the contradictory evidence.
      expect((await world.webhook(terminal)).status).toBe(200);
      expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      expect((await world.payment(paymentId)).next_check_at).not.toBeNull();
    },
  );

  it.each(["webhook", "poll"] as const)(
    "newer terminal evidence via %s resolves a contradiction without colliding with the first confirmation",
    async (source) => {
      const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
      const { paymentId, invoiceId } = await world.created(order);
      const provider = world.provider();
      await world.pool.query(
        "update payment set status='invalidated',redirect_url=null,next_check_at=$2 where id=$1",
        [paymentId, world.clock.now()],
      );
      const confirmTerminal = async () => {
        provider.setStatus(invoiceId, "failed");
        if (source === "webhook") await world.notify(invoiceId);
        else {
          const answer = await provider.getPayment(invoiceId, new AbortController().signal);
          if (!answer.ok) throw new Error("missing provider fact");
          await world.facts.applyProviderFact({
            providerCode: "fake",
            fact: answer.value,
            source: "poll",
            polledPaymentId: paymentId,
            now: world.clock.now(),
          });
        }
      };
      await confirmTerminal();
      expect((await world.payment(paymentId)).next_check_at).toBeNull();
      const earlier = provider.webhookFor(invoiceId);
      provider.setStatus(invoiceId, "processing");
      await world.notify(invoiceId);
      expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
      expect((await world.webhook(earlier)).status).toBe(200);
      expect((await world.payment(paymentId)).next_check_at).not.toBeNull();

      await confirmTerminal();
      expect((await world.payment(paymentId)).next_check_at).toBeNull();
      const switched = await new Shopper(world.app.baseUrl).post("/store/orders/payment-method", {
        number: order.number,
        accessToken: order.accessToken,
        paymentMethod: "liqpay",
        expectedPaymentMethod: "fake",
      });
      expect(switched.status, JSON.stringify(switched.body)).toBe(200);
      expect((await world.create(order)).kind).toBe("created");
      // The earlier poll can also have a webhook validation note; distinct newer evidence must still survive.
      const keys = (await world.eventsOf(paymentId))
        .filter((entry) => entry.dedupe_key?.startsWith("system:non-collection-confirmed:"))
        .map((entry) => entry.dedupe_key);
      expect(new Set(keys).size).toBeGreaterThanOrEqual(2);
    },
  );

  it("switch versus Pay is coherent under the order lock, and all unresolved older attempts block replacement", async () => {
    const placed = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
    await world.warmPool();
    const who = new Shopper(world.app.baseUrl);
    const blocker = await world.pool.connect();
    await blocker.query("begin");
    await blocker.query("select id from sales_order where id=$1 for update", [placed.id]);
    const pending = Promise.all([
      who.post("/store/orders/payment-method", {
        number: placed.number,
        accessToken: placed.accessToken,
        paymentMethod: "liqpay",
        expectedPaymentMethod: "fake",
      }),
      world.create(placed),
    ]);
    try {
      await world.waitForLockWaiters(2);
    } finally {
      await blocker.query("rollback");
      blocker.release();
    }
    const [changed, paid] = await pending;
    expect(paid.kind).toBe("created");
    const rows = await world.paymentsOf(placed.id);
    expect(rows).toHaveLength(1);
    const stored = (
      await world.pool.query("select payment_method from sales_order where id=$1", [placed.id])
    ).rows[0]?.payment_method;
    expect(rows[0]?.provider_code).toBe(stored);
    expect(changed.status).toBe(stored === "liqpay" ? 200 : 409);
    // Simulate pre-upgrade history: a locally closed older invoice plus a newer confirmed failed attempt.
    const order = await world.orders.place([{ quantity: 1 }], { paymentMethod: "fake" });
    const first = await world.created(order);
    await world.pool.query(
      "update payment set status='invalidated',redirect_url=null,next_check_at=null where id=$1",
      [first.paymentId],
    );
    const latest = await world.pool.query<{ id: string }>(
      `insert into payment(order_id,provider_code,amount,currency,status,expires_at,created_by,idempotency_key,created_at) values($1,'fake',1000,'UAH','failed',$2,'guest',gen_random_uuid(),$3) returning id`,
      [
        order.id,
        new Date(world.clock.now().getTime() + 20 * 60000),
        new Date(world.clock.now().getTime() + 1),
      ],
    );
    // The latest attempt is conclusively not sent. Only the older unresolved invoice must block.
    await world.pool.query(
      "insert into payment_event(payment_id,source,from_status,to_status,applied) values($1,'create','creating','failed',true)",
      [latest.rows[0]?.id],
    );
    expect(await world.create(order)).toEqual({ kind: "refused", rule: "payment_in_progress" });
  });
});
