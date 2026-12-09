import { request } from "@playwright/test";
import { basename } from "node:path";
import { test, expect } from "../support/admin-fixtures.ts";
import { object } from "../support/ledger.ts";

test("admin creates, edits and deletes only its tagged unpublished draft", async ({ admin }) => {
  admin.diagnostics?.recordPreconditionObservations({
    role: admin.who.role,
    permissionPresent: admin.who.permissions.includes("catalog.write"),
  });
  test.skip(
    admin.who.role === "viewer" || !admin.who.permissions.includes("catalog.write"),
    "Admin role lacks this area permission.",
  );
  const page = await admin.context.newPage();
  const tag = `smoke-${basename(admin.ledger.path, ".json").replace(/^ledger-/, "")}-draft`;
  const types = await admin.get("/admin/product-types?limit=100");
  if (!Array.isArray(types["items"])) throw new Error("Invalid product types.");
  const first = types["items"][0] as unknown;
  admin.diagnostics?.recordPreconditionObservations({ candidateCount: types["items"].length });
  test.skip(first === undefined, "An existing product type is required for an owned draft.");
  const productTypeId = String(object(first)["id"]);
  const shopper = await request.newContext({ baseURL: admin.baseURL });
  async function publicRead(path: string, expectedStatus: number) {
    try {
      const response = await shopper.get(path, { maxRedirects: 0, maxRetries: 0, timeout: 30_000 });
      if (response.status() === 404 && expectedStatus === 404)
        admin.diagnostics?.record({
          kind: "http-response",
          step: "api request",
          method: "GET",
          url: path,
          status: 404,
          error: new Error("Expected unpublished draft not found."),
        });
      if (response.status() !== expectedStatus)
        admin.diagnostics?.record({
          kind: "failure",
          step: "api request",
          method: "GET",
          url: path,
          status: response.status(),
          error: new Error("Draft public visibility response differed from expected status."),
        });
      return response;
    } catch (error) {
      admin.diagnostics?.record({
        kind: "failure",
        step: "api request",
        method: "GET",
        url: path,
        error,
      });
      throw error;
    }
  }
  async function invisible(): Promise<void> {
    const detail = await publicRead(`/store/products/${tag}?locale=en`, 404);
    expect(detail.status()).toBe(404);
    for (const path of [
      `/store/products?locale=en&limit=100`,
      `/store/search?q=${tag}&locale=en`,
    ]) {
      const response = await publicRead(path, 200);
      expect(response.status()).toBe(200);
      const result = object((await response.json()) as unknown);
      if (!Array.isArray(result["items"])) throw new Error("Invalid public catalog result.");
      expect(result["items"].some((item: unknown) => object(item)["slug"] === tag)).toBe(false);
    }
  }
  try {
    await page.goto("/admin-ui/products/new");
    await page
      .getByRole("group", { name: /Interface language|Мова інтерфейсу/ })
      .getByRole("button", { name: "English", exact: true })
      .click();
    await page.locator("#product-type").selectOption(productTypeId);
    for (const locale of ["uk", "en"])
      await page.locator(`#product-title-${locale}`).fill(`QA Smoke ${tag}`);
    await page.locator("#product-slug").fill(tag);
    await admin.arm({ kind: "create-draft", tag, productTypeId });
    await page.getByRole("button", { name: "Create the product", exact: true }).click();
    await expect.poll(() => admin.createdDraftId).toBeTruthy();
    const id = admin.createdDraftId;
    if (!id) throw new Error("Draft ownership was not captured.");
    await page.getByRole("link", { name: "Open the product", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: `QA Smoke ${tag}`, exact: true }),
    ).toBeVisible();
    await invisible();
    for (const locale of ["uk", "en"])
      await page.locator(`#product-title-${locale}`).fill(`QA Smoke ${tag}-edited`);
    await admin.arm({ kind: "edit-draft", tag, id });
    await page.getByRole("tabpanel").getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: `QA Smoke ${tag}-edited`, exact: true }),
    ).toBeVisible();
    await invisible();
  } finally {
    const id = admin.createdDraftId;
    if (id) {
      await page.goto(`/admin-ui/products/${id}`);
      await admin.arm({ kind: "delete-draft", tag, id });
      await page
        .getByRole("group", { name: "Product status actions" })
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await expect(page.getByText("The product is deleted.", { exact: true })).toBeVisible();
      const remaining = await admin.get(`/admin/products?q=${tag}&limit=100`);
      expect(
        Array.isArray(remaining["items"]) &&
          remaining["items"].some((item: unknown) => object(item)["id"] === id),
      ).toBe(false);
      await invisible();
    }
    await shopper.dispose();
  }
});
