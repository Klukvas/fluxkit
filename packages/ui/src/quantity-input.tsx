import { useState, type FocusEvent, type KeyboardEvent } from "react";
import { cn } from "./cn";
import { focusRing } from "./styles";

export interface QuantityInputProps {
  value: number;
  onChange: (value: number) => void;
  /** Accessible name of the number input, for example "Quantity". */
  label: string;
  decreaseLabel: string;
  increaseLabel: string;
  min?: number;
  max?: number;
  /**
   * Where the step buttons stop (for example a stock hint), when lower than `max`. A TYPED number is clamped to `max`
   * only: above a hint it is the shopper's choice, for the server to answer.
   */
  stepMax?: number;
  name?: string;
  id?: string;
  /** Id of a hint the number input is described by (for example a per-order limit), read with its label. */
  describedBy?: string | undefined;
  disabled?: boolean;
  className?: string;
}

/** Whole number inside [min, max]; the server still validates the quantity. */
export function clampQuantity(value: number, min: number, max: number | undefined): number {
  const whole = Math.trunc(value);
  const atLeastMin = Math.max(min, whole);
  return max === undefined ? atLeastMin : Math.min(max, atLeastMin);
}

/**
 * What the text in the field means while the shopper types (review Q1: a controlled number field that ignored an empty
 * value snapped back to the old number, so select-all and typing 3 gave 13). An empty field or a number below `min` is
 * held as a draft (the shopper may still be typing) and commits nothing yet; any other number commits, clamped, and the
 * field shows the committed value again. `settleQuantityDraft` decides what a held draft becomes when the field is left.
 */
export function readQuantityDraft(
  text: string,
  min: number,
  max: number | undefined,
): { draft: string | null; commit: number | null } {
  const typed = Number(text);
  if (text.trim() === "" || !Number.isFinite(typed) || Math.trunc(typed) < min) {
    return { draft: text, commit: null };
  }
  return { draft: null, commit: clampQuantity(typed, min, max) };
}

/**
 * The number a held draft commits when the field is left (blur or Enter): a number below `min` becomes `min`; `null` (an
 * empty or unreadable field) keeps the last valid number.
 */
export function settleQuantityDraft(
  draft: string | null,
  min: number,
  max: number | undefined,
): number | null {
  if (draft === null || draft.trim() === "") return null;
  const typed = Number(draft);
  return Number.isFinite(typed) ? clampQuantity(typed, min, max) : null;
}

// One height for the three parts (44 px, the touch target), so the number sits on the buttons' centre line. A bound is
// `aria-disabled`, not `disabled` (review Q8a): a press that reaches it must not drop the keyboard focus to the page body.
const buttonClasses = cn(
  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-control border-frame border-foreground bg-background text-lg leading-none text-foreground aria-disabled:opacity-50",
  focusRing,
);

// The number is centred in its box: no native spin buttons (they take room on one side), tabular digits, no padding.
const inputClasses =
  "h-11 w-16 rounded-control border-frame border-border-input bg-background p-0 text-center leading-none tabular-nums text-foreground [appearance:textfield] disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

export interface QuantityInputViewProps extends QuantityInputProps {
  /** The field's text while the shopper types something that is not (yet) a quantity, else `null`. */
  draft: string | null;
  onDraft: (draft: string | null) => void;
}

/** Stateless stepper; `QuantityInput` keeps the draft. Exported for its unit spec. */
export function QuantityInputView({
  value,
  onChange,
  label,
  decreaseLabel,
  increaseLabel,
  min = 1,
  max,
  stepMax,
  name,
  id,
  describedBy,
  disabled = false,
  className,
  draft,
  onDraft,
}: QuantityInputViewProps) {
  const stepLimit =
    stepMax === undefined ? max : max === undefined ? stepMax : Math.min(max, stepMax);
  const cannotDecrease = disabled || value <= min;
  const cannotIncrease = disabled || (stepLimit !== undefined && value >= stepLimit);
  function step(next: number): void {
    onDraft(null);
    onChange(clampQuantity(next, min, stepLimit));
  }
  function settle(): void {
    const settled = settleQuantityDraft(draft, min, max);
    onDraft(null);
    if (settled !== null) onChange(settled);
  }
  return (
    <div className={cn("inline-flex items-center gap-1", className)}>
      <button
        type="button"
        aria-label={decreaseLabel}
        aria-disabled={cannotDecrease}
        className={buttonClasses}
        onClick={() => {
          if (!cannotDecrease) step(value - 1);
        }}
      >
        <span aria-hidden="true">&minus;</span>
      </button>
      <input
        id={id}
        name={name}
        type="number"
        inputMode="numeric"
        aria-label={label}
        aria-describedby={describedBy}
        value={draft ?? String(value)}
        min={min}
        max={max}
        disabled={disabled}
        className={cn(inputClasses, focusRing)}
        onFocus={(event: FocusEvent<HTMLInputElement>) => event.currentTarget.select()}
        onBlur={settle}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          // Enter still submits a surrounding form (the product page adds with the last valid number).
          if (event.key === "Enter") settle();
        }}
        onChange={(event) => {
          const read = readQuantityDraft(event.currentTarget.value, min, max);
          onDraft(read.draft);
          if (read.commit !== null) onChange(read.commit);
        }}
      />
      <button
        type="button"
        aria-label={increaseLabel}
        aria-disabled={cannotIncrease}
        className={buttonClasses}
        onClick={() => {
          if (!cannotIncrease) step(value + 1);
        }}
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}

/**
 * The quantity stepper. The field may be emptied while typing (a draft): it commits a valid number as soon as one is
 * typed and goes back to the last valid number when left empty.
 */
export function QuantityInput(props: QuantityInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const disabled = props.disabled ?? false;
  const [wasDisabled, setWasDisabled] = useState(disabled);
  // A field disabled while focused gets no blur in Chromium, so a held draft would outlive it: drop it when the field is
  // disabled (adjusting state during render, not in an effect, so the stale text never paints).
  if (wasDisabled !== disabled) {
    setWasDisabled(disabled);
    if (disabled) setDraft(null);
  }
  return <QuantityInputView {...props} draft={draft} onDraft={setDraft} />;
}
