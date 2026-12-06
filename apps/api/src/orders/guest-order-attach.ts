import { Inject, Injectable, Logger } from "@nestjs/common";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { CLOCK, type Clock } from "../auth/clock.js";
import { errorCode, innermostCause } from "../common/error-summary.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { customer, salesOrder } from "../database/schema/index.js";

const CHECKOUT_ATTACH_LOCK_TIMEOUT_MS = 200;
const ATTACH_UPDATE_BATCH_SIZE = 1_000;
type AttachReason = "verification" | "checkout" | "sign_in";

@Injectable()
export class GuestOrderAttach {
  private readonly logger = new Logger(GuestOrderAttach.name);
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The caller already holds the customer row FOR UPDATE (ADR 0070). */
  async attachGuestOrders(
    tx: Transaction,
    customerId: string,
    reason: AttachReason,
  ): Promise<number> {
    const [account] = await tx
      .select({ email: customer.email })
      .from(customer)
      .where(
        and(
          eq(customer.id, customerId),
          eq(customer.isActive, true),
          isNotNull(customer.emailConfirmedInSessionAt),
        ),
      );
    if (account === undefined) return 0;

    const matching = await tx
      .select({ id: salesOrder.id })
      .from(salesOrder)
      .where(
        and(
          eq(salesOrder.email, account.email),
          isNull(salesOrder.customerId),
          isNull(salesOrder.customerAttachedAt),
          isNotNull(salesOrder.accessTokenHash),
        ),
      )
      .orderBy(asc(salesOrder.id))
      .for("update");
    if (matching.length === 0) return 0;

    // Read the clock once after all row locks are held. Bound each UPDATE's parameter count.
    const customerAttachedAt = this.clock.now();
    const ids = matching.map(({ id }) => id);
    let attachedCount = 0;
    for (let offset = 0; offset < ids.length; offset += ATTACH_UPDATE_BATCH_SIZE) {
      const attached = await tx
        .update(salesOrder)
        .set({ customerId, customerAttachedAt })
        .where(
          and(
            inArray(salesOrder.id, ids.slice(offset, offset + ATTACH_UPDATE_BATCH_SIZE)),
            isNull(salesOrder.customerId),
            isNull(salesOrder.customerAttachedAt),
          ),
        )
        .returning({ id: salesOrder.id });
      attachedCount += attached.length;
    }
    if (attachedCount > 0) {
      this.logger.log(`Guest orders attached: ${String(attachedCount)} (${reason})`);
    }
    return attachedCount;
  }

  /** Start only after the new guest checkout has sent its response. Sign-in catches up if this fails. */
  afterCheckout(orderId: string): void {
    const work = this.attachAfterCheckout(orderId).finally(() => {
      this.inFlight.delete(work);
    });
    this.inFlight.add(work);
  }

  /** Test support only. After receiving the checkout response, specs can await its background work. */
  async settled(): Promise<void> {
    await Promise.all(this.inFlight);
  }

  private async attachAfterCheckout(orderId: string): Promise<void> {
    try {
      const [account] = await this.db
        .select({ id: customer.id })
        .from(salesOrder)
        .innerJoin(customer, eq(customer.email, salesOrder.email))
        .where(
          and(
            eq(salesOrder.id, orderId),
            isNotNull(customer.emailConfirmedInSessionAt),
            eq(customer.isActive, true),
          ),
        );
      if (account === undefined) return;

      await withTransaction(
        this.db,
        async (tx) => {
          await tx.execute(
            sql`select set_config('lock_timeout', ${String(CHECKOUT_ATTACH_LOCK_TIMEOUT_MS)}, true)`,
          );
          await tx
            .select({ id: customer.id })
            .from(customer)
            .where(eq(customer.id, account.id))
            .for("update");
          await this.attachGuestOrders(tx, account.id, "checkout");
        },
        { isolationLevel: "read committed" },
      );
    } catch (error) {
      const code = error instanceof Error ? errorCode(innermostCause(error)) : undefined;
      this.logger.warn(`Guest order attach after checkout failed: ${code ?? "unknown"}`);
    }
  }
}
