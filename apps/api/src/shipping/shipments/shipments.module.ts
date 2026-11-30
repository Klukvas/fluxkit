import { Module } from "@nestjs/common";
import { InventoryModule } from "../../inventory/inventory.module.js";
import { CodShipmentsService } from "./cod-shipments.service.js";
import { ShipmentChanges } from "./shipment-changes.js";
import { ShipmentTrackingService } from "./shipment-tracking.service.js";
import { ShipmentsController } from "./shipments.controller.js";
import { ShipmentsRepository } from "./shipments.repository.js";
import { ShipmentsService } from "./shipments.service.js";

/**
 * Shipments (ADR 0029 decision 10, plan step 8): the shipment routes under `/admin/orders/{id}/shipments` and the
 * tracking service the scheduler's job 8 uses (`JobsModule` imports this module). Core, no flag: without a carrier
 * provider no order can have a shipment, and the job polls nobody. Needs the globals of `ShippingRegistryModule` (the
 * registry and `SHIPMENT_CALL_TIMEOUTS`), `OrdersModule` (`OrdersService`, `OrdersRepository`), `AuthModule` (clock)
 * and the database, and `InventoryModule` (`ReservationsService`: the COD stock holds). Never fulfils an order: dispatch
 * stays an admin action; a COD shipment's definitive failure or confirmed cancellation may only expire an order past its
 * dispatch deadline (ADR 0063 §6).
 */
@Module({
  imports: [InventoryModule],
  controllers: [ShipmentsController],
  providers: [
    ShipmentsRepository,
    ShipmentChanges,
    CodShipmentsService,
    ShipmentTrackingService,
    ShipmentsService,
  ],
  exports: [ShipmentTrackingService],
})
export class ShipmentsModule {}
