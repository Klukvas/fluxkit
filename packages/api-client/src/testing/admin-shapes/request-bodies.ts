// Admin API request body shapes, one per JSON-body operation (`body.<operation>`). Test-only; the admin contract specs compare them with `docs/api/openapi.json`.

import type * as Admin from "../../admin-types.js";
import type { Shape } from "../shape.js";
import { inputType, json, localized, money, moneyInput, role, uuid } from "./common.js";
import { resolutionOutcome } from "./payments.js";
import { level } from "./product-types.js";
import { codMode, shippingKind, shippingPricing } from "./shipping.js";

export const body = {
  privacyLookup: { object: { email: "string" } } satisfies Shape<Admin.AdminPrivacyLookupBody>,
  createPrivacyRequest: {
    object: {
      kind: { enum: ["export", "erasure"] },
      subject: { oneOf: [{ object: { customerId: "string" } }, { object: { email: "string" } }] },
      note: { optional: "string" },
    },
  } satisfies Shape<Admin.CreatePrivacyRequestBody>,
  exportPrivacyRequest: {
    object: { email: { optional: "string" } },
  } satisfies Shape<Admin.ExportPrivacyRequestBody>,
  erasePrivacyRequest: {
    object: { email: { optional: "string" }, confirm: { literal: true } },
  } satisfies Shape<Admin.ErasePrivacyRequestBody>,
  rejectPrivacyRequest: {
    object: { reasonCode: "string", note: { optional: "string" } },
  } satisfies Shape<Admin.RejectPrivacyRequestBody>,
  login: { object: { email: "string", password: "string" } } satisfies Shape<Admin.AdminLoginBody>,
  changePassword: {
    object: { currentPassword: "string", newPassword: "string" },
  } satisfies Shape<Admin.AdminChangePasswordBody>,
  createUser: {
    object: {
      email: "string",
      role,
      password: "string",
      currentPassword: { optional: "string" },
    },
  } satisfies Shape<Admin.CreateAdminUserBody>,
  updateUser: {
    object: {
      role: { optional: role },
      isActive: { optional: "boolean" },
      currentPassword: { optional: "string" },
    },
  } satisfies Shape<Admin.UpdateAdminUserBody>,
  resetUserPassword: {
    object: { newPassword: "string", currentPassword: { optional: "string" } },
  } satisfies Shape<Admin.ResetAdminUserPasswordBody>,
  updateCustomer: {
    object: { isActive: "boolean" },
  } satisfies Shape<Admin.UpdateAdminCustomerBody>,
  adjustInventory: {
    object: {
      locationId: { optional: uuid },
      delta: { optional: "number" },
      setOnHand: { optional: "number" },
      kind: { enum: ["receipt", "adjustment", "return"] },
      reason: { optional: { nullable: "string" } },
      reference: { optional: { nullable: "string" } },
    },
  } satisfies Shape<Admin.AdjustInventoryBody>,
  cancelOrder: { object: { reason: "string" } } satisfies Shape<Admin.CancelAdminOrderBody>,
  createShipment: {
    object: {
      weightGrams: "integer",
      lengthMm: "integer",
      widthMm: "integer",
      heightMm: "integer",
      description: "string",
      declaredValue: { optional: moneyInput },
      payer: { optional: { enum: ["sender", "recipient"] } },
    },
  } satisfies Shape<Admin.CreateAdminShipmentBody>,
  recordManualShipment: {
    object: { trackingNumber: "string", codAmount: money },
  } satisfies Shape<Admin.RecordManualAdminShipmentBody>,
  confirmShipmentAbsent: {
    object: { reason: "string" },
  } satisfies Shape<Admin.ConfirmAdminShipmentAbsentBody>,
  markOrderPaid: {
    object: { reference: "string", amount: moneyInput },
  } satisfies Shape<Admin.MarkAdminOrderPaidBody>,
  settleCodOrder: {
    object: { payoutReference: "string", gross: moneyInput, net: { optional: moneyInput } },
  } satisfies Shape<Admin.SettleAdminCodOrderBody>,
  closeCodOrder: {
    object: {
      disposition: { enum: ["returned", "lost"] },
      reason: "string",
      evidenceReference: { optional: "string" },
    },
  } satisfies Shape<Admin.CloseAdminCodOrderBody>,
  resolveCodAttention: {
    object: { note: "string" },
  } satisfies Shape<Admin.ResolveAdminCodAttentionBody>,
  refundPayment: {
    object: { amount: moneyInput, note: "string" },
  } satisfies Shape<Admin.RefundAdminPaymentBody>,
  resolveRefund: {
    object: {
      expectedStatus: { enum: ["unknown", "processing"] },
      outcome: resolutionOutcome,
      evidenceReference: "string",
    },
  } satisfies Shape<Admin.ResolveAdminRefundBody>,
  createAttribute: {
    object: {
      code: "string",
      name: localized,
      description: { optional: localized },
      inputType,
      isLocalized: { optional: "boolean" },
      unit: { optional: { nullable: "string" } },
      validation: { optional: json },
      isFilterable: { optional: "boolean" },
      isSearchable: { optional: "boolean" },
      isVisibleOnStorefront: { optional: "boolean" },
      isComparable: { optional: "boolean" },
      isSortable: { optional: "boolean" },
      isInternal: { optional: "boolean" },
    },
  } satisfies Shape<Admin.CreateAdminAttributeBody>,
  updateAttribute: {
    object: {
      name: { optional: localized },
      description: { optional: { nullable: localized } },
      inputType: { optional: inputType },
      isLocalized: { optional: "boolean" },
      unit: { optional: { nullable: "string" } },
      validation: { optional: json },
      isFilterable: { optional: "boolean" },
      isSearchable: { optional: "boolean" },
      isVisibleOnStorefront: { optional: "boolean" },
      isComparable: { optional: "boolean" },
      isSortable: { optional: "boolean" },
      isInternal: { optional: "boolean" },
    },
  } satisfies Shape<Admin.UpdateAdminAttributeBody>,
  createAttributeOption: {
    object: { code: "string", label: localized, position: { optional: "integer" } },
  } satisfies Shape<Admin.CreateAdminAttributeOptionBody>,
  updateAttributeOption: {
    object: { label: { optional: localized }, position: { optional: "integer" } },
  } satisfies Shape<Admin.UpdateAdminAttributeOptionBody>,
  createShippingMethod: {
    object: {
      code: "string",
      title: localized,
      description: { optional: localized },
      kind: shippingKind,
      providerCode: { optional: { nullable: "string" } },
      providerService: { optional: { nullable: "string" } },
      pricing: shippingPricing,
      countryCodes: { array: "string" },
      isActive: { optional: "boolean" },
      position: { optional: "integer" },
      codEnabled: { optional: "boolean" },
      codMode: { optional: codMode },
    },
  } satisfies Shape<Admin.CreateAdminShippingMethodBody>,
  updateShippingMethod: {
    object: {
      title: { optional: localized },
      description: { optional: { nullable: localized } },
      kind: { optional: shippingKind },
      providerCode: { optional: { nullable: "string" } },
      providerService: { optional: { nullable: "string" } },
      pricing: { optional: shippingPricing },
      countryCodes: { optional: { array: "string" } },
      isActive: { optional: "boolean" },
      position: { optional: "integer" },
      codEnabled: { optional: "boolean" },
      codMode: { optional: codMode },
    },
  } satisfies Shape<Admin.UpdateAdminShippingMethodBody>,
  putShippingProviderSettings: {
    object: { settings: json },
  } satisfies Shape<Admin.PutAdminShippingProviderSettingsBody>,
  sendTestEmail: {
    object: { locale: { optional: "string" } },
  } satisfies Shape<Admin.SendAdminTestEmailBody>,
  putIntegrationSecret: {
    object: {
      expectedRevision: "integer",
      value: "string",
      currentPassword: "string",
      environment: { optional: "string" },
    },
  } satisfies Shape<Admin.PutAdminIntegrationSecretBody>,
  putCodBankProfile: {
    object: {
      expectedVersion: "integer",
      currentPassword: "string",
      contractNumber: "string",
      merchantTaxId: "string",
      iban: "string",
      currency: { enum: ["UAH"] },
    },
  } satisfies Shape<Admin.PutAdminCodBankProfileBody>,
  checkIntegration: {
    object: { expectedRevision: "integer", versionId: "string" },
  } satisfies Shape<Admin.CheckAdminIntegrationBody>,
  retireIntegrationSecret: {
    object: { expectedRevision: "integer", versionId: "string", currentPassword: "string" },
  } satisfies Shape<Admin.RetireAdminIntegrationSecretBody>,
  activateIntegration: {
    object: { expectedRevision: "integer", currentPassword: "string" },
  } satisfies Shape<Admin.AdminIntegrationChangeBody>,
  setEmailRouteMode: {
    object: {
      mode: { enum: ["equal", "resend"] },
      expectedRevision: "integer",
      currentPassword: "string",
    },
  } satisfies Shape<Admin.SetAdminEmailRouteBody>,
  disableIntegration: {
    object: { expectedRevision: "integer", currentPassword: "string" },
  } satisfies Shape<Admin.AdminIntegrationChangeBody>,
  revokeIntegrationSecret: {
    object: { expectedRevision: "integer", versionId: "string", currentPassword: "string" },
  } satisfies Shape<Admin.RetireAdminIntegrationSecretBody>,
  createBrand: {
    object: {
      name: localized,
      description: { optional: localized },
      logoUrl: { optional: "string" },
      slug: { optional: "string" },
    },
  } satisfies Shape<Admin.CreateAdminBrandBody>,
  updateBrand: {
    object: {
      name: { optional: localized },
      description: { optional: { nullable: localized } },
      logoUrl: { optional: { nullable: "string" } },
      slug: { optional: "string" },
    },
  } satisfies Shape<Admin.UpdateAdminBrandBody>,
  createSynonymGroup: {
    object: { locale: "string", terms: { array: "string" } },
  } satisfies Shape<Admin.CreateSynonymGroupBody>,
  createHomeBanner: {
    object: {
      layout: { optional: { enum: ["card", "image"] } },
      title: { optional: { nullable: localized } },
      text: { optional: { nullable: localized } },
      imageAlt: { optional: { nullable: localized } },
      imageUploadId: "string",
      images: { optional: { array: { object: { locale: "string", imageUploadId: "string" } } } },
      link: "string",
      tone: { optional: { enum: ["surface", "accent"] } },
      isActive: { optional: "boolean" },
      startsAt: { optional: { nullable: "string" } },
      endsAt: { optional: { nullable: "string" } },
    },
  } satisfies Shape<Admin.CreateAdminHomeBannerBody>,
  updateHomeBanner: {
    object: {
      layout: { optional: { enum: ["card", "image"] } },
      title: { optional: { nullable: localized } },
      text: { optional: { nullable: localized } },
      imageAlt: { optional: { nullable: localized } },
      imageUploadId: { optional: "string" },
      images: { optional: { array: { object: { locale: "string", imageUploadId: "string" } } } },
      link: { optional: "string" },
      tone: { optional: { enum: ["surface", "accent"] } },
      isActive: { optional: "boolean" },
      startsAt: { optional: { nullable: "string" } },
      endsAt: { optional: { nullable: "string" } },
    },
  } satisfies Shape<Admin.UpdateAdminHomeBannerBody>,
  reorderHomeBanners: {
    object: { ids: { array: "string" } },
  } satisfies Shape<Admin.ReorderAdminHomeBannersBody>,
  updateSynonymGroup: {
    object: { terms: { array: "string" } },
  } satisfies Shape<Admin.UpdateSynonymGroupBody>,
  createCategory: {
    object: {
      name: localized,
      description: { optional: localized },
      slug: { optional: "string" },
      parentId: { optional: { nullable: uuid } },
      position: { optional: "integer" },
      isActive: { optional: "boolean" },
    },
  } satisfies Shape<Admin.CreateAdminCategoryBody>,
  updateCategory: {
    object: {
      name: { optional: localized },
      description: { optional: { nullable: localized } },
      slug: { optional: "string" },
      isActive: { optional: "boolean" },
    },
  } satisfies Shape<Admin.UpdateAdminCategoryBody>,
  moveCategory: {
    object: { parentId: { nullable: uuid }, position: { optional: "integer" } },
  } satisfies Shape<Admin.MoveAdminCategoryBody>,
  createOption: {
    object: { code: "string", name: localized },
  } satisfies Shape<Admin.CreateAdminOptionBody>,
  updateOption: {
    object: { name: { optional: localized } },
  } satisfies Shape<Admin.UpdateAdminOptionBody>,
  createOptionValue: {
    object: { code: "string", label: localized, position: { optional: "integer" } },
  } satisfies Shape<Admin.CreateAdminOptionValueBody>,
  updateOptionValue: {
    object: { label: { optional: localized }, position: { optional: "integer" } },
  } satisfies Shape<Admin.UpdateAdminOptionValueBody>,
  createProductType: {
    object: {
      code: "string",
      name: localized,
      requiresShipping: { optional: "boolean" },
      optionGuidePage: { optional: { nullable: "string" } },
    },
  } satisfies Shape<Admin.CreateAdminProductTypeBody>,
  updateProductType: {
    object: {
      name: { optional: localized },
      requiresShipping: { optional: "boolean" },
      optionGuidePage: { optional: { nullable: "string" } },
    },
  } satisfies Shape<Admin.UpdateAdminProductTypeBody>,
  putProductTypeAttribute: {
    object: {
      level,
      isRequired: { optional: "boolean" },
      position: { optional: "integer" },
    },
  } satisfies Shape<Admin.PutProductTypeAttributeBody>,
  putProductTypeOption: {
    object: { position: { optional: "integer" }, splitsListing: { optional: "boolean" } },
  } satisfies Shape<Admin.PutProductTypeOptionBody>,
  putProductPrices: {
    object: {
      items: {
        array: {
          object: {
            variantId: uuid,
            currency: "string",
            amount: "number",
            compareAtAmount: { optional: { nullable: "number" } },
          },
        },
      },
    },
  } satisfies Shape<Admin.PutProductPricesBody>,
  putVariantPrice: {
    object: { amount: "number", compareAtAmount: { optional: { nullable: "number" } } },
  } satisfies Shape<Admin.PutVariantPriceBody>,
  createProduct: {
    object: {
      productTypeId: uuid,
      title: localized,
      description: { optional: localized },
      brandId: { optional: { nullable: uuid } },
      slug: { optional: "string" },
      attributes: { optional: json },
    },
  } satisfies Shape<Admin.CreateAdminProductBody>,
  updateProduct: {
    object: {
      expectedUpdatedAt: { optional: "string" },
      productTypeId: { optional: uuid },
      title: { optional: localized },
      description: { optional: { nullable: localized } },
      brandId: { optional: { nullable: uuid } },
      slug: { optional: "string" },
      attributes: { optional: json },
    },
  } satisfies Shape<Admin.UpdateAdminProductBody>,
  putProductCategories: {
    object: {
      categories: { array: { object: { categoryId: uuid, position: { optional: "integer" } } } },
      primaryCategoryId: { optional: { nullable: uuid } },
    },
  } satisfies Shape<Admin.PutProductCategoriesBody>,
  putProductMedia: {
    object: {
      media: {
        array: {
          object: {
            url: "string",
            alt: { optional: { nullable: localized } },
            position: { optional: "integer" },
            optionId: { optional: { nullable: uuid } },
            optionValueId: { optional: { nullable: uuid } },
          },
        },
      },
    },
  } satisfies Shape<Admin.PutProductMediaBody>,
  putProductOptions: {
    object: { options: { array: { object: { optionId: uuid, valueIds: { array: uuid } } } } },
  } satisfies Shape<Admin.PutProductOptionsBody>,
  addProductOptionValue: {
    object: { valueId: uuid },
  } satisfies Shape<Admin.AddProductOptionValueBody>,
  createVariant: {
    object: {
      optionValueIds: { array: uuid },
      sku: { optional: "string" },
      barcode: { optional: { nullable: "string" } },
      attributes: { optional: json },
      isActive: { optional: "boolean" },
      trackInventory: { optional: "boolean" },
      allowBackorder: { optional: "boolean" },
      maxOrderQuantity: { optional: { nullable: "integer" } },
    },
  } satisfies Shape<Admin.CreateAdminVariantBody>,
  updateVariant: {
    object: {
      expectedUpdatedAt: { optional: "string" },
      sku: { optional: "string" },
      barcode: { optional: { nullable: "string" } },
      attributes: { optional: json },
      isActive: { optional: "boolean" },
      trackInventory: { optional: "boolean" },
      allowBackorder: { optional: "boolean" },
      maxOrderQuantity: { optional: { nullable: "integer" } },
      position: { optional: "integer" },
      isDefault: { optional: "boolean" },
    },
  } satisfies Shape<Admin.UpdateAdminVariantBody>,
} as const;
