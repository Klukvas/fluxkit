import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  isProviderSettingsIssueList,
  SHIPPING_PROVIDER_CODE_PATTERN,
  SHIPPING_PROVIDER_TIMEOUTS_MS,
  type ProviderSettingsIssue,
  type ShippingProviderPort,
} from "@fluxkit/core";
import { translatePostgresError } from "../../common/postgres-errors.js";
import { notFound, validationFailed } from "../../common/problem.js";
import { COD_BANK_PROFILE_CARRIER } from "../registry/cod-carrier-policy.js";
import { ShippingProviders } from "../registry/shipping-providers.js";
import { callProvider, describeOutcome } from "../shipments/provider-call.js";
import { providerSettingsErrors } from "./provider-settings.js";
import {
  ShippingProviderSettingsRepository,
  type ProviderSettingRow,
} from "./shipping-provider-settings.repository.js";
import type {
  ProviderCheckResponse,
  ProviderSettingsResponse,
} from "./shipping-providers.schemas.js";

@Injectable()
export class ShippingProvidersService {
  private readonly logger = new Logger("ShippingProviders");

  constructor(
    @Inject(ShippingProviders)
    private readonly providers:
      Pick<ShippingProviders, "get"> | { get(code: string): ShippingProviderPort | undefined },
    @Inject(ShippingProviderSettingsRepository)
    private readonly settings: ShippingProviderSettingsRepository,
  ) {}

  async getSettings(code: string): Promise<ProviderSettingsResponse> {
    const provider = await this.provider(code);
    const [row, profile] = await Promise.all([
      this.settings.find(code),
      this.codBankProfile(code, provider),
    ]);
    return toResponse(code, row, profile);
  }

  async putSettings(
    code: string,
    settings: Record<string, unknown>,
    adminUserId: string,
  ): Promise<ProviderSettingsResponse> {
    const provider = await this.provider(code);
    // The bounded check every provider gets first, then the provider's own rules (plan step 7b).
    const generic = providerSettingsErrors(settings);
    const errors = (generic.length > 0 ? generic : this.providerIssues(provider, settings)).map(
      (error) => ({
        path: error.path === "" ? "settings" : `settings.${error.path}`,
        code: error.code,
      }),
    );
    if (errors.length > 0) {
      throw validationFailed(errors);
    }
    // Read before replacing settings, so a failed metadata read cannot obscure a committed save.
    const profile = await this.codBankProfile(code, provider);
    try {
      return toResponse(code, await this.settings.upsert(code, settings, adminUserId), profile);
    } catch (error) {
      throw translatePostgresError(error);
    }
  }

  private async codBankProfile(
    code: string,
    provider: ShippingProviderPort,
  ): Promise<ProviderSettingsResponse["codBankProfile"]> {
    // The closed Nova Post adapter omits its fixture-only capability. Readiness is still useful for freight staff.
    if (code !== COD_BANK_PROFILE_CARRIER && provider.cashOnDelivery?.requiresBankProfile !== true)
      return undefined;
    const versionId = await this.settings.currentCodBankProfileId(code);
    return versionId === null
      ? { status: "missing", versionId: null }
      : { status: "ready", versionId };
  }

  /**
   * Asks the provider whether the shop's credentials work. The answer is the provider's typed reason and carrier codes,
   * nothing else: no message text, no key. The call goes through `callProvider` like every other provider call (review
   * m-1): the API's time limit (ADR 0029 decision 9) is enforced even when the provider ignores the abort signal, and a
   * timeout, a throw or an answer that breaks the port (a message passed off as a code) is `unavailable`, logged with the
   * outcome kind and the error's class name only.
   */
  async check(code: string): Promise<ProviderCheckResponse> {
    const provider = await this.provider(code);
    const outcome = await callProvider(SHIPPING_PROVIDER_TIMEOUTS_MS.lookup, (signal) =>
      provider.checkConnection(signal),
    );
    if (outcome.kind === "ok") {
      return { ok: true };
    }
    if (outcome.kind === "failed") {
      return { ok: false, reason: outcome.reason, providerCodes: [...outcome.providerCodes] };
    }
    this.logger.warn(
      `Shipping provider "${provider.code}" checkConnection: ${describeOutcome(outcome)}`,
    );
    return { ok: false, reason: "unavailable", providerCodes: [] };
  }

  /**
   * The provider's own verdict on the settings (`validateSettings`). An answer that breaks the port (not a list of short
   * codes and plain paths) or a throw is a bug in the provider: it is logged by class name only (a provider's text could
   * echo a value) and answered as a 500, never as a validation result the admin would trust.
   */
  private providerIssues(
    provider: ShippingProviderPort,
    settings: Record<string, unknown>,
  ): readonly ProviderSettingsIssue[] {
    let issues: unknown;
    // The thrown error is not attached as a cause: its message is the provider's text, which may echo a value.
    let thrown: string | undefined;
    try {
      issues = provider.validateSettings(settings);
    } catch (error) {
      thrown = error instanceof Error ? error.constructor.name : typeof error;
    }
    if (thrown !== undefined) {
      this.logger.error(`Shipping provider "${provider.code}" validateSettings threw ${thrown}`);
      throw new Error(`Shipping provider "${provider.code}" validateSettings failed (${thrown})`);
    }
    if (!isProviderSettingsIssueList(issues)) {
      this.logger.error(
        `Shipping provider "${provider.code}" validateSettings answered something that breaks the port`,
      );
      throw new Error(`Shipping provider "${provider.code}" validateSettings broke the port`);
    }
    return issues;
  }

  /** A provider the shop runs, or 404. A code that is not even a code is the controller's 400. */
  private async provider(code: string): Promise<ShippingProviderPort> {
    const provider = SHIPPING_PROVIDER_CODE_PATTERN.test(code)
      ? await this.providers.get(code)
      : undefined;
    if (provider === undefined) {
      throw notFound("Shipping provider");
    }
    return provider;
  }
}

function toResponse(
  code: string,
  row: ProviderSettingRow | undefined,
  codBankProfile: ProviderSettingsResponse["codBankProfile"],
): ProviderSettingsResponse {
  return {
    providerCode: code,
    settings: (row?.settings ?? {}) as Record<string, unknown>,
    updatedAt: row === undefined ? null : row.updatedAt.toISOString(),
    updatedBy: row?.updatedBy ?? null,
    ...(codBankProfile === undefined ? {} : { codBankProfile }),
  };
}
