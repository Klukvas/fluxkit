import { describe, expect, it } from "vitest";
import { brand } from "./brand";

describe("template brand defaults (upstream-only)", () => {
  // TEMPLATE-DEFAULT CHECK: upstream's values must render exactly the pre-brand-config output (plan principle 2). A fork that
  // fills `config/brand.ts` deletes this upstream-only spec; every other spec passes with a filled config
  // (`vitest.brand-fork.config.ts`, part of `pnpm test`).
  it("template default: text logo, no icon, no theme-color, no og:image", () => {
    expect(brand).toEqual({
      logo: { kind: "text" },
      icons: [],
      appleIcon: null,
      themeColor: false,
      ogImage: null,
    });
  });
});
