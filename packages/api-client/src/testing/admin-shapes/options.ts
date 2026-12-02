// Admin API shapes of options. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminOption,
  AdminOptionList,
  AdminOptionValue,
  AdminOptionWithValues,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { localized, paginated } from "./common.js";

export const option: Shape<AdminOption> = {
  object: {
    id: "string",
    code: "string",
    name: localized,
    createdAt: "string",
    updatedAt: "string",
  },
};
export const optionValue: Shape<AdminOptionValue> = {
  object: {
    id: "string",
    optionId: "string",
    code: "string",
    label: localized,
    position: "integer",
    createdAt: "string",
    updatedAt: "string",
  },
};
export const optionWithValues: Shape<AdminOptionWithValues> = {
  object: { ...option.object, values: { array: optionValue } },
};
export const optionList: Shape<AdminOptionList> = paginated(option);
