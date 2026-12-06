import type { Paginated } from "./common.js";

// ---------------------------------------------------------------- customers

export interface AdminCustomerSummary {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminCustomer extends AdminCustomerSummary {
  phone: string | null;
  isLocked: boolean;
  orderCount: number;
  updatedAt: string;
}

export type AdminCustomerList = Paginated<AdminCustomerSummary>;

export interface UpdateAdminCustomerBody {
  isActive: boolean;
}
