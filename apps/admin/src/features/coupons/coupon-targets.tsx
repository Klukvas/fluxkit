import type { AdminResult } from "@fluxkit/api-client";
import { Button, StatusBadge, type Translator } from "@fluxkit/ui";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n/i18n-context";
import { adminClient } from "../../lib/api";
import { failureFromError } from "../../lib/failure";
import { loadByIds } from "../../lib/load-by-ids";
import type { MessageDescriptor } from "../../lib/problem-messages";
import { useCrash } from "../../lib/use-crash";
import { useContentLocales } from "../../areas/catalog-dictionaries/config-gate";
import { describe } from "../../areas/catalog-dictionaries/form-parts";
import type { CouponScope } from "./coupon-api";
import { MAX_COUPON_TARGETS } from "./coupon-rules";
import {
  CategoryTargetPicker,
  ProductTargetPicker,
  categoryLabel,
  productLabel,
  type TargetPick,
} from "./coupon-target-pickers";

/*
 * The targets of a category, product or variant coupon (discounts plan 7: at most 100; a category covers its descendants).
 * A target the catalog no longer has is shown as "target removed": it matches nothing, never widens the scope, and stays
 * until the admin takes it out. Names come from the catalog (categories and products, six reads at a time) or from this
 * session's picks; a stored variant whose product is not known here is labelled "Variant <id>" with a note that its name
 * is not available (the API answers ids only, and reading a variant needs its product).
 */

/** The id of the targets section: a refusal at `targets` focuses it. */
export const TARGETS_ID = "coupon-targets";

/** Names of the target ids: categories and products read once each; variants only from picks. */
function useTargetLabels(
  scope: CouponScope,
  ids: readonly string[],
  picked: ReadonlyMap<string, string>,
) {
  const { locale } = useI18n();
  const content = useContentLocales();
  const crash = useCrash();
  const [loaded, setLoaded] = useState<ReadonlyMap<string, string>>(() => new Map());
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const missing =
    scope === "category" || scope === "product"
      ? ids.filter((id) => !picked.has(id) && !loaded.has(id))
      : [];
  const key = `${scope}:${missing.join(",")}`;
  useEffect(() => {
    if (missing.length === 0) return undefined;
    const controller = new AbortController();
    const read = (id: string): Promise<AdminResult<string>> =>
      scope === "category"
        ? adminClient
            .getCategory(id, { signal: controller.signal })
            .then((result) =>
              result.ok
                ? { ...result, data: categoryLabel(result.data, locale, content.defaultLocale) }
                : result,
            )
        : adminClient
            .getProduct(id, { signal: controller.signal })
            .then((result) =>
              result.ok
                ? { ...result, data: productLabel(result.data, locale, content.defaultLocale) }
                : result,
            );
    loadByIds(missing, read).then(
      (found) => {
        if (!controller.signal.aborted) setLoaded(new Map([...loadedRef.current, ...found]));
      },
      (error: unknown) => {
        // A lost answer only costs the names (the ids stay); a bug goes to the boundary.
        try {
          failureFromError(error);
        } catch (bug) {
          crash(bug);
        }
      },
    );
    return () => controller.abort();
    // `key` stands for `missing` and `scope`.
  }, [key, crash, locale, content.defaultLocale]);
  return (id: string): string | null => picked.get(id) ?? loaded.get(id) ?? null;
}

/** The chosen targets with their names; a removed one is marked "Target removed" (text, never colour alone). */
export function ChosenTargets({
  t,
  scope,
  targets,
  removed,
  labelOf,
  canWrite,
  onRemove,
}: {
  t: Translator;
  scope: Exclude<CouponScope, "order">;
  targets: readonly string[];
  removed: ReadonlySet<string>;
  /** A name to show, or `null` (the id is shown; a variant's as "Variant <id>"). */
  labelOf: (id: string) => string | null;
  canWrite: boolean;
  onRemove: (id: string) => void;
}) {
  const unnamedVariants = scope === "variant" && targets.some((id) => labelOf(id) === null);
  const nameOf = (id: string): string =>
    labelOf(id) ?? (scope === "variant" ? t("features.coupons.targets.variantById", { id }) : id);
  return (
    <>
      {targets.length === 0 ? (
        <p className="text-muted-foreground">{t("features.coupons.targets.none")}</p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={t("features.coupons.targets.chosenList")}>
          {targets.map((id) => {
            const name = nameOf(id);
            const gone = removed.has(id);
            return (
              <li key={id} className="flex flex-wrap items-center gap-3">
                <span className="break-all">{name}</span>
                {gone ? (
                  <StatusBadge tone="warning" label={t("features.coupons.targets.removed")} />
                ) : null}
                {canWrite ? (
                  <Button
                    variant="secondary"
                    aria-label={t("features.coupons.targets.removeLabel", { name })}
                    onClick={() => onRemove(id)}
                  >
                    {t("features.coupons.targets.remove")}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {unnamedVariants ? (
        <p className="text-sm text-muted-foreground">
          {t("features.coupons.targets.variantByIdNote")}
        </p>
      ) : null}
      {[...removed].some((id) => targets.includes(id)) ? (
        <p className="text-sm text-muted-foreground">{t("features.coupons.targets.removedNote")}</p>
      ) : null}
    </>
  );
}

export function CouponTargetsSection({
  t,
  scope,
  targets,
  removed,
  canWrite,
  error,
  onChange,
}: {
  t: Translator;
  scope: Exclude<CouponScope, "order">;
  targets: readonly string[];
  /** Stored targets the catalog no longer has. */
  removed: ReadonlySet<string>;
  canWrite: boolean;
  error: MessageDescriptor | undefined;
  onChange: (targets: readonly string[]) => void;
}) {
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(() => new Map());
  const labelOf = useTargetLabels(scope, targets, picked);
  const full = targets.length >= MAX_COUPON_TARGETS;
  const add = (pick: TargetPick) => {
    if (targets.includes(pick.id) || full) return;
    setPicked(new Map([...picked, [pick.id, pick.label]]));
    onChange([...targets, pick.id]);
  };
  const errorId = `${TARGETS_ID}-error`;
  return (
    <section
      id={TARGETS_ID}
      tabIndex={-1}
      aria-labelledby={`${TARGETS_ID}-heading`}
      aria-describedby={error === undefined ? undefined : errorId}
      className="flex flex-col gap-3"
    >
      <h3 id={`${TARGETS_ID}-heading`} className="text-base font-semibold">
        {t(`features.coupons.targets.heading.${scope}`)}
      </h3>
      <p className="text-sm text-muted-foreground">
        {t(`features.coupons.targets.hint.${scope}`, { max: MAX_COUPON_TARGETS })}
      </p>
      {error === undefined ? null : (
        <p id={errorId} className="text-danger">
          {describe(t, error)}
        </p>
      )}
      <ChosenTargets
        t={t}
        scope={scope}
        targets={targets}
        removed={removed}
        labelOf={labelOf}
        canWrite={canWrite}
        onRemove={(id) => onChange(targets.filter((target) => target !== id))}
      />
      {canWrite ? (
        <div className="flex flex-col gap-3 rounded-panel border border-border p-4">
          <h4 className="font-semibold">{t("features.coupons.targets.pick")}</h4>
          {full ? (
            <p className="text-muted-foreground">{t("features.coupons.reason.targets_too_many")}</p>
          ) : null}
          {scope === "category" ? (
            <CategoryTargetPicker chosen={targets} full={full} onAdd={add} />
          ) : (
            <ProductTargetPicker mode={scope} chosen={targets} full={full} onAdd={add} />
          )}
        </div>
      ) : null}
    </section>
  );
}
