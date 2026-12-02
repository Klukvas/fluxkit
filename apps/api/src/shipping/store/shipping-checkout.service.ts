import { Inject, Injectable } from "@nestjs/common";
import {
  buildShippingAdjustment,
  checkSelectionForKind,
  quoteShippingCharge,
  quoteShippingMethod,
  validateAddress,
  type Address,
  type Money,
  type PickupPoint,
  type ShippingAdjustment,
  type ShippingPayer,
  type ShippingQuoteInput,
  type ShippingSelection,
  type StoreLocale,
  type ShippingProviderPort,
} from "@fluxkit/core";
import type { CartDiscountState } from "../../cart/cart-discount.js";
import { PRICING_CONFIG, type PricingConfig } from "../../common/pricing-config.js";
import { findPostgresError } from "../../common/postgres-errors.js";
import {
  ruleViolation,
  shippingChanged,
  shippingProviderUnavailable,
  validationFailed,
} from "../../common/problem.js";
import type { Transaction } from "../../common/transaction.js";
import { DiscountEvaluator } from "../../pricing/discount-evaluator.js";
import {
  ShippingDirectoryService,
  type PickupPointResolution,
} from "./shipping-directory.service.js";
import { quoteForCart, waiverCheck } from "./shipping-discount.js";
import {
  methodKind,
  notOffered,
  offeredMethods,
  toShippingOption,
} from "./shipping-options.service.js";
import { SHIPPING_STORE_LIMITS } from "./shipping-store-limits.js";
import type { ShippingChanged, ShippingOption } from "./shipping-store.schemas.js";
import {
  ShippingStoreRepository,
  type StoreShippingMethodRow,
} from "./shipping-store.repository.js";

const METHOD_FK = "order_shipping_method_id_fkey";

/** What the checkout resolved BEFORE its transaction (the only place a provider is called). */
export interface PreparedShipping {
  readonly pickup?: {
    readonly providerCode: string;
    readonly identity: string;
    readonly ref: string;
    readonly resolution: PickupPointResolution;
  };
}

export const NOTHING_PREPARED: PreparedShipping = Object.freeze({});

export type ShippingDecision =
  /** The method cannot be used for this order: the consent check answers (`cart_changed` first, else `shipping_changed`). */
  | { readonly kind: "unavailable"; readonly changed: ShippingChanged }
  | {
      readonly kind: "priced";
      readonly method: StoreShippingMethodRow;
      readonly price: Money;
      readonly payer: ShippingPayer;
      readonly point: PickupPoint | null;
      readonly estimate: Money | null;
      /**
       * The code-free option as the options endpoint returns it (the `shipping` member of `shipping_changed`); `null` with
       * a discount selection, whose consent answer is always the fresh cart.
       */
      readonly option: ShippingOption | null;
      readonly adjustment: ShippingAdjustment;
      /** What `sales_order.shipping_address` stores: the shopper's address, or for a pickup point a readable one. */
      readonly shippingAddress: Address | null;
    };

export interface ShippingDecisionInput {
  readonly selection: ShippingSelection;
  readonly subtotal: Money;
  readonly shippingAddress: Address | null;
  readonly locale: StoreLocale;
  readonly prepared: PreparedShipping;
  /**
   * The cart's discount selection as the options endpoint prices it, read only when needed; `null` without a selection.
   * With one, the method is quoted for its gross charge only (core `quoteShippingCharge`) and the caller checks the
   * payable range once, after the discount (`computeOrderTotals`), as the options endpoint does (discounts plan 5.2), and
   * a changed option (`shipping_changed`) is quoted with this discount, exactly as the options list it. Without one,
   * today's `quoteShippingMethod`, its `total_out_of_range` and the code-free changed option.
   */
  readonly discount: (() => Promise<CartDiscountState>) | null;
}

/**
 * A request shaped for another kind (a pickup point ref for an address method, none for a pickup point, an address for a
 * pickup point, no address for an address method) means the shopper's page shows the method as it was before an admin
 * changed its kind: `shipping_changed` with the fresh option (ADR 0029 decision 4, review m-4), never a field error for a
 * field the page did not offer. A pickup point order's address is the point's, so a sent one is refused too (it would be
 * silently replaced).
 */
function requestMisfitsKind(
  kind: ReturnType<typeof methodKind>,
  input: Pick<ShippingDecisionInput, "selection" | "shippingAddress">,
): boolean {
  return (
    !checkSelectionForKind(kind, input.selection).ok ||
    (kind === "address" && input.shippingAddress === null) ||
    (kind === "pickup_point" && input.shippingAddress !== null)
  );
}

/**
 * The checkout's shipping (ADR 0029 decision 4). Three parts, so that no provider is ever called inside the checkout
 * transaction or under one of its locks:
 * - `prepare`, BEFORE the transaction: resolves a pickup point through the directory cache or ONE provider call (5 s limit);
 *   the checkout skips it when the idempotency key already names an order (a replay never calls a provider);
 * - `decide`, inside the transaction after the cart is priced: reads the method WITHOUT a lock (the lock order of ADR 0015
 *   is unchanged), applies the kind rules, and quotes it with core (`quoteShippingMethod`, or with a discount selection
 *   `quoteShippingCharge`), from memory only;
 * - `write`, after the existing inserts: the `order_shipping` snapshot and the one shipping `order_adjustment` row.
 */
@Injectable()
export class ShippingCheckoutService {
  constructor(
    @Inject(ShippingStoreRepository) private readonly repository: ShippingStoreRepository,
    @Inject(ShippingDirectoryService) private readonly directory: ShippingDirectoryService,
    @Inject(PRICING_CONFIG) private readonly pricing: PricingConfig,
    @Inject(DiscountEvaluator) private readonly evaluator: DiscountEvaluator,
  ) {}

  /**
   * Whether the shop offers at least one method (`shipping_method_required`, ADR 0029 decision 4): the methods the options
   * endpoint lists, by the same filter (`offeredMethods`, review M-1). Active methods in another currency or pickup point
   * methods of a provider that is not loaded do not count, so they cannot lock every checkout out.
   */
  async offeredMethodExists(tx: Transaction): Promise<boolean> {
    const rows = await this.repository.listActive(SHIPPING_STORE_LIMITS.maxMethods, tx);
    const providers = await this.directory.providers(tx);
    return (
      offeredMethods(rows, this.pricing.shopCurrency, (code) => providers.has(code)).length > 0
    );
  }

  /** BEFORE the transaction, outside every lock. Only a pickup point of an enabled provider needs anything. */
  async prepare(selection: ShippingSelection | undefined): Promise<PreparedShipping> {
    const ref = selection?.pickupPointRef;
    if (selection === undefined || ref === undefined) {
      return NOTHING_PREPARED;
    }
    const method = await this.repository.findByCode(selection.methodCode);
    if (method === undefined || method.kind !== "pickup_point" || method.providerCode === null) {
      return NOTHING_PREPARED;
    }
    const provider = await this.directory.provider(method.providerCode);
    if (provider === undefined) {
      return NOTHING_PREPARED;
    }
    return {
      pickup: {
        providerCode: provider.code,
        identity: this.directory.identity(provider),
        ref,
        // The reserved gate slot: a flood of store lookups cannot make a checkout wait for its point (review m-2).
        resolution: await this.directory.resolvePickupPoint(provider, ref, "priority"),
      },
    };
  }

  /**
   * Inside the transaction, from the database and memory only. A request that does not fit the method's current kind is
   * `unavailable` (the consent check answers `shipping_changed`, review m-4). Throws `400` `shipping.pickupPointRef`
   * `unknown_pickup_point`, `503 shipping_provider_unavailable` and, code-free only, `409 rule_violation
   * total_out_of_range`.
   */
  async decide(tx: Transaction, input: ShippingDecisionInput): Promise<ShippingDecision> {
    const { selection } = input;
    const method = await this.repository.findByCode(selection.methodCode, tx);
    if (method === undefined || !method.isActive) {
      return { kind: "unavailable", changed: notOffered(selection.methodCode, "inactive") };
    }
    if (method.currency !== this.pricing.shopCurrency) {
      return {
        kind: "unavailable",
        changed: notOffered(selection.methodCode, "currency_not_offered"),
      };
    }
    const kind = methodKind(method);
    const provider =
      method.providerCode === null
        ? undefined
        : await this.directory.provider(method.providerCode, tx);
    if (requestMisfitsKind(kind, input)) {
      const freshInput = this.quoteInput(
        method,
        provider,
        input.shippingAddress?.countryCode,
        input.subtotal,
      );
      return {
        kind: "unavailable",
        changed: await this.changedOption(tx, method, freshInput, input),
      };
    }
    return this.quoteDecision(tx, method, provider, input);
  }

  /** The quote of a method that fits the request: priced, or `unavailable` with the fresh option. */
  private async quoteDecision(
    tx: Transaction,
    method: StoreShippingMethodRow,
    provider: ShippingProviderPort | undefined,
    input: ShippingDecisionInput,
  ): Promise<ShippingDecision> {
    const kind = methodKind(method);
    let point: PickupPoint | null = null;
    if (kind === "pickup_point" && provider !== undefined) {
      point = this.pickupPoint(provider, input.selection.pickupPointRef ?? "", input.prepared);
    }
    const countryCode =
      kind === "pickup_point" ? point?.countryCode : input.shippingAddress?.countryCode;
    const quoteInput = this.quoteInput(method, provider, countryCode, input.subtotal);
    const codeFree = input.discount === null ? quoteShippingMethod(quoteInput) : undefined;
    const quote = codeFree ?? quoteShippingCharge(quoteInput);
    if (!quote.available) {
      if (quote.reason === "total_out_of_range") {
        throw ruleViolation(
          "The order total with shipping is too large to be ordered. Remove a line.",
          "total_out_of_range",
        );
      }
      return {
        kind: "unavailable",
        changed: await this.changedOption(tx, method, quoteInput, input),
      };
    }
    const estimate =
      point === null || provider === undefined
        ? null
        : this.directory.peekEstimate(provider, {
            providerCode: provider.code,
            methodCode: method.code,
            service: method.providerService,
            cityRef: point.cityRef,
            pickupPointRef: point.ref,
            subtotal: input.subtotal,
          });
    return {
      kind: "priced",
      method,
      price: quote.price,
      payer: quote.payer,
      point,
      estimate,
      option:
        codeFree === undefined ? null : toShippingOption(method, codeFree, input.locale, estimate),
      adjustment: buildShippingAdjustment({
        methodCode: method.code,
        title: method.title as Record<string, string>,
        price: quote.price,
        providerCode: method.providerCode,
      }),
      shippingAddress: point === null ? input.shippingAddress : readableAddress(point),
    };
  }

  /**
   * After the order, its lines and reservations: the snapshot and the adjustment, all or nothing with the order.
   * `discountAmount`: the waived part of the (gross) charge, from the order's discount decision (0 without one).
   */
  async write(
    tx: Transaction,
    orderId: string,
    decision: Extract<ShippingDecision, { kind: "priced" }>,
    discountAmount = 0,
    cod = false,
  ): Promise<void> {
    const { method, point, adjustment } = decision;
    if (cod) {
      await this.recheckCodMethod(
        tx,
        method,
        point?.countryCode ?? decision.shippingAddress?.countryCode,
      );
    }
    try {
      await this.repository.insertOrderShipping(tx, {
        orderId,
        methodId: method.id,
        methodCode: method.code,
        kind: method.kind,
        providerCode: method.providerCode,
        providerService: method.providerService,
        title: { ...adjustment.label },
        amount: decision.price.amount,
        discountAmount,
        currency: decision.price.currency,
        payer: decision.payer,
        estimatedCarrierAmount: decision.estimate?.amount ?? null,
        destination:
          point === null
            ? null
            : {
                providerRef: point.ref,
                number: point.number,
                kind: point.kind,
                cityRef: point.cityRef,
                cityName: point.cityName,
                description: point.description,
              },
      });
    } catch (error) {
      // The method was deleted after it was read (an admin delete never waits for a checkout that has not inserted yet).
      if (findPostgresError(error)?.constraint === METHOD_FK) {
        throw shippingChanged(notOffered(method.code, "inactive"));
      }
      throw error;
    }
    await this.repository.insertAdjustment(tx, {
      orderId,
      kind: adjustment.kind,
      code: adjustment.code,
      label: { ...adjustment.label },
      amount: adjustment.amount.amount,
      includedInPrice: adjustment.includedInPrice,
      source: adjustment.source,
    });
  }

  private async recheckCodMethod(
    tx: Transaction,
    priced: StoreShippingMethodRow,
    countryCode: string | undefined,
  ): Promise<void> {
    // Stay last in the checkout lock order, after the inventory writes. Any refusal rolls back the placement and pin.
    const current = await this.repository.lockMethodForCodSnapshot(tx, priced.id);
    if (
      current?.isActive !== true ||
      !current.codEnabled ||
      current.codMode !== priced.codMode ||
      current.code !== priced.code ||
      current.providerCode !== priced.providerCode ||
      current.providerService !== priced.providerService ||
      current.kind !== priced.kind ||
      current.currency !== priced.currency ||
      countryCode === undefined ||
      !current.countryCodes.includes(countryCode)
    ) {
      throw ruleViolation(
        "This payment method is not available for this order.",
        "payment_method_unavailable",
      );
    }
  }

  /**
   * The `shipping` member of `shipping_changed`: the method as the options endpoint lists it for this cart. Code-free,
   * today's `quoteShippingMethod`; with a selection, quoted with the cart's discount (`quoteForCart`, the options' helper),
   * so the total the shopper is shown is the one a resubmit with the code is placed at.
   */
  private async changedOption(
    tx: Transaction,
    method: StoreShippingMethodRow,
    quoteInput: ShippingQuoteInput,
    input: ShippingDecisionInput,
  ): Promise<ShippingOption> {
    if (input.discount === null) {
      return toShippingOption(method, quoteShippingMethod(quoteInput), input.locale, null);
    }
    const discount = await input.discount();
    const quoted = await quoteForCart(
      quoteInput,
      discount,
      waiverCheck(this.evaluator, tx, discount),
    );
    return toShippingOption(method, quoted.quote, input.locale, null, quoted.discount);
  }

  /** What core quotes a method from: its stored facts, whether its provider is loaded, the destination and the subtotal. */
  private quoteInput(
    method: StoreShippingMethodRow,
    provider: ShippingProviderPort | undefined,
    countryCode: string | undefined,
    subtotal: Money,
  ): ShippingQuoteInput {
    return {
      method: {
        kind: methodKind(method),
        isActive: method.isActive,
        currency: method.currency,
        countryCodes: method.countryCodes,
        providerCode: method.providerCode,
        pricing: method.pricing,
      },
      providerEnabled: method.providerCode === null || provider !== undefined,
      shopCurrency: this.pricing.shopCurrency,
      countryCode,
      subtotal,
    };
  }

  /** The point resolved before the transaction, else the cache; never a provider call here. */
  private pickupPoint(
    provider: ShippingProviderPort,
    ref: string,
    prepared: PreparedShipping,
  ): PickupPoint {
    const early =
      prepared.pickup !== undefined &&
      prepared.pickup.providerCode === provider.code &&
      prepared.pickup.identity === this.directory.identity(provider) &&
      prepared.pickup.ref === ref
        ? prepared.pickup.resolution
        : undefined;
    if (early?.status === "unknown") {
      throw validationFailed([{ path: "shipping.pickupPointRef", code: "unknown_pickup_point" }]);
    }
    if (early?.status === "found") {
      return early.point;
    }
    // Not prepared for this provider (the method changed in between) or the provider was unreachable: the cache only.
    const cached = this.directory.peekPickupPoint(provider, ref);
    if (cached === undefined) {
      throw shippingProviderUnavailable(SHIPPING_STORE_LIMITS.retryAfterSeconds);
    }
    return cached;
  }
}

/** `sales_order.shipping_address` of a pickup point order: the point's country, city and description (ADR 0029 decision 4). */
function readableAddress(point: PickupPoint): Address {
  const checked = validateAddress({
    countryCode: point.countryCode,
    city: point.cityName,
    line1: point.description,
  });
  if (!checked.ok) {
    // The directory admits only points whose texts fit an address; anything else is a bug.
    throw new RangeError("A pickup point does not make a valid address");
  }
  return checked.address;
}
