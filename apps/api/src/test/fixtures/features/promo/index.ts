import {
  Body,
  Controller,
  Delete,
  Inject,
  Injectable,
  Module,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import {
  CART_EXTENSION_PORT,
  PriceAdjuster,
  type CartExtensionCart,
  type CartExtensionPort,
  type DiscountUsageLimits,
  type PriceAdjusterContext,
  type PriceAdjusterPort,
  type PriceAdjusterRequest,
  type PriceAdjusterResult,
} from "@fluxkit/api-kit";
import type { DiscountCandidate } from "@fluxkit/core";

/*
 * TEST FIXTURE ONLY (discounts plan 13, PR 2): a synthetic price adjuster so core specs can drive discounted pricing,
 * placement and replay without the coupons feature (which may be deleted). Never in a production code path: it lives
 * under `src/test/`, which the build excludes, and is loaded only by specs that enable "promo" with FIXTURE_FEATURES_DIR.
 * Its definitions are in memory, set by the spec; it has no tables.
 */

export const PROMO_SOURCE = "promo";

export interface FixturePromoDefinition {
  readonly definitionId: string;
  readonly revision: number;
  readonly benefit: DiscountCandidate["benefit"];
  readonly scope?: DiscountCandidate["scope"];
  readonly allowSaleItems?: boolean;
  readonly minimums?: DiscountCandidate["minimums"];
  readonly limits?: DiscountUsageLimits;
  /** Half-open `[startsAt, endsAt)`, checked against the host clock read after the lock. */
  readonly startsAt?: Date;
  readonly endsAt?: Date;
}

/** One evaluation as the fixture saw it, for assertions on purpose, clock and lock order. */
export interface FixturePromoCall {
  readonly purpose: PriceAdjusterContext["purpose"];
  readonly code: string;
  readonly customerId: string | null;
  readonly now: Date;
}

const definitions = new Map<string, FixturePromoDefinition>();
const calls: FixturePromoCall[] = [];

/** The spec's handle on the fixture's in-memory state (one module instance per test file). */
export const fixturePromo = {
  define(code: string, definition: FixturePromoDefinition): void {
    definitions.set(code, definition);
  },
  remove(code: string): void {
    definitions.delete(code);
  },
  reset(): void {
    definitions.clear();
    calls.length = 0;
  },
  calls(): readonly FixturePromoCall[] {
    return [...calls];
  },
};

/** The advisory lock key text the fixture locks at placement, standing in for a coupon's parent row lock. */
export function fixturePromoLockKey(code: string): string {
  return `fixture-promo:${code}`;
}

@Injectable()
@PriceAdjuster({ id: "promo_fixture", source: PROMO_SOURCE, step: "discount", order: 0 })
export class FixturePromoAdjuster implements PriceAdjusterPort {
  async evaluate(
    request: PriceAdjusterRequest,
    context: PriceAdjusterContext,
  ): Promise<PriceAdjusterResult> {
    if (context.purpose === "placement") {
      // A transaction-scoped lock through the host's read port: held until the placement transaction ends.
      await context.read
        .query`select pg_advisory_xact_lock(hashtext(${fixturePromoLockKey(request.code)}))`;
    }
    // The clock only after the lock (plan 6.1 step 4).
    const now = context.now();
    calls.push({
      purpose: context.purpose,
      code: request.code,
      customerId: request.customerId,
      now,
    });
    const definition = definitions.get(request.code);
    if (
      definition === undefined ||
      (definition.startsAt !== undefined && now < definition.startsAt) ||
      (definition.endsAt !== undefined && now >= definition.endsAt)
    ) {
      return { kind: "unavailable" };
    }
    return {
      kind: "candidate",
      candidate: {
        source: PROMO_SOURCE,
        definitionId: definition.definitionId,
        revision: definition.revision,
        code: request.code,
        benefit: definition.benefit,
        scope: definition.scope ?? { type: "order" },
        allowSaleItems: definition.allowSaleItems ?? false,
        ...(definition.minimums === undefined ? {} : { minimums: definition.minimums }),
      },
      limits: definition.limits ?? { totalUses: null, usesPerCustomer: null },
    };
  }
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The fixture's store routes, standing in for a feature's coupon controller: they only pass the call through to the
 * host's `CART_EXTENSION_PORT`. `source` lets a spec act as another feature (a source with no adjuster, or removing the
 * selection of another source). Under `/store/cart`, so the host's CSRF guard and cart `no-store` apply as to a real one.
 */
@Controller("store/cart/promo")
export class FixturePromoCartController {
  constructor(@Inject(CART_EXTENSION_PORT) private readonly cart: CartExtensionPort) {}

  @Put()
  apply(
    @Req() request: unknown,
    @Res({ passthrough: true }) response: unknown,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<CartExtensionCart> {
    const fields =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    return this.cart.applyDiscount(
      { request, response, locale: textOf(query.locale) },
      { source: textOf(fields.source) ?? PROMO_SOURCE, code: textOf(fields.code) ?? "" },
    );
  }

  @Delete()
  remove(
    @Req() request: unknown,
    @Res({ passthrough: true }) response: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<CartExtensionCart> {
    return this.cart.removeDiscount(
      { request, response, locale: textOf(query.locale) },
      textOf(query.source) ?? PROMO_SOURCE,
    );
  }
}

@Module({ providers: [FixturePromoAdjuster], controllers: [FixturePromoCartController] })
class PromoFixtureModule {}

export const featureModule = PromoFixtureModule;
