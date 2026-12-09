import { describe, expect, it, vi } from "vitest";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { chooseDirectoryOption } from "./support/keyboard.ts";
import { configureTouch } from "./support/mobile.ts";
import { message } from "./support/messages.ts";
import { hasNovaPostPickupPoints, readNovaPostKyiv } from "./support/checkout-assertions.ts";

// Only the browser boundary is substituted. The real helper must drive the keyboard and validate its selected result.
vi.mock("./support/fixtures.ts", () => ({
  expect: (
    actual:
      | string
      | {
          count?(): Promise<number>;
          visible?: boolean;
          getAttribute?(name: string): Promise<string | null>;
          inputValue?(): Promise<string>;
        },
  ) =>
    typeof actual === "string"
      ? expect(actual)
      : {
          toBeVisible: async () => expect(actual.visible).toBe(true),
          toHaveCount: async (count: number) => expect(await actual.count?.()).toBe(count),
          toHaveAttribute: async (name: string, expected: string | RegExp) => {
            const value = await actual.getAttribute?.(name);
            if (typeof expected === "string") expect(value).toBe(expected);
            else expect(value).toMatch(expected);
          },
          toHaveValue: async (value: string) => expect(await actual.inputValue?.()).toBe(value),
        },
}));

function directoryHarness(names: readonly string[], touch = false) {
  const context = {} as BrowserContext;
  configureTouch(context, touch);
  let expanded = false;
  let active = -1;
  let value = "";
  const keys: string[] = [];
  const taps: string[] = [];
  const control = {
    page: (): Page => page,
    tap: async () => {
      expanded = true;
    },
    getAttribute: async (name: string) => {
      if (name === "aria-controls") return "cities";
      if (name === "aria-expanded") return String(expanded);
      if (name === "aria-activedescendant") return active < 0 ? null : `city-${String(active)}`;
      return null;
    },
    inputValue: async () => value,
    press: async (key: string) => {
      keys.push(key);
      if (key === "ArrowDown") {
        expanded = true;
        active = (active + 1) % names.length;
      } else if (key === "Enter") {
        value = names[active] ?? "";
        expanded = false;
      }
    },
  };
  const option = (index: number) => ({
    page: (): Page => page,
    visible: names[index] !== undefined,
    innerText: async () => names[index] ?? "",
    getAttribute: async (name: string) =>
      name === "aria-selected" ? String(index === active) : null,
    tap: async () => {
      value = names[index] ?? "";
      taps.push(value);
      expanded = false;
    },
  });
  const list = {
    getByRole: (_role: string, options?: { name?: string }) => {
      const matching = names.flatMap((name, index) =>
        options?.name === undefined || name === options.name ? [index] : [],
      );
      return {
        ...option(matching[0] ?? -1),
        first: () => option(0),
        count: async () => matching.length,
      };
    },
    locator: (selector: string) => option(Number(/city-(\d+)/.exec(selector)?.[1])),
  };
  const page = {
    context: () => context,
    locator: () => list,
    evaluate: async () => false,
  } as unknown as Page;
  return {
    page,
    control: control as unknown as Locator,
    selected: () => value,
    keys,
    taps,
  };
}

describe("exact shipping directory keyboard selection", () => {
  it("chooses Kyiv after five similarly named villages using ArrowDown and Enter", async () => {
    const harness = directoryHarness([
      "село Київське, район 1",
      "село Київське, район 2",
      "село Київське, район 3",
      "село Київське, район 4",
      "село Київське, район 5",
      "місто Київ",
    ]);
    await chooseDirectoryOption(harness.page, harness.control, "місто Київ");
    expect(harness.selected()).toBe("місто Київ");
    expect(harness.keys).toEqual([...Array.from({ length: 6 }, () => "ArrowDown"), "Enter"]);
  });

  it("selects exact Kyiv by touch even when the document reports no touch points", async () => {
    const harness = directoryHarness(["село Київське", "місто Київ"], true);
    await chooseDirectoryOption(harness.page, harness.control, "місто Київ");
    expect(harness.selected()).toBe("місто Київ");
    expect(harness.keys).toEqual([]);
    expect(harness.taps).toEqual(["місто Київ"]);
  });

  it("retains existing first-result behavior when no exact name is requested", async () => {
    const harness = directoryHarness(["First branch", "Second branch"]);
    await chooseDirectoryOption(harness.page, harness.control);
    expect(harness.selected()).toBe("First branch");
    expect(harness.keys).toEqual(["ArrowDown", "Enter"]);
  });

  it.each([{ names: ["село Київське"] }, { names: ["місто Київ", "місто Київ"] }])(
    "fails before Enter when exact city is absent or ambiguous (%j)",
    async ({ names }) => {
      const harness = directoryHarness(names);
      await expect(
        chooseDirectoryOption(harness.page, harness.control, "місто Київ"),
      ).rejects.toThrow();
      expect(harness.keys).not.toContain("Enter");
      expect(harness.selected()).toBe("");
    },
  );
});

it("keeps exact localized revised production CTA and pending names", () => {
  expect(message("en", "account.register.submit")).toBe("Create an account");
  expect(message("en", "cart.checkout")).toBe("Go to checkout");
  expect(message("uk", "cart.checkout")).toBe("Перейти до оформлення");
  expect(message("en", "checkout.submitting")).toBe("Placing the order…");
  expect(message("uk", "checkout.submitting")).toBe("Оформлюємо замовлення…");
  expect(message("en", "theme.toDark")).toBe("Switch to dark theme");
  expect(message("uk", "theme.toLight")).toBe("Увімкнути світлу тему");
});

it("keeps the exact account-menu registration link name used on the canonical registration page", () => {
  // The direct-auth journey's ternary selects this link after visiting /en/account/register.
  expect(message("en", "nav.account.register")).toBe("Create an account");
});

describe("shipping carrier data preconditions", () => {
  const city = { ref: "kyiv", name: "місто Київ", region: null };
  const point = {
    ref: "branch",
    number: "1",
    kind: "branch",
    cityRef: "kyiv",
    cityName: "місто Київ",
    countryCode: "UA",
    description: "Branch1",
    maxWeightGrams: null,
  };
  const directory = (items: unknown[]) => ({
    items,
    total: items.length,
    limit: 20,
    offset: 0,
    stale: false,
  });

  it("treats valid empty and ambiguous city pages as unavailable, but recognizes Kyiv after villages", () => {
    expect(readNovaPostKyiv(directory([]))).toBeNull();
    expect(readNovaPostKyiv(directory([city, { ...city, ref: "other" }]))).toBeNull();
    expect(
      readNovaPostKyiv(
        directory([{ ...city, name: "село Київське", region: "district, region" }, city]),
      ),
    ).toEqual(city);
  });

  it("treats only valid empty pickup pages as unavailable", () => {
    expect(hasNovaPostPickupPoints(directory([]))).toBe(false);
    expect(hasNovaPostPickupPoints(directory([point]))).toBe(true);
  });

  it.each([
    null,
    {},
    { items: [] },
    { ...directory([]), stale: "false" },
    { ...directory([]), total: -1 },
    { ...directory([]), limit: 0 },
    { ...directory([]), offset: -1 },
    { ...directory([]), total: 4 },
    { ...directory([]), items: "not-an-array" },
  ])("fails malformed successful directory metadata (%j)", (value) => {
    expect(() => readNovaPostKyiv(value)).toThrow();
    expect(() => hasNovaPostPickupPoints(value)).toThrow();
  });

  it.each([{ ...city, ref: "" }, { ...city, region: [] }, null])(
    "fails malformed city records instead of skipping (%j)",
    (value) => {
      expect(() => readNovaPostKyiv(directory([value]))).toThrow();
    },
  );

  it.each([
    { ...point, kind: "unknown" },
    { ...point, cityRef: "" },
    { ...point, maxWeightGrams: -1 },
    null,
  ])("fails malformed pickup records instead of skipping (%j)", (value) => {
    expect(() => hasNovaPostPickupPoints(directory([value]))).toThrow();
  });
});
