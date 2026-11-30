// ------------------------------------------------------------------- config

export interface AdminSupportedCurrency {
  code: string;
  /** Decimal places of the currency's minor unit (0 for JPY, 2 for UAH, 3 for KWD). */
  exponent: number;
}

export interface AdminConfig {
  defaultLocale: string;
  locales: string[];
  shopCurrency: string;
  currencyExponent: number;
  supportedCurrencies: AdminSupportedCurrency[];
  pricesIncludeTax: boolean;
  lowStockThreshold: number;
  /** False when no email provider is configured (`EMAIL_PROVIDER=none`): the Email area shows setup steps, no actions. */
  emailDelivery: boolean;
  /** False when no payment provider is enabled (`PAYMENT_PROVIDERS_ENABLED` empty): no online payment, orders are paid by hand. */
  onlinePayment: boolean;
  /** False with `SEARCH_ENABLED=false`: the admin search routes answer 404, the Search area shows setup steps. */
  search: boolean;
  /** The optional features enabled on the API (`FEATURES_ENABLED`), sorted; show a feature's screens only when listed (ADR 0049). */
  features: string[];
  media: AdminMediaConfig;
}

/** The upload limits of the server (ADR 0028), so the SPA can mirror them and hide the controls when uploads are off. */
export interface AdminMediaConfig {
  /** False with `MEDIA_STORAGE_DRIVER=none`: the upload route answers 503 `uploads_disabled`. */
  uploadsEnabled: boolean;
  /** `MEDIA_MAX_BYTES`: the largest file the upload route accepts. */
  maxBytes: number;
  /** The image types an upload may have; decided by content, not by file name. */
  contentTypes: string[];
}

/** The type of a stored upload: always the re-encoded output's, never the uploaded file's. */
export type AdminMediaContentType = "image/jpeg" | "image/png" | "image/webp";

/** The `201` answer of `POST /admin/media/uploads`: put `url` into a product media list or a brand logo. */
export interface AdminMediaUpload {
  id: string;
  url: string;
  contentType: AdminMediaContentType;
  /** Bytes of the stored file. */
  byteSize: number;
  width: number;
  height: number;
  createdAt: string;
}
