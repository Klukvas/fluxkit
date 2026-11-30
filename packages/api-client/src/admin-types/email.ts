import type { JsonObject, Paginated } from "./common.js";

// -------------------------------------------------------------------- email
// ADR 0031 decision 15; every operation needs `email.manage`.

export type AdminEmailMessageStatus =
  "pending" | "sending" | "sent" | "failed" | "unknown" | "cancelled";

export type AdminEmailRecipientKind = "customer" | "guest" | "admin";

export type AdminEmailTemplateCategory = "account" | "order";

/** `EMAIL_FROM` or `EMAIL_REPLY_TO` as configured. */
export interface AdminEmailMailbox {
  address: string;
  displayName: string | null;
}

/** Retained local accepted sends; advisory comparison across all accounts of the provider. */
export interface AdminEmailUsagePeriod {
  start: string;
  end: string;
  accepted: number;
  limit: number | null;
  limitSource: "default" | "env" | "admin";
  warning: "none" | "near_limit" | "limit_reached";
}

export interface AdminEmailProviderStatus {
  code: string;
  role: "primary" | "fallback";
  cooldownUntil: string | null;
  cooldownReason: "quota_exceeded" | "rate_limited" | "misconfigured" | null;
  recoveryProbe: "idle" | "available" | "in_flight";
  usage: {
    source: "retained_email_message";
    lowerBound: true;
    lowerBoundScope: "provider_all_accounts";
    countScope: "provider_all_accounts";
    credentialChangedAt: string | null;
    credentialHistory: "unknown" | "tracked";
    warningBasis: "all_accounts_vs_configured_limit";
    timeZone: "UTC";
    daily: AdminEmailUsagePeriod;
    monthly: AdminEmailUsagePeriod;
    providerResetAt: string | null;
  };
}

export interface AdminEmailStatus {
  usageAsOf: string;
  providers: AdminEmailProviderStatus[];
  /** `false` with `EMAIL_PROVIDER=none`: nothing is sent, test send and resend answer 409 `email_not_configured`. */
  configured: boolean;
  providerCode: string | null;
  from: AdminEmailMailbox | null;
  replyTo: AdminEmailMailbox | null;
  /** Start of the 24 hour window of `counts` and `errorCodes`. */
  since: string;
  counts: Record<AdminEmailMessageStatus, number>;
  /** Mails pending or sending now, whatever their age. */
  queueDepth: number;
  oldestPendingAt: string | null;
  /** The most common `lastErrorCode` of the window (codes only). */
  errorCodes: { code: string; count: number }[];
}

export interface AdminEmailMessage {
  id: string;
  templateKey: string;
  templateVersion: number;
  locale: string;
  /** The recipient address: personal data, show it with care. */
  to: string;
  recipientKind: AdminEmailRecipientKind;
  customerId: string | null;
  orderId: string | null;
  adminUserId: string | null;
  status: AdminEmailMessageStatus;
  attempts: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  deadlineAt: string;
  providerCode: string | null;
  providerMessageId: string | null;
  pinnedProviderCode: string | null;
  routeProviderCode: string | null;
  lastErrorCode: string | null;
  resendOf: string | null;
  createdByAdminId: string | null;
  createdAt: string;
  /** Accepted by the provider (not necessarily delivered). */
  sentAt: string | null;
  updatedAt: string;
  /** `true` while the mail is pending. */
  canCancel: boolean;
  /** `true` for a final mail that is not an account mail of a customer (the provider is not looked at). */
  canResend: boolean;
}

/** The frozen template input, redacted by the API (`[redacted]` for account mails and secret-like keys). */
export interface AdminEmailMessageDetail extends AdminEmailMessage {
  variables: JsonObject;
}

export type AdminEmailMessageList = Paginated<AdminEmailMessage>;

export type AdminEmailSuppressionReason = "hard_bounce" | "complaint" | "unsubscribe" | "blocked";

/** Shared delivery block; email.manage exposes the full recipient, masked by default in the UI. */
export interface AdminEmailSuppression {
  id: string;
  toAddress: string;
  toAddressMasked: string;
  reason: AdminEmailSuppressionReason;
  sourceProvider: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type AdminEmailSuppressionList = Paginated<AdminEmailSuppression>;

/** There is no recipient: the test goes to the signed-in admin's own address. */
export interface SendAdminTestEmailBody {
  /** One of `LOCALES`. Default: `DEFAULT_LOCALE`. */
  locale?: string;
}

/** The new outbox row of a test send or a resend; the first attempt starts after the answer. */
export interface AdminEmailMessageId {
  messageId: string;
}

export interface AdminEmailTemplate {
  key: string;
  version: number;
  category: AdminEmailTemplateCategory;
  locales: string[];
}

export interface AdminEmailTemplateList {
  items: AdminEmailTemplate[];
}

/** `html` is a string for a sandboxed `iframe srcdoc` (`sandbox=""`), never for inline rendering. */
export interface AdminEmailPreview {
  key: string;
  version: number;
  category: AdminEmailTemplateCategory;
  locale: string;
  subject: string;
  html: string;
  text: string;
}
