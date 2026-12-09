import type { ShippingOption } from "@fluxkit/api-client";
import { object } from "./ledger.ts";

export const manualCodUnavailable =
  "No offered manual COD shipping method satisfies the suite preconditions; no order was placed.";
export const manualCodNotOffered =
  "Selected manual shipping method does not offer COD; no order was placed.";

export type ManualCodExclusion =
  | "unavailable"
  | "admin_method_not_observed"
  | "admin_method_inactive"
  | "cod_disabled"
  | "carrier_mode"
  | "provider_required"
  | "store_pickup"
  | "unsupported_directory"
  | "offer_mismatch"
  | "eligible";

type Method = {
  code: string;
  providerCode: string | null;
  kind: ShippingOption["kind"];
  isActive: boolean;
  codEnabled: boolean;
  codMode: "carrier" | "manual";
};

function readMethods(value: unknown): Method[] {
  const items = object(value)["items"];
  if (!Array.isArray(items)) throw new Error("Malformed admin shipping method list.");
  return items.map((item) => {
    const row = object(item);
    if (
      typeof row["code"] !== "string" ||
      (row["providerCode"] !== null && typeof row["providerCode"] !== "string") ||
      !["address", "pickup_point", "store_pickup"].includes(String(row["kind"])) ||
      typeof row["isActive"] !== "boolean" ||
      typeof row["codEnabled"] !== "boolean" ||
      !["manual", "carrier"].includes(String(row["codMode"]))
    )
      throw new Error("Malformed admin shipping method configuration.");
    return row as Method;
  });
}

function exclusion(option: ShippingOption, methods: readonly Method[]): ManualCodExclusion {
  if (!option.available) return "unavailable";
  const matches = methods.filter((method) => method.code === option.methodCode);
  if (matches.length > 1) throw new Error("Ambiguous admin shipping method configuration.");
  const method = matches[0];
  if (!method) return "admin_method_not_observed";
  if (option.kind !== method.kind || option.providerCode !== method.providerCode)
    return "offer_mismatch";
  if (!method.isActive) return "admin_method_inactive";
  if (!method.codEnabled) return "cod_disabled";
  if (method.codMode !== "manual") return "carrier_mode";
  if (option.kind === "store_pickup") return "store_pickup";
  if (!option.providerCode) return "provider_required";
  // Reuse the audited Nova Post city/pickup journey; do not infer another provider's UI contract.
  if (option.kind === "pickup_point" && option.providerCode !== "nova_post")
    return "unsupported_directory";
  return "eligible";
}

/** Admin-only mode must be observed; public shipping offers do not expose COD configuration. */
export function manualCodCandidates(options: readonly ShippingOption[], value: unknown) {
  const methods = readMethods(value);
  return options.map((option) => ({ option, exclusion: exclusion(option, methods) }));
}

export function selectManualCodShipping(
  options: readonly ShippingOption[],
  methods: unknown,
): ShippingOption | undefined {
  return manualCodCandidates(options, methods).find(
    (candidate) => candidate.exclusion === "eligible",
  )?.option;
}

/** Only technical offer metadata crosses the diagnostics seam; no titles, addresses or prices. */
export function manualCodObservations(options: readonly ShippingOption[], methods: unknown) {
  return manualCodCandidates(options, methods).map(({ option, exclusion }) => ({
    methodCode: option.methodCode,
    providerCode: option.providerCode,
    kind: option.kind,
    available: option.available,
    reason: option.reason,
    exclusion,
  }));
}
