import { describe, expect, it } from "vitest";
import { STUB_ONLY_COD_SHIPPING_PROVIDERS } from "@fluxkit/config";
import { CodCarrierPolicy } from "./cod-carrier-policy.js";

describe("effective cash-on-delivery capability", () => {
  const policy = new CodCarrierPolicy(STUB_ONLY_COD_SHIPPING_PROVIDERS);
  const ordinaryCod = { currencies: ["UAH"] };

  it("blocks Nova Post even if a port claims ordinary COD support", () => {
    expect(STUB_ONLY_COD_SHIPPING_PROVIDERS).toEqual(["nova_post"]);
    expect(Object.isFrozen(STUB_ONLY_COD_SHIPPING_PROVIDERS)).toBe(true);
    expect(policy.capability({ code: "nova_post", cashOnDelivery: ordinaryCod })).toBeUndefined();
  });

  it("allows older COD carriers but does not let a plugin opt into unpinned collection", () => {
    expect(policy.capability({ code: "fake", cashOnDelivery: ordinaryCod })).toBe(ordinaryCod);
    expect(
      policy.capability({
        code: "plug_in",
        cashOnDelivery: { ...ordinaryCod, requiresBankProfile: true },
      }),
    ).toBeUndefined();
    expect(policy.capability({ code: "freight_only" })).toBeUndefined();
    expect(policy.capability(undefined)).toBeUndefined();
  });
  it("only an isolated test policy allows a scoped, profile-backed fixture protocol", () => {
    const scoped = new CodCarrierPolicy([]);
    expect(scoped.capability({ code: "nova_post", cashOnDelivery: ordinaryCod })).toBeUndefined();
    const profile = { ...ordinaryCod, requiresBankProfile: true as const };
    expect(scoped.capability({ code: "nova_post", cashOnDelivery: profile })).toBeUndefined();
    const fixture = { ...profile, maxAmountMinor: 50_000, acceptsRoute: () => true };
    expect(scoped.capability({ code: "nova_post", cashOnDelivery: fixture })).toBe(fixture);
    expect(policy.capability({ code: "nova_post", cashOnDelivery: fixture })).toBeUndefined();
  });
});
