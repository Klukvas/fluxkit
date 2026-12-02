import { Inject, Injectable } from "@nestjs/common";
import type {
  DiscountCandidate,
  DiscountDecision,
  DiscountShippingFacts,
  Money,
  StoreLocale,
  TotalsAdjustment,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { CartPricingService, type PricedCart } from "../cart/cart-pricing.service.js";
import {
  NO_CART_DISCOUNT,
  readDiscountSelection,
  type CartDiscountRequest,
  type CartDiscountState,
} from "../cart/cart-discount.js";
import type { CartRow } from "../cart/cart.repository.js";
import type { CartOwner } from "../cart/cart.service.js";
import type { CartResponse } from "../cart/cart.schemas.js";
import { discountUnavailable } from "../common/problem.js";
import type { Transaction } from "../common/transaction.js";
import { PRICING_CONFIG, type PricingConfig } from "../common/pricing-config.js";
import { lockCategoryTreeShared } from "../pricing/discount-catalog.js";
import { DiscountEvaluator, type DiscountSelectionRef } from "../pricing/discount-evaluator.js";
import { DiscountEvents } from "../pricing/discount-events.js";
import { discountAdjustmentLabel } from "../pricing/discount-label.js";
import { allocationOf, DiscountSnapshotWriter } from "../pricing/discount-snapshot.writer.js";
import { discountForShipping, waiverCheck } from "../shipping/store/shipping-discount.js";

/** What the placement decided about the cart's discount selection (discounts plan 6.1 steps 3 to 5). */
export interface PlacedDiscount {
  readonly candidate: DiscountCandidate;
  readonly decision: DiscountDecision;
  /** The adjuster's clock reading after its lock, else the host clock after the evaluation: the placement time. */
  readonly placedAt: Date;
}

/**
 * The checkout's side of a discount selection (discounts plan 6.1, 6.3): the active selection of the locked cart, the
 * code consent, the shared category-tree lock, the placement evaluation (adjuster lock, clock, use lock and counts, all
 * in the placement transaction), the fresh cart of a 409, and the snapshot with its `discount.redeemed` event. Money
 * comes from core only (`DiscountEvaluator` runs `evaluateDiscount`); this class never adds amounts itself.
 */
@Injectable()
export class CheckoutDiscounts {
  constructor(
    @Inject(CartPricingService) private readonly pricing: CartPricingService,
    @Inject(DiscountEvaluator) private readonly evaluator: DiscountEvaluator,
    @Inject(DiscountSnapshotWriter) private readonly writer: DiscountSnapshotWriter,
    @Inject(DiscountEvents) private readonly events: DiscountEvents,
    @Inject(PRICING_CONFIG) private readonly config: PricingConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * The selection the placement prices: the cart's stored one when an adjuster of its source is loaded, else none (a
   * feature that is off ignores its stored selection, plan 6.3). The customer is the order's customer.
   */
  requestOf(cart: CartRow, owner: CartOwner): CartDiscountRequest {
    const stored = readDiscountSelection(cart.discountSelection);
    return {
      selection: stored !== null && this.evaluator.isActive(stored.source) ? stored : null,
      customerId: owner.kind === "customer" ? owner.customerId : null,
    };
  }

  /** Absence must match absence, and a sent code must be the selection's code (plan 6.1 step 2). */
  codeMatches(sent: string | undefined, selection: DiscountSelectionRef | null): boolean {
    return selection === null ? sent === undefined : sent === selection.code;
  }

  /** Plan 6.1 step 3: before the product and variant locks, and only for a selection. */
  async lockCatalogTree(tx: Transaction, request: CartDiscountRequest): Promise<void> {
    if (request.selection !== null) {
      await lockCategoryTreeShared(tx);
    }
  }

  /**
   * The cart as `GET /store/cart` shows it now (its selection priced as a preview: reads only), for the 409s of the
   * placement. A code-free cart is priced exactly as before discounts.
   */
  async freshCart(
    context: PricedCart,
    request: CartDiscountRequest,
    locale: StoreLocale,
    tx: Transaction,
  ): Promise<CartResponse> {
    return this.pricing.toResponse(await this.pricing.withDiscount(context, request, tx), locale);
  }

  /**
   * The placement evaluation of the selection, after the catalog locks and the shipping decision: the adjuster locks its
   * definition, reads the clock, and for a positive benefit the use lock and counts follow. Anything unusable (unknown,
   * expired, not eligible, guest with a per-customer limit, limit reached) is the generic `409 discount_unavailable`
   * with the fresh cart. `selection` must be active (`requestOf`).
   */
  async evaluate(
    tx: Transaction,
    input: {
      readonly context: PricedCart;
      readonly request: CartDiscountRequest & { readonly selection: DiscountSelectionRef };
      readonly shipping: DiscountShippingFacts;
      readonly locale: StoreLocale;
    },
  ): Promise<PlacedDiscount> {
    const { context, request } = input;
    if (!context.result.ok) {
      throw new Error("A discount placement needs a priced cart");
    }
    const lines = await this.pricing.discountLines(context, context.result, tx);
    const outcome = await this.evaluator.evaluate(tx, {
      purpose: "placement",
      selection: request.selection,
      currency: this.config.shopCurrency,
      customerId: request.customerId,
      lines,
      shipping: input.shipping,
    });
    if (outcome.kind === "inactive") {
      // `requestOf` kept only selections of a loaded adjuster, and the registry does not change at run time.
      throw new Error("An active discount selection became inactive during the placement");
    }
    if (outcome.kind === "unavailable") {
      throw discountUnavailable(await this.freshCart(context, request, input.locale, tx));
    }
    return {
      candidate: outcome.candidate,
      decision: outcome.decision,
      placedAt: outcome.sampledAt ?? this.clock.now(),
    };
  }

  /**
   * The cart's selection priced as a preview (reads only, no lock, no use reserved), as `GET /store/cart` and the
   * shipping options price it. `none` without an active selection.
   */
  async previewState(
    context: PricedCart,
    request: CartDiscountRequest,
    tx: Transaction,
  ): Promise<CartDiscountState> {
    if (request.selection === null) {
      return NO_CART_DISCOUNT;
    }
    return (await this.pricing.withDiscount(context, request, tx)).discount;
  }

  /**
   * The preview's discount with the order's shipping facts (the chosen method's payer and price, `no_method` or
   * `digital_only`), exactly as the shipping options decide it (`discountForShipping`, a spent waiver gives none): the
   * adjustment the payment method discovery adds, so it prices what the placement will charge (a free-shipping code
   * included).
   */
  async previewAdjustments(
    state: CartDiscountState,
    shipping: DiscountShippingFacts,
    tx: Transaction,
  ): Promise<TotalsAdjustment[]> {
    if (state.kind !== "evaluated") {
      return [];
    }
    const { adjustment } = await discountForShipping(
      state,
      shipping,
      waiverCheck(this.evaluator, tx, state),
    );
    return adjustment === null ? [] : [adjustment];
  }

  /** The adjustment the order totals take: one negative discount adjustment, or none without a benefit. */
  adjustmentOf(placed: PlacedDiscount | undefined): TotalsAdjustment[] {
    return placed?.decision.adjustment === null || placed === undefined
      ? []
      : [placed.decision.adjustment];
  }

  /** The line's allocation (0 without a discount). */
  lineAllocation(placed: PlacedDiscount | undefined, variantId: string): number {
    return placed === undefined ? 0 : allocationOf(placed.decision, variantId);
  }

  /** The waived part of the shipping charge (0 without a discount). */
  shippingAllocation(placed: PlacedDiscount | undefined): number {
    return placed === undefined ? 0 : placed.decision.shippingDiscount.amount;
  }

  /** Whether the agreed discount total is the computed one (plan 16: the signed `discountTotal`, same currency). */
  consented(expected: Money | undefined, discountTotal: Money): boolean {
    return (
      expected !== undefined &&
      expected.amount === discountTotal.amount &&
      expected.currency === discountTotal.currency
    );
  }

  /**
   * Plan 6.1 steps 6 and 7, after the order, its items (with their allocations) and its shipping row are written: for a
   * positive benefit only, the snapshot through the one writer (it reconciles everything against the stored rows) and
   * `discount.redeemed`. A benefit of zero writes neither.
   */
  async record(tx: Transaction, orderId: string, placed: PlacedDiscount): Promise<void> {
    const { decision, candidate } = placed;
    if (decision.status !== "applied" || decision.discountAmount.amount <= 0) {
      return;
    }
    const written = await this.writer.write(
      tx,
      { orderId, candidate, decision, label: discountAdjustmentLabel(candidate.code) },
      placed.placedAt,
    );
    await this.events.redeemed(tx, {
      orderId,
      snapshotId: written.snapshotId,
      discountId: candidate.definitionId,
      source: candidate.source,
    });
  }
}
