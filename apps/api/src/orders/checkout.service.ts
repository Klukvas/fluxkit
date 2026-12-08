import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  COD_PAYMENT_METHOD,
  exceedsOrderLimit,
  ORDER_NUMBER_BYTES,
  type StoreLocale,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { hashSessionToken } from "../auth/session-token.js";
import type { CartDiscountRequest } from "../cart/cart-discount.js";
import { CartPricingService, type PricedCart } from "../cart/cart-pricing.service.js";
import { CartRepository, type CartRow } from "../cart/cart.repository.js";
import type { CartOwner } from "../cart/cart.service.js";
import { StoreService } from "../catalog/store/store.service.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { LOCALE_CONFIG, type LocaleConfig } from "../common/locale.js";
import { isUniqueViolation } from "../common/postgres-errors.js";
import {
  cartChanged,
  cartEmpty,
  checkoutRefused,
  ruleViolation,
  tooManyOpenOrders,
  validationFailed,
  type FieldError,
} from "../common/problem.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { ReservationsService } from "../inventory/reservations/reservations.service.js";
import {
  NOTHING_PREPARED,
  ShippingCheckoutService,
  type PreparedShipping,
} from "../shipping/store/shipping-checkout.service.js";
import { PaymentMethodsService } from "../payments/payment-methods.service.js";
import { CheckoutCodFacts } from "./checkout-cod.js";
import { CheckoutDiscounts } from "./checkout-discount.js";
import { CheckoutDiscovery } from "./checkout-discovery.js";
import { requestFingerprint } from "./checkout-fingerprint.js";
import { parseCheckoutInput, type CheckoutInput } from "./checkout-input.js";
import { snapshotOrderLines } from "./checkout-lines.js";
import { CheckoutOrderWriter, type CheckoutOutcome } from "./checkout-order-writer.js";
import { CheckoutPricing, type PlacementFacts } from "./checkout-pricing.js";
import { ORDERS_CONFIG, type OrdersConfig } from "./orders-config.js";
import { OrdersRepository } from "./orders.repository.js";
import type { CheckoutBody, PaymentMethodsBody, PaymentMethodsResponse } from "./orders.schemas.js";

export type { CheckoutOutcome } from "./checkout-order-writer.js";

const IDEMPOTENCY_KEY_KEY = "sales_order_idempotency_key_key";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every line above its variant's order limit (ADR 0072), as the `quantity_limit` errors of one `checkout_refused`. The
 * limit is the one the checkout transaction read with the line facts (after the variant locks), never the client's.
 */
function overLimitLines(context: PricedCart): FieldError[] {
  return context.present.flatMap((line, index) => {
    const row = context.rowsById.get(line.variantId);
    if (row === undefined) {
      throw new Error(`Present line ${line.variantId} has no variant row`);
    }
    return exceedsOrderLimit(line.quantity, row.maxOrderQuantity)
      ? [{ path: `lines.${String(index)}`, code: "quantity_limit" }]
      : [];
  });
}

export interface CheckoutRequest {
  readonly owner: CartOwner;
  /** The email of the signed-in customer's account (the default of a missing `email`); `undefined` for a guest. */
  readonly accountEmail: string | undefined;
  /** The `Idempotency-Key` header as received, or `undefined` when it was not sent. */
  readonly idempotencyKey: string | undefined;
  readonly body: CheckoutBody;
}

/**
 * Places the order of a cart (ADR 0015, plan step 5b): ONE READ COMMITTED transaction, all or nothing, with the documented
 * lock order customer (customers only) -> cart `FOR UPDATE` -> guest email advisory lock (guest placement, ADR 0024) -> shared
 * category-tree lock (a cart with a discount selection only, discounts plan 6.1) -> product rows -> variant rows
 * (`FOR SHARE`, sorted) -> the discount adjuster's definition lock -> the discount use lock (positive benefit only) ->
 * level rows (`FOR UPDATE`, sorted, inside `reserveMany`) -> inserts. The catalog facts are read AFTER the product and variant
 * locks, so a price write, an unpublish, a switch-off or a delete either finished before they are read or waits until
 * the order is committed. Totals come from core only (`buildOrderLine`, `computeOrderTotals`); the client's
 * `expectedTotal` is a consent check and never a price. The cart is emptied (its lines are deleted, the cart row is
 * kept, so a replay of the same key still finds the cart it was made from) in the same transaction.
 * Verification is the other taker of the email lock, after its customer row. Guest placement must not lock a customer
 * row (ADR 0070).
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger("Checkout");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(CartRepository) private readonly carts: CartRepository,
    @Inject(CartPricingService) private readonly pricing: CartPricingService,
    @Inject(ReservationsService) private readonly reservations: ReservationsService,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(LOCALE_CONFIG) private readonly localeConfig: LocaleConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ORDERS_CONFIG) private readonly config: OrdersConfig,
    @Inject(ShippingCheckoutService) private readonly shipping: ShippingCheckoutService,
    @Inject(PaymentMethodsService) private readonly paymentMethods: PaymentMethodsService,
    @Inject(CheckoutDiscounts) private readonly discounts: CheckoutDiscounts,
    @Inject(CheckoutPricing) private readonly checkoutPricing: CheckoutPricing,
    @Inject(CheckoutDiscovery) private readonly discovery: CheckoutDiscovery,
    @Inject(CheckoutOrderWriter) private readonly writer: CheckoutOrderWriter,
    @Inject(CheckoutCodFacts) private readonly codFacts: CheckoutCodFacts,
  ) {}

  async place(request: CheckoutRequest): Promise<CheckoutOutcome> {
    if (request.idempotencyKey === undefined) {
      throw validationFailed([{ path: "Idempotency-Key", code: "idempotency_key_required" }]);
    }
    if (!UUID.test(request.idempotencyKey)) {
      throw validationFailed([{ path: "Idempotency-Key", code: "invalid_idempotency_key" }]);
    }
    const idempotencyKey = request.idempotencyKey.toLowerCase();
    const { saveAddress, ...body } = request.body;
    const input = parseCheckoutInput(
      request.owner.kind === "customer" && saveAddress === true ? { ...body, saveAddress } : body,
      request.accountEmail,
    );
    const locale = this.store.resolveLocale(input.requestedLocale);
    const prepared = await this.prepareShipping(idempotencyKey, input);
    return retryOnDeadlock(
      () => this.attempt(request.owner, idempotencyKey, input, locale, prepared),
      (message) => this.logger.warn(message),
    );
  }

  /** Read-only preview of the same cart pricing and shipping decision used at placement (`CheckoutDiscovery`). */
  discoverPaymentMethods(
    owner: CartOwner,
    body: PaymentMethodsBody,
  ): Promise<PaymentMethodsResponse> {
    return this.discovery.discoverPaymentMethods(owner, body);
  }

  /**
   * The ONLY step that may call a shipping provider (ADR 0029 decision 4): before the transaction opens, outside every lock.
   * Skipped when the key already names an order (read without a lock): a replay never calls a provider, and the replay
   * check inside the transaction stays the first thing it does.
   */
  private async prepareShipping(
    idempotencyKey: string,
    input: CheckoutInput,
  ): Promise<PreparedShipping> {
    if (input.shipping?.pickupPointRef === undefined) {
      return NOTHING_PREPARED;
    }
    if ((await this.orders.findByIdempotencyKey(this.database, idempotencyKey)) !== undefined) {
      return NOTHING_PREPARED;
    }
    return this.shipping.prepare(input.shipping);
  }

  /**
   * One run of the transaction. Two requests with the same key and different carts can both find no order; the second
   * insert then waits for the first and fails on the unique key: the whole transaction is rolled back and run once
   * more, which now finds the order and answers it (`idempotency_key_reused`, since the carts differ).
   */
  private async attempt(
    owner: CartOwner,
    idempotencyKey: string,
    input: CheckoutInput,
    locale: StoreLocale,
    prepared: PreparedShipping,
  ): Promise<CheckoutOutcome> {
    for (let round = 0; ; round += 1) {
      try {
        // READ COMMITTED explicitly, not the database default (discounts plan 6.1 step 1): the use count after the
        // definition lock must see every placement committed before it.
        return await withTransaction(
          this.database,
          (tx) => this.inTransaction(tx, owner, idempotencyKey, input, locale, prepared),
          { isolationLevel: "read committed" },
        );
      } catch (error) {
        if (round === 0 && isUniqueViolation(error, IDEMPOTENCY_KEY_KEY)) {
          continue;
        }
        throw error;
      }
    }
  }

  private async inTransaction(
    tx: Transaction,
    owner: CartOwner,
    idempotencyKey: string,
    input: CheckoutInput,
    locale: StoreLocale,
    prepared: PreparedShipping,
  ): Promise<CheckoutOutcome> {
    const now = this.clock.now();
    const cart = await this.lockCart(tx, owner, input.saveAddress === true);
    const fingerprint = this.fingerprintOf(cart, input, locale);

    // Before any live definition lookup, clock check or use count (discounts plan 6.1 step 1).
    const existing = await this.orders.findByIdempotencyKey(tx, idempotencyKey);
    if (existing !== undefined) {
      return this.writer.replay(tx, { existing, owner, cart, fingerprint, locale, now });
    }
    if (cart === undefined || cart.expiresAt.getTime() <= now.getTime()) {
      throw cartEmpty();
    }
    const stored = await this.carts.listLines(cart.id, tx);
    if (stored.length === 0) {
      throw cartEmpty();
    }

    // After the replay check on purpose: the answer to a repeated request never depends on the limit.
    await this.requireRoomForAnotherOrder(tx, owner, input.email);

    // Catalog locks first, THEN the facts: what is read below is what no one can change until this transaction ends.
    // A cart with a discount selection takes the shared category-tree lock before them (plan 6.1 step 3).
    const discount = this.discounts.requestOf(cart, owner);
    await this.discounts.lockCatalogTree(tx, discount);
    await this.reservations.lockVariantsForSale(
      tx,
      stored.map((line) => line.variantId),
    );
    const context = await this.pricing.price(stored, tx);
    const facts = await this.placementFacts(tx, { context, discount, input, locale, prepared });
    const priced = await this.checkoutPricing.price(tx, facts);

    const cod =
      input.paymentMethod === COD_PAYMENT_METHOD && priced.totals.total.amount > 0
        ? await this.codFacts.of(tx, context, priced.shipping, priced.totals.total, {
            preparedIdentity: prepared.pickup?.identity,
          })
        : undefined;
    const paymentMethod = await this.paymentMethods.placement(
      input.paymentMethod,
      priced.totals.total,
      tx,
      cod,
    );
    return this.writer.persist(
      tx,
      {
        owner,
        cartId: cart.id,
        clearSelection: cart.discountSelection !== null,
        idempotencyKey,
        fingerprint,
        input,
        locale,
        stored,
        lines: facts.lines,
        priced,
        paymentMethod,
        codBankProfileVersionId:
          paymentMethod === COD_PAYMENT_METHOD ? (cod?.profileVersionId ?? null) : null,
        // With a code, the adjuster's clock after its lock: no TTL is consumed while waiting (plan 6.1 step 4).
        placedAt: priced.discount?.placedAt ?? now,
        now,
      },
      () => this.nextOrderNumberBytes(),
    );
  }

  /** The request fingerprint: the v2 layout, or v3 with exactly the optional members sent (`checkout-fingerprint.ts`). */
  private fingerprintOf(
    cart: CartRow | undefined,
    input: CheckoutInput,
    locale: StoreLocale,
  ): string {
    return requestFingerprint({
      cartId: cart?.id ?? "",
      ...(input.saveAddress === true ? { saveAddress: true } : {}),
      ...(input.paymentMethod === undefined ? {} : { paymentMethod: input.paymentMethod }),
      email: input.email,
      phone: input.phone,
      firstName: input.firstName,
      lastName: input.lastName,
      shippingAddress: input.shippingAddress === null ? null : { ...input.shippingAddress },
      billingAddress: input.billingAddress === null ? null : { ...input.billingAddress },
      locale: locale.locale,
      expectedTotal: { amount: input.expectedTotal.amount, currency: input.expectedTotal.currency },
      shipping: input.shipping === undefined ? null : { ...input.shipping },
      ...(input.discountCode === undefined || input.expectedDiscountTotal === undefined
        ? {}
        : {
            discountCode: input.discountCode,
            expectedDiscountTotal: {
              amount: input.expectedDiscountTotal.amount,
              currency: input.expectedDiscountTotal.currency,
            },
          }),
    });
  }

  /**
   * The checks of the priced cart (a line gone, an amount out of range, an unavailable line, a code the shopper did not
   * see) and the order lines. Every `cart_changed` carries the fresh cart with its selection priced.
   */
  private async placementFacts(
    tx: Transaction,
    read: {
      readonly context: PricedCart;
      readonly discount: CartDiscountRequest;
      readonly input: CheckoutInput;
      readonly locale: StoreLocale;
      readonly prepared: PreparedShipping;
    },
  ): Promise<PlacementFacts> {
    const { context, discount, input, locale } = read;
    const fresh = () => this.discounts.freshCart(context, discount, locale, tx);
    if (context.present.length !== context.stored.length) {
      // A line's variant was deleted while the checkout waited for the locks: the cart the shopper saw is gone.
      throw cartChanged(await fresh());
    }
    const priced = context.result;
    if (!priced.ok) {
      if (priced.reason === "line_total_out_of_range") {
        throw checkoutRefused(
          priced.lineIndexes.map((index) => ({
            path: `lines.${String(index)}`,
            code: "line_total_out_of_range",
          })),
        );
      }
      throw ruleViolation(
        "The cart subtotal is too large to be ordered. Remove a line.",
        "subtotal_out_of_range",
      );
    }
    // A missing, extra or other code than the cart's selection (plan 6.1 step 2), and lines that cannot be ordered.
    if (
      !priced.purchasable ||
      !this.discounts.codeMatches(input.discountCode, discount.selection)
    ) {
      throw cartChanged(await fresh());
    }
    const overLimit = overLimitLines(context);
    if (overLimit.length > 0) {
      throw checkoutRefused(overLimit);
    }
    return {
      ...read,
      lines: snapshotOrderLines(this.pricing, this.localeConfig, this.logger, context),
      linePricesChanged: priced.lines.some((line) =>
        line.notices.some((notice) => notice.code === "price_changed"),
      ),
    };
  }

  /**
   * ADR 0024: a customer, or a guest email, may hold at most `MAX_OPEN_ORDERS` unpaid orders. The count and the insert
   * that follows must not interleave with another checkout of the same owner:
   * - a customer has one cart and every checkout holds its row `FOR UPDATE` (taken in `lockCart`), so they run one after
   *   the other;
   * - guests have one cart per browser, so a guest takes an advisory lock on the normalized email first (after the cart
   *   row, before any catalog row: the documented lock order) and holds it until the commit that inserts the order.
   * Orders leaving `awaiting_payment` (paid, cancelled, expired) only lower the count, so reading it without locking them
   * can refuse a checkout one moment too early, never let one through too many.
   */
  private async requireRoomForAnotherOrder(
    tx: Transaction,
    owner: CartOwner,
    email: string,
  ): Promise<void> {
    let open: number;
    if (owner.kind === "customer") {
      open = await this.orders.countOpenOfCustomer(tx, owner.customerId);
    } else {
      await this.orders.lockGuestEmail(tx, email);
      open = await this.orders.countOpenOfGuestEmail(tx, email);
    }
    if (open >= this.config.maxOpenOrders) {
      throw tooManyOpenOrders();
    }
  }

  /** The cart row of the owner, locked, expired or not (an expired cart only has no lines for ordering). */
  private async lockCart(
    tx: Transaction,
    owner: CartOwner,
    maySaveAddress: boolean,
  ): Promise<CartRow | undefined> {
    if (owner.kind === "customer") {
      if (!(await this.carts.lockCustomerForCheckout(owner.customerId, tx, maySaveAddress))) {
        return undefined;
      }
      return this.carts.lockByCustomerId(owner.customerId, tx);
    }
    return owner.token === undefined
      ? undefined
      : this.carts.lockByTokenHash(hashSessionToken(owner.token), tx);
  }

  /** The 40 random bits of the next order number. Public only as a seam: a spec forces collisions through it. */
  nextOrderNumberBytes(): Uint8Array {
    return randomBytes(ORDER_NUMBER_BYTES);
  }
}
