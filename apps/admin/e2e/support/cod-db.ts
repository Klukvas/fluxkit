// Test isolation for `tests/cod.e2e.ts`, written straight into the e2e database the run owns and wipes. TEST-ONLY.
//
// A dispatched COD waybill of the fake carrier stays `created` for ever: its tracking moves only through the fake's
// in-process hook (`setTrackingStatus`), which another process cannot reach, and a dispatched COD waybill cannot be
// cancelled (`cod_dispatched`). A live waybill blocks every later save of the carrier's sender profile
// (`shipping_profile_work_open`, the `carriers` scenario of `shipping.e2e.ts`). So after each COD scenario its waybills get
// the final status the carrier would have reported: `returned` for an order closed as returned, `delivered` otherwise. No
// API route does this and none is added; only this suite's own rows are touched.
//
// `pg` is the API's own dependency, resolved from `apps/api` (as `payments-db.ts` does), so the admin package adds nothing.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { requireE2eDatabaseUrl } from "./env.ts";

interface Client {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rowCount: number | null }>;
  end(): Promise<void>;
}

const apiRoot = resolve(import.meta.dirname, "../../../api");
const { Client } = createRequire(resolve(apiRoot, "package.json"))("pg") as {
  Client: new (options: { connectionString: string }) => Client;
};

/** Ends the open waybills of these orders as the carrier would have; answers how many were ended. */
export async function endOpenShipmentsOf(orderIds: readonly string[]): Promise<number> {
  if (orderIds.length === 0) return 0;
  const client = new Client({ connectionString: requireE2eDatabaseUrl() });
  await client.connect();
  try {
    const result = await client.query(
      `update shipment s
          set status = case when o.cod_closure_disposition = 'returned' then 'returned' else 'delivered' end,
              delivered_at = case when o.cod_closure_disposition = 'returned' then null else now() end,
              next_track_at = null,
              updated_at = now()
         from sales_order o
        where o.id = s.order_id
          and s.order_id = any($1::uuid[])
          and s.status not in ('delivered', 'returned', 'cancelled', 'failed')`,
      [orderIds],
    );
    return result.rowCount ?? 0;
  } finally {
    await client.end();
  }
}
