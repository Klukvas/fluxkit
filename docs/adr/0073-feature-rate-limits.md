# ADR 0073 — Address-based rate limits for feature routes

Accepted 2026-12-16. Extends [ADR 0049](0049-feature-extension-points.md).
See the [approved plan and final decisions](../plans/2026-12-16-blog-rate-limits.md#council-decisions-2026-12-16-architecture--security-lenses-both-approve-with-changes).

## Context

Feature packages cannot import API guards. A path list in core would couple it to optional routes.
Blog post reads parse content and a sitemap can inspect 5,001 rows. Sharing the catalog window would let a crawler
exhaust the browsing allowance for shoppers behind the same address.

## Decision

- The public kit decorator `@FeatureRateLimit(name)` writes metadata. A global HTTP guard reads the handler first,
  then its controller. A separate key keeps core routes from being counted twice. Only address subjects are eligible,
  so enforcement never relies on the order of authentication guards.
- `contentRead` covers editorial content (blog list and detail, 120 reads per minute by default).
  `sitemapRead` covers full sitemap lists (10 per minute). Each name shares one window per client address across
  participating routes. Both use `proxiedClientAddress` and count before validation. Admin blog routes retain their
  permission and CSRF checks without a rate limit.
- Each name and its meaning form the contract. Adding a name is a minor change. Renaming or removing one is major.
  For a new window, add a generic name in core and in the kit list. Numbers are internal and can change through
  `RATE_LIMIT_OVERRIDES`.

## Consequences

- With `TRUST_PROXY=0` the socket address counts. With trusted proxies, requests without a forwarded hop are
  exempt so internal storefront reads do not share one budget. Restrict public API access to the trusted edge.
- With Redis selected, an outage degrades these windows to per-instance counters. Replicas can then admit more
  requests in total. Edge page-view limits remain separate.
- Disabling or deleting a feature removes its routes. The guard has no feature-specific imports or path rules.
