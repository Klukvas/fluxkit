import type { Translator } from "@fluxkit/ui";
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
      <label className="flex min-w-0 items-start gap-2 py-2 has-enabled:cursor-pointer">
        <input
          type="checkbox"
          name={SAVE_ADDRESS_FIELD}
          checked={checked && !full}
          disabled={full}
          aria-describedby={full ? hintId : undefined}
          onChange={(event) => onChange(event.currentTarget.checked)}
          className="mt-1 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
        />
        <span>{t("savedAddresses.saveAtCheckout")}</span>
      </label>
      {full ? (
        <p id={hintId} className="text-sm text-muted-foreground">
          {t("errors.saved_address_limit")}
        </p>
      ) : null}
    </div>
  );
}
