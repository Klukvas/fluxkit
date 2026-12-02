import { and, asc, desc, eq, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import type { DbExecutor, Transaction } from "../common/transaction.js";
import {
  codBankProfileVersion,
  integration,
  orderShipping,
  salesOrder,
  shipment,
} from "../database/schema/index.js";
import { CLOSED_SHIPMENT_SQL } from "../orders/cod/closed-shipment.js";

/** Discovery uses only the identity of the winning row (R1); it never reads payment instructions. */
export async function currentCodBankProfileId(
  db: DbExecutor,
  providerCode: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: codBankProfileVersion.id })
    .from(codBankProfileVersion)
    .where(eq(codBankProfileVersion.providerCode, providerCode))
    .orderBy(desc(codBankProfileVersion.version))
    .limit(1);
  return row?.id ?? null;
}

/** Serializes placement with owner saves, including the first save. The second statement sees the lock winner. */
export async function lockCurrentCodBankProfileId(
  tx: Transaction,
  providerCode: string,
): Promise<string | null> {
  const [parent] = await tx
    .select({ id: integration.id })
    .from(integration)
    .where(and(eq(integration.kind, "shipping"), eq(integration.providerCode, providerCode)))
    .for("share");
  return parent === undefined ? null : currentCodBankProfileId(tx, providerCode);
}

function profileIdentity(
  pin: string | typeof salesOrder.codBankProfileVersionId,
  providerCode: string | typeof orderShipping.providerCode,
) {
  return and(
    eq(codBankProfileVersion.id, pin),
    eq(codBankProfileVersion.providerCode, providerCode),
  );
}

/** Checks a stored pin against the shipping snapshot without reading the payout instructions. */
export async function hasPinnedCodBankProfile(
  db: DbExecutor,
  pin: string,
  providerCode: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: codBankProfileVersion.id })
    .from(codBankProfileVersion)
    .where(profileIdentity(pin, providerCode));
  return row !== undefined;
}

export async function listBlockedCodProfiles(db: DbExecutor, providerCode: string) {
  const rows = await db
    .select({ orderId: salesOrder.id, orderNumber: salesOrder.number })
    .from(salesOrder)
    .innerJoin(orderShipping, eq(orderShipping.orderId, salesOrder.id))
    .leftJoin(
      codBankProfileVersion,
      profileIdentity(salesOrder.codBankProfileVersionId, orderShipping.providerCode),
    )
    .where(
      and(
        eq(salesOrder.codCollection, "carrier"),
        eq(salesOrder.status, "awaiting_payment"),
        or(
          and(
            eq(orderShipping.providerCode, providerCode),
            isNull(salesOrder.codBankProfileVersionId),
          ),
          and(isNotNull(salesOrder.codBankProfileVersionId), isNull(codBankProfileVersion.id)),
        ),
        notExists(
          db
            .select({ id: shipment.id })
            .from(shipment)
            .where(
              and(
                eq(shipment.orderId, salesOrder.id),
                sql`(${shipment.operation} is not null or not ${CLOSED_SHIPMENT_SQL})`,
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(salesOrder.placedAt), asc(salesOrder.id))
    .limit(100);
  return rows.map((row) => ({ ...row, reason: "cod_profile_unavailable" as const }));
}
