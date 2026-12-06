# Migration 0033: optional customer names

- Apply `0033_customer_optional_names` with the normal migration runner before starting the updated API. Existing names are unchanged and empty strings remain invalid.
- Typed clients must handle `string | null` for `firstName` and `lastName` in storefront customer, admin customer list/detail, admin privacy lookup and personal-data export account records. This is a pre-1.0 minor change. Registration needs only `email` and `password`; omit optional fields rather than sending null. On `PATCH /store/account/me`, null clears a profile field and omission leaves it unchanged. Order contact fields and checkout validation are unchanged.
- Rollback: stop writers using the new contract, then run [the down script](../../apps/api/drizzle/0033_customer_optional_names.down.sql). It refuses while any name is NULL. Supply real names or remove the affected accounts through the appropriate process before retrying. It never fills in or deletes customer data.
