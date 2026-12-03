# Contract: storefront checkout config (phone keys)

Status: draft (added 2026-12-03 with the phone country picker; the orchestrator approved the config addition on the owner's behalf). Only the two phone keys
below are contract. The rest of `CheckoutConfig` (`allowedShippingCountries`, `defaultCountry`, `addressFields`) stays internal until it is listed here.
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
