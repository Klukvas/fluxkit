import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  computeOrderTotals,
  decideShippingRequirement,
  shippingAddressRequired,
  type Money,
  type OrderLineSnapshot,
  type StoreLocale,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { hashSessionToken } from "../auth/session-token.js";
import type { CartDiscountState } from "../cart/cart-discount.js";
import { CartPricingService } from "../cart/cart-pricing.service.js";
import { CartRepository } from "../cart/cart.repository.js";
import type { CartOwner } from "../cart/cart.service.js";
import { StoreService } from "../catalog/store/store.service.js";
import { LOCALE_CONFIG, type LocaleConfig } from "../common/locale.js";
import {
  cartChanged,
  cartEmpty,
  ruleViolation,
  shippingChanged,
  shippingMethodRequired,
  shippingNotApplicable,
  validationFailed,
} from "../common/problem.js";
import type { Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { PaymentMethodsService } from "../payments/payment-methods.service.js";
import {
  NOTHING_PREPARED,
  ShippingCheckoutService,
} from "../shipping/store/shipping-checkout.service.js";
import { CheckoutCodFacts } from "./checkout-cod.js";
import { CheckoutDiscounts } from "./checkout-discount.js";
import { parseCheckoutShipping } from "./checkout-input.js";
import { snapshotOrderLines } from "./checkout-lines.js";
import type { PricedShipping } from "./checkout-pricing.js";
import type { PaymentMethodsBody, PaymentMethodsResponse } from "./orders.schemas.js";

/**
 * `POST /store/checkout/payment-methods`: a read-only preview of the same cart pricing and shipping decision used at
 * placement (`CheckoutService`). No provider call, no lock, no write.
 */
@Injectable()
export class CheckoutDiscovery {
  // The checkout's own logger name: the line warnings read the same from the preview and the placement.
  private readonly logger = new Logger("Checkout");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(CartRepository) private readonly carts: CartRepository,
    @Inject(CartPricingService) private readonly pricing: CartPricingService,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(LOCALE_CONFIG) private readonly localeConfig: LocaleConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ShippingCheckoutService) private readonly shipping: ShippingCheckoutService,
    @Inject(PaymentMethodsService) private readonly paymentMethods: PaymentMethodsService,
    @Inject(CheckoutDiscounts) private readonly discounts: CheckoutDiscounts,
    @Inject(CheckoutCodFacts) private readonly codFacts: CheckoutCodFacts,
  ) {}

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
        const { total, shipping } = await this.discoveryTotal(tx, {
          lines: snapshotOrderLines(this.pricing, this.localeConfig, this.logger, context),
          discount: await this.discounts.previewState(
            context,
            this.discounts.requestOf(cart, owner),
            tx,
          ),
          shipping: input,
          locale,
        });
        return this.paymentMethods.discover(
          total,
          tx,
          await this.codFacts.of(tx, context, shipping, total),
        );
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  /**
   * The payable total of the discovery, priced as the placement prices it (discounts plan 5.2): the shipping decision on
   * the gross subtotal, then the cart's discount decided with that shipping's facts (the chosen method's payer and
   * price, `no_method` or `digital_only`), then core `computeOrderTotals` over the gross lines, the gross shipping and
   * the ONE negative discount adjustment. So a free-shipping code that makes the order free shows the manual fallback,
   * and one that brings a total back into range offers the methods the placement accepts. With the decided shipping, which
   * cash-on-delivery eligibility reads (ADR 0063 §7).
   */
  private async discoveryTotal(
    tx: Transaction,
    facts: {
      readonly lines: readonly OrderLineSnapshot[];
      readonly discount: CartDiscountState;
      readonly shipping: ReturnType<typeof parseCheckoutShipping>;
      readonly locale: StoreLocale;
    },
  ): Promise<{ readonly total: Money; readonly shipping: PricedShipping | undefined }> {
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
      return { total: base.totals.total, shipping: undefined };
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
    return { total: computed.totals.total, shipping: decided };
  }
}
