import { Alert, Button } from "@fluxkit/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { useI18n } from "../../i18n/i18n-context";
import { exponentOf } from "../../lib/currency-exponent";
import { browserTimeZone } from "../../lib/date-range";
import { jsonEqual } from "../../lib/diff-for-patch";
import {
  describeFailure,
  describeProblem,
  type MessageDescriptor,
} from "../../lib/problem-messages";
import { runWrite, type WriteOutcome } from "../../lib/run-write";
import { useRefreshingResource } from "../../lib/use-refreshing-resource";
import { useUnsavedChangesGuard } from "../../router/unsaved-changes";
import { UnsavedChangesDialog } from "../../router/unsaved-changes-dialog";
import { standaloneLinkClass } from "../../views/links";
import { ResourceFallback } from "../../views/status-views";
import { ConfigGate, useAdminConfig } from "../../areas/catalog-dictionaries/config-gate";
import {
  BackLink,
  CreateUnknown,
  DangerZone,
  DeletedPanel,
  FocusedPanel,
  NoticeBar,
} from "../../areas/catalog-dictionaries/dictionary-frame";
import { ConfirmDelete } from "../../areas/catalog-dictionaries/form-dialog";
import { useEditorState } from "../../areas/catalog-dictionaries/use-editor-state";
import { useFormSubmit } from "../../areas/catalog-dictionaries/use-form-submit";
import { couponApi, type AdminCoupon } from "./coupon-api";
import { CouponFrame } from "./coupon-display";
import { couponFormFrozen } from "./coupon-editor-lock";
import {
  couponCreateBody,
  couponFormFrom,
  couponPatchBody,
  emptyCouponForm,
  parseCouponForm,
  type CouponFormContext,
  type CouponFormValues,
} from "./coupon-form";
import { CouponFormView, firstInvalidCouponField } from "./coupon-form-view";
import { COUPON_PATHS, couponHref } from "./coupon-paths";
import { useCouponPermissions } from "./coupon-permissions";
import { IDLE_SAVE, couponFieldNames, couponProblemMapper, saveStateAfter } from "./coupon-save";
import { CouponStatusPanel } from "./coupon-status-panel";
import { CouponUses } from "./coupon-usage";

/** The zone, the currencies and their exponents of the screens below `ConfigGate`. */
function useCouponContext() {
  const config = useAdminConfig();
  const [timeZone] = useState(browserTimeZone);
  const context: CouponFormContext = {
    timeZone,
    exponentOf: (currency) => exponentOf(config, currency),
  };
  return {
    context,
    shopCurrency: config.shopCurrency,
    currencies: config.supportedCurrencies.map((entry) => entry.code),
  };
}

/** "Suggest a code": one random free code from the API (not reserved), one request at a time. */
function useCodeSuggestion(onCode: (code: string) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const flying = useRef(false);
  async function suggest() {
    if (flying.current) return;
    flying.current = true;
    setBusy(true);
    setError(null);
    try {
      const outcome = await runWrite(() => couponApi.suggestCouponCode());
      if (outcome.kind === "ok") onCode(outcome.data.code);
      else if (outcome.kind === "problem")
        setError(describeProblem(outcome.status, outcome.problem));
      else if (outcome.kind === "unknown") setError(describeFailure(outcome.failure));
    } finally {
      flying.current = false;
      setBusy(false);
    }
  }
  return { busy, error, onSuggest: () => void suggest() };
}

function CouponCreate() {
  const { t } = useI18n();
  const { canManage } = useCouponPermissions();
  const { context, shopCurrency, currencies } = useCouponContext();
  const [initial, setInitial] = useState(emptyCouponForm);
  const [values, setValues] = useState<CouponFormValues>(initial);
  const [created, setCreated] = useState<AdminCoupon | null>(null);
  const [unknown, setUnknown] = useState(false);
  const form = useFormSubmit(couponFieldNames(values.currencies.length), couponProblemMapper());
  const suggest = useCodeSuggestion((code) => setValues((current) => ({ ...current, code })));
  const dirty = !jsonEqual(initial, values);
  const blocker = useUnsavedChangesGuard(dirty && created === null && !form.state.busy);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form.state.busy || !canManage) return;
    const parsed = parseCouponForm(values, context);
    if (!parsed.ok) {
      form.showIssues(parsed.issues, firstInvalidCouponField);
      return;
    }
    const outcome = await form.submit(() =>
      couponApi.createCoupon(couponCreateBody(values, parsed.terms)),
    );
    if (outcome.kind === "ok") setCreated(outcome.data);
    else if (outcome.kind === "unknown") setUnknown(true);
  }

  function again() {
    const fresh = emptyCouponForm();
    setInitial(fresh);
    setValues(fresh);
    setCreated(null);
    setUnknown(false);
  }

  return (
    <CouponFrame title={t("features.coupons.page.new.title")}>
      {created !== null ? (
        <FocusedPanel title={t("features.coupons.created", { code: created.code })}>
          <p className="flex flex-wrap gap-4">
            <Link to={couponHref(created.id)} className={standaloneLinkClass}>
              {t("features.coupons.openCreated")}
            </Link>
            <Button variant="secondary" onClick={again}>
              {t("dict.form.createAnother")}
            </Button>
            <Link to={COUPON_PATHS.list} className={standaloneLinkClass}>
              {t("features.coupons.backToList")}
            </Link>
          </p>
        </FocusedPanel>
      ) : (
        <>
          <BackLink to={COUPON_PATHS.list} label={t("features.coupons.backToList")} />
          <p className="text-muted-foreground">{t("features.coupons.form.createdInactive")}</p>
          {unknown ? <CreateUnknown t={t} listTo={COUPON_PATHS.list} /> : null}
          <CouponFormView
            t={t}
            mode="create"
            values={values}
            onChange={setValues}
            issues={form.state.fieldErrors}
            summary={form.state.summary}
            summaryRef={form.summaryRef}
            busy={form.state.busy}
            canWrite={canManage}
            timeZone={context.timeZone}
            now={Date.now()}
            shopCurrency={shopCurrency}
            currencies={currencies}
            removedTargets={new Set()}
            onSubmit={(event) => void submit(event)}
            cancelTo={COUPON_PATHS.list}
            suggest={suggest}
          />
        </>
      )}
      <UnsavedChangesDialog blocker={blocker} />
    </CouponFrame>
  );
}

/** `/features/coupons/new`: a new coupon, always created inactive. */
export function CouponNewPage() {
  return (
    <ConfigGate>
      <CouponCreate />
    </ConfigGate>
  );
}

/**
 * The edit form of one stored revision (keyed by it: a new revision, after a save or the chosen reload, starts from the
 * stored values; a refused save keeps the input). A stale revision shows the conflict with its reload choice. It is
 * frozen while anything runs that ends with the coupon read again (`couponFormFrozen`).
 */
function CouponEditForm({
  coupon,
  canWrite,
  conflict,
  onOutcome,
  onReload,
  onSaved,
  onDirty,
  refreshing,
  statusAction,
}: {
  coupon: AdminCoupon;
  canWrite: boolean;
  /** The coupon is being read again: this form is about to be replaced by one of the new revision. */
  refreshing: boolean;
  /** An activation or deactivation is being sent: the coupon is read again when it ends. */
  statusAction: boolean;
  conflict: boolean;
  onOutcome: (outcome: WriteOutcome<AdminCoupon>) => void;
  onReload: () => void;
  onSaved: (kind: "saved" | "noChanges" | "unknown") => void;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useI18n();
  const { context, shopCurrency, currencies } = useCouponContext();
  const [initial] = useState(() => couponFormFrom(coupon, context));
  const [values, setValues] = useState(initial);
  const form = useFormSubmit(couponFieldNames(values.currencies.length), couponProblemMapper());
  const dirty = !jsonEqual(initial, values);
  const blocker = useUnsavedChangesGuard(dirty && !form.state.busy);
  const frozen = couponFormFrozen({ refreshing, statusAction, saving: form.state.busy });
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const removed = new Set(
    coupon.targets.filter((target) => target.removed).map((target) => target.id),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (frozen || !canWrite) return;
    const parsed = parseCouponForm(values, context);
    if (!parsed.ok) {
      form.showIssues(parsed.issues, firstInvalidCouponField);
      return;
    }
    const body = couponPatchBody(initial, values, context, coupon.revision);
    if (Object.keys(body).length === 1) {
      onSaved("noChanges");
      return;
    }
    const outcome = await form.submit(() => couponApi.updateCoupon(coupon.id, body));
    onOutcome(outcome);
    if (outcome.kind === "ok") onSaved("saved");
    else if (outcome.kind === "unknown") onSaved("unknown");
  }

  return (
    <>
      <CouponFormView
        t={t}
        mode="edit"
        values={values}
        onChange={setValues}
        issues={form.state.fieldErrors}
        summary={form.state.summary}
        summaryRef={form.summaryRef}
        busy={form.state.busy}
        canWrite={canWrite}
        timeZone={context.timeZone}
        now={Date.now()}
        shopCurrency={shopCurrency}
        currencies={currencies}
        removedTargets={removed}
        onSubmit={(event) => void submit(event)}
        cancelTo={COUPON_PATHS.list}
        frozen={frozen}
        notice={
          conflict ? (
            <Alert variant="warning" title={t("features.coupons.conflict.title")}>
              <p>{t("features.coupons.conflict.body")}</p>
              <div className="mt-3">
                <Button variant="secondary" onClick={onReload}>
                  {t("features.coupons.conflict.reload")}
                </Button>
              </div>
            </Alert>
          ) : null
        }
      />
      <UnsavedChangesDialog blocker={blocker} />
    </>
  );
}

function CouponEditor({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const config = useAdminConfig();
  const { canManage } = useCouponPermissions();
  const resource = useRefreshingResource((signal) => couponApi.getCoupon(id, { signal }), [id]);
  const editor = useEditorState(resource.reload);
  const [save, setSave] = useState(IDLE_SAVE);
  const [dirty, setDirty] = useState(false);
  const [statusAction, setStatusAction] = useState(false);
  const coupon = resource.data;

  if (editor.deleted) {
    return (
      <CouponFrame title={t("features.coupons.page.detail.title")}>
        <DeletedPanel t={t} title={t("features.coupons.deletedOne")} listTo={COUPON_PATHS.list} />
      </CouponFrame>
    );
  }

  const deleted = coupon !== null && (coupon.deleted || save.deleted);
  const canWrite = canManage && !deleted;
  const onOutcome = (outcome: WriteOutcome<AdminCoupon>) =>
    setSave((current) => saveStateAfter(current, outcome));
  const reloadChoice = () => {
    setSave((current) => saveStateAfter(current, "reloaded"));
    resource.reload();
  };

  return (
    <CouponFrame title={coupon === null ? t("features.coupons.page.detail.title") : coupon.code}>
      <BackLink to={COUPON_PATHS.list} label={t("features.coupons.backToList")} />
      <NoticeBar t={t} notice={editor.notice} innerRef={editor.noticeRef} />
      {resource.fallback !== null ? (
        <ResourceFallback t={t} state={resource.fallback} onRetry={resource.reload} />
      ) : coupon === null ? null : (
        <div className="flex flex-col gap-10" aria-busy={resource.refreshing || undefined}>
          {deleted ? (
            <Alert variant="info" title={t("features.coupons.deleted.title")}>
              {t("features.coupons.deleted.body")}
            </Alert>
          ) : null}
          <CouponStatusPanel
            t={t}
            coupon={coupon}
            canManage={canWrite}
            unsaved={dirty}
            refreshing={resource.refreshing}
            onChanged={resource.reload}
            onRefused={onOutcome}
            onBusyChange={setStatusAction}
          />
          {save.conflict && !dirty ? (
            <Alert variant="warning" title={t("features.coupons.conflict.title")}>
              <p>{t("features.coupons.conflict.bodyClean")}</p>
              <div className="mt-3">
                <Button variant="secondary" onClick={reloadChoice}>
                  {t("features.coupons.conflict.reloadClean")}
                </Button>
              </div>
            </Alert>
          ) : null}
          <section aria-labelledby="coupon-terms-heading" className="flex flex-col gap-4">
            <h2 id="coupon-terms-heading" className="text-lg font-semibold text-foreground">
              {t("features.coupons.form.heading")}
            </h2>
            <CouponEditForm
              key={`${coupon.id}:${String(coupon.revision)}:${String(deleted)}`}
              coupon={coupon}
              canWrite={canWrite}
              conflict={save.conflict && dirty}
              onOutcome={onOutcome}
              onReload={reloadChoice}
              onSaved={editor.changed}
              onDirty={setDirty}
              refreshing={resource.refreshing}
              statusAction={statusAction}
            />
          </section>
          <CouponUses
            t={t}
            uiLocale={locale}
            couponId={coupon.id}
            exponentOf={(currency) => exponentOf(config, currency)}
          />
          <DangerZone
            t={t}
            canWrite={canWrite}
            id="coupon-danger"
            info={t("features.coupons.delete.info")}
            buttonLabel={t("features.coupons.delete.button")}
            onDelete={() => editor.setConfirmingDelete(true)}
          />
          {editor.confirmingDelete ? (
            <ConfirmDelete
              t={t}
              canWrite={canWrite}
              open
              onClose={() => editor.setConfirmingDelete(false)}
              remove={() => couponApi.deleteCoupon(coupon.id)}
              onDeleted={() => {
                editor.setConfirmingDelete(false);
                editor.setDeleted(true);
              }}
              onUnknown={() => {
                editor.setConfirmingDelete(false);
                editor.changed("unknown");
              }}
              title={t("features.coupons.delete.title", { code: coupon.code })}
              description={t("features.coupons.delete.body")}
              hint={t("features.coupons.delete.hint")}
              confirmLabel={t("features.coupons.delete.confirm")}
            />
          ) : null}
        </div>
      )}
    </CouponFrame>
  );
}

/** `/features/coupons/:id`: edit, activate, deactivate or delete one coupon; its uses. */
export function CouponDetailPage() {
  const { id } = useParams();
  if (id === undefined) throw new Error("The coupon route has no id parameter.");
  return (
    <ConfigGate>
      <CouponEditor key={id} id={id} />
    </ConfigGate>
  );
}
