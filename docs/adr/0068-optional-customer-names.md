# ADR 0068: Optional customer names

- **Status:** Accepted, 2026-12-02
- **Supersedes:** The required profile names in [ADR 0016](0016-customer-accounts-and-sessions.md).

## Context

The storefront needs a registration modal with only email and password. Checkout still needs the recipient's name, which belongs to the order independently of the account profile.

## Decision

Store absent profile names as NULL. Registration accepts optional names and phone, validating any supplied string as before. Profile PATCH also accepts null to clear a field. Names remain present as nullable fields in customer, admin and privacy responses. The storefront keeps the legal notice and the full-page registration route for direct visits.

## Consequences

Existing names and clients that send them at registration are unchanged. Clients that read names as strings must handle null ([migration note](../migrations/0033-customer-optional-names.md)). Migration 0033 keeps the length checks and refuses rollback while a customer has a NULL name. Checkout still requires the order's recipient names.
