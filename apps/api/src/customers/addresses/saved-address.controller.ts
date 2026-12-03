import { Body, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from "@nestjs/common";
import { ApiNoContentResponse, ApiOperation, ApiParam, ApiQuery } from "@nestjs/swagger";
import { z } from "zod";
import { StoreController } from "../../catalog/store/store-controller.decorator.js";
import { ApiProblemResponses, ApiZodBody, ApiZodResponse } from "../../common/openapi.js";
import { uuidParam, ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { CustomerAuthenticated } from "../auth/customer-authenticated.decorator.js";
import type { CustomerPrincipal } from "../auth/customer-authenticator.js";
import { CurrentCustomer } from "../auth/current-customer.js";
import {
  createSavedAddressSchema,
  patchSavedAddressSchema,
  savedAddressSchema,
  savedAddressBookSchema,
  type CreateSavedAddress,
  type PatchSavedAddress,
  type SavedAddress,
  type SavedAddressBook,
} from "./saved-address.schemas.js";
import { SavedAddressService } from "./saved-address.service.js";

const idParam = { name: "id", schema: { type: "string", format: "uuid" } };

@StoreController("account/addresses")
@CustomerAuthenticated()
export class SavedAddressController {
  constructor(@Inject(SavedAddressService) private readonly addresses: SavedAddressService) {}

  @Get()
  @ApiOperation({ summary: "List my saved delivery addresses and offered pickup providers" })
  @ApiQuery({ name: "locale", required: false, schema: { type: "string" } })
  @ApiZodResponse(200, savedAddressBookSchema, "The address book, default first.")
  @ApiProblemResponses(401)
  list(
    @CurrentCustomer() customer: CustomerPrincipal,
    @Query("locale", new ZodValidationPipe(z.string().optional(), "locale"))
    locale: string | undefined,
  ): Promise<SavedAddressBook> {
    return this.addresses.list(customer.customerId, locale);
  }

  @Post()
  @ApiOperation({
    summary: "Add a saved delivery address",
    description:
      "A duplicate returns saved_address_duplicate with existingId; a full book returns saved_address_limit. Pickup entries must use an offered provider.",
  })
  @ApiZodBody(createSavedAddressSchema)
  @ApiZodResponse(201, savedAddressSchema, "The saved address.")
  @ApiProblemResponses(400, 401, 403, 409, 429, 503)
  create(
    @CurrentCustomer() customer: CustomerPrincipal,
    @Body(new ZodValidationPipe(createSavedAddressSchema)) body: CreateSavedAddress,
  ): Promise<SavedAddress> {
    return this.addresses.create(customer.customerId, body);
  }

  @Patch(":id")
  @ApiOperation({
    summary: "Edit a saved delivery address without changing its kind, or make it the default",
  })
  @ApiParam(idParam)
  @ApiZodBody(patchSavedAddressSchema)
  @ApiZodResponse(200, savedAddressSchema, "The updated address.")
  @ApiProblemResponses(400, 401, 403, 404, 409, 429, 503)
  patch(
    @CurrentCustomer() customer: CustomerPrincipal,
    @Param("id", uuidParam("id")) id: string,
    @Body(new ZodValidationPipe(patchSavedAddressSchema)) body: PatchSavedAddress,
  ): Promise<SavedAddress> {
    return this.addresses.patch(customer.customerId, id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete a saved delivery address and promote a default when needed" })
  @ApiParam(idParam)
  @ApiNoContentResponse({ description: "The address was removed." })
  @ApiProblemResponses(400, 401, 403, 404, 429)
  delete(
    @CurrentCustomer() customer: CustomerPrincipal,
    @Param("id", uuidParam("id")) id: string,
  ): Promise<void> {
    return this.addresses.delete(customer.customerId, id);
  }
}
