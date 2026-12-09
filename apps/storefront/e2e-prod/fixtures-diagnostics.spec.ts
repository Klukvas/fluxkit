import { afterEach, expect, it, vi } from "vitest";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, TestInfo } from "@playwright/test";
import { resultsRoot } from "./support/runtime.ts";
import { sensitiveFailure } from "./support/privacy-policy.ts";

const captured = vi.hoisted(() => ({ definitions: {} as Record<string, unknown> }));
vi.mock("@playwright/test", async (original) => ({
  ...(await original<typeof import("@playwright/test")>()),
  test: {
    extend: (definitions: Record<string, unknown>) => {
      Object.assign(captured.definitions, definitions);
      return {};
    },
  },
}));
vi.mock("./support/ledger.ts", async (original) => ({
  ...(await original<typeof import("./support/ledger.ts")>()),
  Ledger: vi.fn(function LedgerFailure() {
    throw new Error("private@example.com private-password raw JSON source");
  }),
}));
vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  runtime: () => ({ baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" }),
}));
await import("./support/fixtures.ts");
const created: string[] = [];
afterEach(() => {
  for (const path of created.splice(0)) if (existsSync(path)) unlinkSync(path);
});

it("records sensitive setup failure before throwing only a fixed private marker", async () => {
  const runId = `fixture-test-${Date.now().toString(36)}`;
  const path = resolve(resultsRoot, "private", `diagnostics-${runId}.json`);
  created.push(path);
  const info = {
    title: "Static payment scenario",
    project: { name: "payment" },
    config: { metadata: { prodSmokeRunId: runId } },
    expectedStatus: "passed",
    errors: [{ message: "private@example.com private-password" }],
  } as unknown as TestInfo;
  const fixture = (captured.definitions["smoke"] as unknown[])[0] as (
    options: object,
    use: () => Promise<void>,
    info: TestInfo,
  ) => Promise<void>;
  let caught: unknown;
  try {
    await fixture(
      {
        context: { pages: () => [], on: vi.fn() } as unknown as BrowserContext,
        demoNoticeSeen: true,
        hasTouch: false,
      },
      async () => undefined,
      info,
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe(sensitiveFailure);
  expect((caught as Error).cause).toBeUndefined();
  expect(info.errors).toEqual([{ message: sensitiveFailure }]);
  const saved = readFileSync(path, "utf8");
  expect(saved).toContain('"step":"fixture setup"');
  expect(saved).not.toMatch(/private@example|private-password|raw JSON source/);
});
