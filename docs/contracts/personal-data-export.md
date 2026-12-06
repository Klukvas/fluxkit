# Contract: personal data export

Status: draft. The document builder is implemented in `packages/core/src/privacy/export.ts` (ADR 0033 decision 7, privacy plan step 3); `GET /store/account/data-export` and `POST /admin/privacy/requests/{id}/export` serve it (plan step 6, `docs/api/privacy.md`). Since version: unreleased.

## Format `fluxkit.personal-data-export/v1`

JSON, UTF-8. The top-level keys appear in this order: `format`, `generatedAt`, `subject`, `account`, `addresses`, `orders`, `mail`, `emailSuppressions`, `sessions`, `cart`, `processors`.

| Key | Shape |
|---|---|
| `format` | the string `fluxkit.personal-data-export/v1` |
| `generatedAt` | ISO 8601 UTC string |
| `subject` | `{kind: "customer" \| "email"}` |
| `account` | the customer's `email`, `firstName`, `lastName`, `phone`, `isActive`, `emailVerifiedAt`, `emailConfirmedInSessionAt` (nullable, set by session-bound verification), `lastLoginAt`, `passwordChangedAt`, `createdAt`, `updatedAt`; `firstName`, `lastName` and `phone` are nullable; the whole account is `null` for a guest subject |
| `addresses[]` | Kind, default flag, and ISO timestamps `lastUsedAt`, `createdAt` and `updatedAt`, plus `address` (courier place fields only) or `pickupPoint: {providerCode, number, kind, cityName, description}`. No recipient fields, identifiers, carrier refs or dedup hashes. `[]` without an account. Additive in v1 (ADR 0069). |
| `orders[]` | `number`, `status`, `locale`, `currency`, amounts (`subtotalAmount`, `shippingTotal`, `discountTotal`, `taxTotal`, `totalAmount`, minor-unit integers), times (`placedAt`, `expiresAt`, `paidAt`, `customerAttachedAt` (nullable, when a guest order joined the account), `fulfilledAt`, `cancelledAt`, `expiredAt`), `cancellationReason`, `paymentReference`, `contact` (`email`, `phone`, `firstName`, `lastName`; all `null` on an erased order), `shippingAddress` and `billingAddress` (`countryCode` plus the address fields; only `countryCode` on an erased order), `lines[]` (with `discountAmount`, the line's share of the discount, 0 without one), `adjustments[]`, `shippingMethod` (with `discountAmount` and `estimatedCarrierAmount`, `null` when none was recorded), `discount` (the discount snapshot: `source`, `revision`, `code`, `type`, `currency`, `basisPoints`, `configuredAmount`, `merchandiseAmount`, `shippingAmount`, `createdAt`; no definition or row id; `null` without a discount), `shipments[]`, `payments[]` (with `refunds[]`), `statusHistory[]` |
| `mail[]` | `templateKey`, `locale`, `status`, `createdAt`, `sentAt` (no body is stored, so none is exported) |
| `emailSuppressions[]` | `reason`, `sourceProvider`, `firstSeenAt`, `lastSeenAt` in verified address scope only; no repeated address, entry ID, receipt or event key |
| `sessions[]` | `createdAt`, `lastSeenAt` |
| `cart` | `{lines: [{sku, title, quantity, seenUnitAmount, seenCurrency}], discountSelection: {source, code} \| null}` or `null` |
| `processors[]` | `{kind: "email" \| "payment" \| "shipping", name}` of every currently configured primary/fallback email provider in chain order and configured payment/shipping providers; no legal role, account identity or credential is stated |

## Rules

- Times are ISO strings; money is a minor-unit integer next to a currency code; absent values are `null`, never omitted (except optional address fields).
- Shop COD bank profiles (D22) are outside the shopper subject scope. The export and erasure paths never traverse `cod_bank_profile_version` or disclose its agreement, tax ID or IBAN. The order (D8) and shipment (D13) version pins are internal payout bindings, excluded from the export and retained on anonymisation.
- Never present at any depth: password and token hashes, `accessTokenHash`, `requestFingerprint`, idempotency keys, `providerRef`, `providerPaymentId`, `redirectUrl`, admin ids and `createdBy`, lockout counters, any key ending in `Id`. The builder copies only the keys above; `findForbiddenExportKeys` is the scanner the tests (and later the API specs) use.
- A change of an existing key or meaning is a new format version (`v2`) served next to `v1`; adding a key is a minor change.
- TODO(fluxkit): legal review of the content (plan task O4) before an EU launch.

- Shared email suppression is address-scoped (ADR 0056): verified customer address or an operator email-subject request only. An unverified account exports an empty `emailSuppressions` list and cannot erase the global block. No webhook receipt is exported. This additive field retains v1.

- `processors` enumerates the complete configured email chain even if a fallback has not accepted this subject's mail. Configuration is not a per-message delivery history; removed historical processors cannot be reconstructed from this list. Actual accepting provider, pins/routes, cooldown/probe tokens, usage comparisons, account identities and secrets are not added to `mail` or the export. The advisory retained usage meter never changes subject scope, erasure or retention.

- PR1 adds nullable order `paymentMethod` (D8 accounting code), kept/exported after contact anonymisation. NULL is legacy/manual unspecified; no method is inferred from a payment attempt. Method-change outbox payloads contain IDs/bounded codes only; no new personal-data table or method-history journal.

- ADR 0062 §5 adds `resolutionOutcome` (`succeeded`, `not_accepted` or `null`) and `resolvedAt` (ISO string or `null`) to each `payments[].refunds[]` entry (`amount`, `currency`, `status`, `reason`, `createdAt`): an operator's evidence resolution of an uncertain refund. The evidence reference and the resolving admin are never exported. This additive field retains v1.

- ADR 0063 (cash on delivery) adds `orders[].codClosureEvidence` (the operator's evidence reference of a closed COD order; `null` otherwise and after anonymisation), `orders[].codPayout` (`{carrier, waybill, payoutReference, grossAmount, netAmount, currency, createdAt}` of a settled COD order, `null` otherwise; never the admin who entered it) and `orders[].shipments[].cashOnDelivery` (`{amount, currency, confirmedAmount, confirmedCurrency}` the carrier was asked to collect and confirmed, `null` for a shipment without COD). The order's `cod_shipment_id` and closure disposition, the attention items (with their payout reference and resolution note), the operation claim and the operator's reason in the shipment journal (the journal is not exported) are internal and not exported. Additive; v1 retained.

- Discounts PR 2 adds `orders[].lines[].discountAmount`, `orders[].shippingMethod.discountAmount`, `orders[].shippingMethod.estimatedCarrierAmount`, `orders[].discount` and `cart.discountSelection` (additive; v1 retained). Internal ids of the snapshot (`id`, `order_id`, `adjustment_id`, `source_id`) are not exported.
