import type { ShippingCity } from "@fluxkit/api-client";
import type { Locale } from "@fluxkit/ui";
import { describe, expect, it } from "vitest";
import { matchPopularCity } from "./popular-city";

type Settlement = [name: string, region: string | null];

function settlements(rows: readonly Settlement[]): ShippingCity[] {
  return rows.map(([name, region], index) => ({ ref: String(index), name, region }));
}

const novaPostCases: {
  locale: Locale;
  label: string;
  rows: Settlement[];
  matchIndex: number;
}[] = [
  {
    locale: "uk",
    label: "Київ",
    rows: [
      ["село Київське", "Новоодеський район, Миколаївська область"],
      ["місто Київ", "Київська область"],
      ["село Київ", "Вознесенський район, Миколаївська область"],
    ],
    matchIndex: 1,
  },
  {
    locale: "en",
    label: "Kyiv",
    rows: [
      ["city Kyiv", "Kyivska oblast"],
      ["village Kyiv", "Voznesenskyi raion, Mykolaivska oblast"],
      ["village Kyivske", "Novoodeskyi raion, Mykolaivska oblast"],
    ],
    matchIndex: 0,
  },
  {
    locale: "uk",
    label: "Харків",
    rows: [
      ["село Харківщина", "Сумський район, Сумська область"],
      ["місто Харків", "Харківська область"],
    ],
    matchIndex: 1,
  },
  {
    locale: "en",
    label: "Kharkiv",
    rows: [
      ["city Kharkiv", "Kharkivska oblast"],
      ["village Kharkiv", "Kharkivskyi raion, Kharkivska oblast"],
    ],
    matchIndex: 0,
  },
  {
    locale: "uk",
    label: "Одеса",
    rows: [
      ["місто Одеса", "Одеська область"],
      ["місто Нова Одеса", "Новоодеський район, Миколаївська область"],
    ],
    matchIndex: 0,
  },
  {
    locale: "uk",
    label: "Дніпро",
    rows: [
      ...Array.from({ length: 9 }, (_, index): Settlement => [
        `село Дніпровське ${String(index + 1)}`,
        "Район, Область",
      ]),
      ["місто Дніпро", "Дніпропетровська область"],
      ["селище міського типу Дніпровське", "Кам’янський район, Дніпропетровська область"],
    ],
    matchIndex: 9,
  },
  {
    locale: "uk",
    label: "Львів",
    rows: [
      ["місто Львів", "Львівська область"],
      ["село Львів", "Криворізький район, Дніпропетровська область"],
      ["село Львів", "Первомайський район, Миколаївська область"],
    ],
    matchIndex: 0,
  },
  {
    locale: "en",
    label: "Lviv",
    rows: [
      ["city Lviv", "Lvivska oblast"],
      ["village Lviv", "Kryvorizkyi raion, Dnipropetrovska oblast"],
    ],
    matchIndex: 0,
  },
];

describe("popular city exact matching", () => {
  it("ignores a bare district-only row beside the explicitly identified city", () => {
    const cities = settlements([
      ["Kharkiv", "Kharkivskyi raion"],
      ["city Kharkiv", "Kharkivska oblast"],
    ]);
    expect(matchPopularCity(cities, "Kharkiv", "en", "cityKindPrefix")).toBe(cities[1]);
  });

  it("rejects a bare district-only row in prefix mode but cannot distinguish it in plain mode", () => {
    const cities = settlements([["Kharkiv", "Kharkivskyi raion"]]);
    expect(matchPopularCity(cities, "Kharkiv", "en", "cityKindPrefix")).toBeNull();
    expect(matchPopularCity(cities, "Kharkiv", "en", "plain")).toBe(cities[0]);
  });

  it.each([
    { name: "місто Kharkiv", label: "Kharkiv", locale: "en" },
    { name: "city Kyiv", label: "Kyiv", locale: "uk" },
    { name: "city Kyiv", label: "Kyiv", locale: "fr" },
  ])("rejects $name for the $locale locale", ({ name, label, locale }) => {
    expect(
      matchPopularCity(settlements([[name, null]]), label, locale, "cityKindPrefix"),
    ).toBeNull();
  });

  it.each(novaPostCases)("finds $label in the Nova Post result ($locale)", (scenario) => {
    const cities = settlements(scenario.rows);
    expect(matchPopularCity(cities, scenario.label, scenario.locale, "cityKindPrefix")).toBe(
      cities[scenario.matchIndex],
    );
  });

  it.each([
    { locale: "uk", name: "Київ", region: "Київська" },
    { locale: "en", name: "Kyiv", region: "Kyiv" },
  ])(
    "accepts a plain name and region from the fake carrier ($locale)",
    ({ locale, name, region }) => {
      const cities = settlements([[name, region]]);
      expect(matchPopularCity(cities, name, locale, "plain")).toBe(cities[0]);
    },
  );

  it("accepts a city directly under its oblast even if it is not the oblast's namesake", () => {
    const cities = settlements([["місто Бориспіль", "Київська область"]]);
    expect(matchPopularCity(cities, "Бориспіль", "uk", "cityKindPrefix")).toBe(cities[0]);
  });

  it.each<{ name: string; region: string | null; label: string; locale: Locale }>([
    { name: "село Харків", region: null, label: "Харків", locale: "uk" },
    { name: "village Kharkiv", region: "Kharkivskyi raion", label: "Kharkiv", locale: "en" },
    { name: "Харків", region: null, label: "Харків", locale: "uk" },
    {
      name: "селище міського типу Дніпро",
      region: "Дніпропетровська область",
      label: "Дніпро",
      locale: "uk",
    },
    { name: "urban village Lviv", region: null, label: "Lviv", locale: "en" },
    { name: "city Kyiv", region: "Kyivskyi raion, Kyivska oblast", label: "Kyiv", locale: "en" },
    { name: "Kyiv", region: "Kyivskyi raion, Kyivska oblast", label: "Kyiv", locale: "en" },
  ])("rejects $name with region $region as $label", ({ name, region, label, locale }) => {
    expect(
      matchPopularCity(settlements([[name, region]]), label, locale, "cityKindPrefix"),
    ).toBeNull();
  });

  it.each<Settlement>([
    ["city Kyiv", "Kyivska oblast"],
    ["Kyiv", null],
    ["Kyiv", "Kyivskyi raion, Kyivska oblast"],
  ])("rejects %s with region %s in plain mode", (name, region) => {
    expect(matchPopularCity(settlements([[name, region]]), "Kyiv", "en", "plain")).toBeNull();
  });

  it("accepts a confirmed city even without a region", () => {
    const cities = settlements([["місто Харків", null]]);
    expect(matchPopularCity(cities, "Харків", "uk", "cityKindPrefix")).toBe(cities[0]);
  });

  it("does not mistake a capitalized name word for the settlement kind, even without a district", () => {
    const cities = settlements([["місто Нова Одеса", "Миколаївська область"]]);
    expect(matchPopularCity(cities, "Одеса", "uk", "cityKindPrefix")).toBeNull();
  });

  it("rejects a same-name village with a district and an empty result page", () => {
    const cities = settlements([["село Київ", "Вознесенський район, Миколаївська область"]]);
    expect(matchPopularCity(cities, "Київ", "uk", "cityKindPrefix")).toBeNull();
    expect(matchPopularCity([], "Київ", "uk", "cityKindPrefix")).toBeNull();
  });

  it.each([
    { nameFormat: "cityKindPrefix", name: "city Kyiv" },
    { nameFormat: "plain", name: "Kyiv" },
  ] as const)("rejects two matching candidates in $nameFormat mode", ({ nameFormat, name }) => {
    const cities = settlements([
      [name, "Kyivska oblast"],
      [name, "Kyiv"],
    ]);
    expect(matchPopularCity(cities, "Kyiv", "en", nameFormat)).toBeNull();
  });

  it.each(["’", "ʼ", "`"])(
    "normalizes %s, whitespace, NFC and case and accepts a null region",
    (apostrophe) => {
      const cities = settlements([[`  МІСТО\tКАМ${apostrophe}ЯНЕ  СЕЛО  `, null]]);
      expect(matchPopularCity(cities, "  Кам'яне\u00a0Село  ", "uk", "cityKindPrefix")).toBe(
        cities[0],
      );
      const kyiv = settlements([["місто Киі\u0308в", "Київська область"]]);
      expect(matchPopularCity(kyiv, "КИЇВ", "uk", "cityKindPrefix")).toBe(kyiv[0]);
    },
  );
});
