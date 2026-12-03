# Start online payment after checkout

Approved scope and design: storefront navigation only, per the task and ADR 0032 decision 7. No API, schema, payment calculation, provider, or theme changes.

- Capture the submitted online choice from checkout discovery and save a two-minute, order-number-only marker before replacing the checkout route with the order link.
- After the shared order-page pay store is ready, consume the marker once and reuse the store's existing create, idempotency, return hand-off, and redirect path. Keep COD, manual payment, existing attempts, and ambiguous provider choices out of autostart. Keep the existing live status and retry UI.
- Verify with storefront unit, type, lint, and format checks. Cover guest and account redirect/back, a refused create, and COD with Playwright for the orchestrator to run. Adapt existing checkout scenarios to the new navigation without losing their original assertions.
