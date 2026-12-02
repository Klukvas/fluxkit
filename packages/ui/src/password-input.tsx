"use client";

import { forwardRef, useId, useState, useSyncExternalStore } from "react";
import { cn } from "./cn";
import { buttonVariantClasses } from "./button";
import { EyeIcon, EyeOffIcon } from "./icons";
import { Input, type InputProps } from "./input";
import { focusRing } from "./styles";

export type PasswordInputProps = Omit<InputProps, "type"> & {
  showLabel: string;
  hideLabel: string;
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
};

const subscribeToNothing = () => () => undefined;

/**
 * A native input with an independently focusable, non-submit visibility toggle. The field keeps the height of every other
 * input: the toggle is drawn 40 px inside the 2 px border, and a transparent `::after` extends its hit area to 44 px.
 * The toggle stays `hidden` until hydration: without JavaScript it would be a focusable button that does nothing.
 * A revealed password is plain text, so the field defaults to no autocapitalization, autocorrection or spell check (a
 * caller may still override them), and Edge's own reveal button is suppressed so this toggle alone owns the visibility.
 */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  function PasswordInput(
    { id, className, disabled, showLabel, hideLabel, visible, onVisibleChange, ...props },
    ref,
  ) {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const [localVisible, setLocalVisible] = useState(false);
    const isVisible = visible ?? localVisible;
    const VisibilityIcon = isVisible ? EyeOffIcon : EyeIcon;
    const isHydrated = useSyncExternalStore(
      subscribeToNothing,
      () => true,
      () => false,
    );
    return (
      <div className="relative">
        <Input
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          {...props}
          id={inputId}
          ref={ref}
          type={isVisible ? "text" : "password"}
          disabled={disabled}
          className={cn("pe-12 [&::-ms-reveal]:hidden", className)}
        />
        <button
          type="button"
          hidden={!isHydrated}
          className={cn(
            "absolute end-0.5 top-0.5 inline-flex size-10 items-center justify-center rounded-control after:absolute after:-inset-0.5 disabled:opacity-50",
            focusRing,
            buttonVariantClasses.ghost,
          )}
          aria-label={isVisible ? hideLabel : showLabel}
          aria-pressed={isVisible}
          aria-controls={inputId}
          disabled={disabled}
          onClick={() => {
            if (visible === undefined) setLocalVisible(!isVisible);
            onVisibleChange?.(!isVisible);
          }}
        >
          <VisibilityIcon className="size-5" />
        </button>
      </div>
    );
  },
);
