import { isCodPaymentMethod } from "../payments/limits.js";

/*
 * The order status machine (plan 2026-10-17, Statuses; ADR 0017; cash on delivery ADR 0063 §2). The transition table is
 * data; `decideTransition` is the only way a status changes, and `stockEffectOf` tells the caller what to do with the
 * reservations. ADR 0004 decision 4 derives the status from payment and fulfilment entities; v1 keeps one explicit status
 * because neither entity exists yet. No clock, no I/O. Data errors (a transition nobody may make) are typed refusals; an
 * unknown status or actor is corrupt data or a bug and throws a RangeError.
 */

/**
 * `fulfilled_unpaid` (ADR 0063) is a cash-on-delivery order that was dispatched (stock sold, `fulfilled_at` set) while
 * the carrier has not yet paid the collected money out (`paid_at` NULL). It is open work, not terminal.
 */
export const ORDER_STATUSES = Object.freeze([
  "awaiting_payment",
  "paid",
  "fulfilled",
  "cancelled",
  "expired",
  "fulfilled_unpaid",
] as const);

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_ACTORS = Object.freeze(["customer", "guest", "admin", "system"] as const);

export type OrderActor = (typeof ORDER_ACTORS)[number];

/**
 * What a transition does to the stock reservations of the order's lines. `release_unsold` (ADR 0022) is the
 * cancellation of a paid order: reservations that are still `active` (the held remainder of a backordered line) are
 * released, `committed` ones are sold units and stay sold (no restock, no `return` movement). `commit_all` (COD dispatch,
 * ADR 0063) commits every reservation of the order or refuses the whole transition: there is no backorder deferral.
 * `none` (COD settlement) leaves the stock alone, so money arriving never commits stock a second time.
 */
export type StockEffect =
  "reserve" | "commit" | "commit_all" | "release" | "release_unsold" | "none";

/**
 * Which orders a transition applies to, by their stored payment method (ADR 0063 §2): every order, cash-on-delivery
 * orders only, or every order except cash on delivery. It keeps online and manual orders out of the COD path and COD
 * orders out of `paid`.
 */
export type PaymentMethodConstraint = "any" | "cod" | "not_cod";

/**
 * The refusals of a `commit_all` (COD dispatch): a reservation that is no longer `active` (swept, released) is
 * `reservation_not_active`, a line whose stock is not on hand is `awaiting_stock`. Either rolls the whole dispatch back.
 */
export const COMMIT_ALL_REFUSALS = Object.freeze([
  "reservation_not_active",
  "awaiting_stock",
] as const);

export type CommitAllRefusal = (typeof COMMIT_ALL_REFUSALS)[number];

/**
 * Named operations a transition may require (ADR 0063 review, B1). Settling or closing a dispatched COD order is only
 * reachable through its dedicated admin action, never through the generic fulfil or cancel of an order.
 */
export const ORDER_OPERATIONS = Object.freeze(["cod_settlement", "cod_closure"] as const);

export type OrderOperation = (typeof ORDER_OPERATIONS)[number];

export interface TransitionRule {
  /** `null` is the creation of the order (checkout). */
  readonly from: OrderStatus | null;
  readonly to: OrderStatus;
  readonly actors: readonly OrderActor[];
  readonly stockEffect: StockEffect;
  readonly method: PaymentMethodConstraint;
  /** The operation the caller must name; `null` for a generic transition, which then refuses any operation. */
  readonly operation: OrderOperation | null;
}

function rule(
  from: OrderStatus | null,
  to: OrderStatus,
  actors: readonly OrderActor[],
  stockEffect: StockEffect,
  method: PaymentMethodConstraint,
  operation: OrderOperation | null = null,
): TransitionRule {
  return Object.freeze({
    from,
    to,
    actors: Object.freeze([...actors]),
    stockEffect,
    method,
    operation,
  });
}

/**
 * Every allowed transition. `system` is the scheduler (expiry) and, later, a payment or shipping plugin acting through a
 * port. A paid order is cancelled by an admin only; its sold units stay sold (no automatic restock) but the unsold,
 * still reserved remainder of a backordered line is released (ADR 0022).
 * A cash-on-delivery order never passes through `paid`: an admin dispatches it (`fulfilled_unpaid`), then confirms the
 * carrier's payout (`fulfilled`) or closes a refusal or return (`cancelled`) (ADR 0063 §2, §3).
 * Everything not listed is refused, and `fulfilled`, `cancelled` and `expired` have no way out.
 */
export const ORDER_TRANSITIONS: readonly TransitionRule[] = Object.freeze([
  rule(null, "awaiting_payment", ["customer", "guest"], "reserve", "any"),
  rule("awaiting_payment", "paid", ["admin", "system"], "commit", "not_cod"),
  rule("awaiting_payment", "fulfilled_unpaid", ["admin"], "commit_all", "cod"),
  rule("fulfilled_unpaid", "fulfilled", ["admin"], "none", "cod", "cod_settlement"),
  rule("awaiting_payment", "cancelled", ["customer", "guest", "admin"], "release", "any"),
  rule("awaiting_payment", "expired", ["system"], "release", "any"),
  rule("paid", "fulfilled", ["admin", "system"], "commit", "not_cod"),
  rule("paid", "cancelled", ["admin"], "release_unsold", "not_cod"),
  rule("fulfilled_unpaid", "cancelled", ["admin"], "release_unsold", "cod", "cod_closure"),
]);

export type TransitionRefusal = "invalid_transition" | "not_allowed_for_actor";

export type TransitionDecision =
  | {
      readonly ok: true;
      readonly from: OrderStatus | null;
      readonly to: OrderStatus;
      readonly stockEffect: StockEffect;
    }
  | { readonly ok: false; readonly reason: TransitionRefusal };

function assertStatus(value: unknown): asserts value is OrderStatus {
  if (!ORDER_STATUSES.includes(value as OrderStatus)) {
    throw new RangeError(`Unknown order status: ${String(value)}`);
  }
}

function assertStart(value: unknown): asserts value is OrderStatus | null {
  if (value !== null) {
    assertStatus(value);
  }
}

function assertActor(value: unknown): asserts value is OrderActor {
  if (!ORDER_ACTORS.includes(value as OrderActor)) {
    throw new RangeError(`Unknown order actor: ${String(value)}`);
  }
}

function assertMethod(value: unknown): asserts value is string | null {
  // Required on purpose: a caller that forgot the method must not be read as "not COD" (fail closed).
  if (value !== null && typeof value !== "string") {
    throw new RangeError(`A payment method is a string or null, got ${typeof value}`);
  }
}

function assertOperation(value: unknown): asserts value is OrderOperation | undefined {
  if (value !== undefined && !ORDER_OPERATIONS.includes(value as OrderOperation)) {
    throw new RangeError(`Unknown order operation: ${String(value)}`);
  }
}

function findRule(from: OrderStatus | null, to: OrderStatus): TransitionRule | undefined {
  return ORDER_TRANSITIONS.find((entry) => entry.from === from && entry.to === to);
}

function methodFits(constraint: PaymentMethodConstraint, method: string | null): boolean {
  if (constraint === "any") {
    return true;
  }
  return (constraint === "cod") === isCodPaymentMethod(method);
}

/**
 * `from` is `null` for the creation of the order. `method` is the order's stored `sales_order.payment_method` (`null` or
 * any code other than `cod` means "not cash on delivery"). `operation` names a dedicated action (COD settlement or
 * closure); a generic transition takes none. A pair outside the table, a rule for the other kind of order, or a missing
 * or foreign operation is `invalid_transition`, whoever asks.
 */
export function decideTransition(
  from: OrderStatus | null,
  to: OrderStatus,
  actor: OrderActor,
  method: string | null,
  operation?: OrderOperation,
): TransitionDecision {
  assertStart(from);
  assertStatus(to);
  assertActor(actor);
  assertMethod(method);
  assertOperation(operation);
  const found = findRule(from, to);
  if (
    found === undefined ||
    !methodFits(found.method, method) ||
    found.operation !== (operation ?? null)
  ) {
    return Object.freeze({ ok: false as const, reason: "invalid_transition" as const });
  }
  if (!found.actors.includes(actor)) {
    return Object.freeze({ ok: false as const, reason: "not_allowed_for_actor" as const });
  }
  return Object.freeze({ ok: true as const, from, to, stockEffect: found.stockEffect });
}

/** The caller decided the transition first; asking for a pair outside the table is a bug (RangeError). */
export function stockEffectOf(from: OrderStatus | null, to: OrderStatus): StockEffect {
  assertStart(from);
  assertStatus(to);
  const found = findRule(from, to);
  if (found === undefined) {
    throw new RangeError(`No transition from ${String(from)} to ${to}`);
  }
  return found.stockEffect;
}

/** No transition leaves a terminal status. */
export function isTerminalStatus(status: OrderStatus): boolean {
  assertStatus(status);
  return !ORDER_TRANSITIONS.some((entry) => entry.from === status);
}
