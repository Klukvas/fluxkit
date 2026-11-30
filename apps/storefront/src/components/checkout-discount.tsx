import type { Cart, ShippingOption } from "@fluxkit/api-client";
import type { Translator } from "@fluxkit/ui";
import {
  checkoutDiscountRows,
  checkoutDiscountTotalNote,
  discountStatusNote,
  optionShippingDiscountDetail,
} from "../lib/discount-lines";
import type { MoneyText } from "../lib/money";
import { DiscountDetailView, DiscountNoteView, DiscountRowView } from "./discount-rows";

interface CheckoutDiscountProps {
  cart: Pick<Cart, "discount" | "discountTotal">;
  /** The chosen orderable option while the shop has delivery, else `null` (no delivery, or none chosen yet). */
  shown: Pick<
    ShippingOption,
    "discountAmount" | "payablePrice" | "discountTotal" | "discountStatus"
  > | null;
  money: MoneyText;
  t: Translator;
}

/**
 * The checkout summary's discount rows, between the delivery row and the total (discounts plan 11): the cart's merchandise
 * discount labelled with the code, the chosen option's delivery saving, and what the delivery costs after it as detail.
 * Nothing without a code, so a code-free summary keeps exactly its markup.
 */
export function CheckoutDiscountRows({ cart, shown, money, t }: CheckoutDiscountProps) {
  if (cart.discount === null) return null;
  return (
    <>
      {checkoutDiscountRows(t, cart, shown, money).map((row) => (
        <DiscountRowView key={row.id} row={row} />
      ))}
      {shown === null || shown.discountStatus === "invalid" ? null : (
        <DiscountDetailView detail={optionShippingDiscountDetail(t, shown, money)} />
      )}
    </>
  );
}

/** Under the total: every discount inside it (the server's signed `discountTotal`) and the code's status note. */
export function CheckoutDiscountNotes({ cart, shown, money, t }: CheckoutDiscountProps) {
  if (cart.discount === null) return null;
  const total = checkoutDiscountTotalNote(t, cart, shown, money);
  return (
    <>
      {total === null ? null : <p className="text-sm text-muted-foreground">{total}</p>}
      <DiscountNoteView note={discountStatusNote(t, cart, shown)} />
    </>
  );
}
