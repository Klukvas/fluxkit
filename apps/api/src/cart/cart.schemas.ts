import { MAX_AMOUNT, MAX_CART_LINES, MAX_LINE_QUANTITY } from "@fluxkit/core";
import { z } from "zod";
import { uuidSchema } from "../common/openapi-formats.js";

// Store cart API shapes (docs/api/cart.md, ADR 0015). Request schemas check structure only: whether a quantity is
// acceptable is decided by the core cart rules (`addLine`, `setLineQuantity`), so the rule and its error code exist once.

const localeQuery = z
  .string()
  .min(1)
  .max(16)
  .optional()
  .meta({ description: "One of the configured locales. Missing means the default locale." });

export const cartQuerySchema = z.strictObject({ locale: localeQuery });

/**
 * The quantity is documented as an integer from 1 to 999 but accepted as any JSON value: a string, a fraction, 0 or a
 * negative number all reach the core rule, which answers `invalid_quantity` (400) for every one of them.
 */
const quantityField = z.unknown().meta({
  type: "integer",
  minimum: 1,
  maximum: MAX_LINE_QUANTITY,
  description: `Whole number from 1 to ${String(MAX_LINE_QUANTITY)}.`,
});

export const addCartItemSchema = z.strictObject({
  variantId: z.guid().meta({ description: "The variant to buy (never the product)." }),
  quantity: quantityField,
});

export const setCartItemQuantitySchema = z.strictObject({ quantity: quantityField });

export type CartQuery = z.output<typeof cartQuerySchema>;
export type AddCartItemBody = z.output<typeof addCartItemSchema>;
export type SetCartItemQuantityBody = z.output<typeof setCartItemQuantitySchema>;

/** Money is a JSON integer in minor units (0 to MAX_AMOUNT, so it is exact in every JSON parser). */
const amountSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_AMOUNT)
  .meta({ description: "Minor units of the shop currency (for example kopiykas)." });

const moneySchema = z.object({ amount: amountSchema, currency: z.string() });

/** A discount total: zero or negative, as the order's `discountTotal`. */
const discountTotalSchema = z.object({
  amount: z.number().int().min(-MAX_AMOUNT).max(0),
  currency: z.string(),
});

const availabilitySchema = z.enum(["in_stock", "low_stock", "out_of_stock"]);

export const cartLineNoticeSchema = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("price_changed"),
    previousAmount: moneySchema.meta({
      description:
        "The unit price the shopper last saw (`POST /store/cart/acknowledge` accepts the current one).",
    }),
  }),
  z.object({ code: z.literal("unavailable") }),
  z.object({
    code: z.literal("line_total_out_of_range").meta({
      description:
        "The price rose so that this quantity no longer fits the money limit. The line is unavailable (no price or total, left out of the subtotal); lower the quantity or remove it.",
    }),
  }),
  z.object({ code: z.literal("out_of_stock") }),
]);

export const cartLineSchema = z.object({
  variantId: uuidSchema,
  productSlug: z.string(),
  sku: z.string(),
  title: z.string(),
  variantTitle: z.string().nullable(),
  optionValues: z.array(z.object({ option: z.string(), value: z.string() })),
  image: z.object({ url: z.string(), alt: z.string().nullable() }).nullable(),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  unitPrice: moneySchema.nullable().meta({ description: "`null` on an unavailable line." }),
  compareAtAmount: amountSchema.nullable().meta({
    description: "Regular price per unit in the unit price currency, when the variant is on sale.",
  }),
  lineTotal: moneySchema.nullable().meta({ description: "`null` on an unavailable line." }),
  availability: availabilitySchema.meta({
    description: "`out_of_stock` on an unavailable line. Never a quantity.",
  }),
  insufficientStock: z.boolean().meta({
    description:
      "True when the checkout, run now, would refuse this quantity with `insufficient_stock` (the stock the checkout reserves from: the default location). Always false for untracked and backorder variants and on an unavailable line. A hint computed on every read: nothing is reserved, and the checkout decides.",
  }),
  maxQuantity: z.number().int().min(0).nullable().meta({
    description:
      "How many units can be ordered now (the default location's `on_hand - reserved`, at least 0, never above the variant's `maxOrderQuantity`), given whenever `insufficientStock` is true, whatever the count; null exactly when `insufficientStock` is false.",
  }),
  notices: z.array(cartLineNoticeSchema),
  discountAmount: moneySchema.nullable().meta({
    description:
      "This line's share of the merchandise discount (positive savings; zero without one). The line itself stays gross (`lineTotal`). `null` on an unavailable line.",
  }),
  paidLineTotal: moneySchema.nullable().meta({
    description:
      "`lineTotal` minus `discountAmount`: informational, never added up again (the cart `total` already holds the discount). `null` on an unavailable line.",
  }),
  maxOrderQuantity: z.number().int().min(1).max(MAX_LINE_QUANTITY).nullable().meta({
    description:
      "The variant's own limit of units per order (ADR 0072), public shop policy; `null` when it has none (the line limit of 999 still applies). The line is over the limit exactly when `quantity` is greater: the checkout then refuses it (`quantity_limit`) until the shopper lowers it.",
  }),
});

/**
 * `quantity_capped`, `lines_dropped` and `discount_selection_changed` come from the merge at sign-in; they are reported
 * once, in `cartNotices`.
 */
export const cartNoticeSchema = z.object({
  code: z.enum(["quantity_capped", "lines_dropped", "discount_selection_changed"]),
});

export const CART_DISCOUNT_STATUSES = [
  "applied",
  "pending_shipping",
  "no_benefit",
  "invalid",
] as const;

export const cartDiscountSchema = z
  .object({
    source: z.string().meta({ description: "The feature that owns the code." }),
    code: z.string().meta({ description: "The selected code, normalized (ASCII upper case)." }),
    status: z.enum(CART_DISCOUNT_STATUSES).meta({
      description:
        "`applied`: savings are in the cart (or, for free shipping, in the options). `pending_shipping`: a free-shipping code waits for a shipping method (see the options). `no_benefit`: valid, but nothing to save on this cart (digital only, no method offered). `invalid`: not usable now (savings zero); remove or replace it.",
    }),
  })
  .nullable()
  .meta({
    description:
      "The one selected discount code; `null` without one, and when the feature that owns it is off.",
  });

export const cartSchema = z.object({
  lines: z.array(cartLineSchema).max(MAX_CART_LINES),
  subtotal: moneySchema.meta({
    description: "Sum of the line totals of the available lines (unavailable lines are left out).",
  }),
  total: moneySchema.meta({
    description:
      "`subtotal` plus `discountTotal`, before shipping (the cart holds no shipping choice; the options give the final payable total). Equal to `subtotal` without a discount.",
  }),
  itemCount: z.number().int().min(0),
  purchasable: z.boolean().meta({
    description: "At least one line and no unavailable line.",
  }),
  requiresShipping: z.boolean().meta({
    description:
      "Whether the checkout will ask for a shipping address: at least one AVAILABLE line is a physical product (its product type ships goods). Unavailable lines are not counted, because the checkout refuses them before it asks for an address; an empty cart is `false`. Equal to what `POST /store/checkout` enforces (`400 shipping_address_required`) once the cart is purchasable.",
  }),
  freeShipping: z.object({ threshold: moneySchema, remaining: moneySchema }).nullable().meta({
    description:
      "Lowest offered valid free-over threshold and remaining amount, computed by the server from the cart subtotal (all available lines, including digital goods). Null for an empty cart, a cart that does not require shipping or no qualifying method. A free-over method with amount zero has effective threshold zero. Destination country is ignored; flat-zero methods do not count.",
  }),
  notices: z.array(cartNoticeSchema),
  discount: cartDiscountSchema,
  discountTotal: discountTotalSchema.meta({
    description:
      "Sum of the discounts in the cart (zero or negative, as an order's `discountTotal`): the merchandise discount; a shipping waiver appears in the shipping options only.",
  }),
});

export type CartLineResponse = z.output<typeof cartLineSchema>;
export type CartResponse = z.output<typeof cartSchema>;
export type CartNoticeResponse = z.output<typeof cartNoticeSchema>;
