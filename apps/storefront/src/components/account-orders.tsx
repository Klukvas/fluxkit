"use client";

import type { OrderSummary } from "@fluxkit/api-client";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Pagination,
  Skeleton,
  Spinner,
  textStyles,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { formatDate } from "../lib/date";
import { failureText } from "../lib/failure";
import { localizedHref } from "../lib/locale-path";
import { accountOrderHref, accountOrdersHref, isOrderNumber } from "../lib/order-links";
import {
  orderMoney,
  orderPaymentSection,
  orderStatusKey,
  parseOrdersPage,
  type ShopMoney,
} from "../lib/order-model";
import { STATUS_BADGE } from "../lib/order-status-badge";
import { accountPaySource } from "../lib/payment-store";
import {
  accountOrderSource,
  createOrderListStore,
  createOrderStore,
  initialOrderListState,
  initialOrderState,
  orderListSnapshot,
  type OrderListState,
  type OrderListStore,
  type OrderStore,
} from "../lib/order-store";
import { AccountGate } from "./account-gate";
import { OrderLoading, OrderStatusView, SignedOutOrder } from "./guest-order-page";
import { useI18n } from "./i18n-provider";
import { OrderDetailsView } from "./order-details";
import { accountMethodChangeSource } from "../lib/payment-method-change";
import { OrderPayment } from "./order-payment";
import { useCancelFocus } from "./use-cancel-focus";
import { useAccount, useStoreClient } from "./session-provider";
import { focusRing, linkButton } from "./styles";

function OrderSummaryCard({
  order,
  t,
  locale,
  shop,
}: {
  order: OrderSummary;
  t: Translator;
  locale: Locale;
  shop: ShopMoney;
}) {
  return (
    <li>
      {/* The whole card opens the order (its number link is stretched over it); the card shows the focus ring. */}
      <Card className="group relative flex flex-wrap items-center justify-between gap-4 p-4 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className={textStyles.subsectionTitle}>
            <Link
              href={accountOrderHref(locale, order.number)}
              className="underline-offset-4 after:absolute after:inset-0 group-hover:underline focus-visible:outline-none"
            >
              {t("account.orders.number", { number: order.number })}
            </Link>
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("account.orders.placed", { date: formatDate(order.placedAt, locale) })}
          </p>
          <p className="text-sm text-foreground">
            {t.plural("account.orders.items", order.itemCount)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge variant={STATUS_BADGE[order.status] ?? "neutral"}>
            {t(orderStatusKey(order.status, order.paymentMethod))}
          </Badge>
          <p className="font-semibold text-foreground tabular-nums">
            {t("account.orders.total", { total: orderMoney(order.total, shop, locale) })}
          </p>
        </div>
      </Card>
    </li>
  );
}

function OrderListFrame({
  t,
  locale,
  children,
}: {
  t: Translator;
  locale: Locale;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className={textStyles.pageTitle}>{t("account.orders.title")}</h1>
        <Link
          href={localizedHref(locale, "/account")}
          className={`self-start underline underline-offset-4 ${focusRing}`}
        >
          {t("account.profile.back")}
        </Link>
      </div>
      {children}
    </div>
  );
}

function OrderListSkeleton({ t }: { t: Translator }) {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <Spinner label={t("account.orders.loading")} />
      {/* Shaped like the order cards (number, date, items on the left; status and total on the right). */}
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="flex items-center justify-between gap-4 rounded-card border-frame border-border-card p-4"
        >
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-20" />
          </div>
          <div className="flex flex-col items-end gap-2">
            <Skeleton className="h-6 w-24" />
            <Skeleton className="h-5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The order history of the signed-in customer, newest first, 24 per page (the API's order). */
export function AccountOrdersView({
  state,
  page,
  t,
  locale,
  shop,
  onRetry,
}: {
  state: OrderListState;
  page: number;
  t: Translator;
  locale: Locale;
  shop: ShopMoney;
  onRetry: () => void;
}) {
  return (
    <OrderListFrame t={t} locale={locale}>
      {state.status === "loading" || state.status === "signedOut" ? (
        <OrderListSkeleton t={t} />
      ) : null}
      {state.status === "error" ? (
        <Alert variant="danger" title={t("account.orders.error")}>
          <p>{failureText(t, state.failure)}</p>
          <Button className="mt-3" onClick={onRetry}>
            {t("account.orders.retry")}
          </Button>
        </Alert>
      ) : null}
      {state.status === "outOfRange" ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-muted-foreground">{t("account.orders.outOfRange")}</p>
          <Link href={accountOrdersHref(locale)} className={linkButton}>
            {t("account.orders.firstPage")}
          </Link>
        </div>
      ) : null}
      {state.status === "ready" && state.list.items.length === 0 ? (
        <EmptyState
          title={t("account.orders.empty.title")}
          description={t("account.orders.empty.description")}
          action={
            <Link href={localizedHref(locale, "/catalog")} className={linkButton}>
              {t("account.orders.empty.action")}
            </Link>
          }
        />
      ) : null}
      {state.status === "ready" && state.list.items.length > 0 ? (
        <>
          <ul aria-label={t("account.orders.list.label")} className="flex flex-col gap-3">
            {state.list.items.map((order) => (
              <OrderSummaryCard
                key={order.number}
                order={order}
                t={t}
                locale={locale}
                shop={shop}
              />
            ))}
          </ul>
          <Pagination
            label={t("account.orders.pagination.label")}
            currentPage={page}
            pageCount={state.pageCount}
            hrefForPage={(target) => accountOrdersHref(locale, target)}
            previousLabel={t("account.orders.pagination.previous")}
            nextLabel={t("account.orders.pagination.next")}
            pageLabel={(target) => t("account.orders.pagination.page", { page: target })}
          />
        </>
      ) : null}
    </OrderListFrame>
  );
}

function OrderListForPage({ shop, page }: { shop: ShopMoney; page: number | null }) {
  const { locale, t } = useI18n();
  const client = useStoreClient();
  const { store: account } = useAccount();
  const [store, setStore] = useState<OrderListStore | null>(null);
  const state = useSyncExternalStore<OrderListState>(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => orderListSnapshot(store),
    () => initialOrderListState,
  );

  useEffect(() => {
    if (page === null) return;
    const created = createOrderListStore({
      client,
      page,
      locale,
      onSignedOut: () => account.sessionEnded(),
    });
    setStore(created);
    void created.load();
  }, [client, page, locale, account]);

  return (
    <AccountOrdersView
      state={page === null ? { status: "outOfRange" } : state}
      page={page ?? 1}
      t={t}
      locale={locale}
      shop={shop}
      onRetry={() => void store?.load()}
    />
  );
}

function OrderList({ shop }: { shop: ShopMoney }) {
  // A malformed or too large `?page` shows the "nothing on this page" state, never a silent page 1.
  const page = parseOrdersPage(useSearchParams().get("page"));
  // A soft pagination must not render the previous page's order store before the new one starts.
  return <OrderListForPage key={page ?? "outOfRange"} page={page} shop={shop} />;
}

/** `/{locale}/account/orders`, behind the account gate (a guest is sent to the sign-in page with this page as `next`). */
export function AccountOrders({ shop }: { shop: ShopMoney }) {
  const { locale, t } = useI18n();
  return (
    <AccountGate titleKey="account.orders.title">
      {() => (
        <Suspense
          fallback={
            <OrderListFrame t={t} locale={locale}>
              <OrderListSkeleton t={t} />
            </OrderListFrame>
          }
        >
          <OrderList shop={shop} />
        </Suspense>
      )}
    </AccountGate>
  );
}

function OrderDetail({
  number,
  shop,
  onlinePayment,
}: {
  number: string;
  shop: ShopMoney;
  onlinePayment: boolean;
}) {
  const { locale, t } = useI18n();
  const client = useStoreClient();
  const { store: account } = useAccount();
  const [store, setStore] = useState<OrderStore | null>(null);
  const state = useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => {}),
    () => store?.getState() ?? initialOrderState,
    () => initialOrderState,
  );
  useCancelFocus(state.cancel);

  const malformed = !isOrderNumber(number);
  const makePaySource = useMemo(
    () =>
      malformed
        ? null
        : (provider: string | null) => accountPaySource(client, number, locale, provider),
    [client, number, locale, malformed],
  );
  const payment =
    state.load.status === "ready" ? orderPaymentSection(state.load.order, onlinePayment) : null;

  useEffect(() => {
    // A number that cannot exist is the same not-found state, without a request.
    if (malformed) return;
    const created = createOrderStore({
      source: accountOrderSource(client, number, locale),
      onSignedOut: () => account.sessionEnded(),
    });
    setStore(created);
    void created.load();
  }, [client, number, locale, account, malformed]);

  return (
    <div className="flex flex-col gap-6">
      {malformed ? (
        <OrderStatusView state={{ status: "notFound" }} t={t} locale={locale} onRetry={() => {}} />
      ) : state.load.status === "ready" && store !== null ? (
        <OrderDetailsView
          order={state.load.order}
          payment={
            payment === null || makePaySource === null ? null : (
              <OrderPayment
                model={payment}
                orderExpiresAt={state.load.order.expiresAt}
                makeSource={makePaySource}
                changeSource={accountMethodChangeSource(client, number, locale)}
                onOrderChanged={() => store.load()}
                onSignedOut={() => account.sessionEnded()}
              />
            )
          }
          t={t}
          locale={locale}
          shop={shop}
          cancel={state.cancel}
          onAskCancel={() => store.askCancel()}
          onKeepOrder={() => store.keepOrder()}
          onConfirmCancel={() => void store.cancel()}
        />
      ) : state.load.status === "signedOut" ? (
        <SignedOutOrder audience="account" t={t} locale={locale} />
      ) : state.load.status === "loading" || state.load.status === "ready" ? (
        <OrderLoading t={t} hasSaveLink={false} />
      ) : (
        <OrderStatusView
          state={state.load}
          t={t}
          locale={locale}
          onRetry={() => void store?.load()}
        />
      )}
      <Link
        href={accountOrdersHref(locale)}
        className={`self-start underline underline-offset-4 ${focusRing}`}
      >
        {t("account.orders.back")}
      </Link>
    </div>
  );
}

/** `/{locale}/account/orders/{number}`: one own order, cancel while it awaits payment; another's is the same not-found. */
export function AccountOrder({
  number,
  shop,
  onlinePayment = false,
}: {
  number: string;
  shop: ShopMoney;
  onlinePayment?: boolean;
}) {
  return (
    <AccountGate titleKey="order.title">
      {() => <OrderDetail number={number} shop={shop} onlinePayment={onlinePayment} />}
    </AccountGate>
  );
}
