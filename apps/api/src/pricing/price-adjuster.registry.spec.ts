import "reflect-metadata";
import { Global, Injectable, Module, Scope, SetMetadata, type Type } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { PriceAdjuster, type PriceAdjusterPort, type PriceAdjusterResult } from "@fluxkit/api-kit";
import { PRICE_ADJUSTER_METADATA } from "@fluxkit/api-kit/internal";
import { ENABLED_FEATURES } from "../features/enabled-features.js";
import { FixturePromoAdjuster } from "../test/fixtures/features/promo/index.js";
import { PriceAdjusterRegistry } from "./price-adjuster.registry.js";

const UNAVAILABLE: PriceAdjusterResult = { kind: "unavailable" };

function adjusterClass(metadata: { id: string; source: string; order: number }): Type<unknown> {
  @Injectable()
  @PriceAdjuster({ ...metadata, step: "discount" })
  class TestAdjuster implements PriceAdjusterPort {
    evaluate(): Promise<PriceAdjusterResult> {
      return Promise.resolve(UNAVAILABLE);
    }
  }
  return TestAdjuster;
}

async function boot(providers: Type<unknown>[], enabled: readonly string[]) {
  @Global()
  @Module({
    providers: [{ provide: ENABLED_FEATURES, useValue: enabled }],
    exports: [ENABLED_FEATURES],
  })
  class EnabledStub {}
  @Module({ imports: [DiscoveryModule], providers: [...providers, PriceAdjusterRegistry] })
  class Host {}
  const testing = await Test.createTestingModule({ imports: [EnabledStub, Host] }).compile();
  const app = testing.createNestApplication({ logger: false });
  await app.init();
  return { app, registry: app.get(PriceAdjusterRegistry) };
}

describe("price adjuster registry (discounts plan 4.1)", () => {
  it("is empty without adjusters: pricing stays the identity", async () => {
    const { app, registry } = await boot([], ["promo"]);
    expect(registry.list()).toEqual([]);
    expect(registry.forSource("promo")).toEqual([]);
    await app.close();
  });

  it("finds the loaded features' adjusters and sorts them by order, then by ASCII id", async () => {
    const { app, registry } = await boot(
      [
        adjusterClass({ id: "zeta", source: "promo", order: 1 }),
        adjusterClass({ id: "beta", source: "other", order: 5 }),
        adjusterClass({ id: "alpha", source: "promo", order: 5 }),
        FixturePromoAdjuster,
      ],
      ["other", "promo"],
    );
    expect(registry.list().map((entry) => [entry.id, entry.source, entry.order])).toEqual([
      ["promo_fixture", "promo", 0],
      ["zeta", "promo", 1],
      ["alpha", "promo", 5],
      ["beta", "other", 5],
    ]);
    expect(registry.forSource("other").map((entry) => entry.id)).toEqual(["beta"]);
    expect(registry.forSource("coupons")).toEqual([]);
    expect(registry.list()[0]?.adjuster).toBeInstanceOf(FixturePromoAdjuster);
    expect(registry.list()[0]?.step).toBe("discount");
    await app.close();
  });

  it("refuses an adjuster whose source is not an enabled feature", async () => {
    await expect(boot([FixturePromoAdjuster], ["sample"])).rejects.toThrow(
      /names the source "promo", which is not an enabled feature/,
    );
  });

  it("refuses two adjusters with one id", async () => {
    await expect(
      boot(
        [
          adjusterClass({ id: "same", source: "promo", order: 0 }),
          adjusterClass({ id: "same", source: "promo", order: 1 }),
        ],
        ["promo"],
      ),
    ).rejects.toThrow(/id "same" is declared twice/);
  });

  it("refuses metadata written around the decorator, such as another step", async () => {
    @Injectable()
    @SetMetadata(PRICE_ADJUSTER_METADATA, { id: "taxes", source: "promo", step: "tax", order: 0 })
    class TaxAdjuster {
      evaluate(): Promise<PriceAdjusterResult> {
        return Promise.resolve(UNAVAILABLE);
      }
    }
    await expect(boot([TaxAdjuster], ["promo"])).rejects.toThrow(
      /TaxAdjuster declares invalid metadata: .*step must be one of discount/,
    );
  });

  it("refuses a marked class without evaluate, and a request-scoped one", async () => {
    @Injectable()
    @PriceAdjuster({ id: "empty", source: "promo", step: "discount", order: 0 })
    class EmptyAdjuster {}
    await expect(boot([EmptyAdjuster], ["promo"])).rejects.toThrow(
      /EmptyAdjuster \("empty"\) must be a static provider with an evaluate/,
    );

    @Injectable({ scope: Scope.REQUEST })
    @PriceAdjuster({ id: "scoped", source: "promo", step: "discount", order: 0 })
    class ScopedAdjuster {
      evaluate(): Promise<PriceAdjusterResult> {
        return Promise.resolve(UNAVAILABLE);
      }
    }
    await expect(boot([ScopedAdjuster], ["promo"])).rejects.toThrow(
      /ScopedAdjuster \("scoped"\) must be a static provider/,
    );
  });
});
