import { exportSavedAddress } from "../store-shapes/addresses.js";
// Admin API shapes of privacy requests. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { PersonalDataExport } from "../../types.js";
import type { Shape } from "../shape.js";
import { orderStatus } from "./common.js";

export const privacyRequestStatus = {
  enum: ["received", "in_progress", "completed", "rejected"],
} as const;
export const privacyRequest: Shape<Admin.AdminPrivacyRequest> = {
  object: {
    id: "string",
    kind: { enum: ["export", "erasure"] },
    subjectKind: { enum: ["customer", "email"] },
    subjectCustomerId: { nullable: "string" },
    channel: { enum: ["self_service", "admin"] },
    status: privacyRequestStatus,
    receivedAt: "string",
    dueAt: "string",
    completedAt: { nullable: "string" },
    overdue: "boolean",
    result: {
      nullable: {
        record: { oneOf: ["string", "number", "boolean", { array: "string" }] },
      },
    },
    note: { nullable: "string" },
    handledBy: { nullable: "string" },
  },
};
export const privacyLookup: Shape<Admin.AdminPrivacyLookup> = {
  object: {
    customer: {
      nullable: {
        object: {
          id: "string",
          email: "string",
          firstName: { nullable: "string" },
          lastName: { nullable: "string" },
          isActive: "boolean",
          createdAt: "string",
          orderCount: "integer",
        },
      },
    },
    guestOrders: {
      array: {
        object: {
          id: "string",
          number: "string",
          status: orderStatus,
          placedAt: "string",
          contactErased: "boolean",
        },
      },
    },
    mailCount: "integer",
    openRequests: { array: privacyRequest },
  },
};
export const erasureReason = {
  enum: [
    "open_order",
    "payment_in_progress",
    "refund_in_progress",
    "active_shipment",
    "mail_sending",
  ],
} as const;
export const erasurePreview: Shape<Admin.AdminErasurePreview> = {
  object: {
    accountFound: "boolean",
    orders: "integer",
    ordersToAnonymise: "integer",
    mail: "integer",
    blockers: { array: { object: { orderNumber: { nullable: "string" }, reason: erasureReason } } },
    reasons: { array: erasureReason },
  },
};
export const exportRecord = { record: "any" } as const;
export const personalDataExport: Shape<
  PersonalDataExport & Required<Pick<PersonalDataExport, "addresses">>
> = {
  object: {
    format: { enum: ["fluxkit.personal-data-export/v1"] },
    generatedAt: "string",
    subject: { object: { kind: { enum: ["customer", "email"] } } },
    account: { nullable: exportRecord },
    addresses: { array: exportSavedAddress },
    orders: { array: exportRecord },
    mail: { array: exportRecord },
    emailSuppressions: {
      array: {
        object: {
          reason: { enum: ["hard_bounce", "complaint", "unsubscribe", "blocked"] },
          sourceProvider: "string",
          firstSeenAt: "string",
          lastSeenAt: "string",
        },
      },
    },
    sessions: { array: exportRecord },
    cart: { nullable: exportRecord },
    processors: {
      array: { object: { kind: { enum: ["email", "payment", "shipping"] }, name: "string" } },
    },
  },
};
