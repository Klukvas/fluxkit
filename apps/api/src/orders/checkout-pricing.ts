import { Inject, Injectable } from "@nestjs/common";
import {
  computeOrderTotals,
  decideCheckoutConsent,
  decideShippingRequirement,
  shippingAddressRequired,
  type Address,
  type DiscountShippingFacts,
  type OrderLineSnapshot,
  type OrderTotals,
  type ShippingSelection,
  type StoreLocale,
} from "@fluxkit/core";
import type { CartDiscountRequest } from "../cart/cart-discount.js";
import type { PricedCart } from "../cart/cart-pricing.service.js";
import {
  cartChanged,
  ruleViolation,
  shippingChanged,
  shippingMethodRequired,
  shippingNotApplicable,
  validationFailed,
} from "../common/problem.js";
import type { Transaction } from "../common/transaction.js";
import {
  ShippingCheckoutService,
  type PreparedShipping,
  type ShippingDecision,
} from "../shipping/store/shipping-checkout.service.js";
import type { CheckoutInput } from "./checkout-input.js";
import { CheckoutDiscounts, type PlacedDiscount } from "./checkout-discount.js";

/** What the placement knows when it prices the order: everything read after the catalog locks. */
export interface PlacementFacts {
  readonly input: CheckoutInput;
  readonly lines: readonly OrderLineSnapshot[];
  readonly context: PricedCart;
  readonly discount: CartDiscountRequest;
  readonly locale: StoreLocale;
  readonly prepared: PreparedShipping;
  readonly linePricesChanged: boolean;
}

export type PricedShipping = Extract<ShippingDecision, { kind: "priced" }>;

/** The priced order: totals from core, the address to store, the shipping decision and the discount decision. */
export interface OrderPricing {
  readonly totals: OrderTotals;
  readonly shippingAddress: Address | null;
  readonly shipping: PricedShipping | undefined;
  readonly discount: PlacedDiscount | undefined;
}

/**
 * The money of a placement (ADR 0015, 0029 decision 4, discounts plan 5.2 and 6.1 steps 4 to 6): the shipping decision
 * on the GROSS subtotal (with a code its gross charge only: the payable range is checked after the discount), then the
 * discount evaluated with that shipping's facts, then core `computeOrderTotals` over the gross lines, the gross shipping
 * adjustment and the ONE negative discount adjustment, then the consent. Without a
 * selection every answer is exactly today's: the same order of checks, the same 409s. With a code, any total or discount
 * total the shopper did not see is `409 cart_changed` with the fresh cart (plan 6.3).
 */
@Injectable()
export class CheckoutPricing {
  constructor(
    @Inject(ShippingCheckoutService) private readonly shipping: ShippingCheckoutService,
    @Inject(CheckoutDiscounts) private readonly discounts: CheckoutDiscounts,
  ) {}

  async price(tx: Transaction, facts: PlacementFacts): Promise<OrderPricing> {
    const requiresShipping = shippingAddressRequired(facts.lines);
    const requirement = decideShippingRequirement({
      cartRequiresShipping: requiresShipping,
      // Only asked when it decides something: a cart that ships, without a method in the request.
      activeMethodExists:
        requiresShipping && facts.input.shipping === undefined
          ? await this.shipping.offeredMethodExists(tx)
          : false,
      selection: facts.input.shipping,
    });
    if (!requirement.ok) {
      throw requirement.reason === "shipping_not_applicable"
        ? shippingNotApplicable()
        : shippingMethodRequired();
    }
    return requirement.mode === "none"
      ? this.withoutMethod(tx, facts, requiresShipping)
      : this.withMethod(tx, facts, requirement.selection);
  }

  /** Today's checkout without a chosen method (a cart that ships nothing, or a shop without an active method). */
  private async withoutMethod(
    tx: Transaction,
    facts: PlacementFacts,
    requiresShipping: boolean,
  ): Promise<OrderPricing> {
    const discount = await this.discountFor(tx, facts, {
      mode: requiresShipping ? "no_method" : "digital_only",
    });
    const computed = computeOrderTotals(facts.lines, this.discounts.adjustmentOf(discount));
    if (!computed.ok) {
      // `priceCart` already refused every overflow and a discount only lowers the total: a bug, not the shopper's problem.
      throw new Error(`Order totals were refused after the cart was priced: ${computed.reason}`);
    }
    const consent = decideCheckoutConsent({
      expectedTotal: facts.input.expectedTotal,
      total: computed.totals.total,
      shippingSelected: false,
      linePricesChanged: facts.linePricesChanged,
    });
    if (!consent.ok || !this.discountConsented(facts, computed.totals)) {
      throw cartChanged(await this.fresh(tx, facts));
    }
    if (requiresShipping && facts.input.shippingAddress === null) {
      throw validationFailed([{ path: "shippingAddress", code: "shipping_address_required" }]);
    }
    return {
      totals: computed.totals,
      shippingAddress: facts.input.shippingAddress,
      shipping: undefined,
      discount,
    };
  }

  /** A chosen method: quoted on the gross subtotal (thresholds unchanged by any code), then the discount. */
  private async withMethod(
    tx: Transaction,
    facts: PlacementFacts,
    selection: ShippingSelection,
  ): Promise<OrderPricing> {
    const gross = computeOrderTotals(facts.lines, []);
    if (!gross.ok) {
      throw new Error(`Order totals were refused after the cart was priced: ${gross.reason}`);
    }
    const decided = await this.shipping.decide(tx, {
      selection,
      subtotal: gross.totals.subtotal,
      shippingAddress: facts.input.shippingAddress,
      locale: facts.locale,
      prepared: facts.prepared,
      discount:
        facts.discount.selection === null
          ? null
          : () => this.discounts.previewState(facts.context, facts.discount, tx),
    });
    if (decided.kind !== "priced") {
      // The cart's own change first, then the shipping (ADR 0029 decision 4); nothing is reserved either way.
      const consent = decideCheckoutConsent({
        expectedTotal: facts.input.expectedTotal,
        total: null,
        shippingSelected: true,
        linePricesChanged: facts.linePricesChanged,
      });
      throw !consent.ok && consent.answer === "cart_changed"
        ? cartChanged(await this.fresh(tx, facts))
        : shippingChanged(decided.changed);
    }
    const discount = await this.discountFor(tx, facts, {
      mode: "method",
      payer: decided.payer,
      price: decided.price,
    });
    const totals = this.totalsWithShipping(facts.lines, decided, discount);
    await this.requireConsent(tx, facts, totals, decided);
    return { totals, shippingAddress: decided.shippingAddress, shipping: decided, discount };
  }

  private totalsWithShipping(
    lines: readonly OrderLineSnapshot[],
    decided: PricedShipping,
    discount: PlacedDiscount | undefined,
  ): OrderTotals {
    const computed = computeOrderTotals(lines, [
      decided.adjustment,
      ...this.discounts.adjustmentOf(discount),
    ]);
    if (computed.ok) {
      return computed.totals;
    }
    if (
      computed.reason === "adjustments_out_of_range" ||
      computed.reason === "total_out_of_range"
    ) {
      throw ruleViolation(
        "The order total with shipping is too large to be ordered. Remove a line.",
        computed.reason,
      );
    }
    throw new Error(`Order totals with shipping were refused: ${computed.reason}`);
  }

  private async requireConsent(
    tx: Transaction,
    facts: PlacementFacts,
    totals: OrderTotals,
    decided: PricedShipping,
  ): Promise<void> {
    const consent = decideCheckoutConsent({
      expectedTotal: facts.input.expectedTotal,
      total: totals.total,
      shippingSelected: true,
      linePricesChanged: facts.linePricesChanged,
    });
    const withCode = facts.discount.selection !== null;
    if (consent.ok && this.discountConsented(facts, totals)) {
      return;
    }
    // With a code the shopper agreed to a code, a total and a discount total: any change is the fresh cart (and the
    // decision carries no code-free option).
    if (withCode || decided.option === null || (!consent.ok && consent.answer === "cart_changed")) {
      throw cartChanged(await this.fresh(tx, facts));
    }
    throw shippingChanged(decided.option);
  }

  /** Code-free: nothing to agree to. With a code: `expectedDiscountTotal` equals the signed `discountTotal`. */
  private discountConsented(facts: PlacementFacts, totals: OrderTotals): boolean {
    return (
      facts.discount.selection === null ||
      this.discounts.consented(facts.input.expectedDiscountTotal, totals.discountTotal)
    );
  }

  private async discountFor(
    tx: Transaction,
    facts: PlacementFacts,
    shipping: DiscountShippingFacts,
  ): Promise<PlacedDiscount | undefined> {
    const { selection } = facts.discount;
    if (selection === null) {
      return undefined;
    }
    return this.discounts.evaluate(tx, {
      context: facts.context,
      request: { ...facts.discount, selection },
      shipping,
      locale: facts.locale,
    });
  }

  private fresh(tx: Transaction, facts: PlacementFacts) {
    return this.discounts.freshCart(facts.context, facts.discount, facts.locale, tx);
  }
}
