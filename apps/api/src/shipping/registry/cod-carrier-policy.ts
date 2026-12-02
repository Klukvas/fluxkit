import {
  MAX_AMOUNT,
  type CashOnDeliveryCapability,
  type ShippingProviderPort,
} from "@fluxkit/core";
import { Inject, Injectable } from "@nestjs/common";

/** Only isolated Nest test composition overrides this value. */
export const STUB_ONLY_COD_CARRIER_CODES = Symbol("fluxkit:stub-only-cod-carrier-codes");

/** Stored carrier identity remains meaningful even if the package or its credentials are unavailable. */
export const COD_BANK_PROFILE_CARRIER = "nova_post";

@Injectable()
export class CodCarrierPolicy {
  private readonly blocked: ReadonlySet<string>;

  constructor(@Inject(STUB_ONLY_COD_CARRIER_CODES) blocked: readonly string[]) {
    this.blocked = new Set(blocked);
  }

  isStubOnly(code: string | null): boolean {
    return code !== null && this.blocked.has(code);
  }

  /** Collection is gated independently of freight availability and of how the client gets credentials. */
  capability(
    provider: Pick<ShippingProviderPort, "code" | "cashOnDelivery"> | undefined,
  ): CashOnDeliveryCapability | undefined {
    if (provider === undefined || this.isStubOnly(provider.code)) return undefined;
    const capability = provider.cashOnDelivery;
    if (provider.code !== COD_BANK_PROFILE_CARRIER) {
      // Only this carrier has an authorized (fixture-only) payout protocol.
      return capability?.requiresBankProfile === true ? undefined : capability;
    }
    const max = capability?.maxAmountMinor;
    if (
      capability?.requiresBankProfile !== true ||
      capability.acceptsRoute === undefined ||
      max === undefined ||
      !Number.isSafeInteger(max) ||
      max <= 0 ||
      max > MAX_AMOUNT
    ) {
      return undefined;
    }
    return capability;
  }
}
