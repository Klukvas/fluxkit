"use client";

import { Button, textStyles, type Translator } from "@fluxkit/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, type FormEvent, type Ref } from "react";
import type { Failure } from "../lib/failure";
import { registerFieldChecks } from "../lib/register-checks";
import { authHref, safeNextPath } from "../lib/safe-next";
import { FormErrorSummary, TextField } from "./form-parts";
import { useI18n } from "./i18n-provider";
import { AlreadySignedInView } from "./login-form";
import { useAccount } from "./session-provider";
import { LegalNotice, noticeLinks } from "./legal-notice";
import { useForm } from "./use-form";

export const REGISTER_FIELDS = ["email", "password"] as const;
const REQUIRED = REGISTER_FIELDS;

type RegisterField = (typeof REGISTER_FIELDS)[number];

export interface RegisterFormViewProps {
  t: Translator;
  values: Record<RegisterField, string>;
  fieldIds: Readonly<Record<RegisterField, string>>;
  onValueChange: (name: RegisterField, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  pending: boolean;
  failure: Failure | null;
  summaryRef: Ref<HTMLDivElement>;
  loginHref: string;
  inModal?: boolean;
  /** The Terms and Privacy notice pages for the information sentence above the button; omitted: no sentence. */
  noticeLinks?: { terms: string; privacy: string };
}

/**
 * Markup of the registration form. The password rules come from the API (12 to 128 characters, not the email) and are
 * stated as a hint and checked before sending together with the email's shape (`lib/register-checks.ts`, review D-06);
 * the API stays the judge, and its answer for each field is shown through `errors.field.*`.
 */
export function RegisterFormView({
  t,
  values,
  fieldIds,
  onValueChange,
  onSubmit,
  pending,
  failure,
  summaryRef,
  loginHref,
  inModal = false,
  noticeLinks: legalLinks,
}: RegisterFormViewProps) {
  const labels = {
    email: t("account.field.email"),
    password: t("account.field.password"),
  };
  const field = (name: RegisterField) => ({
    id: fieldIds[name],
    name,
    label: labels[name],
    failure,
    t,
    value: values[name],
    onValueChange: (value: string) => onValueChange(name, value),
  });
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-busy={pending}
      className="flex flex-col gap-4"
    >
      <h1 className={textStyles.pageTitle}>{t("account.register.title")}</h1>
      <FormErrorSummary
        failure={failure}
        t={t}
        labels={labels}
        ids={fieldIds}
        summaryRef={summaryRef}
      />
      <TextField
        {...field("email")}
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="off"
        spellCheck={false}
      />
      <TextField
        {...field("password")}
        type="password"
        autoComplete="new-password"
        hint={t("account.password.rules")}
        minLength={12}
        maxLength={128}
      />
      {legalLinks === undefined ? null : <LegalNotice t={t} kind="register" links={legalLinks} />}
      <Button type="submit" disabled={pending}>
        {pending ? t("account.register.submitting") : t("account.register.submit")}
      </Button>
      <p className="text-foreground">
        {t("account.register.haveAccount")}{" "}
        {/* Same as the login form's register link: replace only inside the slot, no prefetch (see there). */}
        <Link
          href={loginHref}
          replace={inModal}
          prefetch={false}
          className="underline underline-offset-4"
        >
          {t("account.register.login")}
        </Link>
      </p>
    </form>
  );
}

export function RegisterForm({
  next,
  inModal = false,
}: {
  next: string | undefined;
  inModal?: boolean;
}) {
  const { locale, t } = useI18n();
  const { state, store } = useAccount();
  const router = useRouter();
  const id = useId();
  const fieldIds = useMemo(() => ({ email: `${id}-email`, password: `${id}-password` }), [id]);
  const form = useForm<Record<RegisterField, string>>({
    initial: { email: "", password: "" },
    fieldOrder: REGISTER_FIELDS,
    fieldIds,
  });

  if (state.session.status === "signedIn") {
    return <AlreadySignedInView t={t} locale={locale} session={state.session} />;
  }
  return (
    <RegisterFormView
      t={t}
      values={form.values}
      fieldIds={fieldIds}
      onValueChange={form.setValue}
      pending={form.pending}
      failure={form.failure}
      summaryRef={form.summaryRef}
      loginHref={authHref(locale, "login", next)}
      inModal={inModal}
      noticeLinks={noticeLinks(locale)}
      onSubmit={(event) =>
        form.submit(event, {
          required: REQUIRED,
          leaves: true,
          // The email shape and the password rules are checked with the blank fields (review D-06).
          check: (values) => registerFieldChecks(values),
          run: async (values) => {
            const outcome = await store.register({
              email: values.email.trim(),
              password: values.password,
            });
            if (outcome.status === "ok") {
              router.replace(safeNextPath(next, locale));
              return null;
            }
            return outcome.status === "failed" ? outcome.failure : null;
          },
        })
      }
    />
  );
}
