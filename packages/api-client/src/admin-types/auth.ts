import type { Paginated } from "./common.js";

// ------------------------------------------------------------ auth and users

export type AdminRole = "owner" | "manager" | "viewer";

export type AdminPermission =
  | "catalog.read"
  | "catalog.write"
  | "catalog.publish"
  | "users.manage"
  | "orders.read"
  | "orders.write"
  | "customers.read"
  | "customers.write"
  | "shipping.manage"
  | "email.manage"
  | "payments.refund"
  | "privacy.manage"
  | "integrations.manage"
  | "discounts.manage";

export interface AdminLoginBody {
  email: string;
  password: string;
}

/** The user as the session endpoints answer. */
export interface AdminSessionUser {
  id: string;
  email: string;
  role: AdminRole;
  isActive: boolean;
  lastLoginAt: string | null;
}

export interface AdminLoginResult {
  user: AdminSessionUser;
}

export interface AdminMe {
  user: AdminSessionUser;
  permissions: AdminPermission[];
}

export interface AdminChangePasswordBody {
  currentPassword: string;
  newPassword: string;
}

export interface AdminUser extends AdminSessionUser {
  createdAt: string;
  updatedAt: string;
}

export type AdminUserList = Paginated<AdminUser>;

export interface CreateAdminUserBody {
  email: string;
  role: AdminRole;
  password: string;
  /** The signed-in admin's own password. Required when the new role is `owner` (ADR 0058). */
  currentPassword?: string;
}

export interface UpdateAdminUserBody {
  role?: AdminRole;
  isActive?: boolean;
  /** Required when the change promotes somebody to owner or reactivates an inactive owner (ADR 0058). */
  currentPassword?: string;
}

export interface ResetAdminUserPasswordBody {
  newPassword: string;
  /** Required when the target is an owner, the signed-in admin themselves included (ADR 0058). */
  currentPassword?: string;
}
