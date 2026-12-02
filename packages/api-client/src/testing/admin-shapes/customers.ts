// Admin API shapes of customers. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { AdminCustomer, AdminCustomerList, AdminCustomerSummary } from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { paginated } from "./common.js";

export const customerSummary: Shape<AdminCustomerSummary> = {
  object: {
    id: "string",
    email: "string",
    firstName: { nullable: "string" },
    lastName: { nullable: "string" },
    isActive: "boolean",
    lastLoginAt: { nullable: "string" },
    createdAt: "string",
  },
};
export const customer: Shape<AdminCustomer> = {
  object: {
    ...customerSummary.object,
    phone: { nullable: "string" },
    isLocked: "boolean",
    orderCount: "integer",
    updatedAt: "string",
  },
};
export const customerList: Shape<AdminCustomerList> = paginated(customerSummary);
