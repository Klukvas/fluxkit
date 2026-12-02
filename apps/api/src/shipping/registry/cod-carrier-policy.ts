import { STUB_ONLY_COD_SHIPPING_PROVIDERS } from "@fluxkit/config";
import type { CashOnDeliveryCapability, ShippingProviderPort } from "@fluxkit/core";

export function isStubOnlyCodCarrier(code: string | null): boolean {
  return code !== null && STUB_ONLY_COD_SHIPPING_PROVIDERS.includes(code);
}

/** New COD work is gated independently of freight availability and of how the client gets credentials. */
export function effectiveCodCapability(
  provider: Pick<ShippingProviderPort, "code" | "cashOnDelivery"> | undefined,
): CashOnDeliveryCapability | undefined {
  if (provider === undefined || isStubOnlyCodCarrier(provider.code)) return undefined;
  // Until profile-backed collection is wired, no declaration may admit an unpinned collection.
  const capability = provider.cashOnDelivery;
  return capability?.requiresBankProfile === true ? undefined : capability;
}
