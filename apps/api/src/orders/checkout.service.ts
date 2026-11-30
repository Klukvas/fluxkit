import { randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  buildOrderLine,
  computeOrderTotals,
  decideShippingRequirement,
  formatOrderNumber,
  ORDER_NUMBER_BYTES,
  guestAccessExpiresAt,
  orderExpiresAt,
  reservationExpiresAt,
  shippingAddressRequired,
  type CartLine,
  type Money,
  type OrderLineSnapshot,
  type StoreLocale,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { hashSessionToken } from "../auth/session-token.js";
import type { CartDiscountRequest, CartDiscountState } from "../cart/cart-discount.js";
import { CartPricingService, type PricedCart } from "../cart/cart-pricing.service.js";
import { CART_CONFIG, cartExpiry, type CartConfig } from "../cart/cart-config.js";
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
  idempotencyKeyReused,
  ruleViolation,
  shippingChanged,
  shippingMethodRequired,
  shippingNotApplicable,
  tooManyOpenOrders,
  validationFailed,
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
import { deriveAccessToken, type IssuedAccessToken } from "./access-token.js";
import { CheckoutDiscounts } from "./checkout-discount.js";
import { fingerprintsEqual, requestFingerprint } from "./checkout-fingerprint.js";
import { parseCheckoutInput, parseCheckoutShipping, type CheckoutInput } from "./checkout-input.js";
import { CheckoutPricing, type OrderPricing, type PlacementFacts } from "./checkout-pricing.js";
import { OrderViewService } from "./order-view.js";
import { ORDERS_CONFIG, type OrdersConfig } from "./orders-config.js";
import { OrdersRepository, type NewOrder, type OrderRow } from "./orders.repository.js";
import type {
  CheckoutBody,
  CheckoutResponse,
  PaymentMethodsBody,
  PaymentMethodsResponse,
} from "./orders.schemas.js";
import { OrdersService } from "./orders.service.js";

const ORDER_NUMBER_KEY = "sales_order_number_key";
const IDEMPOTENCY_KEY_KEY = "sales_order_idempotency_key_key";
/** The plan (ADR 0017): a collision of the 40-bit number retries with a new one at most 5 times, then fails loudly. */
const ORDER_NUMBER_ATTEMPTS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CheckoutRequest {
  readonly owner: CartOwner;
  /** The email of the signed-in customer's account (the default of a missing `email`); `undefined` for a guest. */
  readonly accountEmail: string | undefined;
  /** The `Idempotency-Key` header as received, or `undefined` when it was not sent. */
  readonly idempotencyKey: string | undefined;
  readonly body: CheckoutBody;
}

/** What `persist` writes: the request, the priced order and the time of the placement. */
interface Placement {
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
  readonly placedAt: Date;
  /** The clock at the start of the attempt (cart expiry); the placement time is `placedAt`. */
  readonly now: Date;
}

export interface CheckoutOutcome {
  /** 201 for a new order, 200 for the replay of a checkout that already happened. */
  readonly status: 200 | 201;
  readonly response: CheckoutResponse;
}

/**
 * Places the order of a cart (ADR 0015, plan step 5b): ONE READ COMMITTED transaction, all or nothing, with the documented
 * lock order customer (customers only) -> cart `FOR UPDATE` -> guest email advisory lock (guests only, ADR 0024) -> shared
 * category-tree lock (a cart with a discount selection only, discounts plan 6.1) -> product rows -> variant rows
 * (`FOR SHARE`, sorted) -> the discount adjuster's definition lock -> the discount use lock (positive benefit only) ->
 * level rows (`FOR UPDATE`, sorted, inside `reserveMany`) -> inserts. The catalog facts are read AFTER the product and variant
 * locks, so a price write, an unpublish, a switch-off or a delete either finished before they are read or waits until
 * the order is committed. Totals come from core only (`buildOrderLine`, `computeOrderTotals`); the client's
 * `expectedTotal` is a consent check and never a price. The cart is emptied (its lines are deleted, the cart row is
 * kept, so a replay of the same key still finds the cart it was made from) in the same transaction.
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
    @Inject(OrdersService) private readonly orderService: OrdersService,
    @Inject(OrderViewService) private readonly views: OrderViewService,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(LOCALE_CONFIG) private readonly localeConfig: LocaleConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CART_CONFIG) private readonly cartConfig: CartConfig,
    @Inject(ORDERS_CONFIG) private readonly config: OrdersConfig,
    @Inject(ShippingCheckoutService) private readonly shipping: ShippingCheckoutService,
    @Inject(PaymentMethodsService) private readonly paymentMethods: PaymentMethodsService,
    @Inject(CheckoutDiscounts) private readonly discounts: CheckoutDiscounts,
    @Inject(CheckoutPricing) private readonly checkoutPricing: CheckoutPricing,
  ) {}

  async place(request: CheckoutRequest): Promise<CheckoutOutcome> {
    if (request.idempotencyKey === undefined) {
      throw validationFailed([{ path: "Idempotency-Key", code: "idempotency_key_required" }]);
    }
    if (!UUID.test(request.idempotencyKey)) {
      throw validationFailed([{ path: "Idempotency-Key", code: "invalid_idempotency_key" }]);
    }
    const idempotencyKey = request.idempotencyKey.toLowerCase();
    const input = parseCheckoutInput(request.body, request.accountEmail);
    const locale = this.store.resolveLocale(input.requestedLocale);
    const prepared = await this.prepareShipping(idempotencyKey, input);
    return retryOnDeadlock(
      () => this.attempt(request.owner, idempotencyKey, input, locale, prepared),
      (message) => this.logger.warn(message),
    );
  }

  /** Read-only preview of the same cart pricing and shipping decision used at placement. No provider call. */
  async discoverPaymentMethods(
    owner: CartOwner,
    body: PaymentMethodsBody,
  ): Promise<PaymentMethodsResponse> {
    const input = parseCheckoutShipping(body);
    if (input.errors.length > 0) throw validationFailed(input.errors);
    return this.database.transaction(
      async (tx) => {
        const cart =
          owner.kind === "customer"
            ? await this.carts.findByCustomerId(owner.customerId, tx)
            : owner.token === undefined
              ? undefined
              : await this.carts.findByTokenHash(hashSessionToken(owner.token), tx);
        if (cart === undefined || cart.expiresAt.getTime() <= this.clock.now().getTime())
          throw cartEmpty();
        const stored = await this.carts.listLines(cart.id, tx);
        if (stored.length === 0) throw cartEmpty();
        const locale = this.store.resolveLocale(undefined);
        const context = await this.pricing.price(stored, tx);
        if (
          !context.result.ok ||
          !context.result.purchasable ||
          context.present.length !== stored.length
        )
          throw cartChanged(this.pricing.toResponse(context, locale));
        const total = await this.discoveryTotal(tx, {
          lines: this.snapshotLines(context),
          discount: await this.discounts.previewState(
            context,
            this.discounts.requestOf(cart, owner),
            tx,
          ),
          shipping: input,
          locale,
        });
        return this.paymentMethods.discover(total, tx);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  /**
   * The payable total of the discovery, priced as the placement prices it (discounts plan 5.2): the shipping decision on
   * the gross subtotal, then the cart's discount decided with that shipping's facts (the chosen method's payer and
   * price, `no_method` or `digital_only`), then core `computeOrderTotals` over the gross lines, the gross shipping and
   * the ONE negative discount adjustment. So a free-shipping code that makes the order free shows the manual fallback,
   * and one that brings a total back into range offers the methods the placement accepts.
   */
  private async discoveryTotal(
    tx: Transaction,
    facts: {
      readonly lines: readonly OrderLineSnapshot[];
      readonly discount: CartDiscountState;
      readonly shipping: ReturnType<typeof parseCheckoutShipping>;
      readonly locale: StoreLocale;
    },
  ): Promise<Money> {
    const { lines, discount, shipping } = facts;
    const requiresShipping = shippingAddressRequired(lines);
    const requirement = decideShippingRequirement({
      cartRequiresShipping: requiresShipping,
      activeMethodExists:
        requiresShipping && shipping.shipping === undefined
          ? await this.shipping.offeredMethodExists(tx)
          : false,
      selection: shipping.shipping,
    });
    if (!requirement.ok)
      throw requirement.reason === "shipping_not_applicable"
        ? shippingNotApplicable()
        : shippingMethodRequired();
    if (requirement.mode === "none") {
      const adjustments = await this.discounts.previewAdjustments(
        discount,
        { mode: requiresShipping ? "no_method" : "digital_only" },
        tx,
      );
      const base = computeOrderTotals(lines, adjustments);
      if (!base.ok) throw new Error(`Payment discovery totals refused: ${base.reason}`);
      return base.totals.total;
    }
    const gross = computeOrderTotals(lines, []);
    if (!gross.ok) throw new Error(`Payment discovery totals refused: ${gross.reason}`);
    const decided = await this.shipping.decide(tx, {
      selection: requirement.selection,
      subtotal: gross.totals.subtotal,
      shippingAddress: shipping.shippingAddress,
      locale: facts.locale,
      prepared: NOTHING_PREPARED,
      // As at placement: with a selection the range is checked once, after the discount, by `computeOrderTotals` below.
      discount: discount.kind === "none" ? null : () => Promise.resolve(discount),
    });
    if (decided.kind !== "priced") throw shippingChanged(decided.changed);
    const adjustments = await this.discounts.previewAdjustments(
      discount,
      { mode: "method", payer: decided.payer, price: decided.price },
      tx,
    );
    const computed = computeOrderTotals(lines, [decided.adjustment, ...adjustments]);
    if (!computed.ok)
      throw ruleViolation("The order total with shipping is too large.", computed.reason);
    return computed.totals.total;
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
    const cart = await this.lockCart(tx, owner);
    const fingerprint = this.fingerprintOf(cart, input, locale);

    // Before any live definition lookup, clock check or use count (discounts plan 6.1 step 1).
    const existing = await this.orders.findByIdempotencyKey(tx, idempotencyKey);
    if (existing !== undefined) {
      return this.replay(tx, existing, owner, cart, fingerprint, locale, now);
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

    const paymentMethod = await this.paymentMethods.placement(
      input.paymentMethod,
      priced.totals.total,
      tx,
    );
    return this.persist(tx, {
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
      // With a code, the adjuster's clock after its lock: no TTL is consumed while waiting (plan 6.1 step 4).
      placedAt: priced.discount?.placedAt ?? now,
      now,
    });
  }

  /** The request fingerprint: the v2 layout, or v3 with exactly the optional members sent (`checkout-fingerprint.ts`). */
  private fingerprintOf(
    cart: CartRow | undefined,
    input: CheckoutInput,
    locale: StoreLocale,
  ): string {
    return requestFingerprint({
      cartId: cart?.id ?? "",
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
    return {
      ...read,
      lines: this.snapshotLines(context),
      linePricesChanged: priced.lines.some((line) =>
        line.notices.some((notice) => notice.code === "price_changed"),
      ),
    };
  }

  /**
   * Plan 6.1 steps 6 and 7: the order with the totals of core, the stock reservation (all or nothing), the items with their
   * discount allocations, the shipping snapshot with its waiver, the journal and `order.placed`, then the discount
   * snapshot and `discount.redeemed` (positive benefit only), and the emptied cart without its selection. A refusal or a
   * failure anywhere rolls all of it back.
   */
  private async persist(tx: Transaction, placement: Placement): Promise<CheckoutOutcome> {
    const { owner, input, priced, placedAt, idempotencyKey } = placement;
    const { totals } = priced;
    const expiresAt = orderExpiresAt(placedAt, this.config.paymentTtlMinutes);
    // The id is drawn here, not by the database, because the guest token is derived from it (ADR 0023).
    const orderId = randomUUID();
    const guestToken =
      owner.kind === "guest" ? this.guestToken(orderId, idempotencyKey) : undefined;
    const order = await this.insertOrder(tx, {
      id: orderId,
      status: "awaiting_payment",
      paymentMethod: placement.paymentMethod,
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
      idempotencyKey,
      requestFingerprint: placement.fingerprint,
      placedAt,
      expiresAt,
    });
    await this.writeLines(tx, order, placement, expiresAt);
    if (priced.shipping !== undefined) {
      // After the inventory locks: the snapshot's foreign key takes its share lock on the method row last.
      await this.shipping.write(
        tx,
        order.id,
        priced.shipping,
        this.discounts.shippingAllocation(priced.discount),
      );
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
      response:
        guestToken === undefined ? { order: view } : { order: view, accessToken: guestToken.token },
    };
  }

  /** Reserves at the default location (all or nothing; the number is the reference of every hold), then the items. */
  private async writeLines(
    tx: Transaction,
    order: OrderRow,
    placement: Placement,
    expiresAt: Date,
  ): Promise<void> {
    const { stored, lines, priced } = placement;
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
      reserved.lines.flatMap((entry, position) => {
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

  /**
   * The same key again. Only whoever can still reach the cart this checkout was made from, with the same normalized
   * request, gets the order back; every other combination (another body, another cart, a lost cookie, another
   * principal) is the same `idempotency_key_reused` that does not say which part differed. A guest gets the SAME access
   * token as in the first answer: it is derived from the order id and the key (ADR 0023), so nothing rotates and every
   * answer of a double submit works. Only if `ORDER_TOKEN_SECRET` changed since the placement is the derived token a new
   * one; its hash then replaces the stored one, and the tokens of the old secret are dead.
   */
  private async replay(
    tx: Transaction,
    existing: OrderRow,
    owner: CartOwner,
    cart: CartRow | undefined,
    fingerprint: string,
    locale: StoreLocale,
    now: Date,
  ): Promise<CheckoutOutcome> {
    const samePrincipal =
      owner.kind === "customer"
        ? existing.customerId === owner.customerId
        : existing.customerId === null;
    // Both comparisons always run, so the answer does not depend on which one fails.
    const sameRequest = fingerprintsEqual(existing.requestFingerprint, fingerprint);
    if (cart === undefined || !samePrincipal || !sameRequest) {
      throw idempotencyKeyReused();
    }
    let order = existing;
    let accessToken: string | undefined;
    if (existing.customerId === null) {
      const derived = this.guestToken(existing.id, existing.idempotencyKey);
      order = await this.orders.renewGuestAccess(
        tx,
        existing.id,
        derived.hash,
        guestAccessExpiresAt(now, this.config.guestAccessDays),
      );
      accessToken = derived.token;
    }
    const view = await this.views.view(tx, order, locale);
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

  /** The cart row of the owner, locked, expired or not (an expired cart only has no lines for ordering). */
  private async lockCart(tx: Transaction, owner: CartOwner): Promise<CartRow | undefined> {
    if (owner.kind === "customer") {
      if (!(await this.carts.keyShareCustomer(owner.customerId, tx))) {
        return undefined;
      }
      return this.carts.lockByCustomerId(owner.customerId, tx);
    }
    return owner.token === undefined
      ? undefined
      : this.carts.lockByTokenHash(hashSessionToken(owner.token), tx);
  }

  /** The order lines from the same facts the cart showed; an image that fails the snapshot rule is left out, not fatal. */
  private snapshotLines(
    context: Parameters<CartPricingService["orderLineFacts"]>[0],
  ): OrderLineSnapshot[] {
    const options = {
      defaultLocale: this.localeConfig.defaultLocale,
      locales: this.localeConfig.locales,
    };
    return this.pricing.orderLineFacts(context).map((facts, index) => {
      let built = buildOrderLine(facts, options);
      if (!built.ok && built.reason === "invalid_image_url") {
        this.logger.warn(
          `The image of variant ${facts.sku} is not a valid URL; the order line keeps none.`,
        );
        built = buildOrderLine({ ...facts, imageUrl: null }, options);
      }
      if (!built.ok && built.reason === "invalid_product_title") {
        // A product with no title text in ANY locale (texts in removed locales still count, ADR 0025) can not be shown on
        // an order. The shopper can not fix it: the line is refused by position, like an out-of-stock line.
        this.logger.warn(
          `The product of variant ${facts.sku} has no title text; its line was refused.`,
        );
        throw checkoutRefused([{ path: `lines.${String(index)}`, code: "product_title_missing" }]);
      }
      if (!built.ok) {
        // Damaged catalog data (a broken SKU, an option without text): loud, never a half order.
        throw new Error(`The snapshot of variant ${facts.sku} was refused: ${built.reason}`);
      }
      return built.line;
    });
  }

  /** The 40 random bits of the next order number. Public only as a seam: a spec forces collisions through it. */
  nextOrderNumberBytes(): Uint8Array {
    return randomBytes(ORDER_NUMBER_BYTES);
  }

  /** Inserts the order with a fresh random number; a collision of the 40-bit number retries, at most 5 times. */
  private async insertOrder(tx: Transaction, values: Omit<NewOrder, "number">): Promise<OrderRow> {
    for (let attempt = 1; attempt <= ORDER_NUMBER_ATTEMPTS; attempt += 1) {
      const number = formatOrderNumber(this.nextOrderNumberBytes());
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
