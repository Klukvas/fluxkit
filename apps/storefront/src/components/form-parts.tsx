import { Alert, Field, Input, PasswordInput, type Translator } from "@fluxkit/ui";
import type { InputHTMLAttributes, Ref } from "react";
import { failureText, type Failure } from "../lib/failure";
import { focusRing } from "./styles";

/**
 * Focuses the field an error link points at and scrolls its whole `Field` (label, hint, control) into view. The browser's
 * own jump to `#id` would put the control just under the sticky header and leave its label half hidden; `scroll-padding-top`
 * applies to `scrollIntoView`, so the label stays visible. Returns false when the id matches nothing (the link then keeps
 * its default behaviour).
 */
function revealField(id: string | undefined): boolean {
  const control = id === undefined ? null : document.getElementById(id);
  if (control === null) return false;
  control.focus({ preventScroll: true });
  const wrapper = (control as HTMLInputElement).labels?.[0]?.parentElement;
  (wrapper?.contains(control) ? wrapper : control).scrollIntoView({
    block: "nearest",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
  return true;
}

/**
 * The error summary of a form: one `role="alert"` box that lists every field error as a link to its field (or the single
 * message of a failure that belongs to no field: a wrong password, a 429, a network error). It receives the focus when no
 * field does (`focusAfterFailure`), hence `tabIndex={-1}` on its wrapper.
 */
export function FormErrorSummary({
  failure,
  t,
  labels,
  ids,
  summaryRef,
  onNavigate,
}: {
  failure: Failure | null;
  t: Translator;
  /** Visible label of each field path on this form. */
  labels: Readonly<Record<string, string>>;
  ids: Readonly<Record<string, string>>;
  summaryRef: Ref<HTMLDivElement>;
  onNavigate?: (path: string) => void;
}) {
  if (failure === null) return null;
  const listed = failure.fieldErrors.filter((error) => labels[error.path] !== undefined);
  return (
    <div
      ref={summaryRef}
      tabIndex={-1}
      className={`rounded-control outline-offset-2 focus:outline-2 focus:outline-ring`}
    >
      <Alert variant="danger" title={t("account.form.errorTitle")}>
        {listed.length === 0 ? (
          <p>{failureText(t, failure)}</p>
        ) : (
          <ul className="mt-1 list-disc ps-5">
            {listed.map((error) => (
              <li key={`${error.path}-${error.code}`}>
                <a
                  href={`#${ids[error.path]}`}
                  onClick={(event) => {
                    // The sign-in modal's own handler has already revealed the field.
                    if (event.defaultPrevented) return;
                    // A new-tab or modified click keeps the browser's own behaviour.
                    if (
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    onNavigate?.(error.path);
                    if (revealField(ids[error.path])) event.preventDefault();
                  }}
                  className={`underline underline-offset-4 ${focusRing}`}
                >
                  {t("account.form.errorItem", {
                    field: labels[error.path] as string,
                    message: t(error.messageKey),
                  })}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Alert>
    </div>
  );
}

/** The message of one field's error, or `undefined`. */
export function fieldMessage(
  failure: Failure | null,
  path: string,
  t: Translator,
): string | undefined {
  const error = failure?.fieldErrors.find((candidate) => candidate.path === path);
  return error === undefined ? undefined : t(error.messageKey);
}

/** A labelled text input with its error and hint wired for assistive technology (`Field`), one place for all the forms. */
export function TextField({
  id,
  name,
  label,
  hint,
  failure,
  t,
  value,
  onValueChange,
  required = true,
  type,
  ...input
}: {
  id: string;
  name: string;
  label: string;
  hint?: string;
  failure: Failure | null;
  t: Translator;
  value: string;
  /** The new text; the input is passed too, for a field that formats as it is typed (its caret position). */
  onValueChange: (value: string, input: HTMLInputElement) => void;
  required?: boolean;
} & Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "id" | "name" | "value" | "onChange" | "required"
>) {
  const error = fieldMessage(failure, name, t);
  return (
    <Field
      id={id}
      label={label}
      required={required}
      {...(hint === undefined ? {} : { hint })}
      {...(error === undefined ? {} : { error })}
    >
      {(control) => {
        const props: InputHTMLAttributes<HTMLInputElement> = {
          ...control,
          name,
          value,
          onChange: (event) => onValueChange(event.currentTarget.value, event.currentTarget),
          ...input,
        };
        return type === "password" ? (
          <PasswordInput
            {...props}
            showLabel={t("account.password.show")}
            hideLabel={t("account.password.hide")}
          />
        ) : (
          <Input {...props} type={type} />
        );
      }}
    </Field>
  );
}
