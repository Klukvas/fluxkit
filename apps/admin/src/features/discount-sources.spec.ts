import { describe, expect, it } from "vitest";
import { discountSourceLink } from "./discount-sources";
import type { AdminFeatureManifest, FeatureRoute } from "./manifest";
import { checkManifest, FeatureSliceError } from "./manifest-rules";

/**
 * The extension point of the admin order detail's Discount panel (discounts plan 11, PR 5): a feature that writes discount
 * snapshots names its `source` and the route of one definition; core admin code links the snapshot's `sourceId` there
 * through the registry, never by importing the slice. Without the feature (off, or deleted) the panel shows plain text.
 */
const page = () => Promise.reject(new Error("not loaded in this test"));
const ID = "5b2f7c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b";

function route(overrides: Partial<FeatureRoute> = {}): FeatureRoute {
  return {
    id: "feature.deals.detail",
    path: "/features/deals/:id",
    permission: "orders.read",
    titleKey: "features.deals.detail",
    load: page,
    ...overrides,
  };
}

function manifest(overrides: Partial<AdminFeatureManifest> = {}): AdminFeatureManifest {
  return {
    name: "deals",
    routes: [route({ id: "feature.deals.list", path: "/features/deals" }), route()],
    navigation: { group: "sales", labelKey: "features.deals.nav", routeId: "feature.deals.list" },
    messages: { uk: () => Promise.resolve({}), en: () => Promise.resolve({}) },
    discountSources: [
      { source: "deals", routeId: "feature.deals.detail", labelKey: "features.deals.open" },
    ],
    ...overrides,
  };
}

const snapshot = { source: "deals", sourceId: ID };
const reader = ["orders.read"];

describe("the link of an order's discount snapshot to its definition", () => {
  it("is the feature's definition route with the snapshot's id, when the feature is enabled and the role may open it", () => {
    expect(discountSourceLink(snapshot, ["deals"], reader, [manifest()])).toEqual({
      href: `/features/deals/${ID}`,
      labelKey: "features.deals.open",
    });
  });

  it("is absent with the feature off or deleted, for another source, or without the route's permission", () => {
    expect(discountSourceLink(snapshot, [], reader, [manifest()])).toBeNull();
    expect(discountSourceLink(snapshot, ["deals"], reader, [])).toBeNull();
    expect(
      discountSourceLink({ ...snapshot, source: "other" }, ["deals"], reader, [manifest()]),
    ).toBeNull();
    expect(discountSourceLink(snapshot, ["deals"], ["catalog.read"], [manifest()])).toBeNull();
    expect(discountSourceLink(snapshot, ["deals"], null, [manifest()])).toBeNull();
    expect(
      discountSourceLink(snapshot, ["deals"], reader, [manifest({ discountSources: undefined })]),
    ).toBeNull();
  });

  it("encodes the id and never links an empty one", () => {
    expect(
      discountSourceLink({ ...snapshot, sourceId: "a/b?c" }, ["deals"], reader, [manifest()])?.href,
    ).toBe("/features/deals/a%2Fb%3Fc");
    expect(
      discountSourceLink({ ...snapshot, sourceId: "" }, ["deals"], reader, [manifest()]),
    ).toBeNull();
  });
});

describe("the manifest rules of discount sources", () => {
  const PATH = "./deals/feature.ts";

  it("accepts a source linked to a route of one definition", () => {
    expect(() => checkManifest(PATH, manifest())).not.toThrow();
  });

  const refused: [string, AdminFeatureManifest][] = [
    [
      "a route it does not have",
      manifest({
        discountSources: [
          { source: "deals", routeId: "feature.deals.other", labelKey: "features.deals.open" },
        ],
      }),
    ],
    [
      "a route without exactly one :id",
      manifest({
        discountSources: [
          { source: "deals", routeId: "feature.deals.list", labelKey: "features.deals.open" },
        ],
      }),
    ],
    [
      "a core label key",
      manifest({
        discountSources: [
          { source: "deals", routeId: "feature.deals.detail", labelKey: "order.discount.code" },
        ],
      }),
    ],
    [
      "a malformed source",
      manifest({
        discountSources: [
          { source: "Deals!", routeId: "feature.deals.detail", labelKey: "features.deals.open" },
        ],
      }),
    ],
    [
      "one source twice",
      manifest({
        discountSources: [
          { source: "deals", routeId: "feature.deals.detail", labelKey: "features.deals.open" },
          { source: "deals", routeId: "feature.deals.detail", labelKey: "features.deals.open" },
        ],
      }),
    ],
  ];
  for (const [what, value] of refused) {
    it(`refuses ${what}`, () => {
      expect(() => checkManifest(PATH, value)).toThrow(FeatureSliceError);
    });
  }
});
