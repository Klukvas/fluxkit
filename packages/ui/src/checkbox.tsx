import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "./cn";
import { focusRing } from "./styles";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  /** The label (the hit area) takes the whole row, not only the text's width (a list of filter values on a phone). */
  fullWidth?: boolean;
}

/** The label wraps the input (and `htmlFor` repeats the link when an `id` is given). */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, id, className, fullWidth = false, ...props },
  ref,
) {
  return (
    <label
      htmlFor={id}
      className={cn(
        fullWidth ? "flex w-full" : "inline-flex",
        "min-h-11 items-center gap-2 text-foreground",
      )}
    >
      {/* Drawn, not native: Chromium ignores a native box's border colour, so `border-border-input` would not apply (UX
          plan 2026-12-09, lane D). Forced-colours mode gets the native box back, as it paints no backgrounds. */}
      <span className="relative inline-flex shrink-0">
        <input
          ref={ref}
          id={id}
          type="checkbox"
          className={cn(
            "peer size-5 cursor-pointer appearance-none rounded-sm border-2 border-border-input bg-background disabled:cursor-not-allowed disabled:opacity-50 forced-colors:appearance-auto",
            // Checked, the border turns primary with the fill: the input border never sits on the primary fill.
            "checked:border-primary checked:bg-primary",
            focusRing,
            className,
          )}
          {...props}
        />
        <svg
          viewBox="0 0 24 24"
          fill="none"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
          className="pointer-events-none absolute inset-0 m-auto hidden size-4 stroke-primary-foreground peer-checked:block peer-disabled:opacity-50 forced-colors:hidden"
        >
          <path d="m5 12 5 5 9-10" />
        </svg>
      </span>
      <span>{label}</span>
    </label>
  );
});
