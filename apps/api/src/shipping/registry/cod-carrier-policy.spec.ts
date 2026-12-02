import { describe, expect, it } from "vitest";
import { STUB_ONLY_COD_SHIPPING_PROVIDERS } from "@fluxkit/config";
import { effectiveCodCapability } from "./cod-carrier-policy.js";

describe("effective cash-on-delivery capability", () => {
  const ordinaryCod = { currencies: ["UAH"] };

  it("blocks Nova Post even if a port claims ordinary COD support", () => {
    expect(STUB_ONLY_COD_SHIPPING_PROVIDERS).toEqual(["nova_post"]);
    expect(Object.isFrozen(STUB_ONLY_COD_SHIPPING_PROVIDERS)).toBe(true);
    expect(
      effectiveCodCapability({ code: "nova_post", cashOnDelivery: ordinaryCod }),
    ).toBeUndefined();
  });

  it("allows older COD carriers but does not let a plugin opt into unpinned collection", () => {
    expect(effectiveCodCapability({ code: "fake", cashOnDelivery: ordinaryCod })).toBe(ordinaryCod);
    expect(
      effectiveCodCapability({
        code: "plug_in",
        cashOnDelivery: { ...ordinaryCod, requiresBankProfile: true },
      }),
    ).toBeUndefined();
    expect(effectiveCodCapability({ code: "freight_only" })).toBeUndefined();
    expect(effectiveCodCapability(undefined)).toBeUndefined();
  });
});
