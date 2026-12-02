import { Body, Delete, Get, HttpCode, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { AdminController } from "@fluxkit/api-kit";
import { AdminCouponsService } from "./admin-coupons.service.js";
import type { AdminCoupon, AdminCouponReport, AdminCouponUse, Paged } from "./admin-responses.js";
import {
  codeSuggestionBodySchema,
  couponIdSchema,
  couponReportQuerySchema,
  couponUsesQuerySchema,
  createCouponSchema,
  listCouponsQuerySchema,
  updateCouponSchema,
} from "./admin-schemas.js";
import { CouponHistoryService } from "./coupon-history.service.js";
import { parseRequest } from "./problems.js";

/** The part of the HTTP response a handler touches (Express's response, without depending on its types). */
interface HeaderSink {
  setHeader(name: string, value: string): unknown;
}

function couponId(id: string): string {
  return parseRequest(couponIdSchema, id, "id").toLowerCase();
}

/**
 * `/admin/coupons` (discounts plan 9, `docs/api/features-coupons.md`). Permissions (owner answer 3A): `orders.read` for
 * every GET (campaigns and their orders), `discounts.manage` for every POST, PATCH and DELETE. The API guards every route
 * under `/admin` (default deny, CSRF header on writes, `Cache-Control: no-store`). Thin HTTP layer: validate, call the
 * service, shape the status. `report` is declared before `:id` so it is never read as an id.
 */
@AdminController("coupons", { read: "orders.read", write: "discounts.manage" })
export class AdminCouponsController {
  constructor(
    private readonly coupons: AdminCouponsService,
    private readonly history: CouponHistoryService,
  ) {}

  @Get()
  list(@Query() query: unknown): Promise<Paged<AdminCoupon>> {
    return this.coupons.list(parseRequest(listCouponsQuerySchema, query));
  }

  @Get("report")
  report(@Query() query: unknown): Promise<AdminCouponReport> {
    return this.history.report(parseRequest(couponReportQuerySchema, query));
  }

  @Post("code-suggestions")
  @HttpCode(200)
  suggest(@Body() body: unknown): Promise<{ code: string }> {
    // No body at all, or `{}`.
    parseRequest(codeSuggestionBodySchema, body ?? {});
    return this.coupons.suggestCode();
  }

  @Get(":id")
  get(@Param("id") id: string): Promise<AdminCoupon> {
    return this.coupons.get(couponId(id));
  }

  @Get(":id/uses")
  uses(@Param("id") id: string, @Query() query: unknown): Promise<Paged<AdminCouponUse>> {
    const checkedId = couponId(id);
    return this.history.uses(checkedId, parseRequest(couponUsesQuerySchema, query));
  }

  @Post()
  @HttpCode(201)
  async create(
    @Body() body: unknown,
    @Res({ passthrough: true }) response: HeaderSink,
  ): Promise<AdminCoupon> {
    const created = await this.coupons.create(parseRequest(createCouponSchema, body));
    response.setHeader("Location", `/admin/coupons/${created.id}`);
    return created;
  }

  @Patch(":id")
  update(@Param("id") id: string, @Body() body: unknown): Promise<AdminCoupon> {
    const checkedId = couponId(id);
    return this.coupons.update(checkedId, parseRequest(updateCouponSchema, body));
  }

  @Delete(":id")
  @HttpCode(204)
  delete(@Param("id") id: string): Promise<void> {
    return this.coupons.delete(couponId(id));
  }
}
