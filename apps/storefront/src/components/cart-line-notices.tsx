import type { CartLine } from "@fluxkit/api-client";
import { Badge, type Locale, type Translator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import { lineStockHint, noticeMoney, stockHintText, type LineFlags } from "../lib/cart-model";
import { formatMoney } from "../lib/money";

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
  const stock = lineStockHint(line);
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
          <Badge variant="danger">{t("cart.notice.unavailable")}</Badge>
          <span>{t("cart.notice.unavailable.hint")}</span>
        </p>
      ) : null}
      {/* Always mounted, so a hint an autosave answer brings or clears is announced (review m5 of PR 215). */}
      <div aria-live="polite" aria-atomic="true" className="empty:-mt-2">
        {flags.outOfStock ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <Badge variant="warning">{t("availability.out_of_stock")}</Badge>
            <span>
              {stock === null ? t("cart.notice.outOfStock.hint") : stockHintText(t, stock)}
            </span>
          </p>
        ) : stock !== null ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <Badge variant="warning">{t("cart.stock.badge")}</Badge>
            <span>{stockHintText(t, stock)}</span>
          </p>
        ) : !flags.unavailable && line.availability === "low_stock" ? (
          <p className="text-sm text-foreground">
            <Badge variant="warning">{t("availability.low_stock")}</Badge>
          </p>
        ) : null}
      </div>
      {flags.outOfRange ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
          <Badge variant="danger">{t("cart.notice.outOfRange")}</Badge>
          <span>{t("cart.notice.outOfRange.hint")}</span>
        </p>
      ) : null}
    </>
  );
}
