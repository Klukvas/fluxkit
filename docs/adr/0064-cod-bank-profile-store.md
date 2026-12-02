# 0064. Versioned carrier bank profiles for cash on delivery

The owner chose C on 2026-12-01: land the restricted store in a separate prerequisite PR. Design by the architect role, reviewed by the orchestrator and by a separate QA review (2026-12-01).

## Context

Changing the merchant account for a new COD order must leave earlier orders payable to the account selected at placement. The payment-choice plan assigns the order pin and its shipment copy to PR3b and calls for a restricted version store to land first if necessary. Integrations slice 2 retained the unversioned sender profile in `shipping_provider_setting`, which staff with `shipping.manage` can read and edit. [Payment-choice plan, Part C](../plans/2026-11-27-payment-choice.md#carrier-request-eligibility-and-fee) · [Integrations slice 2](../plans/2026-11-27-integrations-slice2-payments-shipping.md)

## Decision

- Give each shipping provider its own sequence in `cod_bank_profile_version`. Each save inserts a UUID, provider code, next version, COD contract number, merchant tax ID, Ukrainian IBAN, UAH currency, creation time and creating admin ID. The highest version is current. The database enforces uniqueness of the provider/version pair and field shapes. Core validates the IBAN checksum before storage.
- Put owner-only GET and PUT on `/admin/integrations/{id}/cod-bank-profile` for installed shipping integrations. GET returns the current profile in full. PUT requires `integrations.manage`, the owner's current password and the expected current version. Recheck the actor and session, serialize saves on the integration row, then commit the version and its ID-only audit record together.
- Store bank details in plain columns, accessible in both env and managed mode. Saving requires neither a credential bundle nor a master key. The fields belong to the shop's D22 sender data. A sole proprietor's account and tax ID can identify a person. Keep them out of generic shipping settings, customer exports, URLs, errors, logs and events. [Credential rules](0058-managed-integration-credentials.md) · [Runtime contract](0060-managed-provider-runtime-contract.md)
- A saved row keeps its original contents. Deleting its staff account may clear only `created_by` through the FK. Retention maintenance may remove a superseded version once references permit. Protect the current row against deletion and the table against truncation. Migration 0030 refuses rollback while any profile row exists.

## Consequences

An owner can prepare payout details before enabling a carrier. Anyone authorized to read the underlying database or its backups can read those details. Revision checks are local to the carrier, so unrelated credential or carrier edits cannot invalidate a profile save.

PR3b will pin the version UUID on `sales_order` at placement and copy it to `shipment` before carrier I/O. It owns the restricted runtime lookup, deletion restrictions on referenced versions, staff readiness, profile UI and Nova Post S1 checks. Saving a profile alone confers no authority to collect money. [COD core](0063-cash-on-delivery-core.md) · [PR3b migration scope](../plans/2026-11-27-payment-choice.md#cross-cutting-contracts-migrations-and-verification)
