import { Body, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ApiOperation, ApiParam } from "@nestjs/swagger";
import type { AdminPrincipal } from "../../auth/admin-authenticator.js";
import { AdminController } from "../../auth/admin-controller.decorator.js";
import { CurrentAdmin } from "../../auth/current-admin.js";
import { RequirePermission } from "../../auth/route-access.js";
import { ApiProblemResponses, ApiZodBody, ApiZodResponse } from "../../common/openapi.js";
import { uuidParam, ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { RateLimit } from "../../rate-limit/rate-limit.decorator.js";
import {
  adminRefundResolutionResultSchema,
  resolveRefundSchema,
  type AdminRefundResolutionResult,
  type ResolveRefundBody,
} from "./admin-refund-resolution.schemas.js";
import { AdminRefundResolutionService } from "./admin-refund-resolution.service.js";

/**
 * The operator's evidence resolution of an uncertain full refund (ADR 0062 §5). Moves money in the books, so
 * `payments.refund` (owner and manager), the admin CSRF header and the per-admin `paymentRefund` limit apply to every
 * call, replays included. The acting admin and the time come from the session and the server only.
 */
@AdminController("payments", { read: "orders.read", write: "payments.refund" })
export class AdminRefundResolutionController {
  constructor(
    @Inject(AdminRefundResolutionService)
    private readonly resolutions: AdminRefundResolutionService,
  ) {}

  @Post(":paymentId/refunds/:refundId/resolve")
  @HttpCode(200)
  @RequirePermission("payments.refund")
  @RateLimit("paymentRefund")
  @ApiOperation({
    summary: "Resolve an uncertain full refund from operator evidence",
    description:
      "Only the one `unknown` or `processing` full refund of a `succeeded` WayForPay payment with no other active refund. Local accounting only: the provider is never called, so a disabled provider's retained payment can be resolved too. `succeeded` adds the amount to `refundedAmount` once; `not_accepted` fails the refund with `failureCode` `operator_not_accepted`, frees the amount and sends nothing. Refused while a send of the refund may still start or record its answer (about three minutes after its last send claim). The same outcome and evidence again answers the stored resolution without a second write; anything else is 409 `rule_violation` `refund_resolution_conflict`. 409 `refund_resolution_stale` when the status is not `expectedStatus`, `refund_resolution_not_allowed` for any other refund or an active sender. A missing refund and a refund of another payment are the same 404. Limited per admin user (`paymentRefund`).",
  })
  @ApiParam({ name: "paymentId", format: "uuid", description: "Payment attempt id." })
  @ApiParam({ name: "refundId", format: "uuid", description: "Refund id." })
  @ApiZodBody(resolveRefundSchema)
  @ApiZodResponse(
    200,
    adminRefundResolutionResultSchema,
    "The refund with its restricted resolution, and the attempt afterwards.",
  )
  @ApiProblemResponses(400, 404, 409, 429)
  resolve(
    @Param("paymentId", uuidParam("paymentId")) paymentId: string,
    @Param("refundId", uuidParam("refundId")) refundId: string,
    @Body(new ZodValidationPipe(resolveRefundSchema)) body: ResolveRefundBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminRefundResolutionResult> {
    return this.resolutions.resolve(paymentId, refundId, admin.userId, body);
  }
}
