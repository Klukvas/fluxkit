import type { CountryCode } from "libphonenumber-js/min";

/**
 * Shop-specific checkout settings (plan, "Theming and layout composition"; API gap 14: the API has no such settings). Read
 * by the checkout form in step 7, never hardcoded in a component. Internal to the storefront in v1.
 */

/**
 * `Address` members of `POST /store/checkout` the form can show. `countryCode` is always shown with an address (a select);
 * the `recipient*` members are not sent: the order's contact is the recipient (`lib/checkout-form.ts`).
 */
export type AddressFieldName = "region" | "city" | "postalCode" | "line1" | "line2";

export interface AddressFieldConfig {
  name: AddressFieldName;
  required: boolean;
}

export interface PopularCitiesConfig {
  cities: readonly string[];
  nameFormat: "cityKindPrefix" | "plain";
}

export interface CheckoutConfig {
  /**
   * ISO 3166-1 alpha-2 codes the country select lists ONLY when the shop has no active shipping method (the checkout
   * without delivery). With methods, the select lists the countries the methods serve (`servedCountries`, from
   * `GET /store/shipping/options`) and this list is not used.
   */
  allowedShippingCountries: readonly string[];
  /** Preselected country; must be one of `allowedShippingCountries`. With methods it is kept when some method serves it. */
  defaultCountry: string;
  /** Address fields shown under the country, in order. */
  addressFields: readonly AddressFieldConfig[];
  /**
   * The country a phone number typed without `+` belongs to (formatting while typing and the check before submit,
   * `lib/phone.ts`; 2026-11-02). ISO 3166-1 alpha-2.
   */
  phoneDefaultCountry: CountryCode;
  /** Countries shown after the shop default, before the localized alphabetical list; duplicates are skipped. */
  phonePreferredCountries: readonly CountryCode[];
  /** Ordered city ids and the result name format by pickup carrier. Labels are in `checkout.shipping.city.popular.<id>`. */
  popularCities: Readonly<Record<string, PopularCitiesConfig>>;
}

export const checkoutConfig: CheckoutConfig = {
  allowedShippingCountries: ["UA"],
  defaultCountry: "UA",
  phoneDefaultCountry: "UA",
  phonePreferredCountries: ["UA", "PL", "DE", "MD", "RO", "SK", "HU", "CZ", "GB", "US"],
  popularCities: {
    nova_post: {
      cities: ["kyiv", "kharkiv", "odesa", "dnipro", "lviv"],
      nameFormat: "cityKindPrefix",
    },
    // Test-only carrier used by the storefront e2e suite.
    fake: { cities: ["kyiv", "lviv", "odesa"], nameFormat: "plain" },
  },
  addressFields: [
    { name: "region", required: false },
    { name: "city", required: true },
    { name: "postalCode", required: false },
    { name: "line1", required: true },
    { name: "line2", required: false },
  ],
};
