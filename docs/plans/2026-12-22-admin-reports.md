# Operational sales reports

Provide a placement-based view of what sold. The coupon reader excludes ordinary orders, so Orders owns a dedicated aggregate reader and a permanent core admin endpoint. Independent removal would require a new host port. No feature flag, migration or new permission is needed.

## Contract v1

- `GET /admin/reports/sales` requires `orders.read`. The [report contract](../api/reports.md) defines the response and the typed client exposes `getSalesReport`.
- Use one supported currency, local calendar dates [from, to), a named time zone and daily or monthly intervals. Limit the range to 366 dates.
- Report placed and paid orders, gross paid value before refunds, overall rounded AOV and paid cancellations. Count paid orders by payment timestamp presence, including zero totals and paid cancellations. Use exact integer strings.
- Return clipped, zero-filled buckets and the ten leading historical SKUs by paid units. Defer refunds and net value until payment eligibility is settled. Defer status distribution, weeks and exports.
- Use one read-only repeatable snapshot with a five-second statement timeout. Keep order totals independent of line counts. Measure 7, 30, 90 and 366 days before considering an index.
- Accept exactly `UTC` or a case-sensitive IANA name containing `/` recognised by Node and by PostgreSQL inside the report transaction. PostgreSQL can treat bare names such as `CET` as fixed offsets while Node applies daylight saving time. The admin preserves a zone supplied in the URL or by the user. If the server rejects an unsupported zone with `400 validation_failed`, the screen shows the error and offers Retry and Reset. When no zone is supplied, a bare browser zone defaults to UTC. A fixed `Intl.supportedValuesOf` allowlist was rejected because Node lists `Europe/Kiev` while browsers and PostgreSQL use `Europe/Kyiv`, which would reject Ukrainian admins.
- The admin screen will use browser time, inclusive end dates and today, seven-day, thirty-day and custom ranges. Place Reports before Payments in Sales.

## Test matrix

| Layer | Checks |
| --- | --- |
| Unit | Strict parameters, calendar limits, leap dates, exact rounding and large values |
| PostgreSQL | All statuses, manual and COD histories, currency, DST, midnight, monthly clipping, empty buckets, large sums, SKU ties and reuse, contact erasure |
| HTTP | Anonymous, viewer, manager and owner, validation, no-store and exact nested keys |
| Client | OpenAPI permission, parameters, interval, response, URL encoding and cancellation |
| Admin follow-up | Localized filters and exact values, loading and failures, role access, presets, history navigation and discounted sales with coupons enabled |
