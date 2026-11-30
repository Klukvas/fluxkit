import type { JsonObject, LocalizedText, Paginated } from "./common.js";

// ---------------------------------------------------------------- attributes

export type AttributeInputType = "text" | "number" | "boolean" | "select" | "multiselect" | "date";

export interface AdminAttribute {
  id: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText | null;
  inputType: AttributeInputType;
  isLocalized: boolean;
  unit: string | null;
  validation: JsonObject;
  isFilterable: boolean;
  isSearchable: boolean;
  isVisibleOnStorefront: boolean;
  isComparable: boolean;
  isSortable: boolean;
  isInternal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAttributeOption {
  id: string;
  attributeId: string;
  code: string;
  label: LocalizedText;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAttributeWithOptions extends AdminAttribute {
  options: AdminAttributeOption[];
}

export type AdminAttributeList = Paginated<AdminAttribute>;

export interface CreateAdminAttributeBody {
  code: string;
  name: LocalizedText;
  description?: LocalizedText;
  inputType: AttributeInputType;
  isLocalized?: boolean;
  unit?: string | null;
  validation?: JsonObject;
  isFilterable?: boolean;
  isSearchable?: boolean;
  isVisibleOnStorefront?: boolean;
  isComparable?: boolean;
  isSortable?: boolean;
  isInternal?: boolean;
}

export interface UpdateAdminAttributeBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  inputType?: AttributeInputType;
  isLocalized?: boolean;
  unit?: string | null;
  validation?: JsonObject;
  isFilterable?: boolean;
  isSearchable?: boolean;
  isVisibleOnStorefront?: boolean;
  isComparable?: boolean;
  isSortable?: boolean;
  isInternal?: boolean;
}

export interface CreateAdminAttributeOptionBody {
  code: string;
  label: LocalizedText;
  position?: number;
}

export interface UpdateAdminAttributeOptionBody {
  label?: LocalizedText;
  position?: number;
}
