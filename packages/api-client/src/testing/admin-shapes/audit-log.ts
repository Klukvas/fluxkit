// Admin API shapes of the admin audit log. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { paginated } from "./common.js";

export const auditEventList: Shape<Admin.AdminAuditEventList> = paginated({
  object: {
    id: "string",
    createdAt: "string",
    adminUserId: { nullable: "string" },
    action: {
      enum: [
        "customer.deactivated",
        "customer.activated",
        "customer.unlocked",
        "admin_user.created",
        "admin_user.role_changed",
        "admin_user.deactivated",
        "admin_user.activated",
        "admin_user.password_reset",
        "privacy.lookup",
        "privacy.exported",
        "privacy.erased",
        "privacy.request_changed",
        "email_suppression.removed",
        "admin_user.step_up_failed",
        "integration.secret_changed",
        "integration.cod_bank_profile_saved",
        "integration.secret_retired",
        "integration.activated",
        "integration.disabled",
        "integration.revoked",
        "integration.route_changed",
        "integration.check_requested",
        "integration.check_completed",
        "cod_attention.resolved",
        "shipment.confirmed_absent",
        "shipment.manual_recorded",
      ],
    },
    targetKind: {
      enum: [
        "customer",
        "order",
        "admin_user",
        "privacy_request",
        "email_suppression",
        "integration",
      ],
    },
    targetId: "string",
    detail: { record: { oneOf: ["string", "number", "boolean", { array: "string" }] } },
  },
});
