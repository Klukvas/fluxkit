import { describe, expect, it } from "vitest";
import { couponFormFrozen } from "./coupon-editor-lock";

/**
 * Review m2: a status action (Activate, Deactivate) and a save both end with the coupon read again, and its new revision
 * rebuilds the form. Typing while one of them runs would be lost, so the form is read-only from the moment one starts
 * until the page has the new revision, also when the save's answer was lost (it is read again all the same).
 */
const IDLE = { refreshing: false, statusAction: false, saving: false };

describe("the coupon form's freeze", () => {
  it("is editable when nothing runs", () => {
    expect(couponFormFrozen(IDLE)).toBe(false);
  });

  it("is frozen while an activation or deactivation is being sent (before the coupon is read again)", () => {
    expect(couponFormFrozen({ ...IDLE, statusAction: true })).toBe(true);
  });

  it("is frozen while a save is being sent, whatever its answer turns out to be", () => {
    expect(couponFormFrozen({ ...IDLE, saving: true })).toBe(true);
  });

  it("stays frozen while the page reads the coupon again after an action, a save or a lost answer", () => {
    expect(couponFormFrozen({ ...IDLE, refreshing: true })).toBe(true);
    expect(couponFormFrozen({ refreshing: true, statusAction: true, saving: false })).toBe(true);
  });
});
