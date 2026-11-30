import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { PaymentCreateService } from "../../payments/payment-create.service.js";
import type { RunningApp } from "../app.js";
import { CartCatalog } from "../cart-fixtures.js";
import type { CartResult } from "../cart-helpers.js";
import { createTestCustomer } from "../customer-fixtures.js";
import { money } from "../discount-checkout.js";
import {
  adoptInvoices,
  expectDiscountHistory,
  invoicesOf,
  orderIdentity,
  paymentProviderOf,
  startHistoryApp,
  type DiscountHistoryManifest,
  type HistoricalOrder,
} from "../discount-history.js";
import { http } from "../http.js";
import { insertAdminUserRow } from "../inventory-fixtures.js";
import { migrateForward } from "../migrate.js";
import { checkoutAs, checkoutBody, orderRow } from "../order-http.js";
import { createScratchDatabase, type ScratchDatabase } from "../scratch-database.js";
import { Shopper } from "../shopper.js";
import { COUPONS_MIGRATIONS } from "./coupons-world.js";

const BASE = "/admin/coupons";
const ROUTE = "/store/cart/coupon";
const GENEROUS = { maxAttempts: 100_000, windowMinutes: 10 };
const COUPON_LIMITS = { couponApply: GENEROUS, couponApplyCart: GENEROUS };
const PASSWORD = "history fixture password 0123456789";
/**
 * Set by the `deleted` mode of `scripts/feature-matrix.sh`: keep the database and write the manifest there, so the core
 * check (`discount-history.check.ts`) reads the same history once this folder and the package are deleted.
 */
const MANIFEST_PATH = process.env["DISCOUNT_HISTORY_MANIFEST"];

interface AdminCoupon {
  id: string;
  code: string;
  revision: number;
  targets: { id: string; removed: boolean }[];
}

/**
 * Discounts plan 13, the PR 3 historical fixture (the main proof of PR 3): ONE scratch `_test` database, migrated forward
 * once with the coupons (never reset between phases, so no migration-set reconciliation can erase history).
 * 1. ON: coupons made through the admin routes target independently deletable catalog rows (an empty category, a draft
 *    product, a removable variant of a draft product) next to live ones; a guest and an account place discounted orders
 *    with real coupons and pay them.
 * 2. OFF on the same database: the coupon tables stay; guest, account and admin history, the order mail, the data export,
 *    the exact replay with the original cart and account and an amount-only refund all read the same rows; the targeted
 *    category, draft product and variant are deleted through the ordinary admin routes; the order rows never change.
 * 3. ON again: the removed targets match nothing (a code never widens) and the admin read marks them removed; the live
 *    target still matches; the history reads the same.
 * The deleted build is the `deleted` matrix mode: it keeps this database (`DISCOUNT_HISTORY_MANIFEST`) and runs the core
 * `discount-history.check.ts` after deleting the feature. A fresh database without the feature is the `off` matrix mode.
 */
describe("discounted history on one database: coupons on, off, on again", () => {
  let database: ScratchDatabase;
  let pool: pg.Pool;
  let adminUserId = "";
  let invoices: Record<string, unknown>[] = [];
  const orders: HistoricalOrder[] = [];
  const ids = {
    keptCategory: "",
    emptyCategory: "",
    draftProduct: "",
    variantProduct: "",
    removableVariant: "",
    keptVariant: "",
    p1Variant: "",
    p2Product: "",
    p2Variant: "",
  };
  const coupons: Record<"category" | "product" | "variant", AdminCoupon> = {
    category: { id: "", code: "", revision: 0, targets: [] },
    product: { id: "", code: "", revision: 0, targets: [] },
    variant: { id: "", code: "", revision: 0, targets: [] },
  };

  const adminCoupon = (running: RunningApp, id: string) =>
    http<AdminCoupon>(running.baseUrl, "GET", `${BASE}/${id}`);

  async function category(): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `insert into category (slug, name) values ($1, '{"uk":"Категорія","en":"Category"}') returning id`,
      [`history-${randomUUID().slice(0, 12)}`],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Test setup bug: no category");
    return id;
  }

  /** An ACTIVE percentage coupon made through the admin routes. */
  async function createCoupon(
    running: RunningApp,
    code: string,
    basisPoints: number,
    scope: "category" | "product" | "variant",
    targets: string[],
  ): Promise<AdminCoupon> {
    const created = await http<AdminCoupon>(running.baseUrl, "POST", BASE, {
      body: { code, type: "percentage", basisPoints, scope, targets },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const activated = await http<AdminCoupon>(
      running.baseUrl,
      "PATCH",
      `${BASE}/${created.body.id}`,
      {
        body: { revision: created.body.revision, active: true },
      },
    );
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    return activated.body;
  }

  /** Places the shopper's cart with `code`, pays it online (test provider, signed webhook) and records it. */
  async function placeAndPay(
    running: RunningApp,
    who: Shopper,
    input: {
      label: string;
      code: string;
      total: number;
      discount: number;
      customer: HistoricalOrder["customer"];
    },
  ): Promise<void> {
    const body = checkoutBody(input.total, {
      shippingAddress: undefined,
      discountCode: input.code,
      expectedDiscountTotal: money(-input.discount),
      ...(input.customer === null
        ? { email: `history-${randomUUID()}@example.test` }
        : { email: undefined }),
    });
    const key = randomUUID();
    const placed = await checkoutAs(who, body, key);
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const number = placed.body.order?.number ?? "";
    const orderId = (await orderRow(pool, number)).id;
    const created = await running.app.get(PaymentCreateService).createPaymentForOrder({
      orderId,
      idempotencyKey: randomUUID(),
      createdBy: input.customer === null ? "guest" : "customer",
      locale: null,
    });
    if (created.kind !== "created") throw new Error(`payment not created: ${created.kind}`);
    const payment = await pool.query<{ provider_payment_id: string }>(
      "select provider_payment_id from payment where id = $1",
      [created.payment.paymentId],
    );
    const invoiceId = payment.rows[0]?.provider_payment_id ?? "";
    const provider = paymentProviderOf(running);
    provider.setStatus(invoiceId, "succeeded");
    const webhook = provider.webhookFor(invoiceId);
    const notified = await fetch(`${running.baseUrl}/webhooks/payments/fake`, {
      method: "POST",
      headers: webhook.headers,
      body: Buffer.from(webhook.rawBody),
    });
    expect(notified.status, await notified.text()).toBe(200);
    const status = await pool.query<{ status: string }>(
      "select status from sales_order where id = $1",
      [orderId],
    );
    expect(status.rows[0]?.status).toBe("paid");
    orders.push({
      label: input.label,
      orderId,
      number,
      code: input.code,
      accessToken: placed.body.accessToken ?? null,
      customer: input.customer,
      cartCookie: input.customer === null ? (who.cookie("fluxkit_cart") ?? null) : null,
      idempotencyKey: key,
      checkoutBody: body,
      checkoutAnswer: placed.body as unknown as Record<string, unknown>,
      paymentId: created.payment.paymentId,
      identity: await orderIdentity(pool, orderId),
    });
  }

  async function couponTableCounts(): Promise<Record<string, number>> {
    const result = await pool.query<Record<string, number>>(
      `select (select count(*) from coupon)::int as coupon,
              (select count(*) from coupon_category)::int as category,
              (select count(*) from coupon_product)::int as product,
              (select count(*) from coupon_variant)::int as variant`,
    );
    return result.rows[0] ?? {};
  }

  beforeAll(async () => {
    database = await createScratchDatabase("fluxkit_coupons");
    await migrateForward(database.url, [COUPONS_MIGRATIONS]);
    pool = new pg.Pool({ connectionString: database.url });
    adminUserId = await insertAdminUserRow(pool);
  });
  afterAll(async () => {
    await pool.end();
    if (MANIFEST_PATH === undefined) {
      await database.drop();
      return;
    }
    const manifest: DiscountHistoryManifest = {
      version: 2,
      databaseUrl: database.url,
      // What drizzle/0000_coupons.down.sql drops before the deleted build reads the history.
      removedFeature: {
        tables: [
          "coupon",
          "coupon_currency",
          "coupon_category",
          "coupon_product",
          "coupon_variant",
        ],
        migrationsTable: "drizzle.__drizzle_migrations_feature_coupons",
      },
      adminUserId,
      orders,
      invoices,
    };
    writeFileSync(MANIFEST_PATH, JSON.stringify(manifest), { mode: 0o600 });
  });

  it("1. coupons on: admin-made coupons, discounted guest and account orders, paid", async () => {
    const on = await startHistoryApp(database.url, adminUserId, {
      enabledFeatures: ["coupons"],
      rateLimits: { checkout: GENEROUS, paymentRefund: GENEROUS, ...COUPON_LIMITS },
    });
    try {
      const catalog = new CartCatalog(pool);
      await catalog.init();
      ids.keptCategory = await category();
      ids.emptyCategory = await category();
      const p1 = await catalog.simple({ price: 1000, digital: true });
      ids.p1Variant = p1.variantId;
      await pool.query(
        "insert into product_category (product_id, category_id, is_primary) values ($1, $2, true)",
        [p1.productId, ids.keptCategory],
      );
      const p2 = await catalog.simple({ price: 2000, digital: true });
      ids.p2Product = p2.productId;
      ids.p2Variant = p2.variantId;
      const draft = await catalog.product({ status: "draft" });
      await catalog.variant(draft.id, { isDefault: true });
      ids.draftProduct = draft.id;
      const coloured = await catalog.product({ status: "draft", withColors: true });
      ids.variantProduct = coloured.id;
      ids.keptVariant = await catalog.variant(coloured.id, { color: "red" });
      ids.removableVariant = await catalog.variant(coloured.id, { color: "blue" });

      coupons.category = await createCoupon(on, "HISTCAT10", 1000, "category", [
        ids.keptCategory,
        ids.emptyCategory,
      ]);
      coupons.product = await createCoupon(on, "HISTPROD20", 2000, "product", [
        ids.p2Product,
        ids.draftProduct,
      ]);
      coupons.variant = await createCoupon(on, "HISTVAR15", 1500, "variant", [
        ids.removableVariant,
      ]);

      const guest = new Shopper(on.baseUrl);
      expect(
        (await guest.post("/store/cart/items", { variantId: p1.variantId, quantity: 1 })).status,
      ).toBe(200);
      const guestApplied = await guest.request<CartResult>("PUT", ROUTE, {
        body: { code: "HISTCAT10" },
      });
      expect(guestApplied.body).toMatchObject({ discountTotal: money(-100), total: money(900) });
      await placeAndPay(on, guest, {
        label: "guest order (category code)",
        code: "HISTCAT10",
        total: 900,
        discount: 100,
        customer: null,
      });

      const account = await createTestCustomer(on.app.get<Database>(DRIZZLE), {
        password: PASSWORD,
      });
      const member = new Shopper(on.baseUrl);
      expect(
        (await member.post("/store/account/login", { email: account.email, password: PASSWORD }))
          .status,
      ).toBe(200);
      expect(
        (await member.post("/store/cart/items", { variantId: p2.variantId, quantity: 1 })).status,
      ).toBe(200);
      const memberApplied = await member.request<CartResult>("PUT", ROUTE, {
        body: { code: "HISTPROD20" },
      });
      expect(memberApplied.body).toMatchObject({ discountTotal: money(-400), total: money(1600) });
      await placeAndPay(on, member, {
        label: "account order (product code)",
        code: "HISTPROD20",
        total: 1600,
        discount: 400,
        customer: { email: account.email, password: PASSWORD },
      });
      invoices = invoicesOf(on);
    } finally {
      await on.app.close();
    }
  });

  it("2. coupons off on the same database: every reader, replay and refund; the targeted catalog rows deleted", async () => {
    expect(orders).toHaveLength(2);
    const off = await startHistoryApp(database.url, adminUserId);
    try {
      adoptInvoices(off, invoices);
      // The coupon tables and rows stay while the feature is off.
      expect(await couponTableCounts()).toEqual({ coupon: 3, category: 2, product: 2, variant: 1 });
      expect((await http(off.baseUrl, "GET", BASE)).status).toBe(404);
      expect(
        (await new Shopper(off.baseUrl).request("PUT", ROUTE, { body: { code: "HISTCAT10" } }))
          .status,
      ).toBe(404);

      await expectDiscountHistory(off, pool, orders, 100);

      // Ordinary catalog lifecycle while off: no coupon foreign key can block it.
      const remove = (path: string) => http(off.baseUrl, "DELETE", path);
      expect((await remove(`/admin/categories/${ids.emptyCategory}`)).status).toBe(204);
      expect((await remove(`/admin/products/${ids.draftProduct}`)).status).toBe(204);
      expect(
        (await remove(`/admin/products/${ids.variantProduct}/variants/${ids.removableVariant}`))
          .status,
      ).toBe(204);
      expect(await couponTableCounts()).toEqual({ coupon: 3, category: 2, product: 2, variant: 1 });
      for (const order of orders) {
        expect(await orderIdentity(pool, order.orderId), order.label).toEqual(order.identity);
      }
      invoices = invoicesOf(off);
    } finally {
      await off.app.close();
    }
  });

  it("3. coupons on again: removed targets match nothing and read as removed; the history is unchanged", async () => {
    const again = await startHistoryApp(database.url, adminUserId, {
      enabledFeatures: ["coupons"],
      rateLimits: { checkout: GENEROUS, paymentRefund: GENEROUS, ...COUPON_LIMITS },
    });
    try {
      adoptInvoices(again, invoices);
      const byId = (coupon: AdminCoupon) =>
        Object.fromEntries(coupon.targets.map((target) => [target.id, target.removed]));
      expect(byId((await adminCoupon(again, coupons.category.id)).body)).toEqual({
        [ids.keptCategory]: false,
        [ids.emptyCategory]: true,
      });
      expect(byId((await adminCoupon(again, coupons.product.id)).body)).toEqual({
        [ids.p2Product]: false,
        [ids.draftProduct]: true,
      });
      expect(byId((await adminCoupon(again, coupons.variant.id)).body)).toEqual({
        [ids.removableVariant]: true,
      });

      const catalog = new CartCatalog(pool);
      await catalog.init();
      const stranger = await catalog.simple({ price: 3000, digital: true });
      const shopper = new Shopper(again.baseUrl);
      expect(
        (await shopper.post("/store/cart/items", { variantId: stranger.variantId, quantity: 1 }))
          .status,
      ).toBe(200);
      // Only removed (or unrelated) targets: unavailable, never widened to the whole order.
      for (const code of ["HISTVAR15", "HISTPROD20", "HISTCAT10"]) {
        const refused = await shopper.request<CartResult>("PUT", ROUTE, { body: { code } });
        expect(refused.status, code).toBe(409);
        expect(refused.body).toMatchObject({ code: "discount_unavailable" });
      }
      // The live target of the same code still matches.
      expect(
        (await shopper.post("/store/cart/items", { variantId: ids.p1Variant, quantity: 1 })).status,
      ).toBe(200);
      const applied = await shopper.request<CartResult>("PUT", ROUTE, {
        body: { code: "HISTCAT10" },
      });
      expect(applied.status, JSON.stringify(applied.body)).toBe(200);
      expect(applied.body).toMatchObject({ discountTotal: money(-100), total: money(3900) });

      await expectDiscountHistory(again, pool, orders, 50);
      invoices = invoicesOf(again);
    } finally {
      await again.app.close();
    }
  });
});
