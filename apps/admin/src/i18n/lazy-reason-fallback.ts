import type { Messages, Translator } from "@fluxkit/ui";
import { ORDER_AREA_REASON_CODES } from "../lib/problem-messages";

const GENERIC = "errors.generic";
const LAZY_REASON_KEYS: ReadonlySet<string> = new Set(
  ORDER_AREA_REASON_CODES.map((code) => `errors.reason.${code}`),
);

/**
 * The reason messages of the order operations live in the lazy `orders` file (`ORDER_AREA_REASON_CODES`). Every area that
 * calls those operations loads that file first, but a reason code can still reach an area without it (a shared write
 * helper, a later API change): the translator would throw on the missing key and break the screen. Only for those keys
 * this answers the generic error message instead; every other missing key still throws, so untranslated text stays a bug.
 */
export function withLazyReasonFallback(translate: Translator, messages: Messages): Translator {
  const guarded = (key: string, values?: Parameters<Translator>[1]): string =>
    LAZY_REASON_KEYS.has(key) && messages[key] === undefined
      ? translate(GENERIC)
      : translate(key, values);
  guarded.plural = translate.plural;
  return guarded;
}
