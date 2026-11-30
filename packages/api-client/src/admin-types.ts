/**
 * Hand-written request and response types of the admin API (`/admin/*`).
 *
 * Same rules as `types.ts`: written by hand because the generator does not accept the pinned TypeScript, and compared
 * with `docs/api/openapi.json` by `admin-contract.spec.ts` (keys, required keys, nullability, enums, arrays, unions).
 * Money is an integer in minor units with a currency code, ids are strings (UUIDs), instants are ISO 8601 strings.
 * Types shared with the store client (`Money`, `Address`, `OrderStatus`, `OrderContact`, `ProblemDetails`) live in
 * `types.ts`. When the API changes, change `docs/api/openapi.json` and this file in the same commit.
 */

import type {
  Address,
  Money,
  OrderContact,
  OrderDiscount,
  OrderDiscountTotals,
  OrderPickupPoint,
  OrderStatus,
  ShipmentStatus,
  ShippingMethodKind,
  ShippingPayer,
} from "./types.js";

/** Any JSON value. The API validates attribute values and attribute validation rules against the attribute's input type. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = Record<string, JsonValue>;

/** Translated text: locale code to text. The default locale is required where the API says so. */
export type LocalizedText = Record<string, string>;

/** A page of a list: `total` counts all matches, `limit` and `offset` echo the applied paging. */
export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

// ------------------------------------------------------------ auth and users

export type AdminRole = "owner" | "manager" | "viewer";

export type AdminPermission =
  | "catalog.read"
  | "catalog.write"
  | "catalog.publish"
  | "users.manage"
  | "orders.read"
  | "orders.write"
  | "customers.read"
  | "customers.write"
  | "shipping.manage"
  | "email.manage"
  | "payments.refund"
  | "privacy.manage"
  | "integrations.manage";

export interface AdminLoginBody {
  email: string;
  password: string;
}

/** The user as the session endpoints answer. */
export interface AdminSessionUser {
  id: string;
  email: string;
  role: AdminRole;
  isActive: boolean;
  lastLoginAt: string | null;
}

export interface AdminLoginResult {
  user: AdminSessionUser;
}

export interface AdminMe {
  user: AdminSessionUser;
  permissions: AdminPermission[];
}

export interface AdminChangePasswordBody {
  currentPassword: string;
  newPassword: string;
}

export interface AdminUser extends AdminSessionUser {
  createdAt: string;
  updatedAt: string;
}

export type AdminUserList = Paginated<AdminUser>;

export interface CreateAdminUserBody {
  email: string;
  role: AdminRole;
  password: string;
  /** The signed-in admin's own password. Required when the new role is `owner` (ADR 0058). */
  currentPassword?: string;
}

export interface UpdateAdminUserBody {
  role?: AdminRole;
  isActive?: boolean;
  /** Required when the change promotes somebody to owner or reactivates an inactive owner (ADR 0058). */
  currentPassword?: string;
}

export interface ResetAdminUserPasswordBody {
  newPassword: string;
  /** Required when the target is an owner, the signed-in admin themselves included (ADR 0058). */
  currentPassword?: string;
}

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

// ---------------------------------------------------------------- customers

export interface AdminCustomerSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminCustomer extends AdminCustomerSummary {
  phone: string | null;
  isLocked: boolean;
  orderCount: number;
  updatedAt: string;
}

export type AdminCustomerList = Paginated<AdminCustomerSummary>;

export interface UpdateAdminCustomerBody {
  isActive: boolean;
}

// ---------------------------------------------------- inventory and locations

export interface AdminInventoryLevel {
  locationId: string;
  locationCode: string;
  onHand: number;
  reserved: number;
  available: number;
}

/** Stock of one variant: one level per location and the sum of what can be sold. */
export interface AdminVariantInventory {
  variantId: string;
  trackInventory: boolean;
  allowBackorder: boolean;
  levels: AdminInventoryLevel[];
  totalAvailable: number;
}

export interface AdminProductInventory {
  items: AdminVariantInventory[];
}

export type StockMovementKind = "receipt" | "adjustment" | "sale" | "return";

/** The kinds a person can book by hand (`sale` is written by orders only). */
export type StockAdjustmentKind = "receipt" | "adjustment" | "return";

export interface AdminStockMovement {
  id: string;
  variantId: string;
  locationId: string;
  locationCode: string;
  kind: StockMovementKind;
  delta: number;
  onHandAfter: number;
  reason: string | null;
  reference: string | null;
  actorId: string | null;
  createdAt: string;
}

export type AdminStockMovementList = Paginated<AdminStockMovement>;

export interface AdjustInventoryBody {
  locationId?: string;
  /** Relative change. Exactly one of `delta` and `setOnHand` is allowed. */
  delta?: number;
  setOnHand?: number;
  kind: StockAdjustmentKind;
  reason?: string | null;
  reference?: string | null;
}

export interface AdjustInventoryResult {
  level: AdminInventoryLevel;
  movement: AdminStockMovement;
}

export type ReservationStatus = "active" | "committed" | "released" | "expired";

export interface AdminReservation {
  status: ReservationStatus;
  quantity: number;
  expiresAt: string;
  reference: string | null;
  orderId: string | null;
  locationCode: string;
  createdAt: string;
}

export type AdminReservationList = Paginated<AdminReservation>;

export interface AdminLocation {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
}

export interface AdminLocationList {
  items: AdminLocation[];
}

// ------------------------------------------------------------------- orders

export interface AdminOrderSummary extends OrderDiscountTotals {
  paymentMethod?: string | null;
  id: string;
  number: string;
  status: OrderStatus;
  placedAt: string;
  expiresAt: string;
  total: Money;
  currency: string;
  customerId: string | null;
  /** Null once the contact data of the order was erased (ADR 0033). */
  email: string | null;
  itemCount: number;
  /** Signed (zero or negative), as the order's. */
  discountTotal: Money;
  /** Zero or one entry, as the order's. */
  discounts: AdminOrderDiscount[];
}

/** An order's discount snapshot as the admin sees it: the store shape plus the definition's id and revision. */
export interface AdminOrderDiscount extends OrderDiscount {
  /** The definition's id in its feature; no foreign key, the definition may be gone. */
  sourceId: string;
  revision: number;
}

export type AdminOrderList = Paginated<AdminOrderSummary>;

/** Status and quantity only; the API never answers a reservation id, a location or a stock figure here. */
export interface AdminOrderItemReservation {
  status: string;
  quantity: number;
}

/** A line as it was at purchase time: titles are snapshots in every locale. */
export interface AdminOrderItem {
  position: number;
  productId: string | null;
  variantId: string | null;
  sku: string;
  productTitle: LocalizedText;
  variantTitle: LocalizedText | null;
  optionValues: { option: LocalizedText; value: LocalizedText }[];
  imageUrl: string | null;
  unitPrice: Money;
  compareAtAmount: number | null;
  quantity: number;
  lineTotal: Money;
  /** This line's share of the merchandise discount (positive; zero without one); `null` when unavailable (legacy). */
  discountAmount: Money | null;
  /** `lineTotal` minus `discountAmount`, informational; `null` as `discountAmount`. */
  paidLineTotal: Money | null;
  requiresShipping: boolean;
  reservations: AdminOrderItemReservation[];
}

export interface AdminOrderAdjustment {
  kind: string;
  code: string;
  label: LocalizedText;
  amount: Money;
  includedInPrice: boolean;
  source: string | null;
}

export type OrderActorType = "customer" | "guest" | "admin" | "system";

export interface AdminOrderHistoryEntry {
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: OrderActorType;
  actorAdminId: string | null;
  reason: string | null;
  at: string;
}

/** One display rule (discounts plan 11): gross lines + gross shipping + `discountTotal` (signed) = `total`. */
export interface AdminOrder extends OrderDiscountTotals {
  paymentMethod?: string | null;
  id: string;
  number: string;
  status: OrderStatus;
  locale: string;
  currency: string;
  customerId: string | null;
  isGuest: boolean;
  contact: OrderContact;
  /** ISO 8601: when the contact data was anonymised; null for a live contact. */
  contactErasedAt: string | null;
  shippingAddress: Address | null;
  billingAddress: Address | null;
  items: AdminOrderItem[];
  subtotal: Money;
  shippingTotal: Money;
  discountTotal: Money;
  taxTotal: Money;
  total: Money;
  adjustments: AdminOrderAdjustment[];
  /** Zero or one entry: empty without a discount and for an order placed before discount snapshots. */
  discounts: AdminOrderDiscount[];
  /** The shipping snapshot of the checkout; `null` for an order placed without a shipping method. */
  shipping: AdminOrderShipping | null;
  /** The carrier waybills of the order, oldest first (at most one active). */
  shipments: AdminShipment[];
  /** The online payment attempts of the order, oldest first (ADR 0032); empty when none was made. */
  payments: AdminPayment[];
  history: AdminOrderHistoryEntry[];
  placedAt: string;
  expiresAt: string;
  paidAt: string | null;
  fulfilledAt: string | null;
  cancelledAt: string | null;
  expiredAt: string | null;
  cancellationReason: string | null;
  paymentReference: string | null;
}

/** The shipping snapshot of an order as the admin sees it: every locale of the title, the method link. */
export interface AdminOrderShipping {
  /** Null once the method was deleted (the snapshot stays). */
  methodId: string | null;
  methodCode: string;
  kind: ShippingMethodKind;
  providerCode: string | null;
  amount: Money;
  payer: ShippingPayer;
  estimatedCarrierAmount: Money | null;
  destination: OrderPickupPoint | null;
  providerService: string | null;
  title: Record<string, string>;
  /** The discount on the shop's charge (positive, zero without one); `null` when unavailable (legacy). */
  discountAmount: Money | null;
  /** `amount` minus `discountAmount`, informational; `null` as `discountAmount`. */
  shippingPayableTotal: Money | null;
}

// ------------------------------------------------------------------ payments

export type PaymentAttemptStatus =
  | "creating"
  | "awaiting_customer"
  | "processing"
  | "succeeded"
  | "failed"
  | "expired"
  | "invalidated"
  | "create_unknown";

export type PaymentRefundStatus = "requested" | "processing" | "succeeded" | "failed" | "unknown";

export type PaymentRefundReason =
  "admin" | "late_payment" | "duplicate_payment" | "amount_mismatch";

export type PaymentOrderOutcome =
  "applied" | "already_paid" | "order_not_payable" | "amount_mismatch" | "reference_conflict";

export type PaymentAttentionCode =
  | "late_payment"
  | "duplicate_payment"
  | "amount_mismatch"
  | "fact_not_bound"
  | "unknown_provider_status"
  | "unexpected_provider_status"
  | "external_reversal"
  | "refund_failed"
  | "refund_mismatch"
  | "reconcile_gave_up";

export type PaymentEventSource = "webhook" | "poll" | "create" | "admin" | "system";

export interface AdminPaymentRefund {
  /** Also the idempotency reference sent to the provider. */
  id: string;
  amount: Money;
  /** `requested`: not sent yet (job 11 sends it). `unknown`: the answer was lost; never sent again. */
  status: PaymentRefundStatus;
  reason: PaymentRefundReason;
  /** Null for an automatic refund. */
  note: string | null;
  actorAdminId: string | null;
  /** The provider's code of a failed refund, never text. */
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPaymentHistoryEntry {
  source: PaymentEventSource;
  fromStatus: PaymentAttemptStatus | null;
  toStatus: PaymentAttemptStatus | null;
  /** The provider's raw status word of a fact. */
  providerStatus: string | null;
  providerModifiedAt: string | null;
  applied: boolean;
  failureCode: string | null;
  actorAdminId: string | null;
  /** An admin action without a status change. */
  action: "attention_cleared" | null;
  at: string;
}

/**
 * A payment attempt as the admin sees it (ADR 0032). No page URL; card data is the system and the last four digits only.
 * `refundableAmount` is what a new refund may take (the amount less every refund that is not `failed` and less money the
 * provider returned outside the shop).
 */
export interface AdminPayment {
  id: string;
  providerCode: string;
  providerPaymentId: string | null;
  status: PaymentAttemptStatus;
  amount: Money;
  finalAmount: Money | null;
  refundedAmount: Money;
  refundableAmount: Money;
  providerStatus: string | null;
  providerModifiedAt: string | null;
  failureCode: string | null;
  orderOutcome: PaymentOrderOutcome | null;
  needsAttention: boolean;
  /** Kept after an admin cleared the item. */
  attentionCode: PaymentAttentionCode | null;
  card: { system: string; last4: string } | null;
  createdBy: "customer" | "guest" | "admin";
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  nextCheckAt: string | null;
  refunds: AdminPaymentRefund[];
  history: AdminPaymentHistoryEntry[];
}

export interface AdminPaymentList {
  items: AdminPayment[];
}

export interface AdminPaymentPage {
  items: { orderId: string; orderNumber: string; payment: AdminPayment }[];
  /** Full filtered count, independent of cursor and limit; read separately from the page. */
  total: number;
  limit: number;
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

/** A full or partial refund; never more than `refundableAmount` (the API decides under a lock). */
export interface RefundAdminPaymentBody {
  amount: Money;
  /** Why the money is returned; trimmed, 1 to 500 characters. */
  note: string;
}

/** `refund.status` as the provider left it: `succeeded`, `processing`, `failed`, `requested` or `unknown`. */
export interface AdminRefundResult {
  refund: AdminPaymentRefund;
  payment: AdminPayment;
}

// ----------------------------------------------------------------- shipments

export type ShipmentPayer = "sender" | "recipient";
export type ShipmentActorType = "admin" | "system";

export interface AdminShipmentHistoryEntry {
  fromStatus: ShipmentStatus | null;
  toStatus: ShipmentStatus;
  /** The raw carrier code that caused the change; null for an admin action without a carrier answer. */
  carrierStatusCode: string | null;
  actorType: ShipmentActorType;
  actorAdminId: string | null;
  at: string;
}

/**
 * A carrier waybill of an order (ADR 0029 decision 10). No recipient name or phone, no carrier text. `unknown`: the
 * carrier's answer to the creation was lost; never create again, call `reconcileShipment`.
 */
export interface AdminShipment {
  id: string;
  status: ShipmentStatus;
  providerCode: string;
  providerService: string | null;
  trackingNumber: string | null;
  carrierStatusCode: string | null;
  carrierStatusAt: string | null;
  clientReference: string;
  declaredValue: Money;
  /** Informational, never charged. */
  carrierCost: Money | null;
  payer: ShipmentPayer;
  weightGrams: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  seats: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt: string | null;
  deliveredAt: string | null;
  nextTrackAt: string | null;
  history: AdminShipmentHistoryEntry[];
}

export interface AdminShipmentList {
  items: AdminShipment[];
}

/** One parcel per waybill. The recipient is read from the order, never sent. */
export interface CreateAdminShipmentBody {
  weightGrams: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  /** Cargo description for the carrier; trimmed, 1 to 200 characters. */
  description: string;
  /** In the order currency; missing means the order subtotal. */
  declaredValue?: Money;
  /** Missing: `recipient` for a method paid on delivery, else `sender`. */
  payer?: ShipmentPayer;
}

/** The answer of a create: `shipment.status` is `created`, `failed` (see `failure`) or `unknown` (reconcile it). */
export interface AdminShipmentCreateResult {
  shipment: AdminShipment;
  failure: { reason: AdminShippingProviderFailureReason; providerCodes: string[] } | null;
}

export interface CancelAdminOrderBody {
  reason: string;
}

export interface MarkAdminOrderPaidBody {
  reference: string;
  /** Must equal the order total; the API refuses any other amount. */
  amount: Money;
}

// ---------------------------------------------------------------- attributes

export type AttributeInputType = "text" | "number" | "boolean" | "select" | "multiselect" | "date";

export interface AdminAttribute {
  id: string;
  code: string;
  name: LocalizedText;
  description: LocalizedText | null;
  inputType: AttributeInputType;
  isLocalized: boolean;
  unit: string | null;
  validation: JsonObject;
  isFilterable: boolean;
  isSearchable: boolean;
  isVisibleOnStorefront: boolean;
  isComparable: boolean;
  isSortable: boolean;
  isInternal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAttributeOption {
  id: string;
  attributeId: string;
  code: string;
  label: LocalizedText;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAttributeWithOptions extends AdminAttribute {
  options: AdminAttributeOption[];
}

export type AdminAttributeList = Paginated<AdminAttribute>;

export interface CreateAdminAttributeBody {
  code: string;
  name: LocalizedText;
  description?: LocalizedText;
  inputType: AttributeInputType;
  isLocalized?: boolean;
  unit?: string | null;
  validation?: JsonObject;
  isFilterable?: boolean;
  isSearchable?: boolean;
  isVisibleOnStorefront?: boolean;
  isComparable?: boolean;
  isSortable?: boolean;
  isInternal?: boolean;
}

export interface UpdateAdminAttributeBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  inputType?: AttributeInputType;
  isLocalized?: boolean;
  unit?: string | null;
  validation?: JsonObject;
  isFilterable?: boolean;
  isSearchable?: boolean;
  isVisibleOnStorefront?: boolean;
  isComparable?: boolean;
  isSortable?: boolean;
  isInternal?: boolean;
}

export interface CreateAdminAttributeOptionBody {
  code: string;
  label: LocalizedText;
  position?: number;
}

export interface UpdateAdminAttributeOptionBody {
  label?: LocalizedText;
  position?: number;
}

// ------------------------------------------------------------------- brands

export interface AdminBrand {
  id: string;
  slug: string;
  name: LocalizedText;
  description: LocalizedText | null;
  logoUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminBrandList = Paginated<AdminBrand>;

export interface CreateAdminBrandBody {
  name: LocalizedText;
  description?: LocalizedText;
  logoUrl?: string;
  slug?: string;
}

export interface UpdateAdminBrandBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  logoUrl?: string | null;
  slug?: string;
}

// -------------------------------------------------------------- home banners (ADR 0046)

export type AdminHomeBannerLayout = "card" | "image";
export type AdminHomeBannerTone = "surface" | "accent";
/** `live`: active and inside its window; `scheduled`: before `startsAt`; `expired`: from `endsAt` on. */
export type AdminHomeBannerState = "live" | "scheduled" | "expired" | "inactive";

export interface AdminHomeBannerPicture {
  uploadId: string;
  url: string;
  width: number;
  height: number;
}

export interface AdminHomeBanner {
  id: string;
  layout: AdminHomeBannerLayout;
  title: LocalizedText | null;
  text: LocalizedText | null;
  imageAlt: LocalizedText | null;
  /** The default picture, shown for every locale without its own. */
  image: AdminHomeBannerPicture;
  /** Own pictures per content locale, ordered by locale. */
  images: (AdminHomeBannerPicture & { locale: string })[];
  link: string;
  tone: AdminHomeBannerTone;
  position: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  state: AdminHomeBannerState;
  /** One of the first 3 live banners, the ones `GET /store/banners` returns. */
  shownOnStorefront: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Every banner (at most 50), by position. */
export interface AdminHomeBannerList {
  items: AdminHomeBanner[];
}

export interface AdminHomeBannerImageInput {
  locale: string;
  imageUploadId: string;
}

export interface CreateAdminHomeBannerBody {
  layout?: AdminHomeBannerLayout;
  title?: LocalizedText | null;
  text?: LocalizedText | null;
  imageAlt?: LocalizedText | null;
  imageUploadId: string;
  images?: AdminHomeBannerImageInput[];
  link: string;
  tone?: AdminHomeBannerTone;
  isActive?: boolean;
  /** ISO 8601 with `Z` or an offset. */
  startsAt?: string | null;
  endsAt?: string | null;
}

/** Only the given fields change; `images` replaces the whole set of own pictures. */
export interface UpdateAdminHomeBannerBody {
  layout?: AdminHomeBannerLayout;
  title?: LocalizedText | null;
  text?: LocalizedText | null;
  imageAlt?: LocalizedText | null;
  imageUploadId?: string;
  images?: AdminHomeBannerImageInput[];
  link?: string;
  tone?: AdminHomeBannerTone;
  isActive?: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
}

/** Every banner id exactly once, in the new order. */
export interface ReorderAdminHomeBannersBody {
  ids: string[];
}

// ----------------------------------------------------------------- shipping

export type AdminShippingMethodKind = "address" | "pickup_point" | "store_pickup";

export interface AdminShippingTier {
  fromSubtotal: number;
  amount: number;
}

/** Every amount is an integer in minor units of the method's currency (the shop currency). */
export type AdminShippingPricing =
  | { type: "flat"; amount: number }
  | { type: "free_over"; amount: number; freeFrom: number }
  | { type: "tiers"; tiers: AdminShippingTier[] }
  | { type: "carrier_on_delivery" };

export interface AdminShippingMethod {
  id: string;
  code: string;
  title: LocalizedText;
  description: LocalizedText | null;
  kind: AdminShippingMethodKind;
  providerCode: string | null;
  providerService: string | null;
  pricing: AdminShippingPricing;
  currency: string;
  countryCodes: string[];
  isActive: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export type AdminShippingMethodList = Paginated<AdminShippingMethod>;

/** The method is created INACTIVE unless `isActive` is true; the currency is the shop currency. */
export interface CreateAdminShippingMethodBody {
  code: string;
  title: LocalizedText;
  description?: LocalizedText;
  kind: AdminShippingMethodKind;
  providerCode?: string | null;
  providerService?: string | null;
  pricing: AdminShippingPricing;
  countryCodes: string[];
  isActive?: boolean;
  position?: number;
}

/** The code never changes. */
export interface UpdateAdminShippingMethodBody {
  title?: LocalizedText;
  description?: LocalizedText | null;
  kind?: AdminShippingMethodKind;
  providerCode?: string | null;
  providerService?: string | null;
  pricing?: AdminShippingPricing;
  countryCodes?: string[];
  isActive?: boolean;
  position?: number;
}

/** The saved non-secret profile of a provider; `{}` and two nulls before the first save. */
export interface AdminShippingProviderSettings {
  providerCode: string;
  settings: JsonObject;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface PutAdminShippingProviderSettingsBody {
  settings: JsonObject;
}

export type AdminShippingProviderFailureReason =
  "unavailable" | "rejected" | "invalid_credentials" | "not_supported";

/** The result of a connection check: a typed reason and raw carrier codes, never a message or a key. */
export type AdminShippingProviderCheck =
  { ok: true } | { ok: false; reason: AdminShippingProviderFailureReason; providerCodes: string[] };

// -------------------------------------------------------------------- email
// ADR 0031 decision 15; every operation needs `email.manage`.

export type AdminEmailMessageStatus =
  "pending" | "sending" | "sent" | "failed" | "unknown" | "cancelled";

export type AdminEmailRecipientKind = "customer" | "guest" | "admin";

export type AdminEmailTemplateCategory = "account" | "order";

/** `EMAIL_FROM` or `EMAIL_REPLY_TO` as configured. */
export interface AdminEmailMailbox {
  address: string;
  displayName: string | null;
}

/** Retained local accepted sends; advisory comparison across all accounts of the provider. */
export interface AdminEmailUsagePeriod {
  start: string;
  end: string;
  accepted: number;
  limit: number | null;
  limitSource: "default" | "env" | "admin";
  warning: "none" | "near_limit" | "limit_reached";
}

export interface AdminEmailProviderStatus {
  code: string;
  role: "primary" | "fallback";
  cooldownUntil: string | null;
  cooldownReason: "quota_exceeded" | "rate_limited" | "misconfigured" | null;
  recoveryProbe: "idle" | "available" | "in_flight";
  usage: {
    source: "retained_email_message";
    lowerBound: true;
    lowerBoundScope: "provider_all_accounts";
    countScope: "provider_all_accounts";
    credentialChangedAt: string | null;
    credentialHistory: "unknown" | "tracked";
    warningBasis: "all_accounts_vs_configured_limit";
    timeZone: "UTC";
    daily: AdminEmailUsagePeriod;
    monthly: AdminEmailUsagePeriod;
    providerResetAt: string | null;
  };
}

export interface AdminEmailStatus {
  usageAsOf: string;
  providers: AdminEmailProviderStatus[];
  /** `false` with `EMAIL_PROVIDER=none`: nothing is sent, test send and resend answer 409 `email_not_configured`. */
  configured: boolean;
  providerCode: string | null;
  from: AdminEmailMailbox | null;
  replyTo: AdminEmailMailbox | null;
  /** Start of the 24 hour window of `counts` and `errorCodes`. */
  since: string;
  counts: Record<AdminEmailMessageStatus, number>;
  /** Mails pending or sending now, whatever their age. */
  queueDepth: number;
  oldestPendingAt: string | null;
  /** The most common `lastErrorCode` of the window (codes only). */
  errorCodes: { code: string; count: number }[];
}

export interface AdminEmailMessage {
  id: string;
  templateKey: string;
  templateVersion: number;
  locale: string;
  /** The recipient address: personal data, show it with care. */
  to: string;
  recipientKind: AdminEmailRecipientKind;
  customerId: string | null;
  orderId: string | null;
  adminUserId: string | null;
  status: AdminEmailMessageStatus;
  attempts: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  deadlineAt: string;
  providerCode: string | null;
  providerMessageId: string | null;
  pinnedProviderCode: string | null;
  routeProviderCode: string | null;
  lastErrorCode: string | null;
  resendOf: string | null;
  createdByAdminId: string | null;
  createdAt: string;
  /** Accepted by the provider (not necessarily delivered). */
  sentAt: string | null;
  updatedAt: string;
  /** `true` while the mail is pending. */
  canCancel: boolean;
  /** `true` for a final mail that is not an account mail of a customer (the provider is not looked at). */
  canResend: boolean;
}

/** The frozen template input, redacted by the API (`[redacted]` for account mails and secret-like keys). */
export interface AdminEmailMessageDetail extends AdminEmailMessage {
  variables: JsonObject;
}

export type AdminEmailMessageList = Paginated<AdminEmailMessage>;

export type AdminEmailSuppressionReason = "hard_bounce" | "complaint" | "unsubscribe" | "blocked";

/** Shared delivery block; email.manage exposes the full recipient, masked by default in the UI. */
export interface AdminEmailSuppression {
  id: string;
  toAddress: string;
  toAddressMasked: string;
  reason: AdminEmailSuppressionReason;
  sourceProvider: string;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type AdminEmailSuppressionList = Paginated<AdminEmailSuppression>;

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

// ---- admin audit log (ADR 0033 decision 9; `users.manage`)

export type AdminAuditAction =
  | "customer.deactivated"
  | "customer.activated"
  | "customer.unlocked"
  | "admin_user.created"
  | "admin_user.role_changed"
  | "admin_user.deactivated"
  | "admin_user.activated"
  | "admin_user.password_reset"
  | "privacy.lookup"
  | "privacy.exported"
  | "privacy.erased"
  | "privacy.request_changed"
  | "email_suppression.removed"
  | "admin_user.step_up_failed"
  | "integration.secret_changed"
  | "integration.secret_retired"
  | "integration.activated"
  | "integration.disabled"
  | "integration.revoked"
  | "integration.route_changed"
  | "integration.check_requested"
  | "integration.check_completed";

export type AdminAuditTargetKind =
  "customer" | "order" | "admin_user" | "privacy_request" | "email_suppression" | "integration";

/** What an admin did; codes and ids only, never personal data. */
export interface AdminAuditEvent {
  id: string;
  createdAt: string;
  /** Null once that admin user was deleted. */
  adminUserId: string | null;
  action: AdminAuditAction;
  targetKind: AdminAuditTargetKind;
  targetId: string;
  /** Codes, counts, flags and lists of codes only. */
  detail: Record<string, string | number | boolean | string[]>;
}

export type AdminAuditEventList = Paginated<AdminAuditEvent>;

/** There is no recipient: the test goes to the signed-in admin's own address. */
export interface SendAdminTestEmailBody {
  /** One of `LOCALES`. Default: `DEFAULT_LOCALE`. */
  locale?: string;
}

/** The new outbox row of a test send or a resend; the first attempt starts after the answer. */
export interface AdminEmailMessageId {
  messageId: string;
}

export interface AdminEmailTemplate {
  key: string;
  version: number;
  category: AdminEmailTemplateCategory;
  locales: string[];
}

export interface AdminEmailTemplateList {
  items: AdminEmailTemplate[];
}

/** `html` is a string for a sandboxed `iframe srcdoc` (`sandbox=""`), never for inline rendering. */
export interface AdminEmailPreview {
  key: string;
  version: number;
  category: AdminEmailTemplateCategory;
  locale: string;
  subject: string;
  html: string;
  text: string;
}

// --------------------------------------------------------------- categories

export interface AdminCategory {
  id: string;
  parentId: string | null;
  slug: string;
  name: LocalizedText;
  description: LocalizedText | null;
  position: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AdminCategoryList = Paginated<AdminCategory>;

export interface CreateAdminCategoryBody {
  name: LocalizedText;
  description?: LocalizedText;
  slug?: string;
  parentId?: string | null;
  position?: number;
  isActive?: boolean;
}

export interface UpdateAdminCategoryBody {
  name?: LocalizedText;
  description?: LocalizedText | null;
  slug?: string;
  isActive?: boolean;
}

export interface MoveAdminCategoryBody {
  parentId: string | null;
  position?: number;
}

// ------------------------------------------------------------------ options

export interface AdminOption {
  id: string;
  code: string;
  name: LocalizedText;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOptionValue {
  id: string;
  optionId: string;
  code: string;
  label: LocalizedText;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminOptionWithValues extends AdminOption {
  values: AdminOptionValue[];
}

export type AdminOptionList = Paginated<AdminOption>;

export interface CreateAdminOptionBody {
  code: string;
  name: LocalizedText;
}

export interface UpdateAdminOptionBody {
  name?: LocalizedText;
}

export interface CreateAdminOptionValueBody {
  code: string;
  label: LocalizedText;
  position?: number;
}

export interface UpdateAdminOptionValueBody {
  label?: LocalizedText;
  position?: number;
}

// ------------------------------------------------------------ product types

export type ProductTypeAttributeLevel = "product" | "variant";

export interface AdminProductType {
  id: string;
  code: string;
  name: LocalizedText;
  requiresShipping: boolean;
  /** Slug of the storefront shop page linked next to the option pickers (a size guide), or `null`: none. */
  optionGuidePage: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminProductTypeList = Paginated<AdminProductType>;

/** An attribute assigned to a product type (without the attribute itself). */
export interface AdminProductTypeAttributeAssignment {
  productTypeId: string;
  attributeId: string;
  attributeCode: string;
  level: ProductTypeAttributeLevel;
  isRequired: boolean;
  position: number;
  createdAt: string;
}

/** The detail view embeds each assigned attribute with its options, so a form needs no second request. */
export interface AdminProductTypeAttribute extends AdminProductTypeAttributeAssignment {
  attribute: AdminAttributeWithOptions;
}

export interface AdminProductTypeOptionAssignment {
  splitsListing: boolean;
  productTypeId: string;
  optionId: string;
  optionCode: string;
  position: number;
  createdAt: string;
}

export interface AdminProductTypeDetail extends AdminProductType {
  attributes: AdminProductTypeAttribute[];
  options: AdminProductTypeOptionAssignment[];
}

export interface CreateAdminProductTypeBody {
  code: string;
  name: LocalizedText;
  requiresShipping?: boolean;
  optionGuidePage?: string | null;
}

export interface UpdateAdminProductTypeBody {
  name?: LocalizedText;
  requiresShipping?: boolean;
  /** `null` clears the guide page. */
  optionGuidePage?: string | null;
}

export interface PutProductTypeAttributeBody {
  level: ProductTypeAttributeLevel;
  isRequired?: boolean;
  position?: number;
}

export interface PutProductTypeOptionBody {
  /** Omitted: false on creation; preserves the stored flag on update. */
  splitsListing?: boolean;
  position?: number;
}

// ------------------------------------------------------------------- prices

export interface AdminPrice {
  id: string;
  variantId: string;
  currency: string;
  /** Minor units of `currency`. */
  amount: number;
  compareAtAmount: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPriceList {
  items: AdminPrice[];
}

export interface PutVariantPriceBody {
  amount: number;
  compareAtAmount?: number | null;
}

export interface PutProductPriceItem {
  variantId: string;
  currency: string;
  amount: number;
  compareAtAmount?: number | null;
}

export interface PutProductPricesBody {
  items: PutProductPriceItem[];
}

// ----------------------------------------------------------------- products

export type ProductStatus = "draft" | "active" | "archived";

/** What a product list answers: no categories, media, variants or options. */
export interface AdminProductSummary {
  id: string;
  productTypeId: string;
  brandId: string | null;
  slug: string;
  title: LocalizedText;
  description: LocalizedText | null;
  status: ProductStatus;
  attributes: JsonObject;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AdminProductList = Paginated<AdminProductSummary>;

export interface AdminProductCategory {
  categoryId: string;
  isPrimary: boolean;
  position: number;
}

export interface AdminProductMedia {
  id: string;
  url: string;
  alt: LocalizedText | null;
  position: number;
  optionId: string | null;
  optionValueId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminVariantOptionValue {
  optionId: string;
  optionCode: string;
  optionValueId: string;
  valueCode: string;
}

export interface AdminVariant {
  id: string;
  sku: string;
  barcode: string | null;
  title: LocalizedText | null;
  optionSignature: string;
  isDefault: boolean;
  isActive: boolean;
  trackInventory: boolean;
  allowBackorder: boolean;
  attributes: JsonObject;
  position: number;
  optionValues: AdminVariantOptionValue[];
  createdAt: string;
  updatedAt: string;
}

export type AdminVariantList = Paginated<AdminVariant>;

export interface AdminProductOptionValue {
  optionValueId: string;
  valueCode: string;
  position: number;
}

export interface AdminProductOption {
  optionId: string;
  optionCode: string;
  position: number;
  values: AdminProductOptionValue[];
}

export interface AdminProduct extends AdminProductSummary {
  categories: AdminProductCategory[];
  media: AdminProductMedia[];
  variants: AdminVariant[];
  options: AdminProductOption[];
}

export interface CreateAdminProductBody {
  productTypeId: string;
  title: LocalizedText;
  description?: LocalizedText;
  brandId?: string | null;
  slug?: string;
  attributes?: JsonObject;
}

export interface UpdateAdminProductBody {
  productTypeId?: string;
  title?: LocalizedText;
  description?: LocalizedText | null;
  brandId?: string | null;
  slug?: string;
  attributes?: JsonObject;
}

export interface PutProductCategoriesBody {
  categories: { categoryId: string; position?: number }[];
  primaryCategoryId?: string | null;
}

export interface PutProductMediaItem {
  url: string;
  alt?: LocalizedText | null;
  position?: number;
  optionId?: string | null;
  optionValueId?: string | null;
}

export interface PutProductMediaBody {
  media: PutProductMediaItem[];
}

export interface PutProductOptionsBody {
  options: { optionId: string; valueIds: string[] }[];
}

export interface AddProductOptionValueBody {
  valueId: string;
}

export interface CreateAdminVariantBody {
  optionValueIds: string[];
  sku?: string;
  barcode?: string | null;
  attributes?: JsonObject;
  isActive?: boolean;
  trackInventory?: boolean;
  allowBackorder?: boolean;
}

export interface UpdateAdminVariantBody {
  sku?: string;
  barcode?: string | null;
  attributes?: JsonObject;
  isActive?: boolean;
  trackInventory?: boolean;
  allowBackorder?: boolean;
  position?: number;
  isDefault?: boolean;
}

export interface GenerateVariantsResult {
  created: number;
  skipped: number;
  variants: AdminVariant[];
}

// ---- privacy (ADR 0033 decisions 9 and 10; every operation needs `privacy.manage`, owner only)

export type PrivacyRequestKind = "export" | "erasure";
export type PrivacyRequestStatus = "received" | "in_progress" | "completed" | "rejected";

export interface AdminPrivacyRequest {
  id: string;
  kind: PrivacyRequestKind;
  subjectKind: "customer" | "email";
  subjectCustomerId: string | null;
  channel: "self_service" | "admin";
  status: PrivacyRequestStatus;
  receivedAt: string;
  dueAt: string;
  completedAt: string | null;
  overdue: boolean;
  /** Counts, codes and erased order numbers; never contact data. */
  result: Record<string, string | number | boolean | string[]> | null;
  note: string | null;
  handledBy: string | null;
}

export type AdminPrivacyRequestList = Paginated<AdminPrivacyRequest>;

export interface AdminPrivacyLookupBody {
  email: string;
}

export interface AdminPrivacyLookup {
  customer: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    isActive: boolean;
    createdAt: string;
    orderCount: number;
  } | null;
  guestOrders: {
    id: string;
    number: string;
    status: OrderStatus;
    placedAt: string;
    contactErased: boolean;
  }[];
  mailCount: number;
  openRequests: AdminPrivacyRequest[];
}

export interface CreatePrivacyRequestBody {
  kind: PrivacyRequestKind;
  subject: { customerId: string } | { email: string };
  /** How the identity was checked; no personal data. */
  note?: string;
}

/** An email subject sends its email again (only an HMAC is stored); a customer subject sends `{}`. */
export interface ExportPrivacyRequestBody {
  email?: string;
}

export type ErasureReason =
  "open_order" | "payment_in_progress" | "refund_in_progress" | "active_shipment" | "mail_sending";

export interface AdminErasurePreview {
  accountFound: boolean;
  orders: number;
  ordersToAnonymise: number;
  mail: number;
  /** `orderNumber` is null for `mail_sending`. */
  blockers: { orderNumber: string | null; reason: ErasureReason }[];
  reasons: ErasureReason[];
}

export interface ErasePrivacyRequestBody {
  /** Required for an email subject (only an HMAC is stored). */
  email?: string;
  confirm: true;
}

export interface RejectPrivacyRequestBody {
  /** A lower-case code, for example `identity_not_confirmed`. */
  reasonCode: string;
  note?: string;
}

/** `GET /admin/search/status` (only with search on). */
export interface AdminSearchStatus {
  engine: {
    reachable: boolean;
    code: string | null;
    /** Store searches the engine refused (HTTP 400) since this API process started; per process. */
    rejectedSearches: { count: number; lastCode: string | null; lastAt: string | null };
    /**
     * The engine client's interactive lane (store search and suggest) since this API process started; per process.
     * `inFlight`/`queued` are slots held/waited for now; one admission per search pass runs its calls on the slots it was granted.
     */
    interactiveLane: {
      maxConcurrency: number;
      maxQueue: number;
      inFlight: number;
      queued: number;
      inFlightHighWater: number;
      queuedHighWater: number;
      admitted: number;
      calls: number;
      refused: { queueFull: number; waitExceeded: number };
      /** Admissions given up while waiting for slots because the shopper left; not refusals. */
      abandoned: number;
      since: string;
    };
  };
  locales: {
    locale: string;
    liveIndex: string | null;
    documents: number | null;
    builtAt: string | null;
    /** The live index has the settings the current definitions and synonyms derive. */
    settingsFresh: boolean;
    /** The live index was built for the current document version and currency; false means a rebuild is due. */
    documentsFresh: boolean;
    rebuildRequestedAt: string | null;
    build: { index: string; startedAt: string; documents: number } | null;
    failedAttempts: number;
    lastErrorCode: string | null;
    lastErrorAt: string | null;
    nextAttemptAt: string | null;
  }[];
  queue: {
    depth: number;
    due: number;
    leased: number;
    /** Products that failed 10 times or more; they keep retrying hourly. */
    dead: number;
    oldestEnqueuedAt: string | null;
    oldestDueAt: string | null;
    errorCodes: { code: string; count: number }[];
  };
}

export interface AdminSearchRebuild {
  requestedAt: string;
  locales: string[];
}

/** Terms that find each other; stored normalized like a search query. */
export interface AdminSynonymGroup {
  id: string;
  locale: string;
  terms: string[];
  createdAt: string;
  updatedAt: string;
}

export type AdminSynonymGroupList = Paginated<AdminSynonymGroup>;

/** 2 to 20 distinct terms of at most 50 characters each. */
export interface CreateSynonymGroupBody {
  locale: string;
  terms: string[];
}

export interface UpdateSynonymGroupBody {
  terms: string[];
}
