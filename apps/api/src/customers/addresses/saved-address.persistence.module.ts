import { createHash } from "node:crypto";
import { Module } from "@nestjs/common";
import type { Sha256Hex } from "@fluxkit/core";
import { SAVED_ADDRESS_SHA256, SavedAddressesRepository } from "./saved-address.repository.js";

const sha256Hex: Sha256Hex = (value) => createHash("sha256").update(value, "utf8").digest("hex");

@Module({
  providers: [SavedAddressesRepository, { provide: SAVED_ADDRESS_SHA256, useValue: sha256Hex }],
  exports: [SavedAddressesRepository],
})
export class SavedAddressPersistenceModule {}
