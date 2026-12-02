import { Inject, Injectable } from "@nestjs/common";
import { COD_PAYMENT_METHOD, PAYMENT_PLUGIN_CODE_PATTERN } from "@fluxkit/core";
import { ProblemException, ruleViolation } from "../common/problem.js";
import type { DbExecutor, Transaction } from "../common/transaction.js";
import { IntegrationUnavailableError } from "../integrations/installed-integrations.js";
import {
  COD_METHOD_VIEW,
  codEligibility,
  NOT_A_CHECKOUT,
  requireCodPlacement,
  type CheckoutTotal,
  type CodCheckoutFacts,
  type CodDiscoveryReason,
} from "./cod-checkout.js";
import { PAYMENTS_CONFIG, type PaymentsConfig } from "./payments-config.js";
import { PaymentProviders, type ActivePaymentProvider } from "./registry/payment-providers.js";
import en from "./messages/en.json" with { type: "json" };
import uk from "./messages/uk.json" with { type: "json" };

export type PaymentEligibilityReason =
  | "zero_total"
  | "no_methods_configured"
  | "provider_unavailable"
  | "currency_not_supported"
  | "public_url_unavailable"
  | "label_unavailable"
  | CodDiscoveryReason;
export interface PaymentMethodsView {
  readonly methods: { code: string; kind: "online" | "cod"; labelKey: string }[];
  readonly manualFallback: boolean;
  readonly reasons: { code: string | null; reason: PaymentEligibilityReason }[];
}

/** The single effective-online predicate. URL trust is validated by existing env.ts, including local/e2e HTTP. */
export function onlineEligibility(
  provider: ActivePaymentProvider | undefined,
  currency: string,
  publicUrl: string | null,
): PaymentEligibilityReason | null {
  if (provider === undefined || !PAYMENT_PLUGIN_CODE_PATTERN.test(provider.code))
    return "provider_unavailable";
  if (publicUrl === null) return "public_url_unavailable";
  if (!provider.port.capabilities.currencies.includes(currency)) return "currency_not_supported";
  const key = `payment.method.${provider.code}`;
  if (!Object.hasOwn(uk, key) || !Object.hasOwn(en, key)) return "label_unavailable";
  return null;
}

@Injectable()
export class PaymentMethodsService {
  constructor(
    @Inject(PaymentProviders) private readonly providers: PaymentProviders,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
  ) {}

  async effective(
    currency: string,
    db: DbExecutor,
    failOnReadinessError = false,
  ): Promise<{
    configured: readonly string[];
    providers: readonly ActivePaymentProvider[];
    reasons: PaymentMethodsView["reasons"];
  }> {
    const configured = await this.providers.configuredCodes(db);
    let active: readonly ActivePaymentProvider[];
    try {
      // Readiness may translate an SQL timeout. Roll back the savepoint before producing an advisory response.
      active = await db.transaction((tx) => this.providers.active(tx));
    } catch (error) {
      if (
        failOnReadinessError ||
        !(error instanceof ProblemException) ||
        error.code !== "service_unavailable"
      )
        throw error;
      return {
        configured,
        providers: [],
        reasons: configured.map((code) => ({ code, reason: "provider_unavailable" })),
      };
    }
    const reasons: PaymentMethodsView["reasons"] = [];
    const eligible: ActivePaymentProvider[] = [];
    for (const code of configured) {
      const provider = active.find((entry) => entry.code === code);
      const reason = onlineEligibility(provider, currency, this.config.storefrontPublicUrl);
      if (reason !== null) reasons.push({ code, reason });
      else if (provider !== undefined) eligible.push(provider);
    }
    return { configured, providers: eligible, reasons };
  }

  /**
   * The methods of a checkout: the effective online ones in registry order, then `cod` LAST when the shop offers COD and
   * this order is eligible (ADR 0063 §7), else `cod` with its reason. `manualFallback` only when nothing is configured
   * (no online provider and COD off) or the total is 0.
   */
  async discover(
    total: CheckoutTotal,
    db: DbExecutor,
    cod: CodCheckoutFacts,
  ): Promise<PaymentMethodsView> {
    if (total.amount === 0)
      return { methods: [], manualFallback: true, reasons: [{ code: null, reason: "zero_total" }] };
    const effective = await this.effective(total.currency, db);
    const codDecision = codEligibility(this.config, total, cod);
    const nothingConfigured = effective.configured.length === 0 && codDecision === null;
    const online = effective.providers.map(({ code }) => ({
      code,
      kind: "online" as const,
      labelKey: `payment.method.${code}`,
    }));
    if (nothingConfigured)
      return {
        methods: [],
        manualFallback: true,
        reasons: [{ code: null, reason: "no_methods_configured" }],
      };
    return {
      methods: codDecision?.eligible === true ? [...online, { ...COD_METHOD_VIEW }] : online,
      manualFallback: false,
      reasons:
        codDecision === null || codDecision.eligible
          ? effective.reasons
          : [...effective.reasons, { code: COD_PAYMENT_METHOD, reason: codDecision.reason }],
    };
  }

  /**
   * Authoritative placement check after totals/shipping, before any reservation or order insert. No network. An explicit
   * `cod` is checked with the discovery predicate (`requireCodPlacement`); the backordered-line check is repeated under the
   * level lock at the reservation (`CheckoutOrderWriter`).
   */
  async placement(
    method: string | undefined,
    total: CheckoutTotal,
    tx: Transaction,
    cod?: CodCheckoutFacts,
  ): Promise<string | null> {
    if (total.amount === 0) return null;
    if (method === COD_PAYMENT_METHOD) {
      // Under the checkout locks, from the facts read there and memory: no carrier call (ADR 0063 §7). Without facts
      // (a caller that is not a checkout) COD is never available.
      requireCodPlacement(this.config, total, cod ?? NOT_A_CHECKOUT);
      return COD_PAYMENT_METHOD;
    }
    const effective = await this.effective(total.currency, tx);
    // A COD-only shop is configured: an old client's omission is `payment_method_required`, never the manual fallback.
    const codOffered = this.config.cashOnDelivery.enabled;
    if (method === undefined && effective.configured.length === 0 && !codOffered) return null;
    const candidates =
      method === undefined
        ? effective.providers
        : effective.providers.filter((provider) => provider.code === method);
    if (candidates.length === 0)
      throw ruleViolation(
        "Choose an available payment method.",
        method === undefined ? "payment_method_required" : "payment_method_unavailable",
      );
    // Recheck activation while holding its share lock through the order insert; a disabled-provider race cannot pass.
    for (const provider of candidates) {
      try {
        const version = await tx.transaction((savepoint) =>
          this.providers.admit(savepoint, provider.code),
        );
        if (version === provider.versionId) return method ?? null;
      } catch (error) {
        if (!(error instanceof IntegrationUnavailableError)) throw error;
      }
    }
    throw ruleViolation(
      "This payment method is no longer available.",
      "payment_method_unavailable",
    );
  }
}
