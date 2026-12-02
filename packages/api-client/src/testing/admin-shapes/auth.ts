// Admin API shapes of auth and users. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type {
  AdminLoginResult,
  AdminMe,
  AdminSessionUser,
  AdminUser,
  AdminUserList,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { paginated, role } from "./common.js";

export const sessionUser: Shape<AdminSessionUser> = {
  object: {
    id: "string",
    email: "string",
    role,
    isActive: "boolean",
    lastLoginAt: { nullable: "string" },
  },
};
export const loginResult: Shape<AdminLoginResult> = { object: { user: sessionUser } };
export const me: Shape<AdminMe> = {
  object: {
    user: sessionUser,
    permissions: {
      array: {
        enum: [
          "catalog.read",
          "catalog.write",
          "catalog.publish",
          "users.manage",
          "orders.read",
          "orders.write",
          "customers.read",
          "customers.write",
          "shipping.manage",
          "email.manage",
          "payments.refund",
          "privacy.manage",
          "integrations.manage",
          "discounts.manage",
        ],
      },
    },
  },
};
export const adminUser: Shape<AdminUser> = {
  object: {
    id: "string",
    email: "string",
    role,
    isActive: "boolean",
    lastLoginAt: { nullable: "string" },
    createdAt: "string",
    updatedAt: "string",
  },
};
export const adminUserList: Shape<AdminUserList> = paginated(adminUser);
