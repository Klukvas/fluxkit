import type { AdminAttributeWithOptions } from "./attributes.js";
import type { LocalizedText, Paginated } from "./common.js";

// ------------------------------------------------------------ product types

export type ProductTypeAttributeLevel = "product" | "variant";

export interface AdminProductType {
  id: string;
  code: string;
  name: LocalizedText;
  requiresShipping: boolean;
  /** Slug of the storefront shop page linked next to the option pickers (a size guide), or `null`: none. */
  optionGuidePage: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminProductTypeList = Paginated<AdminProductType>;

/** An attribute assigned to a product type (without the attribute itself). */
export interface AdminProductTypeAttributeAssignment {
  productTypeId: string;
  attributeId: string;
  attributeCode: string;
  level: ProductTypeAttributeLevel;
  isRequired: boolean;
  position: number;
  createdAt: string;
}

/** The detail view embeds each assigned attribute with its options, so a form needs no second request. */
export interface AdminProductTypeAttribute extends AdminProductTypeAttributeAssignment {
  attribute: AdminAttributeWithOptions;
}

export interface AdminProductTypeOptionAssignment {
  splitsListing: boolean;
  productTypeId: string;
  optionId: string;
  optionCode: string;
  position: number;
  createdAt: string;
}

export interface AdminProductTypeDetail extends AdminProductType {
  attributes: AdminProductTypeAttribute[];
  options: AdminProductTypeOptionAssignment[];
}

export interface CreateAdminProductTypeBody {
  code: string;
  name: LocalizedText;
  requiresShipping?: boolean;
  optionGuidePage?: string | null;
}

export interface UpdateAdminProductTypeBody {
  name?: LocalizedText;
  requiresShipping?: boolean;
  /** `null` clears the guide page. */
  optionGuidePage?: string | null;
}

export interface PutProductTypeAttributeBody {
  level: ProductTypeAttributeLevel;
  isRequired?: boolean;
  position?: number;
}

export interface PutProductTypeOptionBody {
  /** Omitted: false on creation; preserves the stored flag on update. */
  splitsListing?: boolean;
  position?: number;
}
