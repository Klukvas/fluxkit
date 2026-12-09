import {
  devices,
  type BrowserContext,
  type FullConfig,
  type Locator,
  type Page,
} from "@playwright/test";
import { expect, it, vi } from "vitest";
import printBudget, { batches, desktopBatches, mobileAreas, mobileBatches } from "./budget.ts";
import { mobileDevices } from "./support/mobile-projects.ts";
import {
  activate,
  configureTouch,
  desktopViewport,
  assertViewportGeometry,
  hasTouch,
} from "./support/mobile.ts";

it("gives each mobile unit its own existing quota and intersects the scenario tags", () => {
  expect(Object.keys(mobileBatches)).toHaveLength(mobileAreas.length * 2);
  for (const device of ["ios", "android"]) {
    for (const area of mobileAreas) {
      const budget = mobileBatches[`mobile-${device}-${area}`];
      const desktop = desktopBatches[area];
      expect(budget).toMatchObject({
        file: desktop?.file,
        registrations: desktop?.registrations,
        login: desktop?.login,
        checkout: desktop?.checkout,
      });
      expect(budget?.registrations).toBeLessThanOrEqual(10);
      expect(budget?.login).toBeLessThanOrEqual(20);
      expect(budget?.checkout).toBeLessThanOrEqual(10);
      expect(budget?.grep.test("desktop-only scenario")).toBe(false);
    }
  }
  const guest = mobileBatches["mobile-ios-checkout-guest"]?.grep;
  expect(guest?.test("@mobile @guest guest journey")).toBe(true);
  expect(guest?.test("@mobile @customer customer journey")).toBe(false);
  expect(guest?.test("@guest keyboard journey")).toBe(false);
});

it("does not resize a device and dispatches real tap rather than mouse click", async () => {
  const context = {} as BrowserContext;
  const page = {
    context: () => context,
    evaluate: vi.fn().mockResolvedValue(false),
    setViewportSize: vi.fn(),
  };
  configureTouch(context, true);
  const control = { page: () => page, tap: vi.fn(), click: vi.fn() };
  await desktopViewport(page as unknown as Page, { width: 375, height: 812 });
  await activate(control as unknown as Locator);
  expect(page.setViewportSize).not.toHaveBeenCalled();
  expect(control.tap).toHaveBeenCalledOnce();
  expect(control.click).not.toHaveBeenCalled();
  expect(page.evaluate).not.toHaveBeenCalled();
  configureTouch(context, false);
  await desktopViewport(page as unknown as Page, { width: 375, height: 812 });
  await activate(control as unknown as Locator);
  expect(page.setViewportSize).toHaveBeenCalledWith({ width: 375, height: 812 });
  expect(control.click).toHaveBeenCalledOnce();
});

it("requires explicit input configuration and shares it with new pages in the same context", async () => {
  const context = {} as BrowserContext;
  const page = { context: () => context } as unknown as Page;
  await expect(hasTouch(page)).rejects.toThrow("Touch input was not configured");
  configureTouch(context, true);
  expect(await hasTouch(page)).toBe(true);
  expect(await hasTouch({ context: () => context } as unknown as Page)).toBe(true);
  const desktop = {} as BrowserContext;
  configureTouch(desktop, false);
  expect(await hasTouch({ context: () => desktop } as unknown as Page)).toBe(false);
  expect(await hasTouch(page)).toBe(true);
});

it("pins both mobile engine descriptors including UA and DPR", () => {
  expect(mobileDevices.ios).toMatchObject({
    defaultBrowserType: "webkit",
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
  });
  expect(mobileDevices.ios?.userAgent).toMatch(/iPhone.*Mobile.*Safari/);
  expect(mobileDevices.android).toMatchObject({
    defaultBrowserType: "chromium",
    isMobile: true,
    hasTouch: true,
  });
  expect(mobileDevices.android?.userAgent).toMatch(/Android.*Chrome.*Mobile/);
});

it("selects exactly one private Pixel 7 admin shell without desktop or iOS expansion", async () => {
  vi.stubEnv("PROD_SMOKE_BASE_URL", "https://smoke.invalid");
  vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
  try {
    const { default: config } = await import("./playwright.config.ts");
    const projects = config.projects?.filter(
      (project) => project.testMatch === "admin-mobile.prod.ts",
    );
    expect(projects).toHaveLength(1);
    expect(projects?.[0]).toMatchObject({
      name: "mobile-android-admin-shell",
      use: {
        ...devices["Pixel 7"],
        browserName: "chromium",
        trace: "off",
        screenshot: "off",
        video: "off",
      },
    });
    expect(batches["mobile-android-admin-shell"]).toMatchObject({
      file: "admin-mobile.prod.ts",
      registrations: 0,
      login: 0,
      checkout: 0,
      orders: 0,
      invoices: 0,
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("configures actual device projects with the requested engine and mobile options", async () => {
  vi.stubEnv("PROD_SMOKE_BASE_URL", "https://smoke.invalid");
  vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
  try {
    const { default: config } = await import("./playwright.config.ts");
    for (const device of ["ios", "android"] as const) {
      for (const area of mobileAreas) {
        const project = config.projects?.find((entry) => entry.name === `mobile-${device}-${area}`);
        expect(project?.use).toMatchObject({
          browserName: device === "ios" ? "webkit" : "chromium",
          isMobile: true,
          hasTouch: true,
          viewport: mobileDevices[device].viewport,
          userAgent: mobileDevices[device].userAgent,
        });
        expect(project?.grep).toBe(mobileBatches[`mobile-${device}-${area}`]?.grep);
      }
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("refuses desktop-sized mobile layout viewports even without document overflow", () => {
  expect(() =>
    assertViewportGeometry({ clientWidth: 393, scrollWidth: 393, touch: true }, 393),
  ).not.toThrow();
  expect(() =>
    assertViewportGeometry({ clientWidth: 980, scrollWidth: 980, touch: true }, 393),
  ).toThrow("Mobile layout viewport");
  expect(() =>
    assertViewportGeometry({ clientWidth: 412, scrollWidth: 430, touch: true }, 412),
  ).toThrow("horizontal overflow");
  expect(() =>
    assertViewportGeometry({ clientWidth: 1280, scrollWidth: 1280, touch: false }, 1280),
  ).not.toThrow();
});

it("reports unpaid orders only for guest/customer placement units without changing write ceilings", () => {
  const placement = [
    "checkout-guest",
    "checkout-customer",
    "desktop-safari-checkout-guest",
    "desktop-safari-checkout-customer",
    "mobile-ios-checkout-guest",
    "mobile-ios-checkout-customer",
    "mobile-android-checkout-guest",
    "mobile-android-checkout-customer",
    "payment",
    "desktop-safari-payment",
    "mobile-ios-payment",
    "mobile-android-payment",
    "payment-operator",
    "admin-cod",
    "desktop-safari-admin-cod",
  ];
  for (const [name, budget] of Object.entries(batches)) {
    expect(budget.orders, name).toBe(placement.includes(name) ? 1 : 0);
    expect(budget.checkout).toBeLessThanOrEqual(10);
  }
});

it.each([
  ["catalog", 0],
  ["mobile-ios-public-pages", 0],
  ["mobile-android-checkout-guest", 1],
  ["checkout-guest", 1],
  ["desktop-safari-checkout-guest", 1],
  ["desktop-safari-admin-cod", 1],
  ["desktop-safari-public-pages", 0],
] as const)("prints the conservative unpaid-order budget for %s", (name, orders) => {
  vi.stubEnv("PROD_SMOKE_EMAIL_TEMPLATE", "qa+{tag}@example.com");
  const originalArgv = process.argv;
  const originalRunId = process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"];
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  process.argv = ["node", "playwright", `--project=${name}`];
  try {
    printBudget({
      workers: 1,
      maxFailures: name.includes("admin-") ? 1 : 0,
      projects: [
        { name, retries: 0, repeatEach: 1, use: { trace: "off", screenshot: "off", video: "off" } },
      ],
      reporter: [[new URL("reporter.ts", import.meta.url).pathname]],
      metadata: {},
    } as unknown as FullConfig);
    expect(stdout.mock.calls.flat().join("")).toContain(
      `; <=${String(orders)} owned order; <=0 invoice; cleanup included.`,
    );
  } finally {
    process.argv = originalArgv;
    if (originalRunId === undefined) delete process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"];
    else process.env["FLUXKIT_SMOKE_INTERNAL_RUN_ID"] = originalRunId;
    stdout.mockRestore();
    vi.unstubAllEnvs();
  }
});
