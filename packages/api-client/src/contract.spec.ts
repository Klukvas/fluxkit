import { readFileSync } from "node:fs";
import { describe, expect, expectTypeOf, it } from "vitest";
import { OPERATIONS, type OperationName, type StoreClient, type StoreResult } from "./index.js";
import type {
  AccountResult,
  AddCartItemBody,
  AddressInput,
  Address,
  AttributeValue,
  AuthResult,
  Cart,
  CartLine,
  CartLineNotice,
  CategoryList,
  HomeBannerList,
  ChangePasswordBody,
  PasswordResetAccepted,
  PasswordResetConfirmBody,
  PasswordResetRequestBody,
  VerifyEmailBody,
  PaymentMethods,
  PaymentMethodsBody,
  PaymentMethodBody,
  GuestPaymentMethodBody,
  CheckoutBody,
  CheckoutResult,
  CreateAccountOrderPaymentBody,
  CreatedPayment,
  CreateOrderPaymentBody,
  Customer,
  LoginBody,
  Money,
  Order,
  OrderShipment,
  OrderAccessBody,
  OrderList,
  OrderPayment,
  OrderPaymentHandoffBody,
  OrderPaymentStatusBody,
  PaymentHandoff,
  PaymentState,
  ProblemDetails,
  ProductDetail,
  ProductList,
  RegisterBody,
  SearchResult,
  SearchSuggestions,
  SetCartItemQuantityBody,
  ShippingChanged,
  ShippingCityPage,
  ShippingOption,
  ShippingOptions,
  ShippingPickupPointPage,
  StoreConfig,
  UpdateAccountBody,
  PersonalDataExport,
} from "./types.js";
import {
  compareShape,
  type OpenApiDocument,
  type OpenApiOperation,
  type Shape,
  type ShapeNode,
} from "./testing/shape.js";

const document = JSON.parse(
  readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8"),
) as OpenApiDocument;

// ------------------------------------------------------------------ shapes
// Every constant is typed `Shape<T>`: change the hand-written type and this file stops compiling until the shape
// follows. The tests below then compare each shape with `docs/api/openapi.json`.

const money: Shape<Money> = { object: { amount: "integer", currency: "string" } };
const optionValues = { array: { object: { option: "string", value: "string" } } } as const;
const cartNotices = {
  array: {
    object: {
      code: { enum: ["quantity_capped", "lines_dropped", "discount_selection_changed"] },
    },
  },
} as const;
const image = { nullable: { object: { url: "string", alt: { nullable: "string" } } } } as const;
const availability = { enum: ["in_stock", "low_stock", "out_of_stock"] } as const;
const orderStatus = {
  enum: ["awaiting_payment", "paid", "fulfilled", "cancelled", "expired"],
} as const;

const lineNotice: Shape<CartLineNotice> = {
  oneOf: [
    { object: { code: { enum: ["price_changed"] }, previousAmount: money } },
    { object: { code: { enum: ["unavailable"] } } },
    { object: { code: { enum: ["line_total_out_of_range"] } } },
    { object: { code: { enum: ["out_of_stock"] } } },
  ],
};

const cartLine: Shape<CartLine> = {
  object: {
    variantId: "string",
    productSlug: "string",
    sku: "string",
    title: "string",
    variantTitle: { nullable: "string" },
    optionValues,
    image,
    quantity: "integer",
    unitPrice: { nullable: money },
    compareAtAmount: { nullable: "integer" },
    lineTotal: { nullable: money },
    availability,
    insufficientStock: "boolean",
    maxQuantity: { nullable: "integer" },
    notices: { array: lineNotice },
    discountAmount: { nullable: money },
    paidLineTotal: { nullable: money },
  },
};

const cart: Shape<Cart> = {
  object: {
    lines: { array: cartLine },
    subtotal: money,
    total: money,
    itemCount: "integer",
    purchasable: "boolean",
    requiresShipping: "boolean",
    freeShipping: { nullable: { object: { threshold: money, remaining: money } } },
    notices: cartNotices,
    discount: {
      nullable: {
        object: {
          source: "string",
          code: "string",
          status: { enum: ["applied", "pending_shipping", "no_benefit", "invalid"] },
        },
      },
    },
    discountTotal: money,
  },
};

const customer: Shape<Customer> = {
  object: {
    id: "string",
    email: "string",
    emailVerified: "boolean",
    firstName: "string",
    lastName: "string",
    phone: { nullable: "string" },
    createdAt: "string",
  },
};

const authResult: Shape<AuthResult> = { object: { customer, cartNotices } };
const accountResult: Shape<AccountResult> = { object: { customer } };

const address: Shape<Address> = {
  object: {
    countryCode: "string",
    region: { optional: "string" },
    city: "string",
    postalCode: { optional: "string" },
    line1: "string",
    line2: { optional: "string" },
    recipientFirstName: { optional: "string" },
    recipientLastName: { optional: "string" },
    recipientPhone: { optional: "string" },
  },
};

const addressInput: Shape<AddressInput> = {
  object: {
    countryCode: { optional: "string" },
    region: { optional: "string" },
    city: { optional: "string" },
    postalCode: { optional: "string" },
    line1: { optional: "string" },
    line2: { optional: "string" },
    recipientFirstName: { optional: "string" },
    recipientLastName: { optional: "string" },
    recipientPhone: { optional: "string" },
  },
};

const shippingKind = { enum: ["address", "pickup_point", "store_pickup"] } as const;
const shippingPayer = { enum: ["shop_charge", "recipient_on_delivery"] } as const;
const pickupPointKind = { enum: ["branch", "locker"] } as const;

const orderShipping = {
  nullable: {
    object: {
      methodCode: "string",
      kind: shippingKind,
      providerCode: { nullable: "string" },
      amount: money,
      payer: shippingPayer,
      estimatedCarrierAmount: { nullable: money },
      destination: {
        nullable: {
          object: {
            providerRef: "string",
            number: "string",
            kind: pickupPointKind,
            cityRef: "string",
            cityName: "string",
            description: "string",
          },
        },
      },
      title: "string",
    },
  },
} as const;

const shippingOption: Shape<ShippingOption> = {
  object: {
    methodCode: "string",
    kind: shippingKind,
    title: "string",
    description: { nullable: "string" },
    providerCode: { nullable: "string" },
    countryCodes: { array: "string" },
    available: "boolean",
    reason: {
      optional: {
        enum: [
          "inactive",
          "currency_not_offered",
          "country_required",
          "country_not_served",
          "provider_not_enabled",
          "pricing_invalid",
          "total_out_of_range",
        ],
      },
    },
    price: { nullable: money },
    payer: { nullable: shippingPayer },
    total: { nullable: money },
    estimate: { nullable: money },
    discountAmount: { nullable: money },
    payablePrice: { nullable: money },
    discountTotal: { nullable: money },
  },
};

const shippingOptions: Shape<ShippingOptions> = {
  object: { subtotal: money, options: { array: shippingOption } },
};

const shippingChanged: Shape<ShippingChanged> = {
  oneOf: [
    shippingOption,
    {
      object: {
        methodCode: "string",
        available: { literal: false },
        reason: { enum: ["inactive", "currency_not_offered"] },
      },
    },
  ],
};

const lookupPage = <T extends ShapeNode>(item: T) =>
  ({
    object: {
      items: { array: item },
      total: "integer",
      limit: "integer",
      offset: "integer",
      stale: "boolean",
    },
  }) as const;

const shippingCityPage: Shape<ShippingCityPage> = lookupPage({
  object: { ref: "string", name: "string", region: { nullable: "string" } },
});

const shippingPickupPointPage: Shape<ShippingPickupPointPage> = lookupPage({
  object: {
    ref: "string",
    number: "string",
    kind: pickupPointKind,
    cityRef: "string",
    cityName: "string",
    countryCode: "string",
    description: "string",
    maxWeightGrams: { nullable: "integer" },
  },
});

const shipmentStatus = {
  enum: [
    "pending",
    "unknown",
    "created",
    "in_transit",
    "arrived",
    "delivered",
    "returning",
    "returned",
    "cancelled",
    "failed",
  ],
} as const;

const orderShipment: Shape<OrderShipment> = {
  object: {
    providerCode: "string",
    trackingNumber: "string",
    status: shipmentStatus,
    createdAt: "string",
    updatedAt: "string",
    deliveredAt: { nullable: "string" },
    cancelledAt: { nullable: "string" },
  },
};

const shopperPaymentStatus = {
  enum: ["waiting", "processing", "paid", "failed", "expired"],
} as const;
const shopperFailureCategory = {
  nullable: { enum: ["declined", "expired", "technical", "not_accepted"] },
} as const;

const orderPayment: Shape<OrderPayment> = {
  object: {
    unavailableReason: { optional: { enum: ["payment_not_available"] } },
    canPay: "boolean",
    providers: { array: "string" },
    latest: {
      nullable: {
        object: {
          paymentId: "string",
          status: shopperPaymentStatus,
          failureCategory: shopperFailureCategory,
          expiresAt: "string",
          redirectUrl: { nullable: "string" },
        },
      },
    },
  },
};

const createdPayment: Shape<CreatedPayment> = {
  object: {
    paymentId: "string",
    status: shopperPaymentStatus,
    redirectUrl: { nullable: "string" },
    expiresAt: "string",
  },
};

const paymentState: Shape<PaymentState> = {
  object: {
    unavailableReason: { optional: { enum: ["payment_not_available"] } },
    paymentId: "string",
    status: shopperPaymentStatus,
    failureCategory: shopperFailureCategory,
    expiresAt: "string",
    orderStatus,
    canRetry: "boolean",
  },
};

const paymentHandoff: Shape<PaymentHandoff> = {
  object: {
    actionUrl: "string",
    fields: { record: "string" },
  },
};

const order: Shape<Order & { paymentMethod: string | null }> = {
  object: {
    paymentMethod: { nullable: "string" },
    number: "string",
    status: orderStatus,
    placedAt: "string",
    expiresAt: "string",
    currency: "string",
    items: {
      array: {
        object: {
          sku: "string",
          productTitle: "string",
          variantTitle: { nullable: "string" },
          optionValues,
          imageUrl: { nullable: "string" },
          unitPrice: money,
          compareAtAmount: { nullable: "integer" },
          quantity: "integer",
          lineTotal: money,
        },
      },
    },
    subtotal: money,
    shippingTotal: money,
    discountTotal: money,
    taxTotal: money,
    total: money,
    adjustments: {
      array: {
        object: {
          kind: "string",
          code: "string",
          label: "string",
          amount: money,
          includedInPrice: "boolean",
        },
      },
    },
    contact: {
      object: {
        email: { nullable: "string" },
        phone: { nullable: "string" },
        firstName: { nullable: "string" },
        lastName: { nullable: "string" },
      },
    },
    shippingAddress: { nullable: address },
    billingAddress: { nullable: address },
    shipping: orderShipping,
    shipments: { array: orderShipment },
    history: { array: { object: { status: orderStatus, at: "string" } } },
    payment: orderPayment,
  },
};

const checkoutResult: Shape<
  Omit<CheckoutResult, "order"> & { order: Order & { paymentMethod: string | null } }
> = {
  object: { order, accessToken: { optional: "string" } },
};

const orderList: Shape<
  Omit<OrderList, "items"> & {
    items: (OrderList["items"][number] & { paymentMethod: string | null })[];
  }
> = {
  object: {
    items: {
      array: {
        object: {
          paymentMethod: { nullable: "string" },
          number: "string",
          status: orderStatus,
          placedAt: "string",
          expiresAt: "string",
          total: money,
          itemCount: "integer",
        },
      },
    },
    total: "integer",
    limit: "integer",
    offset: "integer",
  },
};

const storeConfig: Shape<StoreConfig> = {
  object: {
    currency: "string",
    currencyExponent: "integer",
    pricesIncludeTax: "boolean",
    defaultLocale: "string",
    locales: { array: "string" },
    emailDelivery: "boolean",
    onlinePayment: "boolean",
    search: "boolean",
    features: { array: "string" },
  },
};

const priceRange = { object: { from: "integer", to: "integer", currency: "string" } } as const;
const brand = { nullable: { object: { slug: "string", name: "string" } } } as const;

// Current servers require these additive fields; the public client also accepts pre-upgrade summaries.
type CurrentListingPage<
  T extends { items: readonly { listingKey?: string; listingOption?: unknown }[] },
> = Omit<T, "items"> & {
  items: (T["items"][number] &
    Required<Pick<T["items"][number], "listingKey" | "listingOption">>)[];
};
const productList: Shape<CurrentListingPage<ProductList>> = {
  object: {
    items: {
      array: {
        object: {
          id: "string",
          slug: "string",
          title: "string",
          brand,
          image,
          publishedAt: "string",
          price: priceRange,
          availability,
          defaultVariantId: { nullable: "string" },
          listingKey: "string",
          listingOption: {
            nullable: {
              object: {
                optionCode: "string",
                valueCode: "string",
                optionName: "string",
                valueName: "string",
              },
            },
          },
        },
      },
    },
    total: "integer",
    limit: "integer",
    offset: "integer",
  },
};

const searchResult: Shape<CurrentListingPage<SearchResult>> = {
  object: {
    items: {
      array: {
        object: {
          ...productList.object.items.array.object,
          match: {
            optional: {
              nullable: {
                object: {
                  variantId: "string",
                  variantCount: "integer",
                  price: priceRange,
                  availability,
                  optionValues: {
                    array: { object: { optionCode: "string", valueCode: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
    total: "integer",
    page: "integer",
    pageCount: "integer",
    limit: "integer",
    sort: { enum: ["relevance", "newest", "price_asc", "price_desc"] },
    relaxed: "boolean",
    query: { object: { normalized: "string" } },
    facets: {
      array: {
        object: {
          key: "string",
          kind: { enum: ["slug", "uuid", "code", "boolean", "range"] },
          level: { enum: ["product", "variant"] },
          label: { nullable: "string" },
          counted: "boolean",
          values: {
            array: {
              object: {
                code: "string",
                label: { nullable: "string" },
                count: { nullable: "integer" },
                selected: "boolean",
              },
            },
          },
          range: { nullable: { object: { min: "number", max: "number" } } },
        },
      },
    },
    price: { nullable: { object: { min: "integer", max: "integer" } } },
  },
};

const searchSuggestions: Shape<SearchSuggestions> = {
  object: { items: { array: { object: { slug: "string", title: "string" } } } },
};

const labelledCode = { object: { code: "string", label: "string" } } as const;
const attributeValue: Shape<AttributeValue> = {
  oneOf: [
    "string",
    "boolean",
    { object: { value: "number", unit: { nullable: "string" } } },
    labelledCode,
    { array: labelledCode },
  ],
};

const productDetail: Shape<ProductDetail> = {
  object: {
    id: "string",
    slug: "string",
    title: "string",
    description: { nullable: "string" },
    brand,
    publishedAt: "string",
    categories: { array: { object: { id: "string", slug: "string", name: "string" } } },
    attributes: { record: attributeValue },
    attributeDefinitions: {
      array: {
        object: {
          code: "string",
          name: "string",
          inputType: {
            enum: ["text", "number", "boolean", "select", "multiselect", "date"],
          },
          isLocalized: "boolean",
          unit: { nullable: "string" },
          isFilterable: "boolean",
          isComparable: "boolean",
          isSortable: "boolean",
          options: { array: labelledCode },
        },
      },
    },
    options: {
      array: {
        object: {
          id: "string",
          code: "string",
          name: "string",
          values: { array: { object: { id: "string", code: "string", name: "string" } } },
        },
      },
    },
    variants: {
      array: {
        object: {
          id: "string",
          sku: "string",
          optionValues: { array: { object: { optionCode: "string", valueCode: "string" } } },
          attributes: { record: attributeValue },
          price: {
            object: {
              amount: "integer",
              currency: "string",
              compareAtAmount: { nullable: "integer" },
            },
          },
          availability,
        },
      },
    },
    price: priceRange,
    availability,
    media: {
      array: {
        object: {
          url: "string",
          alt: { nullable: "string" },
          optionValueId: { nullable: "string" },
        },
      },
    },
    optionGuidePage: { nullable: "string" },
  },
};

/** The category tree is five levels deep in the document; the last level's `children` can only be empty (`{ not: {} }`). */
const categoryLevel = (depth: number): ShapeNode => {
  const base = {
    id: "string",
    slug: "string",
    name: "string",
    description: { nullable: "string" },
  } as const;
  return {
    object: { ...base, children: { array: depth === 0 ? "never" : categoryLevel(depth - 1) } },
  };
};
const categoryList: Shape<CategoryList> = {
  object: { items: { array: categoryLevel(4) } },
} as Shape<CategoryList>;

const homeBannerList: Shape<HomeBannerList> = {
  object: {
    items: {
      array: {
        object: {
          id: "string",
          layout: { enum: ["card", "image"] },
          title: { nullable: "string" },
          text: { nullable: "string" },
          href: "string",
          tone: { enum: ["surface", "accent"] },
          image: {
            object: {
              url: "string",
              width: "integer",
              height: "integer",
              alt: { nullable: "string" },
            },
          },
        },
      },
    },
  },
};

const fieldError = {
  object: { path: "string", code: "string", message: { optional: "string" } },
} as const;
const problemDetails: Shape<ProblemDetails> = {
  object: {
    type: "string",
    title: "string",
    status: "number",
    code: {
      enum: [
        "validation_failed",
        "unauthorized",
        "forbidden",
        "not_found",
        "conflict",
        "in_use",
        "invalid_transition",
        "rule_violation",
        "too_many_requests",
        "internal_error",
        "cart_empty",
        "cart_changed",
        "checkout_refused",
        "idempotency_key_reused",
        "too_many_open_orders",
        "service_unavailable",
        "storage_unavailable",
        "uploads_disabled",
        "shipping_method_required",
        "shipping_not_applicable",
        "shipping_changed",
        "shipping_provider_unavailable",
        "payment_provider_unavailable",
        "search_unavailable",
        "discount_unavailable",
      ],
    },
    detail: "string",
    errors: { optional: { array: fieldError } },
    field: { optional: "string" },
    constraint: { optional: "string" },
    rule: { optional: "string" },
    cart: { optional: cart },
    shipping: { optional: shippingChanged },
    reason: {
      optional: { enum: ["unavailable", "rejected", "invalid_credentials", "not_supported"] },
    },
    providerCodes: { optional: { array: "string" } },
    payment: {
      optional: {
        object: { paymentId: "string", status: shopperPaymentStatus, canRetry: "boolean" },
      },
    },
  },
};

// Request bodies: one per operation that takes a body.
const registerBody: Shape<RegisterBody> = {
  object: {
    email: "string",
    password: "string",
    firstName: "string",
    lastName: "string",
    phone: { optional: "string" },
  },
};
const loginBody: Shape<LoginBody> = { object: { email: "string", password: "string" } };
const updateAccountBody: Shape<UpdateAccountBody> = {
  object: {
    firstName: { optional: "string" },
    lastName: { optional: "string" },
    phone: { optional: { nullable: "string" } },
  },
};
const exportRecord = { record: "any" } as const;
const personalDataExport: Shape<PersonalDataExport> = {
  object: {
    format: { enum: ["fluxkit.personal-data-export/v1"] },
    generatedAt: "string",
    subject: { object: { kind: { enum: ["customer", "email"] } } },
    account: { nullable: exportRecord },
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
const changePasswordBody: Shape<ChangePasswordBody> = {
  object: { currentPassword: "string", newPassword: "string" },
};
const passwordResetRequestBody: Shape<PasswordResetRequestBody> = {
  object: { email: "string", locale: "string" },
};
const passwordResetAccepted: Shape<PasswordResetAccepted> = { object: {} };
const passwordResetConfirmBody: Shape<PasswordResetConfirmBody> = {
  object: { token: "string", newPassword: "string" },
};
const verifyEmailBody: Shape<VerifyEmailBody> = { object: { token: "string" } };
const addCartItemBody: Shape<AddCartItemBody> = {
  object: { variantId: "string", quantity: "integer" },
};
const setQuantityBody: Shape<SetCartItemQuantityBody> = { object: { quantity: "integer" } };
const checkoutBody: Shape<CheckoutBody> = {
  object: {
    paymentMethod: { optional: "string" },
    email: { optional: "string" },
    phone: "string",
    firstName: "string",
    lastName: "string",
    shippingAddress: { optional: { nullable: addressInput } },
    billingAddress: { optional: { nullable: addressInput } },
    locale: { optional: "string" },
    shipping: {
      optional: {
        nullable: { object: { methodCode: "string", pickupPointRef: { optional: "string" } } },
      },
    },
    expectedTotal: { object: { amount: "number", currency: "string" } },
  },
};
const orderAccessBody: Shape<OrderAccessBody> = {
  object: { number: "string", accessToken: "string" },
};
const createOrderPaymentBody: Shape<CreateOrderPaymentBody> = {
  object: {
    number: "string",
    accessToken: "string",
    provider: { optional: "string" },
    locale: { optional: "string" },
  },
};
const createAccountOrderPaymentBody: Shape<CreateAccountOrderPaymentBody> = {
  object: { provider: { optional: "string" }, locale: { optional: "string" } },
};
const orderPaymentStatusBody: Shape<OrderPaymentStatusBody> = {
  object: { number: "string", accessToken: "string", paymentId: "string" },
};
const orderPaymentHandoffBody: Shape<OrderPaymentHandoffBody> = orderPaymentStatusBody;

const paymentMethods: Shape<PaymentMethods> = {
  object: {
    methods: {
      array: { object: { code: "string", kind: { enum: ["online", "cod"] }, labelKey: "string" } },
    },
    manualFallback: "boolean",
    reasons: {
      array: {
        object: {
          code: { nullable: "string" },
          reason: {
            enum: [
              "zero_total",
              "no_methods_configured",
              "provider_unavailable",
              "currency_not_supported",
              "public_url_unavailable",
              "label_unavailable",
            ],
          },
        },
      },
    },
  },
};
const paymentMethodsBody: Shape<PaymentMethodsBody> = {
  object: {
    shipping: checkoutBody.object.shipping,
    shippingAddress: checkoutBody.object.shippingAddress,
  },
};
const paymentMethodBody: Shape<PaymentMethodBody> = {
  object: { paymentMethod: "string", expectedPaymentMethod: { nullable: "string" } },
};
const guestPaymentMethodBody: Shape<GuestPaymentMethodBody> = {
  object: { ...orderAccessBody.object, ...paymentMethodBody.object },
};

/** Success body per operation, typed by what the client function really returns. */
type DataOf<N extends OperationName> = Extract<
  Awaited<ReturnType<StoreClient[N]>>,
  { ok: true }
>["data"];

type CurrentIntent<T> = T extends Order
  ? T & { paymentMethod: string | null }
  : T extends OrderList
    ? Omit<T, "items"> & { items: (T["items"][number] & { paymentMethod: string | null })[] }
    : T extends CheckoutResult
      ? Omit<T, "order"> & { order: Order & { paymentMethod: string | null } }
      : T;

type CurrentResponse<N extends OperationName> =
  DataOf<N> extends {
    items: readonly { listingKey?: string; listingOption?: unknown }[];
  }
    ? CurrentListingPage<DataOf<N>>
    : CurrentIntent<DataOf<N>>;
const RESPONSE_SHAPES: { [N in OperationName]: Shape<CurrentResponse<N>> } = {
  register: authResult,
  login: authResult,
  logout: "none",
  getAccount: accountResult,
  updateAccount: accountResult,
  changePassword: "none",
  getDataExport: personalDataExport,
  deleteAccount: "none",
  requestPasswordReset: passwordResetAccepted,
  confirmPasswordReset: "none",
  confirmEmailVerification: "none",
  requestEmailVerification: "none",
  getCart: cart,
  clearCart: "none",
  addCartItem: cart,
  setCartItemQuantity: cart,
  removeCartItem: cart,
  acknowledgeCart: cart,
  checkout: checkoutResult,
  getPaymentMethods: paymentMethods,
  setOrderPaymentMethod: order,
  setAccountOrderPaymentMethod: order,
  lookupOrder: order,
  cancelOrder: order,
  listAccountOrders: orderList,
  getAccountOrder: order,
  cancelAccountOrder: order,
  createOrderPayment: createdPayment,
  getOrderPaymentStatus: paymentState,
  getOrderPaymentHandoff: paymentHandoff,
  createAccountOrderPayment: createdPayment,
  getAccountOrderPayment: paymentState,
  getAccountOrderPaymentHandoff: paymentHandoff,
  listBanners: homeBannerList,
  listCategories: categoryList,
  getConfig: storeConfig,
  listProducts: productList,
  getProduct: productDetail,
  searchProducts: searchResult,
  suggestProducts: searchSuggestions,
  getShippingOptions: shippingOptions,
  listShippingCities: shippingCityPage,
  listShippingPickupPoints: shippingPickupPointPage,
};

/** Request body per operation; `null` where the operation has none. */
const REQUEST_SHAPES: { [N in OperationName]: ShapeNode | null } = {
  register: registerBody,
  login: loginBody,
  logout: null,
  getAccount: null,
  updateAccount: updateAccountBody,
  changePassword: changePasswordBody,
  getDataExport: null,
  deleteAccount: { object: { password: "string", confirm: { literal: true } } },
  requestPasswordReset: passwordResetRequestBody,
  confirmPasswordReset: passwordResetConfirmBody,
  confirmEmailVerification: verifyEmailBody,
  requestEmailVerification: null,
  getCart: null,
  clearCart: null,
  addCartItem: addCartItemBody,
  setCartItemQuantity: setQuantityBody,
  removeCartItem: null,
  acknowledgeCart: null,
  checkout: checkoutBody,
  getPaymentMethods: paymentMethodsBody,
  setOrderPaymentMethod: guestPaymentMethodBody,
  setAccountOrderPaymentMethod: paymentMethodBody,
  lookupOrder: orderAccessBody,
  cancelOrder: orderAccessBody,
  listAccountOrders: null,
  getAccountOrder: null,
  cancelAccountOrder: null,
  createOrderPayment: createOrderPaymentBody,
  getOrderPaymentStatus: orderPaymentStatusBody,
  getOrderPaymentHandoff: orderPaymentHandoffBody,
  createAccountOrderPayment: createAccountOrderPaymentBody,
  getAccountOrderPayment: null,
  getAccountOrderPaymentHandoff: null,
  listBanners: null,
  listCategories: null,
  getConfig: null,
  listProducts: null,
  getProduct: null,
  searchProducts: null,
  suggestProducts: null,
  getShippingOptions: null,
  listShippingCities: null,
  listShippingPickupPoints: null,
};

// ------------------------------------------------------------------- tests

function storeOperations(): Map<string, OpenApiOperation> {
  const found = new Map<string, OpenApiOperation>();
  for (const [path, item] of Object.entries(document.paths)) {
    if (!path.startsWith("/store")) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (method === "parameters") continue;
      found.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return found;
}

const openApiOperationFor = (name: OperationName): OpenApiOperation => {
  const spec = OPERATIONS[name];
  const operation = storeOperations().get(`${spec.method} ${spec.path}`);
  if (operation === undefined)
    throw new Error(`${name}: ${spec.method} ${spec.path} is not in openapi.json`);
  return operation;
};

const names = Object.keys(OPERATIONS) as OperationName[];

describe("operations against docs/api/openapi.json", () => {
  it("covers exactly the operations under /store and no admin route", () => {
    const documented = [...storeOperations().keys()].sort();
    const implemented = names
      .map((name) => `${OPERATIONS[name].method} ${OPERATIONS[name].path}`)
      .sort();
    expect(implemented).toEqual(documented);
    expect(implemented.some((entry) => entry.includes("/admin"))).toBe(false);
  });

  it.each(names)("%s: statuses, parameters, headers and content types match", (name) => {
    const spec = OPERATIONS[name];
    const operation = openApiOperationFor(name);
    const parameters = operation.parameters ?? [];

    const successStatuses = Object.keys(operation.responses).filter((status) =>
      status.startsWith("2"),
    );
    expect(successStatuses.sort()).toEqual(spec.successStatuses.map(String).sort());

    expect(
      parameters
        .filter((p) => p.in === "query")
        .map((p) => p.name)
        .sort(),
    ).toEqual([...spec.query].sort());
    const placeholders = [...spec.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
    expect(
      parameters
        .filter((p) => p.in === "path")
        .map((p) => p.name)
        .sort(),
    ).toEqual(placeholders.sort());

    const headerNames = parameters
      .filter((p) => p.in === "header")
      .map((p) => p.name)
      .sort();
    const expectedHeaders = [
      ...(spec.method === "GET" ? [] : ["X-Fluxkit-CSRF"]),
      ...(spec.requiresIdempotencyKey ? ["Idempotency-Key"] : []),
    ].sort();
    expect(headerNames).toEqual(expectedHeaders);
    for (const header of parameters.filter((p) => p.in === "header"))
      expect(header.required).toBe(true);

    expect(operation.requestBody !== undefined).toBe(spec.hasBody);
    if (operation.requestBody !== undefined) {
      expect(Object.keys(operation.requestBody.content)).toEqual(["application/json"]);
    }

    for (const [status, response] of Object.entries(operation.responses)) {
      const content = Object.keys(response.content ?? {});
      if (status.startsWith("2")) {
        expect(content, `${name} ${status}`).toEqual(status === "204" ? [] : ["application/json"]);
      } else {
        expect(content, `${name} ${status}`).toEqual(["application/problem+json"]);
        expect(response.content?.["application/problem+json"]?.schema?.$ref).toBe(
          "#/components/schemas/ProblemDetailsDoc",
        );
      }
    }
  });

  it.each(names)("%s: the response and request types match the schemas", (name) => {
    const spec = OPERATIONS[name];
    const operation = openApiOperationFor(name);
    for (const status of spec.successStatuses) {
      const response = operation.responses[String(status)];
      const schema = response?.content?.["application/json"]?.schema;
      const shape = RESPONSE_SHAPES[name] as ShapeNode;
      if (status === 204) {
        expect(shape).toBe("none");
        continue;
      }
      expect(schema, `${name} ${status} schema`).toBeDefined();
      if (schema !== undefined) expect(compareShape(shape, schema, document)).toEqual([]);
    }
    const bodyShape = REQUEST_SHAPES[name];
    if (bodyShape === null) {
      expect(operation.requestBody).toBeUndefined();
    } else {
      const schema = operation.requestBody?.content["application/json"]?.schema;
      expect(schema).toBeDefined();
      if (schema !== undefined) expect(compareShape(bodyShape, schema, document)).toEqual([]);
    }
  });

  it("ProblemDetails matches ProblemDetailsDoc", () => {
    const schema = document.components.schemas.ProblemDetailsDoc;
    expect(schema).toBeDefined();
    if (schema !== undefined)
      expect(compareShape(problemDetails as ShapeNode, schema, document)).toEqual([]);
  });
});

describe("the comparison itself fails when the contract or the types drift", () => {
  const cartSchema = () => {
    const schema = structuredClone(
      document.paths["/store/cart"]?.get?.responses["200"]?.content?.["application/json"]?.schema,
    );
    if (schema === undefined) throw new Error("cart schema missing");
    return schema;
  };

  it("passes on the real document (control)", () => {
    expect(compareShape(cart as ShapeNode, cartSchema(), document)).toEqual([]);
  });

  it("detects requiresShipping changing type", () => {
    const schema = cartSchema();
    const property = schema.properties?.requiresShipping;
    if (property === undefined) throw new Error("requiresShipping missing");
    property.type = "string";
    expect(compareShape(cart as ShapeNode, schema, document)).toEqual([
      expect.stringContaining("$.requiresShipping: type is string in openapi, boolean in types"),
    ]);
  });

  it("detects a removed, added or renamed property", () => {
    const removed = cartSchema();
    delete removed.properties?.requiresShipping;
    expect(compareShape(cart as ShapeNode, removed, document).join("\n")).toContain(
      "requiresShipping: in the type, not in openapi",
    );

    const added = cartSchema();
    if (added.properties) added.properties.surprise = { type: "string" };
    expect(compareShape(cart as ShapeNode, added, document).join("\n")).toContain(
      "surprise: in openapi, not in the type",
    );
  });

  it("detects required and nullable changes and enum drift", () => {
    const optional = cartSchema();
    optional.required = (optional.required ?? []).filter((key) => key !== "requiresShipping");
    expect(compareShape(cart as ShapeNode, optional, document).join("\n")).toContain(
      "required in the type, optional in openapi",
    );

    const nullable = cartSchema();
    const lineSchema = nullable.properties?.lines?.items;
    const title = lineSchema?.properties?.variantTitle;
    if (title === undefined) throw new Error("variantTitle missing");
    title.nullable = false;
    expect(compareShape(cart as ShapeNode, nullable, document).join("\n")).toContain(
      "nullable differs",
    );

    const enumDrift = cartSchema();
    const availabilitySchema = enumDrift.properties?.lines?.items?.properties?.availability;
    if (availabilitySchema === undefined) throw new Error("availability missing");
    availabilitySchema.enum = ["in_stock", "out_of_stock"];
    expect(compareShape(cart as ShapeNode, enumDrift, document).join("\n")).toContain(
      "enum values differ",
    );
  });

  it("detects a changed union", () => {
    const schema = cartSchema();
    const notices = schema.properties?.lines?.items?.properties?.notices?.items;
    if (notices?.oneOf === undefined) throw new Error("notices oneOf missing");
    notices.oneOf = notices.oneOf.slice(1);
    expect(compareShape(cart as ShapeNode, schema, document).join("\n")).toContain("matches no");
  });
});

describe("types the storefront relies on", () => {
  it("are what the contract says", () => {
    expectTypeOf<Cart["freeShipping"]>().toEqualTypeOf<{
      threshold: Money;
      remaining: Money;
    } | null>();
    expectTypeOf<Cart["requiresShipping"]>().toEqualTypeOf<boolean>();
    expectTypeOf<Cart["purchasable"]>().toEqualTypeOf<boolean>();
    expectTypeOf<Money["amount"]>().toEqualTypeOf<number>();
    expectTypeOf<ProblemDetails["cart"]>().toEqualTypeOf<Cart | undefined>();
    expectTypeOf<CheckoutResult["accessToken"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Order["status"]>().toEqualTypeOf<
      "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired"
    >();
    expectTypeOf<Awaited<ReturnType<StoreClient["getCart"]>>>().toEqualTypeOf<StoreResult<Cart>>();
  });
});
