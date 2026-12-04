import type { SavedAddress } from "@fluxkit/api-client";
import { textStyles, type Translator } from "@fluxkit/ui";
import { savedAddressLabel } from "../lib/saved-addresses";

export function SavedAddressChoice({
  entries,
  selectedId,
  onSelect,
  locale,
  t,
}: {
  entries: readonly SavedAddress[];
  selectedId: string | null;
  onSelect: (entry: SavedAddress | null) => void;
  locale: string;
  t: Translator;
}) {
  if (entries.length === 0) return null;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className={textStyles.itemTitle}>{t("savedAddresses.choice")}</legend>
      {[...entries, null].map((entry) => (
        <label
          key={entry?.id ?? "new"}
          className="flex cursor-pointer items-start gap-2 rounded-control px-2 py-2 has-focus-visible:outline-2 has-focus-visible:outline-ring"
        >
          <input
            type="radio"
            name="savedAddressChoice"
            value={entry?.id ?? "new"}
            checked={(entry?.id ?? null) === selectedId}
            onChange={() => onSelect(entry)}
            className="mt-1 shrink-0 accent-primary"
          />
          <span className="min-w-0 wrap-anywhere">
            {entry === null ? t("savedAddresses.new") : savedAddressLabel(entry, t, locale)}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
