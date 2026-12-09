import { describe, expect, it } from "vitest";
import { cartLineStockHint, decideReserve, isLineOnHand } from "./index.js";
import type { StockFlags, StockLevel } from "./index.js";

const tracked: StockFlags = { trackInventory: true, allowBackorder: false };
const level = (onHand: number, reserved = 0): StockLevel => ({ onHand, reserved });

describe("cartLineStockHint (cart plan 2026-11-02, owner 2026-12-08: what the checkout would say, with the exact count)", () => {
  it.each<
    [string, StockLevel | null, number, { insufficientStock: boolean; maxQuantity: number | null }]
  >([
    ["enough stock", level(22), 3, { insufficientStock: false, maxQuantity: null }],
    ["exactly enough", level(22), 22, { insufficientStock: false, maxQuantity: null }],
    ["one too many", level(22), 23, { insufficientStock: true, maxQuantity: 22 }],
    ["999 of 22: the exact count", level(22), 999, { insufficientStock: true, maxQuantity: 22 }],
    ["96 of 22", level(22), 96, { insufficientStock: true, maxQuantity: 22 }],
    ["8 of 3", level(3), 8, { insufficientStock: true, maxQuantity: 3 }],
    ["a large count", level(500), 999, { insufficientStock: true, maxQuantity: 500 }],
    ["stock 0", level(0), 1, { insufficientStock: true, maxQuantity: 0 }],
    ["no level row", null, 1, { insufficientStock: true, maxQuantity: 0 }],
    ["reserved stock lowers it", level(10, 8), 3, { insufficientStock: true, maxQuantity: 2 }],
    [
      "reserved stock leaves enough",
      level(10, 8),
      2,
      { insufficientStock: false, maxQuantity: null },
    ],
    [
      "reserved above on hand (backorder history)",
      level(2, 5),
      1,
      { insufficientStock: true, maxQuantity: 0 },
    ],
  ])("%s", (_name, stock, quantity, expected) => {
    expect(cartLineStockHint(tracked, stock, quantity)).toEqual(expected);
  });

  it("backorder and untracked variants are never short", () => {
    expect(
      cartLineStockHint({ trackInventory: true, allowBackorder: true }, level(0), 999),
    ).toEqual({ insufficientStock: false, maxQuantity: null });
    expect(cartLineStockHint({ trackInventory: false, allowBackorder: false }, null, 999)).toEqual({
      insufficientStock: false,
      maxQuantity: null,
    });
  });

  it("agrees with decideReserve (the checkout's rule) and gives the reservable count on every small case", () => {
    for (const trackInventory of [true, false]) {
      for (const allowBackorder of [true, false]) {
        for (let onHand = 0; onHand <= 6; onHand++) {
          for (let reserved = 0; reserved <= 6; reserved++) {
            for (let quantity = 1; quantity <= 8; quantity++) {
              const flags = { trackInventory, allowBackorder };
              const decision = decideReserve(level(onHand, reserved), flags, quantity);
              const hint = cartLineStockHint(flags, level(onHand, reserved), quantity);
              const short = !decision.ok && decision.reason === "insufficient_stock";
              expect(hint).toEqual({
                insufficientStock: short,
                maxQuantity: short ? Math.max(0, onHand - reserved) : null,
              });
            }
          }
        }
      }
    }
  });

  describe("with the variant's order limit (ADR 0072): a short line is never told to go above the limit", () => {
    it.each<[string, StockLevel, number, number | null, number | null]>([
      ["limit below the reservable count", level(22), 96, 10, 10],
      ["limit equal to the reservable count", level(22), 96, 22, 22],
      ["limit above the reservable count", level(22), 96, 50, 22],
      ["no limit: the reservable count, as before", level(22), 96, null, 22],
      ["the global ceiling as a limit", level(500), 999, 999, 500],
      ["stock 0 stays 0 whatever the limit", level(0), 5, 3, 0],
      ["reserved stock below the limit", level(10, 8), 3, 5, 2],
    ])("%s", (_name, stock, quantity, limit, expected) => {
      expect(cartLineStockHint(tracked, stock, quantity, limit)).toEqual({
        insufficientStock: true,
        maxQuantity: expected,
      });
    });

    it("the limit alone never makes a line short: insufficientStock stays about stock", () => {
      expect(cartLineStockHint(tracked, level(50), 8, 3)).toEqual({
        insufficientStock: false,
        maxQuantity: null,
      });
      expect(
        cartLineStockHint({ trackInventory: true, allowBackorder: true }, level(0), 8, 3),
      ).toEqual({ insufficientStock: false, maxQuantity: null });
      expect(
        cartLineStockHint({ trackInventory: false, allowBackorder: false }, null, 8, 3),
      ).toEqual({ insufficientStock: false, maxQuantity: null });
    });

    it("throws on a corrupt limit like effectiveLineLimit does", () => {
      expect(() => cartLineStockHint(tracked, level(1), 5, 0)).toThrow(RangeError);
      expect(() => cartLineStockHint(tracked, level(1), 5, 1000)).toThrow(RangeError);
      expect(() => cartLineStockHint(tracked, level(1), 5, 2.5)).toThrow(RangeError);
    });
  });

  it("throws on corrupt data and bad input like the inventory rules do", () => {
    expect(() => cartLineStockHint(tracked, level(-1), 1)).toThrow(RangeError);
    expect(() => cartLineStockHint(tracked, level(1), 0)).toThrow(RangeError);
    expect(() => cartLineStockHint(tracked, level(1), 1.5)).toThrow(RangeError);
  });
});

describe("isLineOnHand (ADR 0063 §7: a cash-on-delivery order has no backordered line)", () => {
  const backorder: StockFlags = { trackInventory: true, allowBackorder: true };
  const untracked: StockFlags = { trackInventory: false, allowBackorder: false };

  it.each<[string, StockFlags, StockLevel | null, number, boolean]>([
    ["enough unreserved stock", tracked, level(10, 2), 7, true],
    ["exactly the unreserved stock", tracked, level(10, 2), 8, true],
    ["one more than the unreserved stock", tracked, level(10, 2), 9, false],
    ["a backorder variant within stock", backorder, level(5), 5, true],
    ["a backorder variant beyond stock", backorder, level(5), 6, false],
    ["a backorder variant already oversold", backorder, level(2, 4), 1, false],
    ["a backorder variant without a level row", backorder, null, 1, false],
    ["a tracked variant without a level row", tracked, null, 1, false],
    ["an untracked variant: nothing to hold", untracked, null, 1_000, true],
  ])("%s", (_name, flags, stock, quantity, expected) => {
    expect(isLineOnHand(flags, stock, quantity)).toBe(expected);
  });

  it("agrees with decideReserve without backorder on the same facts", () => {
    for (const quantity of [1, 2, 3, 4]) {
      const decision = decideReserve(level(5, 2), tracked, quantity);
      expect(isLineOnHand({ ...tracked, allowBackorder: true }, level(5, 2), quantity)).toBe(
        decision.ok,
      );
    }
  });

  it("throws on corrupt facts, like the other stock decisions", () => {
    expect(() => isLineOnHand(tracked, level(-1), 1)).toThrow(RangeError);
    expect(() => isLineOnHand(tracked, level(1), 0)).toThrow(RangeError);
    expect(() => isLineOnHand(tracked, level(1), 1.5)).toThrow(RangeError);
  });
});
