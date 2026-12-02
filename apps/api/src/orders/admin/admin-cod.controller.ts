import { Body, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiOperation, ApiParam, ApiQuery } from "@nestjs/swagger";
import { CATALOG_LIMITS } from "@fluxkit/core";
import { type AdminPrincipal } from "../../auth/admin-authenticator.js";
import { AdminController } from "../../auth/admin-controller.decorator.js";
import { CurrentAdmin } from "../../auth/current-admin.js";
import { ApiProblemResponses, ApiZodBody, ApiZodResponse } from "../../common/openapi.js";
import { uuidParam, ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import {
  adminCodAttentionListSchema,
  codClosureSchema,
  codSettlementSchema,
  listCodAttentionQuerySchema,
  resolveCodAttentionSchema,
  COD_ATTENTION_DEFAULT_PAGE_SIZE,
  type AdminCodAttentionList,
  type CodClosureBody,
  type CodSettlementBody,
  type ListCodAttentionQuery,
  type ResolveCodAttentionBody,
} from "./admin-cod.schemas.js";
import { AdminCodService } from "./admin-cod.service.js";
import { adminOrderSchema, type AdminOrderDetail } from "./admin-orders.schemas.js";

const ID_PARAM = { name: "id", format: "uuid", description: "Order id." };

/**
 * The cash-on-delivery actions on one order (ADR 0063 §3, §4, §10), next to the generic order routes: every POST needs
 * `orders.write`. The acting admin is read from the session, never from the request.
 */
@AdminController("orders", { read: "orders.read", write: "orders.write" })
export class AdminCodOrdersController {
  constructor(@Inject(AdminCodService) private readonly cod: AdminCodService) {}

  @Post(":id/cod-settlement")
  @HttpCode(200)
  @ApiOperation({
    summary: "Confirm the carrier's payout of a dispatched cash-on-delivery order",
    description:
      "`fulfilled_unpaid -> fulfilled` (ADR 0063 §4): writes the payout line (carrier and waybill of the order's dispatch shipment), sets `paidAt` and `paymentReference` (the canonical payout reference); `fulfilledAt` and the stock stay as they are. The same request again answers 200 with the order unchanged; a different one is `cod_payout_conflict`. A gross below the total is `amount_mismatch` and is recorded as the attention item `partial_payout`; a payout for a closed order is `cod_order_closed` and is recorded as `payout_after_closure`.",
  })
  @ApiParam(ID_PARAM)
  @ApiZodBody(codSettlementSchema)
  @ApiZodResponse(200, adminOrderSchema, "The settled order.")
  @ApiProblemResponses(400, 404, 409)
  settle(
    @Param("id", uuidParam("id")) id: string,
    @Body(new ZodValidationPipe(codSettlementSchema)) body: CodSettlementBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminOrderDetail> {
    return this.cod.settle(id, admin.userId, body);
  }

  @Post(":id/cod-closure")
  @HttpCode(200)
  @ApiOperation({
    summary: "Close a dispatched cash-on-delivery order as returned or lost",
    description:
      "`fulfilled_unpaid -> cancelled` (ADR 0063 §3): stores the disposition, the reason (as the cancellation reason) and the evidence reference. Nothing is restocked (record the physical return with an inventory `return` adjustment). `lost` needs an `evidenceReference`; `returned` needs one unless the dispatch shipment is `returning` or `returned` (`cod_evidence_required`).",
  })
  @ApiParam(ID_PARAM)
  @ApiZodBody(codClosureSchema)
  @ApiZodResponse(200, adminOrderSchema, "The closed order.")
  @ApiProblemResponses(400, 404, 409)
  close(
    @Param("id", uuidParam("id")) id: string,
    @Body(new ZodValidationPipe(codClosureSchema)) body: CodClosureBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminOrderDetail> {
    return this.cod.close(id, admin.userId, body);
  }

  @Post(":id/cod-attention/:attentionId/resolve")
  @HttpCode(200)
  @ApiOperation({
    summary: "Resolve a cash-on-delivery attention item of the order",
    description:
      "Closes an open item with the admin's note; the item is kept for history and the resolution is audited (`cod_attention.resolved`). An already resolved item is `already_resolved`.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam({ name: "attentionId", format: "uuid", description: "Attention item id." })
  @ApiZodBody(resolveCodAttentionSchema)
  @ApiZodResponse(200, adminOrderSchema, "The order with the resolved item.")
  @ApiProblemResponses(400, 404, 409)
  resolve(
    @Param("id", uuidParam("id")) id: string,
    @Param("attentionId", uuidParam("attentionId")) attentionId: string,
    @Body(new ZodValidationPipe(resolveCodAttentionSchema)) body: ResolveCodAttentionBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminOrderDetail> {
    return this.cod.resolveAttention(id, attentionId, admin.userId, body);
  }
}

/** The shop-wide cash-on-delivery attention list (ADR 0063 §5, §10): `orders.read`. */
@AdminController("cod-attention", { read: "orders.read", write: "orders.write" })
export class AdminCodAttentionController {
  constructor(@Inject(AdminCodService) private readonly cod: AdminCodService) {}

  @Get()
  @ApiOperation({
    summary: "List the open cash-on-delivery attention items",
    description:
      "Open items oldest first (`total` counts all open items), plus two derived lists: the COD orders past their dispatch deadline whose waybill is live or uncertain, and the COD shipments whose carrier create or cancel claim has been open for 15 minutes or more.",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: {
      type: "integer",
      minimum: 1,
      maximum: CATALOG_LIMITS.maxPageSize,
      default: COD_ATTENTION_DEFAULT_PAGE_SIZE,
    },
  })
  @ApiQuery({
    name: "offset",
    required: false,
    schema: { type: "integer", minimum: 0, maximum: CATALOG_LIMITS.maxOffset, default: 0 },
  })
  @ApiZodResponse(200, adminCodAttentionListSchema, "A page of open items and the derived list.")
  @ApiProblemResponses(400)
  list(
    @Query(new ZodValidationPipe(listCodAttentionQuerySchema)) query: ListCodAttentionQuery,
  ): Promise<AdminCodAttentionList> {
    return this.cod.listAttention(query);
  }
}
