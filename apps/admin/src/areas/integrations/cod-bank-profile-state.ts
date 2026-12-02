import type { AdminCodBankProfile } from "@fluxkit/api-client";
import type { WriteOutcome } from "../../lib/run-write";
import { retryAfterMinutes } from "../../lib/retry-after";

export const PROFILE_FIELDS = [
  "contractNumber",
  "merchantTaxId",
  "iban",
  "currentPassword",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export type ProfileValues = Record<ProfileField, string>;
export const BLANK_PROFILE: ProfileValues = {
  contractNumber: "",
  merchantTaxId: "",
  iban: "",
  currentPassword: "",
};

export function profileValues(profile: AdminCodBankProfile | null): ProfileValues {
  if (profile === null) return BLANK_PROFILE;
  const { contractNumber, merchantTaxId, iban } = profile;
  return { contractNumber, merchantTaxId, iban, currentPassword: "" };
}

type Correction = { kind: "invalid"; fields: readonly ProfileField[] };
export type ProfileFeedback =
  | Correction
  | { kind: "rateLimited" | "stepUp"; minutes: number | null }
  | { kind: "password" | "refused" };
export type ProfileReadNotice = "stale" | "unknownOutcome";

export type ProfileStage =
  | { kind: "loading" | "readFailed"; notice?: ProfileReadNotice }
  | { kind: "ready"; version: number; notice?: ProfileReadNotice; feedback?: ProfileFeedback }
  | { kind: "saving" }
  | { kind: "saved"; version: number }
  | { kind: "unknownOutcome" | "exhausted" | "denied" };

export function requiredProfileFields(values: ProfileValues): ProfileField[] {
  return PROFILE_FIELDS.filter((field) =>
    field === "currentPassword" ? values[field] === "" : values[field].trim() === "",
  );
}

export function profileWriteResult(
  result: Exclude<WriteOutcome<{ profile: AdminCodBankProfile }>, { kind: "aborted" }>,
  version: number,
): ProfileStage {
  if (result.kind === "ok") return { kind: "saved", version: result.data.profile.version };
  if (result.kind === "unknown") return { kind: "unknownOutcome" };
  const { status, problem, retryAfter } = result;
  if (status === 409 && problem.rule === "cod_bank_profile_version_stale")
    return { kind: "loading", notice: "stale" };
  if (status === 409 && problem.rule === "cod_bank_profile_version_exhausted")
    return { kind: "exhausted" };
  function correct(feedback: ProfileFeedback): ProfileStage {
    return { kind: "ready", version, feedback };
  }
  if (status === 403 && problem.rule === "current_password_incorrect")
    return correct({ kind: "password" });
  if (status === 401 || status === 403) return { kind: "denied" };
  if (status === 429)
    return correct({ kind: "rateLimited", minutes: retryAfterMinutes(retryAfter) });
  if (status === 503 && problem.rule === "step_up_unavailable")
    return correct({ kind: "stepUp", minutes: retryAfterMinutes(retryAfter) });
  if (status >= 500) return { kind: "unknownOutcome" };
  if (status === 400 && problem.code === "validation_failed") {
    const fields = PROFILE_FIELDS.filter((field) =>
      problem.errors?.some((issue) => issue.path === field),
    );
    return correct({ kind: "invalid", fields });
  }
  return correct({ kind: "refused" });
}
