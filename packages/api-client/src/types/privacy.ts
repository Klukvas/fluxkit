import type { ExportSavedAddress } from "./addresses.js";

// ---- personal data export (ADR 0033 decision 7; docs/contracts/personal-data-export.md)

export type ExportJsonValue =
  string | number | boolean | null | ExportJsonValue[] | { [key: string]: ExportJsonValue };

export type ExportJsonObject = Record<string, ExportJsonValue>;

/** `fluxkit.personal-data-export/v1`: keys and rules in `docs/contracts/personal-data-export.md`. */
export interface PersonalDataExport {
  format: "fluxkit.personal-data-export/v1";
  generatedAt: string;
  subject: { kind: "customer" | "email" };
  account: ExportJsonObject | null;
  /** Always present from ADR 0069 onward. Older v1 servers omit it. */
  addresses?: ExportSavedAddress[];
  orders: ExportJsonObject[];
  mail: ExportJsonObject[];
  /** Shared email blocks in verified address scope; internal IDs, event keys and repeated addresses are excluded. */
  emailSuppressions: {
    reason: "hard_bounce" | "complaint" | "unsubscribe" | "blocked";
    sourceProvider: string;
    firstSeenAt: string;
    lastSeenAt: string;
  }[];
  sessions: ExportJsonObject[];
  cart: ExportJsonObject | null;
  processors: { kind: "email" | "payment" | "shipping"; name: string }[];
}

/** `POST /store/account/delete`: the current password and an explicit confirmation. */
export interface DeleteAccountBody {
  password: string;
  confirm: true;
}
