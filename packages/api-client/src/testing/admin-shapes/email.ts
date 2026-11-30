// Admin API shapes of email. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type {
  AdminEmailMessage,
  AdminEmailMessageDetail,
  AdminEmailMessageId,
  AdminEmailMessageList,
  AdminEmailPreview,
  AdminEmailStatus,
  AdminEmailTemplateList,
} from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { json, paginated } from "./common.js";

export const emailStatus = {
  enum: ["pending", "sending", "sent", "failed", "unknown", "cancelled"],
} as const;
export const emailSuppression: Shape<Admin.AdminEmailSuppression> = {
  object: {
    id: "string",
    toAddress: "string",
    toAddressMasked: "string",
    reason: { enum: ["hard_bounce", "complaint", "unsubscribe", "blocked"] },
    sourceProvider: "string",
    firstSeenAt: "string",
    lastSeenAt: "string",
  },
};
export const emailMailbox: Shape<Admin.AdminEmailMailbox> = {
  object: { address: "string", displayName: { nullable: "string" } },
};
export const emailUsagePeriod: Shape<Admin.AdminEmailUsagePeriod> = {
  object: {
    start: "string",
    end: "string",
    accepted: "integer",
    limit: { nullable: "integer" },
    limitSource: { enum: ["default", "env", "admin"] },
    warning: { enum: ["none", "near_limit", "limit_reached"] },
  },
};
export const emailProviderStatus: Shape<Admin.AdminEmailProviderStatus> = {
  object: {
    code: "string",
    role: { enum: ["primary", "fallback"] },
    cooldownUntil: { nullable: "string" },
    cooldownReason: { nullable: { enum: ["quota_exceeded", "rate_limited", "misconfigured"] } },
    recoveryProbe: { enum: ["idle", "available", "in_flight"] },
    usage: {
      object: {
        source: { enum: ["retained_email_message"] },
        lowerBound: { literal: true },
        lowerBoundScope: { enum: ["provider_all_accounts"] },
        countScope: { enum: ["provider_all_accounts"] },
        credentialChangedAt: { nullable: "string" },
        credentialHistory: { enum: ["unknown", "tracked"] },
        warningBasis: { enum: ["all_accounts_vs_configured_limit"] },
        timeZone: { enum: ["UTC"] },
        daily: emailUsagePeriod,
        monthly: emailUsagePeriod,
        providerResetAt: { nullable: "string" },
      },
    },
  },
};
export const emailStatusResult: Shape<AdminEmailStatus> = {
  object: {
    usageAsOf: "string",
    providers: { array: emailProviderStatus },
    configured: "boolean",
    providerCode: { nullable: "string" },
    from: { nullable: emailMailbox },
    replyTo: { nullable: emailMailbox },
    since: "string",
    counts: {
      object: {
        pending: "integer",
        sending: "integer",
        sent: "integer",
        failed: "integer",
        unknown: "integer",
        cancelled: "integer",
      },
    },
    queueDepth: "integer",
    oldestPendingAt: { nullable: "string" },
    errorCodes: { array: { object: { code: "string", count: "integer" } } },
  },
};
export const emailMessage: Shape<AdminEmailMessage> = {
  object: {
    id: "string",
    templateKey: "string",
    templateVersion: "integer",
    locale: "string",
    to: "string",
    recipientKind: { enum: ["customer", "guest", "admin"] },
    customerId: { nullable: "string" },
    orderId: { nullable: "string" },
    adminUserId: { nullable: "string" },
    status: emailStatus,
    attempts: "integer",
    nextAttemptAt: "string",
    leaseUntil: { nullable: "string" },
    deadlineAt: "string",
    providerCode: { nullable: "string" },
    providerMessageId: { nullable: "string" },
    pinnedProviderCode: { nullable: "string" },
    routeProviderCode: { nullable: "string" },
    lastErrorCode: { nullable: "string" },
    resendOf: { nullable: "string" },
    createdByAdminId: { nullable: "string" },
    createdAt: "string",
    sentAt: { nullable: "string" },
    updatedAt: "string",
    canCancel: "boolean",
    canResend: "boolean",
  },
};
export const emailMessageDetail: Shape<AdminEmailMessageDetail> = {
  object: { ...emailMessage.object, variables: json },
};
export const emailMessageList: Shape<AdminEmailMessageList> = paginated(emailMessage);
export const emailMessageId: Shape<AdminEmailMessageId> = { object: { messageId: "string" } };
export const emailTemplateList: Shape<AdminEmailTemplateList> = {
  object: {
    items: {
      array: {
        object: {
          key: "string",
          version: "integer",
          category: { enum: ["account", "order"] },
          locales: { array: "string" },
        },
      },
    },
  },
};
export const emailPreview: Shape<AdminEmailPreview> = {
  object: {
    key: "string",
    version: "integer",
    category: { enum: ["account", "order"] },
    locale: "string",
    subject: "string",
    html: "string",
    text: "string",
  },
};
