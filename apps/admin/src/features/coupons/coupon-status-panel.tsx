import { Button, ConfirmDialog, LiveRegion, type Translator } from "@fluxkit/ui";
import { useEffect, useRef, useState } from "react";
import type { WriteOutcome } from "../../lib/run-write";
import { useFocusAfterCommit } from "../../lib/use-focus-after-commit";
import { FormErrorSummary, UnknownResultNotice } from "../../areas/catalog-dictionaries/form-parts";
import { useFormSubmit } from "../../areas/catalog-dictionaries/use-form-submit";
import { couponApi, type AdminCoupon } from "./coupon-api";
import { CouponStateBadge, couponStateOf } from "./coupon-display";
import { couponProblemMapper } from "./coupon-save";

const focusClass =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

type StatusNotice = "activated" | "deactivated" | "unknown";

/**
 * Where the coupon stands and its explicit activation (discounts plan 9: a coupon is created inactive; activation and
 * deactivation are a PATCH of `active` with the revision last read). Deactivating asks first. Every button is locked while
 * the form has unsaved changes: the coupon is read again after the action, which would replace the edits. A stale
 * revision is handed to the page (`onRefused`), which shows the conflict and its reload choice. The page learns when an
 * action is being sent (`onBusyChange`) and freezes the form meanwhile (review m2).
 */
export function CouponStatusPanel({
  t,
  coupon,
  canManage,
  unsaved,
  refreshing = false,
  onChanged,
  onRefused,
  onBusyChange,
}: {
  t: Translator;
  coupon: AdminCoupon;
  canManage: boolean;
  unsaved: boolean;
  /** The page is reading the coupon again: its revision is about to change, so nothing is sent meanwhile. */
  refreshing?: boolean;
  /** The action ended (or its answer was lost): read the coupon again. */
  onChanged: () => void;
  onRefused: (outcome: WriteOutcome<AdminCoupon>) => void;
  /** An activation or deactivation started (`true`) or settled (`false`). */
  onBusyChange?: (busy: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<{ kind: StatusNotice; n: number } | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const focusAfterCommit = useFocusAfterCommit();
  const action = useFormSubmit([], couponProblemMapper());
  const state = couponStateOf(coupon);
  const locked = unsaved || refreshing || action.state.busy;
  const busy = action.state.busy;
  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  async function setActive(active: boolean) {
    if (action.pending() || locked) return;
    setNotice(null);
    const outcome = await action.submit(() =>
      couponApi.updateCoupon(coupon.id, { revision: coupon.revision, active }),
    );
    setConfirming(false);
    if (outcome.kind === "ok" || outcome.kind === "unknown") {
      const kind: StatusNotice =
        outcome.kind === "unknown" ? "unknown" : active ? "activated" : "deactivated";
      setNotice((current) => ({ kind, n: (current?.n ?? 0) + 1 }));
      focusAfterCommit(statusRef);
      onChanged();
    } else if (outcome.kind === "problem") onRefused(outcome);
  }

  return (
    <section aria-labelledby="coupon-status-heading" className="flex flex-col gap-4">
      <h2 id="coupon-status-heading" className="text-lg font-semibold text-foreground">
        {t("features.coupons.status.heading")}
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        <CouponStateBadge t={t} state={state} />
        <p className="text-foreground">{t(`features.coupons.status.is.${state}`)}</p>
      </div>
      <div ref={statusRef} tabIndex={-1} className={focusClass}>
        <LiveRegion>
          {notice === null ? null : notice.kind === "unknown" ? (
            <UnknownResultNotice t={t} />
          ) : (
            <p className="rounded-panel border border-success p-3 text-foreground">
              {t(`features.coupons.status.done.${notice.kind}`)}
            </p>
          )}
        </LiveRegion>
      </div>
      <FormErrorSummary t={t} summary={action.state.summary} summaryRef={action.summaryRef} />
      {!canManage ? (
        state === "deleted" ? null : (
          <p className="text-muted-foreground">{t("features.coupons.status.readOnly")}</p>
        )
      ) : state === "deleted" ? null : (
        <>
          {unsaved ? (
            <p className="text-muted-foreground">{t("features.coupons.status.saveFirst")}</p>
          ) : null}
          <div>
            {state === "active" ? (
              <Button variant="danger" disabled={locked} onClick={() => setConfirming(true)}>
                {t("features.coupons.status.deactivate")}
              </Button>
            ) : (
              <Button
                disabled={locked}
                aria-busy={action.state.busy || undefined}
                onClick={() => void setActive(true)}
              >
                {t("features.coupons.status.activate")}
              </Button>
            )}
          </div>
          <ConfirmDialog
            open={confirming}
            tone="danger"
            busy={action.state.busy}
            title={t("features.coupons.status.confirmTitle", { code: coupon.code })}
            description={t("features.coupons.status.confirmBody")}
            confirmLabel={t("features.coupons.status.deactivate")}
            cancelLabel={t("dict.form.cancel")}
            onClose={() => setConfirming(false)}
            onConfirm={() => void setActive(false)}
          />
        </>
      )}
    </section>
  );
}
