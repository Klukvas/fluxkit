import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "./cn";
import { focusRing } from "./styles";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";
/** `md` is the 44 px default size; `lg` is the 48 px call to action (product page, mobile bars). */
export type ButtonSize = "md" | "lg";

/** `ref` is a plain prop in React 19: it reaches the `<button>` (the product page observes its add button). */
export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  /**
   * The action cannot happen now (sold out, a blocked cart): a quiet dashed look at full opacity instead of the variant, with
   * `aria-disabled` so the button stays focusable and its described-by reason reachable. The caller still guards activation
   * (the form or `onClick`), as with any `aria-disabled` button. "Busy" (a pending submit) keeps `disabled`/`aria-busy` and the fade.
   */
  unavailable?: boolean;
}

/**
 * Hover only on an enabled button: a disabled one must not look pressable. Hover surfaces are tested contrast pairs
 * (`packages/theme/src/contrast.spec.ts`, including the derived `primary-hover` mix).
 */
export const buttonVariantClasses: Record<ButtonVariant, string> = {
  primary: "bg-primary text-primary-foreground enabled:hover:bg-primary-hover",
  ghost: "bg-background text-foreground enabled:hover:bg-muted",
  secondary: "border-frame border-foreground bg-background text-foreground enabled:hover:bg-muted",
  /** Outlined, not filled: the label says what it does; `danger` text on `muted` is a tested pair. */
  danger: "border-frame border-danger bg-background text-danger enabled:hover:bg-muted",
};

/** Colour review C1: `muted-foreground` on `muted` and as an edge on the page are guarded pairs in all palettes. */
export const unavailableButtonClasses =
  "cursor-not-allowed border-frame border-dashed border-muted-foreground bg-muted text-muted-foreground";

const sizeClasses: Record<ButtonSize, string> = {
  md: "min-h-11 px-4 py-2",
  lg: "min-h-12 px-6 py-2 text-lg",
};

export function Button({
  variant = "primary",
  size = "md",
  icon,
  children,
  className,
  type = "button",
  unavailable = false,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex items-center justify-center rounded-control font-medium",
        !unavailable && "disabled:opacity-50",
        sizeClasses[size],
        focusRing,
        unavailable ? unavailableButtonClasses : buttonVariantClasses[variant],
        icon != null && "gap-2",
        className,
      )}
      {...props}
      // After the caller's props: `ActionButton` always passes its own `aria-disabled`, which must not undo this.
      {...(unavailable && props.disabled !== true ? { "aria-disabled": true } : {})}
    >
      {icon != null ? (
        <>
          <span
            aria-hidden="true"
            className="inline-flex size-5 shrink-0 items-center justify-center"
          >
            {icon}
          </span>
          {children}
        </>
      ) : (
        children
      )}
    </button>
  );
}
