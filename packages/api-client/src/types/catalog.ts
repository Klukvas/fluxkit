import type { Availability } from "./common.js";
import type { CartLineImage } from "./cart.js";

// ----------------------------------------------------------------- catalog

export interface CategoryNode {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  children: CategoryNode[];
}

export interface CategoryList {
  items: CategoryNode[];
}

// ----------------------------------------------------------------- home banners (ADR 0046)

export type HomeBannerLayout = "card" | "image";
export type HomeBannerTone = "surface" | "accent";

/** A live home banner as `GET /store/banners` returns it: public fields only, texts and picture for the asked locale. */
export interface HomeBanner {
  id: string;
  layout: HomeBannerLayout;
  /** `null` for the `image` layout. */
  title: string | null;
  text: string | null;
  /** A storefront path without the locale prefix, or an `https://` address; re-check it before rendering. */
  href: string;
  tone: HomeBannerTone;
  image: {
    url: string;
    width: number;
    height: number;
    /** `null` = a decorative picture (only for the `card` layout). */
    alt: string | null;
  };
}

/** 0 to 3 banners, in order. */
export interface HomeBannerList {
  items: HomeBanner[];
}

export interface StoreConfig {
  currency: string;
  currencyExponent: number;
  pricesIncludeTax: boolean;
  defaultLocale: string;
  locales: string[];
  /** False when no email provider is configured (`EMAIL_PROVIDER=none`): hide "forgot password" and verification prompts. */
  emailDelivery: boolean;
  /** False when no payment provider is enabled (`PAYMENT_PROVIDERS_ENABLED` empty): orders are paid by hand, show no pay button. */
  onlinePayment: boolean;
  /** False with `SEARCH_ENABLED=false`: the search routes answer 404; show no search box or facets, use the product list. */
  search: boolean;
  /** The optional features enabled on the API (`FEATURES_ENABLED`), sorted; show a feature's pages and links only when listed (ADR 0049). */
  features: string[];
}

export interface PriceRange {
  from: number;
  to: number;
  currency: string;
}

export interface BrandRef {
  slug: string;
  name: string;
}

export interface ProductSummary {
  /** Always returned by current APIs; optional for consumers of older summary payloads. */
  listingKey?: string;
  listingOption?: {
    optionCode: string;
    valueCode: string;
    optionName: string;
    valueName: string;
  } | null;
  id: string;
  slug: string;
  title: string;
  brand: BrandRef | null;
  image: CartLineImage | null;
  publishedAt: string;
  price: PriceRange;
  availability: Availability;
  /**
   * The product's only sellable variant, to add to the cart from a list; `null` when it has several (choose on the product
   * page). Set whatever its availability: an out-of-stock variant keeps its id here.
   */
  defaultVariantId: string | null;
}

/** The public sort names of `GET /store/search` (ADR 0034). */
export type SearchSort = "relevance" | "newest" | "price_asc" | "price_desc";

export interface SearchFacetValue {
  /** The value as it goes into `f` (`<key>:<code>`). */
  code: string;
  /** Null for `true`/`false` values: the storefront words them. */
  label: string | null;
  /** Products with the value; null for variant-level facets (values without counts). */
  count: number | null;
  selected: boolean;
}

export interface SearchFacet {
  /** `brand`, `category`, `inStock`, `opt.<code>` or `attr.<code>`. */
  key: string;
  kind: "slug" | "uuid" | "code" | "boolean" | "range";
  level: "product" | "variant";
  /** Option or attribute name; null for brand, category and inStock. */
  label: string | null;
  counted: boolean;
  values: SearchFacetValue[];
  /** Smallest and largest value of a number attribute; null otherwise. */
  range: { min: number; max: number } | null;
}

/** The variants of a search item that fit the variant-level selection (`inStock`, `price`, options, variant attributes). */
export interface SearchMatch {
  /** The representative matching variant: best availability, then lowest price, then the product's variant order. */
  variantId: string;
  variantCount: number;
  /** Lowest and highest price of the matching variants. */
  price: PriceRange;
  /** The best availability among the matching variants. */
  availability: Availability;
  /** The representative's option values as codes, sorted by option code (`?opt.<optionCode>=<valueCode>`). */
  optionValues: { optionCode: string; valueCode: string }[];
}

export interface SearchItem extends ProductSummary {
  /**
   * Only with a variant-level selection: the matching variants (facets and price, not the words), from current data;
   * `null` when none fits any more (the index is catching up). Absent without such a selection.
   */
  match?: SearchMatch | null;
}

/** `GET /store/search`. Items are hydrated from the database, so prices and availability are current. */
export interface SearchResult {
  items: SearchItem[];
  total: number;
  page: number;
  pageCount: number;
  limit: number;
  sort: SearchSort;
  /** The complete words matched nothing: the items match the last word as a prefix or only some words (show them as partial matches). */
  relaxed: boolean;
  query: { normalized: string };
  facets: SearchFacet[];
  price: { min: number; max: number } | null;
}

export interface SearchSuggestions {
  items: { slug: string; title: string }[];
}

export interface ProductList {
  items: ProductSummary[];
  total: number;
  limit: number;
  offset: number;
}

export type AttributeValue =
  | string
  | boolean
  | { value: number; unit: string | null }
  | { code: string; label: string }
  | { code: string; label: string }[];

export interface AttributeDefinition {
  code: string;
  name: string;
  inputType: "text" | "number" | "boolean" | "select" | "multiselect" | "date";
  isLocalized: boolean;
  unit: string | null;
  isFilterable: boolean;
  isComparable: boolean;
  isSortable: boolean;
  options: { code: string; label: string }[];
}

export interface ProductOptionValue {
  id: string;
  code: string;
  name: string;
}

export interface ProductOption {
  id: string;
  code: string;
  name: string;
  values: ProductOptionValue[];
}

export interface ProductVariant {
  id: string;
  sku: string;
  optionValues: { optionCode: string; valueCode: string }[];
  attributes: Record<string, AttributeValue>;
  price: { amount: number; currency: string; compareAtAmount: number | null };
  availability: Availability;
  /** Most units of this variant one order may hold (ADR 0072); `null` without an own limit (999 per line still applies). */
  maxOrderQuantity: number | null;
  /**
   * Units that can be ordered now when stock is low or gone (the default location's count, capped by
   * `maxOrderQuantity`; the cart's `maxQuantity` rule); `null` with more stock than the low-stock threshold, untracked or
   * backordered. A hint: the checkout stays the judge (additive 2026-12-09).
   */
  orderableQuantity: number | null;
}

export interface ProductMedia {
  url: string;
  alt: string | null;
  optionValueId: string | null;
}

export interface ProductDetail {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  brand: BrandRef | null;
  publishedAt: string;
  categories: { id: string; slug: string; name: string }[];
  attributes: Record<string, AttributeValue>;
  attributeDefinitions: AttributeDefinition[];
  options: ProductOption[];
  variants: ProductVariant[];
  price: PriceRange;
  availability: Availability;
  media: ProductMedia[];
  /**
   * The product type's guide page: a storefront shop-page slug, or `null`. The API does not know the storefront's pages; the
   * storefront links it only when it has that page enabled.
   */
  optionGuidePage: string | null;
}
