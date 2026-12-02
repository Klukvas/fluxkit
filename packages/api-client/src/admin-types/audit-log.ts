import type { Paginated } from "./common.js";

// ---- admin audit log (ADR 0033 decision 9; `users.manage`)

export type AdminAuditAction =
  | "customer.deactivated"
  | "customer.activated"
  | "customer.unlocked"
  | "admin_user.created"
  | "admin_user.role_changed"
  | "admin_user.deactivated"
  | "admin_user.activated"
  | "admin_user.password_reset"
  | "privacy.lookup"
  | "privacy.exported"
  | "privacy.erased"
  | "privacy.request_changed"
  | "email_suppression.removed"
  | "admin_user.step_up_failed"
  | "integration.secret_changed"
  | "integration.cod_bank_profile_saved"
  | "integration.secret_retired"
  | "integration.activated"
  | "integration.disabled"
  | "integration.revoked"
  | "integration.route_changed"
  | "integration.check_requested"
  | "integration.check_completed"
  | "cod_attention.resolved"
  | "shipment.confirmed_absent"
  | "shipment.manual_recorded";

export type AdminAuditTargetKind =
  "customer" | "order" | "admin_user" | "privacy_request" | "email_suppression" | "integration";

/** What an admin did; codes and ids only, never personal data. */
export interface AdminAuditEvent {
  id: string;
  createdAt: string;
  /** Null once that admin user was deleted. */
  adminUserId: string | null;
  action: AdminAuditAction;
  targetKind: AdminAuditTargetKind;
  targetId: string;
  /** Codes, counts, flags and lists of codes only. */
  detail: Record<string, string | number | boolean | string[]>;
}

export type AdminAuditEventList = Paginated<AdminAuditEvent>;
