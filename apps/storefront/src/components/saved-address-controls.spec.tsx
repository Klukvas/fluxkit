import { existsSync } from "node:fs";
import type { SavedAddress } from "@fluxkit/api-client";
import { createTranslator } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { checkoutConfig } from "../config/checkout";
import { checkoutPreferences } from "../config/checkout-preferences";
import { CHECKOUT_DRAFT_KEY, loadCheckoutDraft, saveCheckoutDraft } from "../lib/checkout-draft";
import {
  buildCheckoutBody,
  initialCheckoutValues,
  type CheckoutBodyContext,
} from "../lib/checkout-form";
import {
  initialSaveAddressValue,
  SAVE_ADDRESS_FIELD,
  type SaveAddressContext,
} from "../lib/checkout-save-address";
import { messagesByLocale } from "../messages";
import { SaveAddressCheckbox } from "./save-address-checkbox";
import { SavedAddressChoice } from "./saved-address-choice";
import { AddressBookEditor } from "./address-book-editor";
import { I18nProvider } from "./i18n-provider";

const t = createTranslator(messagesByLocale.en, "en");
const context: SaveAddressContext = {
  signedIn: true,
  requiresShipping: true,
  deliveryMode: "address",
};
const entry: SavedAddress = {
  id: "first",
  isDefault: true,
  lastUsedAt: "2026-12-03",
  createdAt: "2026-12-03",
  kind: "address",
  address: { countryCode: "UA", city: "Kyiv", line1: "2 Example Street" },
  pickupPoint: null,
};

it("offers the account editor active courier countries independently of the no-method fallback", () => {
  const editor = (courierCountries: string[]) =>
    renderToStaticMarkup(
      <I18nProvider locale="en" messages={messagesByLocale.en}>
        <AddressBookEditor
          entry={null}
          providers={[]}
          courierCountries={courierCountries}
          busy={false}
          onClose={() => {}}
          onSave={async () => null}
        />
      </I18nProvider>,
    );
  const served = ["IS", "JP"];
  expect(editor(served)).toContain('<option value="IS" selected="">');
  expect(editor(served)).toContain('<option value="JP">');
  expect(editor(served)).not.toContain(`<option value="${checkoutConfig.defaultCountry}"`);
  expect(editor([])).toContain(`<option value="${checkoutConfig.defaultCountry}" selected="">`);
});

function checkbox(override: Partial<SaveAddressContext>, checked = true) {
  return renderToStaticMarkup(
    <SaveAddressCheckbox
      context={{ ...context, ...override }}
      checked={checked}
      onChange={() => {}}
      t={t}
    />,
  );
}

describe("checkout saved-address controls", () => {
  it("ships unticked in the template, honors the shop default and shows the purpose", () => {
    const customized = [".fluxkit-client", ".fluxkit-fork"].some((marker) =>
      existsSync(new URL(`../../../../${marker}`, import.meta.url)),
    );
    const configured = checkoutPreferences.saveAddressDefaultChecked;
    if (!customized) expect(configured).toBe(false);
    expect(initialSaveAddressValue()).toBe(String(configured));
    const html = checkbox({}, initialSaveAddressValue() === "true");
    expect(html).toContain("Save this address to my account for future orders");
    expect(html.includes('checked=""')).toBe(configured);
  });

  it("hides the checkbox for guests, digital orders, store pickup and undecided shipping", () => {
    expect(checkbox({ signedIn: false })).toBe("");
    expect(checkbox({ requiresShipping: false })).toBe("");
    expect(checkbox({ deliveryMode: "store_pickup" })).toBe("");
    expect(checkbox({ deliveryMode: "unchosen" })).toBe("");
    expect(checkbox({ deliveryMode: "pickup_point" })).toContain('checked=""');
    expect(checkbox({ deliveryMode: "none" })).toContain('checked=""');
  });

  it("disables the checkbox and links its hint at capacity", () => {
    const html = checkbox({ addressBookFull: true });
    const hint = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(hint).toBeDefined();
    expect(html).toContain(`id="${hint}"`);
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('checked=""');
    expect(html).toContain("Your address book is full.");
  });

  it("renders a labelled group of native radios and New address only when there are choices", () => {
    const render = (entries: SavedAddress[], selectedId: string | null) =>
      renderToStaticMarkup(
        <SavedAddressChoice
          entries={entries}
          selectedId={selectedId}
          onSelect={() => {}}
          locale="en"
          t={t}
        />,
      );
    expect(render([], null)).toBe("");
    const html = render([entry], "first");
    expect(html).toContain("<legend");
    expect(html).toContain("Saved addresses");
    expect(html).toContain("2 Example Street, Kyiv, Ukraine");
    expect(html).toContain("New address");
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html.match(/name="savedAddressChoice"/g)).toHaveLength(2);
    expect(html).toMatch(
      /<input[^>]*(?:checked=""[^>]*value="first"|value="first"[^>]*checked="")/,
    );
    expect(render([entry], null)).toMatch(
      /<input[^>]*(?:checked=""[^>]*value="new"|value="new"[^>]*checked="")/,
    );
  });

  it("round-trips an explicit choice through the bounded draft without storing a book or a separate preference", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    };
    for (const checked of [true, false]) {
      const draft = { values: { [SAVE_ADDRESS_FIELD]: String(checked) }, methodCode: "courier" };
      saveCheckoutDraft(storage, draft, 1000);
      expect(loadCheckoutDraft(storage, 2000, "UA")).toEqual(draft);
      expect([...data.keys()]).toEqual([CHECKOUT_DRAFT_KEY]);
    }
  });

  it("sends the flag only for a checked, eligible, signed-in checkout", () => {
    const context: CheckoutBodyContext = {
      signedIn: true,
      requiresShipping: true,
      locale: "en",
      expectedTotal: { amount: 100, currency: "UAH" },
    };
    const body = (override: Partial<CheckoutBodyContext>, checkbox?: string) =>
      buildCheckoutBody(
        {
          ...initialCheckoutValues(checkoutConfig),
          ...(checkbox === undefined ? {} : { [SAVE_ADDRESS_FIELD]: checkbox }),
        },
        { ...context, ...override },
        checkoutConfig,
      );
    expect(body({}, "true")).toHaveProperty("saveAddress", true);
    expect(
      body(
        { delivery: { kind: "pickup_point", methodCode: "branch", pickupPointRef: "ref" } },
        "true",
      ),
    ).toHaveProperty("saveAddress", true);
    expect(body({ signedIn: false }, "true")).not.toHaveProperty("saveAddress");
    expect(body({ requiresShipping: false }, "true")).not.toHaveProperty("saveAddress");
    expect(
      body({ delivery: { kind: "store_pickup", methodCode: "store", pickupPointRef: "" } }, "true"),
    ).not.toHaveProperty("saveAddress");
    expect(body({}, "false")).not.toHaveProperty("saveAddress");
    expect(body({}, "not a boolean")).not.toHaveProperty("saveAddress");
    expect(body({})).not.toHaveProperty("saveAddress");
  });
});
