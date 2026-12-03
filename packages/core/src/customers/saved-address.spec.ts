import { describe, expect, it } from "vitest";
import {
  entryFitsMethod,
  nextDefaultAfterDelete,
  orderBook,
  parseSavedAddressPayload,
  savedAddressIdentity,
  type SavedAddressPayload,
} from "./saved-address.js";

const address = { countryCode: "UA", city: "  Cafe\u0301  Nord ", line1: ' A|B "  C ' };
const courier = { kind: "address", address } as const;
const pickup = {
  kind: "pickup_point",
  providerCode: "carrier",
  pickupPoint: {
    providerRef: "P1",
    number: "1",
    kind: "branch",
    cityRef: "C1",
    cityName: "Kyiv",
    description: "Branch 1",
    countryCode: "UA",
  },
} satisfies SavedAddressPayload;

describe("saved addresses", () => {
  it("pins the normalized tuple without losing quotes or separators", () => {
    expect(savedAddressIdentity(courier)).toBe('["address","ua","","café nord","","a|b \\" c",""]');
    expect(
      savedAddressIdentity({
        kind: "address",
        address: { ...address, city: "CAFÉ NORD", line2: "" },
      }),
    ).toBe(savedAddressIdentity(courier));
    expect(
      savedAddressIdentity({ kind: "address", address: { ...address, line2: "Suite 2" } }),
    ).not.toBe(savedAddressIdentity(courier));
    expect(
      savedAddressIdentity({ kind: "address", address: { ...address, city: "A|B", line1: "C" } }),
    ).not.toBe(
      savedAddressIdentity({ kind: "address", address: { ...address, city: "A", line1: "B|C" } }),
    );
  });

  it.each([
    ["Hauptstraße", "HAUPTSTRASSE", "hauptstrasse"],
    ["Hauptstraẞe", "HAUPTSTRASSE", "hauptstrasse"],
    ["İSTANBUL", "i\u0307stanbul", "i\u0307stanbul"],
    ["ΟΣ", "ος", "οσ"],
    ["Ꭰ", "ꭰ", "Ꭰ"],
  ])("folds %s and %s to %s in the courier tuple", (first, second, folded) => {
    const identity = (line1: string) =>
      savedAddressIdentity({
        kind: "address",
        address: { countryCode: "DE", city: "Berlin", line1 },
      });
    expect(identity(first)).toBe(JSON.stringify(["address", "de", "", "berlin", "", folded, ""]));
    expect(identity(second)).toBe(identity(first));
  });

  it("uses default folding, keeping dotted I, dotless i and plain i distinct", () => {
    const keys = ["I", "i", "İ", "ı"].map((line1) =>
      savedAddressIdentity({ ...courier, address: { ...address, line1 } }),
    );
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys)).toHaveProperty("size", 3);
  });

  it.each([
    ["ß", "ss"],
    ["ẞ", "ss"],
    ["İ", "i\u0307"],
    ["ı", "ı"],
    ["ς", "σ"],
    ["ﬁ", "fi"],
    ["Ґ", "ґ"],
    ["ґ", "ґ"],
    ["Ё", "ё"],
    ["ё", "ё"],
    ["Е\u0308", "ё"],
    ["A\u0301\u0327", "á\u0327"],
    ["Á\u0327", "á\u0327"],
  ])("pins the persisted courier identity for %s", (line1, folded) => {
    const tuple = savedAddressIdentity({
      kind: "address",
      address: { countryCode: "UA", city: "Kyiv", line1 },
    });
    expect(tuple).toBe(JSON.stringify(["address", "ua", "", "kyiv", "", folded, ""]));
  });

  it("identifies a pickup point by exact provider and reference, not its name", () => {
    expect(savedAddressIdentity(pickup)).toBe('["pickup_point","carrier","P1"]');
    expect(
      savedAddressIdentity({
        ...pickup,
        pickupPoint: { ...pickup.pickupPoint, description: "New name" },
      }),
    ).toBe(savedAddressIdentity(pickup));
    expect(
      savedAddressIdentity({
        ...pickup,
        pickupPoint: { ...pickup.pickupPoint, providerRef: "p1" },
      }),
    ).not.toBe(savedAddressIdentity(pickup));
  });

  it("validates place fields and refuses recipients, even when null", () => {
    expect(parseSavedAddressPayload({ ...address, recipientPhone: null, postalCode: " " })).toEqual(
      {
        ok: false,
        errors: [
          { field: "postalCode", reason: "empty" },
          { field: "recipientPhone", reason: "unknown_field" },
        ],
      },
    );
    expect(parseSavedAddressPayload(address)).toEqual({
      ok: true,
      address: { countryCode: "UA", city: "Cafe\u0301  Nord", line1: 'A|B "  C' },
    });
  });

  it("fits by shipment kind, country and provider", () => {
    expect(entryFitsMethod(courier, { kind: "address", countryCodes: ["UA"] })).toBe(true);
    expect(entryFitsMethod(courier, { kind: "address", countryCodes: ["PL"] })).toBe(false);
    expect(
      entryFitsMethod(pickup, {
        kind: "pickup_point",
        countryCodes: ["UA"],
        providerCode: "carrier",
      }),
    ).toBe(true);
    expect(
      entryFitsMethod(pickup, {
        kind: "pickup_point",
        countryCodes: ["UA"],
        providerCode: "other",
      }),
    ).toBe(false);
    expect(
      entryFitsMethod(pickup, {
        kind: "pickup_point",
        countryCodes: ["PL"],
        providerCode: "carrier",
      }),
    ).toBe(false);
    expect(entryFitsMethod(pickup, { kind: "address", countryCodes: ["UA"] })).toBe(false);
    expect(entryFitsMethod(courier, { kind: "store_pickup", countryCodes: ["UA"] })).toBe(false);
  });

  it("orders default, last used, created and id descending, and promotes from the remaining rows", () => {
    const entry = (id: string, last: number, created: number, isDefault = false) => ({
      id,
      lastUsedAt: new Date(last),
      createdAt: new Date(created),
      isDefault,
    });
    const entries = [
      entry("a", 3, 2),
      entry("b", 3, 2),
      entry("c", 3, 1),
      entry("d", 2, 1),
      entry("e", 1, 0, true),
    ];
    expect(orderBook(entries).map(({ id }) => id)).toEqual(["e", "b", "a", "c", "d"]);
    expect(entries.map(({ id }) => id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(nextDefaultAfterDelete(entries.filter(({ isDefault }) => !isDefault))?.id).toBe("b");
    expect(nextDefaultAfterDelete([])).toBeUndefined();
  });
});
