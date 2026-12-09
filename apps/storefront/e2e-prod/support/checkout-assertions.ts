import { activate } from "./mobile.ts";
import type {
  Cart,
  Money,
  Order,
  ShippingCity,
  ShippingOption,
  ShippingOptions,
} from "@fluxkit/api-client";
import type { Page } from "@playwright/test";
import { formatMoney } from "../../src/lib/money.ts";
import { expect, type SmokeFixture } from "./fixtures.ts";
import { tabTo } from "./keyboard.ts";
import { object, type RecordedOrder } from "./ledger.ts";
import { message, type SmokeLocale } from "./messages.ts";

export const novaPostCityUnavailable =
  "The successful Nova Post city directory has no unique unambiguous Kyiv city; no carrier data is changed.";
export const novaPostPointsUnavailable =
  "The successful Nova Post pickup-point directory is empty for the selected Kyiv city; no carrier data or waybill is created.";

function directoryItems(value: unknown): unknown[] {
  const page = object(value);
  const items = page["items"];
  if (
    !Array.isArray(items) ||
    !Number.isSafeInteger(page["total"]) ||
    Number(page["total"]) < 0 ||
    !Number.isSafeInteger(page["limit"]) ||
    Number(page["limit"]) < 1 ||
    !Number.isSafeInteger(page["offset"]) ||
    Number(page["offset"]) < 0 ||
    typeof page["stale"] !== "boolean" ||
    items.length > Number(page["limit"]) ||
    items.length > Number(page["total"]) ||
    (items.length === 0 && Number(page["total"]) !== 0)
  )
    throw new Error("Malformed successful shipping directory page.");
  return items;
}

/** A successful but absent/ambiguous carrier city is a data precondition; malformed responses still fail. */
export function readNovaPostKyiv(value: unknown): ShippingCity | null {
  const cities = directoryItems(value).map((value): ShippingCity => {
    const city = object(value);
    const ref = city["ref"];
    const name = city["name"];
    const region = city["region"];
    if (
      typeof ref !== "string" ||
      ref.trim() === "" ||
      typeof name !== "string" ||
      name.trim() === "" ||
      (region !== null && typeof region !== "string")
    )
      throw new Error("Malformed successful shipping city record.");
    return { ref, name, region };
  });
  // Mirrors src/lib/popular-city.ts: exact city-kind/name plus a region without comma-separated district ambiguity.
  const matches = cities.filter(
    (city) => city.name === "місто Київ" && !city.region?.includes(","),
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** A valid empty pickup answer can skip; existing API records must still be selectable in the real UI. */
export function hasNovaPostPickupPoints(value: unknown): boolean {
  const items = directoryItems(value);
  for (const value of items) {
    const point = object(value);
    const fields = ["ref", "number", "cityRef", "cityName", "countryCode", "description"];
    if (
      fields.some((field) => typeof point[field] !== "string" || point[field].trim() === "") ||
      !["branch", "locker"].includes(String(point["kind"])) ||
      (point["maxWeightGrams"] !== null &&
        (!Number.isSafeInteger(point["maxWeightGrams"]) || Number(point["maxWeightGrams"]) < 0))
    )
      throw new Error("Malformed successful shipping pickup-point record.");
  }
  return items.length > 0;
}

export type CheckoutExpectation = {
  cart: Cart;
  option: ShippingOption;
  address: Record<string, string>;
  pickupLabel: string | null;
};

export async function checkoutExpectation(
  page: Page,
  smoke: SmokeFixture,
  locale: SmokeLocale,
  keyboard = false,
): Promise<CheckoutExpectation> {
  const cart = await smoke.api.json<Cart>(`/store/cart?locale=${locale}`);
  const { options } = await smoke.api.json<ShippingOptions>(
    `/store/shipping/options?country=UA&locale=${locale}`,
  );
  const selected = await page.locator('input[name="shipping.methodCode"]:checked').inputValue();
  const option = options.find((entry) => entry.methodCode === selected && entry.available);
  if (!option?.price || !option.total)
    throw new Error("Selected delivery must have authoritative price and total.");
  const toggle = page.locator('[aria-controls="checkout-summary-details"]');
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
    if (keyboard) {
      await tabTo(page, toggle);
      await page.keyboard.press("Enter");
    } else await activate(toggle);
  }
  const row = (key: string) =>
    page
      .locator("#checkout-summary-details dl > div")
      .filter({ has: page.locator("dt").getByText(message(locale, key), { exact: true }) })
      .locator("dd");
  const money = (value: Money) => formatMoney(value, undefined, locale);
  await expect(row("cart.summary.subtotal")).toHaveText(money(cart.subtotal));
  await expect(row("cart.summary.total")).toHaveText(money(option.total));
  const shippingText =
    option.payer === "recipient_on_delivery"
      ? message(
          locale,
          option.estimate
            ? "checkout.shipping.price.onDeliveryEstimate"
            : "checkout.shipping.price.onDelivery",
          option.estimate ? { estimate: money(option.estimate) } : undefined,
        )
      : option.price.amount === 0
        ? message(locale, "checkout.shipping.price.free")
        : money(option.price);
  await expect(row("checkout.summary.shipping")).toHaveText(shippingText);
  const address: Record<string, string> = {};
  if (option.kind === "address") {
    for (const key of ["countryCode", "region", "city", "postalCode", "line1", "line2"]) {
      const input = page.locator(`[name="shippingAddress.${key}"]`);
      if (await input.count()) address[key] = await input.inputValue();
    }
  }
  const pickupLabel =
    option.kind === "pickup_point"
      ? await page.locator('[name="shipping.pickupPointRef"]').inputValue()
      : null;
  if (keyboard)
    await tabTo(
      page,
      page.getByRole("button", { name: message(locale, "checkout.submit"), exact: true }),
    );
  return { cart, option, address, pickupLabel };
}

export async function assertPlacedChoice(
  smoke: SmokeFixture,
  recorded: RecordedOrder,
  expected: CheckoutExpectation,
): Promise<void> {
  const intent = smoke.ledger.checkouts.find((entry) => entry.id === recorded.id);
  if (!intent) throw new Error("Placed order has no captured shopper choice.");
  expect(intent.data["expectedTotal"]).toEqual(expected.option.total);
  const shipping = object(intent.data["shipping"]);
  expect(shipping["methodCode"]).toBe(expected.option.methodCode);
  const order =
    recorded.access === "guest"
      ? await smoke.api.json<Order>("/store/orders/lookup", {
          method: "POST",
          data: { number: recorded.number, accessToken: recorded.accessToken },
        })
      : await smoke.api.json<Order>(`/store/account/orders/${recorded.number}`);
  expect(order.status).toBe("awaiting_payment");
  expect(order.subtotal).toEqual(expected.cart.subtotal);
  expect(order.total).toEqual(expected.option.total);
  expect(order.shippingTotal).toEqual(expected.option.price);
  expect(order.discountTotal).toEqual(expected.option.discountTotal);
  expect(order.shipping?.methodCode).toBe(expected.option.methodCode);
  expect(order.shipping?.kind).toBe(expected.option.kind);
  expect(order.shipping?.providerCode).toBe(expected.option.providerCode);
  expect(order.shipments).toEqual([]);
  if (expected.option.kind === "address") {
    const sent = object(intent.data["shippingAddress"]);
    for (const [key, value] of Object.entries(expected.address).filter(
      ([, value]) => value !== "",
    )) {
      expect(sent[key] === value, "Placement retains the shopper's address choice").toBe(true);
      expect(
        object(order.shippingAddress)[key] === value,
        "Order snapshot retains the shopper's address choice",
      ).toBe(true);
    }
  } else if (expected.option.kind === "pickup_point") {
    expect(order.shipping?.destination?.providerRef).toBe(shipping["pickupPointRef"]);
    const destination = order.shipping?.destination;
    expect(
      destination !== null &&
        destination !== undefined &&
        expected.pickupLabel?.includes(destination.number) &&
        expected.pickupLabel.includes(destination.description),
      "Order snapshot retains the selected public pickup point",
    ).toBe(true);
  }
}
