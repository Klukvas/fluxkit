import {
  Alert,
  Button,
  Dialog,
  Field,
  Input,
  LiveRegion,
  PasswordInput,
  Skeleton,
  type Translator,
} from "@fluxkit/ui";
import { useEffect, useRef, type InputHTMLAttributes } from "react";
import {
  PROFILE_FIELDS,
  type ProfileFeedback,
  type ProfileField,
  type ProfileStage,
  type ProfileValues,
} from "./cod-bank-profile-state";

type ProfileViewProps = {
  t: Translator;
  stage: ProfileStage;
  values: ProfileValues;
  onChange: (field: ProfileField, value: string) => void;
  onClose: () => void;
  onReload: () => void;
  onSubmit: () => void;
};

function feedbackText(t: Translator, feedback: ProfileFeedback): string {
  if (feedback.kind === "rateLimited") {
    return feedback.minutes === null
      ? t("intg.refusal.rateLimited")
      : t("intg.refusal.rateLimitedWait", { minutes: feedback.minutes });
  }
  if (feedback.kind === "stepUp") {
    return feedback.minutes === null
      ? t("intg.refusal.step_up_unavailable")
      : t("intg.codProfile.stepUpWait", { minutes: feedback.minutes });
  }
  return t(`intg.codProfile.${feedback.kind}`);
}

function ProfileStatus({ t, stage }: Pick<ProfileViewProps, "t" | "stage">) {
  switch (stage.kind) {
    case "ready":
      return (
        <>
          {stage.notice ? (
            <Alert variant="warning">{t(`intg.codProfile.${stage.notice}Read`)}</Alert>
          ) : null}
          <p className="tabular-nums">
            {stage.version === 0
              ? t("intg.codProfile.empty")
              : t("intg.codProfile.version", { version: stage.version })}
          </p>
          {stage.feedback ? (
            <Alert variant="danger">{feedbackText(t, stage.feedback)}</Alert>
          ) : null}
        </>
      );
    case "saving":
      return <p>{t("intg.codProfile.saving")}</p>;
    case "loading":
      return <p>{t(stage.notice === "stale" ? "intg.codProfile.stale" : "status.loading")}</p>;
    case "saved":
      return (
        <Alert variant="success">{t("intg.codProfile.saved", { version: stage.version })}</Alert>
      );
    case "readFailed":
      return (
        <Alert variant="danger">
          {stage.notice ? <p>{t(`intg.codProfile.${stage.notice}`)}</p> : null}
          <p>{t("intg.codProfile.readFailed")}</p>
        </Alert>
      );
    default:
      return <Alert variant="danger">{t(`intg.codProfile.${stage.kind}`)}</Alert>;
  }
}

function ProfileFields({
  t,
  stage,
  values,
  onChange,
}: Pick<ProfileViewProps, "t" | "values" | "onChange"> & {
  stage: Extract<ProfileStage, { kind: "ready" | "saving" }>;
}) {
  const busy = stage.kind === "saving";
  const feedback = stage.kind === "ready" ? stage.feedback : undefined;
  return (
    <>
      {PROFILE_FIELDS.map((field) => {
        const password = field === "currentPassword";
        const error =
          feedback?.kind === "password" && password
            ? t("intg.codProfile.password")
            : feedback?.kind === "invalid" && feedback.fields.includes(field)
              ? t("intg.codProfile.fieldInvalid")
              : undefined;
        return (
          <Field
            key={field}
            id={`cod-profile-${field}`}
            required
            label={t(`intg.codProfile.${field}`)}
            error={error}
          >
            {(control) => {
              const props: InputHTMLAttributes<HTMLInputElement> = {
                ...control,
                inputMode: field === "merchantTaxId" ? "numeric" : undefined,
                autoComplete: "off",
                autoCapitalize: "off",
                autoCorrect: "off",
                spellCheck: false,
                value: values[field],
                disabled: busy,
                onChange: (event) => onChange(field, event.target.value),
              };
              return password ? (
                <PasswordInput
                  {...props}
                  showLabel={t("common.password.show")}
                  hideLabel={t("common.password.hide")}
                />
              ) : (
                <Input {...props} />
              );
            }}
          </Field>
        );
      })}
      <p>{t("intg.codProfile.currency", { currency: "UAH" })}</p>
    </>
  );
}

export function CodBankProfileView({
  t,
  stage,
  values,
  onChange,
  onClose,
  onReload,
  onSubmit,
}: ProfileViewProps) {
  const status = useRef<HTMLDivElement>(null);
  const busy = stage.kind === "saving";
  const editing = stage.kind === "ready" || stage.kind === "saving";
  const canReload = stage.kind === "readFailed" || stage.kind === "unknownOutcome";
  useEffect(() => {
    if (stage.kind !== "loading" && stage.kind !== "saving") status.current?.focus();
  }, [stage]);
  return (
    <Dialog
      open
      title={t("intg.codProfile.open")}
      description={t("intg.codProfile.stubOnly")}
      onClose={onClose}
      dismissible={!busy}
    >
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (stage.kind === "ready") onSubmit();
        }}
        className="flex flex-col gap-4"
      >
        <div ref={status} tabIndex={-1} aria-busy={stage.kind === "loading" || busy || undefined}>
          <LiveRegion>
            <ProfileStatus t={t} stage={stage} />
          </LiveRegion>
        </div>
        {stage.kind === "loading"
          ? PROFILE_FIELDS.map((field) => <Skeleton key={field} className="h-11 w-full" />)
          : null}
        {editing ? <ProfileFields t={t} stage={stage} values={values} onChange={onChange} /> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            {t("intg.dialog.cancel")}
          </Button>
          {canReload ? (
            <Button type="button" onClick={onReload}>
              {t("intg.codProfile.reload")}
            </Button>
          ) : null}
          {editing ? (
            <Button type="submit" disabled={busy}>
              {t("intg.codProfile.save")}
            </Button>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
