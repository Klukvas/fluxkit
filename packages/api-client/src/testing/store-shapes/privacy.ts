import { exportSavedAddress } from "./addresses.js";
// Store API shapes of the personal data export. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type { PersonalDataExport } from "../../types.js";
import type { Shape } from "../shape.js";

const exportRecord = { record: "any" } as const;
export const personalDataExport: Shape<
  PersonalDataExport & Required<Pick<PersonalDataExport, "addresses">>
> = {
  object: {
    format: { enum: ["fluxkit.personal-data-export/v1"] },
    generatedAt: "string",
    subject: { object: { kind: { enum: ["customer", "email"] } } },
    account: { nullable: exportRecord },
    addresses: { array: exportSavedAddress },
    orders: { array: exportRecord },
    mail: { array: exportRecord },
    emailSuppressions: {
      array: {
        object: {
          reason: { enum: ["hard_bounce", "complaint", "unsubscribe", "blocked"] },
          sourceProvider: "string",
          firstSeenAt: "string",
          lastSeenAt: "string",
        },
      },
    },
    sessions: { array: exportRecord },
    cart: { nullable: exportRecord },
    processors: {
      array: {
        object: { kind: { enum: ["email", "payment", "shipping"] }, name: "string" },
      },
    },
  },
};
