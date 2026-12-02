# Managed integration provider contract

Additive extension of the provider package contracts in [config](config.md), [ADR 0058](../adr/0058-managed-integration-credentials.md) and [ADR 0060](../adr/0060-managed-provider-runtime-contract.md). Pure types are exported by `@fluxkit/core` from `src/integrations/provider-runtime.ts`. The API owns persistence, encryption, authorization and transport admission. Packages never import API internals.

## Installed-package metadata

| Declaration | Contract |
|---|---|
| `fluxkit.provider`, `fluxkit.kind` | Existing bounded provider code and `email`, `payment` or `shipping`; package discovery remains dynamic and excludes test-only packages in production. |
| `fluxkit.secrets` | Optional array of at most eight `{field, purpose, env}` entries. `field` matches `[a-z][a-z0-9_]{0,31}`; `purpose` is `outbound` or `webhook`; env names match `[A-Z][A-Z0-9_]{0,63}` and start with this provider's uppercase code plus `_`. Field and env names are unique. Several fields may share a purpose: all are required for a complete bundle. Absent/empty secrets means no credential integration. |
| `fluxkit.environments` | Optional `{values: string[], default: string, env: string}`. One to eight distinct values, each matching the field-code bound; `default` belongs to `values`; `env` obeys the variable/prefix rule above. Absent means a fixed `default` environment without a selector. API metadata renames `env` to `envVariable`. |

Listing a package or exporting a factory never enables it. PRs 2–3 enable managed payments and shipping with immutable resource bindings. Existing env registries and configured-provider startup failures remain unchanged; no runtime marker or provider-name allowlist grants managed activation.

## Entry exports

Type signatures below describe the extension point; construction is synchronous and does no network I/O. Complete secrets are a readonly field-to-string record from one purpose/version/environment. Secrets and context are server-only.

| Export / type | Contract |
|---|---|
| `CreateOutboundClient<K>` / `createOutboundClient(secrets, context)` | Produces the existing port for the kind (`EmailProviderPort`, `PaymentProviderPort` or `ShippingProviderPort`). All kind-appropriate ports are validated at activation; shipping reuses the boot registry validator. Email validation checks the returned code, required methods and capabilities. Existing one-argument email factories remain compatible. |
| `CheckCredentials` / `checkCredentials(secrets, context, signal)` | Optional async `CredentialCheckOutcome`: `{code, retryAfterSeconds?}`. `CredentialCheckCode` is `ok`, `invalid_credentials`, `unavailable`, `rate_limited`, `not_supported`; retry is an integer 0–86400. Missing hook means `not_supported`, never a fabricated success. |
| `AccountIdentity` / `accountIdentity(secrets, context, signal)` | Optional async `AccountIdentityResult`: `{ok: true, identity: string}` or `{ok: false, code, retryAfterSeconds?}` with a check failure code. Identity is a canonical opaque UTF-8 value of 1–256 bytes, server-only. PR 2 enrolls a permanent encrypted baseline on each outbound save for packages exporting this hook. |
| `LocateWebhook` / `locateWebhook(input)` | Optional pure synchronous `PaymentWebhookInput` → `WebhookLocation` or null. Location has `reference?` and/or `providerPaymentId?`, at least one bounded validated identifier. It is a lookup hint, never signature verification or a payment fact. Managed payment adapters with webhooks require it in PR 2. |
| `ManagedProviderExports<K>` | Kind-appropriate factory plus optional check, identity and locator hooks. Existing `validateIntegrationSecret(field, value)` stays synchronous and enforces format without disclosing the input. |

Provider code must use no environment reads in managed factories. Optional hooks cannot return raw provider text/errors or silently select another credential. No live payment, refund, shipment or email send is a credential check.

## Context and final transport gate

- `ManagedProviderContext` is readonly `kind`, `providerCode`, `versionId`, `environment`, API-owned `now()` and `transport`. No database executor, raw logger, environment object, arbitrary URL setting, verifier-material store or alternate-version selector is exposed.
- `IntegrationTransportGate.start<T>(signal, start)` invokes a synchronous thunk returning `{completion: Promise<T>}`. The thunk starts the actual transport immediately: no await, queue or timer before request initiation.
- The API checks authority under integration then credential-version `FOR SHARE` locks, invokes the thunk there, commits/releases the locks, and only then awaits `completion`. Every retry, page, JWT acquisition and public-key refresh needs its own gate. A cached client grants no authority.
- A denial throws `CredentialAdmissionDenied`, an Error-shaped interface with `name: CredentialAdmissionDenied` and code `credential_revoked` or `credential_unavailable`; provider adapters preserve that code-only boundary. No HTTP status/body, request headers, credential or underlying cause crosses it.
- Revoked is terminal. A revoke committed before transport admission prevents the thunk; an already-started request may finish. A transport started before a failed admission-transaction commit is ambiguous and must never be treated as definitely unsent.
- Explicit saved-version checks and managed payment/shipping adapters use this authority.

## Bundle identity and API

A save creates a new generation. It may clone retained declared fields only from the same purpose and environment, decrypting and resealing with fresh row IDs and nonces; unreadable material aborts the whole transaction. Changing environment starts without fields from the previous environment. Candidate retirement is version-wide. Existing AES-256-GCM v1 AAD stays unchanged; migration 0022 protects immutable version identity and legal lifecycle transitions. Rollback locks the version and secret tables and refuses non-default environments or any version with more than one secret row. Migration 0022 never touches `email_message`; `integration.security_alert` fits the existing dotted-key grammar.

Reads expose at most 20 recent non-retired versions with metadata only. Optional environment selection is on the existing secret PUT body; there are no new environment/history routes. Exact DTOs, check budgets, errors, lifecycle actions and best-effort owner alerts are in the [Integrations API](../api/integrations.md).

A declared environment variable takes precedence whenever present, including blank (manifest default). Invalid values make the installed integration unavailable with a code-only log. Saves and checks must match the locked environment before step-up, decryption or network; reads expose `environmentSource` and effective `environment`, and the admin selector is locked for source `env`.

## Payment bindings and merchant permanence

The async API source exposes active `{code, versionId, port}` snapshots, online enablement, lookup by payment binding and transaction-aware new-work admission. Snapshot reuse requires a freshly read matching revision and age below five seconds; version clients have a separate bounded idle cache. Every transport still checks DB authority. A null binding never authorizes a DB credential; a non-null binding cannot change or be cleared (migration 0023).

A package with `accountIdentity` enrolls a permanent `(kind, provider, environment)` merchant identity on a successful complete outbound bundle save; incomplete bundles remain unverified candidates. Identity is AES-GCM encrypted with separate length-prefixed `fluxkit.integration-merchant-baseline/v1` AAD. It is excluded from shopper exports, immutable and not deleted by disable/revoke. Saves compare identity before committing a replacement; activation requires the version's audited enrollment comparison and readable baseline, without repeating the remote read. A missing/expired proof requires a fresh save. Monobank uses merchantId only; LiqPay omits identity/check hooks.

WayForPay (ADR 0062) declares `merchant_account` and `secret_key` (purpose `outbound`, one bundle) and omits identity/check hooks too. It is stub-only (**Stub-tested only; live activation blocked pending S1**, `config.md`, "Stub-only payment providers"): a complete candidate can be saved, but `activate` refuses with `409 rule_violation`, `rule: integration_unavailable`; the source skips an enabled row (code-only warning `wayforpay_stub_only`) and admission refuses it, while other payment rows keep working.

## Shopper payment availability (PR 2)

- Persisted order/payment views remain readable when new managed admissions fail. Store order `payment` and guest/customer payment status responses add optional `unavailableReason: "payment_not_available"`; it accompanies `canPay: false` / `canRetry: false`. It describes new-work availability, not the persisted payment outcome. Admission remains fail-closed.

## Shipping bindings (PR 3)

The async shipping source exposes active `{code, versionId, environment, port}` snapshots, `forShipment(row, executor?)` and `admit(tx, code)`. Callers propagate their executor; advisory reads on a caller transaction use a savepoint before fallback. New waybills bind before transport. Migration 0024 guards the nullable FK, matching outbound/shipping/provider identity and immutable non-null bindings; down refuses any binding. Null-bound shipments are served only by the explicit env registry, never a DB key.

Nova Post exports `createOutboundClient` and `checkCredentials`. Its per-version HTTP client owns its environment and JWT single-flight. Every actual fetch, including authorization, is gated. Checks use a fresh JWT and one division read without a waybill. Directory caches include version/environment; tracking batches split by version and back off unavailable groups independently. Disable retains bound service; revoke stops each subsequent start. Profile settings stay outside credentials with their existing permission and a non-terminal-work edit lock.

## Retention metadata (slice 3)

The existing list/detail `versions` entries add kind-specific `dependents`: `payments`/`shipments` each `{open, total, oldestOpenAt: ISO timestamp | null}`, or `emails: {pending, total}`. Exact binding counts and terminal sets are defined in [Integrations API](../api/integrations.md#retention-review-and-operations-slice-3). Counts are advisory for review; they do not enable non-candidate retirement. Rewrap preserves all credential identities and bindings; migration 0025 permits only flagged baseline envelope updates, keeping identity/delete guards.

## COD bank profile (ADR 0064)

- The owner reads and appends the current carrier payout profile through `GET` and `PUT /admin/integrations/{id}/cod-bank-profile` using the UUID of an installed shipping integration that declares secrets. A disabled integration can hold a profile and the routes work in both credential modes without a master key.
- Each shipping provider has its own immutable version stream in `cod_bank_profile_version`. PUT compares `expectedVersion` under the integration row lock after step-up and commits the new profile with an audit that contains its UUID. Stale and exhausted writes give `409`. Profile saves leave the credential revision unchanged. [Routes and error rules](../api/integrations.md#cod-bank-profile)
- Payout fields are merchant data outside generic shipping settings and customer exports. The table stores plain columns. Migration 0030 can roll back only while the table is empty. Authorized database maintenance can remove only superseded, unreferenced versions. [Retention and access](../privacy/README.md#2-how-long-it-is-kept)
- Migration 0031 adds immutable pins. Placement pins the exact version UUID for a carrier requiring it and shipment preparation copies it before I/O. Both references restrict deletion. The restricted reader validates the pinned row for the provider and never falls back to the newest version. Shipping staff see current readiness and UUID only. Saving a profile confers no live COD capability.
