# ADR 0072: Per-variant maximum quantity per order

- **Status:** Accepted by the owner, 2026-12-08 (plan "Per-variant maximum quantity per order", decisions 1 to 6 as recommended, migration approved).
- **Extends:** the cart and checkout quantity rules of [ADR 0015](0015-cart-and-checkout.md) (not edited). The global 1 to 999 units per line
  (`MAX_LINE_QUANTITY`) stays the ceiling.

## Context

- A shopper put 96 bags of crushed ice in one cart. The owner wants an optional number on each variant, edited in the admin, that caps how many
  units of that variant one order may hold; empty means no limit beyond today's 999 per line.
- `docs/api/cart.md` named per-variant purchase limits as "not built". Per-customer or per-period limits, a minimum quantity, quantity steps
  and cart-wide unit caps are out of scope.

## Decision

1. **Data:** `variant.max_order_quantity integer NULL` (migration `0036_variant_max_order_quantity`), check `variant_max_order_quantity_check`:
   `NULL` or 1 to `MAX_LINE_QUANTITY`. The name is `maxOrderQuantity` in every API, type and seed. It is policy, not stock: it applies whatever
   the variant's stock flags (tracked, untracked, backorder). No personal data (row `D24`).
2. **Core, no feature flag:** the limit changes core cart rules, the checkout and the variant row. `null` is today's behavior, so the empty
   value is the off switch. Core `effectiveLineLimit(limit)` = the limit or `MAX_LINE_QUANTITY` (`RangeError` for a corrupt value);
   `exceedsOrderLimit(quantity, limit)` is the one rule the checkout uses, so the cart and the checkout cannot disagree.
3. **Per order, refuse, never cap silently:** `addLine` / `setLineQuantity` take the limit and refuse above it with `quantity_limit` and the
   effective `limit`; the API answers `409 rule_violation` `quantity_limit` with an additive `limit` member. An add to a line already above its
   limit is refused; a set to any value up to the limit works, so an over-limit line can always be lowered. The limit is read inside the cart
   write transaction; the structural pre-checks and `acknowledge` (which re-sets a stored quantity to record a seen price) do not pass it.
4. **A lowered limit changes no stored line:** the cart read shows `maxOrderQuantity` on every line (public shop policy); a line is over the
   limit when `quantity > maxOrderQuantity`. No new notice code (a closed union that today's storefront would misread). The stored line stays
   valid data (`cart_item_quantity_check` stays 1 to 999).
5. **Merge at sign-in:** a line both carts hold becomes `max(customer, guest, min(sum, effective limit))`, with `quantity_capped` whenever that is
   below the sum. It never adds beyond the limit and never lowers what either cart held. The limits are read in one query.
6. **Checkout:** `placementFacts` judges the limits after the `cart_changed` check and before the order lines are snapshotted. Every line above
   its limit is listed in one `409 checkout_refused`, `errors[] = {path: "lines.N", code: "quantity_limit"}`; nothing is written. The value the
   checkout transaction reads decides (no lock: policy, not stock). `POST /store/checkout/payment-methods` stays a preview and does not refuse.
7. **Contracts:** additive and nullable only: store product detail variants, cart lines, admin variant create, update and responses, the
   problem member `limit`.

## Consequences

- A shop sets a limit per variant in the admin (admin and storefront UI follow in their own PRs); the template ships no client value.
- A lowered limit on a busy variant turns many carts into carts that must be lowered before checkout. Intended.
- Per order only: a buyer can split orders; `MAX_OPEN_ORDERS` bounds unpaid ones.
- Follow-up (separate PR after the cart stock-hint change lands): the cart's `maxQuantity` becomes `min(reservable, effective limit)`, so a short
  line is never told to go above its limit.
