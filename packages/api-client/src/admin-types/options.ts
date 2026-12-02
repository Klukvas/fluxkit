import type { LocalizedText, Paginated } from "./common.js";

// ------------------------------------------------------------------ options

export interface AdminOption {
  id: string;
  code: string;
  name: LocalizedText;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOptionValue {
  id: string;
  optionId: string;
  code: string;
  label: LocalizedText;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOptionWithValues extends AdminOption {
  values: AdminOptionValue[];
}

export type AdminOptionList = Paginated<AdminOption>;

export interface CreateAdminOptionBody {
  code: string;
  name: LocalizedText;
}

export interface UpdateAdminOptionBody {
  name?: LocalizedText;
}

export interface CreateAdminOptionValueBody {
  code: string;
  label: LocalizedText;
  position?: number;
}

export interface UpdateAdminOptionValueBody {
  label?: LocalizedText;
  position?: number;
}
