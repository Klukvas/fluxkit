import type { LocalizedText, Paginated } from "./common.js";

// ------------------------------------------------------------------- brands

export interface AdminBrand {
  id: string;
  slug: string;
  name: LocalizedText;
  description: LocalizedText | null;
  logoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminBrandList = Paginated<AdminBrand>;

export interface CreateAdminBrandBody {
  name: LocalizedText;
  description?: LocalizedText;
  logoUrl?: string;
  slug?: string;
}

export interface UpdateAdminBrandBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  logoUrl?: string | null;
  slug?: string;
}
