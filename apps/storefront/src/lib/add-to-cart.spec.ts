import { describe, expect, it } from "vitest";
import {
  MAX_LINE_QUANTITY,
  addQuantityRefusal,
  addRoom,
  effectiveLineLimit,
  lineRoom,
  quantityLimitRefusal,
} from "./add-to-cart";

describe("addRoom (the cart line's stock hint, plan 2026-11-03)", () => {
  const line = (
    quantity: number,
    insufficientStock = false,
    maxQuantity: number | null = null,
  ) => ({
    quantity,
    insufficientStock,
    maxQuantity,
  });

  it("is the line limit without a line or without a stock hint", () => {
    expect(addRoom(undefined, MAX_LINE_QUANTITY)).toEqual({
      inCart: 0,
      room: MAX_LINE_QUANTITY,
      stock: null,
    });
    expect(addRoom(line(990), MAX_LINE_QUANTITY)).toEqual({ inCart: 990, room: 9, stock: null });
  });

  it("allows nothing more when the cart already holds more than the shop has (with or without a count)", () => {
    expect(addRoom(line(8, true, 3), MAX_LINE_QUANTITY)).toEqual({
      inCart: 8,
      room: 0,
      stock: { available: 3 },
    });
    expect(addRoom(line(999, true, null), MAX_LINE_QUANTITY)).toEqual({
      inCart: 999,
      room: 0,
      stock: { available: null },
    });
  });

  it("never offers more than the count the API gave, minus the cart's quantity", () => {
    // Not a state the API answers today (a count only comes with the flag, below the line's quantity); the cap holds anyway.
    expect(addRoom(line(1, true, 4), MAX_LINE_QUANTITY).room).toBe(3);
  });
});

describe("lineRoom", () => {
  it("is what one more add may still put on the line", () => {
    expect(lineRoom(0, MAX_LINE_QUANTITY)).toBe(MAX_LINE_QUANTITY);
    expect(lineRoom(990, MAX_LINE_QUANTITY)).toBe(9);
    expect(lineRoom(999, MAX_LINE_QUANTITY)).toBe(0);
    expect(lineRoom(1200, MAX_LINE_QUANTITY)).toBe(0);
  });
});

describe("addQuantityRefusal (review SQ-02: the limit message names what is already in the cart)", () => {
  it("lets an add through when the line has room for it", () => {
    expect(addQuantityRefusal(1, 0, MAX_LINE_QUANTITY)).toBeNull();
    expect(addQuantityRefusal(9, 990, MAX_LINE_QUANTITY)).toBeNull();
    expect(addQuantityRefusal(999, 0, MAX_LINE_QUANTITY)).toBeNull();
  });

  it("refuses 1 more on a line of 999 with the cart's quantity, not the bare limit", () => {
    expect(addQuantityRefusal(1, 999, MAX_LINE_QUANTITY)).toEqual({
      messageKey: "product.quantity.atLimit",
      values: { count: 999, max: MAX_LINE_QUANTITY, room: 0 },
    });
  });

  it("refuses more than the room left and says how many can still be added", () => {
    expect(addQuantityRefusal(10, 990, MAX_LINE_QUANTITY)).toEqual({
      messageKey: "product.quantity.overLimit",
      values: { count: 990, max: MAX_LINE_QUANTITY, room: 9 },
    });
  });
});

describe("quantityLimitRefusal (PR 213 review m1: never word a stale cart quantity as fact)", () => {
  it("keeps the API's text when the cart was not read again", () => {
    expect(quantityLimitRefusal(1, undefined, MAX_LINE_QUANTITY)).toBeNull();
  });

  it("names the quantity read again after the refusal (another tab raised the line to 999)", () => {
    expect(quantityLimitRefusal(1, 999, MAX_LINE_QUANTITY)).toEqual({
      messageKey: "product.quantity.atLimit",
      values: { count: 999, max: MAX_LINE_QUANTITY, room: 0 },
    });
  });

  it("says nothing the fresh cart contradicts (the add would fit now)", () => {
    expect(quantityLimitRefusal(1, 5, MAX_LINE_QUANTITY)).toBeNull();
  });
});

describe("the variant's own order limit (ADR 0072)", () => {
  it("is the variant's limit when it has one, else the line limit of 999", () => {
    expect(effectiveLineLimit(null)).toBe(MAX_LINE_QUANTITY);
    expect(effectiveLineLimit(3)).toBe(3);
    expect(effectiveLineLimit(1)).toBe(1);
    expect(effectiveLineLimit(999)).toBe(999);
  });

  it("leaves room only up to the limit, and none on a line already over it", () => {
    expect(lineRoom(0, 3)).toBe(3);
    expect(lineRoom(2, 3)).toBe(1);
    expect(lineRoom(3, 3)).toBe(0);
    expect(lineRoom(5, 3)).toBe(0);
    expect(addRoom(undefined, 3)).toEqual({ inCart: 0, room: 3, stock: null });
    expect(addRoom({ quantity: 2, insufficientStock: false, maxQuantity: null }, 3).room).toBe(1);
  });

  it("takes the smaller of the limit and the stock count", () => {
    expect(addRoom({ quantity: 1, insufficientStock: true, maxQuantity: 10 }, 3).room).toBe(2);
    expect(addRoom({ quantity: 1, insufficientStock: true, maxQuantity: 2 }, 3).room).toBe(1);
  });

  it("words a refusal with the variant's limit as the maximum", () => {
    expect(addQuantityRefusal(3, 0, 3)).toBeNull();
    expect(addQuantityRefusal(4, 0, 3)).toEqual({
      messageKey: "product.quantity.overLimit",
      values: { count: 0, max: 3, room: 3 },
    });
    expect(addQuantityRefusal(2, 2, 3)).toEqual({
      messageKey: "product.quantity.overLimit",
      values: { count: 2, max: 3, room: 1 },
    });
    expect(addQuantityRefusal(1, 3, 3)).toEqual({
      messageKey: "product.quantity.atLimit",
      values: { count: 3, max: 3, room: 0 },
    });
  });

  it("asks to lower the line when it already holds more than a lowered limit", () => {
    expect(addQuantityRefusal(1, 3, 2)).toEqual({
      messageKey: "cart.limit.exceeded",
      values: { count: 2 },
    });
    expect(quantityLimitRefusal(1, 3, 2)).toEqual({
      messageKey: "cart.limit.exceeded",
      values: { count: 2 },
    });
  });

  it("keeps the API's text when the fresh cart says the add fits the page's limit (the shop lowered it meanwhile)", () => {
    expect(quantityLimitRefusal(1, 2, 3)).toBeNull();
  });
});
