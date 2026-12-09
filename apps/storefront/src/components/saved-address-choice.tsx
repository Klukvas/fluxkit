import type { SavedAddress } from "@fluxkit/api-client";
import { textStyles, type Translator } from "@fluxkit/ui";
import { savedAddressLabel } from "../lib/saved-addresses";
import { optionCard, optionRadio } from "./styles";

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
    <fieldset className="flex flex-col gap-2">
      <legend className={textStyles.itemTitle}>{t("savedAddresses.choice")}</legend>
      {[...entries, null].map((entry) => (
        <label key={entry?.id ?? "new"} className={`${optionCard} items-start`}>
          <input
            type="radio"
            name="savedAddressChoice"
            value={entry?.id ?? "new"}
            checked={(entry?.id ?? null) === selectedId}
            onChange={() => onSelect(entry)}
            className={`mt-1 ${optionRadio}`}
          />
          <span className="min-w-0 wrap-anywhere">
            {entry === null ? t("savedAddresses.new") : savedAddressLabel(entry, t, locale)}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
