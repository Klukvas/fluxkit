"use client";

import { Field, Input, type FieldControlProps, type Translator } from "@fluxkit/ui";
import { getCountryCallingCode, type CountryCode } from "libphonenumber-js/min";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type SyntheticEvent,
} from "react";
import type { Failure } from "../lib/failure";
import {
  checkPhone,
  editPhone,
  phoneFieldNumber,
  phonePlaceholder,
  type PhoneProblem,
  type PhoneEdit,
} from "../lib/phone";
import { fieldMessage } from "./form-parts";

export interface PhoneFieldProps {
  id: string;
  name: string;
  label: string;
  hint?: string;
  failure: Failure | null;
  t: Translator;
  value: string;
  onValueChange: (value: string) => void;
  required?: boolean;
  country: CountryCode;
}

function usePhoneSelection(value: string) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const selection = useRef<PhoneEdit["selection"]>({ value, start: 0, end: 0 });
  // Even an edit capped to the same value must commit to restore its caret.
  const [, setEditRevision] = useState(0);
  // The native `beforeinput` fires synchronously with the selection the edit replaces (typing, paste, autocorrect,
  // a script's select-then-insert), where React's onSelect arrives a task later. Autofill fires none: the snapshot
  // of the other events and editPhone's inference cover it.
  useEffect(() => {
    const input = inputRef.current;
    if (input === null) return undefined;
    const remember = (): void => {
      const { value: current, selectionStart, selectionEnd } = input;
      selection.current =
        selectionStart === null || selectionEnd === null
          ? undefined
          : { value: current, start: selectionStart, end: selectionEnd };
    };
    input.addEventListener("beforeinput", remember);
    return () => input.removeEventListener("beforeinput", remember);
  }, []);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (pendingCaret.current !== null && input !== null && input === document.activeElement) {
      input.setSelectionRange(pendingCaret.current, pendingCaret.current);
    }
    pendingCaret.current = null;
  });
  function rememberSelection(event: SyntheticEvent<HTMLInputElement>): void {
    const { value, selectionStart, selectionEnd } = event.currentTarget;
    selection.current =
      selectionStart === null || selectionEnd === null
        ? undefined
        : { value, start: selectionStart, end: selectionEnd };
  }
  function commit(result: ReturnType<typeof editPhone>): void {
    pendingCaret.current = result.caret;
    selection.current = { value: result.text, start: result.caret, end: result.caret };
    setEditRevision((revision) => revision + 1);
  }
  return {
    inputRef,
    pendingCaret,
    selection,
    commit,
    events: {
      onKeyDown: rememberSelection,
      onSelect: rememberSelection,
      onPaste: rememberSelection,
      onCut: rememberSelection,
      onDrop: rememberSelection,
      onFocus: rememberSelection,
      onMouseUp: rememberSelection,
    },
  };
}

function usePhoneEditing({ value, country, onValueChange }: PhoneFieldProps, onEdit: () => void) {
  const control = usePhoneSelection(value);
  const composition = useRef<string | null>(null);
  function apply(input: HTMLInputElement, previous: string, inputType?: string): void {
    const result = editPhone(
      {
        previous,
        next: input.value,
        caret: input.selectionStart ?? input.value.length,
        inputType,
        ...(control.selection.current === undefined
          ? {}
          : { selection: control.selection.current }),
      },
      country,
    );
    control.commit(result);
    onEdit();
    onValueChange(result.text);
  }
  function change(event: ChangeEvent<HTMLInputElement>): void {
    const native = event.nativeEvent;
    if ("isComposing" in native && native.isComposing === true) {
      composition.current ??= value;
      control.pendingCaret.current = null;
      onEdit();
      onValueChange(event.currentTarget.value);
      return;
    }
    const inputType =
      "inputType" in native && typeof native.inputType === "string" ? native.inputType : undefined;
    apply(event.currentTarget, value, inputType);
  }
  return {
    ref: control.inputRef,
    ...control.events,
    onChange: change,
    onCompositionStart: () => {
      composition.current = value;
    },
    onCompositionEnd: (event: SyntheticEvent<HTMLInputElement>) => {
      apply(event.currentTarget, composition.current ?? value, "insertFromComposition");
      composition.current = null;
    },
  };
}

/**
 * Defers a blur check while a pointer is pressed. A blur caused by pressing a button (Continue, Place the order) must not
 * add the error line before that press is released: the line moves the button down between mousedown and mouseup, the
 * click never lands, and the shopper would have to press twice. One pending check at most; it runs after the release's
 * click (a timeout), at once when the window loses focus (a release it will never see), and never after unmount.
 */
function useDeferredBlurCheck() {
  const pressed = useRef(false);
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const down = (): void => {
      pressed.current = true;
    };
    const release = (): void => {
      pressed.current = false;
      const show = pending.current;
      pending.current = null;
      if (show !== null) timer.current = setTimeout(show, 0);
    };
    const lost = (): void => {
      pressed.current = false;
      const show = pending.current;
      pending.current = null;
      show?.();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", lost);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      window.removeEventListener("blur", lost);
      pending.current = null;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);
  return (show: () => void): void => {
    if (pressed.current) {
      pending.current = show;
      return;
    }
    pending.current = null;
    show();
  };
}

function usePhoneProblem({ value, country, failure, name, t }: PhoneFieldProps) {
  const [blurProblem, setBlurProblem] = useState<PhoneProblem | null>(null);
  const [editedFailure, setEditedFailure] = useState<Failure | null>(null);
  const deferBlurCheck = useDeferredBlurCheck();
  // An edit made before a deferred blur check lands makes that check stale.
  const edits = useRef(0);
  const error =
    fieldMessage(failure === editedFailure ? null : failure, name, t) ??
    (blurProblem === null ? undefined : t(`checkout.field.phone.error.${blurProblem}`));
  return {
    error,
    onEdit: () => {
      edits.current += 1;
      setEditedFailure(failure);
      setBlurProblem(null);
    },
    onBlur: () => {
      if (value === "") {
        setBlurProblem(null);
        return;
      }
      const result = checkPhone(phoneFieldNumber(value, country), country);
      const problem = result.ok ? null : result.problem;
      const edit = edits.current;
      deferBlurCheck(() => {
        if (edits.current === edit) setBlurProblem(problem);
      });
    },
  };
}

function phonePrefix(
  props: PhoneFieldProps,
  editing: ReturnType<typeof usePhoneEditing>,
  error?: string,
) {
  return (
    // Overlay the full Input box so its border/radius/focus ring enclose the entire group.
    <span
      id={`${props.id}-prefix`}
      dir="ltr"
      onClick={() => editing.ref.current?.focus()}
      className={`absolute inset-y-0 start-0 flex w-20 cursor-text items-center justify-center rounded-s-control border-2 border-e-0 bg-muted text-muted-foreground ${error === undefined ? "border-border-input" : "border-danger"}`}
    >
      {`+${getCountryCallingCode(props.country)}`}
    </span>
  );
}

function phoneInput(
  props: PhoneFieldProps,
  control: FieldControlProps,
  editing: ReturnType<typeof usePhoneEditing>,
  problem: ReturnType<typeof usePhoneProblem>,
) {
  const national = !props.value.startsWith("+");
  const placeholder = phonePlaceholder(props.country);
  const describedBy =
    [national ? `${props.id}-prefix` : undefined, control["aria-describedby"]]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="relative">
      <Input
        {...control}
        {...editing}
        name={props.name}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        dir="ltr"
        value={props.value}
        {...(placeholder === "" ? {} : { placeholder })}
        aria-describedby={describedBy}
        {...(national ? { className: "ps-24" } : {})}
        onBlur={problem.onBlur}
      />
      {national ? phonePrefix(props, editing, problem.error) : null}
    </div>
  );
}

/** One editable number; the calling-code adornment is also part of its accessible description. */
export function PhoneField(props: PhoneFieldProps) {
  const problem = usePhoneProblem(props);
  const editing = usePhoneEditing(props, problem.onEdit);
  return (
    <Field
      id={props.id}
      label={props.label}
      required={props.required ?? true}
      {...(props.hint === undefined ? {} : { hint: props.hint })}
      {...(problem.error === undefined ? {} : { error: problem.error })}
    >
      {(control) => phoneInput(props, control, editing, problem)}
    </Field>
  );
}
