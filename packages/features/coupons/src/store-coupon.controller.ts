import { Body, Controller, Delete, HttpCode, Inject, Put, Query, Req, Res } from "@nestjs/common";
import {
  CART_EXTENSION_PORT,
  type CartExtensionCart,
  type CartExtensionPort,
} from "@fluxkit/api-kit";
import { COUPONS_SOURCE } from "./candidate.js";
import { normalizeCouponCode } from "./code.js";
import { parseRequest, validationFailed } from "./problems.js";
import { applyCouponBodySchema, couponQuerySchema, removeCouponBodySchema } from "./schemas.js";

/**
 * `PUT` and `DELETE /store/cart/coupon` (discounts plan 9; `docs/api/cart.md`, "Coupon routes"). Mounted under
 * `/store/cart/` so the host's store CSRF guard, the cart `no-store` middleware and the named `couponApply` /
 * `couponRemove` windows apply. The routes only validate the request and call the host's `CART_EXTENSION_PORT`: the
 * host resolves the shopper, locks and reprices the cart, answers `404` without a live cart and the generic
 * `409 discount_unavailable` for any code it cannot apply. The code is never in the URL, a log or an error.
 */
@Controller("store/cart/coupon")
export class StoreCouponController {
  constructor(@Inject(CART_EXTENSION_PORT) private readonly cart: CartExtensionPort) {}

  @Put()
  @HttpCode(200)
  apply(
    @Req() request: unknown,
    @Res({ passthrough: true }) response: unknown,
    @Body() body: unknown,
    @Query() query: unknown,
  ): Promise<CartExtensionCart> {
    const { locale } = parseRequest(couponQuerySchema, query);
    const code = normalizeCouponCode(parseRequest(applyCouponBodySchema, body).code);
    if (code === null) {
      throw validationFailed([
        {
          path: "code",
          code: "invalid_format",
          message: "3 to 32 letters A to Z, digits, `-` and `_`, starting with a letter or digit.",
        },
      ]);
    }
    return this.cart.applyDiscount({ request, response, locale }, { source: COUPONS_SOURCE, code });
  }

  @Delete()
  @HttpCode(200)
  remove(
    @Req() request: unknown,
    @Res({ passthrough: true }) response: unknown,
    @Body() body: unknown,
    @Query() query: unknown,
  ): Promise<CartExtensionCart> {
    const { locale } = parseRequest(couponQuerySchema, query);
    parseRequest(removeCouponBodySchema, body);
    return this.cart.removeDiscount({ request, response, locale }, COUPONS_SOURCE);
  }
}
