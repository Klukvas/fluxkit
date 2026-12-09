// Admin API shapes of products and variants. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminProduct,
  AdminProductList,
  AdminProductSummary,
  AdminVariant,
  AdminVariantList,
  GenerateVariantsResult,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { json, localized, paginated, productStatus } from "./common.js";

export const productSummary: Shape<AdminProductSummary> = {
  object: {
    id: "string",
    productTypeId: "string",
    brandId: { nullable: "string" },
    slug: "string",
    title: localized,
    description: { nullable: localized },
    status: productStatus,
    attributes: json,
    publishedAt: { nullable: "string" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const productList: Shape<AdminProductList> = paginated(productSummary);
export const variant: Shape<AdminVariant> = {
  object: {
    id: "string",
    sku: "string",
    barcode: { nullable: "string" },
    title: { nullable: localized },
    optionSignature: "string",
    isDefault: "boolean",
    isActive: "boolean",
    trackInventory: "boolean",
    allowBackorder: "boolean",
    maxOrderQuantity: { nullable: "integer" },
    attributes: json,
    position: "integer",
    optionValues: {
      array: {
        object: {
          optionId: "string",
          optionCode: "string",
          optionValueId: "string",
          valueCode: "string",
        },
      },
    },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const variantList: Shape<AdminVariantList> = paginated(variant);
export const generateResult: Shape<GenerateVariantsResult> = {
  object: { created: "integer", skipped: "integer", variants: { array: variant } },
};
export const product: Shape<AdminProduct> = {
  object: {
    ...productSummary.object,
    categories: {
      array: { object: { categoryId: "string", isPrimary: "boolean", position: "integer" } },
    },
    media: {
      array: {
        object: {
          id: "string",
          url: "string",
          alt: { nullable: localized },
          position: "integer",
          optionId: { nullable: "string" },
          optionValueId: { nullable: "string" },
          createdAt: "string",
          updatedAt: "string",
        },
      },
    },
    variants: { array: variant },
    options: {
      array: {
        object: {
          optionId: "string",
          optionCode: "string",
          position: "integer",
          values: {
            array: {
              object: { optionValueId: "string", valueCode: "string", position: "integer" },
            },
          },
        },
      },
    },
  },
};
