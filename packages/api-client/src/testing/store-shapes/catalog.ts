// Store API shapes of the catalog: store config, products, search, categories and home banners. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  AttributeValue,
  CategoryList,
  HomeBannerList,
  ProductDetail,
  ProductList,
  SearchResult,
  SearchSuggestions,
  StoreConfig,
} from "../../types.js";
import type { Shape, ShapeNode } from "../shape.js";
import { availability, image } from "./common.js";

export const storeConfig: Shape<StoreConfig> = {
  object: {
    currency: "string",
    currencyExponent: "integer",
    pricesIncludeTax: "boolean",
    defaultLocale: "string",
    locales: { array: "string" },
    emailDelivery: "boolean",
    onlinePayment: "boolean",
    search: "boolean",
    features: { array: "string" },
  },
};

const priceRange = { object: { from: "integer", to: "integer", currency: "string" } } as const;
const brand = { nullable: { object: { slug: "string", name: "string" } } } as const;

// Current servers require these additive fields; the public client also accepts pre-upgrade summaries.
export type CurrentListingPage<
  T extends { items: readonly { listingKey?: string; listingOption?: unknown }[] },
> = Omit<T, "items"> & {
  items: (T["items"][number] &
    Required<Pick<T["items"][number], "listingKey" | "listingOption">>)[];
};
export const productList: Shape<CurrentListingPage<ProductList>> = {
  object: {
    items: {
      array: {
        object: {
          id: "string",
          slug: "string",
          title: "string",
          brand,
          image,
          publishedAt: "string",
          price: priceRange,
          availability,
          defaultVariantId: { nullable: "string" },
          listingKey: "string",
          listingOption: {
            nullable: {
              object: {
                optionCode: "string",
                valueCode: "string",
                optionName: "string",
                valueName: "string",
              },
            },
          },
        },
      },
    },
    total: "integer",
    limit: "integer",
    offset: "integer",
  },
};

export const searchResult: Shape<CurrentListingPage<SearchResult>> = {
  object: {
    items: {
      array: {
        object: {
          ...productList.object.items.array.object,
          match: {
            optional: {
              nullable: {
                object: {
                  variantId: "string",
                  variantCount: "integer",
                  price: priceRange,
                  availability,
                  optionValues: {
                    array: { object: { optionCode: "string", valueCode: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
    total: "integer",
    page: "integer",
    pageCount: "integer",
    limit: "integer",
    sort: { enum: ["relevance", "newest", "price_asc", "price_desc"] },
    relaxed: "boolean",
    query: { object: { normalized: "string" } },
    facets: {
      array: {
        object: {
          key: "string",
          kind: { enum: ["slug", "uuid", "code", "boolean", "range"] },
          level: { enum: ["product", "variant"] },
          label: { nullable: "string" },
          counted: "boolean",
          values: {
            array: {
              object: {
                code: "string",
                label: { nullable: "string" },
                count: { nullable: "integer" },
                selected: "boolean",
              },
            },
          },
          range: { nullable: { object: { min: "number", max: "number" } } },
        },
      },
    },
    price: { nullable: { object: { min: "integer", max: "integer" } } },
  },
};

export const searchSuggestions: Shape<SearchSuggestions> = {
  object: { items: { array: { object: { slug: "string", title: "string" } } } },
};

const labelledCode = { object: { code: "string", label: "string" } } as const;
const attributeValue: Shape<AttributeValue> = {
  oneOf: [
    "string",
    "boolean",
    { object: { value: "number", unit: { nullable: "string" } } },
    labelledCode,
    { array: labelledCode },
  ],
};

export const productDetail: Shape<ProductDetail> = {
  object: {
    id: "string",
    slug: "string",
    title: "string",
    description: { nullable: "string" },
    brand,
    publishedAt: "string",
    categories: { array: { object: { id: "string", slug: "string", name: "string" } } },
    attributes: { record: attributeValue },
    attributeDefinitions: {
      array: {
        object: {
          code: "string",
          name: "string",
          inputType: {
            enum: ["text", "number", "boolean", "select", "multiselect", "date"],
          },
          isLocalized: "boolean",
          unit: { nullable: "string" },
          isFilterable: "boolean",
          isComparable: "boolean",
          isSortable: "boolean",
          options: { array: labelledCode },
        },
      },
    },
    options: {
      array: {
        object: {
          id: "string",
          code: "string",
          name: "string",
          values: { array: { object: { id: "string", code: "string", name: "string" } } },
        },
      },
    },
    variants: {
      array: {
        object: {
          id: "string",
          sku: "string",
          optionValues: { array: { object: { optionCode: "string", valueCode: "string" } } },
          attributes: { record: attributeValue },
          price: {
            object: {
              amount: "integer",
              currency: "string",
              compareAtAmount: { nullable: "integer" },
            },
          },
          availability,
          maxOrderQuantity: { nullable: "integer" },
          orderableQuantity: { nullable: "integer" },
        },
      },
    },
    price: priceRange,
    availability,
    media: {
      array: {
        object: {
          url: "string",
          alt: { nullable: "string" },
          optionValueId: { nullable: "string" },
        },
      },
    },
    optionGuidePage: { nullable: "string" },
  },
};

/** The category tree is five levels deep in the document; the last level's `children` can only be empty (`{ not: {} }`). */
const categoryLevel = (depth: number): ShapeNode => {
  const base = {
    id: "string",
    slug: "string",
    name: "string",
    description: { nullable: "string" },
  } as const;
  return {
    object: { ...base, children: { array: depth === 0 ? "never" : categoryLevel(depth - 1) } },
  };
};
export const categoryList: Shape<CategoryList> = {
  object: { items: { array: categoryLevel(4) } },
} as Shape<CategoryList>;

export const homeBannerList: Shape<HomeBannerList> = {
  object: {
    items: {
      array: {
        object: {
          id: "string",
          layout: { enum: ["card", "image"] },
          title: { nullable: "string" },
          text: { nullable: "string" },
          href: "string",
          tone: { enum: ["surface", "accent"] },
          image: {
            object: {
              url: "string",
              width: "integer",
              height: "integer",
              alt: { nullable: "string" },
            },
          },
        },
      },
    },
  },
};
