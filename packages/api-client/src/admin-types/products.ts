import type { JsonObject, LocalizedText, Paginated } from "./common.js";

// ----------------------------------------------------------------- products

export type ProductStatus = "draft" | "active" | "archived";

/** What a product list answers: no categories, media, variants or options. */
export interface AdminProductSummary {
  id: string;
  productTypeId: string;
  brandId: string | null;
  slug: string;
  title: LocalizedText;
  description: LocalizedText | null;
  status: ProductStatus;
  attributes: JsonObject;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminProductList = Paginated<AdminProductSummary>;

export interface AdminProductCategory {
  categoryId: string;
  isPrimary: boolean;
  position: number;
}

export interface AdminProductMedia {
  id: string;
  url: string;
  alt: LocalizedText | null;
  position: number;
  optionId: string | null;
  optionValueId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminVariantOptionValue {
  optionId: string;
  optionCode: string;
  optionValueId: string;
  valueCode: string;
}

export interface AdminVariant {
  id: string;
  sku: string;
  barcode: string | null;
  title: LocalizedText | null;
  optionSignature: string;
  isDefault: boolean;
  isActive: boolean;
  trackInventory: boolean;
  allowBackorder: boolean;
  /** Most units of this variant one order may hold (ADR 0072); `null` = no own limit. */
  maxOrderQuantity: number | null;
  attributes: JsonObject;
  position: number;
  optionValues: AdminVariantOptionValue[];
  createdAt: string;
  updatedAt: string;
}

export type AdminVariantList = Paginated<AdminVariant>;

export interface AdminProductOptionValue {
  optionValueId: string;
  valueCode: string;
  position: number;
}

export interface AdminProductOption {
  optionId: string;
  optionCode: string;
  position: number;
  values: AdminProductOptionValue[];
}

export interface AdminProduct extends AdminProductSummary {
  categories: AdminProductCategory[];
  media: AdminProductMedia[];
  variants: AdminVariant[];
  options: AdminProductOption[];
}

export interface CreateAdminProductBody {
  productTypeId: string;
  title: LocalizedText;
  description?: LocalizedText;
  brandId?: string | null;
  slug?: string;
  attributes?: JsonObject;
}

export interface UpdateAdminProductBody {
  expectedUpdatedAt?: string;
  productTypeId?: string;
  title?: LocalizedText;
  description?: LocalizedText | null;
  brandId?: string | null;
  slug?: string;
  attributes?: JsonObject;
}

export interface PutProductCategoriesBody {
  categories: { categoryId: string; position?: number }[];
  primaryCategoryId?: string | null;
}

export interface PutProductMediaItem {
  url: string;
  alt?: LocalizedText | null;
  position?: number;
  optionId?: string | null;
  optionValueId?: string | null;
}

export interface PutProductMediaBody {
  media: PutProductMediaItem[];
}

export interface PutProductOptionsBody {
  options: { optionId: string; valueIds: string[] }[];
}

export interface AddProductOptionValueBody {
  valueId: string;
}

export interface CreateAdminVariantBody {
  optionValueIds: string[];
  sku?: string;
  barcode?: string | null;
  attributes?: JsonObject;
  isActive?: boolean;
  trackInventory?: boolean;
  allowBackorder?: boolean;
  /** 1 to 999, or `null` (no own limit). */
  maxOrderQuantity?: number | null;
}

export interface UpdateAdminVariantBody {
  expectedUpdatedAt?: string;
  sku?: string;
  barcode?: string | null;
  attributes?: JsonObject;
  isActive?: boolean;
  trackInventory?: boolean;
  allowBackorder?: boolean;
  /** 1 to 999, or `null` to clear. */
  maxOrderQuantity?: number | null;
  position?: number;
  isDefault?: boolean;
}

export interface GenerateVariantsResult {
  created: number;
  skipped: number;
  variants: AdminVariant[];
}
