// Admin API shapes of product types. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminProductType,
  AdminProductTypeAttributeAssignment,
  AdminProductTypeDetail,
  AdminProductTypeList,
  AdminProductTypeOptionAssignment,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { attributeWithOptions } from "./attributes.js";
import { localized, paginated } from "./common.js";

export const level = { enum: ["product", "variant"] } as const;
export const productType: Shape<AdminProductType> = {
  object: {
    id: "string",
    code: "string",
    name: localized,
    requiresShipping: "boolean",
    optionGuidePage: { nullable: "string" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const productTypeList: Shape<AdminProductTypeList> = paginated(productType);
export const typeAttributeAssignment: Shape<AdminProductTypeAttributeAssignment> = {
  object: {
    productTypeId: "string",
    attributeId: "string",
    attributeCode: "string",
    level,
    isRequired: "boolean",
    position: "integer",
    createdAt: "string",
  },
};
export const typeOptionAssignment: Shape<AdminProductTypeOptionAssignment> = {
  object: {
    splitsListing: "boolean",
    productTypeId: "string",
    optionId: "string",
    optionCode: "string",
    position: "integer",
    createdAt: "string",
  },
};
export const productTypeDetail: Shape<AdminProductTypeDetail> = {
  object: {
    ...productType.object,
    attributes: {
      array: { object: { ...typeAttributeAssignment.object, attribute: attributeWithOptions } },
    },
    options: { array: typeOptionAssignment },
  },
};
