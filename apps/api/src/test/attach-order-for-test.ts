import type pg from "pg";

/** TEST ONLY: model the future ownership state without a production attachment writer. */
export async function attachOrderForTest(
  db: Pick<pg.PoolClient, "query">,
  orderId: string,
  customerId: string,
  attachedAt = new Date(),
): Promise<void> {
  const { rowCount } = await db.query(
    `update sales_order set customer_id = $2, customer_attached_at = $3
     where id = $1 and customer_id is null and access_token_hash is not null`,
    [orderId, customerId, attachedAt],
  );
  if (rowCount !== 1) throw new Error("Expected one guest order to attach in the fixture");
}
