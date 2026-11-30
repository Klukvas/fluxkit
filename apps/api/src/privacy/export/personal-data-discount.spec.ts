import { buildPersonalDataExport, findForbiddenExportKeys } from "@fluxkit/core";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customer, salesOrder } from "../../database/schema/index.js";
import type { EmailProviderRegistry } from "../../email/registry/index.js";
import type { PaymentProviders } from "../../payments/registry/payment-providers.js";
import type { ShippingProviders } from "../../shipping/registry/index.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { ensureMigrated } from "../../test/migrate.js";
import {
  insertCustomerRow,
  insertDiscountedOrder,
  insertOrderRow,
  insertShippingRow,
} from "../../test/order-discount-rows.js";
import { inRolledBackConnection } from "../../test/rolled-back-db.js";
import { customerSubject } from "../subject.js";
import { PersonalDataReader } from "./personal-data.reader.js";

/** The provider registries only serve `processors()`, which these specs do not call. */
const UNUSED = {} as never;

/**
 * The discount columns the inventory marks as exported (discounts plan 10): line and shipping allocations, the order's
 * `order_discount` snapshot without its internal ids, the cart's selected code, and `order_shipping.estimated_carrier_amount`.
 */
describe("personal data export of discounts (real Postgres, rolled back)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const reader = new PersonalDataReader(
    { defaultLocale: "uk", locales: ["uk", "en"] },
    UNUSED as EmailProviderRegistry,
    UNUSED as PaymentProviders,
    UNUSED as ShippingProviders,
  );

  beforeAll(async () => {
    await ensureMigrated();
  });
  afterAll(async () => {
    await pool.end();
  });

  it("exports the allocations, the snapshot without its ids and the carrier estimate", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const { orderId } = await insertDiscountedOrder(client);
      await client.query(
        "update sales_order set shipping_total = 100, total_amount = 1000 where id = $1",
        [orderId],
      );
      await insertShippingRow(client, orderId, {
        amount: 100,
        discount_amount: 0,
        estimated_carrier_amount: 85,
      });
      const plainOrderId = await insertOrderRow(client);
      const discountedRows = await db.select().from(salesOrder).where(eq(salesOrder.id, orderId));
      const plainRows = await db.select().from(salesOrder).where(eq(salesOrder.id, plainOrderId));
      const facts = await reader.orderFacts(db, [...discountedRows, ...plainRows]);
      const document = buildPersonalDataExport({
        generatedAt: new Date("2031-01-01T00:00:00Z"),
        subject: { kind: "email" },
        account: null,
        orders: facts,
        mail: [],
        sessions: [],
        cart: null,
        processors: [],
      });
      const [discounted, plain] = document.orders;
      expect(discounted?.lines.map((line) => line.discountAmount)).toEqual([100]);
      expect(discounted?.shippingMethod).toMatchObject({
        amount: 100,
        discountAmount: 0,
        estimatedCarrierAmount: 85,
      });
      expect(discounted?.discount).toEqual({
        source: "fixture",
        revision: 1,
        code: "SPRING10",
        type: "percentage",
        currency: "UAH",
        basisPoints: 1000,
        configuredAmount: null,
        merchandiseAmount: 100,
        shippingAmount: 0,
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      });
      expect(plain?.discount).toBeNull();
      expect(findForbiddenExportKeys(document)).toEqual([]);
    });
  });

  it("exports the code selected in the customer's cart", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const customerId = await insertCustomerRow(client);
      await client.query(
        `insert into cart (customer_id, expires_at, discount_selection)
         values ($1, now() + interval '1 day', $2)`,
        [customerId, JSON.stringify({ v: 1, source: "coupons", code: "SUMMER5" })],
      );
      const [row] = await db.select().from(customer).where(eq(customer.id, customerId));
      if (row === undefined) throw new Error("Test setup bug: no customer row");
      const cart = await reader.cartFacts(db, customerSubject(row));
      expect(cart).toEqual({
        lines: [],
        discountSelection: { source: "coupons", code: "SUMMER5" },
      });

      await client.query("update cart set discount_selection = null where customer_id = $1", [
        customerId,
      ]);
      expect(await reader.cartFacts(db, customerSubject(row))).toEqual({
        lines: [],
        discountSelection: null,
      });
    });
  });
});
