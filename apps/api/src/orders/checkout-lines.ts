import type { Logger } from "@nestjs/common";
import { buildOrderLine, type OrderLineSnapshot } from "@fluxkit/core";
import type { CartPricingService } from "../cart/cart-pricing.service.js";
import type { LocaleConfig } from "../common/locale.js";
import { checkoutRefused } from "../common/problem.js";

/**
 * The order lines from the same facts the cart showed (the placement and the payment discovery use the same rule); an image
 * that fails the snapshot rule is left out, not fatal.
 */
export function snapshotOrderLines(
  pricing: Pick<CartPricingService, "orderLineFacts">,
  localeConfig: LocaleConfig,
  logger: Pick<Logger, "warn">,
  context: Parameters<CartPricingService["orderLineFacts"]>[0],
): OrderLineSnapshot[] {
  const options = {
    defaultLocale: localeConfig.defaultLocale,
    locales: localeConfig.locales,
  };
  return pricing.orderLineFacts(context).map((facts, index) => {
    let built = buildOrderLine(facts, options);
    if (!built.ok && built.reason === "invalid_image_url") {
      logger.warn(
        `The image of variant ${facts.sku} is not a valid URL; the order line keeps none.`,
      );
      built = buildOrderLine({ ...facts, imageUrl: null }, options);
    }
    if (!built.ok && built.reason === "invalid_product_title") {
      // A product with no title text in ANY locale (texts in removed locales still count, ADR 0025) can not be shown on
      // an order. The shopper can not fix it: the line is refused by position, like an out-of-stock line.
      logger.warn(`The product of variant ${facts.sku} has no title text; its line was refused.`);
      throw checkoutRefused([{ path: `lines.${String(index)}`, code: "product_title_missing" }]);
    }
    if (!built.ok) {
      // Damaged catalog data (a broken SKU, an option without text): loud, never a half order.
      throw new Error(`The snapshot of variant ${facts.sku} was refused: ${built.reason}`);
    }
    return built.line;
  });
}
