import "reflect-metadata";
import { FeatureRateLimit } from "@fluxkit/api-kit";
import { expect, it } from "vitest";
import { AdminBlogController } from "./admin-blog.controller.js";
import { StoreBlogController } from "./store-blog.controller.js";

// A feature may not import the kit's internal entry, so the metadata key is found through a decorated probe.
@FeatureRateLimit("contentRead")
class Probe {}

const key: unknown = Reflect.getMetadataKeys(Probe).find(
  (candidate) => Reflect.getMetadata(candidate, Probe) === "contentRead",
);

function windows(controller: typeof StoreBlogController | typeof AdminBlogController) {
  const result: Record<string, unknown> = {};
  for (const name of Object.getOwnPropertyNames(controller.prototype)) {
    const handler: unknown = Reflect.get(controller.prototype, name);
    if (typeof handler !== "function" || !Reflect.hasMetadata("method", handler)) continue;
    const path: unknown = Reflect.getMetadata("path", handler);
    result[String(path)] =
      Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller);
  }
  return result;
}

it("shares the posts window and reserves a separate window for the sitemap", () => {
  expect(key).toBeDefined();
  expect(windows(StoreBlogController)).toStrictEqual({
    posts: "contentRead",
    "posts/:slug": "contentRead",
    sitemap: "sitemapRead",
  });
});

it("leaves every admin route without a feature rate limit", () => {
  expect(key).toBeDefined();
  expect(Reflect.hasMetadata(key, AdminBlogController)).toBe(false);
  for (const name of Object.getOwnPropertyNames(AdminBlogController.prototype)) {
    const handler: unknown = Reflect.get(AdminBlogController.prototype, name);
    if (typeof handler === "function") expect(Reflect.hasMetadata(key, handler), name).toBe(false);
  }
});
