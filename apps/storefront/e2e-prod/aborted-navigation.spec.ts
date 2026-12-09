import type { Page } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import { gotoAfterAbortedNavigation } from "./support/aborted-navigation.ts";

const interrupted = new Error(
  'page.goto: Navigation to "https://smoke.invalid/en/order/X" is interrupted by another navigation to "chrome-error://chromewebdata/"',
);

const order = "https://smoke.invalid/en/order/X";
const sameTarget = new Error(
  `page.goto: Navigation to "${order}" is interrupted by another navigation to "${order}"`,
);

function pageWith(
  goto: ReturnType<typeof vi.fn>,
  waitForURL: ReturnType<typeof vi.fn> = vi.fn(),
): Page {
  return { goto, waitForURL } as unknown as Page;
}

describe("gotoAfterAbortedNavigation", () => {
  it("navigates again once when the aborted provider navigation interrupts it", async () => {
    const goto = vi.fn().mockRejectedValueOnce(interrupted).mockResolvedValueOnce(null);
    await gotoAfterAbortedNavigation(pageWith(goto), "/en/order/X");
    expect(goto).toHaveBeenCalledTimes(2);
  });

  it("fails when the second navigation is interrupted too", async () => {
    const goto = vi.fn().mockRejectedValue(interrupted);
    await expect(gotoAfterAbortedNavigation(pageWith(goto), "/en/order/X")).rejects.toBe(
      interrupted,
    );
    expect(goto).toHaveBeenCalledTimes(2);
  });

  it("waits for the storefront's own navigation to the same order page instead of navigating again", async () => {
    const goto = vi.fn().mockRejectedValueOnce(sameTarget);
    const waitForURL = vi.fn().mockResolvedValueOnce(undefined);
    await gotoAfterAbortedNavigation(pageWith(goto, waitForURL), "/en/order/X");
    expect(goto).toHaveBeenCalledTimes(1);
    expect(waitForURL).toHaveBeenCalledWith(order, { waitUntil: "load" });
  });

  it("does not retry any other navigation error", async () => {
    const failure = new Error("page.goto: net::ERR_CONNECTION_RESET");
    const goto = vi.fn().mockRejectedValue(failure);
    await expect(gotoAfterAbortedNavigation(pageWith(goto), "/en/order/X")).rejects.toBe(failure);
    expect(goto).toHaveBeenCalledTimes(1);
  });
});
