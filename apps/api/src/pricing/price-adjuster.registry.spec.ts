import "reflect-metadata";
import { Global, Injectable, Module, Scope, SetMetadata, type Type } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { PriceAdjuster, type PriceAdjusterPort, type PriceAdjusterResult } from "@fluxkit/api-kit";
import { PRICE_ADJUSTER_METADATA } from "@fluxkit/api-kit/internal";
import { ENABLED_FEATURE_MODULES } from "../features/enabled-features.js";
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

/** One enabled feature: its name and the providers of its feature module. */
interface FeatureUnderTest {
  name: string;
  providers: Type<unknown>[];
}

/** Boots the registry with each feature mounted as its own module, plus providers of a core module (`coreProviders`). */
async function boot(features: FeatureUnderTest[], coreProviders: Type<unknown>[] = []) {
  const modules = new Map<string, Type<unknown>>(
    features.map((feature) => {
      @Module({ providers: feature.providers })
      class FeatureModule {}
      return [feature.name, FeatureModule];
    }),
  );
  @Global()
  @Module({
    providers: [{ provide: ENABLED_FEATURE_MODULES, useValue: modules }],
    exports: [ENABLED_FEATURE_MODULES],
  })
  class EnabledStub {}
  @Module({
    imports: [DiscoveryModule, ...modules.values()],
    providers: [...coreProviders, PriceAdjusterRegistry],
  })
  class Host {}
  const testing = await Test.createTestingModule({ imports: [EnabledStub, Host] }).compile();
  const app = testing.createNestApplication({ logger: false });
  await app.init();
  return { app, registry: app.get(PriceAdjusterRegistry) };
}

describe("price adjuster registry (discounts plan 4.1)", () => {
  it("is empty without adjusters: pricing stays the identity", async () => {
    const { app, registry } = await boot([{ name: "promo", providers: [] }]);
    expect(registry.list()).toEqual([]);
    expect(registry.forSource("promo")).toEqual([]);
    await app.close();
  });

  it("finds the loaded features' adjusters and sorts them by order, then by ASCII id", async () => {
    const { app, registry } = await boot([
      { name: "loyalty", providers: [adjusterClass({ id: "zeta", source: "loyalty", order: 1 })] },
      { name: "other", providers: [adjusterClass({ id: "beta", source: "other", order: 5 })] },
      { name: "gifts", providers: [adjusterClass({ id: "alpha", source: "gifts", order: 5 })] },
      { name: "promo", providers: [FixturePromoAdjuster] },
    ]);
    expect(registry.list().map((entry) => [entry.id, entry.source, entry.order])).toEqual([
      ["promo_fixture", "promo", 0],
      ["zeta", "loyalty", 1],
      ["alpha", "gifts", 5],
      ["beta", "other", 5],
    ]);
    expect(registry.forSource("other").map((entry) => entry.id)).toEqual(["beta"]);
    expect(registry.forSource("coupons")).toEqual([]);
    expect(registry.list()[0]?.adjuster).toBeInstanceOf(FixturePromoAdjuster);
    expect(registry.list()[0]?.step).toBe("discount");
    await app.close();
  });

  it("refuses an adjuster whose source is not an enabled feature", async () => {
    await expect(boot([{ name: "sample", providers: [FixturePromoAdjuster] }])).rejects.toThrow(
      /names the source "promo", which is not an enabled feature/,
    );
  });

  it("refuses two adjusters with one id", async () => {
    await expect(
      boot([
        { name: "promo", providers: [adjusterClass({ id: "same", source: "promo", order: 0 })] },
        { name: "other", providers: [adjusterClass({ id: "same", source: "other", order: 1 })] },
      ]),
    ).rejects.toThrow(/id "same" is declared twice/);
  });

  it("refuses a second adjuster for one source instead of letting the first one win", async () => {
    await expect(
      boot([
        {
          name: "promo",
          providers: [
            adjusterClass({ id: "first", source: "promo", order: 0 }),
            adjusterClass({ id: "second", source: "promo", order: 1 }),
          ],
        },
      ]),
    ).rejects.toThrow(/source "promo" has a second adjuster \("second"\); one adjuster per source/);
  });

  it("refuses an adjuster declared outside the feature its source names", async () => {
    // Another enabled feature cannot act for "promo".
    await expect(
      boot([
        { name: "promo", providers: [] },
        { name: "other", providers: [FixturePromoAdjuster] },
      ]),
    ).rejects.toThrow(
      /FixturePromoAdjuster \("promo_fixture"\) names the source "promo" but is not declared by the module of the feature "promo"/,
    );
    // Nor can a core module.
    await expect(boot([{ name: "promo", providers: [] }], [FixturePromoAdjuster])).rejects.toThrow(
      /is not declared by the module of the feature "promo"/,
    );
  });

  it("refuses metadata written around the decorator, such as another step", async () => {
    @Injectable()
    @SetMetadata(PRICE_ADJUSTER_METADATA, { id: "taxes", source: "promo", step: "tax", order: 0 })
    class TaxAdjuster {
      evaluate(): Promise<PriceAdjusterResult> {
        return Promise.resolve(UNAVAILABLE);
      }
    }
    await expect(boot([{ name: "promo", providers: [TaxAdjuster] }])).rejects.toThrow(
      /TaxAdjuster declares invalid metadata: .*step must be one of discount/,
    );
  });

  it("refuses a marked class without evaluate, and a request-scoped one", async () => {
    @Injectable()
    @PriceAdjuster({ id: "empty", source: "promo", step: "discount", order: 0 })
    class EmptyAdjuster {}
    await expect(boot([{ name: "promo", providers: [EmptyAdjuster] }])).rejects.toThrow(
      /EmptyAdjuster \("empty"\) must be a static provider with an evaluate/,
    );

    @Injectable({ scope: Scope.REQUEST })
    @PriceAdjuster({ id: "scoped", source: "promo", step: "discount", order: 0 })
    class ScopedAdjuster {
      evaluate(): Promise<PriceAdjusterResult> {
        return Promise.resolve(UNAVAILABLE);
      }
    }
    await expect(boot([{ name: "promo", providers: [ScopedAdjuster] }])).rejects.toThrow(
      /ScopedAdjuster \("scoped"\) must be a static provider/,
    );
  });
});
