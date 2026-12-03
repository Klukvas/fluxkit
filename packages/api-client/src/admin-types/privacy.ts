import type { OrderStatus } from "../types.js";
import type { Paginated } from "./common.js";

// ---- privacy (ADR 0033 decisions 9 and 10; every operation needs `privacy.manage`, owner only)

export type PrivacyRequestKind = "export" | "erasure";
export type PrivacyRequestStatus = "received" | "in_progress" | "completed" | "rejected";

export interface AdminPrivacyRequest {
  id: string;
  kind: PrivacyRequestKind;
  subjectKind: "customer" | "email";
  subjectCustomerId: string | null;
  channel: "self_service" | "admin";
  status: PrivacyRequestStatus;
  receivedAt: string;
  dueAt: string;
  completedAt: string | null;
  overdue: boolean;
  /** Counts, codes and erased order numbers; never contact data. */
  result: Record<string, string | number | boolean | string[]> | null;
  note: string | null;
  handledBy: string | null;
}

export type AdminPrivacyRequestList = Paginated<AdminPrivacyRequest>;

export interface AdminPrivacyLookupBody {
  email: string;
}

export interface AdminPrivacyLookup {
  customer: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    isActive: boolean;
    createdAt: string;
    orderCount: number;
  } | null;
  guestOrders: {
    id: string;
    number: string;
    status: OrderStatus;
    placedAt: string;
    contactErased: boolean;
  }[];
  mailCount: number;
  openRequests: AdminPrivacyRequest[];
}

export interface CreatePrivacyRequestBody {
  kind: PrivacyRequestKind;
  subject: { customerId: string } | { email: string };
  /** How the identity was checked; no personal data. */
  note?: string;
}

/** An email subject sends its email again (only an HMAC is stored); a customer subject sends `{}`. */
export interface ExportPrivacyRequestBody {
  email?: string;
}

export type ErasureReason =
  "open_order" | "payment_in_progress" | "refund_in_progress" | "active_shipment" | "mail_sending";

export interface AdminErasurePreview {
  accountFound: boolean;
  orders: number;
  ordersToAnonymise: number;
  mail: number;
  /** `orderNumber` is null for `mail_sending`. */
  blockers: { orderNumber: string | null; reason: ErasureReason }[];
  reasons: ErasureReason[];
}

export interface ErasePrivacyRequestBody {
  /** Required for an email subject (only an HMAC is stored). */
  email?: string;
  confirm: true;
}

export interface RejectPrivacyRequestBody {
  /** A lower-case code, for example `identity_not_confirmed`. */
  reasonCode: string;
  note?: string;
}
