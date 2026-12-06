import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { shopPages } from "../config/shop-pages";
import { contactsView } from "../lib/contacts";
import { messagesByLocale } from "../messages";
import { ShopPage } from "./shop-page";
import { sentinelTranslator } from "./test-helpers";

// Pin the template's demo delivery copy against the demo checkout.
// A client that rewrites delivery copy removes this file through `removes`.
const { uk, en } = messagesByLocale;

describe("the template's demo delivery copy", () => {
  it("lists one delivery method, the demo courier", () => {
    const page = shopPages.find((entry) => entry.slug === "delivery-and-payment");
    if (page === undefined) throw new Error("Missing delivery-and-payment page");
    const delivery = renderToStaticMarkup(
      <ShopPage page={page} locale="uk" t={sentinelTranslator()} contacts={contactsView()} />,
    );
    // One row per method the demo checkout really offers: the courier (UX round 2, batch 3A item 2).
    expect(delivery.match(/<th scope="row"/g)).toHaveLength(1);
    expect(delivery).toContain("§shopPages.delivery.methods.courier.cost");
    expect(delivery).not.toMatch(/§shopPages\.delivery\.methods\.(branch|pickup)\./);
  });

  it("promises no delivery or payment method the demo checkout does not offer (no branch, locker, pickup or cash)", () => {
    const delivery = shopPages.find((entry) => entry.slug === "delivery-and-payment");
    const keys = Object.keys(uk).filter(
      (key) => key.startsWith("shopPages.delivery.") || key.startsWith("shopPages.faq."),
    );
    expect(delivery).toBeDefined();
    for (const messages of [uk, en] as Record<string, string>[]) {
      for (const key of keys) {
        expect(messages[key], key).not.toMatch(
          /відділен|поштомат|самовивіз|післяплат|накладен|готівк|branch|locker|pickup|pick up|cash/i,
        );
      }
    }
  });
});
