# Plan: client design folders (`FLUXKIT_CLIENT`)

Status: **approved 2026-12-02** by the orchestrator session under the owner's delegation ("все решения ты принимай, разрешаю все что нужно"),
after two independent architect reviews; the approval's changes are folded in below. AGENTS.md section 7; red zone: a new env var, AGENTS.md
rule changes, a core contract change (phone header), CI jobs.

## Goal

A mechanism for any number of client designs in this repository: one folder per client, `clients/<name>/`, selected by `FLUXKIT_CLIENT=<name>`.
The first client is Heisenberg Ice (`clients/heisenberg-ice/`). Without `FLUXKIT_CLIENT` the template builds, tests and looks exactly as today.
A tree holds at most one applied client.

Owner decisions:
- 2026-12-02: client designs go into this public repository as a folder on `main`, selected by a variable. This replaces the "separate fork"
  rule of AGENTS.md section 15. Decided knowingly, after the risks were explained; not re-argued here.
- 2026-12-02, scope: keep it minimal ("пока займись просто что бы была папка с дизайном"), but the mechanism serves many clients
  ("механизм на много клиентов должен быть"). Moving clients to their own repositories later is out of scope.
- 2026-12-01: Montserrat and Golos Text approved under SIL OFL 1.1 for this client, on Rubik's terms; extended to font files under
  `clients/*/files/` on the same terms (orchestrator, delegated, 2026-12-02).

Source: the local copy `~/Desktop/Projects/heizenberg-ice-store`, branch `feature/brand-fresh-green` (25 commits, 109 files over upstream
575c5650; its `docs/client-fork.md` describes the design). Files are taken from its git objects, never from its working directory.

## Approach: an overlay applied to a checkout

The template already has the files a client fills ("fork-owned files", `docs/customization.md` section 2): token overrides, storefront config,
cards, slots, messages, fonts, the admin name. A client's versions are stored in its folder and copied over the template's files by one
script, in a checkout used only for that client (a separate worktree, the Docker build stage, a CI job).

Why: no core file changes per client, no change to how Next, Vite, Vitest, `tsc`, ESLint or dependency-cruiser resolve modules, no Turbo
cache key (applied files are different inputs). The applied tree is what a fork would be, so `docs/customization.md` holds for it.
Cost: a client build needs its own checkout.

| Option | Core files changed | Works with every tool unchanged | Verdict |
|---|---|---|---|
| Overlay copied by a script (this plan) | none | yes | chosen |
| Generated selector modules (like `generate-feature-registry.mjs`) | every consumer of a fork-owned file, CSS and font entry, theme dist, seeds | no: each tool needs wiring | too big |
| Bundler and `tsconfig` aliases by variable | Next, Vite, Vitest configs, a tsconfig per client | no: `tsc` and ESLint cannot switch paths by env | rejected |

## Folder layout

Every client has the same shape; Heisenberg Ice as the example:

| Path | What |
|---|---|
| `clients/heisenberg-ice/README.md` | the design, placeholders, what the client must send, candidate core improvements, hotspots (replaced template files); no local run notes, database names, credentials or key provenance |
| `clients/heisenberg-ice/client.json` | manifest: `name`; `replaces` and `removes`: template path -> SHA-256 of the base bytes and the base git blob id (for `git merge-file` after a drift) |
| `clients/heisenberg-ice/files/` | the overlay at repository-relative paths, copied as they are |
| `clients/heisenberg-ice/design/` | reference only, never applied: mockup `D-fresh-green.dc.html`, screenshots (desktop and 375 px, light and dark; PNG metadata stripped losslessly, each opened by eye) |
| `scripts/client-apply.mjs` | the one script for every client (below) |

What goes into `files/` (the design delta only):

| Group | Files | Kind |
|---|---|---|
| Tokens | `packages/theme/src/brand-overrides.css`, `admin-overrides.css` | fork-owned |
| Mail and theme colour literals | `packages/theme/src/email-theme.ts`, `theme-color.ts` | template files, replaced (customization step 5) |
| Storefront config | `config/home.ts`, `slots.tsx`, `custom-sections.ts`, `fonts.ts`, `fonts/` (two WOFF2, two `OFL.txt`, provenance README) | fork-owned; `home.ts` replaced. `brand.ts`, `header.ts` stay the template's |
| Components | `components/client/*` (hero, delivery steps, announcement bar, spec; the copy's `components/fork/`, renamed), `components/cards/fresh-grid-card.tsx`, `cards/custom.ts` | new or fork-owned |
| Texts | storefront `messages-overrides/`, `messages-extra/`; admin `messages-overrides/` ("Heisenberg Ice · Адмін") | fork-owned |
| Seed | `seeds/src/heisenberg/` (dataset, spec), `seeds/assets/heisenberg/`, `seeds/src/index.ts`, `seeds/src/datasets.spec.ts` | new; two template files replaced (hotspots) |
| Picture generator | `scripts/generate-heisenberg-images.mjs` | new |
| Notices | `scripts/third-party-notices.mjs` (Montserrat and Golos Text) | template file, replaced (hotspot) |
| e2e | `e2e/tests/client-home.e2e.ts` and `client-*.e2e.ts` with the client's assertions from its adapted `design-a`, `design-b`, `home-banners` | new |
| Removed | upstream-only specs that pin what the client fills (`packages/theme/src/brand-overrides.upstream.spec.ts`, `config/slots.upstream.spec.ts`, `cards/custom.upstream.spec.ts`, `lib/home-template-default.upstream.spec.ts`); template e2e specs that pin the template's design (`design-a`, `design-b`, `home-banners`, `playful-home`) | removed |

Template e2e specs are never replaced. `guest-purchase` and the other functional specs stay the template's own. Kept: `fork-marker.upstream.spec.ts`
(no `.fluxkit-fork` is written), the `header-footer-defaults` spec and folder (brand, header and footer stay the template's).

Later allowlist addition for overlays that rewrite delivery copy: `apps/storefront/src/components/shop-pages-demo-copy.upstream.spec.tsx`
and `apps/storefront/e2e/tests/shop-pages-demo-copy.e2e.ts`. See [Client folders](../customization.md#client-folders) for the current list.

## `FLUXKIT_CLIENT` and the script

- Build time only, read by `scripts/client-apply.mjs` and the Dockerfile. Unset or empty: the script does nothing; the tree is the template.
- `pnpm client:apply` (`node scripts/client-apply.mjs`) with `FLUXKIT_CLIENT=heisenberg-ice`, everything validated before anything is written:
  1. Name: `^[a-z0-9]+(-[a-z0-9]+)*$` and `clients/<name>/client.json` with the same `name`; otherwise exit 1 naming the known clients.
     A tree with `.fluxkit-client` (written in step 5, git-ignored) refuses a second apply.
  2. In a git checkout the working tree must be clean; skipped without `.git` (Docker context).
  3. Paths: every overlay file and every listed path must be relative, without `..`, not a symlink, and under an allowed prefix:
     `apps/storefront/src/`, `apps/storefront/e2e/tests/client-`, `apps/storefront/public/`, `apps/admin/src/messages-overrides/`,
     `apps/admin/public/`, `packages/theme/src/`, `seeds/src/`, `seeds/assets/`, `scripts/generate-`, `scripts/third-party-notices.mjs`,
     plus the removal of upstream-only specs and template e2e specs. Refused even under a prefix: `package.json`, `pnpm-lock.yaml`, `.github/`,
     `Dockerfile*`, `.env*`, `apps/api/drizzle/`, `packages/core/`, `scripts/client-apply.mjs`.
  4. Drift: every replaced or removed template file must still match its recorded SHA-256; a new overlay path must not exist in the tree.
     On a mismatch: exit 1 with nothing written, naming the files and their base blob ids (`git merge-file` the client's copy against
     base and current). `--check` runs steps 1 to 4 only; `--check --all` checks every client (used by `verify`).
  5. Copies `files/`, removes the listed files, writes `.fluxkit-client`, prints what it did.
- A client's files reach the tree only through this copy, so a client never imports another client or `clients/`, and the template never
  imports `clients/` (it is outside every package and `tsconfig`).
- No runtime check in the API: its image is built from the applied tree (mail colours from the applied `email-theme.ts`).
- `.env.example` gets `FLUXKIT_CLIENT=` with a comment; `docs/contracts/config.md` a row (build time only). `check:env` needs no change
  (it fails only on reads missing from `.env.example`).
- Adding a client = a new folder; no other file changes (the CI matrix finds it).
- Plain `pnpm build` never applies a client.
- Docker: `ARG FLUXKIT_CLIENT=""` in the `build` stage, `RUN node scripts/client-apply.mjs && rm -rf clients` before `pnpm build`; no runtime image
  carries client folders. `.dockerignore`: `clients/*/design/`, `.fluxkit-client`. `infra/docker-compose.prod.yml` passes the build arg to
  `api`, `storefront` and `edge`; `.github/workflows/deploy.yml` passes `vars.FLUXKIT_CLIENT` (unset = template) and puts the client name in
  the image tags. Deploy serves one client per environment; more clients means a GitHub environment per client (not built now).
- Locally: `git worktree add ../fluxkit-heisenberg origin/main`, there `FLUXKIT_CLIENT=heisenberg-ice pnpm client:apply`, then `pnpm install`,
  `pnpm build`, `pnpm db:migrate`, `pnpm seed -- --dataset heisenberg`, the dev servers.

## Template stays untouched

- The mechanism and folder PRs change no template output. Template unit tests, e2e, seeds tests, feature matrix, deploy smoke and visual
  comparison run without the variable. The visual gate's path filters are anchored: a `clients/`-only PR skips it.
- Tooling: root ESLint ignores `clients/**` (client code is linted after the apply, in the client job); `tsc`, Vitest and dependency-cruiser run
  inside `apps/`, `packages/`, `seeds/`; `pnpm-workspace.yaml` does not list `clients/`; Prettier skips `clients/*/design/`; `check-docs.mjs`
  paths are anchored at the repository root.
- The fork mechanism (`.fluxkit-fork`, upstream-only specs, `check-docs` fork mode) stays.

## CI

- `verify` (required) gains two steps: `pnpm client:apply --check --all` (a template PR that breaks a client's hashes fails before merge), and a
  scan of `clients/` for key and token patterns, e-mail addresses and phone numbers outside an explicit placeholder allowlist.
- `clients-list` outputs the folders with a `client.json` as a JSON array; `client` (matrix, "Client build (<name>)",
  `if: needs.clients-list.outputs.clients != '[]'`) with `FLUXKIT_CLIENT` from the matrix: Node 22, frozen install, apply, `pnpm build`, `pnpm lint`,
  `pnpm typecheck`, `pnpm check:boundaries`, the test scripts of `theme`, `storefront`, `admin`, `seeds`, `pnpm notices`, then the storefront
  and admin e2e suites (Chromium, own `_e2e_test` databases, same services as `e2e`). Clients run in parallel.
- `deploy.yml` deploys only after the whole CI run succeeds, so a red `client` job blocks deploys from `main`. The `client` jobs become required
  checks once green on `main` (the orchestrator adds them; this PR reports their exact names).
- Admin entry budget (`apps/admin/build-output.spec.ts`, 54 gzip bytes left on `main`): if the client build goes over it, work stops and the
  numbers go to the orchestrator; the budget is not raised silently.

## Core fixes from the client work

| Fix | From the copy | Template impact |
|---|---|---|
| Phone header: a long text logo wraps to two clamped lines, the language list moves into the menu below `sm` | `b818cc1f` core parts | visible on every shop's phones: CHANGELOG line, `docs/contracts/header-footer.md`, visual exceptions |
| Admin and cart QA fixes | `be9b7ff8` | small; the cart's eager first picture only if a measured LCP gain shows, otherwise dropped |

No core change needed: the card click areas (fixed in the client's own card) and ice weights per card (ADR 0052 `splits_listing`, set by the
client's seed). The copy's "candidate core improvements" stay in the client README as a backlog.

## PRs (in this order)

1. **Phone header** core fix, with this plan file.
2. **Rules and mechanism**: ADR (next free number), AGENTS.md sections 1, 5, 15, 16 and 18, `docs/dependencies.md` (OFL fonts under
   `clients/*/files/`), `docs/customization.md` (client folders; only what this PR builds, `customization-doc.spec.ts`-safe), script and spec,
   root script, CI (`verify` steps, `clients-list`, `client`), Docker, compose, deploy, `.env.example`, `docs/contracts/config.md`, ignores,
   `docs/files/workspace.md`, `CHANGELOG.md`, `docs/HANDOFF.md`.
3. **Heisenberg Ice folder**: `clients/heisenberg-ice/`, rebuilt from the copy onto current `main`.
4. **Admin and cart fixes** (last, low priority).

Nothing touches payments, checkout or `packages/core` (the payment-choice session works there).

## Verification

- Every PR: all required checks green; local lint, typecheck, tests and boundaries before opening.
- Script spec: unset is a no-op; unknown or malformed name; dirty tree; a second apply; drift (nothing written); each refused path kind
  (absolute, `..`, symlink, outside the prefixes, each denied path); `--check --all`.
- Client: the `client` job green; the built shop and admin carry the client's names; `pnpm notices` lists both fonts. Locally in a separate
  worktree: apply, fresh `_test` database, migrate, `pnpm seed -- --dataset heisenberg`, delivery methods on, `next dev`, the hero link reaches
  `/c/ice`; screenshots of home, category, product, cart, checkout at 1440 and 375 px, light and dark, compared with `design/screenshots/`
  (pixel diff and side by side). Any difference is reported.
- Before every push: the outgoing diff is scanned for key and token patterns, e-mail addresses and phone numbers outside placeholders, and
  exact values of the copy's and the master's local `.env` files (by Claude locally, values never printed; Codex never opens `.env`).

## Workflow

Codex as Architect (plan review), Developer and a separate QA run; Claude orchestrates and runs the checks (owner's agreement of 2026-11-13/14).
PR links, merges and decisions go to the orchestrator session. Merging only with all required checks green.
