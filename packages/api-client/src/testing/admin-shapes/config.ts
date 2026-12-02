// Admin API shapes of the config and the media upload. Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type { AdminConfig, AdminMediaUpload } from "../../admin-types.js";
import type { Shape } from "../shape.js";

export const config: Shape<AdminConfig> = {
  object: {
    defaultLocale: "string",
    locales: { array: "string" },
    shopCurrency: "string",
    currencyExponent: "integer",
    supportedCurrencies: { array: { object: { code: "string", exponent: "integer" } } },
    pricesIncludeTax: "boolean",
    lowStockThreshold: "integer",
    emailDelivery: "boolean",
    onlinePayment: "boolean",
    search: "boolean",
    features: { array: "string" },
    media: {
      object: {
        uploadsEnabled: "boolean",
        maxBytes: "integer",
        contentTypes: { array: "string" },
      },
    },
  },
};

export const mediaUpload: Shape<AdminMediaUpload> = {
  object: {
    id: "string",
    url: "string",
    contentType: { enum: ["image/jpeg", "image/png", "image/webp"] },
    byteSize: "integer",
    width: "integer",
    height: "integer",
    createdAt: "string",
  },
};
