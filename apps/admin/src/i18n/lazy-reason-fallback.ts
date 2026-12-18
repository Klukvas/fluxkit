import type { Messages, Translator } from "@fluxkit/ui";

/**
 * Some reason messages live in lazy files to keep the entry chunk small: the order operations' in `orders`
 * (`ORDER_AREA_REASON_CODES`), the shipping-method COD switch's in `shipping` (`SHIPPING_AREA_REASON_CODES`), the stale-write
 * ones in `products` (`PRODUCT_AREA_REASON_CODES`). Every area
 * that calls those operations (including manual COD waybill recording) loads its file first, but a reason code can still reach an area without it
 * (`carrier_no_cod` also answers a waybill create in the orders area, a later API change): the translator would throw on
 * the missing key and break the screen. A missing `errors.reason.*` key therefore answers the generic error message
 * followed by `errors.reference` with the reason code, as the unknown-code path shows it (`DescriptorText`): admins need
 * the code for support. Every other missing key still throws. The eager reasons cannot go missing unnoticed: `problem-messages.spec.ts`
 * requires an eager message for each of them. Kept this small on purpose: it is in the entry chunk
 * (`build-output.spec.ts` budget).
 */
const REASON = "errors.reason.";

export function withLazyReasonFallback(translate: Translator, messages: Messages): Translator {
  const guarded = (key: string, values?: Parameters<Translator>[1]): string =>
    messages[key] === undefined && key.startsWith(REASON)
      ? `${translate("errors.generic")} ${translate("errors.reference", { code: key.slice(REASON.length) })}`
      : translate(key, values);
  guarded.plural = translate.plural;
  return guarded;
}
