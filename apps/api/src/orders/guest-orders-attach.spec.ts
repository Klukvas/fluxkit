import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CART_COOKIE_NAME } from "../cart/cart-cookie.js";
import { withTransaction } from "../common/transaction.js";
import { CustomerRepository } from "../customers/customer.repository.js";
import { expireDueOrders } from "../jobs/expire-due-orders.job.js";
import { JobsRepository } from "../jobs/jobs.repository.js";
import { PrivacyErasureService } from "../privacy/erasure/privacy-erasure.service.js";
import { customerSubject } from "../privacy/subject.js";
import { ACCOUNT_PASSWORD, AccountEmailWorld, NEW_PASSWORD } from "../test/account-email-world.js";
import { startApp } from "../test/app.js";
import { barrier, type Barrier } from "../test/barrier.js";
import { CartCatalog } from "../test/cart-fixtures.js";
import { customerCookieOf } from "../test/customer-http.js";
import { PlacedOrders } from "../test/order-fixtures.js";
import { checkoutAs, checkoutBody, orderRow } from "../test/order-http.js";
import { Shopper } from "../test/shopper.js";
import { testPaymentProviders } from "../test/test-payment-provider.js";
import { GuestOrderAttach } from "./guest-order-attach.js";
import { OrdersRepository } from "./orders.repository.js";
import { OrdersService } from "./orders.service.js";

const PRICE = 1_000;
const address = () => `attach-${randomUUID()}@example.test`;

describe("guest order attachment (real API and Postgres)", () => {
  let world: AccountEmailWorld;
  let catalog: CartCatalog;
  let placed: PlacedOrders;
  const get = <T>(key: new (...args: never[]) => T) => world.running.app.get(key);
  let warnings: string[];

  beforeAll(async () => {
    world = await AccountEmailWorld.start({
      extraPaymentProviders: testPaymentProviders(),
      rateLimits: { login: { maxAttempts: 100, windowMinutes: 10 } },
    });
    catalog = new CartCatalog(world.pool);
    placed = new PlacedOrders(world.pool);
    await catalog.init();
  });

  beforeEach(() => {
    warnings = [];
    vi.spyOn(Logger.prototype, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
  });

  afterEach(async () => {
    try {
      await get(GuestOrderAttach).settled();
      await placed.cleanup();
      await world.between();
      expect(warnings.filter((message) => /Deadlock|40P01/.test(message))).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  afterAll(async () => {
    await catalog?.cleanup();
    await world?.stop();
  });

  async function cart(browser = new Shopper(world.baseUrl)): Promise<Shopper> {
    const { variantId } = await catalog.simple({ price: PRICE, onHand: 5, trackInventory: true });
    expect((await browser.post("/store/cart/items", { variantId, quantity: 1 })).status).toBe(200);
    return browser;
  }

  async function place(email: string, browser = new Shopper(world.baseUrl)) {
    await cart(browser);
    return placeCart(email, browser);
  }

  async function placeCart(email: string, browser: Shopper) {
    const key = randomUUID();
    const body = checkoutBody(PRICE, { email });
    const answer = await checkoutAs(browser, body, key);
    const order = answer.body.order;
    if (order !== undefined) placed.track(order.number);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    if (order === undefined) throw new Error("Missing order in checkout response");
    return { browser, key, body, answer, number: order.number };
  }

  async function ownership(number: string) {
    const { rows } = await world.pool.query<{
      id: string;
      customer_id: string | null;
      customer_attached_at: Date | null;
      access_token_hash: string | null;
      contact_erased_at: Date | null;
      status: string;
    }>(
      `select id, customer_id, customer_attached_at, access_token_hash, contact_erased_at, status
         from sales_order where number = $1`,
      [number],
    );
    const row = rows[0];
    if (row === undefined) throw new Error("Missing checkout order");
    return row;
  }

  async function confirmFixture(customerId: string, confirmed = true): Promise<void> {
    const now = world.clock.now();
    await world.pool.query(
      "update customer set email_verified_at = $2, email_confirmed_in_session_at = $3 where id = $1",
      [customerId, now, confirmed ? now : null],
    );
  }

  function login(browser: Shopper, email: string, password = ACCOUNT_PASSWORD) {
    return browser.post("/store/account/login", { email, password });
  }

  async function register(email: string, browser = new Shopper(world.baseUrl)) {
    const answer = await browser.post<{ customer: { id: string } }>("/store/account/register", {
      email,
      password: ACCOUNT_PASSWORD,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    const cookie = customerCookieOf(answer);
    if (cookie === undefined) throw new Error("Missing session cookie");
    const id = answer.body.customer.id;
    world.customers.push(id);
    return { id, email, browser, cookie };
  }

  async function verification(email: string) {
    const account = await register(email);
    const { token } = await world.tokenMailTo(email);
    return { ...account, token, verify: () => world.verify(token, account.cookie) };
  }

  async function paid(number: string) {
    const { id } = await ownership(number);
    return get(OrdersService).markPaid(id, {
      amount: { amount: PRICE, currency: "UAH" },
      providerReference: `test-${id}`,
      source: "test",
    });
  }

  /** Wait for a real PostgreSQL lock wait, not for a timing estimate. */
  async function waitingFor(fragment: string): Promise<void> {
    await expect
      .poll(
        async () => {
          const { rows } = await world.pool.query<{ waiting: boolean }>(
            `select exists (select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'
             and query like $1) as waiting`,
            [fragment],
          );
          return rows[0]?.waiting;
        },
        { timeout: 3_000 },
      )
      .toBe(true);
  }

  /** Always release a held production lock, even if an assertion fails while it is held. */
  async function interleave<T, U>(
    paused: Barrier,
    first: () => Promise<T>,
    second: () => Promise<U>,
    untilBlocked: () => Promise<void>,
  ): Promise<[T, U]> {
    const leading = first();
    let following: Promise<U> | undefined;
    try {
      await Promise.race([
        paused.ready,
        leading.then(() => {
          throw new Error("First operation finished before reaching the barrier");
        }),
      ]);
      following = second();
      await Promise.race([
        untilBlocked(),
        following.then(() => {
          throw new Error("Second operation finished without waiting");
        }),
      ]);
      paused.release();
      return await Promise.all([leading, following]);
    } finally {
      paused.release();
      await Promise.allSettled(following === undefined ? [leading] : [leading, following]);
    }
  }

  it("catches up on successful sign-in, never on a refused sign-in", async () => {
    const email = address();
    const { number } = await place(email);
    await get(GuestOrderAttach).settled();
    const customer = await world.customer({ email });
    await confirmFixture(customer.id);
    const browser = new Shopper(world.baseUrl);
    expect((await login(browser, email, "wrong passphrase")).status).toBe(401);
    expect((await ownership(number)).customer_id).toBeNull();

    world.clock.advanceMinutes(1);
    expect((await login(browser, email)).status).toBe(200);
    expect(await ownership(number)).toMatchObject({
      customer_id: customer.id,
      customer_attached_at: world.clock.now(),
    });
  });

  it("attaches more than one update batch with a single attachment timestamp", async () => {
    const account = await world.customer();
    await confirmFixture(account.id);
    const orderCount = 1_001;
    const attachedAt = world.clock.now();
    const { rows } = await world.pool.query<{ number: string }>(
      `insert into sales_order (number, status, email, phone, first_name, last_name, locale, currency,
                               subtotal_amount, shipping_total, discount_total, tax_total, total_amount,
                               access_token_hash, access_expires_at, idempotency_key, request_fingerprint,
                               placed_at, expires_at, expired_at)
       select $4 || '-' || lpad(n::text, 4, '0'), 'expired', $1, '380501234567', 'Test', 'Buyer', 'uk', 'UAH',
              1000, 0, 0, 0, 1000, repeat(md5($1 || n::text), 2), $3::timestamptz, gen_random_uuid(),
              repeat('a', 64), $3::timestamptz - interval '1 hour', $3::timestamptz, $3::timestamptz
         from generate_series(1, $2) as orders(n)
       returning number`,
      [account.email, orderCount, attachedAt, randomUUID().slice(0, 4).toUpperCase()],
    );
    for (const { number } of rows) placed.track(number);

    await withTransaction(world.db, async (tx) => {
      await get(CustomerRepository).findByIdForUpdate(account.id, tx);
      const updates = vi.spyOn(tx, "update");
      const now = vi.spyOn(world.clock, "now");
      const count = await get(GuestOrderAttach).attachGuestOrders(tx, account.id, "sign_in");
      expect(count).toBe(orderCount);
      expect(updates).toHaveBeenCalledTimes(2);
      expect(now).toHaveBeenCalledTimes(1);
    });

    const attached = await world.pool.query(
      "select id from sales_order where email = $1 and customer_id = $2 and customer_attached_at = $3",
      [account.email, account.id, attachedAt],
    );
    expect(attached.rowCount).toBe(orderCount);
  });

  it("only session-bound verification attaches prior guest orders, keeping guest actions and replay", async () => {
    const email = address();
    const unpaid = await place(`  ${email.toUpperCase()}  `);
    const settled = await place(email);
    expect(await paid(settled.number)).toMatchObject({ ok: true });
    const buyer = await verification(email);
    const wrong = await register(address());
    const details = { number: unpaid.number, accessToken: unpaid.answer.body.accessToken };

    expect((await world.verify(buyer.token, wrong.cookie)).status).toBe(400);
    expect((await buyer.browser.get("/store/account/orders")).body).toMatchObject({ items: [] });
    expect((await ownership(unpaid.number)).customer_id).toBeNull();
    world.clock.advanceMinutes(1);
    const attachedAt = world.clock.now();
    expect((await buyer.verify()).status).toBe(204);
    expect((await world.verify(buyer.token, wrong.cookie)).status).toBe(400);

    for (const [number, status] of [
      [unpaid.number, "awaiting_payment"],
      [settled.number, "paid"],
    ]) {
      if (number === undefined) throw new Error("Missing placed order");
      expect(await ownership(number)).toMatchObject({
        customer_id: buyer.id,
        customer_attached_at: attachedAt,
        status,
      });
      expect((await buyer.browser.get(`/store/account/orders/${number}`)).status).toBe(200);
      expect((await wrong.browser.get(`/store/account/orders/${number}`)).status).toBe(404);
    }
    expect((await buyer.browser.get("/store/account/orders")).body).toMatchObject({
      items: expect.arrayContaining(
        [{ number: unpaid.number }, { number: settled.number }].map((order) =>
          expect.objectContaining(order),
        ),
      ),
    });

    const guest = unpaid.browser;
    const replay = await checkoutAs(guest, unpaid.body, unpaid.key);
    expect(replay.status).toBe(200);
    expect(replay.body.accessToken).toBe(details.accessToken);
    expect((await guest.post("/store/orders/lookup", details)).status).toBe(200);
    const changed = await guest.post("/store/orders/payment-method", {
      ...details,
      paymentMethod: "fake",
      expectedPaymentMethod: null,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const payment = await guest.request("POST", "/store/orders/payments", {
      body: { ...details, provider: "fake" },
      headers: { "idempotency-key": randomUUID() },
    });
    expect(payment.status, JSON.stringify(payment.body)).toBe(201);
    const spare = await place(email);
    await get(GuestOrderAttach).settled();
    expect(
      (
        await guest.post("/store/orders/cancel", {
          number: spare.number,
          accessToken: spare.answer.body.accessToken,
        })
      ).status,
    ).toBe(200);
  });

  it("keeps a legacy verification out of checkout and sign-in until the account confirms again", async () => {
    const account = await verification(address());
    await confirmFixture(account.id, false);
    await world.pool.query("update customer_auth_token set used_at = $2 where customer_id = $1", [
      account.id,
      world.clock.now(),
    ]);
    const { number } = await place(account.email);
    await get(GuestOrderAttach).settled();
    expect((await account.verify()).status).toBe(400);
    const browser = new Shopper(world.baseUrl);
    expect((await login(browser, account.email)).body).toMatchObject({
      customer: { emailVerified: false },
    });
    expect((await ownership(number)).customer_id).toBeNull();
    expect((await browser.post("/store/account/verify-email/resend")).status).toBe(204);
    const { token } = await world.tokenMailTo(account.email, 2);
    expect((await browser.post("/store/account/verify-email", { token })).status).toBe(204);
    expect((await ownership(number)).customer_id).toBe(account.id);
  });

  it("a password reset ends the original session before the mailbox holder signs in and attaches", async () => {
    const email = address();
    const { number } = await place(email);
    const account = await verification(email);
    expect((await world.requestReset(email)).status).toBe(202);
    const reset = await world.tokenMailTo(email, 2);
    const repository = get(CustomerRepository);
    const lockCustomer = repository.findByIdForUpdate.bind(repository);
    const pause = barrier();
    vi.spyOn(repository, "findByIdForUpdate").mockImplementationOnce(async (...args) => {
      const row = await lockCustomer(...args);
      await pause.wait();
      return row;
    });
    const [resetResult, verificationResult] = await interleave(
      pause,
      () => world.confirmReset(reset.token),
      account.verify,
      () => waitingFor('%from "customer"%for update%'),
    );
    expect(resetResult.status).toBe(204);
    expect(verificationResult.status).toBe(401);
    expect((await ownership(number)).customer_id).toBeNull();
    const holder = new Shopper(world.baseUrl);
    expect((await login(holder, email, NEW_PASSWORD)).status).toBe(200);
    expect(
      (await holder.post("/store/account/verify-email", { token: account.token })).status,
    ).toBe(204);
    expect((await ownership(number)).customer_id).toBe(account.id);
  });

  it("only starts checkout attachment for a new guest response, and catches up on sign-in after lock timeout", async () => {
    const account = await world.customer();
    await confirmFixture(account.id);
    const attacher = get(GuestOrderAttach);
    const started = vi.spyOn(attacher, "afterCheckout");
    const holder = await world.pool.connect();
    let number: string;
    try {
      await holder.query("begin");
      await holder.query("select id from customer where id = $1 for update", [account.id]);
      const { number: placedNumber, browser, body, key, answer } = await place(account.email);
      number = placedNumber;
      expect(Object.keys(answer.body).sort()).toEqual(["accessToken", "order"]);
      expect(answer.body.accessToken).toEqual(expect.any(String));
      expect(started).toHaveBeenCalledTimes(1);
      const replay = await checkoutAs(browser, body, key);
      expect(replay.status).toBe(200);
      expect(replay.body).toEqual(answer.body);
      expect(started).toHaveBeenCalledTimes(1);
      await attacher.settled();
      expect(warnings).toContain("Guest order attach after checkout failed: 55P03");
      const rows = await world.pool.query("select id from sales_order where email = $1", [
        account.email,
      ]);
      expect(rows.rowCount).toBe(1);
      expect((await ownership(number)).customer_id).toBeNull();
    } finally {
      await holder.query("rollback");
      holder.release();
    }
    const browser = new Shopper(world.baseUrl);
    expect((await login(browser, account.email)).status).toBe(200);
    expect((await ownership(number)).customer_id).toBe(account.id);
    const own = await place(account.email, browser);
    expect(own.answer.body.accessToken).toBeUndefined();
    expect(started).toHaveBeenCalledTimes(1);
    expect(await ownership(own.number)).toMatchObject({
      customer_id: account.id,
      customer_attached_at: null,
      access_token_hash: null,
    });
  });

  it("sends the guest 201 while attachment work is still paused", async () => {
    const account = await world.customer();
    await confirmFixture(account.id);
    const pause = barrier();
    const attacher = get(GuestOrderAttach);
    const attach = attacher.attachGuestOrders.bind(attacher);
    vi.spyOn(attacher, "attachGuestOrders").mockImplementation(async (...args) => {
      if (args[2] === "checkout") await pause.wait();
      return attach(...args);
    });
    const checkout = place(account.email);
    try {
      const order = await checkout;
      await pause.ready;
      expect((await ownership(order.number)).customer_id).toBeNull();
      pause.release();
      await attacher.settled();
      expect((await ownership(order.number)).customer_id).toBe(account.id);
    } finally {
      pause.release();
      await attacher.settled();
    }
  });

  it("does not attach to an inactive account, and the next sign-in after reactivation catches up", async () => {
    const account = await world.customer({ isActive: false });
    await confirmFixture(account.id);
    const { number } = await place(account.email);
    await get(GuestOrderAttach).settled();
    expect((await ownership(number)).customer_id).toBeNull();
    const browser = new Shopper(world.baseUrl);
    expect((await login(browser, account.email)).status).toBe(401);
    await world.pool.query("update customer set is_active = true where id = $1", [account.id]);
    expect((await login(browser, account.email)).status).toBe(200);
    expect((await ownership(number)).customer_id).toBe(account.id);
  });

  it("never claims a tokenless former customer order, an erased order or a previously attached order", async () => {
    const previous = await world.customer();
    const oldBrowser = new Shopper(world.baseUrl);
    expect((await login(oldBrowser, previous.email)).status).toBe(200);
    const own = await place(previous.email, oldBrowser);
    const already = await place(previous.email);
    const erased = await place(previous.email);
    await get(GuestOrderAttach).settled();
    await confirmFixture(previous.id);
    const erasure = get(PrivacyErasureService);
    await withTransaction(world.db, async (tx) => {
      const order = await get(OrdersRepository).lockByNumber(tx, erased.number);
      if (order === undefined) throw new Error("Missing order to erase");
      await erasure.anonymiseOrder(tx, order, world.clock.now());
    });
    expect((await login(oldBrowser, previous.email)).status).toBe(200);
    const firstAttachment = (await ownership(already.number)).customer_attached_at;
    expect(firstAttachment).toBeInstanceOf(Date);
    await world.pool.query("delete from customer where id = $1", [previous.id]);

    const replacement = await verification(previous.email);
    world.clock.advanceMinutes(1);
    expect((await replacement.verify()).status).toBe(204);
    expect((await replacement.browser.get("/store/account/orders")).body).toMatchObject({
      items: [],
    });
    expect(await ownership(own.number)).toMatchObject({
      customer_id: null,
      customer_attached_at: null,
    });
    expect(await ownership(erased.number)).toMatchObject({
      customer_id: null,
      customer_attached_at: null,
      access_token_hash: null,
    });
    expect(await ownership(already.number)).toMatchObject({
      customer_id: null,
      customer_attached_at: firstAttachment,
    });
  });

  it("with mail off, nothing attaches without the marker, but previously confirmed accounts still attach", async () => {
    const disabled = await startApp({ clock: world.clock });
    const attacher = disabled.app.get(GuestOrderAttach);
    try {
      const email = address();
      const unconfirmed = await register(email, new Shopper(disabled.baseUrl));
      const guest = () => new Shopper(disabled.baseUrl);
      const placed = await place(email, guest());
      await attacher.settled();
      expect(
        (await unconfirmed.browser.post("/store/account/verify-email", { token: "unused" })).status,
      ).toBe(404);
      expect((await login(guest(), email)).status).toBe(200);
      expect((await ownership(placed.number)).customer_id).toBeNull();

      await confirmFixture(unconfirmed.id);
      expect((await login(guest(), email)).status).toBe(200);
      expect((await ownership(placed.number)).customer_id).toBe(unconfirmed.id);
      const later = await place(email, guest());
      await attacher.settled();
      expect((await ownership(later.number)).customer_id).toBe(unconfirmed.id);
    } finally {
      await attacher.settled();
      await disabled.app.close();
    }
  });

  it.each(["verification", "checkout"] as const)(
    "%s gets the email lock first and the guest order still attaches",
    async (first) => {
      const account = await verification(address());
      const guest = await cart();
      const attacher = get(GuestOrderAttach);
      const attach = attacher.attachGuestOrders.bind(attacher);
      const counts: { reason: string; count: number }[] = [];
      vi.spyOn(attacher, "attachGuestOrders").mockImplementation(async (...args) => {
        const count = await attach(...args);
        counts.push({ reason: args[2], count });
        return count;
      });
      const held = barrier();
      const repo = get(OrdersRepository);
      const lock = repo.lockGuestEmail.bind(repo);
      let calls = 0;
      vi.spyOn(repo, "lockGuestEmail").mockImplementation(async (...args) => {
        calls += 1;
        const index = calls;
        await lock(...args);
        if (index === 1) await held.wait();
        else world.clock.advanceMinutes(1);
      });

      const verify = account.verify;
      const checkout = () => placeCart(account.email, guest);
      async function unblock() {
        await waitingFor("%pg_advisory_xact_lock(hashtextextended%");
      }
      const { order, verification: result } =
        first === "verification"
          ? await interleave(held, verify, checkout, unblock).then(([verification, order]) => ({
              verification,
              order,
            }))
          : await interleave(held, checkout, verify, unblock).then(([order, verification]) => ({
              verification,
              order,
            }));
      expect(result.status).toBe(204);
      expect(calls).toBe(2);
      await attacher.settled();
      expect(counts.filter(({ count }) => count > 0)).toEqual([
        { reason: first === "checkout" ? "verification" : "checkout", count: 1 },
      ]);
      expect(await ownership(order.number)).toMatchObject({
        customer_id: account.id,
        customer_attached_at: world.clock.now(),
      });
    },
  );

  function pauseVerificationAfterWrite(pause: Barrier) {
    const attacher = get(GuestOrderAttach);
    const attach = attacher.attachGuestOrders.bind(attacher);
    return vi.spyOn(attacher, "attachGuestOrders").mockImplementation(async (...args) => {
      const count = await attach(...args);
      if (args[2] === "verification" && count > 0) await pause.wait();
      return count;
    });
  }

  it.each(["verification", "sign-in"] as const)(
    "verification versus %s attaches only once",
    async (second) => {
      const account = await verification(address());
      const { number } = await place(account.email);
      await get(GuestOrderAttach).settled();
      const pause = barrier();
      pauseVerificationAfterWrite(pause);
      const firstAt = world.clock.now();
      const [verified, other] = await interleave(
        pause,
        account.verify,
        () =>
          second === "verification"
            ? account.verify()
            : login(new Shopper(world.baseUrl), account.email),
        async () => {
          await waitingFor('%from "customer"%for update%');
          world.clock.advanceMinutes(1);
        },
      );
      expect(verified.status).toBe(204);
      expect(other.status).toBe(second === "verification" ? 204 : 200);
      expect(await ownership(number)).toMatchObject({
        customer_id: account.id,
        customer_attached_at: firstAt,
      });
    },
  );

  it("erasure waits on verification's customer row and erases the attached order", async () => {
    const account = await verification(address());
    const order = await place(account.email);
    await get(GuestOrderAttach).settled();
    expect(
      (
        await order.browser.post("/store/orders/cancel", {
          number: order.number,
          accessToken: order.answer.body.accessToken,
        })
      ).status,
    ).toBe(200);
    const pause = barrier();
    pauseVerificationAfterWrite(pause);
    const firstAt = world.clock.now();
    const erasure = get(PrivacyErasureService);
    const [verified, erased] = await interleave(
      pause,
      account.verify,
      () =>
        withTransaction(world.db, async (tx) => {
          const row = await erasure.lockCustomer(tx, account.id);
          if (row === undefined) throw new Error("Missing customer to erase");
          return erasure.erase(tx, customerSubject(row), world.clock.now());
        }),
      async () => {
        await waitingFor('%from "customer"%for update%');
        world.clock.advanceMinutes(1);
      },
    );
    expect(verified.status).toBe(204);
    expect(erased).toMatchObject({ customerDeleted: true, ordersAnonymised: 1 });
    expect(await ownership(order.number)).toMatchObject({
      customer_id: null,
      customer_attached_at: firstAt,
      access_token_hash: null,
      contact_erased_at: world.clock.now(),
    });
  });

  it.each(["paid", "expired"] as const)(
    "keeps both ownership and status when %s wins the order lock",
    async (status) => {
      const account = await verification(address());
      const { number } = await place(account.email);
      const { id, expires_at: due } = await orderRow(world.pool, number);
      await get(GuestOrderAttach).settled();
      const repo = get(OrdersRepository);
      const lockOrder = repo.lockById.bind(repo);
      const pause = barrier();
      vi.spyOn(repo, "lockById").mockImplementation(async (tx, orderId) => {
        const row = await lockOrder(tx, orderId);
        if (orderId === id) await pause.wait();
        return row;
      });
      const [, verified] = await interleave(
        pause,
        async () => {
          if (status === "paid") expect(await paid(number)).toMatchObject({ ok: true });
          else {
            expect(
              await expireDueOrders(
                { database: world.db, repository: get(JobsRepository), orders: get(OrdersService) },
                due,
              ),
            ).toMatchObject({ expired: expect.any(Number) });
          }
        },
        account.verify,
        async () => {
          await waitingFor('%from "sales_order"%for update%');
          world.clock.advanceMinutes(1);
        },
      );
      expect(verified.status).toBe(204);
      expect(await ownership(number)).toMatchObject({
        customer_id: account.id,
        customer_attached_at: world.clock.now(),
        status,
      });
    },
  );

  it("sign-in can merge the same guest cart while checkout places an order for the confirmed address", async () => {
    const account = await world.customer();
    await confirmFixture(account.id);
    const guest = await cart();
    const sameCart = new Shopper(world.baseUrl);
    const token = guest.cookie(CART_COOKIE_NAME);
    if (token === undefined) throw new Error("Missing guest cart cookie");
    sameCart.setCookie(CART_COOKIE_NAME, token);
    const repo = get(OrdersRepository);
    const lock = repo.lockGuestEmail.bind(repo);
    const pause = barrier();
    vi.spyOn(repo, "lockGuestEmail").mockImplementation(async (...args) => {
      await lock(...args);
      await pause.wait();
    });
    const [order, signedIn] = await interleave(
      pause,
      () => placeCart(account.email, guest),
      () => login(sameCart, account.email),
      async () => {
        await waitingFor('%from "cart"%for update%');
        world.clock.advanceMinutes(1);
      },
    );
    expect(signedIn.status).toBe(200);
    await get(GuestOrderAttach).settled();
    expect(await ownership(order.number)).toMatchObject({
      customer_id: account.id,
      customer_attached_at: world.clock.now(),
    });
    expect((await sameCart.get("/store/cart")).body).toMatchObject({ lines: [] });
  });
});
