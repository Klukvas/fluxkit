"use client";

import {
  Alert,
  Button,
  Container,
  EmptyState,
  Skeleton,
  Spinner,
  textStyles,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import { CheckoutLoading } from "./checkout-loading";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";
import { checkoutConfig, type CheckoutConfig } from "../config/checkout";
import { isConfirmedSession, type AccountStore, type ConfirmedSession } from "../lib/account-store";
import { CheckoutSteps } from "./checkout-steps";
import { CheckoutSummary, CONFIRM_ALERT_ID, StockWarningsView } from "./checkout-summary";
import { useConfirmAlertFocus } from "./use-confirm-alert-focus";
import { hasPriceChange, quantityProblemLines } from "../lib/cart-model";
import { checkoutBarReason, type CheckoutBarReason } from "../lib/checkout-bar";
import { EXTENSION_BUSY_KEY, type CartState } from "../lib/cart-store";
import { FeatureControls } from "../features/controls";
import { NO_CONTROLS, type EnabledControls } from "../features/enabled-controls";
import {
  createAttemptManager,
  sessionAttemptStorage,
  webAttemptCrypto,
} from "../lib/checkout-attempt";
import {
  addressPath,
  checkoutFieldIds,
  initialCheckoutValues,
  prefillFromCustomer,
  requiredCheckoutFields,
  COUNTRY_FIELD,
  SHIPPING_CITY_FIELD,
  SHIPPING_CITY_NAME_FIELD,
  SHIPPING_METHOD_FIELD,
  SHIPPING_POINT_FIELD,
  SHIPPING_POINT_TEXT_FIELD,
  type CheckoutValues,
} from "../lib/checkout-form";
import {
  checkoutBlock,
  createCheckoutStore,
  initialCheckoutState,
  sameLines,
  type CheckoutBlock,
  type CheckoutState,
} from "../lib/checkout-store";
import {
  checkoutDraftOwner,
  clearCheckoutDraft,
  loadCheckoutDraft,
  saveCheckoutDraft,
  browserCheckoutDraftStorage,
} from "../lib/checkout-draft";
import { clientFailure, failureText, type Failure } from "../lib/failure";
import { localizedHref } from "../lib/locale-path";
import { LegalNotice, noticeLinks } from "./legal-notice";
import { formatMoney, type MoneyText } from "../lib/money";
import { checkPhone, phoneFieldNumber, phoneFailure } from "../lib/phone";
import { PhoneField } from "./phone-field";
import { loginHref } from "../lib/safe-next";
import {
  deliveryMode,
  deliveryPlan,
  initialShippingState,
  isDeliveryActive,
  countryToChoose,
  isOrderable,
  methodToChoose,
  type ShippingState,
} from "../lib/shipping-model";
import { checkoutPaymentContext, isOnlineCheckoutChoice } from "../lib/checkout-payment";
import { rememberOnlineOrder } from "../lib/payment-autostart";
import {
  createPaymentMethodsStore,
  initialPaymentMethodsState,
  paymentMethodsReady,
  type PaymentMethodsState,
} from "../lib/payment-methods-store";
import { CheckoutPaymentView, PAYMENT_METHOD_ERROR_ID } from "./payment-method-choice";
import { createShippingStore } from "../lib/shipping-store";
import { DeliverySectionView, PickupPointFields } from "./delivery-section";
import { FormErrorSummary, TextField } from "./form-parts";
import { useI18n } from "./i18n-provider";
import { useAccount, useCart, useStoreClient } from "./session-provider";
import { focusRing, linkButton } from "./styles";
import { useForm } from "./use-form";
import {
  checkoutSections,
  checkoutSectionFieldOrder,
  nextSection,
  type CheckoutSectionId,
} from "../lib/checkout-sections";
import { CheckoutSection } from "./checkout-section";
import { CheckoutAddressFields } from "./checkout-address-fields";
import { useCheckoutSections } from "./use-checkout-sections";
import {
  initialSaveAddressValue,
  SAVE_ADDRESS_FIELD,
  wantsToSaveAddress,
} from "../lib/checkout-save-address";
import { SaveAddressCheckbox } from "./save-address-checkbox";
import { SavedAddressChoice } from "./saved-address-choice";
import { useSavedAddresses } from "./use-saved-addresses";
import { PICKUP_FIELDS } from "../lib/saved-addresses";

export { StockWarningsView } from "./checkout-summary";

const BLOCKED_REASON_ID = "checkout-blocked-reason";

const BLOCK_KEYS: Record<Exclude<CheckoutBlock, "empty">, string> = {
  loading: "checkout.blocked.loading",
  cartUpdating: "checkout.blocked.cartUpdating",
  notPurchasable: "checkout.blocked.notPurchasable",
  pricesChanged: "checkout.blocked.pricesChanged",
  confirmTotal: "checkout.blocked.confirmTotal",
  shippingLoading: "checkout.blocked.shippingLoading",
  shippingError: "checkout.blocked.shippingError",
  confirmShipping: "checkout.blocked.confirmShipping",
  shippingMethod: "checkout.blocked.shippingMethod",
  paymentMethod: "payment.method.required",
};

export function checkoutLabels(t: Translator, config: CheckoutConfig): Record<string, string> {
  const labels: Record<string, string> = {
    email: t("checkout.field.email"),
    phone: t("checkout.field.phone"),
    firstName: t("checkout.field.firstName"),
    lastName: t("checkout.field.lastName"),
    paymentMethod: t("checkout.payment.title"),
    [COUNTRY_FIELD]: t("checkout.field.countryCode"),
    shippingAddress: t("checkout.address.title"),
    [SHIPPING_METHOD_FIELD]: t("checkout.shipping.title"),
    [SHIPPING_CITY_FIELD]: t("checkout.shipping.city.label"),
    [SHIPPING_POINT_FIELD]: t("checkout.shipping.point.label"),
  };
  for (const field of config.addressFields) {
    const label = t(`checkout.field.${field.name}`);
    labels[addressPath(field.name)] = field.required
      ? label
      : t("checkout.field.optional", { label });
  }
  return labels;
}

export interface CheckoutPageViewProps {
  t: Translator;
  locale: Locale;
  exponent: number;
  /** The shop takes payments online: the payment note says so instead of "no payment is taken". */
  onlinePayment?: boolean;
  demoNotice?: boolean;
  config: CheckoutConfig;
  cartState: CartState;
  checkout: CheckoutState;
  /** The shipping options of the cart (`GET /store/shipping/options`), as the shipping store holds them. */
  shipping: ShippingState;
  paymentMethods?: PaymentMethodsState;
  onSelectPaymentMethod?: (code: string) => void;
  onRetryPaymentMethods?: () => void;
  signedIn: boolean;
  values: CheckoutValues;
  failure: Failure | null;
  pending: boolean;
  summaryRef: Ref<HTMLDivElement>;
  /** Set after `too_many_open_orders` for a customer: a link to the order history. */
  ordersHref: string | null;
  signInHref: string;
  onValueChange: (path: string, value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onAcknowledge: () => void;
  onConfirmTotal: () => void;
  onConfirmShipping: () => void;
  onSelectMethod: (methodCode: string) => void;
  onRetryShipping: () => void;
  onRetryCart: () => void;
  /** The city and pickup point pickers of a pickup point method (they own the carrier lookups). */
  pickup: ReactNode;
  savedAddressChoice?: ReactNode;
  saveAddressCheckbox?: ReactNode;
  hideFormSummary?: boolean;
  /**
   * Below `lg` the summary sits above the form, collapsed to one line until opened (mobile batch, review D-03). Absent: the
   * page decides (open for a refused line or a changed price or total); a choice of the shopper wins, also after a refusal (review m2 of
   * PR 216).
   */
  summaryOpen?: boolean | undefined;
  onSummaryOpenChange?: (open: boolean) => void;
  /**
   * The `checkout.code` mount (discounts plan 4.1): the enabled features' code control, in the summary under the totals,
   * outside the checkout form. `FeatureControls` renders nothing without one, so the summary keeps exactly its markup.
   */
  codeControl?: ReactNode;
  openSection?: CheckoutSectionId;
  sectionsSettled?: boolean;
  onOpenSection?: (section: CheckoutSectionId) => void;
  onContinueSection?: () => void;
  onSectionInteraction?: () => void;
  onNavigateError?: (path: string) => void;
  onPaymentBlocked?: () => void;
}

/** Pure checkout view: controlled sections and the existing summary, confirmations and submit guards. */
export function CheckoutPageView(props: CheckoutPageViewProps) {
  const { t, locale, exponent, config, cartState, checkout, shipping, signedIn, values, failure } =
    props;
  const cart = cartState.cart;

  if (cart === null && cartState.status === "error") {
    return (
      <Container className="flex flex-col items-start gap-4 py-8">
        <h1 className={textStyles.pageTitle}>{t("checkout.title")}</h1>
        {props.demoNotice ? <Alert variant="info">{t("demo.checkout")}</Alert> : null}
        <Alert variant="danger" title={t("checkout.loadError")}>
          {cartState.failure === null ? null : <p>{failureText(t, cartState.failure)}</p>}
        </Alert>
        <Button onClick={props.onRetryCart}>{t("checkout.retry")}</Button>
      </Container>
    );
  }
  if (cart === null) {
    return (
      <Container className="flex flex-col gap-6 py-8">
        <CheckoutSteps t={t} locale={locale} current="checkout" />
        <h1 className={textStyles.pageTitle}>{t("checkout.title")}</h1>
        {props.demoNotice ? <Alert variant="info">{t("demo.checkout")}</Alert> : null}
        <CheckoutLoading label={t("checkout.loading")} />
      </Container>
    );
  }
  if (cart.lines.length === 0) {
    return (
      <Container className="flex flex-col gap-6 py-8">
        <h1 className={textStyles.pageTitle}>{t("checkout.title")}</h1>
        {props.demoNotice ? <Alert variant="info">{t("demo.checkout")}</Alert> : null}
        <EmptyState
          title={t("checkout.empty.title")}
          description={t("checkout.empty.description")}
          action={
            <Link href={localizedHref(locale, "/catalog")} className={linkButton}>
              {t("checkout.empty.action")}
            </Link>
          }
        />
      </Container>
    );
  }

  const sections = checkoutSections({
    cart,
    shipping,
    values,
    config,
    signedIn,
    paymentMethods: props.paymentMethods ?? initialPaymentMethodsState,
  });
  const sectionProps = (id: CheckoutSectionId) => ({
    section: sections.find((entry) => entry.id === id) as (typeof sections)[number],
    number: sections.findIndex((entry) => entry.id === id) + 1,
    continueTo:
      nextSection(sections, id) === "delivery" ? ("delivery" as const) : ("payment" as const),
    open: (props.openSection ?? "contact") === id,
    pending: props.pending,
    t,
    onOpen: () => props.onOpenSection?.(id),
    onContinue: () => props.onContinueSection?.(),
  });
  const methodCode = values[SHIPPING_METHOD_FIELD] ?? "";
  const plan = deliveryPlan(cart, shipping, methodCode);
  const mode = deliveryMode(cart, shipping, methodCode);
  const paymentContext = checkoutPaymentContext(cart, shipping, values, config);
  const block =
    checkoutBlock(cart, checkout, plan, cartState.busy.includes(EXTENSION_BUSY_KEY)) ??
    (props.paymentMethods !== undefined &&
    !paymentMethodsReady(props.paymentMethods, paymentContext?.key ?? null)
      ? "paymentMethod"
      : null);
  const requiresShipping = cart.requiresShipping;
  const deliveryActive = isDeliveryActive(cart, shipping);
  const deliveryOptions = shipping.answer?.options ?? [];
  // Until the first answer (or its failure) we do not know whether the shop has methods: show neither form.
  const deliveryUnknown = requiresShipping && shipping.answer === null && shipping.failure === null;
  const shownOption = deliveryOptions.find((option) => option.methodCode === methodCode);
  const shown = isOrderable(shownOption) ? shownOption : null;
  const money: MoneyText = (value, display) => formatMoney(value, exponent, locale, display);
  const labels = checkoutLabels(t, config);
  const ids: Record<string, string> = {
    ...checkoutFieldIds(config),
    paymentMethod: PAYMENT_METHOD_ERROR_ID,
  };
  // Owner's Q2 (UX plan 2026-12-09): a line over its limit or above the stock makes the submit unavailable, with the reason
  // and the way back to the cart; the server still judges every order.
  const quantityBlocked = quantityProblemLines(cart).length > 0;
  // While a section before payment is open, its own continue button is the one primary action (review finding 2).
  const sectionLeads = (props.openSection ?? "contact") !== "payment";
  const barReason = checkoutBarReason(block, quantityBlocked, sectionLeads);
  // A refusal for the lines is one alert (the form's summary, focused, with the lines marked in the order summary), not a
  // second list of the same lines above it (colour review C2).
  // Only while the refused lines are the ones shown (the summary marks them, `sameLines`): after the cart changed, the
  // per-line stock list is the guidance again.
  const refusalShown =
    failure?.messageKey === "errors.checkout_refused" &&
    checkout.lineErrors !== null &&
    sameLines(checkout.lineErrors.cart, cart);
  const submitDisabled = props.pending || block !== null || checkout.insecure || quantityBlocked;
  const totalText = !deliveryActive
    ? money(cart.total)
    : shown === null
      ? t("checkout.summary.total.pending")
      : money(shown.total);
  const field = (path: string) => ({
    id: ids[path] as string,
    name: path,
    label: labels[path] as string,
    failure,
    t,
    value: values[path] ?? "",
    onValueChange: (value: string) => props.onValueChange(path, value),
  });

  return (
    <Container className="flex flex-col gap-6 py-8">
      <CheckoutSteps t={t} locale={locale} current="checkout" />
      <h1 className={textStyles.pageTitle}>{t("checkout.title")}</h1>
      {props.demoNotice ? <Alert variant="info">{t("demo.checkout")}</Alert> : null}

      {checkout.insecure ? (
        <Alert variant="danger">{t("checkout.error.insecureContext")}</Alert>
      ) : null}
      {checkout.attemptPersistent ? null : (
        <Alert variant="warning">{t("checkout.warning.storage")}</Alert>
      )}
      {refusalShown ? null : <StockWarningsView cart={cart} t={t} locale={locale} />}

      <div className="grid gap-8 lg:grid-cols-3">
        {/* First in the page order: above the form on phones; from `lg` placed in the right column as before. */}
        <CheckoutSummary
          {...props}
          cart={cart}
          methodCode={methodCode}
          block={block}
          totalText={totalText}
        />
        {/* E2E helpers and scripts wait for automatic opening here; no styling depends on this signal. */}
        <form
          data-sections-ready={props.sectionsSettled ? "true" : undefined}
          method="post"
          onSubmit={(event) => {
            if (quantityBlocked) {
              event.preventDefault();
              // Enter in a field or a click on the unavailable submit: take the shopper to why, next to the cart link.
              document.getElementById(BLOCKED_REASON_ID)?.focus();
              return;
            }
            if (block === "paymentMethod") {
              event.preventDefault();
              props.onPaymentBlocked?.();
              return;
            }
            props.onSubmit(event);
          }}
          onFocusCapture={(event) => {
            if (event.target.matches("input, select, textarea")) props.onSectionInteraction?.();
          }}
          onChangeCapture={props.onSectionInteraction}
          noValidate
          aria-busy={props.pending}
          className="flex flex-col gap-6 lg:col-span-2 lg:col-start-1 lg:row-start-1"
        >
          {signedIn ? null : (
            <p className="text-foreground">
              {t("checkout.signInPrompt")}{" "}
              <Link
                href={props.signInHref}
                className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
              >
                {t("checkout.signIn")}
              </Link>
            </p>
          )}
          <FormErrorSummary
            failure={props.hideFormSummary ? null : failure}
            t={t}
            labels={labels}
            ids={ids}
            summaryRef={props.summaryRef}
            onNavigate={props.onNavigateError}
          />
          {props.ordersHref === null ? null : (
            <Link href={props.ordersHref} className={`self-start ${linkButton}`}>
              {t("checkout.tooManyOpenOrders.link")}
            </Link>
          )}

          <CheckoutSection {...sectionProps("contact")}>
            <div className="flex flex-col gap-4">
              <TextField
                {...field("email")}
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="off"
                spellCheck={false}
                required={!signedIn}
                {...(signedIn ? { hint: t("checkout.field.email.hintCustomer") } : {})}
              />
              <PhoneField
                {...field("phone")}
                country={checkoutConfig.phoneDefaultCountry}
                locale={locale}
                preferredCountries={checkoutConfig.phonePreferredCountries}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField {...field("firstName")} autoComplete="given-name" maxLength={100} />
                <TextField {...field("lastName")} autoComplete="family-name" maxLength={100} />
              </div>
            </div>
            {requiresShipping ? null : (
              <p className="text-muted-foreground">{t("checkout.address.none")}</p>
            )}
          </CheckoutSection>

          {requiresShipping ? (
            <CheckoutSection {...sectionProps("delivery")}>
              {deliveryUnknown ? (
                <div className="flex flex-col gap-3" aria-busy="true">
                  <Spinner label={t("checkout.shipping.loading")} />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : null}
              {requiresShipping && (deliveryActive || shipping.failure !== null) ? (
                <DeliverySectionView
                  inSection
                  t={t}
                  locale={locale}
                  exponent={exponent}
                  shipping={shipping}
                  options={deliveryOptions}
                  methodCode={methodCode}
                  methodId={ids[SHIPPING_METHOD_FIELD] as string}
                  failure={failure}
                  onSelectMethod={props.onSelectMethod}
                  onRetry={props.onRetryShipping}
                  pickup={props.pickup}
                  pickupAddressChoice={mode === "pickup_point" ? props.savedAddressChoice : null}
                />
              ) : null}
              {mode === "none" || mode === "address" ? props.savedAddressChoice : null}
              {requiresShipping && !deliveryUnknown && (mode === "none" || mode === "address") ? (
                <CheckoutAddressFields
                  {...props}
                  ids={ids}
                  labels={labels}
                  deliveryActive={deliveryActive}
                />
              ) : null}
              {props.saveAddressCheckbox}
            </CheckoutSection>
          ) : null}

          <CheckoutSection {...sectionProps("payment")}>
            <CheckoutPaymentView
              inSection
              t={t}
              state={props.paymentMethods ?? initialPaymentMethodsState}
              contextReady={paymentContext !== null}
              onSelect={props.onSelectPaymentMethod ?? (() => {})}
              onRetry={props.onRetryPaymentMethods ?? (() => {})}
            />
          </CheckoutSection>
          <LegalNotice t={t} kind="checkout" links={noticeLinks(locale)} />
          {/* "Place order" with the total sticks to the bottom of a phone screen (review D-03): a direct child of the form,
              so it stays while any field is in view; the scroll padding keeps a focused field above it. */}
          <div className="fk-sticky-bottom fk-bottom-bar flex flex-col gap-2 bg-background max-lg:sticky max-lg:bottom-0 max-lg:z-20 max-lg:-mx-4 max-lg:border-t max-lg:border-border max-lg:px-4 max-lg:pt-3">
            <p className="flex justify-between gap-6 font-semibold text-foreground lg:hidden">
              <span>{t("cart.summary.total")}</span>
              <span className="text-end tabular-nums">{totalText}</span>
            </p>
            <Button
              type="submit"
              variant={sectionLeads ? "secondary" : "primary"}
              unavailable={quantityBlocked && !props.pending}
              // Busy and "not yet" fade; "unavailable" is its own dashed look at full opacity (colour review C1).
              className={`self-start max-lg:min-h-12 max-lg:self-stretch ${quantityBlocked && !props.pending ? "" : "aria-disabled:opacity-50"}`}
              // Payment discovery can still be loading when Tab reaches submit. Keep it reachable; the form guards it.
              disabled={
                props.pending || checkout.insecure || (block !== null && block !== "paymentMethod")
              }
              aria-disabled={submitDisabled || undefined}
              aria-busy={props.pending}
              {...(barReason === null ? {} : { "aria-describedby": BLOCKED_REASON_ID })}
            >
              {props.pending ? t("checkout.submitting") : t("checkout.submit")}
            </Button>
            {barReason === null ? null : <BarReason reason={barReason} t={t} locale={locale} />}
          </div>
        </form>
      </div>
    </Container>
  );
}

/** A layout-cached account is not proof of who is using this tab on a new checkout visit. */
function useCheckoutSession(account: AccountStore): ConfirmedSession | null {
  const [verified, setVerified] = useState<ConfirmedSession | null>(null);
  useEffect(() => {
    let active = true;
    let entryReadFinished = false;
    function acceptConfirmedSession() {
      if (!active || !entryReadFinished) return;
      const { session } = account.getState();
      if (isConfirmedSession(session)) setVerified(session);
    }
    const unsubscribe = account.subscribe(acceptConfirmedSession);
    void account.refresh().then(() => {
      entryReadFinished = true;
      acceptConfirmedSession();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [account]);
  return verified;
}

/**
 * The island of `/{locale}/checkout`. The cart is the page's shared cart store; the checkout store sends the order. The
 * form values live in component state and, as a draft of this tab, in `sessionStorage` (`lib/checkout-draft.ts`: one hour,
 * removed when the order is placed and on sign-out; never a URL or a log); the attempt in `sessionStorage` is a key and a hash.
 */
export function CheckoutPage({
  exponent,
  onlinePayment = false,
  demoNotice = false,
  controls = NO_CONTROLS,
}: {
  exponent: number;
  onlinePayment?: boolean;
  demoNotice?: boolean;
  /** The enabled feature controls (`pageControls` of `features/controls.server.ts`); none by default. */
  controls?: EnabledControls;
}) {
  const { locale, t } = useI18n();
  const client = useStoreClient();
  const { state: cartState, store: cartStore } = useCart();
  const { state: account, store: accountStore } = useAccount();
  const router = useRouter();
  const [shipping] = useState(() => createShippingStore({ client, cart: cartStore, locale }));
  // `undefined` until the shopper toggles it: then the page decides (open for a refused line or a changed price or total).
  const [summaryOpen, setSummaryOpen] = useState<boolean | undefined>(undefined);
  const shippingState = useSyncExternalStore(
    shipping.subscribe,
    shipping.getState,
    () => initialShippingState,
  );
  const [paymentMethods] = useState(() => createPaymentMethodsStore(client));
  const paymentMethodsState = useSyncExternalStore(
    paymentMethods.subscribe,
    paymentMethods.getState,
    () => initialPaymentMethodsState,
  );
  const [checkout] = useState(() =>
    createCheckoutStore({
      client,
      cart: cartStore,
      shipping,
      locale,
      config: checkoutConfig,
      paymentMethods,
      attempts: () =>
        createAttemptManager({
          storage: sessionAttemptStorage(() => window.sessionStorage),
          crypto: webAttemptCrypto(globalThis.crypto),
        }),
    }),
  );
  const checkoutState = useSyncExternalStore(
    checkout.subscribe,
    checkout.getState,
    () => initialCheckoutState,
  );
  const [ordersHref, setOrdersHref] = useState<string | null>(null);
  const verifiedSession = useCheckoutSession(accountStore);
  const signedIn = verifiedSession?.status === "signedIn";
  const draftOwner = signedIn ? verifiedSession.customer.id : null;
  const lineErrors = checkoutState.lineErrors;
  const cart = cartState.cart;
  const priceChanged = cart !== null && hasPriceChange(cart);
  const { needsConfirmation } = checkoutState;
  const previousCauses = useRef({ lineErrors, priceChanged, needsConfirmation });
  useEffect(() => {
    const before = previousCauses.current;
    if (
      (lineErrors !== null && lineErrors !== before.lineErrors) ||
      (needsConfirmation && !before.needsConfirmation) ||
      (priceChanged && !before.priceChanged)
    )
      setSummaryOpen(undefined);
    previousCauses.current = { lineErrors, priceChanged, needsConfirmation };
  }, [lineErrors, needsConfirmation, priceChanged]);
  const requiresShipping = cart?.requiresShipping ?? true;
  const fieldIds = useMemo<Record<string, string>>(
    () => ({ ...checkoutFieldIds(checkoutConfig), paymentMethod: PAYMENT_METHOD_ERROR_ID }),
    [],
  );
  // The chosen method is kept beside the form values (the form's field order depends on it) and joined to them below.
  const [methodCode, setMethodCode] = useState("");
  const mode = cart === null ? "none" : deliveryMode(cart, shippingState, methodCode);
  const fieldOrder = useMemo(
    () => checkoutSectionFieldOrder(requiresShipping, checkoutConfig, mode),
    [requiresShipping, mode],
  );
  const form = useForm<CheckoutValues>({
    initial: {
      ...initialCheckoutValues(checkoutConfig),
      [SAVE_ADDRESS_FIELD]: initialSaveAddressValue(),
    },
    fieldOrder,
    fieldIds,
  });
  const values = useMemo<CheckoutValues>(
    () => ({ ...form.values, [SHIPPING_METHOD_FIELD]: methodCode }),
    [form.values, methodCode],
  );
  const paymentContext = checkoutPaymentContext(cart, shippingState, values, checkoutConfig);
  const paymentContextKey = paymentContext?.key ?? null;
  useEffect(() => {
    paymentMethods.schedule(paymentContext);
  }, [paymentMethods, paymentContextKey]);
  useEffect(() => () => paymentMethods.dispose(), [paymentMethods]);
  const prefilled = useRef(false);
  const [prefillDone, setPrefillDone] = useState(false);
  const { setValues } = form;

  // The draft of this tab (review SQ-05): restored once after hydration (the server never sees it), then kept up to date,
  // so the language switch and a reload do not wipe what the shopper typed. Wait for the account read before
  // exposing a draft, then apply it BEFORE account prefill, which fills only fields that are still empty.
  const [draftStorage] = useState(() => browserCheckoutDraftStorage());
  const [draftRestored, setDraftRestored] = useState(false);
  const restoredValues = useRef<Readonly<CheckoutValues> | null>(null);
  // Value comparisons cannot tell an untouched blank from a field the shopper deliberately cleared.
  const editedFields = useRef(new Set<string>());
  useEffect(() => {
    if (draftRestored || verifiedSession === null) return;
    const { session } = accountStore.getState();
    if (!isConfirmedSession(session) || checkoutDraftOwner(session) !== draftOwner) return;
    const draft = loadCheckoutDraft(
      draftStorage,
      Date.now(),
      checkoutConfig.phoneDefaultCountry,
      draftOwner,
    );
    if (draft !== null) {
      restoredValues.current = draft.values;
      setValues((current) => ({
        ...current,
        ...Object.fromEntries(
          Object.entries(draft.values).filter(([path]) => !editedFields.current.has(path)),
        ),
      }));
      setMethodCode((current) => {
        if (editedFields.current.has(SHIPPING_METHOD_FIELD)) return current;
        const options = shipping.getState().answer?.options ?? [];
        return methodToChoose(options, draft.methodCode) ?? (draft.methodCode || current);
      });
    }
    setDraftRestored(true);
  }, [
    account.session,
    accountStore,
    draftOwner,
    draftRestored,
    draftStorage,
    setValues,
    shipping,
    verifiedSession,
  ]);

  const clearOwnedValues = useCallback(() => {
    clearCheckoutDraft(draftStorage);
    restoredValues.current = null;
    editedFields.current.clear();
    prefilled.current = false;
    setPrefillDone(false);
    const options = shipping.getState().answer?.options ?? [];
    setMethodCode(methodToChoose(options, "") ?? "");
    setValues({
      ...initialCheckoutValues(checkoutConfig),
      [COUNTRY_FIELD]:
        countryToChoose(options, checkoutConfig.defaultCountry, checkoutConfig.defaultCountry) ??
        checkoutConfig.defaultCountry,
      [SAVE_ADDRESS_FIELD]: initialSaveAddressValue(),
    });
  }, [draftStorage, setValues, shipping]);

  useEffect(() => {
    checkout.prepare();
    // Opened by navigation, the cart may be old: read it again (a direct load's first read is still in flight).
    if (cartStore.getState().status !== "loading") void cartStore.refresh();
    return () => checkout.dispose();
  }, [checkout, cartStore]);

  // The delivery options depend on the destination the shopper typed and on the pickup point they chose (for the carrier's
  // estimate). A cart change is followed by the shipping store itself.
  const wantsDelivery = cart !== null && cart.lines.length > 0 && cart.requiresShipping;
  const country = form.values[COUNTRY_FIELD] ?? "";
  const cityRef = form.values[SHIPPING_CITY_FIELD] ?? "";
  const pointRef = form.values[SHIPPING_POINT_FIELD] ?? "";
  useEffect(() => {
    if (!wantsDelivery) return;
    void shipping.read({ country, cityRef, pickupPointRef: pointRef });
  }, [shipping, wantsDelivery, country, cityRef, pointRef]);
  useEffect(() => () => shipping.dispose(), [shipping]);

  // A new answer: choose the first available method when none is chosen, and a country some method serves.
  const answer = shippingState.answer;
  useEffect(() => {
    if (answer === null) return;
    setMethodCode((current) => methodToChoose(answer.options, current) ?? current);
    setValues((current) => {
      const next = countryToChoose(
        answer.options,
        current[COUNTRY_FIELD] ?? "",
        checkoutConfig.defaultCountry,
      );
      return next === null ? current : { ...current, [COUNTRY_FIELD]: next };
    });
  }, [answer, setValues]);

  useEffect(() => {
    if (!draftRestored || verifiedSession?.status !== "signedIn" || prefilled.current) return;
    prefilled.current = true;
    const { customer } = verifiedSession;
    setValues((current) =>
      prefillFromCustomer(
        current,
        customer,
        checkoutConfig.phoneDefaultCountry,
        editedFields.current,
      ),
    );
    setPrefillDone(true);
  }, [draftRestored, verifiedSession, setValues]);

  const chosen = answer?.options.find((option) => option.methodCode === methodCode);
  const savedAddresses = useSavedAddresses({
    client,
    account: accountStore,
    accountId: draftOwner,
    locale,
    t,
    values: form.values,
    setValues,
    draftRestored,
    restoredValues: restoredValues.current,
    wantsDelivery,
    shipping: shippingState,
    methodCode,
    onIdentityLost: clearOwnedValues,
  });
  const saveAddressContext = {
    signedIn: signedIn && draftRestored,
    requiresShipping: wantsDelivery && (answer !== null || shippingState.failure !== null),
    deliveryMode: mode,
    addressBookFull: savedAddresses.addressBookFull,
  };
  const saveAddressChecked = wantsToSaveAddress(saveAddressContext, values[SAVE_ADDRESS_FIELD]);
  const { canWriteDraft } = savedAddresses;
  useEffect(() => {
    if (!draftRestored || !canWriteDraft()) return;
    const { session } = accountStore.getState();
    if (!isConfirmedSession(session) || checkoutDraftOwner(session) !== draftOwner) return;
    saveCheckoutDraft(draftStorage, { values: form.values, methodCode }, Date.now(), draftOwner);
  }, [
    account.session,
    accountStore,
    draftOwner,
    draftRestored,
    draftStorage,
    form.values,
    methodCode,
    canWriteDraft,
  ]);
  const changeValue = (path: string, value: string) => {
    editedFields.current.add(path);
    savedAddresses.noteChange(path);
    form.setValue(path, value);
  };
  const sections =
    cart === null
      ? []
      : checkoutSections({
          cart,
          values,
          shipping: shippingState,
          paymentMethods: paymentMethodsState,
          signedIn,
          config: checkoutConfig,
        });
  const hideFormSummary = useConfirmAlertFocus(
    form.failure,
    needsConfirmation,
    cart,
    form.setFailure,
  );
  const navigation = useCheckoutSections({
    sections,
    failure: form.failure,
    dismissedFailure: form.dismissedFailure,
    fieldOrder,
    setFailure: form.setFailure,
    pending: form.pending || checkoutState.pending,
    ready:
      cartState.status === "ready" &&
      cart !== null &&
      draftRestored &&
      account.session.status !== "loading" &&
      (!signedIn || prefillDone) &&
      (!requiresShipping ||
        (shippingState.started &&
          !shippingState.pending &&
          (shippingState.answer !== null || shippingState.failure !== null))),
  });

  return (
    <CheckoutPageView
      openSection={navigation.open}
      sectionsSettled={navigation.settled}
      onOpenSection={navigation.navigate}
      onContinueSection={navigation.continueSection}
      onSectionInteraction={navigation.interact}
      onNavigateError={navigation.navigateError}
      onPaymentBlocked={navigation.navigateIncomplete}
      hideFormSummary={hideFormSummary}
      summaryOpen={summaryOpen}
      onSummaryOpenChange={setSummaryOpen}
      t={t}
      locale={locale}
      exponent={exponent}
      onlinePayment={onlinePayment}
      demoNotice={demoNotice}
      config={checkoutConfig}
      cartState={cartState}
      checkout={checkoutState}
      shipping={shippingState}
      paymentMethods={paymentMethodsState}
      onSelectPaymentMethod={(code) => paymentMethods.select(code)}
      onRetryPaymentMethods={() => void paymentMethods.refresh()}
      signedIn={signedIn}
      values={values}
      failure={form.failure}
      pending={form.pending || checkoutState.pending}
      codeControl={
        <FeatureControls
          mount="checkout.code"
          controls={controls}
          disabled={form.pending || checkoutState.pending}
        />
      }
      summaryRef={form.summaryRef}
      ordersHref={ordersHref}
      signInHref={loginHref(locale, `/${locale}/checkout`)}
      savedAddressChoice={
        <SavedAddressChoice
          entries={savedAddresses.entries}
          selectedId={savedAddresses.selectedId}
          onSelect={savedAddresses.select}
          t={t}
          locale={locale}
        />
      }
      saveAddressCheckbox={
        <SaveAddressCheckbox
          context={saveAddressContext}
          checked={saveAddressChecked}
          onChange={(checked) => changeValue(SAVE_ADDRESS_FIELD, String(checked))}
          t={t}
        />
      }
      pickup={
        chosen?.providerCode == null ? null : (
          <PickupPointFields
            // A new method, or the same method moved to another carrier, starts its pickers over: their lookups and the
            // chips' name format are bound to one carrier when they mount. Applying a saved entry also remounts them.
            key={`${chosen.methodCode}:${chosen.providerCode}:${savedAddresses.pickerReset}`}
            t={t}
            locale={locale}
            providerCode={chosen.providerCode}
            values={values}
            failure={form.failure}
            ids={fieldIds}
            onValueChange={changeValue}
            onEdit={() => {
              for (const field of PICKUP_FIELDS) editedFields.current.add(field);
              savedAddresses.noteChange(SHIPPING_CITY_FIELD);
            }}
          />
        )
      }
      onValueChange={(path, value) => {
        changeValue(path, value);
        if (path === "phone" && form.failure?.fieldErrors.some((error) => error.path === "phone")) {
          form.dismissFieldError("phone");
        }
      }}
      onSelectMethod={(code) => {
        if (code === methodCode) return;
        editedFields.current.add(SHIPPING_METHOD_FIELD);
        for (const field of PICKUP_FIELDS) editedFields.current.add(field);
        savedAddresses.noteMethodChange();
        checkout.forgetShippingConsent();
        // The city and the point belong to the method (and its carrier): a new method starts without them.
        setMethodCode(code);
        setValues((current) => ({
          ...current,
          [SHIPPING_CITY_FIELD]: "",
          [SHIPPING_CITY_NAME_FIELD]: "",
          [SHIPPING_POINT_FIELD]: "",
          [SHIPPING_POINT_TEXT_FIELD]: "",
        }));
      }}
      onAcknowledge={() => void checkout.acknowledge()}
      onConfirmTotal={() => checkout.confirmTotal()}
      onConfirmShipping={() => checkout.confirmShipping()}
      onRetryShipping={() => void shipping.refresh()}
      onRetryCart={() => void cartStore.refresh()}
      onSubmit={(event) =>
        form.submit(event, {
          required: requiredCheckoutFields(
            { signedIn, requiresShipping, delivery: mode },
            checkoutConfig,
          ),
          leaves: true,
          check: (submitted) => {
            const text = submitted["phone"] ?? "";
            if (text.trim() === "") return null; // reported as a blank required field
            const phone = checkPhone(
              phoneFieldNumber(text, checkoutConfig.phoneDefaultCountry),
              checkoutConfig.phoneDefaultCountry,
            );
            return phone.ok ? null : phoneFailure("phone", phone.problem);
          },
          run: async (submitted) => {
            setOrdersHref(null);
            // The phone is checked here (friendly per-field texts) and sent as E.164; the API still judges it.
            const phone = checkPhone(
              phoneFieldNumber(submitted["phone"] ?? "", checkoutConfig.phoneDefaultCountry),
              checkoutConfig.phoneDefaultCountry,
            );
            if (!phone.ok) return phoneFailure("phone", phone.problem);
            const onlineChoice = isOnlineCheckoutChoice(paymentMethods.getState());
            const result = await checkout.submit(
              {
                ...submitted,
                phone: phone.e164,
                [SHIPPING_METHOD_FIELD]: methodCode,
                [SAVE_ADDRESS_FIELD]: String(saveAddressChecked),
              },
              {
                signedIn,
                ...(savedAddresses.addressBookFull ? { addressBookFull: true } : {}),
              },
            );
            if (result.kind === "placed" || result.kind === "cartEmpty") {
              // The order exists (or there is nothing to order): the typed contact and address are not kept any longer.
              // A shipping refresh while navigation settles must not recreate this draft.
              savedAddresses.stopDraftWrites();
              clearCheckoutDraft(draftStorage);
              if (onlineChoice && result.kind === "placed") rememberOnlineOrder(result.orderNumber);
              router.replace(result.href);
              return null;
            }
            if (result.kind === "blocked") {
              return clientFailure(
                result.reason === "empty" ? "errors.cart_empty" : BLOCK_KEYS[result.reason],
              );
            }
            if (result.kind === "paymentRejected") return result.failure;
            if (result.kind === "tooManyOpenOrders") setOrdersHref(result.ordersHref);
            return result.failure;
          },
        })
      }
    />
  );
}

/** The reason line under the submit (`checkoutBarReason`): what blocks the order, and the one way to act on it. */
function BarReason({
  reason,
  t,
  locale,
}: {
  reason: CheckoutBarReason;
  t: Translator;
  locale: Locale;
}) {
  const danger = reason.kind === "quantity" || reason.tone === "danger";
  return (
    <p
      id={BLOCKED_REASON_ID}
      role="status"
      tabIndex={-1}
      className={`flex flex-wrap items-center gap-x-2 rounded-control text-sm outline-offset-2 focus:outline-2 focus:outline-ring ${danger ? "text-danger" : "text-foreground"}`}
    >
      <span>
        {reason.kind === "quantity" ? t("checkout.blocked.quantity") : t(BLOCK_KEYS[reason.block])}
      </span>
      {/* A space for the accessible name and description; flex layout ignores it. */}{" "}
      {reason.kind === "quantity" ? (
        <Link
          href={localizedHref(locale, "/cart")}
          className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
        >
          {t("checkout.goToCart")}
        </Link>
      ) : reason.review ? (
        // The confirm button is in the summary at the top of the page, out of sight from the bar (review finding 3).
        <button
          type="button"
          onClick={() => {
            const alert = document.getElementById(CONFIRM_ALERT_ID);
            alert?.scrollIntoView({ block: "center" });
            alert?.focus({ preventScroll: true });
          }}
          className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
        >
          {t("checkout.blocked.review")}
        </button>
      ) : null}
    </p>
  );
}
