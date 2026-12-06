import { Inject, Injectable } from "@nestjs/common";
import {
  MAX_SAVED_ADDRESSES,
  savedAddressIdentity,
  type SavedAddressPayload,
  type Sha256Hex,
} from "@fluxkit/core";
import { and, eq, sql } from "drizzle-orm";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import type { DbExecutor, Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { customer, customerAddress } from "../../database/schema/index.js";
import { savedAddressColumns, type SavedAddressRow } from "./saved-address.mapper.js";

export const SAVED_ADDRESS_SHA256 = Symbol("SAVED_ADDRESS_SHA256");

function owned(customerId: string, id: string) {
  return and(eq(customerAddress.customerId, customerId), eq(customerAddress.id, id));
}

/** All writes require the customer row lock, including writes that originate in checkout. */
@Injectable()
export class SavedAddressesRepository {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SAVED_ADDRESS_SHA256) private readonly sha256: Sha256Hex,
  ) {}

  async lockOwner(tx: Transaction, customerId: string): Promise<boolean> {
    const rows = await tx
      .select({ id: customer.id })
      .from(customer)
      .where(eq(customer.id, customerId))
      .for("no key update");
    return rows.length > 0;
  }

  list(customerId: string, db: DbExecutor = this.db): Promise<SavedAddressRow[]> {
    return db.select().from(customerAddress).where(eq(customerAddress.customerId, customerId));
  }

  async find(
    customerId: string,
    id: string,
    db: DbExecutor = this.db,
  ): Promise<SavedAddressRow | undefined> {
    const [row] = await db.select().from(customerAddress).where(owned(customerId, id));
    return row;
  }

  key(payload: SavedAddressPayload): string {
    return this.sha256(savedAddressIdentity(payload));
  }

  async duplicate(
    tx: Transaction,
    customerId: string,
    dedupKey: string,
  ): Promise<SavedAddressRow | undefined> {
    const [row] = await tx
      .select()
      .from(customerAddress)
      .where(
        and(eq(customerAddress.customerId, customerId), eq(customerAddress.dedupKey, dedupKey)),
      );
    return row;
  }

  async clearDefault(tx: Transaction, customerId: string): Promise<void> {
    await tx
      .update(customerAddress)
      .set({ isDefault: false })
      .where(and(eq(customerAddress.customerId, customerId), eq(customerAddress.isDefault, true)));
  }

  async insert(
    tx: Transaction,
    values: typeof customerAddress.$inferInsert,
  ): Promise<SavedAddressRow> {
    const [row] = await tx.insert(customerAddress).values(values).returning();
    if (row === undefined) throw new Error("Saved address insert returned no row");
    return row;
  }

  async update(
    tx: Transaction,
    customerId: string,
    id: string,
    patch: PgUpdateSetSource<typeof customerAddress>,
  ): Promise<SavedAddressRow> {
    const [row] = await tx
      .update(customerAddress)
      .set(patch)
      .where(owned(customerId, id))
      .returning();
    if (row === undefined) throw new Error("Locked saved address disappeared");
    return row;
  }

  async delete(tx: Transaction, customerId: string, id: string): Promise<void> {
    await tx.delete(customerAddress).where(owned(customerId, id));
  }

  async rememberInTransaction(
    tx: Transaction,
    customerId: string,
    payload: SavedAddressPayload,
  ): Promise<"remembered" | "full"> {
    const dedupKey = this.key(payload);
    const existing = await this.duplicate(tx, customerId, dedupKey);
    if (existing !== undefined) {
      await this.update(tx, customerId, existing.id, {
        lastUsedAt: sql`now()`,
        ...(payload.kind === "pickup_point" ? { pickupPoint: payload.pickupPoint } : {}),
      });
      return "remembered";
    }
    const rows = await this.list(customerId, tx);
    if (rows.length >= MAX_SAVED_ADDRESSES) return "full";
    await this.insert(tx, {
      ...savedAddressColumns(payload),
      customerId,
      dedupKey,
      isDefault: rows.length === 0,
    });
    return "remembered";
  }
}
