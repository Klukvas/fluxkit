import { Inject, Injectable } from "@nestjs/common";
import {
  TEXT_LIMITS,
  validateShippingPricing,
  type CodMode,
  type ShippingMethodKind,
  type ShippingPricing,
} from "@fluxkit/core";
import { i18nFieldErrors } from "../../catalog/shared/i18n-validation.js";
import { emptyToNull } from "../../catalog/shared/text.js";
import { LOCALE_CONFIG, type LocaleConfig } from "../../common/locale.js";
import { toPage, type Page, type PaginationQuery } from "../../common/pagination.js";
import { PRICING_CONFIG, type PricingConfig } from "../../common/pricing-config.js";
import { translatePostgresError } from "../../common/postgres-errors.js";
import {
  notFound,
  ruleViolation,
  validationFailed,
  type FieldError,
} from "../../common/problem.js";
import { withTransaction, type DbExecutor } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { CodCarrierPolicy } from "../registry/cod-carrier-policy.js";
import { ShippingProviders } from "../registry/shipping-providers.js";
import { toShippingMethodResponse } from "./shipping-methods.mapper.js";
import {
  ShippingMethodsRepository,
  type ShippingMethodChanges,
  type ShippingMethodRow,
} from "./shipping-methods.repository.js";
import type {
  CreateShippingMethodBody,
  ShippingMethodResponse,
  UpdateShippingMethodBody,
} from "./shipping-methods.schemas.js";

/** The fields of a method after a create or a patch, before the database sees them. */
interface MethodState {
  kind: ShippingMethodKind;
  providerCode: string | null;
  providerService: string | null;
  codEnabled: boolean;
  codMode: CodMode;
}

@Injectable()
export class ShippingMethodsService {
  constructor(
    @Inject(ShippingMethodsRepository) private readonly methods: ShippingMethodsRepository,
    @Inject(ShippingProviders) private readonly providers: ShippingProviders,
    @Inject(CodCarrierPolicy) private readonly codCarrier: CodCarrierPolicy,
    @Inject(LOCALE_CONFIG) private readonly locale: LocaleConfig,
    @Inject(PRICING_CONFIG) private readonly pricing: PricingConfig,
    @Inject(DRIZZLE) private readonly database: Database,
  ) {}

  async create(body: CreateShippingMethodBody): Promise<ShippingMethodResponse> {
    const state: MethodState = {
      kind: body.kind,
      providerCode: body.providerCode ?? null,
      providerService: body.providerService ?? null,
      codEnabled: body.codEnabled ?? false,
      codMode: body.codMode ?? "carrier",
    };
    this.requireLiveCodCarrier(state);
    const errors = [
      ...this.textErrors(body),
      ...stateErrors(state),
      // A new method is checked against the enabled providers in full: nothing it names may be unknown.
      ...(await this.providerErrors(state)),
    ];
    const pricing = this.validPricing(body.pricing, errors);
    if (errors.length > 0 || pricing === undefined) {
      throw validationFailed(errors);
    }
    await this.requireCodMethod(state);
    try {
      const row = await this.methods.insert({
        code: body.code,
        title: body.title,
        description: emptyToNull(body.description),
        kind: state.kind,
        providerCode: state.providerCode,
        providerService: state.providerService,
        pricing,
        currency: this.pricing.shopCurrency,
        countryCodes: body.countryCodes,
        // A new method is inactive unless the admin says otherwise: activating one tightens the checkout.
        isActive: body.isActive ?? false,
        position: body.position ?? 0,
        codEnabled: state.codEnabled,
        codMode: state.codMode,
      });
      return toShippingMethodResponse(row);
    } catch (error) {
      throw translatePostgresError(error, {
        detail: "Another shipping method already uses this code.",
      });
    }
  }

  async get(id: string): Promise<ShippingMethodResponse> {
    const row = await this.methods.findById(id);
    if (row === undefined) {
      throw notFound("Shipping method");
    }
    return toShippingMethodResponse(row);
  }

  async list(page: PaginationQuery): Promise<Page<ShippingMethodResponse>> {
    const { rows, total } = await this.methods.list(page);
    return toPage(rows.map(toShippingMethodResponse), total, page);
  }

  async update(id: string, body: UpdateShippingMethodBody): Promise<ShippingMethodResponse> {
    if (Object.keys(body).length === 0) {
      return this.get(id);
    }
    try {
      return await withTransaction(this.database, async (tx) => {
        const current = await this.methods.lockById(id, "no key update", tx);
        if (current === undefined) {
          throw notFound("Shipping method");
        }
        const { changes, errors, state } = await this.planUpdate(current, body, tx);
        if (errors.length > 0) {
          throw validationFailed(errors);
        }
        // Recheck COD admission when a patch changes how it is offered, without blocking ordinary edits.
        // A COD method whose provider was disabled later still takes any other edit, and switching COD off always works.
        if (checksCodAdmission(body)) {
          await this.requireCodMethod(state, tx);
        }
        const row = await this.methods.update(id, changes, tx);
        if (row === undefined) {
          throw notFound("Shipping method");
        }
        return toShippingMethodResponse(row);
      });
    } catch (error) {
      throw translatePostgresError(error);
    }
  }

  async delete(id: string): Promise<void> {
    await withTransaction(this.database, async (tx) => {
      const current = await this.methods.lockById(id, "update", tx);
      if (current === undefined) {
        throw notFound("Shipping method");
      }
      // The row is locked: an order that places this method right now waits for this transaction, so "used" cannot change
      // between this probe and the delete. A used method stays (the snapshot keeps the order safe either way): deactivate it.
      if (await this.methods.isUsedByOrder(id, tx)) {
        throw ruleViolation(
          "An order used this shipping method. Deactivate it instead of deleting it.",
          "method_in_use",
        );
      }
      await this.methods.delete(id, tx);
    });
  }

  /** The merged state of a patch, validated; the changes are only the fields the patch names. */
  private async planUpdate(
    current: ShippingMethodRow,
    body: UpdateShippingMethodBody,
    executor: DbExecutor,
  ): Promise<{ changes: ShippingMethodChanges; errors: FieldError[]; state: MethodState }> {
    const state: MethodState = {
      kind: body.kind ?? (current.kind as ShippingMethodKind),
      providerCode: body.providerCode === undefined ? current.providerCode : body.providerCode,
      providerService:
        body.providerService === undefined ? current.providerService : body.providerService,
      codEnabled: body.codEnabled ?? current.codEnabled,
      codMode: body.codMode ?? current.codMode,
    };
    // A stale row may be deactivated or have COD turned off, but cannot be reactivated or kept selling COD.
    if (body.isActive !== false || checksCodAdmission(body)) {
      this.requireLiveCodCarrier(state);
    }
    const errors = [
      ...this.textErrors(body),
      ...stateErrors(state),
      // The enabled-provider check runs when the patch changes what the method points at, or switches the method on.
      // Anything else (a title, a price, switching it off) must still work after a provider was disabled.
      ...(touchesProvider(body) ||
      body.isActive === true ||
      (state.codEnabled && state.codMode === "manual" && checksCodAdmission(body))
        ? await this.providerErrors(state, executor)
        : []),
    ];
    const changes: ShippingMethodChanges = {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.description === undefined ? {} : { description: emptyToNull(body.description) }),
      ...(body.kind === undefined ? {} : { kind: body.kind }),
      ...(body.providerCode === undefined ? {} : { providerCode: body.providerCode }),
      ...(body.providerService === undefined ? {} : { providerService: body.providerService }),
      ...(body.countryCodes === undefined ? {} : { countryCodes: body.countryCodes }),
      ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
      ...(body.position === undefined ? {} : { position: body.position }),
      ...(body.codEnabled === undefined ? {} : { codEnabled: body.codEnabled }),
      ...(body.codMode === undefined ? {} : { codMode: body.codMode }),
    };
    if (body.pricing !== undefined) {
      const pricing = this.validPricing(body.pricing, errors);
      if (pricing !== undefined) {
        // New amounts are entered in the shop currency, so the method follows it.
        changes.pricing = pricing;
        changes.currency = this.pricing.shopCurrency;
      }
    }
    return { changes, errors, state };
  }

  /**
   * Both modes need a delivery provider. Only carrier mode needs the carrier to collect through its API. Refusals:
   * store pickup (`store_pickup`, no carrier hands anything over), no provider, a provider that is not enabled or does not
   * declare `cashOnDelivery` (`carrier_no_cod`), or one that does not collect in the shop currency (`currency_not_supported`).
   * Read from memory, no carrier call. The database CHECK `shipping_method_cod_enabled_check` backs the first two.
   */
  private async requireCodMethod(state: MethodState, executor?: DbExecutor): Promise<void> {
    if (!state.codEnabled) {
      return;
    }
    if (state.kind === "store_pickup") {
      throw ruleViolation("Store pickup cannot be paid on delivery.", "store_pickup");
    }
    if (state.codMode === "manual") {
      if (state.providerCode === null) {
        throw ruleViolation("Manual cash on delivery needs a shipping provider.", "carrier_no_cod");
      }
      return;
    }
    const provider =
      state.providerCode === null
        ? undefined
        : await this.providers.get(state.providerCode, executor);
    const capability = this.codCarrier.capability(provider);
    if (capability === undefined) {
      throw carrierNoCod();
    }
    if (!capability.currencies.includes(this.pricing.shopCurrency)) {
      throw ruleViolation(
        "This method's carrier does not collect cash on delivery in the shop currency.",
        "currency_not_supported",
      );
    }
  }

  /** Locale rules depend on configuration, so they run here with the core i18n validation. */
  private textErrors(body: { title?: unknown; description?: unknown }): FieldError[] {
    const errors: FieldError[] = [];
    if (body.title !== undefined) {
      errors.push(
        ...i18nFieldErrors("title", body.title, this.locale, {
          required: true,
          maxLength: TEXT_LIMITS.name,
        }),
      );
    }
    if (body.description !== undefined && body.description !== null) {
      errors.push(
        ...i18nFieldErrors("description", body.description, this.locale, {
          required: false,
          maxLength: TEXT_LIMITS.description,
        }),
      );
    }
    return errors;
  }

  /** Core's pricing rules; its reasons become `errors[].code` at `pricing.<field>`. */
  private validPricing(value: unknown, errors: FieldError[]): ShippingPricing | undefined {
    const result = validateShippingPricing(value);
    if (result.ok) {
      return result.pricing;
    }
    for (const error of result.errors) {
      errors.push({
        path: error.field === "" ? "pricing" : `pricing.${error.field}`,
        code: error.reason,
      });
    }
    return undefined;
  }

  /** The provider a method names must be one the shop runs (`SHIPPING_PROVIDERS_ENABLED`), and a pickup point needs one that lists points. */
  private async providerErrors(state: MethodState, executor?: DbExecutor): Promise<FieldError[]> {
    if (state.providerCode === null) {
      return [];
    }
    const provider = await this.providers.get(state.providerCode, executor);
    if (provider === undefined) {
      return [{ path: "providerCode", code: "provider_not_enabled" }];
    }
    if (state.kind === "pickup_point" && !provider.capabilities.pickupPoints) {
      return [{ path: "kind", code: "provider_lacks_pickup_points" }];
    }
    return [];
  }
  /** Stub-only collection is refused even when the carrier is not loaded for freight. */
  private requireLiveCodCarrier(state: MethodState): void {
    if (
      state.codEnabled &&
      state.codMode === "carrier" &&
      this.codCarrier.isStubOnly(state.providerCode)
    ) {
      throw carrierNoCod();
    }
  }
}

function carrierNoCod() {
  return ruleViolation(
    "This method's carrier does not collect cash on delivery.",
    "carrier_no_cod",
  );
}

function checksCodAdmission(body: UpdateShippingMethodBody): boolean {
  return (
    body.codEnabled === true ||
    body.codMode !== undefined ||
    body.isActive === true ||
    touchesProvider(body)
  );
}

/** Whether a patch changes what the method points at (its kind, provider or service). */
function touchesProvider(body: UpdateShippingMethodBody): boolean {
  return (
    body.kind !== undefined || body.providerCode !== undefined || body.providerService !== undefined
  );
}

/** The combinations the database refuses (CHECK constraints), reported as field errors before the insert. */
function stateErrors(state: MethodState): FieldError[] {
  const errors: FieldError[] = [];
  if (state.kind === "pickup_point" && state.providerCode === null) {
    errors.push({ path: "providerCode", code: "provider_required" });
  }
  if (state.providerService !== null && state.providerCode === null) {
    errors.push({ path: "providerService", code: "provider_required" });
  }
  return errors;
}
