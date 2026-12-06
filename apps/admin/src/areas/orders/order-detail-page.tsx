import type {
  AdminCodAttention,
  AdminConfig,
  AdminOrder,
  AdminResult,
  MarkAdminOrderPaidBody,
  ProblemDetails,
  SettleAdminCodOrderBody,
} from "@fluxkit/api-client";
import { Alert, type Translator } from "@fluxkit/ui";
import { useEffect, useRef, useState } from "react";
import { useDiscountSourceLink } from "../../features/discount-sources";
import { useParams } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { exponentOf } from "../../lib/currency-exponent";
import { failureFromError } from "../../lib/failure";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { canRun } from "../../permissions";
import { runWrite, type WriteOutcome } from "../../lib/run-write";
import { createSingleFlight } from "../../lib/single-flight";
import { useAdminEmails } from "../../lib/use-admin-emails";
import { useCrash } from "../../lib/use-crash";
import { useRefreshingResource } from "../../lib/use-refreshing-resource";
import { useUnsavedChangesGuard } from "../../router/unsaved-changes";
import { UnsavedChangesDialog } from "../../router/unsaved-changes-dialog";
import { useSession } from "../../session/session-context";
import { PageHeader, ResourceFallback } from "../../views/status-views";
import { PaymentSection } from "../payments/payment-section";
import {
  EMPTY_CANCEL,
  cancelConsequence,
  isCancelDirty,
  planCancel,
  type CancelValues,
} from "./cancel-form";
import {
  EMPTY_MARK_PAID,
  isMarkPaidDirty,
  markPaidCheckAfterUnknown,
  planMarkPaid,
  showNoCardPaymentNote,
  valuesForRetry,
  type MarkPaidCheck,
  type MarkPaidValues,
} from "./mark-paid-form";
import { CloseCodDialog, DispatchCodDialog, NoteDialog, SettleCodDialog } from "./cod-dialogs";
import {
  EMPTY_CLOSE,
  evidenceRequired,
  grossDiffersFromTotal,
  isCloseDirty,
  isSettleDirty,
  planClosure,
  planNote,
  planSettlement,
  settleDefaults,
  settleValuesForRetry,
  type CloseIssues,
  type CloseValues,
  type SettleIssues,
  type SettleValues,
} from "./cod-forms";
import { CodPanel } from "./cod-panel";
import { codAttentionKey } from "./cod-view";
import {
  canCloseOrderDialog,
  dispatchableCodShipment,
  isCodOrder,
  offeredActions,
  type OrderAction,
} from "./order-actions";
import { OrderDetailView, type HistoryRow } from "./order-detail-view";
import { CancelDialog, FulfilDialog, MarkPaidDialog } from "./order-dialogs";
import {
  StatusLine,
  describeOrderFieldIssue,
  describeOrderProblem,
  fieldIssueFromProblem,
  useOrderConfig,
} from "./order-parts";
import { historyActor, moneyText, wantsAdminEmails } from "./order-view";
import { ShipmentSection } from "./shipment-section";

/** An action whose answer may be lost and is then reported as unknown (the order is read again). */
export type UnknownAction = Exclude<OrderAction, "markPaid"> | "resolveAttention";

/** What the status line says after an action; the order on screen is always the server's (reloaded). */
export type OrderNotice =
  | { kind: "done"; action: OrderAction | "resolveAttention" }
  | { kind: "unknown"; action: UnknownAction }
  | { kind: "unknownPaid"; check: MarkPaidCheck | "unreadable"; reference: string };

export function OrderNoticeView({ t, notice }: { t: Translator; notice: OrderNotice | null }) {
  if (notice === null) return null;
  switch (notice.kind) {
    case "done":
      return <Alert variant="success">{t(`order.notice.done.${notice.action}`)}</Alert>;
    case "unknown":
      return (
        <Alert variant="warning" title={t("order.notice.unknownTitle")}>
          <p>{t(`order.notice.unknown.${notice.action}`)}</p>
        </Alert>
      );
    case "unknownPaid":
      return (
        <Alert variant="warning" title={t("order.notice.unknownTitle")}>
          <p>{t(`order.notice.unknownPaid.${notice.check}`, { reference: notice.reference })}</p>
        </Alert>
      );
  }
}

type DialogState =
  | { kind: "none" }
  | { kind: "markPaid"; values: MarkPaidValues; showIssues: boolean }
  | { kind: "markFulfilled" }
  | { kind: "cancel"; values: CancelValues; showIssues: boolean }
  | { kind: "dispatchCod" }
  | { kind: "settleCod"; values: SettleValues; showIssues: boolean }
  | { kind: "closeCod"; values: CloseValues; showIssues: boolean }
  | { kind: "resolve"; item: AdminCodAttention; note: string; showIssues: boolean };

/**
 * A refusal of a COD payout: a gross below the total was recorded for attention (`partial_payout`), so the mark-paid
 * wording ("nothing was recorded") would be wrong. Everything else as the other order actions.
 */
export function describeCodProblem(status: number, problem: ProblemDetails): MessageDescriptor {
  return problem.code === "rule_violation" && problem.rule === "amount_mismatch"
    ? { key: "order.cod.settle.amountMismatch" }
    : describeOrderProblem(status, problem);
}

interface ActionError {
  descriptor: MessageDescriptor;
  /** A `400` on one field of the body: shown on that field instead of on top. */
  field: string | null;
}

function useDispatchDeadlinePassed(deadline: number | null): boolean {
  const [, setElapsedDeadline] = useState<number | null>(null);
  useEffect(() => {
    if (deadline === null || !Number.isFinite(deadline)) return;
    let timer: number | undefined;
    function check() {
      window.clearTimeout(timer);
      if (deadline === null) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) setElapsedDeadline(deadline);
      else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
    check();
    // Recheck immediately if the browser throttled timers while the tab was hidden.
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [deadline]);
  return deadline !== null && deadline <= Date.now();
}

function OrderDetail({ orderId, config }: { orderId: string; config: AdminConfig }) {
  const { t, locale } = useI18n();
  const session = useSession();
  const crash = useCrash();
  const me = session.state.me;
  const permissions = me?.permissions ?? null;
  const resource = useRefreshingResource(
    (signal) => adminClient.getOrder(orderId, { signal }),
    [orderId],
  );
  // An enabled feature's screen of the discount's definition (extension point, `features/discount-sources.ts`).
  const discountLink = useDiscountSourceLink(resource.data?.discounts[0]);
  const emails = useAdminEmails(wantsAdminEmails(permissions));
  const [flight] = useState(createSingleFlight);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<DialogState>({ kind: "none" });
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [notice, setNotice] = useState<{ value: OrderNotice; n: number } | null>(null);
  // After a lost mark-paid answer: the body that was sent, so the admin may retry with the SAME reference.
  const [lastPaidAttempt, setLastPaidAttempt] = useState<MarkAdminOrderPaidBody | null>(null);
  // Likewise after a lost COD payout answer: the identical payout again answers the settled order.
  const [lastSettleAttempt, setLastSettleAttempt] = useState<SettleAdminCodOrderBody | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const pendingOrder = resource.data;
  const manualDeadline =
    pendingOrder?.codCollection === "manual" && pendingOrder.status === "awaiting_payment"
      ? Date.parse(pendingOrder.expiresAt)
      : null;
  const dispatchDeadlinePassed = useDispatchDeadlinePassed(manualDeadline);

  const dirty =
    (dialog.kind === "markPaid" && isMarkPaidDirty(dialog.values)) ||
    (dialog.kind === "cancel" && isCancelDirty(dialog.values)) ||
    (dialog.kind === "settleCod" &&
      resource.data !== null &&
      isSettleDirty(
        dialog.values,
        settleDefaults(resource.data, exponentOf(config, resource.data.currency)),
      )) ||
    (dialog.kind === "closeCod" && isCloseDirty(dialog.values)) ||
    (dialog.kind === "resolve" && dialog.note !== "");
  const blocker = useUnsavedChangesGuard(dirty);

  useEffect(() => {
    if (notice !== null) statusRef.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (actionError !== null) errorRef.current?.focus();
  }, [actionError]);

  if (resource.fallback !== null || resource.data === null) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={t("page.orderDetail.title")} />
        {resource.fallback === null ? null : (
          <ResourceFallback t={t} state={resource.fallback} onRetry={resource.reload} />
        )}
      </div>
    );
  }
  const order: AdminOrder = resource.data;
  const money = { locale, config };
  const meId = me?.user.id ?? "";
  const exponent = exponentOf(config, order.currency);

  function announce(value: OrderNotice) {
    setNotice((current) => ({ value, n: (current?.n ?? 0) + 1 }));
  }

  function closeDialog() {
    if (!canCloseOrderDialog({ busy, writing: flight.pending() })) return;
    setDialog({ kind: "none" });
    setActionError(null);
  }

  function open(action: OrderAction) {
    setActionError(null);
    if (action === "markPaid") {
      setDialog({
        kind: "markPaid",
        values: lastPaidAttempt === null ? EMPTY_MARK_PAID : valuesForRetry(lastPaidAttempt),
        showIssues: false,
      });
    } else if (action === "cancel") {
      setDialog({ kind: "cancel", values: EMPTY_CANCEL, showIssues: false });
    } else if (action === "settleCod") {
      setDialog({
        kind: "settleCod",
        values:
          lastSettleAttempt === null
            ? settleDefaults(order, exponent)
            : settleValuesForRetry(lastSettleAttempt, exponent),
        showIssues: false,
      });
    } else if (action === "closeCod") {
      setDialog({ kind: "closeCod", values: EMPTY_CLOSE, showIssues: false });
    } else {
      setDialog({ kind: action });
    }
  }

  function openResolve(item: AdminCodAttention) {
    setActionError(null);
    setDialog({ kind: "resolve", item, note: "", showIssues: false });
  }

  /**
   * Sends one write through the single flight (a second submit while one runs sends nothing) and `runWrite` (once, never
   * retried), then reloads the order whatever the answer, so the screen shows the server's state and history.
   */
  async function send<T>(write: () => Promise<AdminResult<T>>): Promise<WriteOutcome<T> | null> {
    const running = flight.run(() => runWrite(write));
    if (running === null) return null;
    setBusy(true);
    try {
      return await running;
    } finally {
      setBusy(false);
    }
  }

  function refused(
    outcome: Extract<WriteOutcome<unknown>, { kind: "problem" }>,
    fields: string[],
    describeRefusal: (
      status: number,
      problem: ProblemDetails,
    ) => MessageDescriptor = describeOrderProblem,
  ) {
    const field = fields.find((name) => fieldIssueFromProblem(outcome.problem, name) !== null);
    if (outcome.status === 400 && field !== undefined) {
      const code = fieldIssueFromProblem(outcome.problem, field) as string;
      setActionError({ descriptor: describeOrderFieldIssue(code), field });
    } else {
      setActionError({
        descriptor: describeRefusal(outcome.status, outcome.problem),
        field: null,
      });
    }
    // The order may have changed meanwhile (another admin, the expiry job): show what the server has now.
    resource.reload();
  }

  async function submitMarkPaid() {
    if (dialog.kind !== "markPaid") return;
    const plan = planMarkPaid(dialog.values, order);
    if (!plan.ok) {
      setDialog({ ...dialog, showIssues: true });
      return;
    }
    const body = plan.body;
    const outcome = await send(() => adminClient.markOrderPaid(order.id, body));
    if (outcome === null || outcome.kind === "aborted") return;
    if (outcome.kind === "ok") {
      setLastPaidAttempt(null);
      setDialog({ kind: "none" });
      setActionError(null);
      announce({ kind: "done", action: "markPaid" });
      resource.reload();
    } else if (outcome.kind === "problem") {
      refused(outcome, ["reference"]);
    } else {
      // No answer: the payment may or may not be recorded. Read the order once to say which, keep the reference for a
      // retry by the admin (idempotent by reference), and reload the screen. Nothing is sent again by the screen.
      setLastPaidAttempt(body);
      setDialog({ kind: "none" });
      setActionError(null);
      let check: MarkPaidCheck | "unreadable" = "unreadable";
      try {
        const read = await adminClient.getOrder(order.id);
        if (read.ok) check = markPaidCheckAfterUnknown(read.data, body.reference);
      } catch (error) {
        try {
          failureFromError(error);
        } catch (bug) {
          crash(bug);
          return;
        }
      }
      if (
        check === "recorded" ||
        check === "paid_with_other_reference" ||
        check === "not_payable"
      ) {
        setLastPaidAttempt(null);
      }
      announce({ kind: "unknownPaid", check, reference: body.reference });
      resource.reload();
    }
  }

  async function submitFulfil() {
    const outcome = await send(() => adminClient.markOrderFulfilled(order.id));
    if (outcome === null || outcome.kind === "aborted") return;
    afterSimpleWrite(outcome, "markFulfilled", []);
  }

  async function submitCancel() {
    if (dialog.kind !== "cancel") return;
    const plan = planCancel(dialog.values);
    if (!plan.ok) {
      setDialog({ ...dialog, showIssues: true });
      return;
    }
    const body = plan.body;
    const outcome = await send(() => adminClient.cancelOrder(order.id, body));
    if (outcome === null || outcome.kind === "aborted") return;
    afterSimpleWrite(outcome, "cancel", ["reason"]);
  }

  async function submitDispatch() {
    const outcome = await send(() => adminClient.markOrderFulfilled(order.id));
    if (outcome === null || outcome.kind === "aborted") return;
    afterSimpleWrite(outcome, "dispatchCod", []);
  }

  async function submitSettle() {
    if (dialog.kind !== "settleCod") return;
    const plan = planSettlement(dialog.values, order, exponent);
    if (!plan.ok) {
      setDialog({ ...dialog, showIssues: true });
      return;
    }
    const body = plan.body;
    const outcome = await send(() => adminClient.settleCodOrder(order.id, body));
    if (outcome === null || outcome.kind === "aborted") return;
    // A lost answer keeps what was sent, so the admin may send the identical payout again (a replay, never a second line).
    setLastSettleAttempt(outcome.kind === "unknown" ? body : null);
    afterSimpleWrite(outcome, "settleCod", ["payoutReference", "gross", "net"], describeCodProblem);
  }

  async function submitClose() {
    if (dialog.kind !== "closeCod") return;
    const plan = planClosure(dialog.values, order);
    if (!plan.ok) {
      setDialog({ ...dialog, showIssues: true });
      return;
    }
    const body = plan.body;
    const outcome = await send(() => adminClient.closeCodOrder(order.id, body));
    if (outcome === null || outcome.kind === "aborted") return;
    afterSimpleWrite(outcome, "closeCod", ["disposition", "reason", "evidenceReference"]);
  }

  async function submitResolve() {
    if (dialog.kind !== "resolve") return;
    const plan = planNote(dialog.note);
    if (!plan.ok) {
      setDialog({ ...dialog, showIssues: true });
      return;
    }
    const body = plan.body;
    const itemId = dialog.item.id;
    const outcome = await send(() => adminClient.resolveCodAttention(order.id, itemId, body));
    if (outcome === null || outcome.kind === "aborted") return;
    afterSimpleWrite(outcome, "resolveAttention", ["note"]);
  }

  function afterSimpleWrite(
    outcome: Exclude<WriteOutcome<AdminOrder>, { kind: "aborted" }>,
    action: UnknownAction,
    fields: string[],
    describeRefusal?: (status: number, problem: ProblemDetails) => MessageDescriptor,
  ) {
    if (outcome.kind === "problem") {
      refused(outcome, fields, describeRefusal);
      return;
    }
    setDialog({ kind: "none" });
    setActionError(null);
    announce(outcome.kind === "ok" ? { kind: "done", action } : { kind: "unknown", action });
    resource.reload();
  }

  const history: HistoryRow[] = order.history.map((entry, index) => ({
    key: String(index),
    at: entry.at,
    from: entry.fromStatus,
    to: entry.toStatus,
    actor: historyActor(entry, meId, emails),
    reason: entry.reason,
  }));

  const markPaidIssues =
    dialog.kind === "markPaid" && dialog.showIssues ? planMarkPaid(dialog.values, order) : null;
  const cancelIssue =
    dialog.kind === "cancel" && dialog.showIssues ? planCancel(dialog.values) : null;
  const topError =
    actionError === null || actionError.field !== null ? null : actionError.descriptor;
  const fieldError = (field: string): MessageDescriptor | null =>
    actionError?.field === field ? actionError.descriptor : null;
  const amountText = moneyText(order.total, money);
  const settleIssues: SettleIssues =
    dialog.kind === "settleCod" && dialog.showIssues
      ? (() => {
          const plan = planSettlement(dialog.values, order, exponent);
          return plan.ok ? {} : plan.issues;
        })()
      : {};
  const closeIssues: CloseIssues =
    dialog.kind === "closeCod" && dialog.showIssues
      ? (() => {
          const plan = planClosure(dialog.values, order);
          return plan.ok ? {} : plan.issues;
        })()
      : {};
  const resolveIssue =
    dialog.kind === "resolve" && dialog.showIssues ? planNote(dialog.note) : null;
  const serverIssues = <Field extends string>(fields: readonly Field[]) =>
    Object.fromEntries(
      fields.flatMap((field) => {
        const descriptor = fieldError(field);
        return descriptor === null ? [] : [[field, descriptor]];
      }),
    ) as Partial<Record<Field, MessageDescriptor>>;
  const cod = isCodOrder(order);

  return (
    <>
      <OrderDetailView
        t={t}
        uiLocale={locale}
        order={order}
        money={money}
        history={history}
        actions={offeredActions(order, permissions)}
        onAction={open}
        busy={busy || resource.refreshing}
        discountLink={discountLink}
        payments={
          <PaymentSection
            key={order.id}
            order={order}
            config={config}
            permissions={permissions}
            meId={meId}
            emails={emails}
            onChanged={resource.reload}
          />
        }
        cashOnDelivery={
          cod ? (
            <CodPanel
              t={t}
              uiLocale={locale}
              order={order}
              dispatchDeadlinePassed={dispatchDeadlinePassed}
              money={money}
              mayResolve={canRun(permissions, "resolveCodAttention")}
              busy={busy || resource.refreshing}
              onResolve={openResolve}
            />
          ) : undefined
        }
        delivery={
          <ShipmentSection
            key={order.id}
            order={order}
            dispatchDeadlinePassed={dispatchDeadlinePassed}
            config={config}
            permissions={permissions}
            meId={meId}
            emails={emails}
            onChanged={resource.reload}
          />
        }
        statusLine={
          <StatusLine innerRef={statusRef}>
            {notice === null ? null : <OrderNoticeView t={t} notice={notice.value} />}
            {resource.refreshing ? (
              <p className="text-muted-foreground">{t("order.detail.reloading")}</p>
            ) : null}
          </StatusLine>
        }
      />
      <MarkPaidDialog
        t={t}
        open={dialog.kind === "markPaid"}
        orderNumber={order.number}
        amountText={amountText}
        currency={order.total.currency}
        values={dialog.kind === "markPaid" ? dialog.values : EMPTY_MARK_PAID}
        onChange={(values) =>
          dialog.kind === "markPaid" ? setDialog({ ...dialog, values }) : undefined
        }
        referenceError={
          fieldError("reference") ??
          (markPaidIssues !== null &&
          !markPaidIssues.ok &&
          markPaidIssues.issues.reference !== undefined
            ? describeOrderFieldIssue(markPaidIssues.issues.reference)
            : null)
        }
        receivedError={
          markPaidIssues !== null &&
          !markPaidIssues.ok &&
          markPaidIssues.issues.received !== undefined
            ? describeOrderFieldIssue(markPaidIssues.issues.received)
            : null
        }
        error={dialog.kind === "markPaid" ? topError : null}
        errorRef={errorRef}
        retrying={lastPaidAttempt !== null}
        noCardPayment={showNoCardPaymentNote(config.onlinePayment, order.payments)}
        busy={busy}
        onSubmit={() => void submitMarkPaid()}
        onClose={closeDialog}
      />
      <FulfilDialog
        t={t}
        open={dialog.kind === "markFulfilled"}
        orderNumber={order.number}
        error={dialog.kind === "markFulfilled" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onConfirm={() => void submitFulfil()}
        onClose={closeDialog}
      />
      <CancelDialog
        t={t}
        open={dialog.kind === "cancel"}
        orderNumber={order.number}
        consequence={cancelConsequence(order.status)}
        values={dialog.kind === "cancel" ? dialog.values : EMPTY_CANCEL}
        onChange={(values) =>
          dialog.kind === "cancel" ? setDialog({ ...dialog, values }) : undefined
        }
        reasonError={
          fieldError("reason") ??
          (cancelIssue !== null && !cancelIssue.ok
            ? describeOrderFieldIssue(cancelIssue.issue)
            : null)
        }
        error={dialog.kind === "cancel" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onSubmit={() => void submitCancel()}
        onClose={closeDialog}
      />
      <DispatchCodDialog
        t={t}
        open={dialog.kind === "dispatchCod"}
        orderNumber={order.number}
        tracking={dispatchableCodShipment(order)?.trackingNumber ?? ""}
        manual={order.codCollection === "manual"}
        amountText={amountText}
        error={dialog.kind === "dispatchCod" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onConfirm={() => void submitDispatch()}
        onClose={closeDialog}
      />
      <SettleCodDialog
        t={t}
        open={dialog.kind === "settleCod"}
        orderNumber={order.number}
        totalText={amountText}
        currency={order.currency}
        values={dialog.kind === "settleCod" ? dialog.values : settleDefaults(order, exponent)}
        onChange={(values) =>
          dialog.kind === "settleCod" ? setDialog({ ...dialog, values }) : undefined
        }
        issues={{ ...serverIssues(["payoutReference", "gross", "net"]), ...settleIssues }}
        grossDiffers={
          dialog.kind === "settleCod" && grossDiffersFromTotal(dialog.values, order, exponent)
        }
        retrying={lastSettleAttempt !== null}
        retryEdited={
          dialog.kind === "settleCod" &&
          lastSettleAttempt !== null &&
          isSettleDirty(dialog.values, settleValuesForRetry(lastSettleAttempt, exponent))
        }
        error={dialog.kind === "settleCod" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onSubmit={() => void submitSettle()}
        onClose={closeDialog}
      />
      <CloseCodDialog
        t={t}
        open={dialog.kind === "closeCod"}
        orderNumber={order.number}
        values={dialog.kind === "closeCod" ? dialog.values : EMPTY_CLOSE}
        onChange={(values) =>
          dialog.kind === "closeCod" ? setDialog({ ...dialog, values }) : undefined
        }
        issues={{ ...serverIssues(["disposition", "reason", "evidenceReference"]), ...closeIssues }}
        evidenceRequired={
          dialog.kind === "closeCod" && evidenceRequired(dialog.values.disposition, order)
        }
        error={dialog.kind === "closeCod" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onSubmit={() => void submitClose()}
        onClose={closeDialog}
      />
      <NoteDialog
        t={t}
        open={dialog.kind === "resolve"}
        id="order-cod-resolve"
        title={t("order.cod.resolve.title", { number: order.number })}
        description={
          dialog.kind === "resolve"
            ? t(`order.cod.attention.code.${codAttentionKey(dialog.item.code)}`)
            : ""
        }
        label={t("order.cod.resolve.note")}
        submitLabel={t("order.cod.resolve.submit")}
        value={dialog.kind === "resolve" ? dialog.note : ""}
        onChange={(note) =>
          dialog.kind === "resolve" ? setDialog({ ...dialog, note }) : undefined
        }
        issue={
          fieldError("note") ??
          (resolveIssue !== null && !resolveIssue.ok ? resolveIssue.issue : null)
        }
        error={dialog.kind === "resolve" ? topError : null}
        errorRef={errorRef}
        busy={busy}
        onSubmit={() => void submitResolve()}
        onClose={closeDialog}
      />
      <UnsavedChangesDialog blocker={blocker} />
    </>
  );
}

/** `/orders/:id`: the order detail with its actions. */
export function OrderDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const config = useOrderConfig();
  if (id === undefined || id === "") throw new Error("The order route has no id.");
  if (config.status !== "ready") {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={t("page.orderDetail.title")} />
        <ResourceFallback t={t} state={config} onRetry={config.reload} />
      </div>
    );
  }
  return <OrderDetail key={id} orderId={id} config={config.data} />;
}
