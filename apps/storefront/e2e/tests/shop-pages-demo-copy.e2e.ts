import { expect, test } from "../support/fixtures.ts";

// Pin the template's demo delivery copy against the demo checkout.
// A client that rewrites delivery copy removes this file through `removes`.

test("the product page's delivery note states the demo delivery time", async ({ page }) => {
  await page.goto("/en/p/demo-t-shirt");
  const note = page.locator("[data-product-note]");
  await expect(note).toContainText("Delivery across Ukraine in 1–3 days after dispatch.");
});

test("the delivery page names only what the demo checkout offers: the courier and card payment online (UX round 2, batch 3A item 2)", async ({
  page,
}) => {
  const expected = {
    en: { method: "By courier to your address", payment: "to the payment page to pay by card" },
    uk: { method: "Кур’єром за адресою", payment: "на сторінку оплати карткою" },
  } as const;
  for (const locale of ["en", "uk"] as const) {
    await page.goto(`/${locale}/delivery-and-payment`);
    const table = page.getByRole("main").getByRole("table");
    await expect(table.getByRole("rowheader")).toHaveCount(1);
    await expect(table.getByRole("rowheader")).toHaveText(expected[locale].method);
    await expect(page.getByRole("main")).toContainText(expected[locale].payment);
    await expect(page.getByRole("main")).not.toContainText(
      /відділен|поштомат|самовивіз|branch|locker|pickup/i,
    );
  }
});
