import type { Translator } from "@fluxkit/ui";

/**
 * "At most N per order" under a cart line's stepper once it reached the line's order limit (review Q5), linked from the
 * stepper by `id`. The wrapper stays mounted as a polite live region, so reaching the limit is announced; empty, it takes
 * back the gap of its flex column.
 */
export function CartLineLimitHint({
  id,
  limit,
  t,
}: {
  id: string;
  limit: number | null;
  t: Translator;
}) {
  return (
    // `w-0 min-w-full`: the text wraps under the stepper instead of widening its column, which would push "Remove" to a
    // line of its own on a phone.
    <div aria-live="polite" aria-atomic="true" className="w-0 min-w-full empty:-mt-1">
      {limit === null ? null : (
        <p id={id} className="text-sm text-muted-foreground">
          {t("cart.limit.hint", { count: limit })}
        </p>
      )}
    </div>
  );
}
