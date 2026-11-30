// Admin API shapes of categories. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { AdminCategory, AdminCategoryList } from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { localized, paginated } from "./common.js";

export const category: Shape<AdminCategory> = {
  object: {
    id: "string",
    parentId: { nullable: "string" },
    slug: "string",
    name: localized,
    description: { nullable: localized },
    position: "integer",
    isActive: "boolean",
    createdAt: "string",
    updatedAt: "string",
  },
};
export const categoryList: Shape<AdminCategoryList> = paginated(category);
