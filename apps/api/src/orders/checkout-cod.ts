import { Inject, Injectable } from "@nestjs/common";
import { isLineOnHand } from "@fluxkit/core";
import type { PricedCart } from "../cart/cart-pricing.service.js";
import type { Transaction } from "../common/transaction.js";
import type { CodCheckoutFacts } from "../payments/cod-checkout.js";
import { effectiveCodCapability } from "../shipping/registry/cod-carrier-policy.js";
import { ShippingProviders } from "../shipping/registry/shipping-providers.js";
import { methodKind } from "../shipping/store/shipping-options.service.js";
import type { PricedShipping } from "./checkout-pricing.js";

/*
 * The cash-on-delivery facts of a priced checkout (ADR 0063 §7): whether every line is covered by stock on hand, and the
 * chosen shipping method as COD sees it. Discovery and placement build them the same way from the same reads, so both ask
 * core `decideCodEligibility` (through `payments/cod-checkout.ts`) the same question.
 */

/**
 * Every line of the priced cart against the level the checkout reserves from (the default location). A read, not a hold:
 * placement asks again under the level lock (`CheckoutOrderWriter`), so a sale in between cannot slip a backorder in.
 */
export function allLinesOnHand(context: PricedCart): boolean {
  return context.present.every((line) => {
    const row = context.rowsById.get(line.variantId);
    if (row === undefined) {
      throw new Error(`A present cart line has no variant row: ${line.variantId}`);
    }
    const level = context.levels.find(
      (entry) => entry.variantId === row.id && entry.isDefaultLocation,
    );
    return isLineOnHand(
      { trackInventory: row.trackInventory, allowBackorder: row.allowBackorder },
      level === undefined ? null : { onHand: level.onHand, reserved: level.reserved },
      line.quantity,
    );
  });
}

/**
 * The facts of a checkout priced with `shipping` (`undefined`: no shipping method). The carrier's COD currencies are its
 * effective capability, looked up as the shipping decision looks its provider up (the available providers,
 * from memory and the integration store, never a carrier call); a provider that is not available collects nothing.
 */
@Injectable()
export class CheckoutCodFacts {
  constructor(@Inject(ShippingProviders) private readonly providers: ShippingProviders) {}

  async of(
    tx: Transaction,
    context: PricedCart,
    shipping: PricedShipping | undefined,
  ): Promise<CodCheckoutFacts> {
    return {
      allLinesOnHand: allLinesOnHand(context),
      shippingMethod:
        shipping === undefined
          ? null
          : {
              codEnabled: shipping.method.codEnabled,
              kind: methodKind(shipping.method),
              providerCodCurrencies: await this.codCurrencies(tx, shipping.method.providerCode),
            },
    };
  }

  private async codCurrencies(
    tx: Transaction,
    providerCode: string | null,
  ): Promise<readonly string[] | null> {
    if (providerCode === null) {
      return null;
    }
    const provider = (await this.providers.available(tx)).find(
      (port) => port.code === providerCode,
    );
    return effectiveCodCapability(provider)?.currencies ?? null;
  }
}
