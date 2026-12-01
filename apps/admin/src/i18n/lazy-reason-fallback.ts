import type { Messages, Translator } from "@fluxkit/ui";

/**
 * Some reason messages live in lazy files to keep the entry chunk small: the order operations' in `orders`
 * (`ORDER_AREA_REASON_CODES`), the shipping-method COD switch's in `shipping` (`SHIPPING_AREA_REASON_CODES`). Every area
 * that calls those operations loads its file first, but a reason code can still reach an area without it
 * (`carrier_no_cod` also answers a waybill create in the orders area, a later API change): the translator would throw on
 * the missing key and break the screen. A missing `errors.reason.*` key therefore answers the generic error message;
 * every other missing key still throws. The eager reasons cannot go missing unnoticed: `problem-messages.spec.ts`
 * requires an eager message for each of them. Kept this small on purpose: it is in the entry chunk
 * (`build-output.spec.ts` budget).
 */
export function withLazyReasonFallback(translate: Translator, messages: Messages): Translator {
  const guarded = (key: string, values?: Parameters<Translator>[1]): string =>
    messages[key] === undefined && key.startsWith("errors.reason.")
      ? translate("errors.generic")
      : translate(key, values);
  guarded.plural = translate.plural;
  return guarded;
}
