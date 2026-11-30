import type {
  AdminIntegration,
  AdminIntegrationKind,
  AdminIntegrationSecret,
  AdminIntegrationStorage,
} from "@fluxkit/api-client";
import type { StatusTone } from "@fluxkit/ui";

/**
 * How the Integrations screen presents what the API answers (`docs/api/integrations.md`). Pure. The list is data: a
 * provider or a secret field this file does not know still renders, under its own code. No answer carries a secret, so
 * nothing here can show one.
 */

/** The kinds in the order of the screen's sections. */
export const INTEGRATION_KINDS = [
  "email",
  "payment",
  "shipping",
] as const satisfies readonly AdminIntegrationKind[];

/** Provider codes with a translated name (`intg.provider.<code>`); any other code is shown as it is. */
export const KNOWN_PROVIDER_CODES = [
  "resend",
  "brevo",
  "monobank",
  "liqpay",
  "wayforpay",
  "nova_post",
  "fake",
] as const;

/** Secret fields with a translated label (`intg.field.<field>`); any other field is shown by its name. */
export const KNOWN_SECRET_FIELDS = [
  "api_key",
  "webhook_secret",
  "token",
  "public_key",
  "private_key",
  "merchant_account",
  "secret_key",
] as const;

/** A label that is either a message key or, for a code the screen does not know, the code itself. */
export type Label = { key: string } | { text: string };

export function providerLabel(code: string): Label {
  return (KNOWN_PROVIDER_CODES as readonly string[]).includes(code)
    ? { key: `intg.provider.${code}` }
    : { text: code };
}

export function secretFieldLabel(field: string): Label {
  return (KNOWN_SECRET_FIELDS as readonly string[]).includes(field)
    ? { key: `intg.field.${field}` }
    : { text: field };
}

export interface IntegrationGroup {
  kind: AdminIntegrationKind;
  items: AdminIntegration[];
}

/** The providers by kind, in the order of `INTEGRATION_KINDS`, each group by provider code; empty kinds are left out. */
export function groupByKind(items: readonly AdminIntegration[]): IntegrationGroup[] {
  return INTEGRATION_KINDS.map((kind) => ({
    kind,
    items: items
      .filter((item) => item.kind === kind)
      .sort((a, b) => a.providerCode.localeCompare(b.providerCode, "en")),
  })).filter((group) => group.items.length > 0);
}

export interface SecretView {
  statusKey: string;
  tone: StatusTone;
  /** The server variable that holds the value, named only while it does (`env`). */
  envVariable: string | null;
  /** When the stored value was saved; null without a stored value. */
  savedAt: string | null;
  /** The server can no longer decrypt the stored value: it has to be entered again. */
  needsReentry: boolean;
  /** `null`: no enter control at all (the server environment decides the value). */
  enter: { mode: "enter" | "replace"; disabled: boolean } | null;
  /** A candidate a "Remove" would retire. An active or draining version is revoked, not removed. */
  removableVersionId: string | null;
  /** An active or draining version a "Revoke" would end. */
  revocableVersionId: string | null;
}

export interface ProviderRuntime {
  /** A complete candidate, or a disabled payment provider with its retained generation. */
  turnOn: boolean;
  /** An enabled email or payment provider. */
  turnOff: boolean;
}

/**
 * One secret as the screen shows it. A value set on the server is read-only here, but a version stored earlier can still
 * be removed. With storage `disabled` nothing can be saved (the control stays, disabled, so the reason next to it makes
 * sense); removing needs no encryption key.
 */
export function secretView(
  secret: AdminIntegrationSecret,
  storage: AdminIntegrationStorage,
): SecretView {
  const stored = secret.versionId !== null;
  const versionState = stored ? secret.versionState : null;
  return {
    statusKey:
      versionState === null || versionState === "candidate"
        ? `intg.state.${secret.state}`
        : `intg.state.${versionState}`,
    tone:
      secret.state === "env" || versionState === "active"
        ? "success"
        : secret.state === "not_set" || versionState === "revoked"
          ? "neutral"
          : "warning",
    envVariable: secret.state === "env" ? secret.envVariable : null,
    savedAt: stored ? secret.savedAt : null,
    needsReentry: secret.keyAvailable === false,
    enter:
      secret.state === "env"
        ? null
        : { mode: stored ? "replace" : "enter", disabled: storage === "disabled" },
    removableVersionId: versionState === "candidate" ? secret.versionId : null,
    revocableVersionId:
      versionState === "active" || versionState === "draining" ? secret.versionId : null,
  };
}

/** Payment activation and rotation use the same owner-confirmed lifecycle as email. Shipping is not ready yet. */
export function providerRuntime(
  integration: AdminIntegration,
  storage: AdminIntegrationStorage,
): ProviderRuntime {
  const outbound = integration.secrets.filter((secret) => secret.purpose === "outbound");
  const runtimeReady = ["email", "payment", "shipping"].includes(integration.kind);
  const sameVersion = new Set(outbound.map((secret) => secret.versionId)).size === 1;
  return {
    turnOn:
      runtimeReady &&
      (integration.kind !== "email" || !integration.enabled) &&
      storage === "ready" &&
      outbound.length > 0 &&
      sameVersion &&
      outbound.every(
        (secret) =>
          secret.state === "set" &&
          secret.keyAvailable !== false &&
          (secret.versionState === "candidate" ||
            (integration.kind !== "email" &&
              !integration.enabled &&
              secret.versionState === "draining")),
      ),
    turnOff: runtimeReady && integration.enabled,
  };
}
