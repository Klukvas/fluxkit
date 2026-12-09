import { expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD } from "./env.ts";

/** Every state-changing request carries this header (docs/api/customers.md, CSRF on the store; the admin API needs it too). */
const CSRF = { "X-Fluxkit-CSRF": "1" } as const;

export interface Money {
  amount: number;
  currency: string;
}

export interface VariantInfo {
  id: string;
  sku: string;
  price: Money & { compareAtAmount: number | null };
}

export interface ProductInfo {
  id: string;
  slug: string;
  variants: VariantInfo[];
}

/** The pricing of a shipping method (docs/api/shipping.md); amounts are minor units. */
export type ShippingPricing =
  | { type: "flat"; amount: number }
  | { type: "free_over"; amount: number; freeFrom: number }
  | { type: "carrier_on_delivery" };

export interface PlacedOrder {
  number: string;
  /** Guest orders only. */
  accessToken: string | undefined;
  total: Money;
}

export const SHIPPING_ADDRESS = {
  countryCode: "UA",
  city: "Kyiv",
  line1: "1 Example Street",
} as const;

async function json<T>(response: APIResponse, expectedStatus: number | number[]): Promise<T> {
  const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
  const body = await response.text();
  expect(allowed, `${response.url()} answered ${String(response.status())}: ${body}`).toContain(
    response.status(),
  );
  return (body === "" ? undefined : JSON.parse(body)) as T;
}

/**
 * One shopper as the API sees it: a cookie jar (the cart cookie, a customer session) and a client address chosen by the
 * test's `x-e2e-client` marker. Wrapping `page.request` makes the SAME cookies the browser uses, so a cart prepared here is
 * the cart the page shows.
 */
export class StoreApi {
  constructor(private readonly context: APIRequestContext) {}

  async product(slug: string): Promise<ProductInfo> {
    return json(await this.context.get(`/store/products/${slug}`), 200);
  }

  async variantBySku(slug: string, sku: string): Promise<VariantInfo> {
    const product = await this.product(slug);
    const variant = product.variants.find((candidate) => candidate.sku === sku);
    if (variant === undefined) {
      throw new Error(
        `Seed has no variant ${sku} on ${slug}: ${product.variants.map((v) => v.sku).join(", ")}`,
      );
    }
    return variant;
  }

  async addToCart(variantId: string, quantity: number): Promise<void> {
    await json(
      await this.context.post("/store/cart/items", {
        headers: CSRF,
        data: { variantId, quantity },
      }),
      [200, 201],
    );
  }

  async cartTotal(): Promise<Money> {
    const cart = await json<{ total: Money }>(await this.context.get("/store/cart"), 200);
    return cart.total;
  }

  async register(email: string, password: string): Promise<void> {
    await json(
      await this.context.post("/store/account/register", {
        headers: CSRF,
        data: { email, password, firstName: "Api", lastName: "Shopper" },
      }),
      201,
    );
  }

  async logout(): Promise<void> {
    await json(await this.context.post("/store/account/logout", { headers: CSRF }), [200, 204]);
  }

  /** Cancels an unpaid order of the signed-in customer (the order stays as a closed record). */
  async cancelCustomerOrder(number: string): Promise<void> {
    await json(
      await this.context.post(`/store/account/orders/${encodeURIComponent(number)}/cancel`, {
        headers: CSRF,
      }),
      200,
    );
  }

  /** The status of `GET /store/account/data-export` (200 a document, 429 above 5 a day), and its `Retry-After`. */
  async dataExportStatus(): Promise<{ status: number; retryAfter: string | null }> {
    const response = await this.context.get("/store/account/data-export");
    return { status: response.status(), retryAfter: response.headers()["retry-after"] ?? null };
  }

  /** Starts the online payment of a guest order (the pay button's call). A replay of `idempotencyKey` answers the same attempt. */
  async startGuestPayment(order: PlacedOrder, idempotencyKey: string): Promise<StartedPayment> {
    return json(
      await this.context.post("/store/orders/payments", {
        headers: { ...CSRF, "Idempotency-Key": idempotencyKey },
        data: { number: order.number, accessToken: order.accessToken },
      }),
      [200, 201],
    );
  }

  /** What the return page reads: the shopper's view of one attempt of a guest order. */
  async guestPaymentStatus(order: PlacedOrder, paymentId: string): Promise<ShopperPaymentStatus> {
    return json(
      await this.context.post("/store/orders/payments/status", {
        headers: CSRF,
        data: { number: order.number, accessToken: order.accessToken, paymentId },
      }),
      200,
    );
  }

  /** Cancels an unpaid guest order. */
  async cancelGuestOrder(order: PlacedOrder): Promise<void> {
    await json(
      await this.context.post("/store/orders/cancel", {
        headers: CSRF,
        data: { number: order.number, accessToken: order.accessToken },
      }),
      200,
    );
  }

  /**
   * `PUT /store/cart/coupon` of the optional `coupons` feature (`docs/api/features-coupons.md`): its status and `Retry-After`,
   * whatever it is (a test checks the refusals itself).
   */
  async applyCoupon(code: string): Promise<{ status: number; retryAfter: string | null }> {
    const response = await this.context.put("/store/cart/coupon", {
      headers: CSRF,
      data: { code },
    });
    return { status: response.status(), retryAfter: response.headers()["retry-after"] ?? null };
  }

  /**
   * Places an order with the cart's discount code, echoing the consent as the storefront does (discounts plan 6.3): with
   * `methodCode` the option's `total` and signed `discountTotal`, else the cart's `total` and `discountTotal`.
   */
  async checkoutWithCode(options: {
    email?: string;
    idempotencyKey: string;
    code: string;
    methodCode?: string;
  }): Promise<PlacedOrder> {
    let consent: { expectedTotal: Money; expectedDiscountTotal: Money };
    if (options.methodCode === undefined) {
      const cart = await json<{ total: Money; discountTotal: Money }>(
        await this.context.get("/store/cart"),
        200,
      );
      consent = { expectedTotal: cart.total, expectedDiscountTotal: cart.discountTotal };
    } else {
      const answer = await json<{
        options: { methodCode: string; total: Money | null; discountTotal: Money | null }[];
      }>(await this.context.get("/store/shipping/options?country=UA"), 200);
      const option = answer.options.find((entry) => entry.methodCode === options.methodCode);
      if (option?.total == null || option.discountTotal === null) {
        throw new Error(`No orderable option ${options.methodCode}`);
      }
      consent = { expectedTotal: option.total, expectedDiscountTotal: option.discountTotal };
    }
    const response = await this.context.post("/store/checkout", {
      headers: { ...CSRF, "Idempotency-Key": options.idempotencyKey },
      data: {
        ...(options.email === undefined ? {} : { email: options.email }),
        phone: "+380501234567",
        firstName: "Api",
        lastName: "Shopper",
        shippingAddress: SHIPPING_ADDRESS,
        ...(options.methodCode === undefined
          ? {}
          : { shipping: { methodCode: options.methodCode } }),
        ...consent,
        discountCode: options.code,
      },
    });
    const result = await json<{ order: { number: string; total: Money }; accessToken?: string }>(
      response,
      [200, 201],
    );
    return {
      number: result.order.number,
      accessToken: result.accessToken,
      total: result.order.total,
    };
  }

  /** Places an order for what the cart holds. `email` makes it a guest order (the answer then has the access token). */
  async checkout(options: {
    email?: string;
    idempotencyKey: string;
    shipping: boolean;
    paymentMethod?: "fake";
  }): Promise<PlacedOrder> {
    const total = await this.cartTotal();
    const response = await this.context.post("/store/checkout", {
      headers: { ...CSRF, "Idempotency-Key": options.idempotencyKey },
      data: {
        ...(options.email === undefined ? {} : { email: options.email }),
        phone: "+380501234567",
        firstName: "Api",
        lastName: "Shopper",
        ...(options.shipping ? { shippingAddress: SHIPPING_ADDRESS } : {}),
        expectedTotal: total,
        ...(options.paymentMethod === undefined ? {} : { paymentMethod: options.paymentMethod }),
      },
    });
    const result = await json<{ order: { number: string; total: Money }; accessToken?: string }>(
      response,
      [200, 201],
    );
    return {
      number: result.order.number,
      accessToken: result.accessToken,
      total: result.order.total,
    };
  }
}

export interface StartedPayment {
  paymentId: string;
  status: string;
  redirectUrl: string;
  expiresAt: string;
}

export interface ShopperPaymentStatus {
  paymentId: string;
  status: string;
  failureCategory: string | null;
  orderStatus: string;
  canRetry: boolean;
}

/** The admin view of one payment attempt, the members the payment scenarios read (`docs/api/payments.md`). */
export interface AdminPaymentView {
  id: string;
  status: string;
  amount: Money;
  finalAmount: Money | null;
  orderOutcome: string | null;
  needsAttention: boolean;
  attentionCode: string | null;
  refunds: { id: string; status: string; amount: Money; reason: string }[];
  refundedAmount: Money;
  refundableAmount: Money;
  history: { source: string; applied: boolean; toStatus: string | null }[];
}

/** The members of the admin order the privacy scenarios read (`docs/api/orders.md`). */
export interface AdminOrderView {
  id: string;
  number: string;
  status: string;
  customerId: string | null;
  contact: {
    email: string | null;
    phone: string | null;
    firstName: string | null;
    lastName: string | null;
  };
  contactErasedAt: string | null;
  shippingAddress: unknown;
  billingAddress: unknown;
  items: { sku: string; quantity: number; lineTotal: Money }[];
  total: Money;
  subtotal: Money;
  /** The method chosen at checkout (`cod` for cash on delivery); `null` for an order placed without one. */
  paymentMethod: string | null;
  codCollection: "carrier" | "manual" | null;
}

/** The owner created by `prepare-database.ts`, signed in. Used only to change the catalog behind the shopper's back. */
export class AdminApi {
  private constructor(private readonly context: APIRequestContext) {}

  static async signIn(context: APIRequestContext): Promise<AdminApi> {
    await json(
      await context.post("/admin/auth/login", {
        headers: CSRF,
        data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      }),
      200,
    );
    return new AdminApi(context);
  }

  /** `POST /admin/media/uploads` (docs/api/media.md): the upload's id, for a banner picture. */
  async uploadImage(bytes: Buffer): Promise<{ id: string; url: string }> {
    return json(
      await this.context.post("/admin/media/uploads", {
        headers: { ...CSRF, "Content-Type": "application/octet-stream" },
        data: bytes,
      }),
      201,
    );
  }

  /** `POST /admin/blog/posts` (docs/api/features-blog.md; only with the `blog` feature on): a draft. */
  async createBlogPost(body: Record<string, unknown>): Promise<{ id: string; slug: string }> {
    return json(await this.context.post("/admin/blog/posts", { headers: CSRF, data: body }), 201);
  }

  /** `POST /admin/blog/posts/{id}/publish`: public now. */
  async publishBlogPost(id: string): Promise<void> {
    await json(await this.context.post(`/admin/blog/posts/${id}/publish`, { headers: CSRF }), 200);
  }

  /** `POST /admin/blog/posts/{id}/unpublish`: back to draft. */
  async unpublishBlogPost(id: string): Promise<void> {
    await json(
      await this.context.post(`/admin/blog/posts/${id}/unpublish`, { headers: CSRF }),
      200,
    );
  }

  async deleteBlogPost(id: string): Promise<void> {
    await json(await this.context.delete(`/admin/blog/posts/${id}`, { headers: CSRF }), 204);
  }

  /** `POST /admin/banners` (docs/api/banners.md): appended at the end of the list. */
  async createBanner(body: Record<string, unknown>): Promise<{ id: string }> {
    return json(await this.context.post("/admin/banners", { headers: CSRF, data: body }), 201);
  }

  /** Every banner, in order (`GET /admin/banners`). */
  async listBanners(): Promise<{ id: string }[]> {
    return (await json<{ items: { id: string }[] }>(await this.context.get("/admin/banners"), 200))
      .items;
  }

  /** `PUT /admin/banners/order`: exactly the current banners, in the new order. */
  async reorderBanners(ids: readonly string[]): Promise<void> {
    await json(
      await this.context.put("/admin/banners/order", { headers: CSRF, data: { ids } }),
      200,
    );
  }

  async deleteBanner(id: string): Promise<void> {
    await json(await this.context.delete(`/admin/banners/${id}`, { headers: CSRF }), [204, 404]);
  }

  /** `POST /admin/products/{id}/unpublish` (docs/api/catalog.md): an active product back to draft. */
  async unpublishProduct(id: string): Promise<void> {
    await json(await this.context.post(`/admin/products/${id}/unpublish`, { headers: CSRF }), 200);
  }

  /** `POST /admin/products/{id}/publish`: a draft product live again (its preconditions are checked again). */
  async publishProduct(id: string): Promise<void> {
    await json(await this.context.post(`/admin/products/${id}/publish`, { headers: CSRF }), 200);
  }

  async setPrice(productId: string, variantId: string, amount: number): Promise<void> {
    await json(
      await this.context.put(`/admin/products/${productId}/variants/${variantId}/prices/UAH`, {
        headers: CSRF,
        data: { amount },
      }),
      [200, 201],
    );
  }

  /** `PATCH /admin/products/{id}/variants/{variantId}` with the variant's own order limit (ADR 0072); `null` clears it. */
  async setMaxOrderQuantity(
    productId: string,
    variantId: string,
    maxOrderQuantity: number | null,
  ): Promise<void> {
    await json(
      await this.context.patch(`/admin/products/${productId}/variants/${variantId}`, {
        headers: CSRF,
        data: { maxOrderQuantity },
      }),
      200,
    );
  }

  /** Sets the counted quantity (journalled as an adjustment); reservations of unpaid orders stay as they are. */
  async setOnHand(productId: string, variantId: string, onHand: number): Promise<void> {
    await json(
      await this.context.post(
        `/admin/products/${productId}/variants/${variantId}/inventory/adjustments`,
        { headers: CSRF, data: { kind: "adjustment", setOnHand: onHand } },
      ),
      [200, 201],
    );
  }

  /**
   * Leaves exactly `units` for sale: the counted quantity becomes `reserved + units`, so the result does not depend on orders
   * (and their reservations) an earlier test or attempt left behind. When the stock already leaves that many (a retry), nothing
   * is posted: the API refuses an adjustment that changes nothing.
   */
  async leaveUnits(productId: string, variantId: string, units: number): Promise<void> {
    const stock = await json<{ levels: { onHand: number; reserved: number }[] }>(
      await this.context.get(`/admin/products/${productId}/variants/${variantId}/inventory`),
      200,
    );
    const reserved = stock.levels.reduce((sum, level) => sum + level.reserved, 0);
    const onHand = stock.levels.reduce((sum, level) => sum + level.onHand, 0);
    if (onHand === reserved + units) return;
    await this.setOnHand(productId, variantId, reserved + units);
  }

  /** Leaves exactly one unit for sale (`leaveUnits`). */
  async leaveOneUnit(productId: string, variantId: string): Promise<void> {
    await this.leaveUnits(productId, variantId, 1);
  }

  /**
   * A shipping method (docs/api/shipping.md), ACTIVE. The `code` must be new in this database. Pricing amounts are minor
   * units of the shop currency.
   */
  async createShippingMethod(input: {
    code: string;
    title: string;
    kind: "address" | "pickup_point" | "store_pickup";
    pricing: ShippingPricing;
    providerCode?: string;
    description?: string;
    countryCodes?: string[];
    /** Offer cash on delivery with this method (ADR 0063); checkout offers it only on an API with `PAYMENT_COD_ENABLED`. */
    codEnabled?: boolean;
    codMode?: "carrier" | "manual";
  }): Promise<{ id: string; code: string }> {
    const text = (value: string) => ({ uk: value, en: value });
    return json(
      await this.context.post("/admin/shipping/methods", {
        headers: CSRF,
        data: {
          code: input.code,
          title: text(input.title),
          ...(input.description === undefined ? {} : { description: text(input.description) }),
          kind: input.kind,
          ...(input.providerCode === undefined ? {} : { providerCode: input.providerCode }),
          pricing: input.pricing,
          countryCodes: input.countryCodes ?? ["UA"],
          ...(input.codEnabled === undefined ? {} : { codEnabled: input.codEnabled }),
          ...(input.codMode === undefined ? {} : { codMode: input.codMode }),
          isActive: true,
        },
      }),
      201,
    );
  }

  /** Changes the price of a method behind the shopper's back (the whole pricing is replaced). */
  async repriceShippingMethod(id: string, pricing: ShippingPricing): Promise<void> {
    await json(
      await this.context.patch(`/admin/shipping/methods/${id}`, {
        headers: CSRF,
        data: { pricing },
      }),
      200,
    );
  }

  /**
   * Deactivates every active method, so the shop has none again and the other scenarios run as before shipping existed.
   * Methods stay (an order may link one); the codes are never reused.
   */
  async deactivateShippingMethods(): Promise<void> {
    const page = await json<{ items: { id: string; isActive: boolean }[] }>(
      await this.context.get("/admin/shipping/methods?limit=100"),
      200,
    );
    for (const method of page.items.filter((item) => item.isActive)) {
      await json(
        await this.context.patch(`/admin/shipping/methods/${method.id}`, {
          headers: CSRF,
          data: { isActive: false },
        }),
        200,
      );
    }
  }

  /**
   * A coupon of the optional `coupons` feature (`docs/api/features-coupons.md`), created (always inactive) and then activated
   * unless `active: false`. Only for a run with `E2E_FEATURES=coupons`. Codes are reserved for ever: make them unique per test
   * attempt.
   */
  async createCoupon(
    body: Record<string, unknown>,
    options: { active?: boolean } = {},
  ): Promise<{ id: string; code: string; revision: number }> {
    const created = await json<{ id: string; code: string; revision: number }>(
      await this.context.post("/admin/coupons", { headers: CSRF, data: body }),
      201,
    );
    if (options.active === false) return created;
    return this.updateCoupon(created.id, { revision: created.revision, active: true });
  }

  /** `PATCH /admin/coupons/{id}`: `revision` is the one last read; answers the coupon with its new revision. */
  async updateCoupon(
    id: string,
    body: Record<string, unknown>,
  ): Promise<{ id: string; code: string; revision: number }> {
    return json(
      await this.context.patch(`/admin/coupons/${id}`, { headers: CSRF, data: body }),
      200,
    );
  }

  /** The order a shopper placed with this email: id, number and the total the API stored. */
  async orderOf(email: string): Promise<{ id: string; number: string; total: Money }> {
    const page = await json<{
      items: { id: string; number: string; email: string | null; total: Money }[];
    }>(await this.context.get(`/admin/orders?q=${encodeURIComponent(email)}&limit=100`), 200);
    const found = page.items.find((order) => order.email === email);
    if (found === undefined) throw new Error(`No order for ${email}`);
    return found;
  }

  /** The order's status and its payment attempts, oldest first, as the admin sees them. */
  async paymentsOf(orderId: string): Promise<AdminPaymentView[]> {
    const answer = await json<{ items: AdminPaymentView[] }>(
      await this.context.get(`/admin/orders/${orderId}/payments`),
      200,
    );
    return answer.items;
  }

  async orderStatus(orderId: string): Promise<string> {
    const order = await json<{ status: string }>(
      await this.context.get(`/admin/orders/${orderId}`),
      200,
    );
    return order.status;
  }

  /** Records a payment of the full total received outside the system. */
  async markPaid(order: { id: string; total: Money }): Promise<void> {
    await json(
      await this.context.post(`/admin/orders/${order.id}/mark-paid`, {
        headers: CSRF,
        data: { reference: `e2e-${order.id}`, amount: order.total },
      }),
      200,
    );
  }

  /**
   * `POST /admin/orders/{id}/mark-fulfilled`: fulfils a paid order or, for cash on delivery, dispatches an `awaiting_payment`
   * order whose waybill the carrier confirmed (status `fulfilled_unpaid`).
   */
  async markFulfilled(orderId: string): Promise<void> {
    await json(
      await this.context.post(`/admin/orders/${orderId}/mark-fulfilled`, { headers: CSRF }),
      200,
    );
  }

  /**
   * Creates the carrier waybill of a paid order, or the cash-on-delivery label of an unpaid COD order (the fake provider
   * answers at once), and returns its tracking number.
   */
  async createShipment(orderId: string): Promise<string> {
    const result = await json<{ shipment: { status: string; trackingNumber: string | null } }>(
      await this.context.post(`/admin/orders/${orderId}/shipments`, {
        headers: CSRF,
        data: {
          weightGrams: 1000,
          lengthMm: 300,
          widthMm: 200,
          heightMm: 100,
          description: "E2E parcel",
        },
      }),
      201,
    );
    if (result.shipment.status !== "created" || result.shipment.trackingNumber === null) {
      throw new Error(`The waybill was not created: ${JSON.stringify(result.shipment)}`);
    }
    return result.shipment.trackingNumber;
  }

  /** The admin view of one order by its number (contact fields, `contactErasedAt`, totals), read through the list's `?q`. */
  async orderByNumber(number: string): Promise<AdminOrderView> {
    const page = await json<{ items: { id: string; number: string }[] }>(
      await this.context.get(`/admin/orders?q=${encodeURIComponent(number)}&limit=100`),
      200,
    );
    const found = page.items.find((order) => order.number === number);
    if (found === undefined) throw new Error(`The admin API lists no order numbered ${number}.`);
    return json(await this.context.get(`/admin/orders/${found.id}`), 200);
  }

  /** The numbers of the orders whose contact email matches `email` (`?q`, docs/api/orders.md). */
  async orderNumbersOf(email: string): Promise<string[]> {
    const page = await json<{ items: { number: string; email: string | null }[] }>(
      await this.context.get(`/admin/orders?q=${encodeURIComponent(email)}&limit=100`),
      200,
    );
    return page.items.filter((order) => order.email === email).map((order) => order.number);
  }
}
