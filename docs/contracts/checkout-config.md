# Contract: storefront checkout config

Status: draft (added 2026-12-03 with the phone country picker; the orchestrator approved the config addition on the owner's behalf). The two phone keys and the address-book preference below are contract. The rest of `CheckoutConfig` (`allowedShippingCountries`, `defaultCountry`, `addressFields`) stays internal until it is listed here.
Covered by SemVer: a new key is minor, renaming or removing a key is major with a note in `docs/migrations/`. Default values are NOT contract.

## File

`apps/storefront/src/config/checkout.ts` exports `checkoutConfig: CheckoutConfig`, data only. Its phone keys are read by `PhoneField`
(`components/phone-field.tsx`, rules in `lib/phone.ts`) wherever a phone is typed: the account profile and the checkout's Contact section.
No component hardcodes a country.

## Shape

| Key | Type | Default | Meaning |
|---|---|---|---|
| `phoneDefaultCountry` | `CountryCode` (ISO 3166-1 alpha-2, as `libphonenumber-js` knows it) | `"UA"` | The shop's own country. Preselected in the phone field's country picker. A number of this country is held in its national form (`(50) 123-45-67` for UA). Numbers typed without `+` are read as this country's. Submit and the API still receive E.164. |
| `phonePreferredCountries` | `readonly CountryCode[]` | `["UA", "PL", "DE", "MD", "RO", "SK", "HU", "CZ", "GB", "US"]` | Listed in the picker right after `phoneDefaultCountry`, in this order. The default country and codes `libphonenumber-js` does not know are skipped. Every other country follows, sorted by its localized name (`Intl.DisplayNames`, `Intl.Collator` of the page locale). |

## Not in this file

- Which countries exist, their dial codes and number lengths: the `libphonenumber-js` "min" metadata.
- Country names: the browser's and Node's `Intl.DisplayNames`; flags are regional-indicator emoji computed from the code.
- The national input mask: `NATIONAL_PHONE_FORMATS` in `lib/phone.ts` (a country convention, not shop config; UA only, other countries format with `AsYouType`).
- The server rule for a phone (`normalizePhone` in core): unchanged by these keys.


## Saving an address at checkout

`apps/storefront/src/config/checkout-preferences.ts` exports data-only `checkoutPreferences`.

| Key | Type | Template default | Meaning |
|---|---|---|---|
| `saveAddressDefaultChecked` | `boolean` | `false` | Initial save-address checkbox for signed-in shoppers placing an order for delivery. A restored draft choice takes precedence. The box is hidden for digital orders and store pickup, and disabled when the loaded book is full. A new request includes `saveAddress: true` only when the box is eligible, checked and the book is not known to be full. An unchanged retry keeps the original request and idempotency key even if capacity changes. |

A client overlay may replace this file. Remembering a place for later orders is a separate purpose from fulfilling the current order. Before preselecting the option, document the shop's basis, retention and how shoppers can remove their saved addresses. See [ADR 0069](../adr/0069-saved-customer-addresses.md).
