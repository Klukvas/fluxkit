import type { Paginated } from "./common.js";

// ---------------------------------------------------- inventory and locations

export interface AdminInventoryLevel {
  locationId: string;
  locationCode: string;
  onHand: number;
  reserved: number;
  available: number;
}

/** Stock of one variant: one level per location and the sum of what can be sold. */
export interface AdminVariantInventory {
  variantId: string;
  trackInventory: boolean;
  allowBackorder: boolean;
  levels: AdminInventoryLevel[];
  totalAvailable: number;
}

export interface AdminProductInventory {
  items: AdminVariantInventory[];
}

export type StockMovementKind = "receipt" | "adjustment" | "sale" | "return";

/** The kinds a person can book by hand (`sale` is written by orders only). */
export type StockAdjustmentKind = "receipt" | "adjustment" | "return";

export interface AdminStockMovement {
  id: string;
  variantId: string;
  locationId: string;
  locationCode: string;
  kind: StockMovementKind;
  delta: number;
  onHandAfter: number;
  reason: string | null;
  reference: string | null;
  actorId: string | null;
  createdAt: string;
}

export type AdminStockMovementList = Paginated<AdminStockMovement>;

export interface AdjustInventoryBody {
  locationId?: string;
  /** Relative change. Exactly one of `delta` and `setOnHand` is allowed. */
  delta?: number;
  setOnHand?: number;
  kind: StockAdjustmentKind;
  reason?: string | null;
  reference?: string | null;
}

export interface AdjustInventoryResult {
  level: AdminInventoryLevel;
  movement: AdminStockMovement;
}

export type ReservationStatus = "active" | "committed" | "released" | "expired";

export interface AdminReservation {
  status: ReservationStatus;
  quantity: number;
  expiresAt: string;
  reference: string | null;
  orderId: string | null;
  locationCode: string;
  createdAt: string;
}

export type AdminReservationList = Paginated<AdminReservation>;

export interface AdminLocation {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
}

export interface AdminLocationList {
  items: AdminLocation[];
}
