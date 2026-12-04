import type { DetailRow, DiscountRow } from "../lib/discount-lines";

/*
 * The discount rows of the cart and checkout summaries (discounts plan 11), inside the summary's `<dl>`. Each renders
 * nothing without a value, so a code-free summary keeps exactly its markup. Texts and amounts come formatted from
 * `lib/discount-lines.ts`.
 */

/** One discount row of a totals list, in the summary's own row layout. */
export function DiscountRowView({ row }: { row: DiscountRow | null }) {
  if (row === null) return null;
  return (
    <div className="flex justify-between gap-6" data-discount-row={row.id}>
      <dt className="min-w-0 wrap-anywhere text-muted-foreground">{row.label}</dt>
      <dd className="shrink-0 text-end">{row.value}</dd>
    </div>
  );
}

/** Informational detail under a row (for example the delivery after its waiver): smaller and muted, never summed. */
export function DiscountDetailView({ detail }: { detail: DetailRow | null }) {
  if (detail === null) return null;
  return (
    <div className="flex justify-between gap-6 text-sm text-muted-foreground">
      <dt>{detail.label}</dt>
      <dd className="text-end">{detail.value}</dd>
    </div>
  );
}

/** The neutral note of a code that saves nothing now (pending delivery, no benefit, not usable); a polite live region. */
export function DiscountNoteView({ note }: { note: string | null }) {
  if (note === null) return null;
  return (
    <p role="status" className="max-w-sm text-sm wrap-anywhere text-muted-foreground">
      {note}
    </p>
  );
}
