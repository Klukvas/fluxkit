// Admin API shapes of attributes. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminAttribute,
  AdminAttributeList,
  AdminAttributeOption,
  AdminAttributeWithOptions,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { inputType, json, localized, paginated } from "./common.js";

export const attribute: Shape<AdminAttribute> = {
  object: {
    id: "string",
    code: "string",
    name: localized,
    description: { nullable: localized },
    inputType,
    isLocalized: "boolean",
    unit: { nullable: "string" },
    validation: json,
    isFilterable: "boolean",
    isSearchable: "boolean",
    isVisibleOnStorefront: "boolean",
    isComparable: "boolean",
    isSortable: "boolean",
    isInternal: "boolean",
    createdAt: "string",
    updatedAt: "string",
  },
};
export const attributeOption: Shape<AdminAttributeOption> = {
  object: {
    id: "string",
    attributeId: "string",
    code: "string",
    label: localized,
    position: "integer",
    createdAt: "string",
    updatedAt: "string",
  },
};
export const attributeWithOptions: Shape<AdminAttributeWithOptions> = {
  object: { ...attribute.object, options: { array: attributeOption } },
};
export const attributeList: Shape<AdminAttributeList> = paginated(attribute);
