// Admin API shapes of integrations. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";

export const integration: Shape<Admin.AdminIntegration> = {
  object: {
    id: "string",
    kind: { enum: ["email", "payment", "shipping"] },
    providerCode: "string",
    enabled: "boolean",
    secrets: {
      array: {
        object: {
          field: "string",
          purpose: { enum: ["outbound", "webhook"] },
          envVariable: "string",
          state: { enum: ["not_set", "set", "env"] },
          last4: "null",
          versionId: { nullable: "string" },
          generation: { nullable: "integer" },
          savedAt: { nullable: "string" },
          keyAvailable: { nullable: "boolean" },
          versionState: { nullable: { enum: ["candidate", "active", "draining", "revoked"] } },
        },
      },
    },
    versions: {
      array: {
        object: {
          id: "string",
          purpose: { enum: ["outbound", "webhook"] },
          generation: "integer",
          state: { enum: ["candidate", "active", "draining", "revoked"] },
          environment: "string",
          createdAt: "string",
          fields: { array: "string" },
          dependents: {
            oneOf: [
              {
                object: {
                  payments: {
                    object: {
                      open: "integer",
                      total: "integer",
                      oldestOpenAt: { nullable: "string" },
                    },
                  },
                },
              },
              {
                object: {
                  shipments: {
                    object: {
                      open: "integer",
                      total: "integer",
                      oldestOpenAt: { nullable: "string" },
                    },
                  },
                },
              },
              { object: { emails: { object: { pending: "integer", total: "integer" } } } },
            ],
          },
        },
      },
    },
    environmentSource: { enum: ["env", "store"] },
    environment: "string",
    environments: {
      optional: {
        object: {
          values: { array: "string" },
          default: "string",
          envVariable: "string",
        },
      },
    },
    updatedAt: "string",
  },
};
export const integrationStorage = { enum: ["ready", "disabled"] } as const;
export const integrationList: Shape<Admin.AdminIntegrationList> = {
  object: {
    revision: "integer",
    storage: integrationStorage,
    emailRouteMode: { enum: ["equal", "resend"] },
    items: { array: integration },
  },
};
export const emailRoute: Shape<Admin.AdminEmailRoute> = {
  object: { revision: "integer", emailRouteMode: { enum: ["equal", "resend"] } },
};
export const integrationDetail: Shape<Admin.AdminIntegrationDetail> = {
  object: { revision: "integer", storage: integrationStorage, integration },
};

const codBankProfile: Shape<Admin.AdminCodBankProfile> = {
  object: {
    id: "string",
    version: "integer",
    createdAt: "string",
    contractNumber: "string",
    merchantTaxId: "string",
    iban: "string",
    currency: { enum: ["UAH"] },
  },
};

export const getCodBankProfile: Shape<Admin.GetAdminCodBankProfileResult> = {
  object: { profile: { nullable: codBankProfile } },
};
export const putCodBankProfile: Shape<Admin.PutAdminCodBankProfileResult> = {
  object: { profile: codBankProfile },
};
