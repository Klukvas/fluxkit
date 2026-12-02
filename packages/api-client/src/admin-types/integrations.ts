// ------------------------------------------------------------- integrations
// ADR 0058; every operation needs `integrations.manage` (owner only). A secret is write-only: no answer carries one.

export type AdminIntegrationKind = "email" | "payment" | "shipping";

/** `env`: set in the server environment (`envVariable`), read-only here. `set`: a value is stored. `not_set`: neither. */
export type AdminIntegrationSecretState = "not_set" | "set" | "env";

/** `disabled`: the server has no `SECRETS_ENCRYPTION_KEY`, so nothing can be saved. */
export type AdminIntegrationStorage = "ready" | "disabled";

export interface AdminIntegrationSecret {
  field: string;
  purpose: "outbound" | "webhook";
  /** The server variable that overrides the stored value when it is set. */
  envVariable: string;
  state: AdminIntegrationSecretState;
  /** Always null: no part of a secret is ever returned. */
  last4: null;
  /** The stored version, for `retireIntegrationSecret`; null when nothing is stored. */
  versionId: string | null;
  generation: number | null;
  savedAt: string | null;
  /** False: this server can no longer decrypt the stored value, enter it again. Null when nothing is stored. */
  keyAvailable: boolean | null;
  /**
   * `candidate`: saved, not used. `active`: new mail uses it. `draining`: turned off, bound mail can finish.
   * `revoked`: unusable. Null when nothing is stored.
   */
  versionState: "candidate" | "active" | "draining" | "revoked" | null;
}

export interface IntegrationResourceDependents {
  open: number;
  total: number;
  oldestOpenAt: string | null;
}
export type AdminIntegrationDependents =
  | { payments: IntegrationResourceDependents }
  | { shipments: IntegrationResourceDependents }
  | { emails: { pending: number; total: number } };

export interface AdminIntegrationVersion {
  id: string;
  purpose: "outbound" | "webhook";
  generation: number;
  state: "candidate" | "active" | "draining" | "revoked";
  environment: string;
  createdAt: string;
  /** Saved field names only; never values or suffixes. */
  fields: string[];
  dependents: AdminIntegrationDependents;
}

export interface AdminIntegrationEnvironments {
  values: string[];
  default: string;
  envVariable: string;
}

export type AdminIntegrationCheckCode =
  "ok" | "invalid_credentials" | "unavailable" | "rate_limited" | "not_supported";

export interface CheckAdminIntegrationBody {
  expectedRevision: number;
  versionId: string;
}

export interface AdminIntegrationCheck {
  versionId: string;
  code: AdminIntegrationCheckCode;
  checkedAt: string;
  retryAfterSeconds?: number;
}

export interface AdminIntegration {
  id: string;
  kind: AdminIntegrationKind;
  providerCode: string;
  /** True when new mail uses the stored outbound credential. */
  enabled: boolean;
  secrets: AdminIntegrationSecret[];
  /** At most 20 non-retired versions, including retained and revoked versions. */
  versions: AdminIntegrationVersion[];
  /** Absent means the fixed `default` environment, with no selector. */
  environments?: AdminIntegrationEnvironments;
  environmentSource: "env" | "store";
  environment: string;
  updatedAt: string;
}

export type AdminEmailRouteMode = "equal" | "resend";

export interface AdminIntegrationList {
  /** Rises with every integration change; send it back as `expectedRevision`. */
  revision: number;
  storage: AdminIntegrationStorage;
  /**
   * How stored Resend and Brevo share mail when the server is not choosing the provider.
   * `equal` alternates. `resend` starts every message with Resend.
   */
  emailRouteMode: AdminEmailRouteMode;
  items: AdminIntegration[];
}

export interface AdminEmailRoute {
  revision: number;
  emailRouteMode: AdminEmailRouteMode;
}

export interface SetAdminEmailRouteBody {
  mode: AdminEmailRouteMode;
  expectedRevision: number;
  /** The signed-in owner's current password, asked again for every change. */
  currentPassword: string;
}

export interface AdminIntegrationDetail {
  revision: number;
  storage: AdminIntegrationStorage;
  integration: AdminIntegration;
}

export interface PutAdminIntegrationSecretBody {
  expectedRevision: number;
  /** Omitted: current candidate environment, otherwise the manifest default. */
  environment?: string;
  /** The credential as the provider shows it. Stored encrypted; never returned. */
  value: string;
  /** The signed-in owner's current password, asked again for every change. */
  currentPassword: string;
}

export interface RetireAdminIntegrationSecretBody {
  expectedRevision: number;
  versionId: string;
  currentPassword: string;
}

export interface AdminIntegrationChangeBody {
  expectedRevision: number;
  currentPassword: string;
}

export interface AdminCodBankProfile {
  id: string;
  version: number;
  createdAt: string;
  contractNumber: string;
  merchantTaxId: string;
  iban: string;
  currency: "UAH";
}

export interface GetAdminCodBankProfileResult {
  profile: AdminCodBankProfile | null;
}

export interface PutAdminCodBankProfileBody {
  expectedVersion: number;
  currentPassword: string;
  contractNumber: string;
  merchantTaxId: string;
  iban: string;
  currency: "UAH";
}

export interface PutAdminCodBankProfileResult {
  profile: AdminCodBankProfile;
}
