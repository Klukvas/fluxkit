import { Checkbox, type Translator } from "@fluxkit/ui";
import { useId } from "react";
import {
  SAVE_ADDRESS_FIELD,
  showSaveAddress,
  type SaveAddressContext,
} from "../lib/checkout-save-address";

export function SaveAddressCheckbox({
  context,
  checked,
  onChange,
  t,
}: {
  context: SaveAddressContext;
  checked: boolean;
  onChange: (checked: boolean) => void;
  t: Translator;
}) {
  const hintId = useId();
  if (!showSaveAddress(context)) return null;
  const full = context.addressBookFull === true;
  return (
    <div className="flex flex-col gap-1">
      {/* The shared box, so it wears the `border-input` token (UX plan 2026-12-09, lane D). */}
      <Checkbox
        name={SAVE_ADDRESS_FIELD}
        checked={checked && !full}
        disabled={full}
        aria-describedby={full ? hintId : undefined}
        onChange={(event) => onChange(event.currentTarget.checked)}
        label={t("savedAddresses.saveAtCheckout")}
      />
      {full ? (
        <p id={hintId} className="text-sm text-muted-foreground">
          {t("errors.saved_address_limit")}
        </p>
      ) : null}
    </div>
  );
}
