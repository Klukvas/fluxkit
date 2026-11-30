import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  buildPaymentLines,
  decideNewPaymentAttempt,
  paymentStatusAfterCreate,
  PROVIDER_PAYMENT_ID_PATTERN,
  PAYMENT_PROVIDER_TIMEOUT_MS,
  type IntegrationTransportGate,
  type PaymentCreated,
  type PaymentLine,
  type PaymentProviderPort,
  type PaymentProviderResult,
  type OrderStatus,
  type PaymentStatus,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../auth/clock.js";
import { retryOnDeadlock } from "../common/deadlock-retry.js";
import { LOCALE_CONFIG, type LocaleConfig } from "../common/locale.js";
import { isUniqueViolation } from "../common/postgres-errors.js";
import { withTransaction, type Transaction } from "../common/transaction.js";
import { DRIZZLE, type Database } from "../database/database.module.js";
import { OrdersRepository, type OrderRow } from "../orders/orders.repository.js";
import { PaymentMethodsService } from "./payment-methods.service.js";
import {
  PaymentAttemptSafety,
  referenceCreateKey,
  referenceResultKey,
  referenceUnsentKey,
} from "./attempts/payment-attempt-safety.js";
import { PaymentChanges, paymentStatusOf } from "./attempts/payment-changes.js";
import {
  PaymentsRepository,
  type PaymentEventRow,
  type PaymentRow,
} from "./attempts/payments.repository.js";
import { moneyOf } from "./payment-facts.service.js";
import { isRecognisedReferenceStatus } from "./payment-observation-policy.js";
import { paymentDescription, snapshotText } from "./payment-messages.js";
import { callPaymentProvider, describePaymentCall } from "./payment-provider-call.js";
import { PAYMENT_TIMINGS, PAYMENTS_CONFIG, type PaymentsConfig } from "./payments-config.js";
import { IntegrationUnavailableError } from "../integrations/installed-integrations.js";
import { type ActivePaymentProvider, PaymentProviders } from "./registry/payment-providers.js";

/** The shopper's view of an attempt the create flow answers (no provider id, no amount from the client). */
export interface CreatedPaymentView {
  readonly paymentId: string;
  readonly status: PaymentStatus;
  /** The provider's page while the attempt waits for the shopper; `null` otherwise. */
  readonly redirectUrl: string | null;
  readonly expiresAt: Date;
}

export type CreatePaymentRefusal =
  | "order_not_payable"
  | "payment_in_progress"
  | "payment_window_too_short"
  | "payment_not_available";

export type CreatePaymentResult =
  /** `201` (or `200` for a replay of the same `Idempotency-Key`): the shopper goes to `redirectUrl`. */
  | { readonly kind: "created"; readonly replay: boolean; readonly payment: CreatedPaymentView }
  /** `409 rule_violation` with the rule. */
  | { readonly kind: "refused"; readonly rule: CreatePaymentRefusal }
  /** `404`: no such order (ownership is checked by the route before this is called). */
  | { readonly kind: "not_found" }
  /** `409 idempotency_key_reused`: the key already made an attempt of this order with another provider. */
  | { readonly kind: "idempotency_key_reused" }
  /**
   * `503 payment_provider_unavailable`: the provider refused or did not answer. `failed`: the shopper may try again at
   * once; `create_unknown`: never retried, blocks a new attempt until job 11 closes it (ADR 0032 open question 1, kept).
   */
  | {
      readonly kind: "provider_unavailable";
      readonly payment: CreatedPaymentView;
      readonly retryAfterSeconds: number | null;
    };

export interface CreatePaymentInput {
  readonly orderId: string;
  /** The route's `Idempotency-Key` (a UUID). */
  readonly idempotencyKey: string;
  readonly createdBy: "customer" | "guest";
  /** The storefront locale of the return page; one of `LOCALES`, else the order's. */
  readonly locale?: string | null;
  /** A provider code; optional while one provider is enabled. */
  readonly providerCode?: string | null;
}

const MAX_PAGE_URL_LENGTH = 2048;

function viewOf(row: PaymentRow): CreatedPaymentView {
  return {
    paymentId: row.id,
    status: paymentStatusOf(row.status),
    redirectUrl: row.redirectUrl,
    expiresAt: row.expiresAt,
  };
}

/** A provider's page URL may reach a browser only as `https`, visible ASCII, at most 2048 characters (decision 14). */
function isSafePageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_PAGE_URL_LENGTH || !/^[!-~]+$/.test(value)) {
    return false;
  }
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The create flow of a payment attempt (ADR 0032 decision 6): the service method the store routes of plan step 8 call
 * after their ownership check. Never takes an amount from the client: the attempt's amount is the order total read
 * under the order lock.
 * 1. One short transaction (order row lock, then the order's attempts): replay by `Idempotency-Key`; core
 *    `decideNewPaymentAttempt` with durable non-collection evidence for every closed attempt. An existing invoice
 *    is continued, never replaced. Resolve stored intent (or guarded legacy provider selection) and insert `creating`. Commit.
 * 2. `createPayment` with NO transaction open and the API's timeout; return and webhook URLs from
 *    `STOREFRONT_PUBLIC_URL` only (never a request's `Host`); the basket from core `buildPaymentLines`.
 * 3. One short transaction: core `paymentStatusAfterCreate` -> `awaiting_customer`, `failed` or `create_unknown`.
 *    A lost answer is never retried (Monobank has no create idempotency, M5).
 */
@Injectable()
export class PaymentCreateService {
  private readonly logger = new Logger("Payments");

  constructor(
    @Inject(DRIZZLE) private readonly database: Database,
    @Inject(PaymentsRepository) private readonly payments: PaymentsRepository,
    @Inject(PaymentChanges) private readonly changes: PaymentChanges,
    @Inject(OrdersRepository) private readonly orders: OrdersRepository,
    @Inject(PaymentProviders) private readonly registry: PaymentProviders,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
    @Inject(LOCALE_CONFIG) private readonly locales: LocaleConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PaymentMethodsService) private readonly methods: PaymentMethodsService,
    @Inject(PaymentAttemptSafety) private readonly safety: PaymentAttemptSafety,
  ) {}

  async createPaymentForOrder(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const now = this.clock.now();
    const opened = await this.open(input, now);
    if (opened.kind !== "opened") {
      return opened;
    }
    const { row, request, provider: chosen } = opened;
    const reference = chosen.capabilities.referenceLookup === true;
    const fence = reference
      ? {
          dispatch: this.createGate(row),
          marginMs: Math.max(PAYMENT_PROVIDER_TIMEOUT_MS, this.config.providerTimeoutMs),
        }
      : undefined;
    const call = await callPaymentProvider<PaymentCreated>(
      (signal) =>
        fence === undefined
          ? chosen.createPayment(request, signal)
          : chosen.createPayment(request, signal, fence),
      this.config.providerTimeoutMs,
      reference
        ? (result) => {
            void this.recordReference(row, result).catch(() => {
              this.logger.error(`Payment ${row.id}: late_create_persistence_failed`);
            });
          }
        : undefined,
    );
    if (!call.result.ok) {
      this.logger.warn(
        `Payment ${row.id}: createPayment ${describePaymentCall(call)} (provider ${row.providerCode})`,
      );
    }
    const recorded = reference
      ? await this.recordReference(row, call.result)
      : await this.record(row.id, call.result);
    const view = viewOf(recorded);
    if (recorded.status !== "failed" && recorded.status !== "create_unknown") {
      return { kind: "created", replay: false, payment: view };
    }
    const retryAfterSeconds =
      !call.result.ok && call.result.retryAfterSeconds !== undefined
        ? call.result.retryAfterSeconds
        : null;
    return { kind: "provider_unavailable", payment: view, retryAfterSeconds };
  }

  /** Step 1. Answers the new `creating` row and the provider request, or the final answer of a replay or refusal. */
  private async open(
    input: CreatePaymentInput,
    now: Date,
  ): Promise<
    | Exclude<CreatePaymentResult, { kind: "provider_unavailable" }>
    | {
        kind: "opened";
        row: PaymentRow;
        provider: PaymentProviderPort;
        request: Parameters<PaymentProviderPort["createPayment"]>[0];
      }
  > {
    try {
      return await retryOnDeadlock(
        () =>
          withTransaction(this.database, async (tx) => {
            const order = await this.orders.lockById(tx, input.orderId);
            if (order === undefined) {
              return { kind: "not_found" as const };
            }
            const replayed = await this.payments.findByIdempotencyKey(
              tx,
              order.id,
              input.idempotencyKey,
            );
            if (replayed !== undefined) {
              return this.replayOf(replayed, input);
            }
            const attempts = await this.payments.lockAttemptsOfOrder(tx, order.id);
            const decision = decideNewPaymentAttempt({
              orderStatus: order.status as OrderStatus,
              orderTotal: order.totalAmount,
              attempts: await this.safety.summaries(tx, attempts),
              providerAvailable: true,
              now,
              orderExpiresAt: order.expiresAt,
            });
            if (!decision.ok) {
              return { kind: "refused" as const, rule: decision.rule };
            }
            const selection = await this.chooseProvider(
              input.providerCode ?? order.paymentMethod,
              order.currency,
              tx,
            );
            const provider = selection?.port;
            if (provider === undefined || order.paymentMethod === "cod")
              return { kind: "refused" as const, rule: "payment_not_available" as const };
            const versionId = await this.registry.admit(tx, provider.code);
            if (versionId !== selection?.versionId) throw new IntegrationUnavailableError();
            if (input.providerCode != null && input.providerCode !== order.paymentMethod) {
              const previous = order.paymentMethod;
              await this.orders.updatePaymentMethod(tx, order.id, provider.code);
              await this.orders.insertEvent(tx, {
                type: "order.payment_method_changed",
                aggregateId: order.id,
                payload: {
                  orderId: order.id,
                  orderNumber: order.number,
                  fromMethod: previous,
                  toMethod: provider.code,
                },
              });
            }
            const attemptId = randomUUID();
            const row = await this.changes.create(
              tx,
              {
                id: attemptId,
                ...(provider.capabilities.referenceLookup === true
                  ? { providerPaymentId: attemptId }
                  : {}),
                orderId: order.id,
                providerCode: provider.code,
                integrationCredentialVersionId: versionId,
                amount: order.totalAmount,
                currency: order.currency,
                expiresAt: decision.expiresAt,
                // A create that is never recorded (the process died) is closed by job 11 after this.
                nextCheckAt: new Date(now.getTime() + PAYMENT_TIMINGS.createRecoveryMs),
                checkAttempts: 0,
                idempotencyKey: input.idempotencyKey,
                createdBy: input.createdBy,
                createdAt: now,
                updatedAt: now,
              },
              { source: "create" },
            );
            if (provider.capabilities.referenceLookup === true)
              await this.changes.note(tx, row.id, {
                source: "system",
                dedupeKey: referenceCreateKey(row.id),
              });
            const request = await this.providerRequest(tx, order, row, input, provider);
            return { kind: "opened" as const, row, provider, request };
          }),
        (message) => this.logger.warn(message),
      );
    } catch (error) {
      if (error instanceof IntegrationUnavailableError)
        return { kind: "refused", rule: "payment_not_available" };
      // The order lock serializes creates, so these are a second guard: the one-live-attempt index and the key.
      if (isUniqueViolation(error, "payment_order_id_live_key")) {
        return { kind: "refused", rule: "payment_in_progress" };
      }
      if (isUniqueViolation(error, "payment_order_id_idempotency_key_key")) {
        const replayed = await this.payments.findByIdempotencyKey(
          this.database,
          input.orderId,
          input.idempotencyKey,
        );
        if (replayed !== undefined) {
          return this.replayOf(replayed, input);
        }
      }
      throw error;
    }
  }

  /**
   * The same `Idempotency-Key` again: the same attempt as it is now (never a second provider call). A key that names
   * another provider than the attempt it made is a different request.
   */
  private replayOf(
    replayed: PaymentRow,
    input: CreatePaymentInput,
  ): Extract<CreatePaymentResult, { kind: "created" | "idempotency_key_reused" }> {
    if (
      input.providerCode !== undefined &&
      input.providerCode !== null &&
      input.providerCode !== replayed.providerCode
    ) {
      return { kind: "idempotency_key_reused" };
    }
    return { kind: "created", replay: true, payment: viewOf(replayed) };
  }

  private async providerRequest(
    tx: Transaction,
    order: OrderRow,
    row: PaymentRow,
    input: CreatePaymentInput,
    provider: PaymentProviderPort,
  ): Promise<Parameters<PaymentProviderPort["createPayment"]>[0]> {
    const locale =
      input.locale !== undefined &&
      input.locale !== null &&
      this.locales.locales.includes(input.locale)
        ? input.locale
        : order.locale;
    const base = (this.config.storefrontPublicUrl ?? "").replace(/\/+$/, "");
    const amount = moneyOf(row.amount, row.currency);
    const returnUrl = `${base}/${encodeURIComponent(locale)}/payment/return?payment=${row.id}`;
    const webhookUrl = `${base}/webhooks/payments/${encodeURIComponent(provider.code)}`;
    const handoffUrl = provider.capabilities.formHandoff
      ? `${base}/${encodeURIComponent(locale)}/payment/handoff?payment=${row.id}`
      : undefined;
    return {
      paymentId: row.id,
      orderNumber: order.number,
      amount,
      description: paymentDescription(order.number, [locale, order.locale]),
      lines: await this.basket(tx, order, amount, [locale, order.locale]),
      returnUrl,
      webhookUrl,
      expiresAt: row.expiresAt,
      ...(handoffUrl === undefined ? {} : { handoffUrl }),
    };
  }

  /** The order snapshot lines plus the shipping line; none when they do not add up to the amount (core decides). */
  private async basket(
    tx: Transaction,
    order: OrderRow,
    amount: ReturnType<typeof moneyOf>,
    locales: readonly string[],
  ): Promise<readonly PaymentLine[]> {
    const lines = await this.payments.basketLines(tx, order.id);
    const shipping = await this.payments.basketShipping(tx, order.id);
    const decided = buildPaymentLines({
      amount,
      lines: lines.map((line) => {
        const product = snapshotText(line.productTitle, locales) ?? line.sku;
        const variant = snapshotText(line.variantTitle, locales);
        return {
          title: variant === null ? product : `${product} (${variant})`,
          quantity: line.quantity,
          unitPrice: moneyOf(line.unitAmount, line.currency),
          lineTotal: moneyOf(line.lineTotal, line.currency),
          sku: line.sku,
        };
      }),
      shipping:
        shipping === undefined
          ? null
          : {
              title: snapshotText(shipping.title, locales) ?? shipping.methodCode,
              amount: moneyOf(shipping.amount, shipping.currency),
              code: shipping.methodCode,
            },
    });
    return decided.ok ? decided.lines : [];
  }

  /** The complete authority gate replaces the managed client's default gate, holding no locks across HTTP completion. */
  private createGate(captured: PaymentRow): IntegrationTransportGate {
    let used = false;
    return {
      start: async (signal, begin) => {
        const pending = await withTransaction(this.database, async (tx) => {
          const order = await this.orders.lockById(tx, captured.orderId);
          const current = await this.payments.lockById(tx, captured.id);
          if (
            current === undefined ||
            order?.status !== "awaiting_payment" ||
            current.status !== "creating" ||
            !this.sameCreateBinding(current, captured)
          )
            throw new Error("reference_create_closed");
          await this.registry.assertFactAuthority(
            tx,
            current,
            captured.integrationCredentialVersionId,
          );
          // No await after this check: begin serializes/signs/starts the transport synchronously under these locks.
          if (used || signal.aborted || this.clock.now().getTime() >= current.expiresAt.getTime())
            throw new Error("reference_create_closed");
          used = true;
          const started = begin();
          void started.completion.catch(() => undefined);
          return started;
        });
        return pending.completion;
      },
    };
  }

  private sameCreateBinding(current: PaymentRow, captured: PaymentRow): boolean {
    return (
      current.providerCode === captured.providerCode &&
      current.providerPaymentId === captured.id &&
      current.integrationCredentialVersionId === captured.integrationCredentialVersionId &&
      current.expiresAt.getTime() === captured.expiresAt.getTime() &&
      current.amount === captured.amount &&
      current.currency === captured.currency &&
      current.orderId === captured.orderId
    );
  }

  /**
   * Records a reference provider's create answer, on time or late (ADR 0062 §3), under order -> attempt locks and only
   * for the captured binding. A URL is accepted only while the attempt is unresolved, payable and unsuperseded; a
   * provably local refusal closes it; everything else leaves it unresolved (`creating` becomes `create_unknown`) and
   * journals the completion, which invalidates an older closure proof.
   */
  private async recordReference(
    captured: PaymentRow,
    result: PaymentProviderResult<PaymentCreated>,
  ): Promise<PaymentRow> {
    const checked = this.checkCreated(result);
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          const order = await this.orders.lockById(tx, captured.orderId);
          const row = await this.payments.lockById(tx, captured.id);
          if (row === undefined) {
            throw new Error("A reference attempt disappeared before its create was recorded");
          }
          if (!this.sameCreateBinding(row, captured)) return row;
          const now = this.clock.now();
          if (checked.ok && checked.value.providerPaymentId !== captured.id) {
            // A different ID never replaces the prebound one: it is an uncertain, malformed answer.
            const flagged = await this.changes.raiseAttention(tx, row, "fact_not_bound", now);
            return this.keepReferenceUnresolved(tx, flagged, checked, now);
          }
          if (checked.ok) {
            if (row.status === "awaiting_customer" && row.redirectUrl === checked.value.redirectUrl)
              return row;
            if (await this.acceptsReferenceUrl(tx, order?.status, row, now))
              return this.recoverReferenceUrl(tx, row, checked.value.redirectUrl, now);
          } else if (checked.reason === "not_sent" && (await this.closesUnsentReference(tx, row))) {
            return this.closeUnsentReference(tx, row, checked.providerCodes, now);
          }
          return this.keepReferenceUnresolved(tx, row, checked, now);
        }),
      (message) => this.logger.warn(message),
    );
  }

  /** Only an unresolved, payable, unexpired attempt without a URL or a stronger observation regains a URL. */
  private async acceptsReferenceUrl(
    tx: Transaction,
    orderStatus: string | undefined,
    row: PaymentRow,
    now: Date,
  ): Promise<boolean> {
    return (
      (row.status === "creating" || row.status === "create_unknown") &&
      orderStatus === "awaiting_payment" &&
      now.getTime() < row.expiresAt.getTime() &&
      row.redirectUrl === null &&
      !(await this.payments.listEvents(tx, row.id)).some(blocksReferenceUrl)
    );
  }

  private async recoverReferenceUrl(
    tx: Transaction,
    row: PaymentRow,
    redirectUrl: string,
    now: Date,
  ): Promise<PaymentRow> {
    const moved = await this.changes.transition(tx, row, "awaiting_customer", "system", {
      now,
      // The only caller of the guarded create_unknown -> awaiting_customer recovery (ADR 0062 §6).
      context: { referenceCreateRecovery: true },
      columns: { redirectUrl, nextCheckAt: row.expiresAt, checkAttempts: 0 },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Recovering a reference create URL was refused: ${moved.reason}`);
    return moved.row;
  }

  /** A local refusal proves nothing was sent, unless the reference was already observed remotely. */
  private async closesUnsentReference(tx: Transaction, row: PaymentRow): Promise<boolean> {
    return (
      (row.status === "creating" || row.status === "create_unknown") &&
      !(await this.payments.listEvents(tx, row.id)).some(isRemoteObservation)
    );
  }

  /** The separate durable create-failure proof: prebinding must not hide that nothing was sent (ADR 0062 §3). */
  private async closeUnsentReference(
    tx: Transaction,
    row: PaymentRow,
    providerCodes: readonly string[],
    now: Date,
  ): Promise<PaymentRow> {
    const moved = await this.changes.transition(tx, row, "failed", "system", {
      now,
      columns: {
        failureCode: providerCodes[0] ?? "not_sent",
        redirectUrl: null,
        nextCheckAt: null,
        checkAttempts: 0,
      },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Closing an unsent reference create was refused: ${moved.reason}`);
    await this.changes.note(tx, row.id, {
      source: "system",
      dedupeKey: referenceUnsentKey(row.id),
    });
    return moved.row;
  }

  /** An unusable answer: a still-`creating` attempt becomes `create_unknown`, any other only journals the completion. */
  private async keepReferenceUnresolved(
    tx: Transaction,
    row: PaymentRow,
    checked: PaymentProviderResult<PaymentCreated>,
    now: Date,
  ): Promise<PaymentRow> {
    if (row.status !== "creating") return this.noteReferenceCompletion(tx, row, checked, now);
    // An accepted but unusable answer proves an invoice exists; absence can never close this attempt afterwards.
    if (checked.ok) await this.noteReferenceResult(tx, row.id, checked);
    const moved = await this.changes.transition(tx, row, "create_unknown", "system", {
      now,
      columns: { redirectUrl: null, nextCheckAt: row.expiresAt, checkAttempts: 0 },
      entry: { source: "create" },
    });
    if (!moved.ok)
      throw new Error(`Recording a reference create answer was refused: ${moved.reason}`);
    return moved.row;
  }

  /** Even an unusable late completion is existence/uncertainty evidence and invalidates an older closure generation. */
  private async noteReferenceCompletion(
    tx: Transaction,
    row: PaymentRow,
    checked: PaymentProviderResult<PaymentCreated>,
    now: Date,
  ): Promise<PaymentRow> {
    const inserted = await this.noteReferenceResult(tx, row.id, checked);
    if (!inserted || row.status === "succeeded" || row.status === "processing") return row;
    const updated = await this.changes.update(tx, row, { nextCheckAt: now, checkAttempts: 0 }, now);
    if (
      ["failed", "expired", "invalidated"].includes(row.status) ||
      now.getTime() >= row.expiresAt.getTime()
    ) {
      return this.changes.raiseAttention(tx, updated, "unexpected_provider_status", now);
    }
    return updated;
  }

  /** One bounded, replay-safe journal note per distinct create answer; never the URL or provider text itself. */
  private noteReferenceResult(
    tx: Transaction,
    paymentId: string,
    checked: PaymentProviderResult<PaymentCreated>,
  ): Promise<boolean> {
    const digest = createHash("sha256").update(JSON.stringify(checked)).digest("hex");
    return this.changes.note(tx, paymentId, {
      source: "create",
      dedupeKey: referenceResultKey(paymentId, checked.ok, digest),
    });
  }

  /** Step 3: records the provider's answer on a still-`creating` attempt. */
  private async record(
    paymentId: string,
    result: PaymentProviderResult<PaymentCreated>,
  ): Promise<PaymentRow> {
    const now = this.clock.now();
    const checked = this.checkCreated(result);
    return retryOnDeadlock(
      () =>
        withTransaction(this.database, async (tx) => {
          const row = await this.payments.lockById(tx, paymentId);
          if (row === undefined) {
            throw new Error("A payment attempt disappeared before its create was recorded");
          }
          if (row.status !== "creating") {
            return this.recordLate(tx, row, checked, now);
          }
          const decision = paymentStatusAfterCreate(checked);
          const columns =
            decision.status === "awaiting_customer" && checked.ok
              ? {
                  providerPaymentId: checked.value.providerPaymentId,
                  redirectUrl: checked.value.redirectUrl,
                  nextCheckAt: row.expiresAt,
                  checkAttempts: 0,
                }
              : decision.status === "failed"
                ? { failureCode: decision.failureCode, nextCheckAt: null, checkAttempts: 0 }
                : { nextCheckAt: row.expiresAt, checkAttempts: 0 };
          const changed = await this.changes.transition(tx, row, decision.status, "system", {
            now,
            columns,
            entry: { source: "create" },
          });
          if (!changed.ok) {
            throw new Error(`Recording a create answer was refused: ${changed.reason}`);
          }
          return changed.row;
        }),
      (message) => this.logger.warn(message),
    );
  }

  /**
   * A fact (a webhook found the attempt by our reference) or job 11 got there first. An answered create still teaches
   * us the provider id when the attempt has none yet, so job 11 can read it; nothing else changes.
   */
  private async recordLate(
    tx: Transaction,
    row: PaymentRow,
    checked: PaymentProviderResult<PaymentCreated>,
    now: Date,
  ): Promise<PaymentRow> {
    if (!checked.ok || row.providerPaymentId !== null || row.status !== "create_unknown") {
      return row;
    }
    return this.changes.record(tx, row, {
      now,
      applied: true,
      columns: {
        providerPaymentId: checked.value.providerPaymentId,
        nextCheckAt: now,
        checkAttempts: 0,
      },
      entry: { source: "create" },
    });
  }

  /** An `ok` answer whose id or page URL is unusable is a malformed answer: `unavailable`, so `create_unknown`. */
  private checkCreated(
    result: PaymentProviderResult<PaymentCreated>,
  ): PaymentProviderResult<PaymentCreated> {
    if (!result.ok) {
      return result;
    }
    const { providerPaymentId, redirectUrl } = result.value;
    if (
      typeof providerPaymentId !== "string" ||
      !PROVIDER_PAYMENT_ID_PATTERN.test(providerPaymentId) ||
      !isSafePageUrl(redirectUrl)
    ) {
      return { ok: false, reason: "unavailable", providerCodes: [] };
    }
    return result;
  }

  private async chooseProvider(
    code: string | null,
    currency: string,
    tx: Transaction,
  ): Promise<ActivePaymentProvider | undefined> {
    const { providers } = await this.methods.effective(currency, tx, true);
    if (code !== null) return providers.find((provider) => provider.code === code);
    return providers.length === 1 ? providers[0] : undefined;
  }
}

function isRemoteObservation(event: PaymentEventRow): boolean {
  return event.source === "poll" || event.source === "webhook";
}

/** Diagnostic-only unknown observations do not supersede the original create result; any recognised one does. */
function blocksReferenceUrl(event: PaymentEventRow): boolean {
  return (
    isRemoteObservation(event) &&
    (event.applied || isRecognisedReferenceStatus(event.providerStatus))
  );
}
