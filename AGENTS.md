# AGENTS.md — Fluxkit

_Fluxkit — white-label e-commerce template. Powered by [FluxLab](https://flux-lab.dev/en)._

Shared rules for all AI coding agents (Claude Code, Codex, etc.).
`CLAUDE.md` imports this file, so this is the single source of truth.

## 1. What we are building

A **white-label e-commerce template** that is sold to clients and then customized by our team.
Every decision must keep these facts in mind:

- We do NOT know the client's niche in advance (clothes, tools, food, digital goods...).
- Design WILL be replaced per client (colors, fonts, layout, components).
- Features WILL be added or removed per client (reviews, wishlist, coupons, multi-currency...).
- The codebase must stay easy to hand over: clear structure, docs, demo data, one-command setup.

**Optimize for changeability, not for cleverness.** Prefer boring, explicit, well-named code.

## Stack (decided, see `docs/adr/0002-tech-stack.md`)

- Own core (no Saleor/Medusa), see `docs/adr/0001-own-core.md`.
- Language: TypeScript everywhere (monorepo, shared types and validation schemas).
- Backend: NestJS (modules map to core domains and feature modules). Public API: REST + OpenAPI.
- DB: PostgreSQL + Drizzle ORM. Migrations via Drizzle, reversible.
- Search/filters: Meilisearch (typo tolerance, filters, facets), fed from Postgres via events/queues. Decisions: ADR 0034 and 0036 to 0040
  (they resolve ADR 0005's open decisions); one document per sellable variant, `distinct` per request (no `distinctAttribute`).
- Queues/cache: Redis + BullMQ.
- Storefront: Next.js (App Router) + Tailwind, design tokens as CSS variables.
- Admin: React SPA (Vite), shares the UI library and tokens with the storefront.
- Deployment: `infra/docker-compose.yml` runs Postgres, Redis and Meilisearch for development (verified in CI). A production example exists (`docs/deployment.md`: `Dockerfile`,
  `infra/docker-compose.prod.yml`, edge proxies in `infra/proxy/`); smoke-tested by `deploy-smoke`, not yet run on a real host.
- First market: Ukraine (UAH, `uk`/`en`, Ukrainian payment and shipping providers as plugins), then EU/US.
  Currencies, locales, payment and shipping providers are core abstractions, not hardcoded.
- Provider plugins (`packages/providers`): Nova Post shipping (ADR 0030), Resend email (ADR 0031), Monobank payments (ADR 0032), LiqPay payments (ADR 0059), WayForPay payments (ADR 0062; stub-tested only, live activation blocked pending S1 by the code-owned `STUB_ONLY_PAYMENT_PROVIDERS` gate).

## Tooling (decided, see `docs/adr/0003-tooling.md`)

- Package manager / monorepo: pnpm workspaces + Turborepo.
- Tests: Vitest (unit, integration); Playwright (e2e, Chromium) for storefront and admin. Integration tests use real Postgres, Redis and Meilisearch (CI service containers), not mocks.
- Lint/format: ESLint (strict TS rules) + Prettier; dependency-cruiser for module boundaries.
- Hosting/CI: GitHub + GitHub Actions (CI requirements in section 18).

Root scripts (always check `package.json` before using; do not invent commands):
- Available now: `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check` (`pnpm format` to fix), `pnpm check:boundaries`,
  `pnpm test` (builds first, then runs Vitest in every package), `pnpm openapi:export` (regenerates `docs/api/openapi.json`),
  `pnpm db:migrate` (applies the pending migrations to `DATABASE_URL`, forward only; see `README.md`), `pnpm seed` (demo catalog into the migrated `DATABASE_URL` database, idempotent, refuses `NODE_ENV=production`; see `seeds/README.md`), `pnpm seed:test` (the same runner with the test fixture dataset the specs, e2e and feature matrix use), `pnpm admin:create` (creates one admin user, first owner; see `README.md`), `pnpm admin:unlock` (clears the lockout of one admin user; see `README.md`), `pnpm check:licenses`, `pnpm check:docs` (vs `origin/main`), `pnpm audit:prod`, `pnpm notices`,
  `pnpm client:apply` (build-time client overlay; `--check --all` validates drift and scans clients for secrets/PII), `pnpm check:env` (code reads no variable missing from `.env.example`), `pnpm test:e2e` (builds, then storefront and admin Playwright suites; see `apps/storefront/e2e/README.md`),
  `pnpm integrations:rewrap [--dry-run]` (builds, rewraps stored integration envelopes for master-key rotation), `pnpm jobs:run-once` (builds, runs the scheduled jobs once), `pnpm search:reindex` (builds, rebuilds the search index),
  `pnpm feature-matrix <mode>`: `on`, `off`, `deleted`, `providers-on`, `providers-off`, `providers-deleted`, `providers-nova-post`, `providers-email-none`, `providers-email-fake`, `providers-email-resend`, `providers-email-brevo`,
  `providers-email-failover`, `providers-email-failover-exhausted`, `providers-email-failover-pinned`, `providers-email-suppression`,
  `providers-payment-none`, `providers-payment-fake`, `providers-payment-monobank`, `providers-payment-liqpay`, `providers-payment-wayforpay`, `payment-cod-on`, `payment-cod-off`, `payment-cod-ineligible`, `payment-cod-manual`, `search-off`, `search-on` (`deleted` and `providers-deleted` only with `CI=true`, they remove files;
  `on`, `off` and `deleted` cover the `example`, `blog` and `coupons` features, see the script's header).
- App dev servers (no root `dev` yet): `pnpm --filter @fluxkit/storefront dev`, `pnpm --filter @fluxkit/admin dev` (run `pnpm build` once first so workspace packages exist).
- Run the built API: `pnpm build && pnpm --filter @fluxkit/api start` (reads the root `.env`; variables already set in your shell take precedence).
- Planned, added later: root `pnpm dev`. Until a script exists it is intentionally absent, not stubbed: a script that always passes would mask missing checks.
- Integration tests need real services and fail (not skip) without `DATABASE_URL` (database name must end in `_test`), `REDIS_URL`, `MEILI_URL` and `MEILI_MASTER_KEY`; see the README quick start.
- Configuration (all in `.env.example` and `docs/contracts/config.md`), besides the services: `FLUXKIT_CLIENT` (build time only, folder name under `clients/`; empty = template), `FEATURES_ENABLED`, `ORDER_TOKEN_SECRET`, `MAX_OPEN_ORDERS`, `TRUST_PROXY`,
  `SCHEDULER_ENABLED`, `SCHEDULER_INTERVAL_SECONDS`; shipping `SHIPPING_PROVIDERS_ENABLED`, `NOVA_POST_API_KEY`, `NOVA_POST_ENVIRONMENT`; email `EMAIL_PROVIDER`, `EMAIL_FALLBACK_PROVIDERS`, `EMAIL_USAGE_LIMITS`, `EMAIL_FROM`, `EMAIL_REPLY_TO`,
  `STOREFRONT_PUBLIC_URL`, `RESEND_API_KEY`, `BREVO_API_KEY`, `BREVO_WEBHOOK_SECRET`; payments `PAYMENT_PROVIDERS_ENABLED`, `MONOBANK_TOKEN`, `LIQPAY_PUBLIC_KEY`, `LIQPAY_PRIVATE_KEY`, `WAYFORPAY_MERCHANT_ACCOUNT`, `WAYFORPAY_SECRET_KEY`; cash on delivery `PAYMENT_COD_ENABLED`, `PAYMENT_COD_MAX_AMOUNT`, `ORDER_COD_DISPATCH_TTL_HOURS` (ADR 0063); privacy `ORDER_CONTACT_RETENTION_DAYS`; integration credentials `SECRETS_ENCRYPTION_KEY`, `SECRETS_ENCRYPTION_KEY_PREVIOUS` (ADR 0058); search `SEARCH_ENABLED`, `MEILI_URL` (also read by the API),
  `MEILI_API_KEY`, `MEILI_INDEX_PREFIX`; storefront `STOREFRONT_FORWARD_CLIENT_ADDRESS`, `STOREFRONT_REQUIRE_LEGAL_TEXT` (build time only); admin dev server `ADMIN_DEV_API_URL`.
  Test only (fake providers): `FAKE_EMAIL_CAPTURE_FILE`, `FAKE_PAYMENT_ADOPT_WEBHOOKS`; feature matrix `deleted` only: `DISCOUNT_HISTORY_MANIFEST`. E2E only: `E2E_DATABASE_URL`, `E2E_PORT`, `E2E_API_PORT`, `E2E_STOREFRONT_PORT`,
  `E2E_STOREFRONT_UNFORWARDED_PORT`, `E2E_SEARCH`, `E2E_FEATURES`, `ADMIN_E2E_PORT`, `ADMIN_E2E_API_PORT`, `ADMIN_E2E_FEATURES`; visual comparison only (`scripts/visual-compare.sh` sets the two directories itself):
  `VISUAL_SNAPSHOT_DIR`, `VISUAL_COMPUTED_DIR`, `VISUAL_TOLERANCE` (`exact` or `ratio`).
- Prettier covers code and config files, not Markdown. `check:boundaries` also fails if dependency-cruiser cruises zero modules.

Versions: Node 22 (`.nvmrc`), pnpm 10.28.0 (`packageManager`), **TypeScript pinned to 6.0.3** (see below), exact dependency versions pinned in `package.json` and `pnpm-lock.yaml`.

TypeScript 7 is NOT used yet: `typescript-eslint` and `dependency-cruiser` do not support it (the latter silently checks nothing). Do not bump TypeScript
until both support it and `pnpm lint` and `pnpm check:boundaries` are verified; changing the pin is a red-zone decision (section 14).

## 2. Core architecture principles

### 2.1 Feature modules (add/remove without breaking the rest)
- Each optional feature lives in its own package (`packages/features/<name>`, e.g. wishlist, reviews, coupons). A feature with UI also has one slice folder
  per app (storefront `apps/storefront/src/app/[locale]/(feature-<name>)/`, admin `apps/admin/src/features/<name>/`), found by that app's feature registry;
  no other app code imports a slice, and slices never import each other (owner's decision 2026-11-13, `docs/plans/2026-11-13-blog.md`).
- Core code must NEVER import from an optional feature directly. Features plug in through
  extension points: registry, config flags, events, slots, or hooks.
- Every optional feature must be toggleable by a single config flag (`features.wishlist.enabled`).
  With the flag off: no UI, no routes, no API endpoints, no DB side effects at runtime.
- Removing a feature = deleting its folders (the package and its app slices) + its flag + its migration (documented in the feature's README). Check that this actually works when you add a feature.
- Mechanism (see `docs/contracts/config.md`): a feature package declares `"fluxkit": {"feature": "<name>"}` and exports `featureModule`; `apps/api` discovers and
  dynamically imports only enabled ones from `FEATURES_ENABLED`. Feature tests live inside the feature package so they disappear with it; core tests use a fixture feature.
- Core = catalog, cart, checkout, orders, customers, admin basics. Everything else is a feature.
  Core also includes transactional email, the payments port, privacy and catalog search. Search is not a feature package: other code reaches it only through
  the `SEARCH_PORT` extension point (`apps/api/src/common/search-port.ts`), switched by `SEARCH_ENABLED`.

### 2.2 Design is replaceable (theming)
- No hardcoded colors, fonts, spacing, radii, shadows in components. Use **design tokens** only
  (CSS variables / theme file). One place to rebrand.
- Separate **UI components** (dumb, presentational, token-styled) from **data/logic** (hooks, services).
  Redesign must be possible without touching business logic.
- Layout composition (page sections, order of blocks) should be configurable, not buried in components.
- All user-facing strings go through i18n. No hardcoded text in components.
- Do not bake client-specific branding, copy, or images into the template. Use placeholders and demo data.

### 2.3 Catalog data model (do not break this; details in `docs/adr/0004-core-data-model.md`)
- **Product** = catalog entity (content, SEO, reviews, categories; one or more listing cards). **Variant/SKU** = purchasable unit (price, stock, SKU code).
- Cart, order items, and stock reference `variant_id`, never `product_id`.
- A simple product still has one default variant. No special-case branches for "no variants".
- **Options** (color, size) generate variants. **Attributes** (material, length) describe the product. Never mix them.
- Product structure is **data-driven**: ProductType defines which options/attributes exist.
  Never hardcode niche-specific fields like `size` or `color` on the product schema or in UI.
- Attribute behavior is controlled by flags (`is_filterable`, `is_searchable`, `is_visible_on_storefront`,
  `is_comparable`, `is_sortable`, `is_internal`). Categories can override filter lists and order.
- `is_internal` data must never leave the public/storefront API. Enforce on the backend, not only in templates.
- Catalog filters operate on variants. Storefront listings group by product plus the value of the product type's single option
  marked `splits_listing`, or by product when none applies. Product-level API mode remains available for compatibility. Search runs
  through a search index, not ad-hoc SQL JOINs; the plain SQL list and fallback use the same listing groups (ADR 0052).
- Money is stored in minor units (integers) with a currency code. Never floats.
- Order items store a **snapshot** (title, SKU, price, image) at purchase time.
- Prices live in a `price` table (variant, currency, minor-unit amount, optional compare-at amount; one row per variant and currency); no customer group
  column. Inventory lives in `inventory_level` per `variant_id + location_id`
  (`on_hand`, `reserved`) with reservations and an append-only `stock_movement` journal, so multi-warehouse needs no migration. Details: `docs/adr/0004-core-data-model.md`.

## 3. Working rules for agents

### Before coding
- Read `docs/HANDOFF.md` first: current state, next steps, open decisions and the owner's working agreements.
- Read the relevant module and its README first. Follow existing conventions over personal preference.
- If a request conflicts with section 2 (e.g. "just hardcode this color/field"), do the right thing within the architecture and tell the user why.
- If the request is ambiguous in a way that changes architecture (core vs feature, data model), ask a short question before building.

### While coding
- Make the smallest change that solves the task. No drive-by refactors, no unrelated renames or reformatting.
- No new dependencies without a clear reason; state the reason. Prefer what is already in the project.
- No client-specific logic in core. If something is niche-specific, make it config, a feature module, or an attribute.
- Keep public APIs and DB schema backward compatible where possible. Schema changes need a migration (up and down) and a note in the changelog.
  Drizzle does not generate down migrations: write `drizzle/NNNN_name.down.sql` by hand next to each generated migration (it must also delete that migration's row from `drizzle.__drizzle_migrations`,
  keyed by `created_at` = the `when` of its `meta/_journal.json` entry) and test up, down, up again, down. Destructive DB tests only run against a database whose name ends in `_test`.
- Never commit secrets. Use `.env` + `.env.example`; every new env var must be added to `.env.example` and the docs.
- Validate input at the boundary (API, forms, imports). Never trust client-sent prices, totals, or stock.
  Prices and totals are always recalculated on the server.
- Handle empty/loading/error states in UI (empty cart, no results, out of stock, payment failed).
- Accessibility baseline: semantic HTML, labels, keyboard navigation, contrast via tokens.
- Performance baseline: optimized images, lazy loading, no N+1 queries, paginate lists.

### After coding
- Run lint, type check, and tests for what you touched. Add or update tests for new behavior
  (especially cart, pricing, stock, checkout, permissions).
- Update docs when you change behavior: module README, `docs/`, `.env.example`, demo data/seeds.
- Report honestly: what changed, what was verified, what was NOT verified or skipped.

### Do not, without explicit approval
- Delete or rewrite migrations that may already be applied.
- Change payment, auth, or order-total calculation logic beyond the task.
- Run destructive DB or git commands (reset, force-push, drop).
- Add telemetry or third-party scripts.

## 4. Conventions

- Language: code, comments, commits, and docs in English. UI strings via i18n (default locale `uk`, plus `en`).
- Naming: descriptive and consistent with the domain (`variant`, `productType`, `attribute`, `option`). Avoid abbreviations.
- Commits: small, focused, imperative mood. One concern per commit.
- Branches: `feature/<name>`, `fix/<name>`, `chore/<name>`.
- Comments explain *why*, not *what*. Do not comment obvious code.

## 5. Repo layout

```
/apps
  /api               # NestJS: core domains, REST/OpenAPI, feature loader, jobs
    /src/privacy     # export, erasure, retention, audit; personal-data inventory (ADR 0033)
    /src/search      # catalog search behind SEARCH_PORT
    /src/integrations # encrypted provider credentials entered in the admin (ADR 0058); not used at runtime yet
  /storefront        # Next.js customer site (catalog, search, cart, checkout, account, legal pages); e2e in /e2e
  /admin             # React SPA (Vite): admin areas; e2e in /e2e
/packages
  /core              # pure domain rules (docs/files/core.md): catalog, pricing, inventory, cart, orders, auth, media, shipping, email, payments, privacy, search
  /features          # optional modules, one package each (only the sample `_example` so far); their UI slices live in the apps (2.1)
  /providers         # provider plugins: nova-post, resend (email), monobank, liqpay, wayforpay (payments; wayforpay stub-only), test-only fakes `_fake`, `_fake-email`, `_fake-payment`
  /ui                # token-based component library (shared by storefront and admin)
  /theme             # design tokens + tests/guards
  /config            # env parsing and feature flag parsing
  /api-client        # typed client for the store and admin APIs
/clients             # client design overlays (client.json, files/, reference-only design/); no secrets or personal data
/docs                # api, files, adr, plans, contracts, migrations, privacy, dependencies, deployment.md
/seeds               # @fluxkit/seeds: demo data and product type presets (pure data; runner in apps/api/src/seed)
/infra               # docker compose for Postgres, Redis, Meilisearch; production example (docker-compose.prod.yml, proxy/ nginx and Caddy)
/scripts             # CI and policy scripts (licenses, env and docs checks, feature matrix, notices, deploy smoke)
/.github             # CI workflow and Dependabot
```

## 6. Definition of done

- Works with the feature flag on and off (for feature modules).
- No hardcoded design values or user-facing strings.
- Respects Product/Variant and attribute rules above.
- Lint, types, and tests pass; new behavior is covered.
- Docs, `.env.example`, and seeds updated; `docs/HANDOFF.md` updated when project state changed.
- No client-specific code in the template.
- New tables and columns are classified in the personal-data inventory; no personal data in logs, events or URLs (section 11).

## 7. Workflow (mandatory for every non-trivial task)

1. **Plan first.** Before editing code, write a short plan: goal, files/modules to touch, data/API changes,
   risks, how it will be verified. For small fixes one or two lines is enough. For anything touching the
   data model, checkout/payments, auth, or feature boundaries, put the plan in `docs/plans/<date>-<slug>.md`
   and get approval from the orchestrator/user before implementing.
2. **Check for existing functionality.** Before writing anything new, search the repo (code, `docs/api`,
   `docs/files`, feature modules) for something that already does it or can be extended. Reuse over reinvent.
   State in the plan what you found.
3. **Check scope.** Is it core or an optional feature? Does it need a flag? Does it break Product/Variant or
   theming rules? If unsure, ask.
4. **Implement** in small steps; keep the build green.
5. **Verify** with real commands (lint, types, tests, run the thing). Paste actual results in the report.
6. **Document** (section 8) in the same change, including `docs/HANDOFF.md` when project state changes.
7. **Report**: what changed, what was verified, what was not, open risks.

## 8. Documentation (kept short, kept current)

Docs are part of the code. A change without updated docs is not done.

- **API endpoints** → `docs/api/<module>.md`. One line per endpoint: `METHOD /path` — purpose, auth
  (public/customer/admin), request shape, response shape, errors, feature flag if any. No essays.
- **Files and modules** → `docs/files/<package-or-app>.md`. One line per significant file or folder:
  `path` — what it is responsible for (and what it must NOT do). Update when you add, move, rename or delete files.
- **Feature modules** → each has `README.md`: purpose, flag name, extension points used, DB tables/migrations,
  how to remove it cleanly.
- **Decisions** → `docs/adr/NNNN-title.md` for architectural decisions (context, decision, consequences). Never edit old ADRs; supersede them.
- **Changelog** → `CHANGELOG.md`, one line per user-visible or schema change.
- **Handoff** → `docs/HANDOFF.md`: current state, next steps, open decisions, working agreements. New agents read it first. Every PR that changes project state
  (a PR merged or opened for a plan step, a step finished, a decision taken, a working agreement changed) updates it and its "Last updated" date. Keep it short.
- Style: bullet lists and tables, present tense, no marketing text. If a doc grows long, split it.
- Docs describe what exists. Do not document planned behavior as if it is implemented.

## 9. Honesty and failure handling

- **Never mask failures.** Do not swallow errors, add empty `catch`, blanket try/catch, or fallback values that hide a bug.
  Do not skip, disable, delete, or weaken tests/lint/type rules to get green. Do not mock the thing under test.
  Do not hardcode expected outputs. Do not use `any`/`@ts-ignore`/`eslint-disable` to silence a real problem.
- Fix the root cause. If you cannot, stop and say so with the exact error, what you tried, and your best hypothesis.
- If something is stubbed, mocked, or fake, label it clearly in code and in the report (`TODO(fluxkit): ...`).
- Never claim "done" or "tests pass" without having run them. Say "not verified" when it is not.
- If you find an unrelated bug, report it; do not silently fix it inside an unrelated change.
- Errors shown to users are friendly; errors in logs are complete. Fail loudly in dev, gracefully in prod, never silently.

## 10. Roles and models

Agents work in one of these roles. See `docs/AGENT_WORKFLOW.md` for model/effort assignments and handoffs.

- **Architect**: data model, module boundaries, ADRs. Does not write feature code.
- **Orchestrator**: turns a goal into a plan and tasks, delegates, integrates, checks Definition of Done.
- **Developer**: implements one scoped task inside the plan. Owns specific files/paths; does not edit outside them.
- **QA / Reviewer**: reviews diffs and writes/runs tests. The reviewer must be a different agent (ideally a different model) than the author.
- **Docs/chores**: updates docs, changelog, seeds, formatting.

Rules:
- Developers stay within their task and owned paths. Out-of-scope needs go back to the orchestrator.
- Parallel agents must not touch the same files. The orchestrator assigns path ownership.
- Handoffs are written (plan file, task description, report), not assumed from chat memory.
- A role that is blocked by a missing decision escalates upward (Developer → Orchestrator → Architect → user).

## 11. Security and data safety

- Never trust the client: recalculate prices, totals, discounts, stock on the server.
- Authorization on every admin endpoint and on every customer resource (owner checks). Default deny.
- Parameterized queries only. Escape/sanitize rendered user content (reviews, descriptions).
- Do not log secrets, tokens, full card data, or unnecessary personal data.
- Payment webhooks: verify signatures over the raw request body (never re-serialized JSON), be idempotent.
- Uploads/imports: validate type, size, and structure; never execute uploaded content.
- Add rate limits to auth, search, and checkout endpoints.
- Links in mails are built only from `STOREFRONT_PUBLIC_URL`, never from a request's `Host` (ADR 0031, 0032).
- Self-service account deletion (erasure) requires the customer's password (`docs/api/customers.md`).
- Personal data: every table and column is classified in `apps/api/src/privacy/inventory`; logs, events, job payloads, error codes and URLs carry ids and codes only (ADR 0033, 0035).
- The search engine is never reachable from browsers (only through `/store/search*`), and the index holds public data only (ADR 0034).

## 12. Git and review

- One concern per branch/PR. PR description: goal, plan link, what changed, how verified, risks, docs updated.
- Do not push to `main` directly. Do not force-push shared branches.
- Do not commit generated files, build output, or secrets.
- Review checklist: architecture rules (section 2), tests, docs, security (section 11), no masked failures (section 9).

## 13. Testing strategy

- **Money logic is TDD, no exceptions**: prices, discounts, coupons, taxes, shipping cost, stock changes, order totals,
  refunds. Write failing tests first (include edge cases: rounding, zero/negative, currency, concurrency on stock),
  then the code. The report must show the failing-then-passing evidence.
- Everything else: tests are written together with the code, in the same PR. Order is not enforced.
- Bug fixes: add a regression test that fails before the fix.
- Test the real thing. Mock only external boundaries (payment provider, email, third-party APIs).

## 14. Stop and ask (red zones)

An agent MUST stop and get approval from the orchestrator/user before doing any of the following:

- Adding a new dependency (state: why, license, size, alternatives considered).
- Creating, changing, or removing a DB migration or schema.
- Changing a public contract (see section 17): API shape, extension point, config schema, theme tokens, events.
- Touching payments, auth/permissions, or order-total/pricing calculation outside the approved plan.
- Deleting or moving files outside the task's owned paths.
- Moving something between core and a feature module, or adding a new feature flag.
- Running destructive commands (data reset, force-push, dropping tables).

Everything else the agent decides itself and mentions in the report. Do not ask about trivia.

## 15. Template cleanliness and client designs

- By the owner's decision of 2026-12-02, client designs live in `clients/<name>/` in this public repository (ADR 0065), selected at build time with `FLUXKIT_CLIENT`.
- Client folders contain design code, assets and demo placeholders only: no secrets, credentials, personal data, real customers or orders.
- Client work goes through the overlay (`client.json` and `files/`), never by editing core files for a client. One applied client per checkout/worktree; use a fresh tree for another client or the template.
- Apply accepts exact replaceable/removable design files and new-only design paths (exported lists in `scripts/client-apply.mjs`); safe ASCII/Docker-context paths, case-folded collisions, card module-stem protection and both SHA-256/git-blob base checks precede writing. Env/credential filenames share one pre-read deny policy in apply and scan. Failures roll back original bytes, permission bits and newly created paths. Functional specs and the fork-marker check stay.
- Generic fixes found in client work go to core as their own reviewed PRs. Client-specific changes stay in their client folder.
- Publishing a client's design needs that client's consent. Public-repository exposure is an explicit part of the owner's decision.
- Without `FLUXKIT_CLIENT`, template output stays unchanged. Required `verify` checks every client's SHA-256/git-blob bases before merge and scans all client folders for secrets/PII (contextual phones with labeled barcode exclusions; strict UTF-8 text; extension-matched binary signatures; narrow manifest/provenance-hash, CSS-identifier, verified image-data-URI and reference-SVG exclusions).
- Legal pages ship as placeholders; `STOREFRONT_REQUIRE_LEGAL_TEXT=true` makes `next build` refuse while one remains (opt-in). A client release with `STOREFRONT_REQUIRE_LEGAL_TEXT=true` needs the shop's real `legal-identity.json` and reviewed `demo-content.json` legal texts. These are not client-folder files: contact and legal data stay out of the public repository and are provisioned privately at release. TODO for the first real launch: the private provisioning mechanism is not built yet.

## 16. Dependencies

- Allowed licenses for code dependencies (anything installed into our packages): MIT, Apache-2.0, BSD-2/3, ISC, 0BSD, CC0.
  GPL, AGPL, SSPL, and "source-available" licenses are forbidden there; anything unusual needs explicit approval.
- Approved for **development tooling only** (devDependencies, never shipped to clients' runtime): MPL-2.0 (e.g. lightningcss, unmodified), Python-2.0 (argparse),
  BlueOak-1.0.0 (minimatch) and "Apache-2.0 AND MIT" combined expressions (@swc/core binaries). Approved by the owner on 2026-10-14. Runtime dependencies stay on the strict list.
- Approved 2026-10-14 for ONE runtime package: **Python-2.0** for `argparse` (transitive of `@nestjs/swagger` -> `js-yaml`). `scripts/license-policy.json` is the machine-readable copy of this policy.
- Approved 2026-10-30 for the same package: **PSF-2.0** for `argparse` 3.x (runtime transitive of `@nestjs/swagger` -> `js-yaml`); the Python-2.0 entry stays for argparse 2.x (`docs/dependencies.md`).
- Also approved by the owner on 2026-10-14, each for ONE specific case: **LGPL-3.0-or-later** for the unmodified, dynamically loaded prebuilt `@img/sharp-libvips-*` binaries
  (Next.js image optimization and, since 2026-10-23, `sharp` in `apps/api`, ADR 0028; never copy or modify their code; keep the notices), and **CC-BY-4.0** for the `caniuse-lite` browser-data package (keep attribution).
  Any other LGPL/GPL-family or CC-BY package still needs its own approval. Third-party notices must be shipped with a client delivery.
- Approved by the owner on 2026-11-14: **SIL OFL 1.1** for font files shipped with the template, unmodified or losslessly converted to WOFF2, font name unchanged (Rubik in `apps/storefront/src/lib/fonts/`; OFL text kept next to it and in the third-party notices); not for code packages.
- Approved by the owner on 2026-12-01 for Montserrat and Golos Text, extended under the delegation of 2026-12-02: **SIL OFL 1.1** font files under `clients/*/files/` on Rubik's terms: unmodified or losslessly converted to WOFF2, font name unchanged, OFL text next to the files and listed in the third-party notices. Not code packages.
- External services run as separate unmodified processes (Docker Compose) are tracked in `docs/dependencies.md` with an explicit decision.
  Approved exception: **Redis 8+ under AGPLv3** (legal sign-off given by the owner's lawyer, 2026-10-14). We run it unmodified and never
  fork or patch it. If the license choice or how we ship it changes, re-confirm with legal.
- Vendored code: Snowball stemmers (BSD-3-Clause, `packages/core/src/search/stemmers/snowball/`, `docs/dependencies.md`); keep their `COPYING`.
- External HTTP services that receive personal data (Resend, Monobank, Nova Post; WayForPay once live; no npm package) are recorded in `docs/dependencies.md` and `docs/privacy/processors.md`.
- Pinned of note: `@playwright/test` 1.64.1 (dev, Apache-2.0), `react-router` 8.5.1 (admin runtime, MIT).
- Commit the lockfile. Pin exact versions for production dependencies.
- Dependency audit (vulnerabilities + license check) runs in CI and must pass.
- Prefer fewer, well-maintained dependencies. Do not add a library for something small.
- Record each non-obvious dependency choice in `docs/adr/` or the module README.

## 17. Contracts and versioning

- The template follows **SemVer**. Public contracts are listed in `docs/contracts/` (one file per area):
  API endpoints, UI slots, hooks and events, feature-flag/config schema, theme tokens, DB tables meant for extension.
- Anything not listed there is internal and may change freely. Do not rely on internals from feature modules or client code.
- Breaking a public contract = major version, a migration guide in `docs/migrations/`, and a `CHANGELOG.md` entry.
  Deprecate first (one minor release) when possible.
- Customization must go through public contracts (slots, hooks, config, tokens), not by editing core files.
  If a client needs something that requires editing core, add a proper extension point instead.

## 18. CI requirements

CI (`.github/workflows/ci.yml`) runs on every PR and on pushes to `main`; all jobs must pass before merge. A docs-only PR (every changed file is `*.md`, renames counted both ways; job `changes`) skips the client builds,
the light feature-matrix groups (their checks still report), `e2e-storefront`, `e2e-admin` and `deploy-smoke`; `verify` and the two `deleted` groups always run because unit specs read docs; pushes to `main` run everything:

- `verify`: `pnpm client:apply --check --all` (all client manifests and base hashes, plus the secrets/PII scan), lint, format check, type check, schema drift check, module boundary check, `pnpm check:env`, unit/integration tests (service containers: Postgres 17, Redis 8, Meilisearch v1.55.0).
- `clients-list`: discovers `clients/*/client.json` as a JSON array (`[]` without clients). `client` runs one parallel **Client build (<name>)** job per client with `FLUXKIT_CLIENT`: apply, remove clients/ before build (same tree as Docker), build, lint, typecheck, boundaries, theme/storefront/admin/seeds tests, notices and both Playwright suites (same services, separate unit and `_e2e_test` databases). Skipped with zero clients. Make each client job required once green on `main`; the whole successful CI run gates deploy.
- `feature-matrix` (`scripts/feature-matrix.sh`): `on` (`FEATURES_ENABLED=example,blog,coupons`: the blog's and the coupons' migrations run, routes exist and are guarded, `features` lists them), `off` (404, no blog or coupon tables), `deleted`
  (first the coupons' discounted-history fixture on a kept disposable database; then every feature's folders removed: the package, its app slices and the coupons' host specs; lint/types/boundaries/tests still pass and the core history check reads the kept history). Core must never depend on a feature. The other modes (section 1) check
  provider plugins (`providers-*`) and search (`search-off`: routes 404, no search table writes; `search-on`: seeds, reindexes against a real engine and finds the seeded product).
  Email routing modes: `providers-email-failover`, `providers-email-failover-exhausted`, `providers-email-failover-pinned`, `providers-email-suppression`.
  Cash on delivery (ADRs 0063 and 0066; `scripts/feature-matrix-cod.sh`, a COD-only shop without an online provider): `payment-cod-on` (place, label with the carrier's echo, dispatch, settle; outbox events and mails),
  `payment-cod-off` (COD off refuses a new COD order; orders placed while on still get their label, dispatch, settlement or closure), `payment-cod-ineligible` (fail-closed refusals: `carrier_no_cod`, `store_pickup`, `shipping_not_cod`, `cod_amount_limit`, no manual fallback, nothing written),
  `payment-cod-manual` (Nova Post carrier COD still refused; manual COD discovery and placement, refusal of API creation and a wrong amount without writes, cabinet waybill record, dispatch, settlement, outbox, no Nova Post requests).
  CI runs the modes as five jobs `Feature matrix (<group>)` (`scripts/feature-matrix-group.sh`, `pnpm feature-matrix group <name>`, CI only): `core` (`on`, `off`, `search-*`, `payment-cod-*`), `providers-email`, `providers-payment-shipping`
  (shipping and payment provider modes), `deleted`, `providers-deleted` (each destructive mode alone). Before every mode the `_test` database is recreated, Redis flushed and Meilisearch cleared; every mode runs even after a failure, the job fails at the end with a per-mode summary, and a guard fails if a mode is in no group.
- `policy`: `pnpm check:licenses` (policy in `scripts/license-policy.json`), `pnpm audit:prod` (fails on high severity in production dependencies),
  and `pnpm notices` (uploads `THIRD_PARTY_NOTICES.md` as an artifact; ship it with client deliveries).
- `docs` (PRs only, `scripts/check-docs.mjs`): changed controllers need `docs/api/` updates, schema/migration changes need `CHANGELOG.md`, new packages need `docs/files/`,
  renamed design tokens need `docs/contracts/theme-tokens.md`. `openapi.json` freshness is enforced by a test.
  Changes to `apps/storefront/src/config/{brand,catalog,header,footer,slots}.ts` or `.tsx` need a change under `docs/contracts/` (rule self-tested on every run, `--self-test`).
- `e2e-storefront` and `e2e-admin` (in parallel, each on its own services): one Playwright suite each (Chromium) against real Postgres, Redis and Meilisearch, with no feature on; then that suite's specs with optional features on (blog, coupons; the admin also both at once). Locally `pnpm test:e2e` still runs both suites.
- `visual` (behind `visual-gate`; runs for a PR labelled `visual-check`, a PR touching the theme, the UI library, the storefront source or the harness, and on manual runs): `bash scripts/visual-compare.sh <base-ref>`
  compares computed styles (zero tolerance, per-PR `.visual/exceptions.json`) and screenshots of the storefront against the merge-base (`apps/storefront/e2e/README.md`, "Visual comparison").
- `compose`: `infra/docker-compose.yml` starts and every service becomes healthy.
- `deploy-smoke` (`scripts/deploy-smoke.sh`): builds the production images (layers cached in the GitHub Actions cache, scopes `smoke-*`) and checks `infra/docker-compose.prod.yml` behind the edge proxy.
- Dependabot (`.github/dependabot.yml`) updates npm, GitHub Actions and Docker images weekly; TypeScript major bumps are ignored until the linters support them.
- Local equivalents: `pnpm lint`, `format:check`, `typecheck`, `check:boundaries`, `check:env`, `test`, `test:e2e`, `feature-matrix`, `check:licenses`, `audit:prod`, `notices`, `check:docs`.
  There is no script for the `compose` job; run `docker compose --env-file .env -f infra/docker-compose.yml up -d --wait` yourself.
