// Admin API shapes of brands. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { AdminBrand, AdminBrandList } from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { localized, paginated } from "./common.js";

export const brand: Shape<AdminBrand> = {
  object: {
    id: "string",
    slug: "string",
    name: localized,
    description: { nullable: localized },
    logoUrl: { nullable: "string" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const brandList: Shape<AdminBrandList> = paginated(brand);
