# Checkout sections (accordion)

Status: APPROVED 2026-12-02 by the orchestrating session under the owner's standing delegation ("все решения ты принимай"),
with the recommended answers to Q1 to Q3, on the condition that it stays UI-only: no change to the request body, totals,
pricing, the shipping or payment stores, or the API. Revised after an independent Codex plan review (10 findings, all folded
in below; none crosses that line).
Branch: `feature/checkout-sections` (worktree `.claude/worktrees/checkout-sections`), base `main` at `5fcdda4c`.

## 1. Goal

The owner (2026-12-02, translated): "not exactly steps, more like blocks that open and close, and only one block can be open at a time."

The checkout form becomes three collapsible sections in this order: **Contact details**, **Delivery**, **Payment**. Exactly one
section is open. A completed section that is closed shows a one-line summary and an "Edit" action. The order summary, the
alerts above the form, the legal notice and "Place the order" stay where they are.

Out of scope: any change to what the checkout sends, how prices and totals are computed or confirmed, the shipping and payment
stores, the order page, the cart, the admin. No new dependency, no migration, no API or config change.

## 2. What exists (reuse, do not reinvent)

- `apps/storefront/src/components/checkout-page.tsx` (1,063 lines): `CheckoutPageView` (pure view) and `CheckoutPage` (island:
  stores, draft, prefill, submit). Contact is a `<fieldset>`; delivery is `DeliverySectionView` (`delivery-section.tsx`, method
  radios, `PickupPointFields` with the Nova Post city and branch/locker comboboxes) followed by the address `<fieldset>` for the
  `none` and `address` modes; payment is `CheckoutPaymentView` (`payment-method-choice.tsx`).
- Validation already exists and is reused as is: `requiredCheckoutFields` and `checkoutFieldOrder` (`lib/checkout-form.ts`),
  the phone check (`lib/phone.ts`), `deliveryPlan` / `deliveryMode` (`lib/shipping-model.ts`), `checkoutPaymentContext`
  (`lib/checkout-payment.ts`), `paymentMethodsReady` (`lib/payment-methods-store.ts`), `checkoutBlock` (`lib/checkout-store.ts`).
- Focus after a failed submit: `useForm` + `focusAfterFailure` (`components/use-form.ts`, `lib/failure.ts`): first invalid field
  in `fieldOrder`, else the error summary.
- `packages/ui` has `Disclosure` (native `<details>`): it cannot enforce one-open or a locked section, so it is not used here.
  The storefront's own mobile summary toggle (`aria-expanded` button) is the pattern to match.
- The Heisenberg Ice overlay (`clients/heisenberg-ice/`) replaces no checkout file (only messages overrides, brand, theme and
  home sections), so the new sections reach the client through tokens and messages with no client change.
- The manual COD plan (`docs/plans/2026-12-02-manual-cod.md`, D9) changes no storefront code; it adds an e2e scenario that will
  use the shared checkout helpers changed here (section 8). Nova Post short city search (#405) touches only the city lookup.

## 3. Interaction model

### 3.1 Sections and their content

| Section | Shown when | Content (unchanged components) | Complete when |
|---|---|---|---|
| Contact details | always | email, phone, first name, last name | the contact fields of `requiredCheckoutFields` are filled and the phone passes `checkPhone` |
| Delivery | the cart ships goods (`cart.requiresShipping`) | `DeliverySectionView` (methods, pickup pickers, store pickup text) and the address fields of the `none`/`address` modes | shipping answered without failure, the plan is `ship` (or mode `none`), and the delivery fields of `requiredCheckoutFields` for the current mode are filled |
| Payment | always | `CheckoutPaymentView` (all its states as today) | `paymentMethodsReady(state, contextKey)` is true (a method selected, or the manual fallback) |

- **Delivery without methods.** A shop with no active shipping method but a cart that ships goods still needs the address
  (`mode === "none"`): the section is shown with the same title "Delivery" and holds only the country and address fields. The
  brief said "no Delivery section" for this shop; that would drop a required address, so the section stays and only its
  content changes.
- **Nothing to ship** (digital-only cart): no Delivery section. The existing note `checkout.address.none` moves under the
  Contact section's content.
- Section order is fixed: Payment depends on the delivery (`checkoutPaymentContext`), so it cannot come first.

### 3.2 Opening and closing

- Exactly one section is open. Headers are `<button type="button">` inside the section heading (`h2`), with `aria-expanded`
  and `aria-controls` pointing at the section's content (`role="region"`, `aria-labelledby` the header).
- **Continue** (inside the open Contact and Delivery sections, not in Payment) checks every section through the open one with
  the same rules as the submit (required fields, phone format, the delivery plan). Invalid: their failures are merged, the
  first incomplete section opens, and errors use the same `Failure`, summary and focus as submit. Valid: the open section
  closes and the **first incomplete section after it** opens; when every later section is complete, Payment opens.
- **Locked sections.** A section opens only when every section before it is complete. Its header is then
  `aria-disabled="true"` with a visible line "Fill in the previous section first" (`aria-describedby`); clicking it does nothing.
- **Edit.** The header of a reachable closed section opens it (the current one closes; its values are kept). The header
  button contains the section title and the visible "Edit" label, so its accessible name includes both (WCAG 2.5.3 Label in
  Name); the summary line sits under the button and is its `aria-describedby`, so a screen reader hears "Delivery Edit,
  collapsed, Nova Post, Kyiv, branch 298".
- The header of the open section is `aria-disabled="true"` and stays focusable (an accordion whose open panel cannot be
  collapsed, WAI-ARIA APG).
- Sections never open by themselves while the shopper works, with three exceptions: the first render (3.4), a submit that fails
  (3.5), and Continue.
- Editing an earlier section never clears a later one's values. A later section's "complete" is recomputed from the rules
  every render, so a change that invalidates it (a new method, COD no longer eligible) shows on its header (3.3) and is caught
  by Continue or by the submit.

### 3.3 Summaries of closed sections

One line, built from i18n templates and the values already on the page (never a new request):

- Contact: `{firstName} {lastName}, {phone}`; a guest also gets `, {email}`.
- Delivery: pickup point `{method}, {city}, {point}` (the city and point texts the pickers store); address
  `{method}, {line1}, {city}`; store pickup `{method}`; no methods `{line1}, {city}`. The delivery price is not repeated
  (it is in the order summary).
- Payment: the method name (`paymentMethodKey`), or the manual-fallback wording.
- Status is computed from current inputs only (no completion history): `complete`, `loading` (shipping options or payment
  methods are being read) or `incomplete`. A closed `incomplete` section with nothing entered yet shows "Not filled in yet";
  one with something entered (a value typed, a method chosen, or a payment answer that no longer has a selection) shows
  "Needs your attention" in the warning token colour. A closed `loading` section shows the existing loading text, not a
  warning, so an ordinary payment re-read after an address edit does not flash a warning.

### 3.4 First render

- While the cart loads, the existing loading, error and empty states are unchanged (no sections).
- Contact is open from the first render. The open section is then re-chosen **once**, when initialization is ready: the cart
  is loaded, the draft restore has run, the session is no longer `loading` (`guest`, `signedIn` with the prefill effect done,
  or `error`, which is treated like a guest: the prefill is skipped as today), and, for a cart that ships, the shipping
  options are no longer pending. It becomes the first incomplete of Contact and Delivery, else Payment (payment discovery is
  not awaited). A returning customer with a complete contact starts in Delivery; a restored draft with contact and delivery
  complete starts in Payment.
- **The shopper wins.** If the shopper focuses or types in a field, presses a header or Continue before initialization is
  ready, the automatic choice is cancelled and the current section stays.
- While the shipping options load, the Delivery section shows the existing spinner and skeleton inside its content; its
  Continue is disabled (`aria-disabled`, with the existing loading text as its description) until they settle, because no
  method field exists yet to report an error on.

### 3.5 Submit and errors from the server

- "Place the order" stays below the sections (and in the sticky phone bar with the total), always reachable, as today. It is
  not moved into the Payment section: on a phone the sticky bar and the total stay visible, and every existing block reason
  (`checkout-blocked-reason`) keeps working.
- The submit's guards are unchanged: the button stays `disabled` for the same blocks as today and the form still swallows a
  submit while the block is `paymentMethod`. A swallowed submit reports the merged Contact/Delivery validation failures and
  opens the first incomplete section before focus; when both are complete it opens Payment. No store call, no request.
- When the submit runs, `useForm`'s required/check step is unchanged. Its failure opens the section of its first failing
  field and `focusAfterFailure` focuses that field (as today, with the section opened first). Navigation and focus share one
  page-order list: contact fields, aggregate `shippingAddress`, delivery fields, then `paymentMethod`; a digital cart omits
  the address and delivery fields. The existing focus fallback to the summary when an element is absent is unchanged.
- A failure from the server opens the section it belongs to, chosen by the first failing field in `fieldOrder` (plus the
  aggregate `shippingAddress` path): contact fields -> Contact; `shippingAddress`, `shippingAddress.*`, `shipping.*` ->
  Delivery; `paymentMethod` (payment unavailable, COD limits, `payment_method_required`) -> Payment. A `shipping_changed`
  failure without a field opens Delivery by its code. Any other failure with no field (`cart_changed`, a price change, stock
  refusals, `too_many_open_orders`, rate limit, a network error) changes no section, and the focus goes to the error summary
  exactly as today.
- **A failure navigates once.** The island remembers which failure object it has already acted on. While the current failure
  is new, the open section is derived from it in the same render (so `focusAfterFailure`, which runs in an effect after that
  render, finds a visible field; a `hidden` field cannot take focus). A later Edit, Continue or header press acknowledges it,
  and the shopper's choice wins even though `useForm` keeps the failure until the next submit.
- **Error summary links.** `FormErrorSummary` (`form-parts.tsx`, shared with the account forms) gets an optional
  `onNavigate(path)` prop. The checkout passes one that opens the section owning the path before the browser follows the
  fragment link and focuses the field; without the prop (account forms) nothing changes.

### 3.6 Keyboard, focus, motion

- Tab order is the page order: the open section's fields, its Continue, then the next headers. Enter and Space on a header
  open it (native button).
- After Continue opens the next section, focus moves to that section's header button (it announces the section and its
  expanded state; the next Tab reaches its first field). After Edit, focus stays on the clicked header.
- Closed sections keep their content mounted with the `hidden` attribute, not unmounted: the pickers keep their lookups and
  chosen values, the payment store keeps its selection, and nothing in a closed section is focusable or read.
- Motion: no height animation. The header chevron rotates with `motion-safe:transition-transform` (the summary toggle's
  pattern); with `prefers-reduced-motion` nothing moves.
- No script: the checkout needs scripts already (cart cookies are `Path=/store`); the server render is the loading state, as
  today.

### 3.7 Phones

- The collapsed order summary above the form and the sticky "Place the order" bar with the total are unchanged.
- Headers are at least 44 px high (`min-h-11`), full width.
- After Continue the opened header is scrolled into view (`scrollIntoView({block: "start"})`, instant under reduced motion),
  respecting the existing scroll padding for the sticky bar.

## 4. Architecture

- Presentational change only. Unchanged: `checkout-store.ts`, `shipping-store.ts`, `payment-methods-store.ts`, `checkout-form.ts`
  rules, `buildCheckoutBody`, the idempotency attempt, the draft format, every API call and request body, the price and total
  confirmations, server-side recalculation, the order placement contract.
- New pure module `apps/storefront/src/lib/checkout-sections.ts` (unit-tested): `checkoutSections(input)` returns the shown
  sections with `complete`, `reachable`, the summary parts and the field paths each owns; `sectionOfFailure(failure, order)`;
  `nextSection(sections, from)`; `initialSection(sections)`. Inputs are the values, cart, shipping state, delivery mode, payment
  state and `signedIn`; it reuses the existing rule functions and adds none.
- New presentational component `apps/storefront/src/components/checkout-section.tsx`: one section (heading button, summary line,
  locked note, content region, Continue). Tokens only (`border-border`, `bg-muted`, `text-muted-foreground`, `text-warning`,
  `rounded-control`, the shared `focusRing`); no new tokens.
- `checkout-page.tsx` keeps the island and view split; the open section is island state passed to the view like `summaryOpen`.
  The file is over the 800-line limit already (HANDOFF section 4 lists the split as a shared follow-up): the order summary aside
  moves unchanged into `components/checkout-summary.tsx` in its own commit, so the section change does not grow the file.
- `FormErrorSummary` (`components/form-parts.tsx`) gains one optional prop, `onNavigate(path)`, called from each error link's
  click before the default fragment navigation; account forms do not pass it and render exactly as today.
- `useForm` is unchanged: it already returns `setFailure`, so Continue reports a section's failure through the same path as the
  submit (same error summary, same focus effect; no second error mechanism). `focusAfterFailure` is unchanged.
- i18n: new keys in `messages/uk/checkout.json` and `messages/en/checkout.json` only (`checkout.section.continue`,
  `checkout.section.edit`, `checkout.section.locked`, `checkout.section.notFilled`, `checkout.section.attention`,
  `checkout.section.contact.summary`, `checkout.section.contact.summaryGuest`, `checkout.section.delivery.summary.*`). The
  section titles reuse `checkout.contact.title`, `checkout.shipping.title`, `checkout.payment.title`. Ukrainian texts are
  written natively, not translated word by word.
- Layout replaceability: the sections are composed in one place (the view), the section component is dumb and token-styled, and
  a client overlay that wants other visuals restyles through tokens and messages overrides as today. No per-client switch is
  added (decision Q2).

## 5. Contracts

No public contract changes:

- API: no endpoint, body or response changes (`docs/contracts/api.md` unchanged).
- Config: `apps/storefront/src/config/checkout.ts` is unchanged and is not in the `check:docs` contract list anyway; no env var.
- Slots: `checkout.code` stays in the order summary under the totals; no slot or mount moves (`docs/contracts/slots.md`
  unchanged).
- Theme tokens: none added or renamed (`docs/contracts/theme-tokens.md` unchanged).
- Message keys are internal; a client's `messages-overrides` can override the new keys like any other.

Docs that do change: `docs/files/storefront.md` (new files), `apps/storefront/README.md` (checkout description), `CHANGELOG.md`
(one user-visible line), `apps/storefront/e2e/README.md` if a helper's contract changes, `docs/HANDOFF.md`.

## 6. Edge cases

| Case | Behaviour |
|---|---|
| Shop with no active shipping method, cart ships | Delivery holds only country + address (3.1) |
| Digital-only cart | No Delivery; Contact, then Payment |
| Shipping options loading | Delivery shows the existing spinner and skeleton; its Continue is disabled until they settle (3.4) |
| Shipping options fail to load | Delivery shows the existing error and Retry; Continue reports the method field; Payment stays locked |
| No orderable method | Delivery shows the existing "none available" warning; Payment stays locked; submit blocked as today |
| Chosen method becomes unavailable or its price changes | Delivery header "Needs your attention"; the existing confirm alert in the summary; the submit opens Delivery if the plan is blocked |
| One payment method | As today: the store selects it automatically unless a fresh choice is required (after a rejection or a lost selection, COD included), when the existing "Choose" button shows; complete once selected |
| No payment method, manual fallback | Payment shows the existing note and is complete |
| No payment method, no fallback | Payment shows the existing warning; it cannot complete; submit blocked with `payment.method.required` as today |
| Payment methods loading or failed | Existing loading and retry states inside Payment |
| COD eligibility changes after a delivery change | The payment store re-reads on the new context (as today); a selection it drops makes Payment incomplete ("Needs your attention") |
| Returning customer | Prefill as today; first incomplete section opens (3.4) |
| Restored draft | Same as above, after the draft is restored |
| Invalid phone | Contact's Continue shows the phone error (same texts) and stays in Contact |
| Server refuses a line / cart changed | No section change; summary opens on phones as today; focus on the error summary |
| Several invalid fields in different sections | The section of the first one opens; each error-summary link opens its own section before the focus moves (3.5) |
| Session read fails (`error`) | Treated as a guest for the initial section; no prefill, as today |
| Double submit, pending | Unchanged: the submit is disabled while pending; Continue and headers are disabled while pending too |
| Locale switch | Full page load, draft restored, 3.4 applies |

## 7. Visual comparison

The checkout page changes on purpose. The PR adds `.visual/exceptions.json` entries for page `checkout` only (the form
selectors whose presence or styles change, and a `screenshot` mask on `page.body` for the checkout frames, since the page
height changes), each with this plan as the reason. Every other page must stay identical: zero undeclared differences.

Coverage loss, stated plainly: the `page.body` mask means the automated comparison does not guard the new checkout layout in
this PR, and the visual fixture only visits the checkout's initial state (`e2e/support/visual/pages.ts`). To compensate,
screenshots of each open section (Contact, Delivery, Payment), an error state and the phone's sticky bar, at 390 and 1280,
light and dark, template and Heisenberg Ice, go to the PR for the owner. Once merged, the new layout is the baseline and
the next PRs are compared against it as usual.

## 8. Tests

- Unit (Vitest): `lib/checkout-sections.spec.ts` for status per mode (complete, loading, incomplete, attention), locked
  sections, next section, initial section, failure-to-section mapping (fields, the aggregate address path, `shipping_changed`
  by code, fieldless failures), summaries. `checkout.spec.tsx` (static render) updated for the markup only: one open section,
  `aria-expanded`/`aria-controls`, accessible names with "Edit", locked header, summaries, closed content `hidden`. Static
  rendering cannot run effects or focus, so focus timing is not claimed there.
- E2E (Playwright) proves focus and timing: reveal-before-focus after a submit with several errors in different sections, each
  error-summary link opening its section, a repeated failure, a payment rejection opening Payment, Edit after a failure (the
  shopper's choice wins), headers and Continue disabled while pending, click and Enter submits separately, delayed
  shipping/session responses with the prefill (initial section), a returning customer starting in Delivery, the whole purchase
  by keyboard through the sections, a digital cart without Delivery.
- E2E helpers (`e2e/support/flows.ts`), with a defined end state: `fillContactDetails` fills Contact and presses Continue (the
  next section is open); `fillCheckoutForm` fills Contact and Delivery with Continue after each (Payment is open); a new
  `openCheckoutSection(page, name)` opens a section by its header. **Every** caller and every spec that drives checkout
  controls directly is audited with `grep`, not only the known ones: besides `shipping-checkout`, `payment-choice`,
  `cash-on-delivery`, `keyboard-checkout`, `mobile-ux` and `double-submit`, at least `ui-polish.e2e.ts` (edits Phone after
  `fillCheckoutForm`: reopen Contact first) and `ux-review-a.e2e.ts` (fills Delivery while names are blank: fill Contact first
  or assert the lock). Draft-restore and invalid-phone assertions keep their meaning.
- Client build: the `client` job for `heisenberg-ice` (apply, build, lint, typecheck, storefront tests and both e2e suites) must
  pass; run locally on an applied tree before the PR.
- Coordination: the manual COD branch's new e2e scenario must use the updated helpers; a note goes to that session.

## 9. Delivery

- One PR, three commits: (1) move the order summary aside into `checkout-summary.tsx` unchanged (visual comparison identical);
  (2) `checkout-sections.ts` with tests; (3) the sections in the view and island, messages, e2e, docs, visual exceptions.
- Roles (owner's working agreement): Codex Developer implements, a separate Codex QA run reviews; the orchestrator runs lint,
  typecheck, format, boundaries, storefront unit tests, `pnpm test:e2e` (storefront), the visual comparison and the applied
  Heisenberg Ice build itself, and reports what was not verified.
- The PR is not merged without the owner.

## 10. Decisions for the owner

Recommended option first. The plan above assumes the recommended ones.

Answered 2026-12-02: (a), (a), (a), under the owner's delegation.

- **Q1. Where is "Place the order"?** (a) Always below the sections and in the phone's sticky bar; a press with an incomplete
  section opens it. (b) Only inside the open Payment section. (c) A fourth "Review" section with the button.
- **Q2. A switch for clients that want the old one-page form?** (a) No switch: the sections are the template's checkout; a
  client restyles through tokens and messages. (b) A `checkoutConfig.layout: "sections" | "single"` setting. (c) Both layouts
  as separate components chosen by the client overlay.
- **Q3. Continue from an earlier section when later ones are already complete?** (a) Open the first incomplete section after
  it, else Payment. (b) Always open the next section in order. (c) Close everything after it and make the shopper re-confirm.

## 11. Refinements after a reference checkout (approved 2026-12-02, UI-only)

The owner pointed at a reference checkout; the orchestrating session approved these refinements under the same UI-only
condition. They copy the pattern, not the reference's look (tokens and `@fluxkit/ui` only). Where they differ from sections
3 and 4, this section wins.

- **Numbered badges.** Each header shows a round badge with the section's number (1 Contact, 2 Delivery, 3 Payment) before a
  large title (`textStyles.sectionTitle`), with a divider (`border-border`) under each header. A closed complete section shows a
  check mark in the badge instead of the number, plus its summary and "Edit". Without a Delivery section the shown sections
  are numbered consecutively (1 Contact, 2 Payment). The badge is decorative (`aria-hidden`); the number and state reach
  screen readers through the button's name and `aria-expanded`/description.
- **Continue names the next step**: "Continue to delivery" / "Continue to payment" (i18n, uk and en), full width, primary, at
  the end of the open section. Its label follows the section that will actually open (3.2, Q3 (a)).
- **Locked sections are quiet**: only the numbered header, muted (`text-muted-foreground`). No visible "Fill in the previous
  section first"; the sentence stays as an `sr-only` element referenced by `aria-describedby`, and `aria-disabled` stays.
- **Sign-in prompt for guests** at the top of the form, above section 1. The checkout already has one (`checkout.signInPrompt`
  "Маєте акаунт?" + `checkout.signIn` "Увійти", a link to `loginHref` that the `@modal` intercepting route opens as the
  existing sign-in modal); it moves from above the grid to the top of the form. No second prompt is built.
- **First and last name side by side** from the `sm` breakpoint (two columns), stacked on phones; email and phone full width.
- Not in this PR (separate decision, touches the layout and slot contracts): a distraction-free checkout header (logo,
  "Checkout", contact, no navigation). Listed as a follow-up.

## 12. Initial-choice timing fix (requested 2026-12-02, UI-only)

- Existing mechanism: `use-checkout-sections.ts` opens Contact before readiness and chooses the initial section once draft,
  session and shipping settle; its interaction guard cancels that choice. Hydration alone does not await this opening.
- Expose a `settled` boolean from the hook through `data-sections-ready="true"` on the form, absent until initialization or
  interaction. Continue settles before navigating; a queued failure acknowledgement preserves newer navigation.
- `e2e/support/flows.ts` waits for this signal before opening a section. Direct field/keyboard scenarios use the same wait;
  delayed-response cases intentionally exercising early interaction retain that path. Static markup covers signal presence.
- No changes to request bodies, totals, pricing, stores, API, configuration or contracts.
- Verification: storefront typecheck, ESLint, unit/fork suites, Prettier and theme tests; the full storefront Playwright suite
  passed after the fix (297 passed, 14 skipped), where the two load-only races had failed before.
