import { DISCOUNT_CODE_RAW_MAX_LENGTH } from "@fluxkit/core";
import { z } from "zod";

/*
 * Request shapes of the coupon store routes (`docs/api/cart.md`, "Coupon routes"). Structure only: whether the code is a
 * coupon code is `normalizeCouponCode`'s decision, and whether it exists or applies is the host's generic answer.
 */

/** The optional `locale` query, exactly as the cart routes take it (the host checks it is a configured locale). */
export const couponQuerySchema = z.strictObject({
  locale: z.string().min(1).max(16).optional(),
});

/** `PUT /store/cart/coupon`: `{code}` as typed (ASCII spaces and lower case allowed; normalized after parsing). */
export const applyCouponBodySchema = z.strictObject({
  code: z.string().min(1).max(DISCOUNT_CODE_RAW_MAX_LENGTH),
});

/** `DELETE /store/cart/coupon` takes no body: none, or an empty object from the JSON parser. */
export const removeCouponBodySchema = z.union([z.undefined(), z.strictObject({})]);
