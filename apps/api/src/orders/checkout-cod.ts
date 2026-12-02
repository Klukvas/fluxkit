import { Inject, Injectable } from "@nestjs/common";
import { isLineOnHand } from "@fluxkit/core";
import type { PricedCart } from "../cart/cart-pricing.service.js";
import type { Transaction } from "../common/transaction.js";
import { ruleViolation } from "../common/problem.js";
import {
  currentCodBankProfileId,
  lockCurrentCodBankProfileId,
} from "../integrations/cod-bank-profile-metadata.js";
import { IntegrationUnavailableError } from "../integrations/installed-integrations.js";
import {
  codEligibility,
  NOT_A_CHECKOUT,
  type CheckoutTotal,
  type CodCheckoutFacts,
} from "../payments/cod-checkout.js";
import { PAYMENTS_CONFIG, type PaymentsConfig } from "../payments/payments-config.js";
import { CodCarrierPolicy } from "../shipping/registry/cod-carrier-policy.js";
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
  constructor(
    @Inject(ShippingProviders) private readonly providers: ShippingProviders,
    @Inject(CodCarrierPolicy) private readonly carrierPolicy: CodCarrierPolicy,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
  ) {}

  async of(
    tx: Transaction,
    context: PricedCart,
    shipping: PricedShipping | undefined,
    total: CheckoutTotal,
    placement?: { readonly preparedIdentity: string | undefined },
  ): Promise<CodCheckoutFacts & { readonly profileVersionId?: string }> {
    if (!this.config.cashOnDelivery.enabled || total.amount === 0) return NOT_A_CHECKOUT;
    const allOnHand = allLinesOnHand(context);
    if (shipping === undefined) return { allLinesOnHand: allOnHand, shippingMethod: null };

    const { method, point } = shipping;
    const kind = methodKind(method);
    const code = method.providerCode;
    const provider =
      code === null
        ? undefined
        : placement === undefined
          ? (await this.providers.available(tx)).find((port) => port.code === code)
          : await this.providers.get(code, tx);
    const methodFacts = {
      codEnabled: method.codEnabled,
      codMode: method.codMode,
      kind,
      providerAvailable: provider !== undefined,
    };
    if (method.codMode === "manual") {
      return {
        allLinesOnHand: allOnHand,
        shippingMethod: { ...methodFacts, providerCodCurrencies: null },
      };
    }
    const capability = this.carrierPolicy.capability(provider);
    const acceptsRoute = capability?.acceptsRoute;
    const shippingMethod = {
      ...methodFacts,
      providerCodCurrencies: capability?.currencies ?? null,
      ...(capability?.maxAmountMinor === undefined
        ? {}
        : { providerCodMaxAmount: capability.maxAmountMinor }),
      ...(acceptsRoute === undefined
        ? {}
        : {
            codRouteSupported:
              kind === "pickup_point" &&
              point !== null &&
              acceptsRoute({
                countryCode: point.countryCode,
                pickupPointRef: point.ref,
                pointKind: point.kind,
                methodKind: kind,
                service: method.providerService,
              }),
          }),
    };
    const facts = { allLinesOnHand: allOnHand, shippingMethod };
    if (
      code === null ||
      capability?.requiresBankProfile !== true ||
      codEligibility(this.config, total, facts)?.eligible !== true
    )
      return facts;

    const id =
      placement === undefined
        ? await currentCodBankProfileId(tx, code)
        : await lockCurrentCodBankProfileId(tx, code);
    if (id === null)
      return { ...facts, shippingMethod: { ...shippingMethod, bankProfileMissing: true } };
    if (placement !== undefined) await this.assertAdmitted(tx, code, placement.preparedIdentity);
    return { ...facts, profileVersionId: id };
  }

  private async assertAdmitted(
    tx: Transaction,
    code: string,
    preparedIdentity: string | undefined,
  ): Promise<void> {
    try {
      const versionId = await this.providers.admit(tx, code);
      const provider = await this.providers.forShipment(
        { providerCode: code, integrationCredentialVersionId: versionId },
        tx,
      );
      if (provider === undefined || this.providers.identity(provider) !== preparedIdentity)
        throw new IntegrationUnavailableError();
    } catch (error) {
      if (!(error instanceof IntegrationUnavailableError)) throw error;
      throw ruleViolation(
        "This payment method is not available for this order.",
        "payment_method_unavailable",
      );
    }
  }
}
