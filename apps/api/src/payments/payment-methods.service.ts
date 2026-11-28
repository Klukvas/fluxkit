import { Inject, Injectable } from "@nestjs/common";
import { COD_PAYMENT_METHOD, PAYMENT_PLUGIN_CODE_PATTERN } from "@fluxkit/core";
import { ProblemException, ruleViolation } from "../common/problem.js";
import type { DbExecutor, Transaction } from "../common/transaction.js";
import { IntegrationUnavailableError } from "../integrations/installed-integrations.js";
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
  | "label_unavailable";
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

  async discover(
    total: { amount: number; currency: string },
    db: DbExecutor,
  ): Promise<PaymentMethodsView> {
    if (total.amount === 0)
      return { methods: [], manualFallback: true, reasons: [{ code: null, reason: "zero_total" }] };
    const effective = await this.effective(total.currency, db);
    return {
      methods: effective.providers.map(({ code }) => ({
        code,
        kind: "online",
        labelKey: `payment.method.${code}`,
      })),
      manualFallback: effective.configured.length === 0,
      reasons:
        effective.configured.length === 0
          ? [{ code: null, reason: "no_methods_configured" }]
          : effective.reasons,
    };
  }

  /** Authoritative placement check after totals/shipping, before any reservation or order insert. No network. */
  async placement(
    method: string | undefined,
    total: { amount: number; currency: string },
    tx: Transaction,
  ): Promise<string | null> {
    if (total.amount === 0) return null;
    const effective = await this.effective(total.currency, tx);
    if (method === undefined && effective.configured.length === 0) return null;
    const candidates =
      method === undefined
        ? effective.providers
        : effective.providers.filter((provider) => provider.code === method);
    if (method === COD_PAYMENT_METHOD || candidates.length === 0)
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
