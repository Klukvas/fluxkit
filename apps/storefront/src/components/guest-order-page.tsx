"use client";

import {
  Alert,
  Button,
  cn,
  Container,
  Input,
  Skeleton,
  textStyles,
  VisuallyHidden,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { failureText } from "../lib/failure";
import { LOADING_REVEAL_DELAY_MS } from "../lib/loading-reveal";
import { localizedHref } from "../lib/locale-path";
import {
  accountOrdersHref,
  guestOrderHref,
  isOrderNumber,
  tokenFromFragment,
} from "../lib/order-links";
import { guestPaySource } from "../lib/payment-store";
import { orderPaymentSection, type ShopMoney } from "../lib/order-model";
import {
  createOrderStore,
  guestOrderSource,
  initialOrderState,
  type OrderLoad,
  type OrderState,
  type OrderStore,
} from "../lib/order-store";
import { useI18n } from "./i18n-provider";
import { OrderDetailsView } from "./order-details";
import { guestMethodChangeSource } from "../lib/payment-method-change";
import { OrderPayment } from "./order-payment";
import { useCancelFocus } from "./use-cancel-focus";
import { useStoreClient } from "./session-provider";
import { linkButton, secondaryLinkButton } from "./styles";

/**
 * Missing orders share ONE view with exit links (unknown number, a link without a token or with a wrong or expired one,
 * someone else's order: nothing tells them apart). A failed request offers a retry. Each view has one `h1`, also in the
 * server HTML.
 */
export function OrderStatusView({
  state,
  t,
  locale,
  onRetry,
}: {
  state: Extract<OrderLoad, { status: "error" | "notFound" }>;
  t: Translator;
  locale: Locale;
  onRetry: () => void;
}) {
  if (state.status === "notFound") {
    return (
      <div className="flex flex-col items-start gap-4">
        <h1 className={textStyles.pageTitle}>{t("order.notFound.title")}</h1>
        <p className="text-muted-foreground">{t("order.notFound.description")}</p>
        <div className="flex flex-wrap gap-3">
          <Link href={accountOrdersHref(locale)} className={linkButton}>
            {t("account.orders.title")}
          </Link>
          <Link href={localizedHref(locale, "/")} className={secondaryLinkButton}>
            {t("nav.home")}
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className={textStyles.pageTitle}>{t("order.title")}</h1>
      <Alert variant="danger" title={t("order.error.title")}>
        <p>{failureText(t, state.failure)}</p>
      </Alert>
      <Button onClick={onRetry}>{t("order.retry")}</Button>
    </div>
  );
}

/** An account gate handles an ended session. Guest links have no gate and always offer an exit. */
export function SignedOutOrder({
  audience,
  t,
  locale,
}: {
  audience: "guest" | "account";
  t: Translator;
  locale: Locale;
}) {
  return audience === "account" ? (
    <OrderLoading t={t} hasSaveLink={false} />
  ) : (
    <OrderStatusView state={{ status: "notFound" }} t={t} locale={locale} onRetry={() => {}} />
  );
}

/** False for the first `LOADING_REVEAL_DELAY_MS`: a load that answers sooner never flashes a placeholder. */
function useLoadingRevealed(): boolean {
  const [isRevealed, setRevealed] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setRevealed(true), LOADING_REVEAL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return isRevealed;
}

/**
 * Loading state of an order page (guest and account), shaped like `OrderDetailsView`: the step line, the heading, the facts
 * list, the guest page's save-link callout and the payment block, on the same `gap-6` column, so the order replaces it with
 * little movement (the callout and payment heights are typical sizes, not measured). The placeholders are hidden, not
 * absent, until the reveal delay: their boxes keep the height.
 */
export function OrderLoadingView({
  t,
  isRevealed,
  hasSaveLink,
}: {
  t: Translator;
  isRevealed: boolean;
  /** The guest page's "Save this link" callout; the account page has none. */
  hasSaveLink: boolean;
}) {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <Skeleton className={cn("h-6 w-2/3", !isRevealed && "invisible")} />
      <h1 className={textStyles.pageTitle}>{t("order.title")}</h1>
      {/* Announced from the start, and out of the flow: it takes no row of the column. */}
      <VisuallyHidden role="status">{t("order.loading")}</VisuallyHidden>
      <div className={cn("flex max-w-md flex-col gap-2", !isRevealed && "invisible")}>
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-6 w-2/3" />
      </div>
      {hasSaveLink ? <Skeleton className={cn("h-40 w-full", !isRevealed && "invisible")} /> : null}
      <Skeleton className={cn("h-48 w-full", !isRevealed && "invisible")} />
    </div>
  );
}

export function OrderLoading({ t, hasSaveLink }: { t: Translator; hasSaveLink: boolean }) {
  return <OrderLoadingView t={t} isRevealed={useLoadingRevealed()} hasSaveLink={hasSaveLink} />;
}

export type CopyState = "idle" | "copied" | "failed";

/**
 * "Save this link": the private link is the only way back to a guest order (until the email plan). The link is shown in a
 * read-only field (a visible fallback: it can always be selected and copied by hand) with a copy button for the Clipboard
 * API. It is rendered only in the browser, after the fragment was read; the server never has it. A compact callout under the
 * order's heading (review D-10): one sentence, then the field and the copy button (in one row from `sm`, the button under
 * a full-width field on a phone, review m5 of PR 216).
 */
export function SaveLinkView({
  link,
  t,
  copy,
  onCopy,
}: {
  link: string;
  t: Translator;
  copy: CopyState;
  onCopy: () => void;
}) {
  return (
    <Alert variant="warning" title={t("order.saveLink.title")}>
      <p className="text-sm">{t("order.saveLink.description")}</p>
      <div className="mt-2 flex flex-col gap-1">
        <label htmlFor="order-link">
          <VisuallyHidden>{t("order.saveLink.label")}</VisuallyHidden>
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="order-link"
            readOnly
            value={link}
            className="min-w-0 flex-1"
            aria-describedby="order-link-copy-state"
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button variant="secondary" className="sm:shrink-0" onClick={onCopy}>
            {t("order.saveLink.copy")}
          </Button>
        </div>
        <p id="order-link-copy-state" role="status" aria-live="polite" className="min-h-5 text-sm">
          {copy === "copied" ? t("order.saveLink.copied") : ""}
          {copy === "failed" ? t("order.saveLink.copyFailed") : ""}
        </p>
      </div>
    </Alert>
  );
}

/** Writes the link with the Clipboard API; `failed` when it is missing (an insecure context) or refused. */
export async function copyLink(
  link: string,
  clipboard: Pick<Clipboard, "writeText"> | undefined,
): Promise<CopyState> {
  if (clipboard === undefined) return "failed";
  try {
    await clipboard.writeText(link);
    return "copied";
  } catch {
    // Shown to the shopper (`order.saveLink.copyFailed`): the field stays selectable.
    return "failed";
  }
}

function useOrderState(store: OrderStore | null): OrderState {
  return useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => store?.getState() ?? initialOrderState,
    () => initialOrderState,
  );
}

function Page({ children }: { children: ReactNode }) {
  return <Container className="flex flex-col gap-6 py-8">{children}</Container>;
}

/**
 * The guest order page (`/{locale}/order/{number}#t={token}`). The token is read from `location.hash` after hydration, so
 * it is never part of the server HTML; it goes into the POST body of the lookup and the cancel only (never a URL, a log,
 * the title or browser storage). The fragment is LEFT in the address bar (decision): it is what the shopper bookmarks
 * and what a reload needs, and a fragment never leaves the browser. The route sends `Referrer-Policy: no-referrer` and
 * loads nothing from another origin.
 */
export function GuestOrderPage({
  number,
  shop,
  onlinePayment = false,
}: {
  number: string;
  shop: ShopMoney;
  /** `onlinePayment` of `GET /store/config`: the shop takes payments online (the order's own `payment` says if this one can). */
  onlinePayment?: boolean;
}) {
  const { locale, t } = useI18n();
  const client = useStoreClient();
  const [store, setStore] = useState<OrderStore | null>(null);
  const [link, setLink] = useState<string | null>(null);
  // Holds the guest token so `makeSource` can put it in the payment POST body only; never rendered.
  const [guestToken, setGuestToken] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [copy, setCopy] = useState<CopyState>("idle");
  const state = useOrderState(store);
  useCancelFocus(state.cancel);
  // Stable like the account order page: a new function every render would remake the pay store and wipe a refused start.
  // Must stay above early returns (Rules of Hooks).
  const makePaySource = useMemo(
    () =>
      guestToken === null
        ? null
        : (provider: string | null) => guestPaySource(client, number, guestToken, locale, provider),
    [client, number, guestToken, locale],
  );

  useEffect(() => {
    const token = tokenFromFragment(window.location.hash);
    if (token === null || !isOrderNumber(number)) {
      // No request without a well-formed number and token: the same not-found state as the API's 404.
      setMissing(true);
      return;
    }
    const created = createOrderStore({ source: guestOrderSource(client, number, token, locale) });
    setStore(created);
    setGuestToken(token);
    setLink(`${window.location.origin}${guestOrderHref(locale, number, token)}`);
    void created.load();
  }, [client, number, locale]);

  if (missing) {
    return (
      <Page>
        <OrderStatusView state={{ status: "notFound" }} t={t} locale={locale} onRetry={() => {}} />
      </Page>
    );
  }
  if (state.load.status === "loading" || store === null) {
    return (
      <Page>
        <OrderLoading t={t} hasSaveLink />
      </Page>
    );
  }
  if (state.load.status === "signedOut") {
    return (
      <Page>
        <SignedOutOrder audience="guest" t={t} locale={locale} />
      </Page>
    );
  }
  if (state.load.status !== "ready") {
    return (
      <Page>
        <OrderStatusView
          state={state.load}
          t={t}
          locale={locale}
          onRetry={() => void store.load()}
        />
      </Page>
    );
  }
  const payment = orderPaymentSection(state.load.order, onlinePayment);
  return (
    <Page>
      <OrderDetailsView
        afterHeading={
          link === null ? null : (
            <SaveLinkView
              link={link}
              t={t}
              copy={copy}
              onCopy={() => {
                void copyLink(link, navigator.clipboard).then(setCopy);
              }}
            />
          )
        }
        order={state.load.order}
        t={t}
        locale={locale}
        shop={shop}
        cancel={state.cancel}
        onAskCancel={() => store.askCancel()}
        onKeepOrder={() => store.keepOrder()}
        onConfirmCancel={() => void store.cancel()}
        payment={
          payment === null || makePaySource === null ? null : (
            <OrderPayment
              model={payment}
              orderExpiresAt={state.load.order.expiresAt}
              makeSource={makePaySource}
              changeSource={guestMethodChangeSource(client, number, guestToken as string, locale)}
              onOrderChanged={() => store.load()}
            />
          )
        }
      />
    </Page>
  );
}
