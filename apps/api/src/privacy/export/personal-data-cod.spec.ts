import { buildPersonalDataExport, findForbiddenExportKeys } from "@fluxkit/core";
import { inArray } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { salesOrder } from "../../database/schema/index.js";
import type { EmailProviderRegistry } from "../../email/registry/index.js";
import type { PaymentProviders } from "../../payments/registry/payment-providers.js";
import type { ShippingProviders } from "../../shipping/registry/index.js";
import { requireTestDatabaseUrl } from "../../test/env.js";
import { ensureMigrated } from "../../test/migrate.js";
import { insertOrderRow } from "../../test/order-discount-rows.js";
import { inRolledBackConnection } from "../../test/rolled-back-db.js";
import { PersonalDataReader } from "./personal-data.reader.js";

/** The provider registries only serve `processors()`, which this spec does not call. */
const UNUSED = {} as never;

type Queryable = Parameters<Parameters<typeof inRolledBackConnection>[1]>[0];

async function codShipment(client: Queryable, orderId: string, tracking: string): Promise<string> {
  const result = await client.query<{ id: string }>(
    `insert into shipment (order_id, provider_code, status, tracking_number, client_reference, declared_value_amount,
                           currency, payer, weight_grams, length_mm, width_mm, height_mm, cod_amount, cod_currency,
                           cod_confirmed_amount, cod_confirmed_currency)
     select $1, 'cod_test_carrier', 'delivered', $2, number, 0, 'UAH', 'sender', 1, 1, 1, 1, 1000, 'UAH', 1000, 'UAH'
       from sales_order where id = $1
     returning id`,
    [orderId, tracking],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("Test setup bug: no shipment");
  return id;
}

/**
 * The COD columns the inventory marks as exported (ADR 0063 §9, §10): the closure evidence, the payout line (never the
 * admin who entered it) and the shipment's requested and confirmed COD amounts. Real Postgres, rolled back.
 */
describe("personal data export of cash-on-delivery data (real Postgres, rolled back)", () => {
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

  it("exports the payout line of a settled order, the evidence of a closed one and the shipments' COD amounts", async () => {
    await inRolledBackConnection(pool, async (client, db) => {
      const settledId = await insertOrderRow(client, { payment_method: "cod" });
      const settledShipment = await codShipment(client, settledId, "TNSETTLED1");
      await client.query(
        `update sales_order set status = 'fulfilled', fulfilled_at = now(), paid_at = now(),
                payment_reference = 'NP 7', cod_shipment_id = $2 where id = $1`,
        [settledId, settledShipment],
      );
      await client.query(
        `insert into cod_payout (order_id, shipment_id, carrier, waybill, payout_reference, gross_amount, net_amount,
                                 currency)
         values ($1, $2, 'cod_test_carrier', 'TNSETTLED1', 'NP 7', 1000, 970, 'UAH')`,
        [settledId, settledShipment],
      );
      const closedId = await insertOrderRow(client, { payment_method: "cod" });
      const closedShipment = await codShipment(client, closedId, "TNCLOSED1");
      await client.query(
        `update sales_order set status = 'cancelled', fulfilled_at = now(), cancelled_at = now(),
                cancellation_reason = 'Lost', cod_shipment_id = $2, cod_closure_disposition = 'lost',
                cod_closure_evidence = 'Carrier act 5' where id = $1`,
        [closedId, closedShipment],
      );
      const rows = await db
        .select()
        .from(salesOrder)
        .where(inArray(salesOrder.id, [settledId, closedId]));
      const facts = await reader.orderFacts(
        db,
        rows.sort((a, b) => (a.id === settledId ? -1 : b.id === settledId ? 1 : 0)),
      );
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
      const [settled, closed] = document.orders;
      expect(settled?.codPayout).toEqual({
        carrier: "cod_test_carrier",
        waybill: "TNSETTLED1",
        payoutReference: "NP 7",
        grossAmount: 1000,
        netAmount: 970,
        currency: "UAH",
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      });
      expect(settled?.codClosureEvidence).toBeNull();
      expect(settled?.shipments[0]?.cashOnDelivery).toEqual({
        amount: 1000,
        currency: "UAH",
        confirmedAmount: 1000,
        confirmedCurrency: "UAH",
      });
      expect(closed?.codPayout).toBeNull();
      expect(closed?.codClosureEvidence).toBe("Carrier act 5");
      expect(JSON.stringify(document)).not.toContain("codClosureDisposition");
      expect(findForbiddenExportKeys(document)).toEqual([]);
    });
  });
});
