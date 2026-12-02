# API: coupons feature

Optional feature `coupons` (`FEATURES_ENABLED`, off by default; the storefront control is the slice of discounts PR 4 and the admin screens the slice of PR 5, `packages/features/coupons/README.md`; the admin formats the report's integer strings from their digits and sends dates as UTC instants). Plan
`docs/plans/2026-11-27-discounts.md` (sections 6, 9 and 10), package `packages/features/coupons` (README: tables, evaluation, removal).
With the flag off none of these routes exists: `404` like an unknown path. Not part of `docs/api/openapi.json`, which lists core routes
only; the feature's own spec (`packages/features/coupons/src/permissions.spec.ts`) checks that this table lists exactly the routes the
feature declares, with their permission. Errors are `application/problem+json` (`docs/api/catalog.md`, Conventions).

| Endpoint | Auth | Purpose | Request | Response | Errors | Flag |
|---|---|---|---|---|---|---|
| `PUT /store/cart/coupon` | guest cart cookie or customer session; `X-Fluxkit-CSRF: 1` | Select a code on the requester's existing live cart (`docs/api/cart.md`, "Discount selection": one code per cart, replaced atomically, a refusal keeps the previous one, the same code again is a no-op) | body `{code}` (strict; a string of 1 to 128 characters; ASCII trimmed and upper-cased, then `^[A-Z0-9][A-Z0-9_-]{2,31}$`); query `locale` only | `200` cart with `discount: {source: "coupons", code, status}` | `400 validation_failed` (`required`, `invalid_type`, `too_small`, `too_big`, `unknown_field`, `invalid_format` at `code`; checked before any lookup and before the rate windows); `403` without the CSRF header; `404` no live cart; `409 discount_unavailable` (one generic answer: unknown, inactive, deleted, not started, expired, currency, scope, minimum, use limit, a per-customer-limited code for a guest); `429` with `Retry-After` | `coupons` |
| `DELETE /store/cart/coupon` | same | Remove the cart's `coupons` selection (idempotent; a selection of another source stays) | no body (or `{}`); query `locale` only | `200` cart | `400` (a body field, an unknown parameter), `403`, `404`, `429` | `coupons` |
| `GET /admin/coupons` | admin `orders.read` | Coupons, the most recently changed first (`updatedAt`, then id) | query `page` (>= 1), `limit` (1 to 100, default 20), `active` (`true`/`false`), `type` (`percentage`, `fixed`, `free_shipping`), `deleted` (`false` default: live coupons only; `true`: deleted ones only); `(page - 1) * limit` at most 10 000 | `200 {items: [admin coupon], total, page, limit}` | 400 | `coupons` |
| `GET /admin/coupons/report` | admin `orders.read` | Placements, uses and savings of every coupon by currency in a period, one consistent snapshot | query `from`, `to` (ISO 8601 instants, required; half-open `[from, to)`, `to` after `from`, at most 366 days) | `200` report (below) | 400 (`required`, `invalid_format`, `out_of_range` at `to`) | `coupons` |
| `GET /admin/coupons/{id}` | admin `orders.read` | One coupon (deleted ones too) | path `id` | `200` admin coupon | 400 (`id`), 404 | `coupons` |
| `GET /admin/coupons/{id}/uses` | admin `orders.read` | The orders that used the coupon, newest first | query `page`, `limit` (1 to 100, default 20), optional `from` and `to` together (as the report; the snapshot's time) | `200 {items: [use], total, page, limit}` | 400, 404 | `coupons` |
| `POST /admin/coupons` | admin `discounts.manage`; `X-Fluxkit-CSRF: 1` | Create a coupon, always inactive | body below (`code`, `type`, `scope` required; no `active`) | `201` admin coupon, `Location: /admin/coupons/{id}` | 400 (below), 409 `conflict` at `code` (constraint `coupon_code_key`: taken, also by a deleted coupon) | `coupons` |
| `PATCH /admin/coupons/{id}` | admin `discounts.manage`; CSRF | Change the sent fields; `active: true` activates, `false` deactivates | body below with the required `revision` | `200` admin coupon with the new `revision` | 400, 404, 409 `rule_violation` (`coupon_revision_stale`, `coupon_code_immutable`, `coupon_type_immutable`, `coupon_limit_below_uses`, `coupon_deleted`) | `coupons` |
| `DELETE /admin/coupons/{id}` | admin `discounts.manage`; CSRF | Soft delete: inactive, targets and currency rows removed, the code reserved for ever; again: the same answer | path `id` | `204` | 400 (`id`), 404 | `coupons` |
| `POST /admin/coupons/code-suggestions` | admin `discounts.manage`; CSRF | One random code no coupon uses now (not reserved; no bulk) | no body (or `{}`) | `200 {code}` (16 characters `A`-`Z`, `2`-`7`, from the server's CSPRNG) | 400 (a body field) | `coupons` |

Admin routes follow the `/admin` rules: signed out `401`, a role without the permission `403` (the viewer has neither `orders.read`
nor `discounts.manage`; owner and manager have both), the `X-Fluxkit-CSRF: 1` header on writes, `Cache-Control: no-store`.

## Admin shapes

- Create body (strict; an unknown field is `400 unknown_field`): `code` (as typed: ASCII trimmed and upper-cased, then the code
  pattern above, else `invalid_format`), `type` (`percentage`, `fixed`, `free_shipping`), `basisPoints` (percentage only: 1 to 10 000),
  `scope` (`order`, `category`, `product`, `variant`; free shipping only `order`), `targets` (the scope's catalog ids, at most 100; none
  for `order`; a category covers its descendants, a product its variants), `allowSaleItems` (default `false`: lines whose compare-at price
  is above the price are excluded), `startsAt`, `endsAt` (ISO 8601 or `null`; half-open `[startsAt, endsAt)`, UTC), `totalLimit`,
  `perCustomerLimit` (1 to 2 147 483 647 or `null`; a per-customer limit makes the code unavailable to guests), `currencies`
  (`[{currency, fixedAmount, minimumSubtotal}]`, minor units: `fixedAmount` 1 to 10^12, fixed type only and then in every row;
  `minimumSubtotal` 0 to 10^12; rows restrict the currencies a code is offered in; a fixed code needs at least one).
- PATCH body (strict): `revision` (required: the one last read) and any create field plus `active`. `targets` and `currencies` replace
  the whole set; `null` clears a nullable field; a change of `scope` must send the new scope's `targets` (`required` at `targets`).
  `code` and `type` may be sent only with their stored values. A deleted coupon cannot be changed.
- Definition errors: `400 validation_failed`, `errors[]` with the field `path` (`basisPoints`, `targets.3`, `currencies.1.fixedAmount`)
  and the rule as `code`: `code_format`, `basis_points_range`, `basis_points_forbidden`, `free_shipping_order_scope`, `targets_forbidden`,
  `targets_required`, `targets_too_many`, `target_format`, `target_duplicate`, `dates_order`, `limit_range`, `fixed_currency_required`,
  `currency_unknown`, `currency_duplicate`, `currency_terms_empty`, `fixed_amount_required`, `fixed_amount_forbidden`,
  `fixed_amount_range`, `minimum_range`, `minimum_coverage`; and `target_not_found` for a target the catalog does not have at the write
  (checked with the catalog rows locked until the commit, so it cannot be deleted in between).
- `409 rule_violation` `coupon_limit_below_uses`: `errors[]` `below_uses` at `totalLimit` (lower than the uses so far) and/or
  `perCustomerLimit` (lower than the most uses by one customer). A use is an order with the code's savings that is not an unpaid
  cancellation or expiry (owner answer 1A). Read under the coupon's row lock, so no new use can commit meanwhile.
- Admin coupon: `{id, code, type, basisPoints, scope, targets: [{id, removed}], allowSaleItems, active, startsAt, endsAt, totalLimit,
  perCustomerLimit, currencies: [{currency, fixedAmount, minimumSubtotal}], revision, deleted, deletedAt, createdAt, updatedAt}`.
  `removed: true`: the catalog no longer has the target; it never matches a line and never widens the scope.
- Use: `{orderId, orderNumber, placedAt, orderStatus, state, revision, currency, merchandiseSavings, shippingSavings, savings}`;
  `state` `held` (awaiting payment, holds its use), `released` (an unpaid cancellation or expiry: the use is free again), `paid` (keeps
  its use, also when cancelled or refunded later). No contact, email or customer data.
- Report: `{asOf, from, to, rows: [{couponId, code, deleted, currency, placements, uses, held, released, paid, grantedSavings,
  paidSavings}], refunds: [{couponId, code, currency, refunded, external}]}`. One row per coupon and currency with an order discounted
  in `[from, to)` (the snapshot's time), classified by the order's state at `asOf` (the time of the report's one read snapshot): `uses` =
  `held` + `paid`; `grantedSavings` the savings of the uses, `paidSavings` of the paid orders. Every count and amount is an exact base-10
  integer STRING (sums can pass 2^53). `refunds`: money returned on the succeeded payments of the same orders, NOT attributed to the
  discount (a refund is an amount of the payment only): `refunded` our succeeded refunds, `external` what the provider's stored final
  amount shows returned outside the shop beyond our active refunds. Refunds never lower `grantedSavings` or `paidSavings`.
  A definition id of order history that the feature's table no longer has (its rows were removed by hand, for example by the feature's
  down migration and a later re-install) is reported with `code: null` and `deleted: true`; its counts and amounts are still exact.

## Store route notes

- Both store routes only call the host's `CART_EXTENSION_PORT`, so everything in `docs/api/cart.md`, "Discount selection" applies (owner
  resolution, `no-store`, the `couponApply`/`couponApplyCart` and `couponRemove`/`couponRemoveCart` windows). The code is never in a URL,
  a log line or an error body.
- At checkout (`discountCode`, `docs/api/orders.md`) the coupon's fair key is taken shared and its definition row locked (`FOR SHARE`; an
  admin write holds the key exclusively and the row `FOR UPDATE`, so the checkout waits for an edit in progress, and an edit waits only for
  the checkouts that came before it) and checked again, so a code deactivated, deleted or expired since the apply is
  `409 discount_unavailable`, and a changed amount `409 cart_changed`, with the fresh cart.
