import type { CartLine } from "@fluxkit/api-client";
import { Badge, type Locale, type Translator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import {
  lineQuantityProblem,
  noticeMoney,
  quantityProblemText,
  type LineFlags,
} from "../lib/cart-model";
import { formatMoney } from "../lib/money";
import { BlockingBadge } from "./blocking-badge";

export function CartLineNotices({
  line,
  flags,
  currency,
  t,
  locale,
  exponent,
  priceChangeAction,
}: {
  line: CartLine;
  flags: LineFlags;
  currency: string;
  t: Translator;
  locale: Locale;
  exponent: number;
  priceChangeAction?: ReactNode;
}) {
  // The order limit or the stock (`lineQuantityProblem`): one text per line, the one whose fix is the whole fix. Red with a
  // glyph means "fix this to buy"; amber (low stock, a changed price) means "worth knowing" (colour review C2).
  const problem = lineQuantityProblem(line);
  return (
    <>
      {flags.priceChanged !== null && (line.unitPrice !== null || priceChangeAction != null) ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <Badge variant="warning">{t("cart.notice.priceChanged")}</Badge>
          {line.unitPrice === null ? null : (
            <span>
              {t("cart.notice.priceChanged.detail", {
                previous: noticeMoney(flags.priceChanged, currency, exponent, locale),
                current: formatMoney(line.unitPrice, exponent, locale),
              })}
            </span>
          )}
          {priceChangeAction}
        </p>
      ) : null}
      {flags.unavailable ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <BlockingBadge>{t("cart.notice.unavailable")}</BlockingBadge>
          <span>{t("cart.notice.unavailable.hint")}</span>
        </p>
      ) : null}
      {/* Always mounted, so a hint an autosave answer brings or clears is announced (review m5 of PR 215). */}
      <div aria-live="polite" aria-atomic="true" className="empty:-mt-2">
        {flags.outOfStock ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <BlockingBadge>{t("availability.out_of_stock")}</BlockingBadge>
            <span>
              {problem === null
                ? t("cart.notice.outOfStock.hint")
                : quantityProblemText(t, problem)}
            </span>
          </p>
        ) : problem?.kind === "stock" ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <BlockingBadge>{t("cart.stock.badge")}</BlockingBadge>
            <span>{quantityProblemText(t, problem)}</span>
          </p>
        ) : problem?.kind === "limit" ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <BlockingBadge>{t("cart.limit.badge")}</BlockingBadge>
            <span>{quantityProblemText(t, problem)}</span>
          </p>
        ) : !flags.unavailable && line.availability === "low_stock" ? (
          <p className="text-sm text-foreground">
            <Badge variant="warning">{t("availability.low_stock")}</Badge>
          </p>
        ) : null}
      </div>
      {flags.outOfRange ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <BlockingBadge>{t("cart.notice.outOfRange")}</BlockingBadge>
          <span>{t("cart.notice.outOfRange.hint")}</span>
        </p>
      ) : null}
    </>
  );
}
