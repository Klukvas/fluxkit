import { Body, Get, HttpCode, Inject, Param, Post, Res } from "@nestjs/common";
import { ApiOperation, ApiParam, ApiProduces, ApiResponse } from "@nestjs/swagger";
import type { Response } from "express";
import type { AdminPrincipal } from "../../auth/admin-authenticator.js";
import { AdminController } from "../../auth/admin-controller.decorator.js";
import { CurrentAdmin } from "../../auth/current-admin.js";
import { ApiProblemResponses, ApiZodBody, ApiZodResponse } from "../../common/openapi.js";
import { uuidParam, ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { adminShipmentSchema } from "../../orders/orders.schemas.js";
import {
  confirmAbsentSchema,
  createShipmentResultSchema,
  createShipmentSchema,
  recordManualShipmentSchema,
  type RecordManualShipmentBody,
  type ConfirmAbsentBody,
  shipmentListSchema,
  type CreateShipmentBody,
  type CreateShipmentResult,
  type ShipmentList,
} from "./shipments.schemas.js";
import type { AdminShipmentView } from "./shipment-view.js";
import { ShipmentsService } from "./shipments.service.js";

const ID_PARAM = { name: "id", format: "uuid", description: "Order id." };
const SHIPMENT_PARAM = { name: "shipmentId", format: "uuid", description: "Shipment id." };

/**
 * The fixed headers of a label answer; `shipments.spec.ts` pins every one. The PDF is a download (never rendered on our
 * origin), never cached, never sniffed, and sandboxed should a browser render it anyway.
 */
export const LABEL_HEADERS = Object.freeze({
  "Content-Type": "application/pdf",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Referrer-Policy": "no-referrer",
});

/**
 * Thin HTTP layer of the shipments of an order (ADR 0029 decision 10). The order permissions, not `shipping.manage`:
 * GET (the list, the label) needs `orders.read`, every POST `orders.write`; the viewer holds neither. The acting admin
 * is read from the session and recorded in the shipment journal. A carrier write is never retried here or by the client:
 * an `unknown` shipment is settled with `reconcile`.
 */
@AdminController("orders", { read: "orders.read", write: "orders.write" })
export class ShipmentsController {
  constructor(@Inject(ShipmentsService) private readonly shipments: ShipmentsService) {}

  @Get(":id/shipments")
  @ApiOperation({
    summary: "List the shipments of an order",
    description: "Every carrier waybill of the order, oldest first, with its status journal.",
  })
  @ApiParam(ID_PARAM)
  @ApiZodResponse(200, shipmentListSchema, "The shipments.")
  @ApiProblemResponses(400, 404)
  list(@Param("id", uuidParam("id")) id: string): Promise<ShipmentList> {
    return this.shipments.list(id);
  }

  @Post(":id/shipments")
  @HttpCode(201)
  @ApiOperation({
    summary: "Create the carrier waybill of an eligible order",
    description:
      "For a `paid` order or an eligible cash-on-delivery order, with no line awaiting stock, a shipping method with a carrier and no active shipment. The shipment is stored as `pending` before the carrier is asked (15 s limit), then answered as `created`, `failed` (with `failure`) or `unknown` (the answer was lost: whether a waybill exists is not known; never create again, call `POST .../reconcile`). The order status does not change. The recipient's name and phone are taken from the order and sent to the carrier only. Carrier-collection COD orders may create a waybill while they await dispatch. Manual COD orders return 409 `cod_manual_waybill` before any carrier call. An unavailable required pinned payout profile returns 409 `rule_violation` with `cod_profile_unavailable` before a claim is written.",
  })
  @ApiParam(ID_PARAM)
  @ApiZodBody(createShipmentSchema)
  @ApiZodResponse(201, createShipmentResultSchema, "The shipment as the carrier left it.")
  @ApiProblemResponses(400, 404, 409)
  create(
    @Param("id", uuidParam("id")) id: string,
    @Body(new ZodValidationPipe(createShipmentSchema)) body: CreateShipmentBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<CreateShipmentResult> {
    return this.shipments.create(id, admin.userId, body);
  }

  @Post(":id/shipments/manual")
  @HttpCode(201)
  @ApiOperation({
    summary: "Record a manual cash-on-delivery waybill",
    description:
      "For an awaiting manual COD order before its dispatch deadline. The operator re-enters the order total and currency as set for collection in the carrier cabinet. Records the waybill as created, holds stock and writes its journal and audit entry. No carrier call. The number must be unique for that carrier.",
  })
  @ApiParam(ID_PARAM)
  @ApiZodBody(recordManualShipmentSchema)
  @ApiZodResponse(201, adminShipmentSchema, "The recorded shipment.")
  @ApiProblemResponses(400, 404, 409)
  recordManual(
    @Param("id", uuidParam("id")) id: string,
    @Body(new ZodValidationPipe(recordManualShipmentSchema)) body: RecordManualShipmentBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminShipmentView> {
    return this.shipments.recordManual(id, admin.userId, body);
  }

  @Post(":id/shipments/:shipmentId/reconcile")
  @HttpCode(200)
  @ApiOperation({
    summary: "Settle an unknown shipment with the carrier",
    description:
      "Asks the carrier for the waybill created with our order number within an instant window (the shipment's creation minus 5 minutes to now plus 5 minutes): found makes the shipment `created`, none makes it `failed` (then a new create is allowed) once the shipment is at least 5 minutes old; a younger one stays as it is and answers 409 `reconcile_too_early` with `Retry-After`. For an `unknown` shipment, or a `pending` one older than 2 minutes (left by a crash). A carrier failure changes nothing (503 `shipping_provider_unavailable` or 409 `carrier_*`). Manual shipments return 409 `shipment_not_unknown` without a carrier call.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam(SHIPMENT_PARAM)
  @ApiZodResponse(200, adminShipmentSchema, "The settled shipment.")
  @ApiProblemResponses(400, 404, 409, 503)
  reconcile(
    @Param("id", uuidParam("id")) id: string,
    @Param("shipmentId", uuidParam("shipmentId")) shipmentId: string,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminShipmentView> {
    return this.shipments.reconcile(id, shipmentId, admin.userId);
  }

  @Post(":id/shipments/:shipmentId/cancel")
  @HttpCode(200)
  @ApiOperation({
    summary: "Cancel a created waybill at the carrier",
    description:
      "Only a `created` shipment. For a manual waybill, cancel it in the carrier cabinet first: this route updates local state without calling the carrier. A COD shipment can only be cancelled before dispatch. Successful COD cancellation clears stock holds and expires the order if its deadline has passed.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam(SHIPMENT_PARAM)
  @ApiZodResponse(200, adminShipmentSchema, "The cancelled shipment.")
  @ApiProblemResponses(400, 404, 409, 503)
  cancel(
    @Param("id", uuidParam("id")) id: string,
    @Param("shipmentId", uuidParam("shipmentId")) shipmentId: string,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminShipmentView> {
    return this.shipments.cancel(id, shipmentId, admin.userId);
  }

  @Post(":id/shipments/:shipmentId/confirm-absent")
  @HttpCode(200)
  @ApiOperation({
    summary: "Confirm that the waybill of an open COD carrier operation does not exist",
    description:
      "Cash on delivery only (ADR 0063 §6): for a COD shipment of an order awaiting dispatch whose create or cancel claim is open (a lost or uncertain carrier answer). No carrier call: the operator confirms the absence with a mandatory reason, kept in the shipment journal with the acting admin, and audited (`shipment.confirmed_absent`, ids and codes only). An open create claim settles the shipment `failed` (a new label may be prepared), an open cancel claim `cancelled`; the claim and the order's stock holds clear, and the order expires in the same transaction when its dispatch deadline has passed. A later carrier answer for that claim is stale and raises the COD attention item `stale_carrier_answer`. A claim younger than the carrier call timeout and the 15-minute overdue threshold, whichever is longer, is refused (409 `claim_too_recent` with `Retry-After`): its own answer may still arrive.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam(SHIPMENT_PARAM)
  @ApiZodBody(confirmAbsentSchema)
  @ApiZodResponse(200, adminShipmentSchema, "The settled shipment.")
  @ApiProblemResponses(400, 404, 409)
  confirmAbsent(
    @Param("id", uuidParam("id")) id: string,
    @Param("shipmentId", uuidParam("shipmentId")) shipmentId: string,
    @Body(new ZodValidationPipe(confirmAbsentSchema)) body: ConfirmAbsentBody,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminShipmentView> {
    return this.shipments.confirmAbsent(id, shipmentId, admin.userId, body.reason);
  }

  @Post(":id/shipments/:shipmentId/refresh")
  @HttpCode(200)
  @ApiOperation({
    summary: "Ask the carrier for the current status of one shipment",
    description:
      "What the tracking job does, now, for one shipment with a waybill that is still on its way; a new status is journalled with this admin as the actor. A carrier failure changes nothing. A pinned cabinet waybill stops being tracked when its COD order is settled or closed.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam(SHIPMENT_PARAM)
  @ApiZodResponse(200, adminShipmentSchema, "The shipment.")
  @ApiProblemResponses(400, 404, 409, 503)
  refresh(
    @Param("id", uuidParam("id")) id: string,
    @Param("shipmentId", uuidParam("shipmentId")) shipmentId: string,
    @CurrentAdmin() admin: AdminPrincipal,
  ): Promise<AdminShipmentView> {
    return this.shipments.refresh(id, shipmentId, admin.userId);
  }

  @Get(":id/shipments/:shipmentId/label")
  @ApiOperation({
    summary: "Download the printable label of a waybill (PDF)",
    description:
      "Fetched from the carrier by the API and passed on as a download (`Content-Disposition: attachment`, `no-store`, `nosniff`, at most 10 MiB, checked to be a PDF); a carrier label URL never reaches the browser. For a manual waybill, print it in the cabinet (409 `label_not_available`). 503 when the carrier cannot be reached or answers anything but a PDF.",
  })
  @ApiParam(ID_PARAM)
  @ApiParam(SHIPMENT_PARAM)
  @ApiProduces("application/pdf")
  @ApiResponse({
    status: 200,
    description: "The label.",
    content: { "application/pdf": { schema: { type: "string", format: "binary" } } },
  })
  @ApiProblemResponses(400, 404, 409, 503)
  async label(
    @Param("id", uuidParam("id")) id: string,
    @Param("shipmentId", uuidParam("shipmentId")) shipmentId: string,
    @Res() response: Response,
  ): Promise<void> {
    const label = await this.shipments.label(id, shipmentId);
    for (const [name, value] of Object.entries(LABEL_HEADERS)) {
      response.setHeader(name, value);
    }
    response.setHeader("Content-Disposition", `attachment; filename="${label.filename}"`);
    response.setHeader("Content-Length", String(label.bytes.length));
    response
      .status(200)
      .end(Buffer.from(label.bytes.buffer, label.bytes.byteOffset, label.bytes.length));
  }
}
