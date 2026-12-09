import { Inject, Injectable } from "@nestjs/common";
import { exponentOf, type StoreLocale } from "@fluxkit/core";
import { LOCALE_CONFIG, type LocaleConfig } from "../../common/locale.js";
import { PRICING_CONFIG, type PricingConfig } from "../../common/pricing-config.js";
import { SEARCH_PORT, type SearchPort } from "../../common/search-port.js";
import { ENABLED_FEATURES, type EnabledFeatures } from "../../features/enabled-features.js";
import { EmailProviderRegistry, type EmailProviderSource } from "../../email/registry/index.js";
import { PaymentProviders } from "../../payments/registry/payment-providers.js";
import { toPage, type Page } from "../../common/pagination.js";
import { notFound, validationFailed } from "../../common/problem.js";
import {
  flattenCategories,
  subtreeIds,
  visibleCategoryTree,
  type VisibleCategory,
} from "./store-categories.js";
import {
  priceVariants,
  summarizeProduct,
  type StoreProductPricing,
  type StoreVariantPricing,
} from "./store-pricing.js";
import {
  optionalText,
  catalogText,
  serializeAttributeDefinitions,
  serializeAttributes,
} from "./store.serializer.js";
import {
  StoreRepository,
  type ProductDetailRow,
  type ProductListRow,
  type ProductMediaRow,
  type SellableVariantRow,
} from "./store.repository.js";
import type {
  StoreCategoryNode,
  StoreConfig,
  StoreProductDetail,
  StoreProductListItem,
  StoreProductsQuery,
} from "./store.schemas.js";
import { summarizeListingGroups } from "./store-listing.js";
import type { ListingReference } from "./store-listing.repository.js";
import { isStoreSlug } from "./store.schemas.js";

/** A product row of an active product always has `published_at` (CHECK `product_published_at_check`). */
function publishedAtOf(row: { publishedAt: Date | null; slug: string }): string {
  if (row.publishedAt === null) {
    throw new Error(
      `Active product "${row.slug}" has no published_at, which the database forbids.`,
    );
  }
  return row.publishedAt.toISOString();
}

/** The `price` and `availability` fields of one sellable variant; the caller only passes ids `priceVariants` kept. */
function pricingOf(priced: ReadonlyMap<string, StoreVariantPricing>, variantId: string) {
  const entry = priced.get(variantId);
  if (entry === undefined) {
    throw new Error(`Variant ${variantId} was listed as sellable but has no price.`);
  }
  return {
    price: {
      amount: entry.price.amount,
      currency: entry.price.currency,
      compareAtAmount: entry.price.compareAtAmount,
    },
    availability: entry.availability,
  };
}

/**
 * `defaultVariantId` of a list item: the only sellable variant, which a list can add to the cart as it is; `null` with
 * several, where the shopper has to choose. Never decided by availability: the storefront judges whether it can be bought.
 */
export function defaultVariantIdOf(sellableIds: readonly string[]): string | null {
  return sellableIds.length === 1 ? (sellableIds[0] ?? null) : null;
}

/** The list image: the first gallery image (no option pair), else the first image of any kind. */
export function pickListImage(media: readonly ProductMediaRow[], locale: StoreLocale) {
  const chosen = media.find((entry) => entry.optionValueId === null) ?? media[0];
  return chosen === undefined ? null : { url: chosen.url, alt: optionalText(chosen.alt, locale) };
}

function toBrand(
  row: { brandSlug: string | null; brandName: ProductListRow["brandName"] },
  locale: StoreLocale,
) {
  if (row.brandSlug === null || row.brandName === null) {
    return null;
  }
  const name = catalogText(row.brandName, locale, `Brand "${row.brandSlug}"`);
  return name === undefined ? null : { slug: row.brandSlug, name };
}

/** Public catalog reads. Rules of the store contract live here and in the serializer; the repository only queries. */
@Injectable()
export class StoreService {
  constructor(
    private readonly store: StoreRepository,
    @Inject(LOCALE_CONFIG) private readonly config: LocaleConfig,
    @Inject(PRICING_CONFIG) private readonly pricing: PricingConfig,
    @Inject(EmailProviderRegistry) private readonly email: EmailProviderSource,
    @Inject(PaymentProviders) private readonly payments: PaymentProviders,
    @Inject(SEARCH_PORT) private readonly search: SearchPort,
    @Inject(ENABLED_FEATURES) private readonly features: EnabledFeatures,
  ) {}

  /** What the storefront needs to format money and pick a language; nothing else (no thresholds, no internals). */
  async getConfig(): Promise<StoreConfig> {
    await this.email.prepare?.();
    return {
      currency: this.pricing.shopCurrency,
      currencyExponent: exponentOf(this.pricing.shopCurrency),
      pricesIncludeTax: this.pricing.pricesIncludeTax,
      defaultLocale: this.config.defaultLocale,
      locales: [...this.config.locales],
      emailDelivery: this.email.deliveryEnabled(),
      onlinePayment: await this.payments.onlineEnabled(),
      search: this.search.enabled,
      features: [...this.features],
    };
  }

  /** `?locale=` must be configured; missing means the default locale. Fallback to the default is per field. */
  resolveLocale(requested: string | undefined): StoreLocale {
    const locale = requested ?? this.config.defaultLocale;
    if (!this.config.locales.includes(locale)) {
      throw validationFailed([
        {
          path: "locale",
          code: "invalid_value",
          message: `Must be one of: ${this.config.locales.join(", ")}.`,
        },
      ]);
    }
    return { locale, defaultLocale: this.config.defaultLocale };
  }

  /** An unnamed category hides its entire subtree, just like an inactive ancestor. */
  private categoryTree(
    rows: Awaited<ReturnType<StoreRepository["listActiveCategories"]>>,
    locale: StoreLocale,
  ): readonly VisibleCategory[] {
    return visibleCategoryTree(
      rows.filter((row) => catalogText(row.name, locale, `Category "${row.id}"`) !== undefined),
    );
  }

  async listCategories(
    requestedLocale: string | undefined,
  ): Promise<{ items: StoreCategoryNode[] }> {
    const locale = this.resolveLocale(requestedLocale);
    const tree = this.categoryTree(await this.store.listActiveCategories(), locale);
    const toNodes = (nodes: readonly VisibleCategory[]): StoreCategoryNode[] =>
      nodes.flatMap((node) => {
        const name = catalogText(node.row.name, locale, `Category "${node.row.id}"`);
        return name === undefined
          ? []
          : [
              {
                id: node.row.id,
                slug: node.row.slug,
                name,
                description: optionalText(node.row.description, locale),
                children: toNodes(node.children),
              },
            ];
      });
    return { items: toNodes(tree) };
  }

  async listProducts(query: StoreProductsQuery): Promise<Page<StoreProductListItem>> {
    const locale = this.resolveLocale(query.locale);
    let categoryIds: string[] | undefined;
    if (query.category !== undefined) {
      const tree = this.categoryTree(await this.store.listActiveCategories(), locale);
      categoryIds = subtreeIds(tree, query.category);
      if (categoryIds.length === 0) {
        // Unknown, inactive or hidden category: an empty list, not an error (and no product query).
        return toPage([], 0, query);
      }
    }
    const { rows, total, omittedProductIds } = await this.store.listProducts(
      { categoryIds, brandSlug: query.brand, shopCurrency: this.pricing.shopCurrency },
      query,
    );
    for (const id of omittedProductIds) {
      catalogText(undefined, locale, `Product "${id}"`);
    }
    return toPage(await this.toListItems(rows, locale, query.groupBy), total, query);
  }

  /** Current summaries: three batched reads per page, plus current option/assignment facts in listing mode. */
  private async toListItems(
    rows: readonly ProductListRow[],
    locale: StoreLocale,
    groupBy: "product" | "listing" = "product",
  ): Promise<StoreProductListItem[]> {
    const productIds = [...new Set(rows.map((row) => row.id))];
    // Reads are batched by product, so sibling cards never add database statements.
    const [media, variants, levels, listingFacts] = await Promise.all([
      this.store.listMediaForProducts(productIds),
      this.store.listSellableVariants(productIds, this.pricing.shopCurrency),
      this.store.listStockLevels(productIds),
      groupBy === "listing" ? this.store.listListingFacts(productIds) : Promise.resolve([]),
    ]);
    const pricedVariants = priceVariants(variants, levels, this.pricing);
    const items = rows.flatMap((row) => {
      const title = catalogText(row.title, locale, `Product "${row.id}"`);
      if (title === undefined) {
        return [];
      }
      const sellableIds = variants
        .filter((entry) => entry.productId === row.id && pricedVariants.has(entry.id))
        .map((entry) => entry.id);
      const summary = summarizeProduct(
        sellableIds.flatMap((id) => pricedVariants.get(id) ?? []),
        this.pricing.shopCurrency,
      );
      // The product lost its last sellable variant between the page query and this one: it is no longer for sale.
      if (summary === undefined) {
        return [];
      }
      const groups =
        groupBy === "listing"
          ? summarizeListingGroups(
              row.id,
              variants,
              pricedVariants,
              listingFacts,
              locale,
              this.pricing.shopCurrency,
            )
          : [
              {
                ...summary,
                listingKey: row.id,
                listingOption: null,
                optionValueId: null,
                variantIds: sellableIds,
              },
            ];
      return groups
        .filter((group) => row.listingKey === undefined || group.listingKey === row.listingKey)
        .map((group) => {
          const productMedia = media.filter((entry) => entry.productId === row.id);
          const valueImage =
            group.optionValueId === null
              ? undefined
              : productMedia.find((entry) => entry.optionValueId === group.optionValueId);
          const image =
            group.listingOption === null
              ? pickListImage(productMedia, locale)
              : pickListImage(
                  valueImage === undefined
                    ? productMedia.filter((entry) => entry.optionValueId === null)
                    : [valueImage],
                  locale,
                );
          return {
            id: row.id,
            slug: row.slug,
            title,
            brand: toBrand(row, locale),
            image,
            publishedAt: publishedAtOf(row),
            listingKey: group.listingKey,
            listingOption: group.listingOption,
            price: group.price,
            availability: group.availability,
            defaultVariantId: defaultVariantIdOf(group.variantIds),
          };
        });
    });
    return items;
  }

  /**
   * List items of the given products in the given order, for the search routes (ADR 0034 decision 10: items are hydrated
   * from Postgres). The same rules as `listProducts`: only active products with a sellable variant; `missing` holds the
   * ids that are not for sale any more (or never were).
   */
  async listItemsByIds(
    productIds: readonly string[],
    requestedLocale: string,
  ): Promise<{ items: StoreProductListItem[]; missing: string[] }> {
    const locale = this.resolveLocale(requestedLocale);
    if (productIds.length === 0) {
      return { items: [], missing: [] };
    }
    const { rows, omittedProductIds } = await this.store.listProductsByIds(
      productIds,
      this.pricing.shopCurrency,
    );
    for (const id of omittedProductIds) {
      catalogText(undefined, locale, `Product "${id}"`);
    }
    const items = await this.toListItems(rows, locale);
    const byId = new Map(items.map((item) => [item.id, item]));
    return {
      items: productIds.flatMap((id) => {
        const item = byId.get(id);
        return item === undefined ? [] : [item];
      }),
      missing: productIds.filter((id) => !byId.has(id)),
    };
  }

  /** Hydrate only engine-requested groups in hit order; obsolete keys never turn into another group. */
  async listItemsByListingReferences(
    references: readonly ListingReference[],
    requestedLocale: string,
  ): Promise<{ items: StoreProductListItem[]; missing: string[] }> {
    const locale = this.resolveLocale(requestedLocale);
    if (references.length === 0) return { items: [], missing: [] };
    const ids = [...new Set(references.map((reference) => reference.productId))];
    const { rows, omittedProductIds } = await this.store.listProductsByIds(
      ids,
      this.pricing.shopCurrency,
    );
    for (const id of omittedProductIds) {
      catalogText(undefined, locale, `Product "${id}"`);
    }
    const items = await this.toListItems(rows, locale, "listing");
    const byKey = new Map(items.map((item) => [item.listingKey, item]));
    const itemFor = (reference: ListingReference) => {
      const item = byKey.get(reference.listingKey);
      return item?.id === reference.productId ? item : undefined;
    };
    return {
      items: references.flatMap((reference) => itemFor(reference) ?? []),
      missing: [
        ...new Set(
          references
            .filter((reference) => itemFor(reference) === undefined)
            .map((reference) => reference.productId),
        ),
      ],
    };
  }

  async getProduct(slug: string, requestedLocale: string | undefined): Promise<StoreProductDetail> {
    const locale = this.resolveLocale(requestedLocale);
    if (!isStoreSlug(slug)) {
      // Not a possible slug (and NUL would be rejected by Postgres as a 500): no such product, no query.
      throw notFound("Product");
    }
    const row = await this.store.findActiveProductBySlug(slug, this.pricing.shopCurrency);
    if (row === undefined) {
      throw notFound("Product");
    }
    // Independent reads, a fixed number for any product size: nothing here runs per variant, option or image.
    const [
      assignments,
      activeCategories,
      categoryIds,
      options,
      optionValues,
      variants,
      variantOptionValues,
      media,
      levels,
    ] = await Promise.all([
      this.store.listTypeAttributes(row.productTypeId),
      this.store.listActiveCategories(),
      this.store.listCategoryIds(row.id),
      this.store.listProductOptions(row.id),
      this.store.listProductOptionValues(row.id),
      this.store.listSellableVariants([row.id], this.pricing.shopCurrency),
      this.store.listActiveVariantOptionValues(row.id),
      this.store.listMediaForProducts([row.id]),
      this.store.listStockLevels([row.id]),
    ]);
    // Validate every active variant before limiting the response to priced variants.
    for (const reference of variantOptionValues) {
      const choice = options.find((entry) => entry.id === reference.optionId);
      const value = optionValues.find((entry) => entry.id === reference.optionValueId);
      const name = catalogText(choice?.name, locale, `Option "${reference.optionId}"`);
      const label = catalogText(value?.label, locale, `Option value "${reference.optionValueId}"`);
      if (name === undefined || label === undefined) {
        throw notFound("Product");
      }
    }
    const pricedVariants = priceVariants(variants, levels, this.pricing);
    const sellable = variants.filter((entry) => pricedVariants.has(entry.id));
    const summary = summarizeProduct(
      sellable.flatMap((entry) => pricedVariants.get(entry.id) ?? []),
      this.pricing.shopCurrency,
    );
    if (summary === undefined) {
      // The last sellable variant went away after the product row was read: the product is not for sale any more.
      throw notFound("Product");
    }
    const sellableIds = new Set(sellable.map((entry) => entry.id));
    return this.toDetail(row, locale, {
      assignments,
      visibleCategories: flattenCategories(this.categoryTree(activeCategories, locale)),
      categoryIds,
      options,
      optionValues,
      variants: sellable,
      pricedVariants,
      summary,
      variantOptionValues: variantOptionValues.filter((entry) => sellableIds.has(entry.variantId)),
      media,
    });
  }

  private toDetail(
    row: ProductDetailRow,
    locale: StoreLocale,
    loaded: {
      assignments: Awaited<ReturnType<StoreRepository["listTypeAttributes"]>>;
      visibleCategories: Awaited<ReturnType<StoreRepository["listActiveCategories"]>>;
      categoryIds: string[];
      options: Awaited<ReturnType<StoreRepository["listProductOptions"]>>;
      optionValues: Awaited<ReturnType<StoreRepository["listProductOptionValues"]>>;
      variants: SellableVariantRow[];
      pricedVariants: Map<string, StoreVariantPricing>;
      summary: StoreProductPricing;
      variantOptionValues: Awaited<ReturnType<StoreRepository["listActiveVariantOptionValues"]>>;
      media: ProductMediaRow[];
    },
  ): StoreProductDetail {
    const title = catalogText(row.title, locale, `Product "${row.id}"`);
    if (title === undefined) {
      throw notFound("Product");
    }
    const visibleById = new Map(loaded.visibleCategories.map((entry) => [entry.id, entry]));
    const categories = loaded.categoryIds.flatMap((id) => {
      const entry = visibleById.get(id);
      if (entry === undefined) {
        return [];
      }
      const name = catalogText(entry.name, locale, `Category "${entry.id}"`);
      return name === undefined ? [] : [{ id: entry.id, slug: entry.slug, name }];
    });
    const optionPosition = new Map(
      loaded.options.map((entry, index) => [entry.id, index] as const),
    );
    // ADR 0007: only values some sellable variant (active and priced; the caller filtered) uses are offered, so no choice leads to nothing to buy.
    const sellableValueIds = new Set(
      loaded.variantOptionValues.map((value) => value.optionValueId),
    );
    const options = loaded.options.flatMap((entry) => {
      const name = catalogText(entry.name, locale, `Option "${entry.id}"`);
      const referencedValues = loaded.optionValues.filter(
        (value) => value.optionId === entry.id && sellableValueIds.has(value.id),
      );
      if (referencedValues.length === 0) {
        return [];
      }
      if (name === undefined) {
        throw notFound("Product");
      }
      const values = referencedValues.map((value) => {
        const valueName = catalogText(value.label, locale, `Option value "${value.id}"`);
        if (valueName === undefined) {
          throw notFound("Product");
        }
        return { id: value.id, code: value.code, name: valueName };
      });
      return [{ id: entry.id, code: entry.code, name, values }];
    });
    const offeredValueIds = new Set(
      options.flatMap((entry) => entry.values.map((value) => value.id)),
    );
    return {
      id: row.id,
      slug: row.slug,
      title,
      description: optionalText(row.description, locale),
      brand: toBrand(row, locale),
      publishedAt: publishedAtOf(row),
      categories,
      attributes: serializeAttributes(loaded.assignments, "product", row.attributes, locale),
      attributeDefinitions: serializeAttributeDefinitions(loaded.assignments, locale),
      options,
      price: loaded.summary.price,
      availability: loaded.summary.availability,
      variants: loaded.variants.map((entry) => ({
        id: entry.id,
        sku: entry.sku,
        optionValues: loaded.variantOptionValues
          .filter((value) => value.variantId === entry.id)
          .sort(
            (left, right) =>
              (optionPosition.get(left.optionId) ?? 0) - (optionPosition.get(right.optionId) ?? 0),
          )
          .map(({ optionCode, valueCode }) => ({ optionCode, valueCode })),
        attributes: serializeAttributes(loaded.assignments, "variant", entry.attributes, locale),
        ...pricingOf(loaded.pricedVariants, entry.id),
        maxOrderQuantity: entry.maxOrderQuantity,
        orderableQuantity: loaded.pricedVariants.get(entry.id)?.orderableQuantity ?? null,
      })),
      media: loaded.media
        .filter((entry) => entry.optionValueId === null || offeredValueIds.has(entry.optionValueId))
        .map((entry) => ({
          url: entry.url,
          alt: optionalText(entry.alt, locale),
          optionValueId: entry.optionValueId,
        })),
      optionGuidePage: row.optionGuidePage,
    };
  }
}
