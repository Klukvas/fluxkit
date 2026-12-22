# Admin sales report

`GET /admin/reports/sales` returns operational sales by **order placement date**. It is a core Orders route with no feature flag. It requires an admin session and `orders.read` (owner or manager). No body or CSRF header is needed. Responses use `Cache-Control: no-store`.

## Query

| Field | Rule |
| --- | --- |
| `from`, `to` | Required local dates in `YYYY-MM-DD`. Include `from` and exclude `to`. Both must fall within 2000-01-01 through 2200-01-01. The difference must be 1 to 366 calendar days. |
| `interval` | `day` (default) or `month` |
| `currency` | Required uppercase code from `GET /admin/config` → `supportedCurrencies`. No conversion. |
| `timeZone` | Required. Use exactly `UTC` or a case-sensitive IANA name or alias containing `/` that both Node and PostgreSQL recognise (for example, `Europe/Kyiv`, `Europe/Kiev` or `Etc/GMT+3`). Bare names such as `CET`, `GMT` and `EST5EDT` are invalid. Maximum 64 characters. PostgreSQL uses each order’s local placement date for totals, buckets and SKU rankings. Both occurrences of a repeated hour count on that date. A skipped midnight starts the date at its first valid instant. |

Unknown, repeated or invalid fields return `400 validation_failed`. A missing session returns `401` and a viewer receives `403 forbidden`. Errors use the standard problem response.

## Response

`200` returns the effective `from`, `to`, `interval`, `currency` and `timeZone`, the UTC snapshot instant `asOf`, and the three fields below. All counts and amounts are base-10 integer strings. Money uses the currency's minor units.

- `totals` contains `placedOrders` (all statuses), `paidOrders` (a recorded payment time), `grossPaidAmount` (sum of stored paid order totals **before refunds**, including discounts, shipping and tax), and `averageOrderAmount` (overall gross divided by paid count, rounded half away from zero, or `null` without paid orders). Paid cancellations remain included and appear separately in `cancelledAfterPayment` and `cancelledAfterPaymentAmount`.
- `buckets` lists chronological local periods with inclusive `from`, exclusive `to`, `placedOrders`, `paidOrders` and `grossPaidAmount`. The first and last periods are clipped. Empty periods have zero counts and value.
- `topVariants` lists up to ten historical order line SKUs by paid units descending, then SKU ascending. Each entry has `sku`, `units`, `productTitle` and nullable `variantTitle`. Reused SKUs combine. The most recent paid order line in the period supplies both snapshot titles in the order locale, falling back to the shop default and then an available translation. An empty ranking is `[]`.

A later payment updates the original placement period. Manual and zero-total payments count. Cash on delivery counts as paid only after settlement. Dispatch and unpaid closure contribute only to placed orders. The report excludes refund metrics, net revenue and customer or order identifiers.
