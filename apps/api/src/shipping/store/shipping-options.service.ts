import { Inject, Injectable } from "@nestjs/common";
import {
  createMoney,
  isShippingMethodOffered,
  resolveTextWithFallback,
  SHIPPING_METHOD_KINDS,
  subtractMoney,
  type Money,
  type PickupPoint,
  type ShippingProviderPort,
  type ShippingMethodKind,
  type ShippingQuote,
  type ShippingQuoteInput,
  type StoreLocale,
} from "@fluxkit/core";
import { z } from "zod";
import type { CartDiscountState } from "../../cart/cart-discount.js";
import { CartService, type CartOwner } from "../../cart/cart.service.js";
import { StoreService } from "../../catalog/store/store.service.js";
import { PRICING_CONFIG, type PricingConfig } from "../../common/pricing-config.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { DiscountEvaluator } from "../../pricing/discount-evaluator.js";
import {
  quoteForCart,
  waiverCheck,
  zeroOf,
  type ShippingOptionDiscount,
  type WaiverAllowed,
} from "./shipping-discount.js";
import { ShippingDirectoryService } from "./shipping-directory.service.js";
import { SHIPPING_STORE_LIMITS } from "./shipping-store-limits.js";
import type {
  ShippingChanged,
  ShippingOption,
  ShippingOptionsQuery,
  ShippingOptionsResponse,
} from "./shipping-store.schemas.js";
import {
  ShippingStoreRepository,
  type StoreShippingMethodRow,
} from "./shipping-store.repository.js";

const textMap = z.record(z.string(), z.string());

function text(value: unknown, locale: StoreLocale): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  // Written by the admin API after the locale rules: a stored value that does not parse is damaged data (loud).
  return resolveTextWithFallback(textMap.parse(value), locale.locale, locale.defaultLocale) ?? null;
}

export function methodKind(row: StoreShippingMethodRow): ShippingMethodKind {
  if (!SHIPPING_METHOD_KINDS.includes(row.kind as ShippingMethodKind)) {
    throw new RangeError(`Shipping method ${row.code} has an unknown kind`);
  }
  return row.kind as ShippingMethodKind;
}

/** The additive discount fields of an available option (no discount: zero savings, `payablePrice` = `price`). */
function optionDiscountFields(price: Money, discount: ShippingOptionDiscount | null) {
  const waived = discount?.shippingDiscount ?? zeroOf(price.currency);
  const payable = subtractMoney(price, waived);
  if (!payable.ok || payable.money.amount < 0) {
    throw new RangeError("A shipping waiver exceeds the shipping price");
  }
  return {
    discountAmount: { ...waived },
    payablePrice: { ...payable.money },
    discountTotal: { ...(discount?.discountTotal ?? zeroOf(price.currency)) },
    discountStatus: discount?.status ?? null,
  };
}

/**
 * The method as the storefront sees it, with what core decided for this cart. One builder for options and
 * `shipping_changed`. `discount`: the cart's discount on this method (`null`: none; the quote's `total` then is the
 * code-free one).
 */
export function toShippingOption(
  row: StoreShippingMethodRow,
  quote: ShippingQuote,
  locale: StoreLocale,
  estimate: Money | null,
  discount: ShippingOptionDiscount | null = null,
): ShippingOption {
  const base = {
    methodCode: row.code,
    kind: methodKind(row),
    title: text(row.title, locale) ?? row.code,
    description: text(row.description, locale),
    providerCode: row.providerCode,
    countryCodes: [...row.countryCodes],
  };
  return quote.available
    ? {
        ...base,
        available: true,
        price: { ...quote.price },
        payer: quote.payer,
        total: { ...quote.total },
        estimate: estimate === null ? null : { ...estimate },
        ...optionDiscountFields(quote.price, discount),
      }
    : {
        ...base,
        available: false,
        reason: quote.reason,
        price: null,
        payer: null,
        total: null,
        estimate: null,
        discountAmount: null,
        payablePrice: null,
        discountTotal: null,
        discountStatus: null,
      };
}

/** What every option of one options request shares. */
interface OptionContext {
  readonly query: ShippingOptionsQuery;
  readonly locale: StoreLocale;
  readonly subtotal: Money;
  readonly providers: ReadonlyMap<string, ShippingProviderPort>;
  readonly points: ReadonlyMap<string, PickupPoint>;
  readonly discount: CartDiscountState;
  readonly waiverAllowed: WaiverAllowed;
}

/**
 * The methods the shop offers (core `isShippingMethodOffered`): active, in the shop currency, and a `pickup_point` only with
 * its provider loaded. ONE filter for the options list and the checkout's "a method is required" switch (review M-1), so a
 * method no shopper can use is neither listed nor required.
 */
export function offeredMethods(
  rows: readonly StoreShippingMethodRow[],
  shopCurrency: PricingConfig["shopCurrency"],
  isProviderLoaded: (code: string) => boolean,
): StoreShippingMethodRow[] {
  return rows.filter((row) =>
    isShippingMethodOffered({
      method: { kind: methodKind(row), isActive: row.isActive, currency: row.currency },
      providerEnabled: row.providerCode === null || isProviderLoaded(row.providerCode),
      shopCurrency,
    }),
  );
}

/** The `shipping` member of `shipping_changed` for a method that is gone, inactive or in another currency. */
export function notOffered(
  methodCode: string,
  reason: "inactive" | "currency_not_offered",
): ShippingChanged {
  return { methodCode, available: false, reason };
}

/**
 * `GET /store/shipping/options` (ADR 0029 decision 5): the active methods for the caller's cart, each quoted by core
 * (`quoteShippingMethod`, the function the checkout uses), so `total` is exactly what the checkout will compute and the
 * storefront never adds money. Reads the cart like `GET /store/cart` (never creates one). The carrier is asked only for
 * the informational estimate and a pickup point's country, outside any transaction; any failure there leaves `estimate`
 * `null` and never fails the answer.
 */
@Injectable()
export class ShippingOptionsService {
  constructor(
    @Inject(ShippingStoreRepository) private readonly repository: ShippingStoreRepository,
    @Inject(ShippingDirectoryService) private readonly directory: ShippingDirectoryService,
    @Inject(CartService) private readonly carts: CartService,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(PRICING_CONFIG) private readonly pricing: PricingConfig,
    @Inject(DiscountEvaluator) private readonly discounts: DiscountEvaluator,
    @Inject(DRIZZLE) private readonly db: Database,
  ) {}

  async options(owner: CartOwner, query: ShippingOptionsQuery): Promise<ShippingOptionsResponse> {
    const locale = this.store.resolveLocale(query.locale);
    const { cart, discount } = await this.carts.read(owner, query.locale);
    const subtotal = this.money(cart.subtotal);
    if (cart.lines.length === 0 || !cart.requiresShipping) {
      return { subtotal, options: [] };
    }
    // A method in another currency than the shop's (ADR 0029 decision 3) or a pickup point method of a provider that is
    // not loaded is never offered: not even as unavailable (review M-1; the checkout's switch uses the same filter).
    const providers = await this.directory.providers();
    const methods = offeredMethods(
      await this.repository.listActive(SHIPPING_STORE_LIMITS.maxMethods),
      this.pricing.shopCurrency,
      (code) => providers.has(code),
    );
    const points = await this.pointsOf(methods, query.pickupPointRef, providers);
    const waiverAllowed = waiverCheck(this.discounts, this.db, discount);
    const options = await Promise.all(
      methods.map((row) =>
        this.optionOf(row, { query, locale, subtotal, providers, points, discount, waiverAllowed }),
      ),
    );
    return { subtotal, options };
  }

  /** One method quoted for the cart (with its discount) plus the carrier's estimate when the shopper named a place. */
  private async optionOf(
    row: StoreShippingMethodRow,
    context: OptionContext,
  ): Promise<ShippingOption> {
    const { query, subtotal, discount } = context;
    const provider =
      row.providerCode === null ? undefined : context.providers.get(row.providerCode);
    const point = row.providerCode === null ? undefined : context.points.get(row.providerCode);
    const kind = methodKind(row);
    const input: ShippingQuoteInput = {
      method: {
        kind,
        isActive: row.isActive,
        currency: row.currency,
        countryCodes: row.countryCodes,
        providerCode: row.providerCode,
        pricing: row.pricing,
      },
      providerEnabled: row.providerCode === null || provider !== undefined,
      shopCurrency: this.pricing.shopCurrency,
      countryCode: kind === "pickup_point" ? (point?.countryCode ?? query.country) : query.country,
      subtotal,
    };
    const { quote, discount: optionDiscount } = await quoteForCart(
      input,
      discount,
      context.waiverAllowed,
    );
    let estimate: Money | null = null;
    if (quote.available && provider !== undefined && kind !== "store_pickup") {
      const usePoint = kind === "pickup_point" && point !== undefined;
      const cityRef = usePoint ? point.cityRef : query.cityRef;
      if (cityRef !== undefined) {
        estimate = await this.directory.estimate(provider, {
          providerCode: provider.code,
          methodCode: row.code,
          service: row.providerService,
          cityRef,
          pickupPointRef: usePoint ? point.ref : null,
          subtotal,
        });
      }
    }
    return toShippingOption(row, quote, context.locale, estimate, optionDiscount);
  }

  /** The pickup point of `pickupPointRef` per provider of the shop's pickup-point methods (unknown or unreachable: none). */
  private async pointsOf(
    methods: readonly StoreShippingMethodRow[],
    ref: string | undefined,
    providers: ReadonlyMap<string, ShippingProviderPort>,
  ): Promise<Map<string, PickupPoint>> {
    const found = new Map<string, PickupPoint>();
    if (ref === undefined) {
      return found;
    }
    const codes = new Set(
      methods
        .filter((row) => row.kind === "pickup_point" && row.providerCode !== null)
        .map((row) => row.providerCode as string),
    );
    await Promise.all(
      [...codes].map(async (code) => {
        const provider = providers.get(code);
        if (provider === undefined) {
          return;
        }
        const resolved = await this.directory.resolvePickupPoint(provider, ref);
        if (resolved.status === "found") {
          found.set(code, resolved.point);
        }
      }),
    );
    return found;
  }

  private money(value: { amount: number; currency: string }): Money {
    const money = createMoney(value.amount, value.currency);
    if (!money.ok) {
      throw new RangeError(`The cart subtotal is not valid money: ${money.reason}`);
    }
    return money.money;
  }
}
