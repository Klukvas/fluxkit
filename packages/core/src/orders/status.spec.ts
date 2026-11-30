import { describe, expect, it } from "vitest";
import {
  COMMIT_ALL_REFUSALS,
  ORDER_ACTORS,
  ORDER_OPERATIONS,
  ORDER_STATUSES,
  ORDER_TRANSITIONS,
  decideTransition,
  isTerminalStatus,
  stockEffectOf,
} from "./status.js";
import type {
  OrderActor,
  OrderOperation,
  OrderStatus,
  PaymentMethodConstraint,
  StockEffect,
} from "./status.js";

/*
 * The expected table is typed out here from the plan (docs/plans/2026-10-17-cart-and-orders.md, "Statuses") and ADR 0063
 * §2 with its review (cash on delivery; settlement and closure need a named operation) as a plain literal, not derived
 * from the production table, so a wrong edit of either side fails the test.
 */
type Start = OrderStatus | "(new)";
const START_STATES: readonly Start[] = ["(new)", ...ORDER_STATUSES];

interface PlannedRule {
  readonly actors: readonly OrderActor[];
  readonly effect: StockEffect;
  readonly method: PaymentMethodConstraint;
  readonly operation?: OrderOperation;
}

const PLAN: Readonly<Record<string, PlannedRule>> = {
  "(new)>awaiting_payment": { actors: ["customer", "guest"], effect: "reserve", method: "any" },
  "awaiting_payment>paid": { actors: ["admin", "system"], effect: "commit", method: "not_cod" },
  "awaiting_payment>fulfilled_unpaid": { actors: ["admin"], effect: "commit_all", method: "cod" },
  "fulfilled_unpaid>fulfilled": {
    actors: ["admin"],
    effect: "none",
    method: "cod",
    operation: "cod_settlement",
  },
  "awaiting_payment>cancelled": {
    actors: ["customer", "guest", "admin"],
    effect: "release",
    method: "any",
  },
  "awaiting_payment>expired": { actors: ["system"], effect: "release", method: "any" },
  "paid>fulfilled": { actors: ["admin", "system"], effect: "commit", method: "not_cod" },
  "paid>cancelled": { actors: ["admin"], effect: "release_unsold", method: "not_cod" },
  "fulfilled_unpaid>cancelled": {
    actors: ["admin"],
    effect: "release_unsold",
    method: "cod",
    operation: "cod_closure",
  },
};

/*
 * The table before cash on delivery (plan 2026-10-17), typed out again: an order that is not COD (method `null` or an
 * online code) must get exactly these answers for the five old statuses.
 */
const LEGACY_STATUSES = ["awaiting_payment", "paid", "fulfilled", "cancelled", "expired"] as const;
const LEGACY_PLAN: Readonly<
  Record<string, { actors: readonly OrderActor[]; effect: StockEffect }>
> = {
  "(new)>awaiting_payment": { actors: ["customer", "guest"], effect: "reserve" },
  "awaiting_payment>paid": { actors: ["admin", "system"], effect: "commit" },
  "awaiting_payment>cancelled": { actors: ["customer", "guest", "admin"], effect: "release" },
  "awaiting_payment>expired": { actors: ["system"], effect: "release" },
  "paid>fulfilled": { actors: ["admin", "system"], effect: "commit" },
  "paid>cancelled": { actors: ["admin"], effect: "release_unsold" },
};

/** The stored `sales_order.payment_method` values the matrix tries: none, `cod`, an online code and a near miss. */
const METHODS = [null, "cod", "monobank", "COD"] as const;
const OPERATIONS = [undefined, "cod_settlement", "cod_closure"] as const;

const methodFits = (constraint: PaymentMethodConstraint, method: string | null): boolean =>
  constraint === "any" || (constraint === "cod") === (method === "cod");

const asStatus = (start: Start): OrderStatus | null => (start === "(new)" ? null : start);

const INVALID = { ok: false, reason: "invalid_transition" };
const NOT_FOR_ACTOR = { ok: false, reason: "not_allowed_for_actor" };

describe("the status vocabulary", () => {
  it("has the six statuses and four actors of the plan and ADR 0063", () => {
    expect([...ORDER_STATUSES]).toEqual([
      "awaiting_payment",
      "paid",
      "fulfilled",
      "cancelled",
      "expired",
      "fulfilled_unpaid",
    ]);
    expect([...ORDER_ACTORS]).toEqual(["customer", "guest", "admin", "system"]);
    expect(Object.isFrozen(ORDER_STATUSES)).toBe(true);
    expect(Object.isFrozen(ORDER_ACTORS)).toBe(true);
  });

  it("has the two named operations of the ADR 0063 review", () => {
    expect([...ORDER_OPERATIONS]).toEqual(["cod_settlement", "cod_closure"]);
    expect(Object.isFrozen(ORDER_OPERATIONS)).toBe(true);
  });

  it("fulfilled, cancelled and expired are terminal, the others (also fulfilled_unpaid) are not", () => {
    expect(ORDER_STATUSES.filter((status) => isTerminalStatus(status))).toEqual([
      "fulfilled",
      "cancelled",
      "expired",
    ]);
  });

  it("an unknown status is a bug (RangeError)", () => {
    expect(() => isTerminalStatus("shipped" as OrderStatus)).toThrow(RangeError);
  });
});

describe("the transition table as data", () => {
  it("has exactly the rows of the plan, each with its actors, stock effect, method and operation", () => {
    const actual = Object.fromEntries(
      ORDER_TRANSITIONS.map((rule) => [
        `${rule.from ?? "(new)"}>${rule.to}`,
        {
          actors: [...rule.actors],
          effect: rule.stockEffect,
          method: rule.method,
          ...(rule.operation === null ? {} : { operation: rule.operation }),
        },
      ]),
    );
    expect(actual).toEqual(PLAN);
    expect(ORDER_TRANSITIONS).toHaveLength(Object.keys(PLAN).length);
  });

  it("is deeply frozen", () => {
    expect(Object.isFrozen(ORDER_TRANSITIONS)).toBe(true);
    for (const rule of ORDER_TRANSITIONS) {
      expect(Object.isFrozen(rule)).toBe(true);
      expect(Object.isFrozen(rule.actors)).toBe(true);
    }
  });

  it("never leaves a terminal status", () => {
    for (const rule of ORDER_TRANSITIONS) {
      if (rule.from !== null) {
        expect(isTerminalStatus(rule.from), `${rule.from}>${rule.to}`).toBe(false);
      }
    }
  });
});

describe("decideTransition over the whole matrix (start x target x actor x method x operation)", () => {
  const cases = START_STATES.flatMap((start) =>
    ORDER_STATUSES.flatMap((target) =>
      ORDER_ACTORS.flatMap((actor) =>
        METHODS.flatMap((method) =>
          OPERATIONS.map((operation) => ({ start, target, actor, method, operation })),
        ),
      ),
    ),
  );

  it("covers 7 x 6 x 4 x 4 x 3 = 2016 combinations", () => {
    expect(cases).toHaveLength(2016);
  });

  it("answers every combination as the literal table says", () => {
    for (const { start, target, actor, method, operation } of cases) {
      const key = `${start}>${target} by ${actor}, ${String(method)}, ${String(operation)}`;
      const rule = PLAN[`${start}>${target}`];
      const decision = decideTransition(asStatus(start), target, actor, method, operation);
      if (rule === undefined || !methodFits(rule.method, method) || rule.operation !== operation) {
        expect(decision, key).toEqual(INVALID);
      } else if (rule.actors.includes(actor)) {
        expect(decision, key).toEqual({
          ok: true,
          from: asStatus(start),
          to: target,
          stockEffect: rule.effect,
        });
      } else {
        expect(decision, key).toEqual(NOT_FOR_ACTOR);
      }
    }
  });

  it("an order that is not COD (method null or an online code) answers exactly as before ADR 0063", () => {
    const legacyStarts = ["(new)", ...LEGACY_STATUSES] as const;
    for (const start of legacyStarts) {
      for (const target of LEGACY_STATUSES) {
        for (const actor of ORDER_ACTORS) {
          const rule = LEGACY_PLAN[`${start}>${target}`];
          const expected =
            rule === undefined
              ? INVALID
              : rule.actors.includes(actor)
                ? { ok: true, from: asStatus(start), to: target, stockEffect: rule.effect }
                : NOT_FOR_ACTOR;
          const key = `${start}>${target} by ${actor}`;
          expect(decideTransition(asStatus(start), target, actor, null), key).toEqual(expected);
          expect(decideTransition(asStatus(start), target, actor, "monobank"), key).toEqual(
            expected,
          );
        }
      }
    }
  });
});

describe("decideTransition for cash on delivery (ADR 0063 §2 and its review)", () => {
  it("an admin dispatches, settles (cod_settlement) and closes (cod_closure) a COD order", () => {
    expect(decideTransition("awaiting_payment", "fulfilled_unpaid", "admin", "cod")).toEqual({
      ok: true,
      from: "awaiting_payment",
      to: "fulfilled_unpaid",
      stockEffect: "commit_all",
    });
    expect(
      decideTransition("fulfilled_unpaid", "fulfilled", "admin", "cod", "cod_settlement"),
    ).toEqual({ ok: true, from: "fulfilled_unpaid", to: "fulfilled", stockEffect: "none" });
    expect(
      decideTransition("fulfilled_unpaid", "cancelled", "admin", "cod", "cod_closure"),
    ).toEqual({
      ok: true,
      from: "fulfilled_unpaid",
      to: "cancelled",
      stockEffect: "release_unsold",
    });
  });

  it("nobody but an admin dispatches, settles or closes", () => {
    for (const actor of ["customer", "guest", "system"] as const) {
      for (const [from, to, operation] of [
        ["awaiting_payment", "fulfilled_unpaid", undefined],
        ["fulfilled_unpaid", "fulfilled", "cod_settlement"],
        ["fulfilled_unpaid", "cancelled", "cod_closure"],
      ] as const) {
        expect(
          decideTransition(from, to, actor, "cod", operation),
          `${from}>${to} by ${actor}`,
        ).toEqual(NOT_FOR_ACTOR);
      }
    }
  });

  it("settlement and closure are refused without their named operation (generic fulfil and cancel)", () => {
    for (const actor of ORDER_ACTORS) {
      expect(decideTransition("fulfilled_unpaid", "fulfilled", actor, "cod"), actor).toEqual(
        INVALID,
      );
      expect(decideTransition("fulfilled_unpaid", "cancelled", actor, "cod"), actor).toEqual(
        INVALID,
      );
      expect(
        decideTransition("fulfilled_unpaid", "fulfilled", actor, "cod", "cod_closure"),
        actor,
      ).toEqual(INVALID);
      expect(
        decideTransition("fulfilled_unpaid", "cancelled", actor, "cod", "cod_settlement"),
        actor,
      ).toEqual(INVALID);
    }
  });

  it("a named operation never opens a generic transition", () => {
    for (const operation of ORDER_OPERATIONS) {
      expect(decideTransition("awaiting_payment", "paid", "admin", null, operation)).toEqual(
        INVALID,
      );
      expect(decideTransition("paid", "fulfilled", "admin", null, operation)).toEqual(INVALID);
      expect(decideTransition("paid", "cancelled", "admin", null, operation)).toEqual(INVALID);
      expect(
        decideTransition("awaiting_payment", "fulfilled_unpaid", "admin", "cod", operation),
      ).toEqual(INVALID);
      expect(
        decideTransition("awaiting_payment", "cancelled", "customer", "cod", operation),
      ).toEqual(INVALID);
    }
  });

  it("a COD order keeps the shared steps: placement, cancellation and expiry before dispatch", () => {
    expect(decideTransition(null, "awaiting_payment", "guest", "cod").ok).toBe(true);
    expect(decideTransition("awaiting_payment", "cancelled", "customer", "cod").ok).toBe(true);
    expect(decideTransition("awaiting_payment", "cancelled", "admin", "cod").ok).toBe(true);
    expect(decideTransition("awaiting_payment", "expired", "system", "cod")).toEqual({
      ok: true,
      from: "awaiting_payment",
      to: "expired",
      stockEffect: "release",
    });
  });

  it("a COD order is never paid online or by hand, and never goes through paid", () => {
    for (const actor of ORDER_ACTORS) {
      for (const [from, to] of [
        ["awaiting_payment", "paid"],
        ["paid", "fulfilled"],
        ["paid", "cancelled"],
      ] as const) {
        expect(decideTransition(from, to, actor, "cod"), `${from}>${to} by ${actor}`).toEqual(
          INVALID,
        );
      }
    }
  });

  it("an order that is not COD never enters or leaves fulfilled_unpaid, whoever asks", () => {
    for (const actor of ORDER_ACTORS) {
      for (const method of [null, "monobank", "COD", "cod "] as const) {
        for (const [from, to, operation] of [
          ["awaiting_payment", "fulfilled_unpaid", undefined],
          ["fulfilled_unpaid", "fulfilled", "cod_settlement"],
          ["fulfilled_unpaid", "cancelled", "cod_closure"],
        ] as const) {
          expect(
            decideTransition(from, to, actor, method, operation),
            `${from}>${to} by ${actor}, ${String(method)}`,
          ).toEqual(INVALID);
        }
      }
    }
  });

  it("fulfilled_unpaid has no other way out: no payment, expiry or return to awaiting payment", () => {
    for (const actor of ORDER_ACTORS) {
      for (const to of ["paid", "expired", "awaiting_payment", "fulfilled_unpaid"] as const) {
        for (const operation of OPERATIONS) {
          expect(
            decideTransition("fulfilled_unpaid", to, actor, "cod", operation),
            `${to} by ${actor}`,
          ).toEqual(INVALID);
        }
      }
    }
    expect(decideTransition("paid", "fulfilled_unpaid", "admin", "cod").ok).toBe(false);
    expect(decideTransition(null, "fulfilled_unpaid", "admin", "cod").ok).toBe(false);
  });
});

describe("decideTransition, other rules", () => {
  it("a pair that is not in the table is invalid whoever asks, even an admin or the system", () => {
    for (const actor of ORDER_ACTORS) {
      expect(decideTransition("fulfilled", "paid", actor, null)).toEqual(INVALID);
      expect(decideTransition("cancelled", "paid", actor, null)).toEqual(INVALID);
      expect(decideTransition("paid", "awaiting_payment", actor, null)).toEqual(INVALID);
      expect(decideTransition("paid", "paid", actor, null)).toEqual(INVALID);
      expect(decideTransition(null, "paid", actor, null)).toEqual(INVALID);
    }
  });

  it("a customer can cancel only before payment; only the system expires; only an admin cancels a paid order", () => {
    expect(decideTransition("awaiting_payment", "cancelled", "customer", null).ok).toBe(true);
    expect(decideTransition("awaiting_payment", "cancelled", "guest", null).ok).toBe(true);
    expect(decideTransition("paid", "cancelled", "customer", null)).toEqual(NOT_FOR_ACTOR);
    expect(decideTransition("paid", "cancelled", "guest", null)).toEqual(NOT_FOR_ACTOR);
    expect(decideTransition("paid", "cancelled", "system", null)).toEqual(NOT_FOR_ACTOR);
    expect(decideTransition("paid", "cancelled", "admin", null).ok).toBe(true);
    for (const actor of ["customer", "guest", "admin"] as const) {
      expect(decideTransition("awaiting_payment", "expired", actor, null)).toEqual(NOT_FOR_ACTOR);
    }
    expect(decideTransition("awaiting_payment", "expired", "system", null).ok).toBe(true);
  });

  it("a customer or guest can not mark an order paid or fulfilled", () => {
    for (const actor of ["customer", "guest"] as const) {
      expect(decideTransition("awaiting_payment", "paid", actor, null).ok).toBe(false);
      expect(decideTransition("paid", "fulfilled", actor, null).ok).toBe(false);
    }
  });

  it("treats unknown statuses, actors and a missing target as bugs (RangeError)", () => {
    expect(() => decideTransition("shipped" as OrderStatus, "paid", "admin", null)).toThrow(
      RangeError,
    );
    expect(() => decideTransition("paid", "shipped" as OrderStatus, "admin", null)).toThrow(
      RangeError,
    );
    expect(() => decideTransition("paid", "fulfilled", "root" as OrderActor, null)).toThrow(
      RangeError,
    );
    expect(() => decideTransition("paid", null as unknown as OrderStatus, "admin", null)).toThrow(
      RangeError,
    );
    expect(() => decideTransition(undefined as unknown as null, "paid", "admin", null)).toThrow(
      RangeError,
    );
    expect(() => decideTransition("__proto__" as OrderStatus, "paid", "admin", null)).toThrow(
      RangeError,
    );
  });

  it("requires the payment method: a missing one is a bug, never read as 'not COD' (RangeError)", () => {
    expect(() =>
      decideTransition("awaiting_payment", "paid", "admin", undefined as unknown as null),
    ).toThrow(RangeError);
    const untyped = decideTransition as (...args: unknown[]) => unknown;
    expect(() => untyped("awaiting_payment", "paid", "admin")).toThrow(RangeError);
    expect(() => untyped("awaiting_payment", "paid", "admin", 7)).toThrow(RangeError);
    expect(() => untyped("awaiting_payment", "paid", "admin", {})).toThrow(RangeError);
  });

  it("treats an unknown operation as a bug (RangeError)", () => {
    expect(() =>
      decideTransition("fulfilled_unpaid", "fulfilled", "admin", "cod", "settle" as OrderOperation),
    ).toThrow(RangeError);
    expect(() =>
      decideTransition("paid", "fulfilled", "admin", null, null as unknown as OrderOperation),
    ).toThrow(RangeError);
  });

  it("returns a frozen decision", () => {
    expect(Object.isFrozen(decideTransition("awaiting_payment", "paid", "admin", null))).toBe(true);
    expect(Object.isFrozen(decideTransition("paid", "paid", "admin", null))).toBe(true);
    expect(
      Object.isFrozen(decideTransition("awaiting_payment", "fulfilled_unpaid", "admin", "cod")),
    ).toBe(true);
  });
});

describe("stockEffectOf", () => {
  it("gives the stock effect of every transition in the table", () => {
    for (const [key, rule] of Object.entries(PLAN)) {
      const [from, to] = key.split(">") as [Start, OrderStatus];
      expect(stockEffectOf(asStatus(from), to), key).toBe(rule.effect);
    }
  });

  it("cancelling a paid or dispatched COD order releases only what is still unsold (ADR 0022, 0063)", () => {
    expect(stockEffectOf("paid", "cancelled")).toBe("release_unsold");
    expect(stockEffectOf("fulfilled_unpaid", "cancelled")).toBe("release_unsold");
    expect(
      ORDER_TRANSITIONS.filter((entry) => entry.stockEffect === "release_unsold").map(
        (entry) => `${String(entry.from)}>${entry.to}`,
      ),
    ).toEqual(["paid>cancelled", "fulfilled_unpaid>cancelled"]);
  });

  it("COD dispatch commits every reservation and COD settlement never touches stock (ADR 0063)", () => {
    expect(stockEffectOf("awaiting_payment", "fulfilled_unpaid")).toBe("commit_all");
    expect(stockEffectOf("fulfilled_unpaid", "fulfilled")).toBe("none");
    const effectsOf = (effect: StockEffect) =>
      ORDER_TRANSITIONS.filter((entry) => entry.stockEffect === effect).map(
        (entry) => `${String(entry.from)}>${entry.to}`,
      );
    expect(effectsOf("commit_all")).toEqual(["awaiting_payment>fulfilled_unpaid"]);
    expect(effectsOf("none")).toEqual(["fulfilled_unpaid>fulfilled"]);
  });

  it("names the refusals of commit_all: a reservation that is not active is not a stock shortage", () => {
    expect([...COMMIT_ALL_REFUSALS]).toEqual(["reservation_not_active", "awaiting_stock"]);
    expect(Object.isFrozen(COMMIT_ALL_REFUSALS)).toBe(true);
  });

  it("refuses to guess for a pair that is not in the table (RangeError)", () => {
    expect(() => stockEffectOf("paid", "awaiting_payment")).toThrow(RangeError);
    expect(() => stockEffectOf("cancelled", "cancelled")).toThrow(RangeError);
    expect(() => stockEffectOf(null, "paid")).toThrow(RangeError);
  });

  it("matches decideTransition for every pair the table allows", () => {
    for (const start of START_STATES) {
      for (const target of ORDER_STATUSES) {
        const rule = PLAN[`${start}>${target}`];
        if (rule === undefined) continue;
        const method = rule.method === "cod" ? "cod" : null;
        const actor = rule.actors[0] ?? "admin";
        const decision = decideTransition(asStatus(start), target, actor, method, rule.operation);
        expect(decision.ok && decision.stockEffect).toBe(rule.effect);
      }
    }
  });
});
