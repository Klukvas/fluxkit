import type { ExtendRefusal, ReservationStatus } from "@fluxkit/core";
import type { JobLimits } from "../../common/job-limits.js";
import type { DueCursor } from "./reservations.repository.js";

/*
 * The shapes `ReservationsService` takes and answers (docs/api/inventory.md, ADR 0011), split from the service so the
 * service file stays small. `reservations.service.ts` re-exports every name, so callers keep importing from it.
 */

/** A reservation as the caller sees it. */
export interface ReservationView {
  id: string;
  variantId: string;
  locationId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: Date;
  reference: string | null;
}

export interface ReserveInput {
  variantId: string;
  /** Defaults to the default location. */
  locationId?: string;
  /** A whole number from 1 to `MAX_QUANTITY`. */
  quantity: number;
  /** When the hold ends; `expireDue` releases it after that. The caller chooses it (cart policy), the service never reads the clock. */
  expiresAt: Date;
  reference?: string | null;
}

/**
 * Why `reserve` did not hold anything. `not_tracked` means the variant has no stock to hold: the caller skips the
 * reservation and sells it freely. `variant_not_sellable` means the variant cannot be bought (see `isVariantSellable`).
 * `reserved_out_of_range` means the level would hold more reserved units than the stored limit (`MAX_RESERVED`; only
 * reachable with backorder).
 */
export type ReserveRefusal =
  | "invalid_quantity"
  | "not_tracked"
  | "insufficient_stock"
  | "reserved_out_of_range"
  | "variant_not_found"
  | "variant_not_sellable"
  | "location_not_found";

export type ReserveResult =
  { ok: true; reservation: ReservationView } | { ok: false; reason: ReserveRefusal };

export type ReservationRefusal =
  | "reservation_not_found"
  | "not_active"
  | "already_committed"
  | "level_inconsistent"
  | "invalid_quantity";

export type ReservationResult =
  { ok: true; reservation: ReservationView } | { ok: false; reason: ReservationRefusal };

/** Commit can also fail because backordered units are not on hand yet. */
export type CommitResult =
  | { ok: true; reservation: ReservationView }
  | { ok: false; reason: ReservationRefusal | "insufficient_stock" };

export interface CommitOptions {
  /** The admin user to record on the `sale` movement; must be an existing `admin_user` id. Default none. */
  actorId?: string | null;
  /** Reference of the `sale` movement (an order number). Defaults to the reservation's own reference. */
  reference?: string | null;
}

/** `extend` refuses with the reasons of `decideExtend` (an invalid date is a caller bug and throws instead). */
export type ExtendReservationRefusal =
  Exclude<ExtendRefusal, "invalid_expiry"> | "reservation_not_found";

export type ExtendResult =
  { ok: true; reservation: ReservationView } | { ok: false; reason: ExtendReservationRefusal };

/** The result of one reservation of a batch call (`releaseManyIn`, `commitManyIn`, `extendManyIn`). */
export interface BatchEntry<Result> {
  reservationId: string;
  result: Result;
}

export interface ReserveManyLine {
  variantId: string;
  /** A whole number from 1 to `MAX_QUANTITY`; anything else is refused as `invalid_quantity` for that line. */
  quantity: number;
}

export interface ReserveManyOptions {
  /** When the holds end. The caller chooses it (order expiry plus grace), the service never reads the clock. */
  expiresAt: Date;
  /** Written on every reservation (the order number, so the journal and the sweep can tell whose hold it is). */
  reference: string | null;
}

/**
 * Why a line of `reserveMany` was refused. Like `ReserveRefusal` without `not_tracked` (an untracked line is not
 * refused, it comes back as `untracked`) and without `location_not_found` (`reserveMany` always uses the default
 * location).
 */
export type ReserveManyRefusal = Exclude<ReserveRefusal, "not_tracked" | "location_not_found">;

/** One line of a successful `reserveMany`, in the order the caller sent them. */
export type ReservedLine =
  | { kind: "reserved"; variantId: string; quantity: number; reservation: ReservationView }
  /** The variant does not track stock: nothing is held, it can always be sold. The caller keeps the line. */
  | { kind: "untracked"; variantId: string; quantity: number };

export type ReserveManyResult =
  | { ok: true; lines: ReservedLine[] }
  /** Nothing was written. One entry per refused line, in input order (every refused line is listed). */
  | { ok: false; refusals: { variantId: string; reason: ReserveManyRefusal }[] };

export interface ExpireDueOptions {
  /** At most this many reservations are looked at per call (1 to 10 000, default 500). */
  limit?: number;
  /**
   * Continue after this position: pass the `nextCursor` of the previous call unchanged. Without it the list starts at
   * the oldest due reservation, where a reservation that could not be expired (see `failures`) comes first again.
   */
  after?: ExpireDueCursor;
  /** `statement_timeout` and `lock_timeout` for the statements of each reservation's transaction (the scheduler sets them, ADR 0025). */
  limits?: JobLimits;
}

/** Where the previous `expireDue` call stopped. Opaque: copy it from `nextCursor`, do not build it. */
export type ExpireDueCursor = DueCursor;

export interface ExpireDueResult {
  /** Due reservations looked at. */
  scanned: number;
  expired: number;
  /** No longer active or no longer due when the lock was taken (a commit or a release got there first). */
  skipped: number;
  /** Reservations that could not be expired (damaged data); the others were still processed. Never ignore these. */
  failures: { reservationId: string; reason: ReservationRefusal }[];
  /**
   * `null` when this call reached the end of the due list (it looked at fewer than `limit`): stop. Otherwise pass it
   * as `after` to the next call. Looping on this value ends even when damaged reservations sit at the head, because
   * the cursor moves past them.
   */
  nextCursor: ExpireDueCursor | null;
}

export const DEFAULT_EXPIRE_BATCH = 500;
export const MAX_EXPIRE_BATCH = 10_000;

/**
 * Why a COD expiry hold was not set (ADR 0063 §5): the reservation is gone, or no longer `active` (swept, released,
 * committed), so there is no stock left to hold.
 */
export type HoldResult =
  { ok: true } | { ok: false; reason: "reservation_not_found" | "not_active" };

/** Clearing a hold: a reservation that already left `active` lost its hold with that write, so it is a success too. */
export type ClearHoldResult = { ok: true } | { ok: false; reason: "reservation_not_found" };
