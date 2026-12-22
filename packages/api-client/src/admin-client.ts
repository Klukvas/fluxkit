import { ADMIN_OPERATIONS, type AdminOperationName } from "./admin-operations.js";
import type {
  AddProductOptionValueBody,
  AdjustInventoryBody,
  AdjustInventoryResult,
  AdminAttribute,
  AdminAttributeList,
  AdminAttributeOption,
  AdminAttributeWithOptions,
  AdminBrand,
  AdminSearchRebuild,
  AdminSearchStatus,
  AdminSynonymGroup,
  AdminSynonymGroupList,
  CreateSynonymGroupBody,
  UpdateSynonymGroupBody,
  AdminPayment,
  AdminPaymentList,
  AdminPaymentPage,
  AdminRefundResolutionResult,
  AdminRefundResult,
  RefundAdminPaymentBody,
  ResolveAdminRefundBody,
  AdminShipment,
  AdminShipmentCreateResult,
  AdminShipmentList,
  ConfirmAdminShipmentAbsentBody,
  CreateAdminShipmentBody,
  RecordManualAdminShipmentBody,
  AdminEmailMessage,
  AdminEmailMessageDetail,
  AdminEmailMessageId,
  AdminEmailMessageList,
  AdminEmailSuppressionList,
  AdminAuditAction,
  AdminAuditEventList,
  AdminErasurePreview,
  AdminPrivacyLookup,
  ErasePrivacyRequestBody,
  RejectPrivacyRequestBody,
  AdminPrivacyLookupBody,
  AdminPrivacyRequest,
  AdminPrivacyRequestList,
  CreatePrivacyRequestBody,
  ExportPrivacyRequestBody,
  PrivacyRequestStatus,
  AdminAuditTargetKind,
  AdminEmailMessageStatus,
  AdminEmailPreview,
  AdminEmailStatus,
  AdminEmailRoute,
  AdminIntegrationCheck,
  CheckAdminIntegrationBody,
  AdminIntegrationDetail,
  AdminIntegrationList,
  AdminEmailTemplateList,
  AdminShippingMethod,
  AdminShippingMethodList,
  AdminShippingProviderCheck,
  AdminShippingProviderSettings,
  CreateAdminShippingMethodBody,
  PutAdminIntegrationSecretBody,
  GetAdminCodBankProfileResult,
  PutAdminCodBankProfileBody,
  PutAdminCodBankProfileResult,
  SetAdminEmailRouteBody,
  PutAdminShippingProviderSettingsBody,
  AdminIntegrationChangeBody,
  RetireAdminIntegrationSecretBody,
  SendAdminTestEmailBody,
  UpdateAdminShippingMethodBody,
  AdminBrandList,
  AdminHomeBanner,
  AdminHomeBannerList,
  AdminCategory,
  AdminCategoryList,
  AdminChangePasswordBody,
  AdminConfig,
  AdminCustomer,
  AdminCustomerList,
  AdminLocationList,
  AdminLoginBody,
  AdminLoginResult,
  AdminMe,
  AdminMediaUpload,
  AdminOption,
  AdminOptionList,
  AdminOptionValue,
  AdminOptionWithValues,
  AdminOrder,
  AdminSalesInterval,
  AdminSalesReport,
  AdminOrderList,
  AdminPrice,
  AdminPriceList,
  AdminProduct,
  AdminProductInventory,
  AdminProductList,
  AdminProductType,
  AdminProductTypeAttributeAssignment,
  AdminProductTypeDetail,
  AdminProductTypeList,
  AdminProductTypeOptionAssignment,
  AdminReservationList,
  AdminStockMovementList,
  AdminUser,
  AdminUserList,
  AdminVariant,
  AdminVariantInventory,
  AdminVariantList,
  AdminCodAttentionList,
  CancelAdminOrderBody,
  CloseAdminCodOrderBody,
  CreateAdminAttributeBody,
  CreateAdminAttributeOptionBody,
  CreateAdminBrandBody,
  CreateAdminHomeBannerBody,
  CreateAdminCategoryBody,
  CreateAdminOptionBody,
  CreateAdminOptionValueBody,
  CreateAdminProductBody,
  CreateAdminProductTypeBody,
  CreateAdminUserBody,
  CreateAdminVariantBody,
  GenerateVariantsResult,
  MarkAdminOrderPaidBody,
  ResolveAdminCodAttentionBody,
  SettleAdminCodOrderBody,
  MoveAdminCategoryBody,
  ProductStatus,
  PutProductCategoriesBody,
  PutProductMediaBody,
  PutProductOptionsBody,
  PutProductPricesBody,
  PutProductTypeAttributeBody,
  PutProductTypeOptionBody,
  PutVariantPriceBody,
  ReservationStatus,
  ResetAdminUserPasswordBody,
  UpdateAdminAttributeBody,
  UpdateAdminAttributeOptionBody,
  UpdateAdminBrandBody,
  UpdateAdminHomeBannerBody,
  ReorderAdminHomeBannersBody,
  UpdateAdminCategoryBody,
  UpdateAdminCustomerBody,
  UpdateAdminOptionBody,
  UpdateAdminOptionValueBody,
  UpdateAdminProductBody,
  UpdateAdminProductTypeBody,
  UpdateAdminUserBody,
  UpdateAdminVariantBody,
} from "./admin-types.js";
import { InvalidRequestError } from "./errors.js";
import { BINARY_CONTENT_TYPE, type RawBytes } from "./request.js";
import type { StoreResult } from "./response.js";
import { createTransport, type CallOptions, type CallParts, type FetchLike } from "./transport.js";
import type { OrderStatus, PersonalDataExport } from "./types.js";

export interface AdminClientOptions {
  /** `""` in the browser (the SPA and the API share one origin, ADR 0027); an http(s) origin elsewhere. */
  baseUrl: string;
  /** Defaults to the global `fetch`. */
  fetch?: FetchLike;
}

/** The same value as the store client returns: `{ ok: true, status, data }` or `{ ok: false, status, problem, retryAfter }`. */
export type AdminResult<T> = StoreResult<T>;

/** `limit` and `offset` of every paged list; the API clamps and validates them. */
export interface AdminPageOptions extends CallOptions {
  limit?: number;
  offset?: number;
}

export interface AdminListSynonymGroupsOptions extends AdminPageOptions {
  locale?: string;
}

export interface AdminListCustomersOptions extends AdminPageOptions {
  /** The start of the email (case and surrounding spaces do not matter); `%` and `_` are literal. */
  q?: string;
}

export interface AdminSalesReportOptions extends CallOptions {
  /** Inclusive local calendar date. */
  from: string;
  /** Exclusive local calendar date. */
  to: string;
  interval?: AdminSalesInterval;
  currency: string;
  timeZone: string;
}

export interface AdminListOrdersOptions extends AdminPageOptions {
  /** Only orders currently owned by this customer account, including attached guest orders. */
  customerId?: string;
  /** An order number or an exact email. */
  q?: string;
  /** ISO 8601 instant with `Z` or an offset, inclusive. */
  placedFrom?: string;
  /** ISO 8601 instant with `Z` or an offset, exclusive. */
  placedTo?: string;
  status?: OrderStatus;
}

export interface AdminListProductsOptions extends AdminPageOptions {
  /** A slug prefix or an exact SKU (no title search), see `docs/api/catalog.md`. */
  q?: string;
  brandId?: string;
  /** Matches direct category assignments only. */
  categoryId?: string;
  status?: ProductStatus;
}

export interface AdminListCategoriesOptions extends AdminPageOptions {
  parentId?: string;
}

export interface AdminListReservationsOptions extends AdminPageOptions {
  status?: ReservationStatus;
}

export interface AdminListPrivacyRequestsOptions extends AdminPageOptions {
  status?: PrivacyRequestStatus;
}

export interface AdminListAuditEventsOptions extends AdminPageOptions {
  action?: AdminAuditAction;
  adminUserId?: string;
  targetKind?: AdminAuditTargetKind;
  targetId?: string;
  /** ISO 8601 instant, inclusive. */
  from?: string;
  /** ISO 8601 instant, exclusive. */
  to?: string;
}

export interface AdminListEmailMessagesOptions extends AdminPageOptions {
  status?: AdminEmailMessageStatus;
  /** An exact template key, for example `order.placed`. */
  template?: string;
  /** A case-insensitive substring of the recipient address; `%` and `_` are literal. */
  recipient?: string;
  orderId?: string;
  customerId?: string;
  /** ISO 8601 instant, inclusive. */
  createdFrom?: string;
  /** ISO 8601 instant, exclusive. */
  createdTo?: string;
}

export interface AdminListPaymentsOptions extends CallOptions {
  /** `true`: the open attention items; `false`: the others; missing: all. */
  needsAttention?: boolean;
  limit?: number;
  /** `nextCursor` of the previous page, unchanged. */
  cursor?: string;
}

export interface AdminRefundOptions extends CallOptions {
  /** One key per refund the admin confirms; a repeat of the same request with it answers the same refund. */
  idempotencyKey: string;
}

export interface AdminPreviewEmailTemplateOptions extends CallOptions {
  /** One of `LOCALES`. Default: `DEFAULT_LOCALE`. */
  locale?: string;
}

type Result<T> = Promise<AdminResult<T>>;

/**
 * One function per operation under `/admin` in `docs/api/openapi.json` (`ADMIN_OPERATIONS`). Path parameters come
 * first in URL order, then the body, then the options (paging and filters, `signal`, `fetchOptions`). Results are
 * values; an answer that cannot be trusted throws (see the README). Nothing is retried.
 */
export interface AdminClient {
  // auth
  login(body: AdminLoginBody, options?: CallOptions): Result<AdminLoginResult>;
  logout(options?: CallOptions): Result<undefined>;
  getMe(options?: CallOptions): Result<AdminMe>;
  changePassword(body: AdminChangePasswordBody, options?: CallOptions): Result<undefined>;

  // users
  listUsers(options?: AdminPageOptions): Result<AdminUserList>;
  createUser(body: CreateAdminUserBody, options?: CallOptions): Result<AdminUser>;
  getUser(id: string, options?: CallOptions): Result<AdminUser>;
  updateUser(id: string, body: UpdateAdminUserBody, options?: CallOptions): Result<AdminUser>;
  resetUserPassword(
    id: string,
    body: ResetAdminUserPasswordBody,
    options?: CallOptions,
  ): Result<undefined>;

  // config
  getConfig(options?: CallOptions): Result<AdminConfig>;

  // media
  /**
   * Uploads one image: the bytes go out as `application/octet-stream` whatever the `Blob`'s own type says, and the
   * server decides the real type by content. The answer carries the `url` to put into a media list or a brand logo.
   * Never retried (an upload is not idempotent; a lost answer leaves one unattached file the server cleans up).
   * `fetch` reports no upload progress, so there is none here: pass `signal` to cancel. `Content-Length` is set by `fetch`.
   */
  uploadMedia(bytes: RawBytes, options?: CallOptions): Result<AdminMediaUpload>;

  // customers
  listCustomers(options?: AdminListCustomersOptions): Result<AdminCustomerList>;
  getCustomer(id: string, options?: CallOptions): Result<AdminCustomer>;
  updateCustomer(
    id: string,
    body: UpdateAdminCustomerBody,
    options?: CallOptions,
  ): Result<AdminCustomer>;
  unlockCustomer(id: string, options?: CallOptions): Result<undefined>;

  // inventory and locations
  getProductInventory(id: string, options?: CallOptions): Result<AdminProductInventory>;
  getVariantInventory(
    id: string,
    variantId: string,
    options?: CallOptions,
  ): Result<AdminVariantInventory>;
  /** A stock change is never retried by the client: reload the level and the journal after a failure (plan, answer 12). */
  adjustInventory(
    id: string,
    variantId: string,
    body: AdjustInventoryBody,
    options?: CallOptions,
  ): Result<AdjustInventoryResult>;
  listStockMovements(
    id: string,
    variantId: string,
    options?: AdminPageOptions,
  ): Result<AdminStockMovementList>;
  listReservations(
    id: string,
    variantId: string,
    options?: AdminListReservationsOptions,
  ): Result<AdminReservationList>;
  listLocations(options?: CallOptions): Result<AdminLocationList>;

  // orders
  getSalesReport(options: AdminSalesReportOptions): Result<AdminSalesReport>;
  listOrders(options?: AdminListOrdersOptions): Result<AdminOrderList>;
  getOrder(id: string, options?: CallOptions): Result<AdminOrder>;
  cancelOrder(id: string, body: CancelAdminOrderBody, options?: CallOptions): Result<AdminOrder>;
  markOrderPaid(
    id: string,
    body: MarkAdminOrderPaidBody,
    options?: CallOptions,
  ): Result<AdminOrder>;
  markOrderFulfilled(id: string, options?: CallOptions): Result<AdminOrder>;

  // cash on delivery (ADR 0063; every refusal is `409 rule_violation`, rules in docs/api/orders.md)
  /** Confirms the carrier's payout of a dispatched COD order; the same payout again answers the settled order. */
  settleCodOrder(
    id: string,
    body: SettleAdminCodOrderBody,
    options?: CallOptions,
  ): Result<AdminOrder>;
  closeCodOrder(
    id: string,
    body: CloseAdminCodOrderBody,
    options?: CallOptions,
  ): Result<AdminOrder>;
  resolveCodAttention(
    id: string,
    attentionId: string,
    body: ResolveAdminCodAttentionBody,
    options?: CallOptions,
  ): Result<AdminOrder>;
  listCodAttention(options?: AdminPageOptions): Result<AdminCodAttentionList>;

  // shipments (ADR 0029 decision 10; `orders.read` to see, `orders.write` to act). Carrier writes are never retried.
  listShipments(id: string, options?: CallOptions): Result<AdminShipmentList>;
  /**
   * `201` whatever the carrier did: `shipment.status` is `created`, `failed` (with `failure`) or `unknown` (the answer was
   * lost; do NOT call this again, call `reconcileShipment`). `409 rule_violation` for the refusals before the carrier is
   * asked (`order_not_paid`, `awaiting_stock`, `no_carrier`, `shipment_exists`, ...).
   */
  createShipment(
    id: string,
    body: CreateAdminShipmentBody,
    options?: CallOptions,
  ): Result<AdminShipmentCreateResult>;
  /** Records a waybill staff made in the carrier's cabinet for a manual cash-on-delivery order (ADR 0066). */
  recordManualShipment(
    id: string,
    body: RecordManualAdminShipmentBody,
    options?: CallOptions,
  ): Result<AdminShipment>;
  /** Settles an `unknown` shipment by asking the carrier for the waybill made with our order number. */
  reconcileShipment(id: string, shipmentId: string, options?: CallOptions): Result<AdminShipment>;
  cancelShipment(id: string, shipmentId: string, options?: CallOptions): Result<AdminShipment>;
  refreshShipment(id: string, shipmentId: string, options?: CallOptions): Result<AdminShipment>;
  /**
   * COD only (ADR 0063 §6): the operator confirms, with a reason, that the waybill of an open create or cancel claim does
   * not exist at the carrier. A create claim settles `failed`, a cancel claim `cancelled`; the order's stock holds clear.
   * `409 rule_violation` `no_open_operation`, `not_cod_shipment`, `cod_dispatched`, `cod_order_not_open`.
   */
  confirmShipmentAbsent(
    id: string,
    shipmentId: string,
    body: ConfirmAdminShipmentAbsentBody,
    options?: CallOptions,
  ): Result<AdminShipment>;
  /**
   * The label as a PDF `Blob` (the API checked it is a PDF). A browser can also open the route itself as a download:
   * it is a `GET` with the session cookie and no CSRF header.
   */
  getShipmentLabel(id: string, shipmentId: string, options?: CallOptions): Result<Blob>;

  // payments (ADR 0032 decision 18; `orders.read` to see, `orders.write` to resync, `payments.refund` to refund or
  // clear an attention item). Writes are never retried.
  listOrderPayments(id: string, options?: CallOptions): Result<AdminPaymentList>;
  /**
   * `202 {refund, payment}` with the refund as the provider left it; `200` for a replay of the same key and body.
   * `409 rule_violation` `refund_not_allowed`, `refund_exceeds_remaining`, `partial_refund_not_supported`. A refund never
   * changes the order status. Refuses (throws) a missing or unsafe `idempotencyKey` before anything is sent.
   */
  refundPayment(
    id: string,
    paymentId: string,
    body: RefundAdminPaymentBody,
    options: AdminRefundOptions,
  ): Result<AdminRefundResult>;
  /** Reads the provider's status now (`503 payment_provider_unavailable` with `Retry-After` when it cannot). */
  resyncPayment(id: string, paymentId: string, options?: CallOptions): Result<AdminPayment>;
  /** The payment attempts of the shop, newest first; `needsAttention: true` is the attention list. */
  listPayments(options?: AdminListPaymentsOptions): Result<AdminPaymentPage>;
  /** Closes an attention item (journaled with the admin); the code stays as a record. */
  clearPaymentAttention(paymentId: string, options?: CallOptions): Result<AdminPayment>;
  /**
   * Resolves an `unknown` or `processing` full refund from operator evidence (ADR 0062 §5). `409 rule_violation`
   * `refund_resolution_conflict`, `refund_resolution_stale` or `refund_resolution_not_allowed` (also while a send may
   * still be running); a missing or foreign refund is 404. The provider is never called.
   */
  resolveRefund(
    paymentId: string,
    refundId: string,
    body: ResolveAdminRefundBody,
    options?: CallOptions,
  ): Result<AdminRefundResolutionResult>;

  // attributes
  createAttribute(body: CreateAdminAttributeBody, options?: CallOptions): Result<AdminAttribute>;
  listAttributes(options?: AdminPageOptions): Result<AdminAttributeList>;
  getAttribute(id: string, options?: CallOptions): Result<AdminAttributeWithOptions>;
  updateAttribute(
    id: string,
    body: UpdateAdminAttributeBody,
    options?: CallOptions,
  ): Result<AdminAttribute>;
  deleteAttribute(id: string, options?: CallOptions): Result<undefined>;
  createAttributeOption(
    id: string,
    body: CreateAdminAttributeOptionBody,
    options?: CallOptions,
  ): Result<AdminAttributeOption>;
  updateAttributeOption(
    id: string,
    optionId: string,
    body: UpdateAdminAttributeOptionBody,
    options?: CallOptions,
  ): Result<AdminAttributeOption>;
  deleteAttributeOption(id: string, optionId: string, options?: CallOptions): Result<undefined>;

  // shipping settings (ADR 0029; every operation needs `shipping.manage`)
  createShippingMethod(
    body: CreateAdminShippingMethodBody,
    options?: CallOptions,
  ): Result<AdminShippingMethod>;
  listShippingMethods(options?: AdminPageOptions): Result<AdminShippingMethodList>;
  getShippingMethod(id: string, options?: CallOptions): Result<AdminShippingMethod>;
  updateShippingMethod(
    id: string,
    body: UpdateAdminShippingMethodBody,
    options?: CallOptions,
  ): Result<AdminShippingMethod>;
  /** `409 rule_violation` (`rule: "method_in_use"`) when an order used the method: deactivate it instead. */
  deleteShippingMethod(id: string, options?: CallOptions): Result<undefined>;
  getShippingProviderSettings(
    code: string,
    options?: CallOptions,
  ): Result<AdminShippingProviderSettings>;
  putShippingProviderSettings(
    code: string,
    body: PutAdminShippingProviderSettingsBody,
    options?: CallOptions,
  ): Result<AdminShippingProviderSettings>;
  /** A failed check is still a `200` with `{ok: false, reason, providerCodes}`. */
  checkShippingProvider(code: string, options?: CallOptions): Result<AdminShippingProviderCheck>;

  // privacy (ADR 0033 decisions 9 and 10; `privacy.manage`, owner only). Emails travel in bodies, never in URLs.
  privacyLookup(body: AdminPrivacyLookupBody, options?: CallOptions): Result<AdminPrivacyLookup>;
  listPrivacyRequests(options?: AdminListPrivacyRequestsOptions): Result<AdminPrivacyRequestList>;
  createPrivacyRequest(
    body: CreatePrivacyRequestBody,
    options?: CallOptions,
  ): Result<AdminPrivacyRequest>;
  getPrivacyRequest(id: string, options?: CallOptions): Result<AdminPrivacyRequest>;
  /** The subject's `fluxkit.personal-data-export/v1`; `409 rule_violation` `request_closed`, `export_too_large`, `subject_not_found`. */
  exportPrivacyRequest(
    id: string,
    body: ExportPrivacyRequestBody,
    options?: CallOptions,
  ): Result<PersonalDataExport>;

  /** Counts and blockers; nothing changes. */
  previewPrivacyErasure(
    id: string,
    body: ExportPrivacyRequestBody,
    options?: CallOptions,
  ): Result<AdminErasurePreview>;
  /** Irreversible. `409 rule_violation` `erasure_blocked` (with `reasons`), `request_closed`, `not_an_erasure_request`. */
  erasePrivacyRequest(
    id: string,
    body: ErasePrivacyRequestBody,
    options?: CallOptions,
  ): Result<AdminPrivacyRequest>;
  rejectPrivacyRequest(
    id: string,
    body: RejectPrivacyRequestBody,
    options?: CallOptions,
  ): Result<AdminPrivacyRequest>;

  // audit log (ADR 0033 decision 9; `users.manage`, owner only)
  listAuditEvents(options?: AdminListAuditEventsOptions): Result<AdminAuditEventList>;

  // email (ADR 0031 decision 15; every operation needs `email.manage`)
  listEmailSuppressions(options?: AdminPageOptions): Result<AdminEmailSuppressionList>;
  /** Removes a local block only; never resends mail or changes a remote provider blocklist. */
  removeEmailSuppression(id: string, options?: CallOptions): Result<undefined>;
  getEmailStatus(options?: CallOptions): Result<AdminEmailStatus>;
  /** To the signed-in admin's own address (no recipient in the body). `409 rule_violation` `email_not_configured` without a provider. */
  sendTestEmail(body: SendAdminTestEmailBody, options?: CallOptions): Result<AdminEmailMessageId>;
  listEmailMessages(options?: AdminListEmailMessagesOptions): Result<AdminEmailMessageList>;
  getEmailMessage(id: string, options?: CallOptions): Result<AdminEmailMessageDetail>;
  /** A NEW message; `409 rule_violation` `message_open`, `not_resendable`, `template_unavailable`, `variables_invalid`, `email_not_configured`. */
  resendEmailMessage(id: string, options?: CallOptions): Result<AdminEmailMessageId>;
  /** `pending` to `cancelled`; `409 invalid_transition` for any other status. */
  cancelEmailMessage(id: string, options?: CallOptions): Result<AdminEmailMessage>;
  listEmailTemplates(options?: CallOptions): Result<AdminEmailTemplateList>;
  previewEmailTemplate(
    key: string,
    options?: AdminPreviewEmailTemplateOptions,
  ): Result<AdminEmailPreview>;

  // integrations (ADR 0058; every operation needs `integrations.manage`, owner only). No answer carries a secret.
  listIntegrations(options?: CallOptions): Result<AdminIntegrationList>;
  /**
   * `equal` shares new mail between Resend and Brevo. `resend` starts every message with Resend.
   * A set `EMAIL_PROVIDER` keeps the server's chain either way.
   */
  setEmailRouteMode(body: SetAdminEmailRouteBody, options?: CallOptions): Result<AdminEmailRoute>;
  getIntegration(id: string, options?: CallOptions): Result<AdminIntegrationDetail>;
  /** Owner-only read of the current COD payout details for an installed shipping integration. */
  getCodBankProfile(id: string, options?: CallOptions): Result<GetAdminCodBankProfileResult>;
  putCodBankProfile(
    id: string,
    body: PutAdminCodBankProfileBody,
    options?: CallOptions,
  ): Result<PutAdminCodBankProfileResult>;
  /** Explicit read-only probe of a complete saved version; no key/password accepted. */
  checkIntegration(
    id: string,
    body: CheckAdminIntegrationBody,
    options?: CallOptions,
  ): Result<AdminIntegrationCheck>;
  /**
   * Stores a candidate value, not used at runtime yet. `403 forbidden` `current_password_incorrect`; `409 rule_violation`
   * `integration_storage_disabled`, `integration_env_override`, `integration_revision_stale`, `integration_unavailable`;
   * `429`; `503` `step_up_unavailable`.
   */
  putIntegrationSecret(
    id: string,
    field: string,
    body: PutAdminIntegrationSecretBody,
    options?: CallOptions,
  ): Result<AdminIntegrationDetail>;
  /** `409 invalid_transition` `integration_version_not_retirable`; the password and limit answers of the save. */
  retireIntegrationSecret(
    id: string,
    body: RetireAdminIntegrationSecretBody,
    options?: CallOptions,
  ): Result<AdminIntegrationDetail>;
  /**
   * Activates stored email, payment or shipping credentials when enablement is delegated. `409 rule_violation`
   * `integration_legacy_work_open`, `integration_env_override`,
   * `integration_sender_required`, `integration_route_unset`, `integration_not_activatable`.
   */
  activateIntegration(
    id: string,
    body: AdminIntegrationChangeBody,
    options?: CallOptions,
  ): Result<AdminIntegrationDetail>;
  /** `409 invalid_transition` `integration_not_enabled` when it is already off. */
  disableIntegration(
    id: string,
    body: AdminIntegrationChangeBody,
    options?: CallOptions,
  ): Result<AdminIntegrationDetail>;
  /** `409 invalid_transition` `integration_version_not_revocable`. */
  revokeIntegrationSecret(
    id: string,
    body: RetireAdminIntegrationSecretBody,
    options?: CallOptions,
  ): Result<AdminIntegrationDetail>;

  // brands
  createBrand(body: CreateAdminBrandBody, options?: CallOptions): Result<AdminBrand>;
  listBrands(options?: AdminPageOptions): Result<AdminBrandList>;
  getBrand(id: string, options?: CallOptions): Result<AdminBrand>;
  updateBrand(id: string, body: UpdateAdminBrandBody, options?: CallOptions): Result<AdminBrand>;
  deleteBrand(id: string, options?: CallOptions): Result<undefined>;

  // home banners (ADR 0046)
  listHomeBanners(options?: CallOptions): Result<AdminHomeBannerList>;
  /** `409 rule_violation` `too_many_banners` at 50 stored banners. */
  createHomeBanner(body: CreateAdminHomeBannerBody, options?: CallOptions): Result<AdminHomeBanner>;
  /** `400 order_mismatch` unless `ids` is exactly the current set. */
  reorderHomeBanners(
    body: ReorderAdminHomeBannersBody,
    options?: CallOptions,
  ): Result<AdminHomeBannerList>;
  getHomeBanner(id: string, options?: CallOptions): Result<AdminHomeBanner>;
  updateHomeBanner(
    id: string,
    body: UpdateAdminHomeBannerBody,
    options?: CallOptions,
  ): Result<AdminHomeBanner>;
  deleteHomeBanner(id: string, options?: CallOptions): Result<undefined>;
  /** Search routes: `404` while `getConfig().search` is false. */
  getSearchStatus(options?: CallOptions): Result<AdminSearchStatus>;
  /** Records a full rebuild of every locale; job 14 runs it (`202`). */
  requestSearchRebuild(options?: CallOptions): Result<AdminSearchRebuild>;
  listSynonymGroups(options?: AdminListSynonymGroupsOptions): Result<AdminSynonymGroupList>;
  createSynonymGroup(
    body: CreateSynonymGroupBody,
    options?: CallOptions,
  ): Result<AdminSynonymGroup>;
  updateSynonymGroup(
    id: string,
    body: UpdateSynonymGroupBody,
    options?: CallOptions,
  ): Result<AdminSynonymGroup>;
  deleteSynonymGroup(id: string, options?: CallOptions): Result<undefined>;

  // categories
  createCategory(body: CreateAdminCategoryBody, options?: CallOptions): Result<AdminCategory>;
  listCategories(options?: AdminListCategoriesOptions): Result<AdminCategoryList>;
  getCategory(id: string, options?: CallOptions): Result<AdminCategory>;
  updateCategory(
    id: string,
    body: UpdateAdminCategoryBody,
    options?: CallOptions,
  ): Result<AdminCategory>;
  deleteCategory(id: string, options?: CallOptions): Result<undefined>;
  moveCategory(
    id: string,
    body: MoveAdminCategoryBody,
    options?: CallOptions,
  ): Result<AdminCategory>;

  // options
  createOption(body: CreateAdminOptionBody, options?: CallOptions): Result<AdminOption>;
  listOptions(options?: AdminPageOptions): Result<AdminOptionList>;
  getOption(id: string, options?: CallOptions): Result<AdminOptionWithValues>;
  updateOption(id: string, body: UpdateAdminOptionBody, options?: CallOptions): Result<AdminOption>;
  deleteOption(id: string, options?: CallOptions): Result<undefined>;
  createOptionValue(
    id: string,
    body: CreateAdminOptionValueBody,
    options?: CallOptions,
  ): Result<AdminOptionValue>;
  updateOptionValue(
    id: string,
    valueId: string,
    body: UpdateAdminOptionValueBody,
    options?: CallOptions,
  ): Result<AdminOptionValue>;
  deleteOptionValue(id: string, valueId: string, options?: CallOptions): Result<undefined>;

  // product types
  createProductType(
    body: CreateAdminProductTypeBody,
    options?: CallOptions,
  ): Result<AdminProductType>;
  listProductTypes(options?: AdminPageOptions): Result<AdminProductTypeList>;
  getProductType(id: string, options?: CallOptions): Result<AdminProductTypeDetail>;
  updateProductType(
    id: string,
    body: UpdateAdminProductTypeBody,
    options?: CallOptions,
  ): Result<AdminProductType>;
  deleteProductType(id: string, options?: CallOptions): Result<undefined>;
  /** `201` when the attribute was newly assigned, `200` when an assignment was updated; read `status`. */
  putProductTypeAttribute(
    id: string,
    attributeId: string,
    body: PutProductTypeAttributeBody,
    options?: CallOptions,
  ): Result<AdminProductTypeAttributeAssignment>;
  removeProductTypeAttribute(
    id: string,
    attributeId: string,
    options?: CallOptions,
  ): Result<undefined>;
  /** `201` when newly assigned, `200` when updated. */
  putProductTypeOption(
    id: string,
    optionId: string,
    body: PutProductTypeOptionBody,
    options?: CallOptions,
  ): Result<AdminProductTypeOptionAssignment>;
  removeProductTypeOption(id: string, optionId: string, options?: CallOptions): Result<undefined>;

  // prices
  listVariantPrices(id: string, variantId: string, options?: CallOptions): Result<AdminPriceList>;
  listProductPrices(id: string, options?: CallOptions): Result<AdminPriceList>;
  putProductPrices(
    id: string,
    body: PutProductPricesBody,
    options?: CallOptions,
  ): Result<AdminPriceList>;
  /** `201` for a new price, `200` for a changed one. `currency` is the ISO 4217 code in the path. */
  putVariantPrice(
    id: string,
    variantId: string,
    currency: string,
    body: PutVariantPriceBody,
    options?: CallOptions,
  ): Result<AdminPrice>;
  deleteVariantPrice(
    id: string,
    variantId: string,
    currency: string,
    options?: CallOptions,
  ): Result<undefined>;

  // products
  createProduct(body: CreateAdminProductBody, options?: CallOptions): Result<AdminProduct>;
  listProducts(options?: AdminListProductsOptions): Result<AdminProductList>;
  getProduct(id: string, options?: CallOptions): Result<AdminProduct>;
  updateProduct(
    id: string,
    body: UpdateAdminProductBody,
    options?: CallOptions,
  ): Result<AdminProduct>;
  deleteProduct(id: string, options?: CallOptions): Result<undefined>;
  publishProduct(id: string, options?: CallOptions): Result<AdminProduct>;
  unpublishProduct(id: string, options?: CallOptions): Result<AdminProduct>;
  archiveProduct(id: string, options?: CallOptions): Result<AdminProduct>;
  restoreProduct(id: string, options?: CallOptions): Result<AdminProduct>;
  putProductCategories(
    id: string,
    body: PutProductCategoriesBody,
    options?: CallOptions,
  ): Result<AdminProduct>;
  putProductMedia(
    id: string,
    body: PutProductMediaBody,
    options?: CallOptions,
  ): Result<AdminProduct>;
  putProductOptions(
    id: string,
    body: PutProductOptionsBody,
    options?: CallOptions,
  ): Result<AdminProduct>;
  addProductOptionValue(
    id: string,
    optionId: string,
    body: AddProductOptionValueBody,
    options?: CallOptions,
  ): Result<AdminProduct>;

  // variants
  listVariants(id: string, options?: AdminPageOptions): Result<AdminVariantList>;
  createVariant(
    id: string,
    body: CreateAdminVariantBody,
    options?: CallOptions,
  ): Result<AdminVariant>;
  generateVariants(id: string, options?: CallOptions): Result<GenerateVariantsResult>;
  getVariant(id: string, variantId: string, options?: CallOptions): Result<AdminVariant>;
  updateVariant(
    id: string,
    variantId: string,
    body: UpdateAdminVariantBody,
    options?: CallOptions,
  ): Result<AdminVariant>;
  deleteVariant(id: string, variantId: string, options?: CallOptions): Result<undefined>;
}

/**
 * The admin API client. It shares the request builder and the response parser with the store client, so the same
 * rules hold: `X-Fluxkit-CSRF: 1` on every request that is not GET or HEAD (the sign-in included), a JSON content
 * type exactly when there is a JSON body (the upload sends raw bytes as `application/octet-stream`), `credentials: "same-origin"`, one `fetch` per call and never a retry or a replay.
 */
/** Header-safe: visible ASCII only, so a key can never inject a header or be silently altered. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

export function createAdminClient(options: AdminClientOptions): AdminClient {
  const send = createTransport(options);

  function call<T>(name: AdminOperationName, parts: CallParts): Result<T> {
    return send<T>(ADMIN_OPERATIONS[name], parts);
  }

  return {
    login: (body, opts) => call("login", { body, options: opts }),
    logout: (opts) => call("logout", { options: opts }),
    getMe: (opts) => call("getMe", { options: opts }),
    changePassword: (body, opts) => call("changePassword", { body, options: opts }),

    listUsers: (opts) => call("listUsers", { options: opts }),
    createUser: (body, opts) => call("createUser", { body, options: opts }),
    getUser: (id, opts) => call("getUser", { pathParams: { id }, options: opts }),
    updateUser: (id, body, opts) => call("updateUser", { pathParams: { id }, body, options: opts }),
    resetUserPassword: (id, body, opts) =>
      call("resetUserPassword", { pathParams: { id }, body, options: opts }),

    getConfig: (opts) => call("getConfig", { options: opts }),

    uploadMedia: async (bytes, opts) => {
      const isBytes =
        bytes instanceof Blob || bytes instanceof ArrayBuffer || bytes instanceof Uint8Array;
      if (!isBytes) {
        throw new InvalidRequestError("uploadMedia takes a Blob, an ArrayBuffer or a Uint8Array.");
      }
      return call<AdminMediaUpload>("uploadMedia", {
        rawBody: { bytes, contentType: BINARY_CONTENT_TYPE },
        options: opts,
      });
    },

    listCustomers: (opts) => call("listCustomers", { options: opts }),
    getCustomer: (id, opts) => call("getCustomer", { pathParams: { id }, options: opts }),
    updateCustomer: (id, body, opts) =>
      call("updateCustomer", { pathParams: { id }, body, options: opts }),
    unlockCustomer: (id, opts) => call("unlockCustomer", { pathParams: { id }, options: opts }),

    getProductInventory: (id, opts) =>
      call("getProductInventory", { pathParams: { id }, options: opts }),
    getVariantInventory: (id, variantId, opts) =>
      call("getVariantInventory", { pathParams: { id, variantId }, options: opts }),
    adjustInventory: (id, variantId, body, opts) =>
      call("adjustInventory", { pathParams: { id, variantId }, body, options: opts }),
    listStockMovements: (id, variantId, opts) =>
      call("listStockMovements", { pathParams: { id, variantId }, options: opts }),
    listReservations: (id, variantId, opts) =>
      call("listReservations", { pathParams: { id, variantId }, options: opts }),
    listLocations: (opts) => call("listLocations", { options: opts }),

    getSalesReport: (opts) => call("getSalesReport", { options: opts }),
    listOrders: (opts) => call("listOrders", { options: opts }),
    getOrder: (id, opts) => call("getOrder", { pathParams: { id }, options: opts }),
    cancelOrder: (id, body, opts) =>
      call("cancelOrder", { pathParams: { id }, body, options: opts }),
    markOrderPaid: (id, body, opts) =>
      call("markOrderPaid", { pathParams: { id }, body, options: opts }),
    markOrderFulfilled: (id, opts) =>
      call("markOrderFulfilled", { pathParams: { id }, options: opts }),
    settleCodOrder: (id, body, opts) =>
      call("settleCodOrder", { pathParams: { id }, body, options: opts }),
    closeCodOrder: (id, body, opts) =>
      call("closeCodOrder", { pathParams: { id }, body, options: opts }),
    resolveCodAttention: (id, attentionId, body, opts) =>
      call("resolveCodAttention", { pathParams: { id, attentionId }, body, options: opts }),
    listCodAttention: (opts) => call("listCodAttention", { options: opts }),

    listShipments: (id, opts) => call("listShipments", { pathParams: { id }, options: opts }),
    createShipment: (id, body, opts) =>
      call("createShipment", { pathParams: { id }, body, options: opts }),
    recordManualShipment: (id, body, opts) =>
      call("recordManualShipment", { pathParams: { id }, body, options: opts }),
    reconcileShipment: (id, shipmentId, opts) =>
      call("reconcileShipment", { pathParams: { id, shipmentId }, options: opts }),
    cancelShipment: (id, shipmentId, opts) =>
      call("cancelShipment", { pathParams: { id, shipmentId }, options: opts }),
    refreshShipment: (id, shipmentId, opts) =>
      call("refreshShipment", { pathParams: { id, shipmentId }, options: opts }),
    confirmShipmentAbsent: (id, shipmentId, body, opts) =>
      call("confirmShipmentAbsent", { pathParams: { id, shipmentId }, body, options: opts }),
    getShipmentLabel: (id, shipmentId, opts) =>
      call("getShipmentLabel", { pathParams: { id, shipmentId }, options: opts }),

    listOrderPayments: (id, opts) =>
      call("listOrderPayments", { pathParams: { id }, options: opts }),
    refundPayment: async (id, paymentId, body, opts) => {
      const key: unknown = (opts as Partial<AdminRefundOptions> | undefined)?.idempotencyKey;
      if (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key)) {
        throw new InvalidRequestError(
          "POST /admin/orders/{id}/payments/{paymentId}/refunds needs an idempotencyKey (1 to 255 visible ASCII characters).",
        );
      }
      return call("refundPayment", {
        pathParams: { id, paymentId },
        body,
        headers: { "Idempotency-Key": key },
        options: opts,
      });
    },
    resyncPayment: (id, paymentId, opts) =>
      call("resyncPayment", { pathParams: { id, paymentId }, options: opts }),
    listPayments: (opts) => {
      const { needsAttention, ...rest } = opts ?? {};
      return call("listPayments", {
        options: {
          ...rest,
          ...(needsAttention === undefined ? {} : { needsAttention: String(needsAttention) }),
        } as CallOptions,
      });
    },
    clearPaymentAttention: (paymentId, opts) =>
      call("clearPaymentAttention", { pathParams: { paymentId }, options: opts }),
    resolveRefund: (paymentId, refundId, body, opts) =>
      call("resolveRefund", { pathParams: { paymentId, refundId }, body, options: opts }),

    createAttribute: (body, opts) => call("createAttribute", { body, options: opts }),
    listAttributes: (opts) => call("listAttributes", { options: opts }),
    getAttribute: (id, opts) => call("getAttribute", { pathParams: { id }, options: opts }),
    updateAttribute: (id, body, opts) =>
      call("updateAttribute", { pathParams: { id }, body, options: opts }),
    deleteAttribute: (id, opts) => call("deleteAttribute", { pathParams: { id }, options: opts }),
    createAttributeOption: (id, body, opts) =>
      call("createAttributeOption", { pathParams: { id }, body, options: opts }),
    updateAttributeOption: (id, optionId, body, opts) =>
      call("updateAttributeOption", { pathParams: { id, optionId }, body, options: opts }),
    deleteAttributeOption: (id, optionId, opts) =>
      call("deleteAttributeOption", { pathParams: { id, optionId }, options: opts }),

    createShippingMethod: (body, opts) => call("createShippingMethod", { body, options: opts }),
    listShippingMethods: (opts) => call("listShippingMethods", { options: opts }),
    getShippingMethod: (id, opts) =>
      call("getShippingMethod", { pathParams: { id }, options: opts }),
    updateShippingMethod: (id, body, opts) =>
      call("updateShippingMethod", { pathParams: { id }, body, options: opts }),
    deleteShippingMethod: (id, opts) =>
      call("deleteShippingMethod", { pathParams: { id }, options: opts }),
    getShippingProviderSettings: (code, opts) =>
      call("getShippingProviderSettings", { pathParams: { code }, options: opts }),
    putShippingProviderSettings: (code, body, opts) =>
      call("putShippingProviderSettings", { pathParams: { code }, body, options: opts }),
    checkShippingProvider: (code, opts) =>
      call("checkShippingProvider", { pathParams: { code }, options: opts }),

    privacyLookup: (body, opts) => call("privacyLookup", { body, options: opts }),
    listPrivacyRequests: (opts) => call("listPrivacyRequests", { options: opts }),
    createPrivacyRequest: (body, opts) => call("createPrivacyRequest", { body, options: opts }),
    getPrivacyRequest: (id, opts) =>
      call("getPrivacyRequest", { pathParams: { id }, options: opts }),
    exportPrivacyRequest: (id, body, opts) =>
      call("exportPrivacyRequest", { pathParams: { id }, body, options: opts }),
    previewPrivacyErasure: (id, body, opts) =>
      call("previewPrivacyErasure", { pathParams: { id }, body, options: opts }),
    erasePrivacyRequest: (id, body, opts) =>
      call("erasePrivacyRequest", { pathParams: { id }, body, options: opts }),
    rejectPrivacyRequest: (id, body, opts) =>
      call("rejectPrivacyRequest", { pathParams: { id }, body, options: opts }),
    listAuditEvents: (opts) => call("listAuditEvents", { options: opts }),

    listEmailSuppressions: (opts) => call("listEmailSuppressions", { options: opts }),
    removeEmailSuppression: (id, opts) =>
      call("removeEmailSuppression", { pathParams: { id }, options: opts }),
    getEmailStatus: (opts) => call("getEmailStatus", { options: opts }),
    sendTestEmail: (body, opts) => call("sendTestEmail", { body, options: opts }),
    listEmailMessages: (opts) => call("listEmailMessages", { options: opts }),
    getEmailMessage: (id, opts) => call("getEmailMessage", { pathParams: { id }, options: opts }),
    resendEmailMessage: (id, opts) =>
      call("resendEmailMessage", { pathParams: { id }, options: opts }),
    cancelEmailMessage: (id, opts) =>
      call("cancelEmailMessage", { pathParams: { id }, options: opts }),
    listEmailTemplates: (opts) => call("listEmailTemplates", { options: opts }),
    previewEmailTemplate: (key, opts) =>
      call("previewEmailTemplate", { pathParams: { key }, options: opts }),

    listIntegrations: (opts) => call("listIntegrations", { options: opts }),
    setEmailRouteMode: (body, opts) => call("setEmailRouteMode", { body, options: opts }),
    getIntegration: (id, opts) => call("getIntegration", { pathParams: { id }, options: opts }),
    getCodBankProfile: (id, opts) =>
      call("getCodBankProfile", { pathParams: { id }, options: opts }),
    putCodBankProfile: (id, body, opts) =>
      call("putCodBankProfile", { pathParams: { id }, body, options: opts }),
    checkIntegration: (id, body, opts) =>
      call("checkIntegration", { pathParams: { id }, body, options: opts }),
    putIntegrationSecret: (id, field, body, opts) =>
      call("putIntegrationSecret", { pathParams: { id, field }, body, options: opts }),
    retireIntegrationSecret: (id, body, opts) =>
      call("retireIntegrationSecret", { pathParams: { id }, body, options: opts }),
    activateIntegration: (id, body, opts) =>
      call("activateIntegration", { pathParams: { id }, body, options: opts }),
    disableIntegration: (id, body, opts) =>
      call("disableIntegration", { pathParams: { id }, body, options: opts }),
    revokeIntegrationSecret: (id, body, opts) =>
      call("revokeIntegrationSecret", { pathParams: { id }, body, options: opts }),

    createBrand: (body, opts) => call("createBrand", { body, options: opts }),
    listBrands: (opts) => call("listBrands", { options: opts }),
    getBrand: (id, opts) => call("getBrand", { pathParams: { id }, options: opts }),
    updateBrand: (id, body, opts) =>
      call("updateBrand", { pathParams: { id }, body, options: opts }),
    deleteBrand: (id, opts) => call("deleteBrand", { pathParams: { id }, options: opts }),
    listHomeBanners: (opts) => call("listHomeBanners", { options: opts }),
    createHomeBanner: (body, opts) => call("createHomeBanner", { body, options: opts }),
    reorderHomeBanners: (body, opts) => call("reorderHomeBanners", { body, options: opts }),
    getHomeBanner: (id, opts) => call("getHomeBanner", { pathParams: { id }, options: opts }),
    updateHomeBanner: (id, body, opts) =>
      call("updateHomeBanner", { pathParams: { id }, body, options: opts }),
    deleteHomeBanner: (id, opts) => call("deleteHomeBanner", { pathParams: { id }, options: opts }),
    getSearchStatus: (opts) => call("getSearchStatus", { options: opts }),
    requestSearchRebuild: (opts) => call("requestSearchRebuild", { options: opts }),
    listSynonymGroups: (opts) => call("listSynonymGroups", { options: opts }),
    createSynonymGroup: (body, opts) => call("createSynonymGroup", { body, options: opts }),
    updateSynonymGroup: (id, body, opts) =>
      call("updateSynonymGroup", { pathParams: { id }, body, options: opts }),
    deleteSynonymGroup: (id, opts) =>
      call("deleteSynonymGroup", { pathParams: { id }, options: opts }),

    createCategory: (body, opts) => call("createCategory", { body, options: opts }),
    listCategories: (opts) => call("listCategories", { options: opts }),
    getCategory: (id, opts) => call("getCategory", { pathParams: { id }, options: opts }),
    updateCategory: (id, body, opts) =>
      call("updateCategory", { pathParams: { id }, body, options: opts }),
    deleteCategory: (id, opts) => call("deleteCategory", { pathParams: { id }, options: opts }),
    moveCategory: (id, body, opts) =>
      call("moveCategory", { pathParams: { id }, body, options: opts }),

    createOption: (body, opts) => call("createOption", { body, options: opts }),
    listOptions: (opts) => call("listOptions", { options: opts }),
    getOption: (id, opts) => call("getOption", { pathParams: { id }, options: opts }),
    updateOption: (id, body, opts) =>
      call("updateOption", { pathParams: { id }, body, options: opts }),
    deleteOption: (id, opts) => call("deleteOption", { pathParams: { id }, options: opts }),
    createOptionValue: (id, body, opts) =>
      call("createOptionValue", { pathParams: { id }, body, options: opts }),
    updateOptionValue: (id, valueId, body, opts) =>
      call("updateOptionValue", { pathParams: { id, valueId }, body, options: opts }),
    deleteOptionValue: (id, valueId, opts) =>
      call("deleteOptionValue", { pathParams: { id, valueId }, options: opts }),

    createProductType: (body, opts) => call("createProductType", { body, options: opts }),
    listProductTypes: (opts) => call("listProductTypes", { options: opts }),
    getProductType: (id, opts) => call("getProductType", { pathParams: { id }, options: opts }),
    updateProductType: (id, body, opts) =>
      call("updateProductType", { pathParams: { id }, body, options: opts }),
    deleteProductType: (id, opts) =>
      call("deleteProductType", { pathParams: { id }, options: opts }),
    putProductTypeAttribute: (id, attributeId, body, opts) =>
      call("putProductTypeAttribute", { pathParams: { id, attributeId }, body, options: opts }),
    removeProductTypeAttribute: (id, attributeId, opts) =>
      call("removeProductTypeAttribute", { pathParams: { id, attributeId }, options: opts }),
    putProductTypeOption: (id, optionId, body, opts) =>
      call("putProductTypeOption", { pathParams: { id, optionId }, body, options: opts }),
    removeProductTypeOption: (id, optionId, opts) =>
      call("removeProductTypeOption", { pathParams: { id, optionId }, options: opts }),

    listVariantPrices: (id, variantId, opts) =>
      call("listVariantPrices", { pathParams: { id, variantId }, options: opts }),
    listProductPrices: (id, opts) =>
      call("listProductPrices", { pathParams: { id }, options: opts }),
    putProductPrices: (id, body, opts) =>
      call("putProductPrices", { pathParams: { id }, body, options: opts }),
    putVariantPrice: (id, variantId, currency, body, opts) =>
      call("putVariantPrice", { pathParams: { id, variantId, currency }, body, options: opts }),
    deleteVariantPrice: (id, variantId, currency, opts) =>
      call("deleteVariantPrice", { pathParams: { id, variantId, currency }, options: opts }),

    createProduct: (body, opts) => call("createProduct", { body, options: opts }),
    listProducts: (opts) => call("listProducts", { options: opts }),
    getProduct: (id, opts) => call("getProduct", { pathParams: { id }, options: opts }),
    updateProduct: (id, body, opts) =>
      call("updateProduct", { pathParams: { id }, body, options: opts }),
    deleteProduct: (id, opts) => call("deleteProduct", { pathParams: { id }, options: opts }),
    publishProduct: (id, opts) => call("publishProduct", { pathParams: { id }, options: opts }),
    unpublishProduct: (id, opts) => call("unpublishProduct", { pathParams: { id }, options: opts }),
    archiveProduct: (id, opts) => call("archiveProduct", { pathParams: { id }, options: opts }),
    restoreProduct: (id, opts) => call("restoreProduct", { pathParams: { id }, options: opts }),
    putProductCategories: (id, body, opts) =>
      call("putProductCategories", { pathParams: { id }, body, options: opts }),
    putProductMedia: (id, body, opts) =>
      call("putProductMedia", { pathParams: { id }, body, options: opts }),
    putProductOptions: (id, body, opts) =>
      call("putProductOptions", { pathParams: { id }, body, options: opts }),
    addProductOptionValue: (id, optionId, body, opts) =>
      call("addProductOptionValue", { pathParams: { id, optionId }, body, options: opts }),

    listVariants: (id, opts) => call("listVariants", { pathParams: { id }, options: opts }),
    createVariant: (id, body, opts) =>
      call("createVariant", { pathParams: { id }, body, options: opts }),
    generateVariants: (id, opts) => call("generateVariants", { pathParams: { id }, options: opts }),
    getVariant: (id, variantId, opts) =>
      call("getVariant", { pathParams: { id, variantId }, options: opts }),
    updateVariant: (id, variantId, body, opts) =>
      call("updateVariant", { pathParams: { id, variantId }, body, options: opts }),
    deleteVariant: (id, variantId, opts) =>
      call("deleteVariant", { pathParams: { id, variantId }, options: opts }),
  };
}
