import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expect } from "vitest";
import { OrderMailHandler } from "../email/handlers/order-mail.handler.js";
import { renderEmail, type RegisteredEmailTemplate } from "../email/templates/email-renderer.js";
import { EMAIL_THEME } from "../email/templates/email-theme.js";
import { OrderPlacedEmailTemplate } from "../email/templates/order-placed.template.js";
import { PaymentProviderRegistry } from "../payments/registry/index.js";
import { startApp, type RunningApp, type StartAppOptions } from "./app.js";
import { http } from "./http.js";
import { ownerAuthenticator } from "./inventory-fixtures.js";
import { checkoutAs } from "./order-http.js";
import { Shopper } from "./shopper.js";
import { testEmailProviders } from "./test-email-provider.js";
import {
  TEST_PAYMENT_PROVIDER_CODE,
  testPaymentProviders,
  type TestInvoice,
  type TestPaymentProvider,
} from "./test-payment-provider.js";

/*
 * TEST ONLY, CORE (never imports a feature): the order history of discounted orders, checked on a database that keeps
 * them across phases (discounts plan 13, the PR 3 historical fixture). A discount feature's spec places the orders with
 * the feature on and records them as a `DiscountHistoryManifest`; this module reads them back on any app over the same
 * database, with the feature on, off, or deleted from the build (`discount-history.check.ts`). Nothing here migrates or
 * resets the database: the history must survive exactly as it was written.
 */

type Json = Record<string, unknown>;

/** What a placed discounted order looked like, and how to read and replay it. JSON only (it may be written to a file). */
export interface HistoricalOrder {
  readonly label: string;
  readonly orderId: string;
  readonly number: string;
  /** The code on the order's discount snapshot. */
  readonly code: string;
  /** A guest's order access token, or `null` for an account order. */
  readonly accessToken: string | null;
  /** The account that placed it (a throwaway test password), or `null` for a guest. */
  readonly customer: { readonly email: string; readonly password: string } | null;
  /** The guest's original cart cookie (`fluxkit_cart`), or `null` for an account order. */
  readonly cartCookie: string | null;
  readonly idempotencyKey: string;
  readonly checkoutBody: Json;
  /** The `201` answer of the placement: a replay answers the same order, access token and discount fields. */
  readonly checkoutAnswer: Json;
  /** The succeeded online payment of the order (the test provider). */
  readonly paymentId: string;
  /** `orderIdentity` right after the placement. */
  readonly identity: Json;
}

export interface DiscountHistoryManifest {
  readonly version: 2;
  readonly databaseUrl: string;
  /**
   * What the feature's down script (its README's removal step) drops before the deleted build reads the history: its
   * tables (`public` schema) and its migrations table (`schema.table`), which keeps no row of the feature's migrations.
   */
  readonly removedFeature: {
    readonly tables: readonly string[];
    readonly migrationsTable: string;
  };
  /** A real `admin_user` (owner) of that database: refunds name their admin. */
  readonly adminUserId: string;
  readonly orders: readonly HistoricalOrder[];
  /** The test payment provider's invoices: the remote provider's state, which survives our restarts. */
  readonly invoices: readonly Json[];
}

const GENEROUS = { maxAttempts: 100_000, windowMinutes: 10 };

/** An app over the history's database with the test payment and email providers and a real owner. */
export function startHistoryApp(
  databaseUrl: string,
  adminUserId: string,
  options: StartAppOptions = {},
): Promise<RunningApp> {
  return startApp({
    databaseUrl,
    adminAuthenticator: ownerAuthenticator(adminUserId),
    extraPaymentProviders: testPaymentProviders(),
    extraEmailProviders: testEmailProviders(),
    rateLimits: { checkout: GENEROUS, paymentRefund: GENEROUS },
    ...options,
  });
}

/** The test payment provider inside `running` (each app has its own instance). */
export function paymentProviderOf(running: RunningApp): TestPaymentProvider {
  return running.app
    .get(PaymentProviderRegistry)
    .get(TEST_PAYMENT_PROVIDER_CODE) as TestPaymentProvider;
}

/** The provider's invoices as JSON (the manifest's `invoices`). */
export function invoicesOf(running: RunningApp): Json[] {
  return JSON.parse(JSON.stringify(paymentProviderOf(running).invoices)) as Json[];
}

/** Gives a new app's test provider the invoices the "remote" provider already has (dates revived). */
export function adoptInvoices(running: RunningApp, invoices: readonly Json[]): void {
  const provider = paymentProviderOf(running);
  for (const raw of invoices) {
    const invoice = raw as unknown as TestInvoice & { modifiedAt: string };
    const known = provider.invoices.findIndex(
      (entry) => entry.providerPaymentId === invoice.providerPaymentId,
    );
    const revived: TestInvoice = {
      ...invoice,
      modifiedAt: new Date(invoice.modifiedAt),
      refunds: invoice.refunds.map((refund) => ({
        ...refund,
        modifiedAt: new Date(refund.modifiedAt as unknown as string),
      })),
    };
    if (known === -1) provider.invoices.push(revived);
    else provider.invoices.splice(known, 1, revived);
  }
}

/**
 * The rows that make an order's history (`sales_order` identity and money, its items, shipping, adjustments and discount
 * snapshot), as JSON. Mutable state (status, payment and fulfilment times, contact fields the retention job may clear) is
 * left out; everything here must never change once placed.
 */
export async function orderIdentity(pool: pg.Pool, orderId: string): Promise<Json> {
  const result = await pool.query<{ identity: Json }>(
    `select json_build_object(
       'order', (select json_build_object('id', o.id, 'number', o.number, 'customer_id', o.customer_id,
                   'currency', o.currency, 'locale', o.locale, 'subtotal_amount', o.subtotal_amount::text,
                   'shipping_total', o.shipping_total::text, 'discount_total', o.discount_total::text,
                   'tax_total', o.tax_total::text, 'total_amount', o.total_amount::text, 'placed_at', o.placed_at,
                   'idempotency_key', o.idempotency_key, 'request_fingerprint', o.request_fingerprint)
                 from sales_order o where o.id = $1),
       'items', (select coalesce(json_agg(to_jsonb(i) order by i.position), '[]'::json) from order_item i where i.order_id = $1),
       'shipping', (select to_jsonb(s) from order_shipping s where s.order_id = $1),
       'adjustments', (select coalesce(json_agg(to_jsonb(a) order by a.kind, a.id), '[]'::json) from order_adjustment a where a.order_id = $1),
       'discounts', (select coalesce(json_agg(to_jsonb(d) order by d.id), '[]'::json) from order_discount d where d.order_id = $1)
     ) as identity`,
    [orderId],
  );
  const identity = result.rows[0]?.identity;
  if (identity === undefined) throw new Error("Test setup bug: no order identity");
  return identity;
}

/** The discount part of a store order view (checkout answer, lookup, account detail): what must read back unchanged. */
export function discountViewOf(view: Json): Json {
  const items = view["items"] as Json[];
  return {
    number: view["number"],
    subtotal: view["subtotal"],
    shippingTotal: view["shippingTotal"],
    discountTotal: view["discountTotal"],
    total: view["total"],
    discounts: view["discounts"],
    merchandiseDiscountTotal: view["merchandiseDiscountTotal"],
    shippingDiscountTotal: view["shippingDiscountTotal"],
    items: items.map((item) => ({
      lineTotal: item["lineTotal"],
      discountAmount: item["discountAmount"],
      paidLineTotal: item["paidLineTotal"],
    })),
  };
}

/** The `order` of a placement answer. */
function placedViewOf(order: HistoricalOrder): Json {
  return discountViewOf(order.checkoutAnswer["order"] as Json);
}

async function signedIn(running: RunningApp, order: HistoricalOrder): Promise<Shopper> {
  if (order.customer === null) throw new Error("Test setup bug: a guest order has no account");
  const browser = new Shopper(running.baseUrl);
  const login = await browser.post("/store/account/login", order.customer);
  expect(login.status, `${order.label}: login`).toBe(200);
  return browser;
}

/** The shopper that placed the order: the same guest cart, or the same account signed in again. */
async function originalPrincipal(running: RunningApp, order: HistoricalOrder): Promise<Shopper> {
  if (order.customer !== null) return signedIn(running, order);
  const guest = new Shopper(running.baseUrl);
  guest.setCookie("fluxkit_cart", order.cartCookie ?? "");
  return guest;
}

async function expectStoreViews(running: RunningApp, order: HistoricalOrder): Promise<void> {
  const expected = placedViewOf(order);
  if (order.accessToken !== null) {
    const lookup = await new Shopper(running.baseUrl).post<Json>("/store/orders/lookup", {
      number: order.number,
      accessToken: order.accessToken,
    });
    expect(lookup.status, `${order.label}: guest lookup`).toBe(200);
    expect(discountViewOf(lookup.body)).toEqual(expected);
  }
  if (order.customer !== null) {
    const browser = await signedIn(running, order);
    const detail = await browser.get<Json>(`/store/account/orders/${order.number}`);
    expect(detail.status, `${order.label}: account detail`).toBe(200);
    expect(discountViewOf(detail.body)).toEqual(expected);
    const list = await browser.get<{ items: Json[] }>("/store/account/orders");
    expect(list.status).toBe(200);
    const summary = list.body.items.find((item) => item["number"] === order.number);
    expect(summary, `${order.label}: account list`).toMatchObject({
      total: expected["total"],
      discountTotal: expected["discountTotal"],
      discounts: expected["discounts"],
    });
    const exported = await browser.get<{ orders: Json[] }>("/store/account/data-export");
    expect(exported.status, `${order.label}: data export`).toBe(200);
    const facts = exported.body.orders.find((entry) => entry["number"] === order.number);
    expect(facts?.["discount"], `${order.label}: exported discount`).toMatchObject({
      code: order.code,
    });
  }
}

async function expectAdminViews(running: RunningApp, order: HistoricalOrder): Promise<void> {
  const expected = placedViewOf(order);
  const detail = await http<Json>(running.baseUrl, "GET", `/admin/orders/${order.orderId}`);
  expect(detail.status, `${order.label}: admin detail`).toBe(200);
  const { discounts: adminDiscounts, ...adminRest } = discountViewOf(detail.body);
  const { discounts: storeDiscounts, ...storeRest } = expected;
  expect(adminRest).toEqual(storeRest);
  // The admin entries add the definition id and revision; the rest is the store's.
  expect(adminDiscounts).toEqual(
    (storeDiscounts as Json[]).map((entry) => expect.objectContaining(entry)),
  );
  const list = await http<{ items: Json[]; total: number }>(
    running.baseUrl,
    "GET",
    `/admin/orders?q=${order.number}`,
  );
  expect(list.status).toBe(200);
  expect(list.body.items.map((item) => item["number"])).toEqual([order.number]);
}

/** Queues the `order.placed` mail again through the real handler and renders it: the code and the savings show. */
async function expectMail(running: RunningApp, pool: pg.Pool, order: HistoricalOrder) {
  const eventId = randomUUID();
  await running.app.get(OrderMailHandler, { strict: false }).handle({
    id: eventId,
    type: "order.placed",
    aggregateId: order.orderId,
    payload: { orderId: order.orderId, orderNumber: order.number, status: "paid" },
    occurredAt: new Date(),
    previousFailures: 0,
  });
  const queued = await pool.query<{ variables: Json; locale: string | null }>(
    "select variables, locale from email_message where dedupe_key = $1",
    [`${eventId}:order.placed`],
  );
  const variables = queued.rows[0]?.variables;
  expect(variables, `${order.label}: queued mail`).toMatchObject({
    discountLines: { code: order.code },
  });
  const template = new OrderPlacedEmailTemplate();
  const entry: RegisteredEmailTemplate = {
    template: template.template as RegisteredEmailTemplate["template"],
    catalogs: template.catalogs,
    source: "history",
  };
  const mail = renderEmail(entry, variables, {
    locale: "en",
    defaultLocale: "uk",
    theme: EMAIL_THEME,
    links: { storefront: "https://shop.example.com/en", action: null },
    shopName: "Shop",
  });
  expect(mail.html).toContain(order.code);
  expect(mail.text).toContain(order.code);
}

/**
 * The original request replayed with the original key, cart or account: the same order answers (`200`, same number,
 * same access token, same discount fields; its status and payment are today's), and no second order exists.
 */
async function expectExactReplay(running: RunningApp, pool: pg.Pool, order: HistoricalOrder) {
  const shopper = await originalPrincipal(running, order);
  const replayed = await checkoutAs(shopper, order.checkoutBody, order.idempotencyKey);
  expect(replayed.status, `${order.label}: replay ${JSON.stringify(replayed.body)}`).toBe(200);
  const view = replayed.body.order as unknown as Json;
  expect(view["number"]).toBe(order.number);
  expect(discountViewOf(view)).toEqual(placedViewOf(order));
  expect(replayed.body.accessToken ?? null).toEqual(order.checkoutAnswer["accessToken"] ?? null);
  const placed = await pool.query<{ count: number }>(
    "select count(*)::int as count from sales_order where idempotency_key = $1",
    [order.idempotencyKey],
  );
  expect(placed.rows[0]?.count, `${order.label}: one order for the key`).toBe(1);
}

/** What a history check refunds of each order: a partial amount, or exactly what is left of the discounted paid amount. */
export type HistoryRefund = number | "remainder";

async function paymentAmounts(pool: pg.Pool, paymentId: string) {
  const result = await pool.query<{ amount: string; refunded: string }>(
    "select amount::text as amount, refunded_amount::text as refunded from payment where id = $1",
    [paymentId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error("Test setup bug: no payment");
  return { amount: Number(row.amount), refunded: Number(row.refunded) };
}

function postRefund(running: RunningApp, order: HistoricalOrder, amount: number) {
  return http<{ refund: Json; rule?: string; code?: string }>(
    running.baseUrl,
    "POST",
    `/admin/orders/${order.orderId}/payments/${order.paymentId}/refunds`,
    {
      body: { amount: { amount, currency: "UAH" }, note: "Discounted history fixture" },
      headers: { "idempotency-key": randomUUID() },
    },
  );
}

/**
 * Amount-only refunds on the order's succeeded payment through the admin route (sent to the provider), checking the cap
 * is the DISCOUNTED paid amount (the placement's `total`, e.g. 900 of a gross 1000), not the gross one: what is left plus
 * one minor unit is refused (`409 refund_exceeds_remaining`), then `refund` (a partial amount, or exactly the remainder)
 * is accepted and `payment.refunded_amount` grows by it (to the discounted total for the remainder).
 */
async function expectRefund(
  running: RunningApp,
  pool: pg.Pool,
  order: HistoricalOrder,
  refund: HistoryRefund,
) {
  const paid = ((order.checkoutAnswer["order"] as Json)["total"] as { amount: number }).amount;
  const before = await paymentAmounts(pool, order.paymentId);
  const remaining = paid - before.refunded;
  const over = await postRefund(running, order, remaining + 1);
  expect(over.status, `${order.label}: refund of ${String(remaining + 1)}`).toBe(409);
  expect(over.body).toMatchObject({ code: "rule_violation", rule: "refund_exceeds_remaining" });
  expect(before.amount, `${order.label}: the payment is the discounted total`).toBe(paid);

  const amount = refund === "remainder" ? remaining : refund;
  const refunded = await postRefund(running, order, amount);
  expect(refunded.status, `${order.label}: refund ${JSON.stringify(refunded.body)}`).toBe(202);
  expect(refunded.body.refund).toMatchObject({ status: "succeeded" });
  const after = await paymentAmounts(pool, order.paymentId);
  expect(after.refunded, `${order.label}: refunded amount`).toBe(before.refunded + amount);
  if (refund === "remainder") expect(after.refunded).toBe(paid);
}

/**
 * Every reader of the history on `running`: identity of the rows, the guest lookup, the account detail, list and data
 * export, the admin detail and list, the `order.placed` mail (queued again and rendered), the exact replay of the
 * original request with the original cart or account, and amount-only refunds capped by the discounted paid amount
 * (`expectRefund`: `refund` is a partial amount or the exact remainder); the identity again after all of it.
 */
export async function expectDiscountHistory(
  running: RunningApp,
  pool: pg.Pool,
  orders: readonly HistoricalOrder[],
  refund: HistoryRefund,
): Promise<void> {
  for (const order of orders) {
    expect(await orderIdentity(pool, order.orderId), `${order.label}: identity`).toEqual(
      order.identity,
    );
    await expectStoreViews(running, order);
    await expectAdminViews(running, order);
    await expectMail(running, pool, order);
    await expectExactReplay(running, pool, order);
    await expectRefund(running, pool, order, refund);
    expect(
      await orderIdentity(pool, order.orderId),
      `${order.label}: identity after the reads`,
    ).toEqual(order.identity);
  }
}
