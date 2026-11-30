// ------------------------------------------------------------------- prices

export interface AdminPrice {
  id: string;
  variantId: string;
  currency: string;
  /** Minor units of `currency`. */
  amount: number;
  compareAtAmount: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPriceList {
  items: AdminPrice[];
}

export interface PutVariantPriceBody {
  amount: number;
  compareAtAmount?: number | null;
}

export interface PutProductPriceItem {
  variantId: string;
  currency: string;
  amount: number;
  compareAtAmount?: number | null;
}

export interface PutProductPricesBody {
  items: PutProductPriceItem[];
}
