# Contract: storefront checkout config (phone keys, popular cities, address-book preference)

Status: draft (added 2026-12-03 with the phone country picker; `popularCities` added the same day with the city chips, and the
address-book preference with saved addresses; the orchestrator approved these config additions on the owner's behalf). Only the keys
below are contract. The rest of `CheckoutConfig` (`allowedShippingCountries`, `defaultCountry`, `addressFields`) stays internal until it is listed here.
Covered by SemVer: a new key is minor, renaming or removing a key is major with a note in `docs/migrations/`. Default values are NOT contract.

## File

`apps/storefront/src/config/checkout.ts` exports `checkoutConfig: CheckoutConfig`, data only. Its phone keys are read by `PhoneField`
(`components/phone-field.tsx`, rules in `lib/phone.ts`) wherever a phone is typed: the account profile and the checkout's Contact section.
No component hardcodes a country. `popularCities` is read by the city chips of the checkout's pickup point fields (`components/popular-city-chips.tsx`,
matching in `lib/popular-city.ts`).

## Shape

| Key | Type | Default | Meaning |
|---|---|---|---|
| `phoneDefaultCountry` | `CountryCode` (ISO 3166-1 alpha-2, as `libphonenumber-js` knows it) | `"UA"` | The shop's own country. Preselected in the phone field's country picker. A number of this country is held in its national form (`(50) 123-45-67` for UA). Numbers typed without `+` are read as this country's. Submit and the API still receive E.164. |
| `popularCities` | `Readonly<Record<string, PopularCitiesConfig>>`, where each entry has `cities: readonly string[]` and `nameFormat: "cityKindPrefix" \| "plain"` | `nova_post: { cities: ["kyiv", "kharkiv", "odesa", "dnipro", "lviv"], nameFormat: "cityKindPrefix" }`, `fake: { cities: ["kyiv", "lviv", "odesa"], nameFormat: "plain" }` | Ordered chips by shipping provider code. Each city id names an i18n label (`checkout.shipping.city.popular.<id>`, uk and en), never a carrier ref. A missing entry or empty `cities` list shows no chips. `fake` is test-only. |
| `phonePreferredCountries` | `readonly CountryCode[]` | `["UA", "PL", "DE", "MD", "RO", "SK", "HU", "CZ", "GB", "US"]` | Listed in the picker right after `phoneDefaultCountry`, in this order. The default country and codes `libphonenumber-js` does not know are skipped. Every other country follows, sorted by its localized name (`Intl.DisplayNames`, `Intl.Collator` of the page locale). |

## Popular city chips: what a click does

The chip's translated label is sent to the same city search the field uses (`GET /store/shipping/providers/{code}/cities`, the page locale, `limit` 20).
The chip selects a city only when exactly one result matches the carrier's declared `nameFormat`. Other rows do not count.

- `cityKindPrefix` requires the exact city kind of the page locale followed by the label (`місто` for `uk`, `city` for `en`). Bare names and other prefixes do not match. A locale without a configured city kind matches nothing. The region may be `null` or a string without a comma.
- `plain` requires the exact bare label and a non-null region without a comma. Use it only for carriers that do not return villages with bare names, such as the test-only `fake`. A bare same-name village with only a district in its region would also match this format.
- The no-comma check is about the shape of the provider's `region` answer. It does not identify whether a single region part is a district or an oblast. Name comparisons normalize Unicode NFC, apostrophes, whitespace and locale case.
- Starting a chip search suspends the typed lookup. An empty or failed chip search shows the field's own message and reruns the previous non-empty query with the normal debounce and minimum length. Typing, picking manually or leaving the fields cancels the chip search without restoring the old query.

The chosen city fills the field exactly as a manual pick does and the focus moves to the branch/locker picker. The chips show only while no city is chosen;
clearing or editing the chosen city shows them again.

## Not in this file

- Which countries exist, their dial codes and number lengths: the `libphonenumber-js` "min" metadata.
- Country names: the browser's and Node's `Intl.DisplayNames`; flags are regional-indicator emoji computed from the code.
- The national input mask: `NATIONAL_PHONE_FORMATS` in `lib/phone.ts` (a country convention, not shop config; UA only, other countries format with `AsYouType`).
- The server rule for a phone (`normalizePhone` in core): unchanged by these keys.
- Which settlements a carrier knows and how it names them: the provider plugin's city search (unchanged by `popularCities`).


## Saving an address at checkout

`apps/storefront/src/config/checkout-preferences.ts` exports data-only `checkoutPreferences`.

| Key | Type | Template default | Meaning |
|---|---|---|---|
| `saveAddressDefaultChecked` | `boolean` | `false` | Initial save-address checkbox for signed-in shoppers placing an order for delivery. A restored draft choice takes precedence. The box is hidden for digital orders and store pickup, and disabled when the loaded book is full. A new request includes `saveAddress: true` only when the box is eligible, checked and the book is not known to be full. An unchanged retry keeps the original request and idempotency key even if capacity changes. |

A client overlay may replace this file. Remembering a place for later orders is a separate purpose from fulfilling the current order. Before preselecting the option, document the shop's basis, retention and how shoppers can remove their saved addresses. See [ADR 0069](../adr/0069-saved-customer-addresses.md).
