# Blog rate limits — plan (2026-12-16)

Owner request 2026-12-16: "делай лимиты запросов для блога" (deferred item from 2026-11-14:
"Rate limits for blog routes (feature package cannot use the guard)"). Edge page-view limits: out of scope.

## Findings
- Limiter: `apps/api/src/rate-limit/rate-limiter.ts:11-128` (`RATE_LIMITS`, `RATE_LIMIT_SUBJECTS`); `catalogRead` = 300/min, subject `proxiedClientAddress` (:63, :122).
- Guard `rate-limit.guard.ts:27-46` `clientKeyOf` keys on `request.ip`; with `TRUST_PROXY`>0 no-hop requests (Next server) are not counted (:18-21); 429 + `Retry-After` (:71).
- Decorator `rate-limit.decorator.ts:10` = `SetMetadata(RATE_LIMIT_KEY)` + `UseGuards(RateLimitGuard)`; `rate-limit.module.ts:30-79` `@Global`, memory or Redis store (`RATE_LIMIT_STORE`).
- Core: `@RateLimit("catalogRead")` on store products, categories, config, banners controllers.
- Blog cannot use it: dependency-cruiser `packages-must-not-import-apps` (`.dependency-cruiser.cjs:149`); api-kit may depend only on `@nestjs/common` and core (:123-147). Documented in `docs/api/features-blog.md:70`, `docs/plans/2026-11-14-catalog-rate-limits.md:26,57`.
- Precedent: api-kit metadata-only decorators (`packages/api-kit/src/route-access.ts:8-26`, keys in `internal.ts`) read by a global API guard (`AdminPathGuard` as `APP_GUARD`, `apps/api/src/auth/admin.guard.ts:92-107`, `auth.module.ts:81`).
- Blog routes: store public `GET /store/blog/posts`, `/posts/:slug`, `/sitemap` (`store-blog.controller.ts:15-29`; sitemap up to 5000 rows). Admin: 7 CRUD/publish routes (core admin catalog CRUD has no limits).

## Alternatives
A. api-kit `RateLimit(name: FeatureRateLimitName)` metadata-only (own key) + API `FeatureRateLimitGuard` as `APP_GUARD`. Contract: new row in `docs/contracts/README.md` kit table (additive, minor). No core→feature import.
B. Feature exports a path→limit map applied by the loader. Path strings drift; more loader code.
C. API middleware puts every unlimited `/store/*` route into `catalogRead`. Blast radius too large.
D. Hard-code `/store/blog/*` in apps/api. Core knows a feature: violates 2.1.

## Recommended: A
Separate metadata key: making `RateLimitGuard` global would double-count core routes and has no ordering guarantee against `AdminPathGuard` (adminUser subjects). The kit exposes only address-keyed names, starting with `["catalogRead"]`.

Files:
1. `packages/api-kit/src/rate-limit.ts` (new): `FEATURE_RATE_LIMIT_NAMES`, `FeatureRateLimitName`, `RateLimit(name)` = `SetMetadata(FEATURE_RATE_LIMIT_KEY, name)`; export from `index.ts`, key from `internal.ts`.
2. `apps/api/src/rate-limit/rate-limit.guard.ts`: export `clientKeyOf` (no behaviour change).
3. `apps/api/src/rate-limit/feature-rate-limit.guard.ts` (new): reads kit key, `RateLimiter.attempt`; programming error for unknown name or non-address subject; `{provide: APP_GUARD}` in `rate-limit.module.ts`.
4. `packages/features/blog/src/store-blog.controller.ts`: `@RateLimit("catalogRead")` class level.
5. `apps/api/src/test/fixtures/features/notebook/index.ts`: a `@Controller("store/notebook")` GET with the kit decorator.

Limits: 3 store routes share `catalogRead` (300/min, `proxiedClientAddress`), counted before validation; one window with the catalog. Admin blog routes: none (matches core admin CRUD; behind auth + CSRF). Storefront slice: no change.

Flag/deletion: flag off → no controller → guard no-op. Deleted blog → kit and guard stay generic.

## Tests
- `packages/api-kit/src/rate-limit.spec.ts`: key string and name list pinned.
- `apps/api/src/rate-limit/rate-limiter.spec.ts`: every kit name exists in `RATE_LIMITS` with an address subject.
- `apps/api/src/rate-limit/feature-rate-limit.spec.ts`: real app, `FEATURES_ENABLED=notebook`, `TRUST_PROXY=1` (mirror `catalog-rate-limit.spec.ts`): shared window with `/store/config`; 429 `too_many_requests` + `Retry-After: 60` problem+json; per forwarded address; no-hop not counted; 429 before 400; undecorated feature route unlimited; core routes not double-counted.
- `packages/features/blog/src/rate-limits.spec.ts`: metadata probe (pattern `permissions.spec.ts:20-42`): 3 store routes `catalogRead`, admin none.

## Docs
`docs/plans/2026-12-16-blog-rate-limits.md`; new ADR extending ADR 0049; `docs/contracts/README.md` kit row; `docs/api/features-blog.md` Limits; blog README extension points; `docs/files/*` for new files; `CHANGELOG.md`; `docs/HANDOFF.md` (deferred item trimmed to edge page-view).

## Risks
Contract addition (owner asked for the feature; additive). Global guard order with `StoreCsrfGuard`/`AdminPathGuard` (GET + address subjects; pinned by spec). Sitemap at 300/min. `TRUST_PROXY` caveats as `catalogRead`.

## Verification
`pnpm lint`, `typecheck`, `format:check`, `check:boundaries`, `check:env`, `check:docs`; `pnpm test`; `pnpm --filter @fluxkit/feature-blog test`; `pnpm feature-matrix on|off`; `pnpm test:e2e`.

## Council decisions (2026-12-16; architecture + security lenses, both "approve with changes")
Approval: the owner asked for this feature on 2026-12-16 ("делай лимиты запросов для блога"); the additive kit contract row is part of that request (AGENTS §14 recorded here and in the docs plan).
1. Kit decorator is named `FeatureRateLimit` (not `RateLimit`: clashes with apps/api's decorator). Public kit exports: `FeatureRateLimit` and type `FeatureRateLimitName` (+ `FEATURE_RATE_LIMIT_NAMES` if needed for the API type check). `FEATURE_RATE_LIMIT_KEY` only in `./internal`. Update the export pin in `packages/api-kit/src/route-access.spec.ts:88-109`.
2. Own windows, generic semantic names (never feature-named, §2.1), both subject `proxiedClientAddress`:
   - `contentRead` — editorial/content reads, 120/min. Blog `GET /store/blog/posts` and `/posts/:slug`.
   - `sitemapRead` — full-list sitemap reads, 10/min. Blog `GET /store/blog/sitemap`. (If core already has a sitemap window/endpoint, reuse its name/values instead and say so.)
   Kit names = ["contentRead", "sitemapRead"]. Not `catalogRead` (a NAT'd scraper must not lock out catalog browsing, and vice versa).
3. Compile-time check in apps/api: `FEATURE_RATE_LIMIT_NAMES satisfies readonly RateLimitName[]` and an exhaustive `Record<FeatureRateLimitName, "clientAddress" | "proxiedClientAddress">`; runtime throw stays only as a backstop.
4. Guard returns true when `context.getType() !== "http"` (as `AdminPathGuard`, admin.guard.ts:101).
5. ADR + contract row state the stability rule: the name and its meaning are the contract, numbers are internal (`RATE_LIMIT_OVERRIDES` may change them); adding a name = minor, renaming/removing = major; a feature needing a new window gets a new generic name in core + kit list. ADR notes Redis outage degrades to per-instance windows.
6. Admin blog routes stay unlimited (behind AdminPathGuard + CSRF).
7. Spec "shared window with /store/config" becomes "independent windows": exhausting `contentRead` leaves `/store/config` (catalogRead) open, and core routes are not double-counted.
