import type { Messages, Translator } from "@fluxkit/ui";
import { ORDER_AREA_REASON_CODES } from "../lib/problem-messages";

const REASON_PREFIX = "errors.reason.";

/**
 * The reason messages of the order operations live in the lazy `orders` file (`ORDER_AREA_REASON_CODES`). Every area that
 * calls those operations loads that file first, but a reason code can still reach an area without it (a shared write
 * helper, a later API change): the translator would throw on the missing key and break the screen. Only for those keys
 * this answers the generic error message instead; every other missing key still throws, so untranslated text stays a bug.
 * Kept small on purpose: it is part of the entry chunk (`build-output.spec.ts` budget).
 */
export function withLazyReasonFallback(translate: Translator, messages: Messages): Translator {
  const guarded = (key: string, values?: Parameters<Translator>[1]): string =>
    messages[key] === undefined &&
    key.startsWith(REASON_PREFIX) &&
    (ORDER_AREA_REASON_CODES as readonly string[]).includes(key.slice(REASON_PREFIX.length))
      ? translate("errors.generic")
      : translate(key, values);
  guarded.plural = translate.plural;
  return guarded;
}
