import {
  ActionButton,
  Alert,
  OptionPicker,
  QuantityInput,
  type Locale,
  type Translator,
} from "@fluxkit/ui";
import Link from "next/link";
import type { FormEvent, ReactNode, Ref } from "react";
import { MIN_LINE_QUANTITY, type QuantityNote } from "../lib/add-to-cart";
import { localizedHref } from "../lib/locale-path";
import {
  chosenValue,
  hasOptionPicker,
  isValueAvailable,
  isValueSoldOut,
  selectValue,
  type Selection,
} from "../lib/variant-matcher";
import type { ProductDetail } from "@fluxkit/api-client";
import { focusRing } from "./styles";

export type AddStatus =
  | { state: "idle" }
  | { state: "pending" }
  | { state: "added" }
  | { state: "failed"; messageKey: string; values?: Readonly<Record<string, number>> };

export const LIMIT_NOTE_ID = "product-quantity-limit";
/** The quiet "at most N per order" hint of a variant with its own order limit; the quantity field names it. */
export const ORDER_LIMIT_HINT_ID = "product-quantity-order-limit";
/** "Only N available" at the stock bound (owner's Q3); the quantity field names it. */
export const STOCK_HINT_ID = "product-quantity-stock";

interface Props {
  product: Pick<ProductDetail, "id" | "title" | "options" | "variants" | "price" | "availability">;
  t: Translator;
  locale: Locale;
  chosen: string;
  selection: Selection;
  optionGuide: { href: string; label: string } | null;
  otherOnSale: boolean;
  shownQuantity: number;
  room: number;
  pending: boolean;
  atLimit: boolean;
  purchasable: boolean;
  ready: boolean;
  soldOut: boolean;
  inCart: number;
  /** What the quantity field needs to say (`quantityNote`), `null` for nothing. */
  hint: QuantityNote | null;
  /** The variant's own order limit (ADR 0072), `null` without one: the hint under the stepper shows it. */
  orderLimit: number | null;
  status: AddStatus;
  formRef: Ref<HTMLFormElement>;
  addButtonRef: Ref<HTMLButtonElement>;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onSelection: (selection: Selection) => void;
  onQuantity: (quantity: number) => void;
}

/** Presentational form; its parent owns submission, draft quantity and drawer focus-return targets. */
export function ProductPurchaseForm({
  product,
  t,
  locale,
  chosen,
  selection,
  optionGuide,
  otherOnSale,
  shownQuantity,
  room,
  pending,
  atLimit,
  purchasable,
  ready,
  soldOut,
  inCart,
  hint,
  orderLimit,
  status,
  formRef,
  addButtonRef,
  onSubmit,
  onSelection,
  onQuantity,
}: Props) {
  const showOrderLimit =
    orderLimit !== null && hint?.kind !== "atLimit" && hint?.kind !== "overLimit";
  return (
    <form
      ref={formRef}
      method="post"
      onSubmit={(event) => {
        if (!purchasable || !ready || pending) {
          event.preventDefault();
          return;
        }
        onSubmit(event);
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {/* The chosen values in words (UX round 2, batch 3A item 7): the page starts from the first sellable variant, and a
                checked radio alone was easy to miss. API names only, in option order; no plural, so one message fits every count. */}
      {hasOptionPicker(product) && chosen !== "" ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p id="product-chosen" className="text-sm text-foreground">
            {t("productChoice.selected", { values: chosen })}
          </p>
          {optionGuide === null ? null : (
            <Link
              href={optionGuide.href}
              className={`inline-flex min-h-6 items-center text-sm text-foreground underline underline-offset-4 ${focusRing}`}
            >
              {optionGuide.label}
            </Link>
          )}
        </div>
      ) : null}
      {hasOptionPicker(product)
        ? product.options.map((option) => (
            <OptionPicker
              key={option.id}
              name={`${product.id}-${option.code}`}
              legend={option.name}
              values={option.values.map((value) => ({
                value: value.code,
                label: value.name,
                disabled: !isValueAvailable(product, selection, option.code, value.code),
                soldOut: isValueSoldOut(product, selection, option.code, value.code),
              }))}
              soldOutLabel={t("product.soldOut")}
              selected={chosenValue(selection, option.code) ?? null}
              onChange={(valueCode) => {
                const next = selectValue(product, selection, option.code, valueCode);
                onSelection(next);
              }}
            />
          ))
        : null}
      {otherOnSale && hasOptionPicker(product) ? (
        <p className="text-sm text-muted-foreground">{t("product.soldOut.hint")}</p>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <QuantityInput
            id="product-quantity"
            label={t("product.quantity.label")}
            decreaseLabel={t("product.quantity.decrease")}
            increaseLabel={t("product.quantity.increase")}
            min={MIN_LINE_QUANTITY}
            max={Math.max(MIN_LINE_QUANTITY, room)}
            value={shownQuantity}
            onChange={onQuantity}
            disabled={pending || atLimit || soldOut}
            describedBy={describedBy(showOrderLimit, hint)}
          />
          {/* Full width and 48 px on phones (review N8). While adding it stays enabled for the focus (`aria-disabled`,
                    review A1): a disabled button drops the keyboard focus to the page body; `submit` ignores a repeat. */}
          <ActionButton
            state={pending ? "loading" : status.state === "added" ? "done" : "idle"}
            idleLabel={soldOut ? t("availability.out_of_stock") : t("product.addToCart")}
            loadingLabel={t("product.adding")}
            doneLabel={t("product.card.added")}
            ref={addButtonRef}
            type="submit"
            disabled={!ready}
            // Colour review C1: sold out or nothing more fits is "unavailable" (dashed, full opacity); only busy fades.
            unavailable={!purchasable && status.state !== "added"}
            aria-disabled={!purchasable || !ready || pending}
            data-ready={ready ? undefined : "false"}
            className="min-h-12 w-full aria-busy:opacity-50 aria-busy:hover:bg-primary sm:min-h-11 sm:w-auto lg:min-h-12 lg:flex-1"
            aria-describedby={
              atLimit ? `product-availability ${LIMIT_NOTE_ID}` : "product-availability"
            }
          />
        </div>
        {showOrderLimit ? (
          <p id={ORDER_LIMIT_HINT_ID} className="text-sm text-muted-foreground">
            {t("product.quantity.orderLimit", { count: orderLimit })}
          </p>
        ) : null}
        <noscript>
          <p className="text-sm text-muted-foreground">{t("productReady.noScript")}</p>
        </noscript>
        {/* Always mounted and polite (review Q14): a note that appears after an add, or as the field reaches the stock, is read. */}
        {/* Not `hidden` while empty (a region outside the accessibility tree may not be read when it fills): the margin only
            cancels the column gap. */}
        <div aria-live="polite" aria-atomic="true" className="empty:-mt-2">
          {hint === null ? null : <QuantityNoteText note={hint} t={t} locale={locale} />}
        </div>
        {hint === null && inCart > 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("product.quantity.inCart", { count: inCart })}
          </p>
        ) : null}
        <div role="status" className="flex flex-col gap-2">
          {status.state === "pending" ? <p>{t("product.adding")}</p> : null}
          {status.state === "added" ? <p>{t("product.added")}</p> : null}
        </div>
        {status.state === "failed" ? (
          <Alert variant="danger">{t(status.messageKey, status.values)}</Alert>
        ) : null}
      </div>
    </form>
  );
}

function describedBy(showOrderLimit: boolean, note: QuantityNote | null): string | undefined {
  const ids = [
    showOrderLimit ? ORDER_LIMIT_HINT_ID : null,
    note?.kind === "stockOnly" ? STOCK_HINT_ID : null,
    // The over-limit note replaces the hint and names the limit; the field is still enabled there, so it points to it.
    note?.kind === "overLimit" ? LIMIT_NOTE_ID : null,
  ].filter((id) => id !== null);
  return ids.length === 0 ? undefined : ids.join(" ");
}

function CartLink({ t, locale }: { t: Translator; locale: Locale }) {
  return (
    <Link
      href={localizedHref(locale, "/cart")}
      className={`inline-flex min-h-6 items-center underline underline-offset-4 ${focusRing}`}
    >
      {t("product.viewCart")}
    </Link>
  );
}

/** One note's words; every "nothing more fits" note carries `LIMIT_NOTE_ID`, which the add button names. */
function QuantityNoteText({
  note,
  t,
  locale,
}: {
  note: QuantityNote;
  t: Translator;
  locale: Locale;
}): ReactNode {
  switch (note.kind) {
    case "stockOnly":
      return (
        <p id={STOCK_HINT_ID} className="text-sm text-muted-foreground">
          {note.inCart === 0
            ? t("product.quantity.stockOnly", { count: note.available })
            : t("product.quantity.stockOnlyInCart", { count: note.available, inCart: note.inCart })}
        </p>
      );
    case "cartShort":
      return (
        <p id={LIMIT_NOTE_ID} className="flex flex-wrap gap-x-2 text-sm text-foreground">
          <span>
            {/* No count, or 0 (a default location without stock): "more than the shop has", never "only 0". */}
            {note.available === null || note.available === 0
              ? t("product.quantity.stockShort", { count: note.inCart })
              : t.plural("product.quantity.stockLimit", note.available, { inCart: note.inCart })}
          </span>
          <CartLink t={t} locale={locale} />
        </p>
      );
    case "overLimit":
      // The shop lowered the limit after the add: only lowering the line in the cart helps.
      return (
        <p id={LIMIT_NOTE_ID} className="flex flex-wrap gap-x-2 text-sm text-foreground">
          <span>{t("cart.limit.exceeded", { count: note.limit })}</span>
          <CartLink t={t} locale={locale} />
        </p>
      );
    case "stockAll":
      return (
        <p id={LIMIT_NOTE_ID} className="flex flex-wrap gap-x-2 text-sm text-foreground">
          <span>{t("product.quantity.stockAll", { count: note.inCart })}</span>
          <CartLink t={t} locale={locale} />
        </p>
      );
    case "stockNone":
      return (
        <p id={LIMIT_NOTE_ID} className="text-sm text-foreground">
          {t("product.quantity.stockNone")}
        </p>
      );
    case "atLimit":
      return (
        <p id={LIMIT_NOTE_ID} className="text-sm text-foreground">
          {t("product.quantity.atLimit", { count: note.inCart, max: note.limit, room: 0 })}
        </p>
      );
  }
}
