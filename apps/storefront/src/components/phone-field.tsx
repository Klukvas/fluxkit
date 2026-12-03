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
  editPhoneEntry,
  phoneCountryOf,
  phoneCountryOptions,
  phoneNationalText,
  phoneValueOf,
  remaskPhoneNationalText,
  phoneFieldNumber,
  phonePlaceholder,
  type PhoneProblem,
  type PhoneEdit,
} from "../lib/phone";
import { fieldMessage } from "./form-parts";
import { focusRing } from "./styles";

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
  locale: string;
  preferredCountries: readonly CountryCode[];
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
    if (pendingCaret.current !== null && input !== null) {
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

function usePhoneEditing(props: PhoneFieldProps, onEdit: () => void) {
  const { value, country: defaultCountry, onValueChange } = props;
  const [selected, setSelected] = useState({
    value,
    country: phoneCountryOf(value, defaultCountry) ?? defaultCountry,
  });
  let country = selected.country;
  if (value !== selected.value) {
    const detected = phoneCountryOf(value, defaultCountry);
    // External prefill/draft changes reselect only across calling codes. Keep explicit CA/US or GB/JE choices.
    if (
      detected !== undefined &&
      getCountryCallingCode(detected) !== getCountryCallingCode(country)
    )
      country = detected;
    setSelected({ value, country });
  }
  const composition = useRef<string | null>(null);
  const composingText = useRef<string | null>(null);
  const text = composingText.current ?? phoneNationalText(value, country, defaultCountry);
  const control = usePhoneSelection(text);
  function emit(nationalText: string, nextCountry: CountryCode): void {
    const next = phoneValueOf(nationalText, nextCountry, defaultCountry);
    setSelected({ value: next, country: nextCountry });
    onEdit();
    onValueChange(next);
  }
  function apply(input: HTMLInputElement, previous: string, inputType?: string): void {
    const result = editPhoneEntry(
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
      defaultCountry,
    );
    control.commit({ text: result.nationalText, caret: result.caret });
    emit(result.nationalText, result.country);
  }
  function change(event: ChangeEvent<HTMLInputElement>): void {
    const native = event.nativeEvent;
    if ("isComposing" in native && native.isComposing === true) {
      composition.current ??= text;
      composingText.current = event.currentTarget.value;
      control.pendingCaret.current = null;
      emit(event.currentTarget.value, country);
      return;
    }
    const inputType =
      "inputType" in native && typeof native.inputType === "string" ? native.inputType : undefined;
    apply(event.currentTarget, text, inputType);
  }
  return {
    country,
    text,
    chooseCountry: (event: ChangeEvent<HTMLSelectElement>): void => {
      const nextCountry = event.currentTarget.value as CountryCode;
      const nationalText = remaskPhoneNationalText(text, nextCountry);
      control.commit({ text: nationalText, caret: nationalText.length });
      // Set the input's next caret without moving focus from the native select.
      emit(nationalText, nextCountry);
    },
    input: {
      ref: control.inputRef,
      ...control.events,
      onChange: change,
      onCompositionStart: () => {
        composition.current = text;
      },
      onCompositionEnd: (event: SyntheticEvent<HTMLInputElement>) => {
        composingText.current = null;
        apply(event.currentTarget, composition.current ?? text, "insertFromComposition");
        composition.current = null;
      },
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

function phonePicker(
  props: PhoneFieldProps,
  editing: ReturnType<typeof usePhoneEditing>,
  error?: string,
) {
  const options = phoneCountryOptions(props.locale, props.country, props.preferredCountries);
  const selected = options.find((option) => option.country === editing.country);
  return (
    <span
      dir="ltr"
      className={`absolute inset-y-0 start-0 flex w-28 items-center justify-center gap-1 rounded-s-control border-2 border-e-0 bg-muted text-muted-foreground ${error === undefined ? "border-border-input" : "border-danger"}`}
    >
      <span aria-hidden="true">{`${selected?.flag ?? ""} ${selected?.dial ?? ""}`}</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        className="h-4 w-4"
      >
        <path d="m4 6 4 4 4-4" />
      </svg>
      <select
        id={`${props.id}-country`}
        aria-label={props.t("checkout.field.phone.country")}
        aria-invalid={error === undefined ? undefined : true}
        value={editing.country}
        onChange={editing.chooseCountry}
        // Zero-width border in the input token: the visible border is the wrapper's, and a transparent
        // currentColor border would read as a contrast failure to the dark-theme guard.
        className={`absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-s-control border-0 border-border-input bg-transparent text-transparent ${focusRing}`}
      >
        {options.map((option) => (
          // ICU names and ordering can differ. Suppression keeps the server's option text and value
          // together during hydration, so each visible country still selects its own value.
          <option
            key={option.country}
            value={option.country}
            suppressHydrationWarning
            className="bg-background text-foreground"
          >
            {`${option.flag} ${option.name} ${option.dial}`}
          </option>
        ))}
      </select>
    </span>
  );
}

function phoneInput(
  props: PhoneFieldProps,
  control: FieldControlProps,
  editing: ReturnType<typeof usePhoneEditing>,
  problem: ReturnType<typeof usePhoneProblem>,
) {
  const placeholder = phonePlaceholder(editing.country);
  return (
    <div className="relative">
      {phonePicker(props, editing, problem.error)}
      <Input
        {...control}
        {...editing.input}
        name={props.name}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        dir="ltr"
        value={editing.text}
        {...(placeholder === "" ? {} : { placeholder })}
        className="ps-32"
        onBlur={problem.onBlur}
      />
    </div>
  );
}

/** One form value, a native country picker, and a nationally edited input. */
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
