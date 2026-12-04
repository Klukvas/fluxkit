# Contract: domain events and order ports

Status: draft (introduced in plan step 5c of `docs/plans/2026-10-17-cart-and-orders.md`, ADR 0018 and 0021; the `OrderReadPort` was added in step 6; the `shipment.*` events are written since shipping plan step 8; the `payment.*` events since payments plan step 5). Covered by SemVer (AGENTS.md section 17); no release has been made yet. Everything exported from `@fluxkit/core` named here is contract; anything not listed is internal.

Plugins (payment, shipping, email, features) reach the order domain only through this contract and never import `apps/api`. Core never imports a plugin.

## Events

Written to the outbox table `domain_event` in the SAME transaction as the change they report (an event exists if and only if the change committed), dispatched at least once by the scheduler (`docs/api/jobs.md`).

| Type | Written when | Written by today | Payload (stored) |
|---|---|---|---|
| `order.placed` | the checkout commits | `POST /store/checkout` | `{orderId, orderNumber, status: "awaiting_payment"}` |
| `order.paid` | `awaiting_payment -> paid` | `OrdersService.markPaid` | `{orderId, orderNumber, status: "paid"}` |
| `order.cancelled` | any cancel | the order cancels | `{orderId, orderNumber, status: "cancelled"}` |
| `order.expired` | `awaiting_payment -> expired` | `OrdersService.expireOne` (the scheduler) | `{orderId, orderNumber, status: "expired"}` |
| `order.fulfilled` | `paid -> fulfilled` | `OrdersService.markFulfilled` | `{orderId, orderNumber, status: "fulfilled"}` |
| `order.cod_dispatched` | `awaiting_payment -> fulfilled_unpaid`: a cash-on-delivery order is dispatched (ADR 0063 §2) | `POST /admin/orders/{id}/mark-fulfilled` on a COD order (`OrdersService.markFulfilled`), once per dispatch | `{orderId, orderNumber, status: "fulfilled_unpaid"}` |
| `order.cod_settled` | `fulfilled_unpaid -> fulfilled`: the carrier's payout of a COD order is confirmed (operation `cod_settlement`) | `POST /admin/orders/{id}/cod-settlement` (`CodSettlementService`), once; a replay writes none | `{orderId, orderNumber, status: "fulfilled"}` |
| `customer.registered` | a customer registers | NOT written yet: the name is reserved in core and no code emits it | not defined yet (ids only, like the others) |
| `shipment.created` | the carrier accepted a waybill (`pending` or `unknown` -> `created`) | `POST /admin/orders/{id}/shipments` and `.../reconcile` (`ShipmentChanges`, ADR 0029 decision 12) | `{shipmentId, orderId, orderNumber, status: "created"}` (aggregate = the shipment id). For a cash-on-delivery order it means "label prepared", not "on the way": the parcel is on its way once `order.cod_dispatched` is emitted |
| `shipment.status_changed` | any other shipment status change: `unknown` and `failed` after a create or reconcile, and every tracked status (`in_transit`, `arrived`, `delivered`, `returning`, `returned`); entering `pending` emits nothing | the create and reconcile routes, `POST .../refresh` (actor admin) and job 8 `track-shipments` (actor system) | `{shipmentId, orderId, orderNumber, status}`. On a COD shipment a `returned` the carrier reported without `returning` first is preceded by an implied `returning` event in the same transaction (`docs/api/shipping.md`) |
| `shipment.cancelled` | a waybill is cancelled (`created` -> `cancelled`): by the admin route, or reported by tracking | `POST .../shipments/{shipmentId}/cancel`, job 8 | `{shipmentId, orderId, orderNumber, status: "cancelled"}` |
| `payment.status_changed` | a payment attempt changes status (ADR 0032 decision 18): every transition after its creation as `creating` (to `awaiting_customer`, `processing`, `succeeded`, `failed`, `expired`, `invalidated`, `create_unknown`) | `PaymentChanges` (payments plan step 5): the create flow, verified webhook and polled facts, job 11, the order cancels, the manual mark paid and the expiry job | `{paymentId, orderId, orderNumber, status}` (aggregate = the payment id) |
| `payment.refund_status_changed` | a refund changes status after its creation as `requested` (`processing`, `succeeded`, `failed`, `unknown`) | `PaymentChanges`: job 11's sends and status reads (and, from plan step 8, the admin refund route) | `{refundId, paymentId, orderId, orderNumber, status}` (aggregate = the refund id) |
| `discount.redeemed` | a checkout with a positive discount benefit commits (its `order_discount` snapshot; discounts plan 9, PR 2 stage A3) | `POST /store/checkout` (`CheckoutDiscounts` through `DiscountEvents`) | `{orderId, discountSnapshotId, discountId, source}` (aggregate = the order id; `discountId` = the definition in its feature, `order_discount.source_id`; `source` = the feature's code, `order_discount.source`, e.g. `coupons`, added in discounts PR 2, additive) |
| `discount.released` | an UNPAID order with a discount snapshot is cancelled or expires (`awaiting_payment -> cancelled` or `expired`, owner answer 1A): its use no longer counts. Never for a paid cancellation or a refund | `OrdersService.transition` (every cancel, `expireOne`) through `DiscountEvents` | `{orderId, discountSnapshotId, discountId, source}` (aggregate = the order id; `source` as above) |

Event names are dotted lower case (`^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`, also a CHECK of the table). Payloads carry ids and the order number only, never personal data (built field by field by `buildOrderEventPayload`): a handler reads what it needs through a port. A cash-on-delivery order never emits `order.paid` or `order.fulfilled`: it emits `order.cod_dispatched` and `order.cod_settled` instead, so a handler of `order.paid` never mistakes a dispatch for a payment (ADR 0063 §2); its placement, cancellation and expiry keep `order.placed`, `order.cancelled` and `order.expired`. Core exports `ORDER_EVENT_TYPES`, `CUSTOMER_EVENT_TYPES`, `orderEventTypeFor(status)` (the event of the status entered; `fulfilled_unpaid` gives `order.cod_dispatched`), `orderEventTypeForTransition(from, to, method)` (the event of a transition, `from` `null` for the creation and `method` the stored `payment_method`: `fulfilled_unpaid -> fulfilled` gives `order.cod_settled`; it throws a `RangeError` for an unknown status, a creation into anything but `awaiting_payment`, `fulfilled_unpaid` on an order that is not COD and `paid` on a COD order), `buildOrderEventPayload`, `DOMAIN_EVENT_TYPE_PATTERN`, for discounts `DISCOUNT_EVENT_TYPES` and `buildDiscountEventPayload` (ids only: never a code, an amount or contact data; a discount event is never written by a replay, and no event enforces a use limit: the host counts the snapshots), and for shipments `SHIPMENT_EVENT_TYPES`, `shipmentEventTypeFor(status)` and `buildShipmentEventPayload` (never a tracking number, phone or name).

## Writing a handler

A handler is a Nest provider of a plugin that implements `DomainEventHandler` and is marked with the metadata key. The API finds it at startup (ADR 0018, 0021); there is nothing to register and no flag.

```ts
import { Injectable, SetMetadata } from "@nestjs/common";
import {
  DOMAIN_EVENT_HANDLER_METADATA,
  domainEventHandlerMetadata,
  type DomainEventEnvelope,
  type DomainEventHandler,
} from "@fluxkit/core";

@Injectable()
@SetMetadata(DOMAIN_EVENT_HANDLER_METADATA, domainEventHandlerMetadata(["order.paid"]))
export class SendReceipt implements DomainEventHandler {
  async handle(event: DomainEventEnvelope): Promise<void> {
    // idempotent by event.id; throw to have the event retried
  }
}
```

| Item | Contract |
|---|---|
| Metadata key | `DOMAIN_EVENT_HANDLER_METADATA` = `"fluxkit:domain-event-handler"` |
| Metadata value | `{eventTypes: string[]}`, built with `domainEventHandlerMetadata(types)` (checks the names, removes duplicates, throws `RangeError` for an empty list or a malformed name) |
| Handler | `handle(event: DomainEventEnvelope): Promise<void>` on a STATIC provider (a request-scoped provider is refused). A marked provider without `handle`, with an invalid event type or not static stops the startup |
| Envelope | `{id, type, aggregateId, payload, occurredAt: Date, previousFailures}`: `id` is the event id (the idempotency key), `payload` the stored payload, `occurredAt` the time the outbox row was inserted, which is the START of the transaction that wrote it (`DEFAULT now()`), so it can precede the commit by the length of that transaction, `previousFailures` the number of earlier attempts (0 on the first; an attempt that died without finishing counts) |
| Types | An event is delivered only to handlers that declared its exact type |

Delivery rules a handler can rely on, and must respect:
- **At least once.** The same event can arrive again (after a failure, after a crash of the dispatcher, after a retry of another handler of the same event): be idempotent by `event.id`. Two dispatchers never run the same event at the same time, and no transaction is open while a handler runs.
- **Success is returning, failure is throwing.** An event is marked dispatched only when EVERY handler of its type succeeded (no handler at all counts as success). When one throws, the others are still called for that attempt, and the retry calls ALL handlers of the event again.
- **Retry with backoff.** After n attempts that did not finish (a failure, or a dispatcher that died) the event is picked again at `created_at + (2^n - 1) minutes` (1, 3, 7, 15, ... minutes after the event was written). After 10 attempts it stays undispatched and is no longer picked until an operator resets `attempts`; a failed 10th attempt is logged as an error.
- **Bound your own I/O.** A handler that has not answered after 30 seconds counts as failed (`HandlerTimeout`); it may still finish later.
- **No ordering guarantee** between events beyond "oldest due first"; do not rely on `order.paid` arriving after `order.placed` has been handled.
- **Only a code is stored** when a handler fails (the error class and its cause's code), never the message. Do not put personal data in an error class name.
- The outbox row is deleted 7 days after it was dispatched.

## Ports

| Port | Token | Status |
|---|---|---|
| `OrderPaymentsPort` | `ORDER_PAYMENTS_PORT` = `"fluxkit:order-payments-port"` (implemented by `OrdersService`; inject with `@Inject(ORDER_PAYMENTS_PORT)`) | exists |
| `OrderReadPort` | `ORDER_READ_PORT` = `"fluxkit:order-read-port"` (implemented by `AdminOrderViewService`; inject with `@Inject(ORDER_READ_PORT)`) | exists |

`OrderPaymentsPort.markPaid(orderId, {amount, providerReference, source}): Promise<MarkPaidOutcome>`: the only way a plugin marks an order paid. Idempotent (the same reference on a paid order answers `{ok: true, alreadyPaid: true}`; a different reference is `payment_reference_conflict`); the amount must equal the order total in the order currency (`amount_mismatch`); an expired or cancelled order is `order_not_payable` and nothing changes, and so is every cash-on-delivery order in any status (ADR 0063 §2; decided under the order lock before the amount and the reference; the admin mark-paid route reports it as rule `cod_not_payable`): a verified online success bound to a COD order keeps its fact and is refunded as a late payment; also `order_not_found`, `invalid_transition`. Types: `MarkPaidRequest`, `MarkPaidOutcome`, `MarkPaidRefusal`.

`OrderReadPort.getOrder(orderId): Promise<AdminOrderView | undefined>`: how a plugin reads an order (a payment plugin before it asks the provider for a payment, an email plugin when an event arrives with only an id and a number). Reads only; `undefined` for an unknown id and for text that is not an id (it never throws for those). The view is the one `GET /admin/orders/{id}` returns minus the staff-only cash-on-delivery members (one builder serves both, tested in every status): contact and addresses (personal data: the plugin handles them under the shop's privacy rules; since migration 0009 the four `contact` fields are `null` and `contactErasedAt` is set once the contact was erased (ADR 0033 decision 5): a plugin must not mail or ship such an order), the item snapshot with every locale, totals, adjustments, the shipping snapshot (`shipping`, additive in shipping plan step 6: method code and link, kind, provider, the title in every locale, amount, payer, the informational carrier estimate and a pickup point's public data; `null` for an order without a method), the status journal with the acting admin id, each line's reservations as `{status, quantity}`, and the carrier waybills (`shipments`, additive in shipping plan step 8: id, normalized status, provider and service, tracking number, the raw carrier status code and time, our order number as sent to the carrier, declared value, the carrier's informational cost, payer, parcel weight and size, creator, timestamps, the next poll time and the shipment's status journal with its actors; never a name, a phone or carrier text; oldest first; empty without a waybill), and the online payment attempts (`payments`, additive in payments plan step 8: id, provider and its invoice id, status, amount, final, refunded and refundable amounts, provider status and time, failure code, order outcome, attention flag and code, card system and last 4 only, creator, invoice end, timestamps, next reconcile check, refunds and the payment journal; never the page URL, a key or provider text; oldest first; empty without an attempt), and the discount members (additive in discounts PR 2: item `discountAmount` and `paidLineTotal`, shipping `discountAmount` and `shippingPayableTotal`, `discounts` (zero or one snapshot: source, definition id, revision, code, type, merchandise, shipping and total savings) and `merchandiseDiscountTotal` / `shippingDiscountTotal`; all `null` (and `discounts` empty) for a legacy order with a discount but no snapshot; read from core tables, so present with the discount feature off or deleted; `docs/api/orders.md`, "Discounts of an order"). It never contains the guest access token or its hash, the idempotency key, the request fingerprint, reservation ids, locations or stock figures. Its `status` is core's `OrderStatus`, which gained `fulfilled_unpaid` (ADR 0063 §2: a cash-on-delivery order dispatched, its payout not confirmed yet; not terminal); a plugin that switches over the status must handle it. The optional COD members (ADR 0063 §9, additive): `codShipmentId`, `codClosureDisposition` and `codPayout` (`{payoutReference, gross, net, createdAt}`); the API always sets them. The closure evidence (operator free text) and the COD attention items are staff work: only the admin HTTP view has them (`codClosureEvidence`, `codAttention`), never this port (step 3 review). Types: `AdminOrderView`, `AdminOrderItemView`, `AdminOrderAdjustmentView`, `AdminOrderShippingView`, `OrderPickupPointView`, `AdminOrderShipmentView`, `AdminOrderShipmentHistoryEntry`, `AdminOrderPaymentView`, `AdminOrderPaymentRefundView`, `AdminOrderPaymentHistoryEntry`, `AdminOrderDiscountView`, `AdminOrderDiscountType`, `AdminOrderHistoryEntry`, `AdminOrderReservationView`, `AdminOrderMoney`, `AdminOrderTexts`, `AdminOrderCodPayoutView`; each is read-only. Changes to an order go through `OrderPaymentsPort` (payment). No port changes the fulfilment: the owner keeps fulfilment manual (ADR 0029 decision 10), so shipping plan step 8 added NO `OrderFulfilmentPort`; tracking updates only the shipment, and an admin marks the order fulfilled by hand.

For an order, `isGuest` records guest placement even after attachment or erasure. `customerId` is the current owner, and `customerAttachedAt` is an ISO timestamp or `null` if never attached (ADR 0070).

A payment plugin registers its own routes, verifies the provider's signature and calls this port; an email plugin handles `order.placed`, `order.paid`, `order.cancelled` and, for "your parcel is on the way", `shipment.created` and `shipment.status_changed` (reading the tracking number through `OrderReadPort`). Carrier plugins are not event handlers: they implement `ShippingProviderPort` (internal, ADR 0029 decision 9). The core handler `OrderMailHandler` (`apps/api/src/email/handlers/`, email plan step 8) already does this for the order and shipment mails: it handles `order.placed`, `order.paid`, `order.cancelled`, `order.expired`, `shipment.created` and, explicitly for cash on delivery (ADR 0063 step 5), `order.cod_dispatched` and `order.cod_settled` (mails `order.cod_dispatched`, `order.cod_settled`), only enqueues an outbox row (`docs/contracts/email-templates.md`) and is idempotent by the event id. Removing any of them leaves orders working: an order stays `awaiting_payment` until an admin marks it paid or it expires.

## Changing this contract

Adding an event type, an optional payload field, an envelope field or a field of the order view is a minor change. Removing or renaming any of them, changing the stored payload of an existing event, the metadata key, a token, the delivery rules above, or removing or retyping a field of the order view is breaking (major version, migration guide in `docs/migrations/`, `CHANGELOG.md` entry).

### `order.payment_method_changed` (PR1, additive)

Existing transactional `domain_event` outbox, aggregate ID = order ID, payload `{orderId, orderNumber, fromMethod: string|null, toMethod: string}`. Codes follow the bounded payment-method syntax; no contact data, credential, provider response or translated label. Inserted atomically with an actual online intent change, including legacy explicit provider selection during payment creation. A CAS no-op, stale request or attempt-key replay emits none. It is not an order-status journal entry and does not renew TTL/reservations.
