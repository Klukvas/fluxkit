import { StatusBadge, type StatusTone, type Translator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import { formatDateTime, formatMoney } from "../../lib/format";
import { PageHeader } from "../../views/status-views";
import type { AdminCoupon } from "./coupon-api";
import { formatBasisPoints } from "./coupon-percent";

/*
 * Small presentational parts every coupon screen shares: the frame, the state badge (always with its text, never colour
 * alone) and the texts of a coupon's value and period. Money is the stored minor units with the currency's exponent.
 */

export type CouponState = "active" | "inactive" | "deleted";

export const STATE_TONES: Readonly<Record<CouponState, StatusTone>> = {
  active: "success",
  inactive: "neutral",
  deleted: "danger",
};

export function couponStateOf(coupon: Pick<AdminCoupon, "active" | "deleted">): CouponState {
  if (coupon.deleted) return "deleted";
  return coupon.active ? "active" : "inactive";
}

export function CouponStateBadge({ t, state }: { t: Translator; state: CouponState }) {
  return <StatusBadge tone={STATE_TONES[state]} label={t(`features.coupons.state.${state}`)} />;
}

/** Every coupon screen: the one `h1`, an optional action beside it, then the content. */
export function CouponFrame({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={title} description={description} actions={actions} />
      {children}
    </div>
  );
}

/** What the code gives: "12.5%", "UAH 50.00, EUR 2.00" or "Free shipping". */
export function couponValueText(
  coupon: Pick<AdminCoupon, "type" | "basisPoints" | "currencies">,
  t: Translator,
  uiLocale: string,
  exponentOf: (currency: string) => number,
): string {
  switch (coupon.type) {
    case "percentage":
      return coupon.basisPoints === null ? "" : formatBasisPoints(coupon.basisPoints, uiLocale);
    case "fixed":
      return coupon.currencies
        .filter((row) => row.fixedAmount !== null)
        .map((row) =>
          formatMoney(
            { amount: row.fixedAmount ?? 0, currency: row.currency },
            exponentOf(row.currency),
            uiLocale,
          ),
        )
        .join(", ");
    case "free_shipping":
      return t("features.coupons.type.free_shipping");
  }
}

/** "From ... to ...", "From ...", "Until ..." or "No dates", in the browser's zone. */
export function couponPeriodText(
  coupon: Pick<AdminCoupon, "startsAt" | "endsAt">,
  t: Translator,
  uiLocale: string,
): string {
  const start = coupon.startsAt === null ? null : formatDateTime(coupon.startsAt, uiLocale);
  const end = coupon.endsAt === null ? null : formatDateTime(coupon.endsAt, uiLocale);
  if (start !== null && end !== null) return t("features.coupons.period.both", { start, end });
  if (start !== null) return t("features.coupons.period.from", { start });
  if (end !== null) return t("features.coupons.period.until", { end });
  return t("features.coupons.period.none");
}
