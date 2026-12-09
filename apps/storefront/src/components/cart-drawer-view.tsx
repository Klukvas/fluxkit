"use client";

import {
  Alert,
  Button,
  Drawer,
  EmptyState,
  VisuallyHidden,
  textStyles,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import type { CartLine } from "@fluxkit/api-client";
import type { MouseEvent, ReactNode } from "react";
import {
  checkoutBlock,
  drawerLineAnchor,
  isCartBusy,
  isLineBusy,
  lineFlags,
  quantityProblemLines,
} from "../lib/cart-model";
import type { CartState, CartAnnouncement } from "../lib/cart-store";
import { cartDiscountRow } from "../lib/discount-lines";
import { failureText } from "../lib/failure";
import { allowedImageUrl } from "../lib/image-source";
import { localizedHref } from "../lib/locale-path";
import { formatMoney } from "../lib/money";
import { CartDrawerQuantity, type DrawerQuantityProps } from "./cart-drawer-quantity";
import { CartLineNotices } from "./cart-line-notices";
import { CartLineSkeleton } from "./cart-line-skeleton";
import { EmptyCartIllustration } from "./empty-cart-illustration";
import { FreeShippingProgress } from "./free-shipping-progress";
import { StoreImage } from "./store-image";
import { focusRing, linkButton, secondaryLinkButton } from "./styles";

export interface CartDrawerViewProps {
  state: CartState;
  open: boolean;
  opener?: HTMLElement | null;
  onClose(): void;
  t: Translator;
  locale: Locale;
  exponent: number;
  imageHosts: readonly string[];
  onRetry(): void;
  onRemove(id: string): void;
  onAcknowledge(): void;
  onSetQuantity: DrawerQuantityProps["onSetQuantity"];
  registerLine: DrawerQuantityProps["registerLine"];
  onViewCart(event: MouseEvent<HTMLAnchorElement>): void;
  onCheckout(event: MouseEvent<HTMLAnchorElement>): void;
  leaving?: boolean;
  undoNotices?: ReactNode;
}
const announcements: Record<CartAnnouncement, string> = {
  updated: "cart.announce.updated",
  removed: "cart.announce.removed",
  cleared: "cart.announce.cleared",
  acknowledged: "cart.announce.acknowledged",
};

/**
 * Why the drawer's checkout is blocked by quantities, with a way to the first problem line (review Q15): the button scrolls
 * that line into view inside the drawer and focuses its stepper, where the fix is (its title when it has no stepper).
 */
export function DrawerQuantityBlockReason({
  lines,
  t,
}: {
  lines: readonly CartLine[];
  t: Translator;
}) {
  const first = lines[0];
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-danger">
      {/* Only the sentence describes the checkout button, not the "Go to the first" label after it. */}
      <span id="drawer-checkout-reason">
        {t.plural("cart.checkout.stockBlockedShort", lines.length)}
      </span>
      {first === undefined ? null : (
        <button
          type="button"
          className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
          onClick={() => {
            const item = document.getElementById(drawerLineAnchor(first.variantId));
            item?.scrollIntoView({ block: "center" });
            // The stepper comes after the title in the line, so a selector list would find the title first.
            const target =
              item?.querySelector<HTMLElement>('[role="group"] button') ??
              item?.querySelector<HTMLElement>(
                `[data-cart-undo-line="${CSS.escape(first.variantId)}"]`,
              );
            target?.focus({ preventScroll: true });
          }}
        >
          {t("cart.checkout.firstLine")}
        </button>
      )}
    </p>
  );
}

/** Pure cart presentation. Every displayed amount is a field from the latest server cart. */
export function CartDrawerView({
  state,
  open,
  opener,
  onClose,
  t,
  locale,
  exponent,
  imageHosts,
  onRetry,
  onRemove,
  onAcknowledge,
  onSetQuantity,
  registerLine,
  onViewCart,
  onCheckout,
  leaving = false,
  undoNotices = null,
}: CartDrawerViewProps) {
  const cart = state.cart;
  const loading = cart === null && state.status === "loading";
  const block = cart === null ? "empty" : checkoutBlock(cart);
  const money = (value: Parameters<typeof formatMoney>[0]) => formatMoney(value, exponent, locale);
  return (
    <Drawer
      open={open}
      opener={opener}
      onClose={onClose}
      title={
        <>
          {t("cart.title")}
          {/* It must be in the dialog's name when showModal runs, before a live update can be heard. */}
          {loading ? <VisuallyHidden> {t("cart.loading")}</VisuallyHidden> : null}
          {cart === null ? null : (
            <span className="ms-2 text-sm text-muted-foreground">
              {" "}
              {t.plural("cart.count", cart.itemCount)}
            </span>
          )}
        </>
      }
      closeLabel={t("cart.drawer.close")}
      footer={
        cart !== null && cart.lines.length > 0 ? (
          <div className="flex flex-col gap-3">
            <FreeShippingProgress
              freeShipping={cart.freeShipping}
              subtotal={cart.subtotal}
              t={t}
              locale={locale}
              exponent={exponent}
            />
            <dl className="flex justify-between gap-3 tabular-nums">
              <dt>{t("cart.summary.subtotal")}</dt>
              <dd>{money(cart.subtotal)}</dd>
            </dl>
            {/* The code and the details are on the cart page, which the "View cart" link below opens. */}
            {cartDiscountRow(t, cart, money) === null ? null : (
              <dl className="flex justify-between gap-3 text-sm tabular-nums">
                <dt>{t("cart.discount.savings")}</dt>
                <dd>{money(cart.discountTotal)}</dd>
              </dl>
            )}
            <Link
              href={localizedHref(locale, "/cart")}
              className={`${secondaryLinkButton} w-full`}
              aria-busy={leaving}
              aria-disabled={leaving || undefined}
              onClick={onViewCart}
            >
              {leaving ? t("cart.checkout.saving") : t("cart.drawer.viewCart")}
            </Link>
            {block === null ? (
              <Link
                href={localizedHref(locale, "/checkout")}
                className={`${linkButton} w-full`}
                aria-busy={leaving}
                aria-disabled={leaving || undefined}
                onClick={onCheckout}
              >
                {leaving ? t("cart.checkout.saving") : t("cart.checkout")}
              </Link>
            ) : (
              <>
                {/* Unavailable, not disabled (colour review C1): it stays focusable with its reason, and does nothing. */}
                <Button unavailable aria-describedby="drawer-checkout-reason">
                  {t("cart.checkout")}
                </Button>
                {block === "quantity" ? (
                  <DrawerQuantityBlockReason lines={quantityProblemLines(cart)} t={t} />
                ) : (
                  <p id="drawer-checkout-reason" className="text-sm text-danger">
                    {t("cart.checkout.blocked")}
                  </p>
                )}
              </>
            )}
          </div>
        ) : undefined
      }
    >
      <div
        data-cart-drawer-status=""
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-sm text-muted-foreground"
      >
        {cart !== null && state.announcement !== null
          ? t(announcements[state.announcement], {
              count: cart.itemCount,
              total: money(cart.total),
            })
          : ""}
      </div>
      {undoNotices}
      {state.failure === null ? null : (
        <Alert variant="danger">
          <p>{failureText(t, state.failure)}</p>
          {cart === null ? <Button onClick={onRetry}>{t("cart.retry")}</Button> : null}
        </Alert>
      )}
      {loading ? (
        <div className="flex flex-col gap-4 py-4" aria-busy="true">
          {[0, 1].map((index) => (
            <CartLineSkeleton key={index} />
          ))}
        </div>
      ) : null}
      {cart !== null && cart.lines.length === 0 ? (
        <EmptyState
          headingAs="h3"
          illustration={<EmptyCartIllustration />}
          title={t("cart.empty.title")}
          description={t("cart.empty.description")}
          action={
            <Link href={localizedHref(locale, "/catalog")} className={linkButton} onClick={onClose}>
              {t("cart.empty.action")}
            </Link>
          }
        />
      ) : null}
      {cart !== null && cart.lines.length > 0 ? (
        <ul aria-label={t("cart.lines.label")} className="flex flex-col gap-6 py-4">
          {cart.lines.map((line) => {
            const flags = lineFlags(line);
            const removing = state.removing.includes(line.variantId);
            return (
              <li
                key={line.variantId}
                id={drawerLineAnchor(line.variantId)}
                className="fk-cart-line-enter flex flex-col gap-3 border-b border-border pb-4"
                aria-busy={isLineBusy(state, line.variantId) || removing}
              >
                <div className="flex items-start gap-3">
                  <div className="w-20 shrink-0">
                    <StoreImage
                      src={allowedImageUrl(line.image?.url, imageHosts)}
                      alt={line.image?.alt ?? line.title}
                      width={96}
                      height={96}
                      sizes="80px"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className={textStyles.itemTitle}>
                      <Link
                        data-cart-undo-line={line.variantId}
                        href={localizedHref(locale, `/p/${encodeURIComponent(line.productSlug)}`)}
                        className={`inline-flex min-h-6 items-center font-semibold hover:underline ${focusRing}`}
                        onClick={onClose}
                      >
                        {line.title}
                      </Link>
                    </h3>
                    {line.variantTitle === null ? null : (
                      <p className="text-sm">{line.variantTitle}</p>
                    )}
                    {line.optionValues.map((choice) => (
                      <p key={choice.option} className="text-sm text-muted-foreground">
                        {t("cart.line.option", { option: choice.option, value: choice.value })}
                      </p>
                    ))}
                    {line.unitPrice === null ? null : (
                      <p className="text-sm tabular-nums">
                        {t("cart.line.unitPrice")} {money(line.unitPrice)}
                      </p>
                    )}
                  </div>
                </div>
                <CartLineNotices
                  line={line}
                  flags={flags}
                  currency={cart.subtotal.currency}
                  t={t}
                  locale={locale}
                  exponent={exponent}
                  priceChangeAction={
                    flags.priceChanged === null ? null : (
                      <Button
                        variant="secondary"
                        onClick={onAcknowledge}
                        disabled={isCartBusy(state)}
                      >
                        {t("cart.banner.ok")}
                      </Button>
                    )
                  }
                />
                <div className="flex flex-wrap items-start justify-between gap-2">
                  {flags.canEditQuantity ? (
                    <CartDrawerQuantity
                      line={line}
                      disabled={isCartBusy(state) || removing}
                      t={t}
                      onSetQuantity={onSetQuantity}
                      registerLine={registerLine}
                    />
                  ) : (
                    <p>{t("cart.line.quantityFixed", { count: line.quantity })}</p>
                  )}
                  <Button
                    variant="secondary"
                    disabled={isLineBusy(state, line.variantId) || removing}
                    aria-label={t("cart.line.remove", { title: line.title })}
                    onClick={() => onRemove(line.variantId)}
                  >
                    {t("cart.line.removeText")}
                  </Button>
                </div>
                {line.lineTotal === null ? null : (
                  <p className="text-end tabular-nums">
                    {t("cart.line.total")}{" "}
                    <span className="font-semibold">{money(line.lineTotal)}</span>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </Drawer>
  );
}
