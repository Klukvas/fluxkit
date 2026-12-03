import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  codDispatchDeadline,
  COD_PAYMENT_METHOD,
  formatOrderNumber,
  isLineOnHand,
  guestAccessExpiresAt,
  orderExpiresAt,
  reservationExpiresAt,
  type CartLine,
  type OrderLineSnapshot,
  type StoreLocale,
} from "@fluxkit/core";
import type { CartOwner } from "../cart/cart.service.js";
import { CART_CONFIG, cartExpiry, type CartConfig } from "../cart/cart-config.js";
import { CartRepository, type CartRow } from "../cart/cart.repository.js";
import { isUniqueViolation } from "../common/postgres-errors.js";
import { checkoutRefused, idempotencyKeyReused } from "../common/problem.js";
import type { Transaction } from "../common/transaction.js";
import { SavedAddressesRepository } from "../customers/addresses/saved-address.repository.js";
import { ReservationsService } from "../inventory/reservations/reservations.service.js";
import type { ReservedLine } from "../inventory/reservations/reservations.types.js";
import { codBackorderRefusal } from "../payments/cod-checkout.js";
import { ShippingCheckoutService } from "../shipping/store/shipping-checkout.service.js";
import { deriveAccessToken, type IssuedAccessToken } from "./access-token.js";
import { savedPlaceOf } from "./checkout-saved-address.js";
import { CheckoutDiscounts } from "./checkout-discount.js";
import { fingerprintsEqual } from "./checkout-fingerprint.js";
import type { CheckoutInput } from "./checkout-input.js";
import type { OrderPricing } from "./checkout-pricing.js";
import { hasGuestAccess } from "./guest-access.js";
import { OrderViewService } from "./order-view.js";
import { ORDERS_CONFIG, type OrdersConfig } from "./orders-config.js";
import { OrdersRepository, type NewOrder, type OrderRow } from "./orders.repository.js";
import type { CheckoutResponse } from "./orders.schemas.js";
import { OrdersService } from "./orders.service.js";

const ORDER_NUMBER_KEY = "sales_order_number_key";
/** The plan (ADR 0017): a collision of the 40-bit number retries with a new one at most 5 times, then fails loudly. */
const ORDER_NUMBER_ATTEMPTS = 5;

/** What `persist` writes: the request, the priced order and the time of the placement. */
export interface Placement {
  readonly owner: CartOwner;
  readonly cartId: string;
  /** Whether the cart row holds a selection to clear (a code-free cart writes nothing extra). */
  readonly clearSelection: boolean;
  readonly idempotencyKey: string;
  readonly fingerprint: string;
  readonly input: CheckoutInput;
  readonly locale: StoreLocale;
  readonly stored: readonly CartLine[];
  readonly lines: readonly OrderLineSnapshot[];
  readonly priced: OrderPricing;
  readonly paymentMethod: string | null;
  readonly codBankProfileVersionId: string | null;
  readonly placedAt: Date;
  /** The clock at the start of the attempt (cart expiry); the placement time is `placedAt`. */
  readonly now: Date;
}

export type CheckoutOutcome =
  | { readonly status: 200; readonly response: CheckoutResponse }
  | {
      readonly status: 201;
      readonly response: CheckoutResponse;
      /** Internal only. Lets the response finish before a guest order starts attachment (ADR 0070). */
      readonly guestOrderId?: string;
    };

/** What the replay of a key compares: the order found, who asks now, from which cart, with which request. */
export interface ReplayRequest {
  readonly existing: OrderRow;
  readonly owner: CartOwner;
  readonly cart: CartRow | undefined;
  readonly fingerprint: string;
  readonly locale: StoreLocale;
  readonly now: Date;
}

/**
 * The writes of a placement inside the checkout's transaction (`CheckoutService` owns the transaction, the locks and the
 * pricing): the order row, the reservation and items, the shipping and discount snapshots, the journal, the emptied cart,
 * and the answer to a replay of the same key. Never opens a transaction or takes a catalog lock itself.
 */
@Injectable()
export class CheckoutOrderWriter {
  private readonly logger = new Logger("CheckoutOrderWriter");

  constructor(
    @Inject(CartRepository) private readonly carts: CartRepository,
    @Inject(ReservationsService) private readonly reservations: ReservationsService,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(OrdersService) private readonly orderService: OrdersService,
    @Inject(OrderViewService) private readonly views: OrderViewService,
    @Inject(CART_CONFIG) private readonly cartConfig: CartConfig,
    @Inject(ORDERS_CONFIG) private readonly config: OrdersConfig,
    @Inject(ShippingCheckoutService) private readonly shipping: ShippingCheckoutService,
    @Inject(CheckoutDiscounts) private readonly discounts: CheckoutDiscounts,
    @Inject(SavedAddressesRepository) private readonly addresses: SavedAddressesRepository,
  ) {}

  /**
   * Plan 6.1 steps 6 and 7: the order with the totals of core, the stock reservation (all or nothing), the items with their
   * discount allocations, the shipping snapshot with its waiver, the journal and `order.placed`, then the discount
   * snapshot and `discount.redeemed` (positive benefit only), and the emptied cart without its selection. A refusal or a
   * failure anywhere rolls all of it back. `numberBytes` draws the 40 random bits of each order number attempt.
   */
  async persist(
    tx: Transaction,
    placement: Placement,
    numberBytes: () => Uint8Array,
  ): Promise<CheckoutOutcome> {
    const { owner, priced, idempotencyKey } = placement;
    const expiresAt = this.expiryOf(placement);
    // The id is drawn here, not by the database, because the guest token is derived from it (ADR 0023).
    const orderId = randomUUID();
    const guestToken =
      owner.kind === "guest" ? this.guestToken(orderId, idempotencyKey) : undefined;
    const order = await this.insertOrder(
      tx,
      this.orderValues(placement, { orderId, expiresAt, guestToken }),
      numberBytes,
    );
    await this.writeLines(tx, order, placement, expiresAt);
    // The method is locked after inventory. A mode change since pricing rolls back the order and its COD snapshot.
    const destination =
      priced.shipping === undefined
        ? null
        : await this.shipping.write(
            tx,
            order.id,
            priced.shipping,
            this.discounts.shippingAllocation(priced.discount),
            order.codCollection !== null,
          );
    if (owner.kind === "customer") {
      const payload = savedPlaceOf(placement.input, placement.lines, priced, destination);
      if (
        payload !== undefined &&
        (await this.addresses.rememberInTransaction(tx, owner.customerId, payload)) === "full"
      ) {
        this.logger.log({
          code: "saved_address_limit",
          customerId: owner.customerId,
          orderId: order.id,
        });
      }
    }
    await this.orderService.recordPlacement(tx, order, {
      type: owner.kind === "customer" ? "customer" : "guest",
    });
    if (priced.discount !== undefined) {
      await this.discounts.record(tx, order.id, priced.discount);
    }
    await this.emptyCart(tx, placement);
    const view = await this.views.view(tx, order, placement.locale);
    return {
      status: 201,
      ...(guestToken === undefined
        ? { response: { order: view } }
        : { response: { order: view, accessToken: guestToken.token }, guestOrderId: order.id }),
    };
  }

  /**
   * The order's `expires_at`: a cash-on-delivery order gets its dispatch deadline (ADR 0063 §5: `ORDER_COD_DISPATCH_TTL_HOURS`,
   * never the payment TTL, so no invoice margin or expiry deferral applies); every other order the payment TTL. The
   * reservations add core's grace to it either way (`writeLines`).
   */
  private expiryOf(placement: Placement): Date {
    return placement.paymentMethod === COD_PAYMENT_METHOD
      ? codDispatchDeadline(placement.placedAt, this.config.codDispatchTtlHours)
      : orderExpiresAt(placement.placedAt, this.config.paymentTtlMinutes);
  }

  /** The order row of a placement, without its number (drawn per insert attempt). */
  private orderValues(
    placement: Placement,
    drawn: {
      readonly orderId: string;
      readonly expiresAt: Date;
      readonly guestToken: IssuedAccessToken | undefined;
    },
  ): Omit<NewOrder, "number"> {
    const { owner, input, priced, placedAt } = placement;
    const { totals } = priced;
    const { guestToken } = drawn;
    return {
      id: drawn.orderId,
      status: "awaiting_payment",
      paymentMethod: placement.paymentMethod,
      codCollection: codCollectionOf(placement),
      codBankProfileVersionId: placement.codBankProfileVersionId,
      customerId: owner.kind === "customer" ? owner.customerId : null,
      email: input.email,
      phone: input.phone,
      firstName: input.firstName,
      lastName: input.lastName,
      shippingAddress: priced.shippingAddress,
      billingAddress: input.billingAddress,
      locale: placement.locale.locale,
      currency: totals.total.currency,
      subtotalAmount: totals.subtotal.amount,
      shippingTotal: totals.shippingTotal.amount,
      discountTotal: totals.discountTotal.amount,
      taxTotal: totals.taxTotal.amount,
      totalAmount: totals.total.amount,
      accessTokenHash: guestToken?.hash ?? null,
      accessExpiresAt:
        guestToken === undefined
          ? null
          : guestAccessExpiresAt(placedAt, this.config.guestAccessDays),
      idempotencyKey: placement.idempotencyKey,
      requestFingerprint: placement.fingerprint,
      placedAt,
      expiresAt: drawn.expiresAt,
    };
  }

  /** Reserves at the default location (all or nothing; the number is the reference of every hold), then the items. */
  private async writeLines(
    tx: Transaction,
    order: OrderRow,
    placement: Placement,
    expiresAt: Date,
  ): Promise<void> {
    const { lines, priced } = placement;
    const reserved = await this.reserve(tx, order, placement, expiresAt);
    const itemRows = await this.orders.insertItems(
      tx,
      lines.map((line, position) => ({
        orderId: order.id,
        position,
        productId: line.productId,
        variantId: line.variantId,
        sku: line.sku,
        productTitle: { ...line.productTitle },
        variantTitle: line.variantTitle === null ? null : { ...line.variantTitle },
        optionValues: line.optionValues.map((entry) => ({
          option: { ...entry.option },
          value: { ...entry.value },
        })),
        imageUrl: line.imageUrl,
        unitAmount: line.unitPrice.amount,
        compareAtAmount: line.compareAtAmount,
        quantity: line.quantity,
        lineTotal: line.lineTotal.amount,
        discountAmount: this.discounts.lineAllocation(priced.discount, line.variantId),
        currency: line.unitPrice.currency,
        requiresShipping: line.requiresShipping,
      })),
    );
    const itemByPosition = new Map(itemRows.map((row) => [row.position, row.id]));
    await this.orders.insertReservationLinks(
      tx,
      reserved.flatMap((entry, position) => {
        const orderItemId = itemByPosition.get(position);
        if (orderItemId === undefined) {
          throw new Error(`Order line ${String(position)} was not inserted`);
        }
        return entry.kind === "reserved"
          ? [{ orderItemId, reservationId: entry.reservation.id }]
          : [];
      }),
    );
  }

  /**
   * The holds of every line, all or nothing. A cash-on-delivery order also needs every hold covered by stock on hand: the
   * placement check read the levels before their locks, this is the same rule under them (ADR 0063 §7), and the refusal
   * rolls the whole placement back, the holds included.
   */
  private async reserve(
    tx: Transaction,
    order: OrderRow,
    placement: Placement,
    expiresAt: Date,
  ): Promise<readonly ReservedLine[]> {
    const { stored } = placement;
    const reserved = await this.reservations.reserveMany(
      tx,
      stored.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
      { expiresAt: reservationExpiresAt(expiresAt), reference: order.number },
    );
    if (!reserved.ok) {
      throw checkoutRefused(
        reserved.refusals.map((refusal) => ({
          path: `lines.${String(stored.findIndex((line) => line.variantId === refusal.variantId))}`,
          code: refusal.reason,
        })),
      );
    }
    if (placement.paymentMethod === COD_PAYMENT_METHOD) {
      await this.requireHoldsOnHand(tx, reserved.lines);
    }
    return reserved.lines;
  }

  /**
   * Under the level locks `reserveMany` still holds: each hold must fit the units on hand nobody held before it (core
   * `isLineOnHand` on the level minus this hold), else the order would wait for a backorder (`backorder_lines`).
   */
  private async requireHoldsOnHand(tx: Transaction, lines: readonly ReservedLine[]): Promise<void> {
    const ids = lines.flatMap((line) => (line.kind === "reserved" ? [line.reservation.id] : []));
    const levels = await this.orders.levelsOfReservations(tx, ids);
    if (levels.length !== ids.length) {
      throw new Error("A reservation of the placement has no level row.");
    }
    const covered = levels.every((level) =>
      isLineOnHand(
        { trackInventory: true, allowBackorder: true },
        { onHand: level.onHand, reserved: level.reserved - level.quantity },
        level.quantity,
      ),
    );
    if (!covered) {
      throw codBackorderRefusal();
    }
  }

  /** The cart is empty from now on: its lines and its selection go, the row stays (the cookie and the replay use it). */
  private async emptyCart(tx: Transaction, placement: Placement): Promise<void> {
    await this.carts.deleteLines(placement.cartId, tx);
    if (placement.clearSelection) {
      await this.carts.setDiscountSelection(placement.cartId, null, tx);
    }
    await this.carts.touch(
      placement.cartId,
      placement.now,
      cartExpiry(placement.now, this.cartConfig),
      tx,
    );
  }

  /**
   * The same key again. Only whoever can still reach the cart this checkout was made from, with the same normalized
   * request, gets the order back; every other combination (another body, another cart, a lost cookie, another
   * principal) is the same `idempotency_key_reused` that does not say which part differed. A guest gets the SAME access
   * token as in the first answer: it is derived from the order id and the key (ADR 0023), so nothing rotates and every
   * answer of a double submit works. Only if `ORDER_TOKEN_SECRET` changed since the placement is the derived token a new
   * one; its hash then replaces the stored one, and the tokens of the old secret are dead.
   */
  async replay(tx: Transaction, request: ReplayRequest): Promise<CheckoutOutcome> {
    const { existing, owner, cart } = request;
    const samePrincipal =
      owner.kind === "customer"
        ? existing.customerId === owner.customerId && existing.customerAttachedAt === null
        : hasGuestAccess(existing);
    // Both comparisons always run, so the answer does not depend on which one fails.
    const sameRequest = fingerprintsEqual(existing.requestFingerprint, request.fingerprint);
    if (cart === undefined || !samePrincipal || !sameRequest) {
      throw idempotencyKeyReused();
    }
    let order = existing;
    let accessToken: string | undefined;
    if (owner.kind === "guest") {
      const derived = this.guestToken(existing.id, existing.idempotencyKey);
      const renewed = await this.orders.renewGuestAccess(
        tx,
        existing.id,
        request.fingerprint,
        derived.hash,
        guestAccessExpiresAt(request.now, this.config.guestAccessDays),
      );
      if (renewed === undefined) {
        throw idempotencyKeyReused();
      }
      order = renewed;
      accessToken = derived.token;
    }
    const view = await this.views.view(tx, order, request.locale);
    return {
      status: 200,
      response: accessToken === undefined ? { order: view } : { order: view, accessToken },
    };
  }

  /** The derived token of a guest order. A missing secret is a misconfiguration: loud, never a fallback key. */
  private guestToken(orderId: string, idempotencyKey: string): IssuedAccessToken {
    const secret = this.config.tokenSecret;
    if (secret === undefined) {
      throw new Error(
        "ORDER_TOKEN_SECRET is not configured, so a guest order cannot be given an access token.",
      );
    }
    return deriveAccessToken(secret, orderId, idempotencyKey);
  }

  /** Inserts the order with a fresh random number; a collision of the 40-bit number retries, at most 5 times. */
  private async insertOrder(
    tx: Transaction,
    values: Omit<NewOrder, "number">,
    numberBytes: () => Uint8Array,
  ): Promise<OrderRow> {
    for (let attempt = 1; attempt <= ORDER_NUMBER_ATTEMPTS; attempt += 1) {
      const number = formatOrderNumber(numberBytes());
      try {
        // A savepoint, so a collision does not abort the transaction that holds the cart and catalog locks.
        return await tx.transaction((savepoint) =>
          this.orders.insertOrder(savepoint, { ...values, number }),
        );
      } catch (error) {
        if (!isUniqueViolation(error, ORDER_NUMBER_KEY)) {
          throw error;
        }
        // A collision of the 40-bit number: draw another one.
      }
    }
    // Thrown outside the catch on purpose: the unique violation must not travel along as a cause, or the problem filter
    // would answer it as a 409 conflict instead of the loud 500 this is.
    throw new Error(
      `No free order number after ${String(ORDER_NUMBER_ATTEMPTS)} attempts; the number space is damaged or exhausted.`,
    );
  }
}

function codCollectionOf(placement: Placement): NonNullable<NewOrder["codCollection"]> | null {
  if (placement.paymentMethod !== COD_PAYMENT_METHOD) return null;
  const method = placement.priced.shipping?.method;
  if (method === undefined) throw new Error("Placing a COD order without an eligible method");
  return method.codMode;
}
