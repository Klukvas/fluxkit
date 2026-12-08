import { hasTouch, reachable, target44, activate, repeatSubmit } from "../support/mobile.ts";
import { openLocale } from "../support/mobile-navigation.ts";
import type { Order } from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures.ts";
import { addProductToCart, openAvailableProduct } from "../support/catalog.ts";
import { completeCheckout, expectCartBadge } from "../support/journeys.ts";
import { keyboardCheckout, tabTo } from "../support/keyboard.ts";
import { checkoutExpectation, assertPlacedChoice } from "../support/checkout-assertions.ts";
import { message, type SmokeLocale } from "../support/messages.ts";

async function cancelThroughUi(page: Page, locale: SmokeLocale): Promise<void> {
  await activate(page.getByRole("button", { name: message(locale, "order.cancel"), exact: true }));
  await activate(
    page.getByRole("button", { name: message(locale, "order.cancel.yes"), exact: true }),
  );
  await expect(page.getByText(message(locale, "order.cancel.done"), { exact: true })).toBeVisible();
}

test(
  "@guest guest checks out once, sees the order number and cancels the unpaid order",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const locale = "uk";
    const requests: {
      url: string;
      headers: Record<string, string>;
      method: string;
      body: string | null;
    }[] = [];
    const fullHeaders: { path: string; headers: Record<string, string> }[] = [];
    const headerReads: Promise<void>[] = [];
    page.on("requestfinished", (request) => {
      headerReads.push(
        request.allHeaders().then((headers) => {
          fullHeaders.push({ path: new URL(request.url()).pathname, headers });
        }),
      );
    });
    const consoleLines: string[] = [];
    page.on("request", (request) =>
      requests.push({
        url: request.url(),
        headers: request.headers(),
        method: request.method(),
        body: request.postData(),
      }),
    );
    page.on("console", (entry) => consoleLines.push(entry.text()));
    let placements = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/store/checkout") placements += 1;
    });
    const identity = smoke.guestIdentity("guest-checkout");
    const touch = await hasTouch(page);
    if (touch) {
      const selected = await openAvailableProduct(page, smoke.api, { locale });
      await addProductToCart(page, selected, locale);
      await activate(
        page
          .getByRole("dialog")
          .getByRole("link", { name: message(locale, "cart.drawer.viewCart"), exact: true }),
      );
      const checkout = page.getByRole("link", {
        name: message(locale, "cart.checkout"),
        exact: true,
      });
      await target44(checkout);
      await reachable(checkout);
      await completeCheckout(page, smoke, identity, locale, async () => {
        await activate(checkout);
        await expect(page).toHaveURL(/\/uk\/checkout$/);
      });
    } else await keyboardCheckout(page, smoke, identity);
    const expected =
      await test.step("Check authoritative cart and delivery amounts in the visible checkout summary", () =>
        checkoutExpectation(page, smoke, locale, !touch));
    await expect(page.getByText(message(locale, "demo.checkout"), { exact: true })).toBeVisible();
    const order =
      await test.step("Place one unpaid guest order and verify its order page", async () => {
        const placed = await smoke.captureCheckout(
          async () => {
            if (touch) {
              const submit = page.getByRole("button", {
                name: message(locale, "checkout.submit"),
                exact: true,
              });
              await target44(submit);
              await reachable(submit);
              await repeatSubmit(submit);
            } else {
              await page.keyboard.press("Space");
              await page.keyboard.press("Space");
            }
            await expect(
              page.getByRole("button", {
                name: message(locale, "checkout.submitting"),
                exact: true,
              }),
            ).toBeDisabled();
          },
          { holdFirstRequestMs: 1_500 },
        );
        expect(placements, "Double activation emits exactly one placement request").toBe(1);
        await assertPlacedChoice(smoke, placed, expected);
        await expect(page).toHaveURL(new RegExp(`/uk/order/${placed.number}#t=`));
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: message(locale, "order.heading", { number: placed.number }),
            exact: true,
          }),
        ).toBeVisible();
        await expectCartBadge(page, 0, locale);
        expect(
          await page.evaluate(() => sessionStorage.getItem("fluxkit.checkoutDraft")),
          "Placement removes the contact draft",
        ).toBeNull();
        return placed;
      });
    await test.step("Keep the guest access token out of transport URLs, HTML, storage and logs", async () => {
      if (order.access !== "guest") throw new Error("Expected a guest access token.");
      const token = order.accessToken;
      const navigation = await page.reload();
      if (!navigation) throw new Error("Guest order reload produced no document.");
      await expect(page.getByRole("heading", { level: 1 })).toContainText(order.number);
      expect((await navigation.text()).includes(token), "Guest document is token-free").toBe(false);
      expect(navigation.headers()["referrer-policy"]).toBe("no-referrer");
      expect((await page.title()).includes(token), "Title is token-free").toBe(false);
      expect(
        JSON.stringify(await page.context().cookies()).includes(token),
        "Cookies are token-free",
      ).toBe(false);
      expect(
        (
          await page.evaluate(() =>
            JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
          )
        ).includes(token),
        "Storage is token-free",
      ).toBe(false);
      for (const request of requests) {
        expect(request.url.includes(token), "Request URL is token-free").toBe(false);
        expect(
          JSON.stringify(request.headers).includes(token),
          "Request headers are token-free",
        ).toBe(false);
      }
      expect(consoleLines.join("\n").includes(token), "Console is token-free").toBe(false);
    });
    await test.step("Switch the guest order locale while retaining its fragment privately", async () => {
      if (order.access !== "guest") throw new Error("Expected guest access.");
      if (touch) {
        for (const [from, to] of [
          ["uk", "en"],
          ["en", "uk"],
        ] as const) {
          await openLocale(page, from);
          const link = page
            .getByRole("banner")
            .getByRole("link", { name: message(from, `locale.name.${to}`), exact: true });
          if (from === "uk")
            await expect
              .poll(
                async () => (await link.getAttribute("href"))?.endsWith(`#t=${order.accessToken}`),
                { message: "Language link preserves private fragment" },
              )
              .toBe(true);
          // Return immediately: waiting for the second link's fragment would hide the early-switch regression.
          await activate(link);
          await expect(page.locator("html")).toHaveAttribute("lang", to);
          // Known product bug: the actionable locale fallback omits the fragment before hydration; early return loses guest access.
          expect(
            new URL(page.url()).hash === `#t=${order.accessToken}`,
            "Guest fragment survives touch locale selection",
          ).toBe(true);
        }
      } else {
        const banner = page.getByRole("banner");
        const menu = banner.getByRole("button", { name: /^(Menu|Меню)$/ });
        await tabTo(page, menu);
        await page.keyboard.press("Enter");
        const english = banner.getByRole("link", { name: "English", exact: true });
        await expect
          .poll(
            async () => (await english.getAttribute("href"))?.endsWith(`#t=${order.accessToken}`),
            {
              message: "Language link preserves private fragment",
            },
          )
          .toBe(true);
        await tabTo(page, english);
        await page.keyboard.press("Enter");
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
        expect(
          new URL(page.url()).hash === `#t=${order.accessToken}`,
          "Guest order fragment survives the first language switch",
        ).toBe(true);
        const translatedMenu = page
          .getByRole("banner")
          .getByRole("button", { name: /^(Menu|Меню)$/ });
        await tabTo(page, translatedMenu);
        await page.keyboard.press("Enter");
        await tabTo(
          page,
          page.getByRole("banner").getByRole("link", { name: "Українська", exact: true }),
        );
        await page.keyboard.press("Enter");
        await expect(page.locator("html")).toHaveAttribute("lang", "uk");
        // Known product bug: the actionable locale fallback omits the fragment before hydration; early return loses guest access.
        // Keep the keyboard activation above immediate so this assertion guards the real shopper path.
        expect(
          new URL(page.url()).hash === `#t=${order.accessToken}`,
          "Guest order fragment survives both language switches",
        ).toBe(true);
      }
    });
    await test.step("Cancel the guest order and verify the rendered cancelled status", async () => {
      if (touch) {
        await cancelThroughUi(page, locale);
      } else {
        const cancel = page.getByRole("button", {
          name: message(locale, "order.cancel"),
          exact: true,
        });
        await tabTo(page, cancel);
        await page.keyboard.press("Enter");
        const keep = page.getByRole("button", {
          name: message(locale, "order.cancel.no"),
          exact: true,
        });
        await expect(keep).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(cancel).toBeFocused();
        await page.keyboard.press("Enter");
        await tabTo(
          page,
          page.getByRole("button", { name: message(locale, "order.cancel.yes"), exact: true }),
        );
        await page.keyboard.press("Space");
      }
      await expect(
        page.getByText(message(locale, "order.cancel.done"), { exact: true }),
      ).toBeVisible();
      const [lookup] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === "/store/orders/lookup",
        ),
        page.reload(),
      ]);
      expect(lookup.status()).toBe(200);
      const stored = (await lookup.json()) as Order;
      expect(stored.number).toBe(order.number);
      expect(stored.status).toBe("cancelled");
      await expect(
        page.getByText(message(locale, "order.status.cancelled"), { exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: message(locale, "order.cancel"), exact: true }),
      ).toHaveCount(0);
    });
    if (order.access !== "guest") throw new Error("Expected guest order access.");
    await Promise.all(headerReads);
    const lookups = requests.filter(
      (request) => new URL(request.url).pathname === "/store/orders/lookup",
    );
    expect(lookups.length, "Guest lookup traffic is observed").toBeGreaterThan(0);
    expect(
      lookups.every(
        (request) => request.method === "POST" && request.body?.includes(order.accessToken),
      ),
      "Guest token travels in lookup POST bodies only",
    ).toBe(true);
    expect(fullHeaders.length, "Finished requests have complete browser headers").toBeGreaterThan(
      0,
    );
    expect(
      fullHeaders.some((entry) => JSON.stringify(entry.headers).includes(order.accessToken)),
      "Complete browser headers are token-free",
    ).toBe(false);
    expect(
      requests.some(
        (request) =>
          request.url.includes(order.accessToken) ||
          JSON.stringify(request.headers).includes(order.accessToken),
      ),
      "Final request URLs and headers are token-free",
    ).toBe(false);
    expect(consoleLines.join("\n").includes(order.accessToken), "Final console is token-free").toBe(
      false,
    );
  },
);

test(
  "@customer signed-in shopper checks out and cancels through the account order history",
  { tag: "@mobile" },
  async ({ page, smoke }) => {
    const locale = "en";
    let placements = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/store/checkout") placements += 1;
    });
    const identity = smoke.identity("account-checkout");
    await test.step("Create a tagged account and add one available physical product", async () => {
      await smoke.register(identity);
      const selected = await openAvailableProduct(page, smoke.api, { locale });
      await addProductToCart(page, selected, locale);
    });
    await completeCheckout(page, smoke, identity, locale);
    const submit = page.getByRole("button", {
      name: message(locale, "checkout.submit"),
      exact: true,
    });
    if (await hasTouch(page)) {
      await target44(submit);
      await reachable(submit);
    }
    const expected =
      await test.step("Check authoritative cart and delivery amounts in the visible checkout summary", () =>
        checkoutExpectation(page, smoke, locale));
    const order =
      await test.step("Place one unpaid signed-in order and verify its number", async () => {
        const placed = await smoke.captureCheckout(
          async () => {
            await repeatSubmit(
              page.getByRole("button", { name: message(locale, "checkout.submit"), exact: true }),
            );
            await expect(
              page.getByRole("button", {
                name: message(locale, "checkout.submitting"),
                exact: true,
              }),
            ).toBeDisabled();
          },
          { identity, holdFirstRequestMs: 1_500 },
        );
        expect(placements, "Pointer double click emits one placement request").toBe(1);
        await assertPlacedChoice(smoke, placed, expected);
        await expect(page).toHaveURL(new RegExp(`/en/account/orders/${placed.number}$`));
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: message(locale, "order.heading", { number: placed.number }),
            exact: true,
          }),
        ).toBeVisible();
        await expectCartBadge(page, 0, locale);
        expect(
          await page.evaluate(() => sessionStorage.getItem("fluxkit.checkoutDraft")),
          "Placement removes the contact draft",
        ).toBeNull();
        return placed;
      });
    await test.step("Open the placed order from account history", async () => {
      await activate(
        page.getByRole("link", { name: message(locale, "account.orders.back"), exact: true }),
      );
      const orders = page.getByRole("list", {
        name: message(locale, "account.orders.list.label"),
        exact: true,
      });
      await expect(orders.getByRole("listitem")).toHaveCount(1);
      await activate(
        orders.getByRole("link", {
          name: message(locale, "account.orders.number", { number: order.number }),
          exact: true,
        }),
      );
    });
    await test.step("Confirm cancellation in the account UI and check history", async () => {
      await cancelThroughUi(page, locale);
      const stored = await smoke.api.json<Order>(
        `/store/account/orders/${encodeURIComponent(order.number)}`,
      );
      expect(stored.number).toBe(order.number);
      expect(stored.status).toBe("cancelled");
      await activate(
        page.getByRole("link", { name: message(locale, "account.orders.back"), exact: true }),
      );
      await expect(
        page.getByRole("list", {
          name: message(locale, "account.orders.list.label"),
          exact: true,
        }),
      ).toContainText(message(locale, "order.status.cancelled"));
    });
  },
);
