import type { LocalizedText, Paginated } from "./common.js";

// --------------------------------------------------------------- categories

export interface AdminCategory {
  id: string;
  parentId: string | null;
  slug: string;
  name: LocalizedText;
  description: LocalizedText | null;
  position: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AdminCategoryList = Paginated<AdminCategory>;

export interface CreateAdminCategoryBody {
  name: LocalizedText;
  description?: LocalizedText;
  slug?: string;
  parentId?: string | null;
  position?: number;
  isActive?: boolean;
}

export interface UpdateAdminCategoryBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  slug?: string;
  isActive?: boolean;
}

export interface MoveAdminCategoryBody {
  parentId: string | null;
  position?: number;
}
