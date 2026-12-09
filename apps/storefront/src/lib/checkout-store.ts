import type { Cart, Money, StoreClient } from "@fluxkit/api-client";
import type { Locale } from "@fluxkit/ui";
import type { CheckoutConfig } from "../config/checkout";
import { exceedsOrderLimit, hasPriceChange, lineStockHint } from "./cart-model";
import { EXTENSION_BUSY_KEY, type CartStore } from "./cart-store";
import {
  InsecureContextError,
  checkoutOutcome,
  type AttemptManager,
  type CheckoutAnswer,
  type CheckoutOutcome,
  type LineError,
} from "./checkout-attempt";
import {
  SHIPPING_METHOD_FIELD,
  SHIPPING_POINT_FIELD,
  buildCheckoutBody,
  type CheckoutValues,
  type DeliverySelection,
} from "./checkout-form";
import { clientFailure, type Failure } from "./failure";
import { deliveryPlan, type DeliveryPlan } from "./shipping-model";
import { checkoutPaymentContext } from "./checkout-payment";
import { paymentMethodsReady, type PaymentMethodsStore } from "./payment-methods-store";
import type { ShippingStore } from "./shipping-store";

/**
 * The checkout page's state and its one action, submitting (plan step 7). The cart is the shared cart store's
 * (`lib/cart-store.ts`): the page shows it, and `expectedTotal` is the total of the cart in the store AT SUBMIT TIME,
 * so it is always the most recent cart the shopper sees. Money is never computed here.
 *
 * Shipping (shipping plan step 10): when the shop has an active method and the cart ships goods, the order is delivered
 * with the chosen option of `GET /store/shipping/options` and `expectedTotal` is that option's own server `total` (NEVER the
 * cart's total plus a price, never a sum). With no method in the shop the submit is exactly the one without shipping. A
 * `409 shipping_changed` re-reads the options and waits for the shopper to agree to the new price (`shippingConsent`); it
 * is never resubmitted by itself.
 *
 * - A submit while one is in flight returns the same promise (one request); the key makes a repeat harmless anyway.
 * - Blocked without a request: the cart is loading, empty or not purchasable, a line shows a price change that was not
 *   acknowledged, or the API answered `cart_changed` and the shopper has not confirmed the new total yet.
 * - The outcome table (`checkoutOutcome`) decides about the key; this store applies the side effects to the cart store.
 */

export type CheckoutBlock =
  | "loading"
  | "empty"
  | "cartUpdating"
  | "notPurchasable"
  | "pricesChanged"
  | "confirmTotal"
  | "shippingLoading"
  | "shippingError"
  | "confirmShipping"
  | "shippingMethod"
  | "paymentMethod";

/** What the shopper agreed to before a `409 shipping_changed`: the method and the price and total they had seen. */
export interface ShippingConsent {
  methodCode: string;
  previousTotal: Money;
  previousPrice: Money;
}

export interface CheckoutState {
  pending: boolean;
  /** Set by a `409 cart_changed`: the cart (and total) changed and the shopper must confirm it before the next submit. */
  needsConfirmation: boolean;
  /** Set by a `409 shipping_changed`: the delivery price changed and the shopper must agree to the new one first. */
  shippingConsent: ShippingConsent | null;
  /** Lines refused by `checkout_refused`, for the cart they were refused in (a cart with other lines shows none, `sameLines`). */
  lineErrors: { cart: Cart | null; errors: readonly LineError[] } | null;
  /** False once the attempt could not be kept in `sessionStorage`; the page warns that a reload loses it. */
  attemptPersistent: boolean;
  /** No Web Crypto (not a secure context): the checkout cannot submit. */
  insecure: boolean;
}

export const initialCheckoutState: CheckoutState = {
  pending: false,
  needsConfirmation: false,
  shippingConsent: null,
  lineErrors: null,
  attemptPersistent: true,
  insecure: false,
};

export type SubmitResult =
  | CheckoutOutcome
  | { kind: "blocked"; reason: CheckoutBlock }
  | { kind: "insecure"; failure: Failure };

/**
 * Whether two cart answers hold the same lines (variant and quantity, in order): the refusal of `checkout_refused` names
 * lines by position, so it applies to a cart read again after it only while the lines are the same.
 */
export function sameLines(a: Cart | null, b: Cart | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => {
      const other = b.lines[index];
      return (
        other !== undefined &&
        other.variantId === line.variantId &&
        other.quantity === line.quantity
      );
    })
  );
}

/**
 * Why the order cannot be submitted now, or `null`. Flags of the API and the delivery plan only; nothing about money is
 * compared or added. `cartUpdating`: a feature's cart write is in flight (a promo code being applied or removed), so the
 * cart, its code and the totals the request would echo are about to change.
 */
export function checkoutBlock(
  cart: Cart | null,
  state: CheckoutState,
  delivery: DeliveryPlan,
  cartUpdating = false,
): CheckoutBlock | null {
  if (cart === null) return "loading";
  if (cart.lines.length === 0) return "empty";
  if (cartUpdating) return "cartUpdating";
  if (!cart.purchasable) return "notPurchasable";
  // A line the API flags with `insufficientStock` does NOT block here (plan 2026-11-03): the page lists it above the form
  // (`StockWarningsView`) and the server judges the order; the cart page already blocks its checkout link for it.
  if (hasPriceChange(cart)) return "pricesChanged";
  if (delivery.kind === "blocked" && delivery.reason === "loading") return "shippingLoading";
  if (delivery.kind === "blocked" && delivery.reason === "error") return "shippingError";
  if (state.needsConfirmation) return "confirmTotal";
  // The consent belongs to the method it was asked for; a method that is not orderable any more has nothing to confirm.
  if (
    delivery.kind === "ship" &&
    state.shippingConsent?.methodCode === delivery.option.methodCode
  ) {
    return "confirmShipping";
  }
  if (delivery.kind === "blocked") return "shippingMethod";
  return null;
}

export interface CheckoutStoreOptions {
  client: Pick<StoreClient, "checkout">;
  cart: CartStore;
  shipping: ShippingStore;
  locale: Locale;
  config: CheckoutConfig;
  paymentMethods?: PaymentMethodsStore;
  /** Creates the attempt manager on the first submit (browser only); throws `InsecureContextError` without Web Crypto. */
  attempts: () => AttemptManager;
}

type CheckoutSubmitContext = { signedIn: boolean; addressBookFull?: boolean };

export interface CheckoutStore {
  getState(): CheckoutState;
  subscribe(listener: () => void): () => void;
  /**
   * Creates the attempt manager when the page opens (browser only), so a missing secure context is shown before a submit, and
   * starts following the cart's discount code (the shipping store reads the options again for the new cart). A pending
   * shipping consent is forgotten only when the code changed with the success answer of THIS page's own feature write
   * (`writeExtension`: the shopper changed it here, the quote and the consent are invalidated together). A code changed
   * elsewhere (another tab, a background re-read, the read after a dropped write) keeps the consent and asks the shopper to
   * confirm the total (`needsConfirmation`), so an explicit confirm step is never removed silently.
   */
  prepare(): void;
  /** Stops following the cart (the page left). */
  dispose(): void;
  submit(values: CheckoutValues, context: CheckoutSubmitContext): Promise<SubmitResult>;
  /** The shopper accepts the cart and total shown after a `cart_changed`. */
  confirmTotal(): void;
  /** The shopper accepts the delivery price shown after a `shipping_changed`. */
  confirmShipping(): void;
  /** The shopper chose another method: the consent that was asked for the old one is moot. */
  forgetShippingConsent(): void;
  /** `POST /store/cart/acknowledge` through the cart store; an acknowledged cart is also a confirmed one. */
  acknowledge(): Promise<void>;
}

const NO_STORE = { cache: "no-store" } as const;

/** Line error codes of `checkout_refused` that a fresh cart can explain (its stock hints and order limits). */
const REREAD_CODES: ReadonlySet<string> = new Set(["insufficient_stock", "quantity_limit"]);

/**
 * The discount consent of the request (discounts plan 6.1): the cart's code and the signed discount total the summary
 * shows, the chosen option's `discountTotal` with delivery, else the cart's. `null` without a code. An orderable option
 * without a `discountTotal` would be a broken answer: nothing is invented, the code goes without it and the API refuses
 * the request (`400 required`), loudly.
 */
export function discountConsent(
  cart: Cart,
  plan: DeliveryPlan,
): { code: string; expectedDiscountTotal: Money | null } | null {
  if (cart.discount === null) return null;
  return {
    code: cart.discount.code,
    expectedDiscountTotal: plan.kind === "ship" ? plan.option.discountTotal : cart.discountTotal,
  };
}

/** The code of the cart's discount selection, `null` without one (or before the cart is read). */
function codeOf(current: Cart | null): string | null {
  return current?.discount?.code ?? null;
}

export function createCheckoutStore(options: CheckoutStoreOptions): CheckoutStore {
  const { client, cart, shipping, locale, config } = options;
  let state = initialCheckoutState;
  let manager: AttemptManager | null = null;
  let inFlight: Promise<SubmitResult> | null = null;
  let stopFollowing: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function followCode(): void {
    if (stopFollowing !== null) return;
    let code = codeOf(cart.getState().cart);
    stopFollowing = cart.subscribe(() => {
      const cartState = cart.getState();
      const current = codeOf(cartState.cart);
      if (current === code) return;
      code = current;
      if (state.shippingConsent === null) return;
      if (cartState.extensionWriteApplied) set({ shippingConsent: null });
      else if (!state.needsConfirmation) set({ needsConfirmation: true });
    });
  }

  function set(patch: Partial<CheckoutState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function attempts(): AttemptManager | null {
    if (manager !== null) return manager;
    try {
      manager = options.attempts();
      return manager;
    } catch (error) {
      if (!(error instanceof InsecureContextError)) throw error;
      // Loud for the operator (no personal data in it), translated for the shopper.
      console.error(error.message);
      set({ insecure: true });
      return null;
    }
  }

  function apply(
    outcome: CheckoutOutcome,
    attempt: AttemptManager,
    consent: ShippingConsent | null,
  ): void {
    if (outcome.attempt === "clear") attempt.clear();
    const persistent = attempt.isPersistent();
    switch (outcome.kind) {
      case "placed":
        void cart.refresh();
        // The page navigates away: the form stays disabled.
        set({ attemptPersistent: persistent, needsConfirmation: false, lineErrors: null });
        return;
      case "cartChanged":
        cart.applyCart(outcome.cart);
        set({
          pending: false,
          attemptPersistent: persistent,
          needsConfirmation: true,
          lineErrors: null,
        });
        return;
      case "discountUnavailable":
        // The fresh cart (and through it a fresh read of the delivery options) shows the new total; the message says why.
        cart.applyCart(outcome.cart);
        set({ pending: false, attemptPersistent: persistent, lineErrors: null });
        return;
      case "shippingChanged":
        // The price the shopper agreed to is gone: read the options again and ask. Nothing is sent by itself.
        void shipping.refresh();
        set({
          pending: false,
          attemptPersistent: persistent,
          shippingConsent: consent,
          lineErrors: null,
        });
        return;
      case "paymentRejected":
        void options.paymentMethods?.reject(outcome.failure.messageKey);
        set({ pending: false, attemptPersistent: persistent });
        return;
      case "shippingRejected":
        // The shop and the form disagree about delivery (a method was added or removed meanwhile): show what is true now.
        void shipping.refresh();
        set({ pending: false, attemptPersistent: persistent });
        return;
      case "refused": {
        const refused = { cart: cart.getState().cart, errors: outcome.lineErrors };
        set({ pending: false, attemptPersistent: persistent, lineErrors: refused });
        // The server judged the stock or a variant's order limit (ADR 0072) differently from the cart this page read: read
        // it again, so the lines' hints above the form are the current ones. The errors stay shown while the lines are the
        // same (`sameLines`), except a stock error of a line the fresh cart no longer flags (stock came back meanwhile;
        // review m3 of PR 215) and a limit error of a line no longer over its limit (the shop raised it meanwhile).
        if (outcome.lineErrors.some((error) => REREAD_CODES.has(error.code))) {
          void cart.refresh().then((read) => {
            // A newer submit or answer replaced these errors meanwhile: leave its state alone.
            if (read.status !== "ok" || state.lineErrors !== refused) return;
            const errors = refused.errors.filter((error) => {
              if (!REREAD_CODES.has(error.code)) return true;
              const line = read.cart.lines[error.index];
              if (line === undefined) return false;
              return error.code === "insufficient_stock"
                ? lineStockHint(line) !== null
                : exceedsOrderLimit(line);
            });
            set({ lineErrors: { cart: refused.cart, errors } });
          });
        }
        return;
      }
      case "cartEmpty":
        void cart.refresh();
        set({ pending: false, attemptPersistent: persistent });
        return;
      default:
        set({ pending: false, attemptPersistent: persistent });
    }
  }

  /** The delivery the form's values choose, for a plan that can be ordered. */
  function selectionOf(values: CheckoutValues, plan: DeliveryPlan): DeliverySelection | null {
    if (plan.kind !== "ship") return null;
    return {
      methodCode: plan.option.methodCode,
      kind: plan.option.kind,
      pickupPointRef: (values[SHIPPING_POINT_FIELD] ?? "").trim(),
    };
  }

  async function run(
    values: CheckoutValues,
    context: CheckoutSubmitContext,
  ): Promise<SubmitResult> {
    const { signedIn } = context;
    const current = cart.getState().cart;
    const methodCode = (values[SHIPPING_METHOD_FIELD] ?? "").trim();
    const plan: DeliveryPlan =
      current === null ? { kind: "none" } : deliveryPlan(current, shipping.getState(), methodCode);
    const block = checkoutBlock(
      current,
      state,
      plan,
      cart.getState().busy.includes(EXTENSION_BUSY_KEY),
    );
    if (block !== null || current === null) return { kind: "blocked", reason: block ?? "loading" };
    const paymentContext = checkoutPaymentContext(current, shipping.getState(), values, config);
    const paymentState = options.paymentMethods?.getState();
    if (
      paymentState !== undefined &&
      !paymentMethodsReady(paymentState, paymentContext?.key ?? null)
    ) {
      return { kind: "blocked", reason: "paymentMethod" };
    }
    const attempt = attempts();
    if (attempt === null) {
      return { kind: "insecure", failure: clientFailure("checkout.error.insecureContext") };
    }
    set({ pending: true });
    try {
      const body = buildCheckoutBody(
        values,
        {
          signedIn,
          requiresShipping: current.requiresShipping,
          locale,
          // The server's total of the chosen option; the cart's total only when there is no delivery to choose.
          expectedTotal: plan.kind === "ship" ? plan.total : current.total,
          delivery: selectionOf(values, plan),
          discount: discountConsent(current, plan),
        },
        config,
      );
      if (paymentState?.answer?.manualFallback === false && paymentState.selected !== null) {
        body.paymentMethod = paymentState.selected;
      }
      const submitted = await attempt.prepare(body, context.addressBookFull === true);
      set({ attemptPersistent: attempt.isPersistent() });
      let answer: CheckoutAnswer;
      try {
        answer = await client.checkout(submitted.body, {
          idempotencyKey: submitted.key,
          fetchOptions: NO_STORE,
        });
      } catch (thrown) {
        answer = { thrown };
      }
      const outcome = checkoutOutcome(answer, { locale, signedIn });
      apply(
        outcome,
        attempt,
        plan.kind === "ship" && plan.option.price !== null
          ? {
              methodCode: plan.option.methodCode,
              previousTotal: plan.total,
              previousPrice: plan.option.price,
            }
          : null,
      );
      return outcome;
    } catch (error) {
      // A bug or an abort: free the form and stay loud.
      set({ pending: false });
      throw error;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    prepare() {
      const attempt = attempts();
      if (attempt !== null && !attempt.isPersistent()) set({ attemptPersistent: false });
      followCode();
    },
    dispose() {
      stopFollowing?.();
      stopFollowing = null;
    },
    submit(values, context) {
      if (inFlight !== null) return inFlight;
      const promise = run(values, context).finally(() => {
        inFlight = null;
      });
      inFlight = promise;
      return promise;
    },
    confirmTotal() {
      if (state.needsConfirmation) set({ needsConfirmation: false });
    },
    confirmShipping() {
      if (state.shippingConsent !== null) set({ shippingConsent: null });
    },
    forgetShippingConsent() {
      if (state.shippingConsent !== null) set({ shippingConsent: null });
    },
    async acknowledge() {
      const outcome = await cart.acknowledge();
      if (outcome.status === "ok") set({ needsConfirmation: false });
    },
  };
}
