import { afterEach, describe, expect, it, vi } from "vitest";
import { resolve } from "node:path";
import { resultsRoot } from "./support/runtime.ts";
import { existsSync, unlinkSync, readFileSync } from "node:fs";
import { hasTouch } from "./support/mobile.ts";
import type { BrowserContext, Page, TestInfo } from "@playwright/test";

const captured = vi.hoisted(() => ({
  definitions: {} as Record<string, unknown>,
  info: { expectedStatus: "passed", errors: [] } as unknown as TestInfo,
  skip: new Error("Synthetic runner skip"),
  state: undefined as string | undefined,
  status: 200,
  open: vi.fn(),
  smoke: vi.fn(),
}));
vi.mock("@playwright/test", async (original) => {
  const actual = await original<typeof import("@playwright/test")>();
  const test = {
    extend(definitions: Record<string, unknown>) {
      Object.assign(captured.definitions, definitions);
      return test;
    },
    skip(condition: boolean) {
      if (condition) {
        captured.info.expectedStatus = "skipped";
        throw captured.skip;
      }
    },
  };
  return { ...actual, test };
});
vi.mock("./support/admin-state.ts", async (original) => ({
  ...(await original<typeof import("./support/admin-state.ts")>()),
  loadAdminState: () => captured.state,
  openAdminContext: captured.open,
}));
vi.mock("./support/fixtures.ts", () => ({
  SmokeFixture: captured.smoke,
  runSmokeFixture: vi.fn(),
}));
vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  runtime: () => ({ baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" }),
}));
await import("./support/admin-fixtures.ts");

const diagnosticFiles: string[] = [];
afterEach(() => {
  for (const path of diagnosticFiles.splice(0)) if (existsSync(path)) unlinkSync(path);
  vi.clearAllMocks();
  captured.state = undefined;
  captured.info = { expectedStatus: "passed", errors: [] } as unknown as TestInfo;
});

describe("admin preconditions precede shopper traffic", () => {
  const adminFixture = captured.definitions["admin"] as (
    fixtures: object,
    use: () => Promise<void>,
    info: TestInfo,
  ) => Promise<void>;
  const shopperFixture = (captured.definitions["shopper"] as unknown[])[0] as (
    fixtures: object,
    use: () => Promise<void>,
    info: TestInfo,
  ) => Promise<void>;
  it("skips missing state before creating an admin or shopper context", async () => {
    await expect(adminFixture({ browser: {} }, async () => undefined, captured.info)).rejects.toBe(
      captured.skip,
    );
    expect(captured.open).not.toHaveBeenCalled();
    expect(captured.smoke).not.toHaveBeenCalled();
  });
  it("skips 401 before constructing a shopper and closes isolated admin state", async () => {
    captured.state = "opaque-state-path";
    const close = vi.fn(async () => undefined);
    const get = vi.fn(async () => ({ status: () => 401 }));
    captured.open.mockResolvedValue({ request: { get }, close } as unknown as BrowserContext);
    captured.info.project = { use: {} } as TestInfo["project"];
    await expect(adminFixture({ browser: {} }, async () => undefined, captured.info)).rejects.toBe(
      captured.skip,
    );
    expect(get).toHaveBeenCalledOnce();
    expect(captured.smoke).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
  it("retains auth HTTP 200 parse context before private fixture error replacement", async () => {
    captured.state = "opaque-state-path";
    const runId = `admin-parse-${Date.now().toString(36)}`;
    const path = resolve(resultsRoot, "private", `diagnostics-${runId}.json`);
    diagnosticFiles.push(path);
    captured.info = {
      title: "Static admin parse",
      project: { name: "admin-readonly", use: {} },
      config: { metadata: { prodSmokeRunId: runId } },
      expectedStatus: "passed",
      errors: [],
      annotations: [],
    } as unknown as TestInfo;
    captured.open.mockResolvedValue({
      pages: () => [],
      on: vi.fn(),
      request: {
        get: async () => ({
          status: () => 200,
          json: async () => {
            throw new SyntaxError("private@example.com secret auth JSON");
          },
        }),
      },
      close: async () => undefined,
    } as unknown as BrowserContext);
    await expect(
      adminFixture({ browser: {} }, async () => undefined, captured.info),
    ).rejects.toThrow("details withheld");
    const saved = readFileSync(path, "utf8");
    expect(JSON.parse(saved).entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "GET",
          route: "/admin/auth/me",
          status: 200,
          errorClass: "SyntaxError",
        }),
      ]),
    );
    expect(saved).not.toMatch(/private@example|secret auth JSON/);
  });
  it.each([false, true])(
    "configures isolated admin touch=%s before any keyboard/touch helper",
    async (touch) => {
      captured.state = "opaque-state-path";
      const context = {
        request: { get: async () => ({ status: () => 401 }) },
        close: async () => undefined,
      } as unknown as BrowserContext;
      captured.open.mockResolvedValue(context);
      captured.info.project = { use: { hasTouch: touch } } as TestInfo["project"];
      await expect(
        adminFixture({ browser: {} }, async () => undefined, captured.info),
      ).rejects.toBe(captured.skip);
      await expect(hasTouch({ context: () => context } as Page)).resolves.toBe(touch);
    },
  );
  it.each([
    { role: "viewer", permissions: ["orders.write"] },
    { role: "manager", permissions: ["orders.read"] },
  ])("skips $role lacking a safe COD write before shopper setup or cleanup", async (who) => {
    const context = { newPage: vi.fn(), route: vi.fn(), request: { get: vi.fn() } };
    await expect(
      shopperFixture(
        { admin: { who }, context, hasTouch: false },
        async () => undefined,
        captured.info,
      ),
    ).rejects.toBe(captured.skip);
    expect(captured.smoke).not.toHaveBeenCalled();
    expect(context.newPage).not.toHaveBeenCalled();
    expect(context.route).not.toHaveBeenCalled();
    expect(context.request.get).not.toHaveBeenCalled();
  });
  it("scopes empty order results independently from the COD attention table", () => {
    const source = readFileSync(new URL("tests/admin-readonly.prod.ts", import.meta.url), "utf8");
    expect(source).toContain('dictionary["order.list.caption"]');
    expect(source).toContain('dictionary["order.list.noMatchTitle"]');
    expect(source).not.toContain('page.getByRole("table")).toHaveCount(0)');
    const view = readFileSync(
      new URL("../../admin/src/areas/orders/order-list-view.tsx", import.meta.url),
      "utf8",
    );
    expect(view).toContain('caption={t("order.list.caption")}');
    expect(view).toContain('title={t("order.list.noMatchTitle")}');
  });
});
