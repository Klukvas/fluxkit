import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../test/app.js";
import { FakeClock } from "../test/fake-clock.js";
import { http } from "../test/http.js";
import { ensureMigrated } from "../test/migrate.js";
import { FIXTURE_FEATURES_DIR, NOTEBOOK_MIGRATIONS } from "../test/notebook-feature.js";

describe("feature address windows behind one trusted proxy", () => {
  const clock = new FakeClock("2030-04-01T08:00:00.000Z");
  const limit = { maxAttempts: 2, windowMinutes: 1 };
  let running: RunningApp;

  beforeAll(async () => {
    await ensureMigrated([NOTEBOOK_MIGRATIONS]);
    running = await startApp({
      clock,
      enabledFeatures: ["notebook"],
      featuresDir: FIXTURE_FEATURES_DIR,
      trustProxy: 1,
      rateLimits: { contentRead: limit, sitemapRead: limit, catalogRead: limit },
    });
  });

  afterAll(async () => {
    await running.app.close();
  });

  function read(path: string, address?: string) {
    return http(running.baseUrl, "GET", path, {
      headers: address === undefined ? {} : { "x-forwarded-for": address },
    });
  }

  it("counts invalid reads across handlers before validation and separates forwarded addresses", async () => {
    const address = "203.0.113.1";
    const invalid = "/store/notebook/invalid";
    expect((await read(invalid, address)).status).toBe(400);
    expect((await read("/store/notebook", address)).status).toBe(200);
    const refused = await read(invalid, address);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: "too_many_requests" });
    expect(refused.headers.get("content-type")).toContain("application/problem+json");
    expect(refused.headers.get("retry-after")).toBe("60");
    expect((await read(invalid, "203.0.113.2")).status).toBe(400);
    clock.advanceMinutes(1);
    expect((await read("/store/notebook", address)).status).toBe(200);
  });

  it("counts content, sitemap and core reads exactly once in independent windows", async () => {
    const address = "203.0.113.3";
    for (const path of ["/store/notebook", "/store/notebook/sitemap", "/store/config"]) {
      expect((await read(path, address)).status, path).toBe(200);
      expect((await read(path, address)).status, path).toBe(200);
      expect((await read(path, address)).status, path).toBe(429);
    }
    for (let i = 0; i <= limit.maxAttempts; i++) {
      expect((await read("/store/notebook/free", address)).status).toBe(200);
    }
  });

  it("leaves storefront reads without a forwarded hop uncounted", async () => {
    for (let i = 0; i <= limit.maxAttempts; i++) {
      expect((await read("/store/notebook")).status).toBe(200);
      expect((await read("/store/notebook/sitemap")).status).toBe(200);
    }
  });
});
