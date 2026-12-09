import { describe, expect, it, vi } from "vitest";
import { POINT_PAGE_SIZE, pickupPointSearch } from "./delivery-section";

describe("pickupPointSearch", () => {
  it("passes the lookup's signal, so a superseded point search is cancelled (UX plan 2026-12-09, lane D)", async () => {
    const listShippingPickupPoints = vi.fn(() =>
      Promise.resolve({ ok: true as const, data: { items: [], total: 0 } }),
    );
    const search = pickupPointSearch(
      { listShippingPickupPoints } as never,
      "nova_post",
      "city-ref",
    );
    const controller = new AbortController();
    await search("5", controller.signal);
    await search("", controller.signal);
    expect(listShippingPickupPoints).toHaveBeenNthCalledWith(1, "nova_post", "city-ref", {
      limit: POINT_PAGE_SIZE,
      signal: controller.signal,
      q: "5",
    });
    expect(listShippingPickupPoints).toHaveBeenNthCalledWith(2, "nova_post", "city-ref", {
      limit: POINT_PAGE_SIZE,
      signal: controller.signal,
    });
  });
});
