import type { OrderStatus } from "@fluxkit/api-client";
import { Alert, type Translator } from "@fluxkit/ui";
import { codOrderNotice } from "../lib/cash-on-delivery";

/**
 * The payment block of a cash-on-delivery order page (ADR 0063, step 6): what is paid, when and to whom, in place of the
 * online payment section. It offers no Pay or Continue button and never shows the order's `expiresAt` (for COD a dispatch
 * deadline the shop works to, not a payment deadline or an automatic-release promise). Pure: props in, markup out.
 */
export function CodOrderPaymentView({
  t,
  status,
  totalText,
}: {
  t: Translator;
  status: OrderStatus;
  /** The order total, already formatted. */
  totalText: string;
}) {
  const notice = codOrderNotice(status);
  if (notice === null) return null;
  return (
    <Alert variant="info" title={t("order.payment.title")}>
      <p>{t(notice.messageKey, { total: totalText })}</p>
      {notice.feeNote ? <p className="mt-1">{t("payment.cod.feeNote")}</p> : null}
    </Alert>
  );
}
