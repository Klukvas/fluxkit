# Storefront re-audit follow-up

Goal: close Q1, Q5, Q6 and Q7 and align the order and admin views with the existing UI conventions.

- Q1: allow four title lines on narrow grid cards in the template and Heisenberg Ice. The wider list card keeps three. An attribute row would require new listing data, and an unlimited title would leave card height unbounded.
- Q5: use the existing unavailable button style and a short reason when earlier checkout steps or a payment choice block submission. Keep the control reachable so shoppers can read the reason.
- Q6: show the order deadline alone. The payment link normally expires three minutes earlier. A threshold would repeat payment timing rules without helping the shopper.
- Q7: show the numbered cart-limit note once when the cart reaches or exceeds the limit. Keep the general hint before that point.
- Route signed-out account orders to the loading view while the account gate resolves. Guest lookup falls back to the missing-order view with exit links.
- Use the foreground token for native admin choices, consistent with the shared checkbox.

Verification: storefront and admin unit suites, lint, types, formatting, boundaries, client overlay checks and built admin CSS. Browser coverage includes checkout reasons, the order deadline and the product limit. The orchestrator runs browser and visual checks.
