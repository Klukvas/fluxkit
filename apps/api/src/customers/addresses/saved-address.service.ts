import { Inject, Injectable } from "@nestjs/common";
import {
  MAX_SAVED_ADDRESSES,
  nextDefaultAfterDelete,
  orderBook,
  parseSavedAddressPayload,
  type SavedAddressPayload,
} from "@fluxkit/core";
import { StoreService } from "../../catalog/store/store.service.js";
import {
  notFound,
  ProblemException,
  shippingProviderUnavailable,
  tooManyRequests,
  validationFailed,
} from "../../common/problem.js";
import { withTransaction, type Transaction } from "../../common/transaction.js";
import { DRIZZLE, type Database } from "../../database/database.module.js";
import { RateLimiter } from "../../rate-limit/rate-limiter.js";
import {
  PickupPointResolver,
  pickupDestination,
} from "../../shipping/store/pickup-point-resolver.js";
import { SHIPPING_STORE_LIMITS } from "../../shipping/store/shipping-store-limits.js";
import {
  savedAddressColumns,
  toSavedAddress,
  type SavedAddressRow,
} from "./saved-address.mapper.js";
import { SavedAddressesRepository } from "./saved-address.repository.js";
import type {
  CreateSavedAddress,
  PatchSavedAddress,
  SavedAddress,
  SavedAddressBook,
} from "./saved-address.schemas.js";

function providerNotOffered(): ProblemException {
  return new ProblemException({
    code: "shipping_provider_not_offered",
    detail: "Choose an offered pickup provider.",
    errors: [{ path: "providerCode", code: "shipping_provider_not_offered" }],
  });
}

function requireSameKind(
  row: SavedAddressRow,
  kind: SavedAddressPayload["kind"] | undefined,
): void {
  if (kind !== undefined && row.kind !== kind) {
    throw validationFailed([
      { path: kind === "address" ? "address" : "providerCode", code: "invalid_value" },
    ]);
  }
}

@Injectable()
export class SavedAddressService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SavedAddressesRepository) private readonly addresses: SavedAddressesRepository,
    @Inject(PickupPointResolver) private readonly resolver: PickupPointResolver,
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  async list(customerId: string, requestedLocale: string | undefined): Promise<SavedAddressBook> {
    const locale = this.store.resolveLocale(requestedLocale);
    const [rows, deliveryOptions] = await Promise.all([
      this.addresses.list(customerId),
      this.resolver.addressBookOptions(locale),
    ]);
    return {
      items: orderBook(rows).map(toSavedAddress),
      limit: MAX_SAVED_ADDRESSES,
      ...deliveryOptions,
    };
  }

  async create(customerId: string, body: CreateSavedAddress): Promise<SavedAddress> {
    await this.consumeWrite(customerId);
    const payload = await this.resolve(body);
    const dedupKey = this.addresses.key(payload);
    return this.write(customerId, async (tx) => {
      await this.requireProvider(tx, payload);
      await this.requireUnique(tx, customerId, dedupKey);
      const rows = await this.addresses.list(customerId, tx);
      if (rows.length >= MAX_SAVED_ADDRESSES) {
        throw new ProblemException({
          code: "saved_address_limit",
          detail: "Delete an entry before adding another.",
        });
      }
      if (body.isDefault === true) await this.addresses.clearDefault(tx, customerId);
      return toSavedAddress(
        await this.addresses.insert(tx, {
          ...savedAddressColumns(payload),
          customerId,
          dedupKey,
          isDefault: rows.length === 0 || body.isDefault === true,
        }),
      );
    });
  }

  async patch(customerId: string, id: string, body: PatchSavedAddress): Promise<SavedAddress> {
    await this.consumeWrite(customerId);
    const kind =
      "address" in body ? "address" : "providerCode" in body ? "pickup_point" : undefined;
    requireSameKind(await this.requireAddress(customerId, id), kind);
    const payload =
      "address" in body || "providerCode" in body ? await this.resolve(body) : undefined;
    return this.write(customerId, async (tx) => {
      const current = await this.requireAddress(customerId, id, tx);
      requireSameKind(current, kind);
      const change =
        payload === undefined ? {} : await this.editPayload(tx, customerId, current.id, payload);
      if (body.isDefault === true && !current.isDefault) {
        await this.addresses.clearDefault(tx, customerId);
      }
      return toSavedAddress(
        await this.addresses.update(tx, customerId, id, {
          ...change,
          isDefault: current.isDefault || body.isDefault === true,
        }),
      );
    });
  }

  async delete(customerId: string, id: string): Promise<void> {
    await this.consumeWrite(customerId);
    await this.write(customerId, async (tx) => {
      const current = await this.requireAddress(customerId, id, tx);
      await this.addresses.delete(tx, customerId, id);
      if (current.isDefault) {
        const next = nextDefaultAfterDelete(await this.addresses.list(customerId, tx));
        if (next !== undefined)
          await this.addresses.update(tx, customerId, next.id, { isDefault: true });
      }
    });
  }

  private async editPayload(
    tx: Transaction,
    customerId: string,
    id: string,
    payload: SavedAddressPayload,
  ) {
    await this.requireProvider(tx, payload);
    const dedupKey = this.addresses.key(payload);
    await this.requireUnique(tx, customerId, dedupKey, id);
    return { ...savedAddressColumns(payload), dedupKey };
  }

  private async requireAddress(
    customerId: string,
    id: string,
    tx?: Transaction,
  ): Promise<SavedAddressRow> {
    const row = await this.addresses.find(customerId, id, tx);
    if (row === undefined) throw notFound("Saved address");
    return row;
  }

  private async requireUnique(
    tx: Transaction,
    customerId: string,
    key: string,
    ownId?: string,
  ): Promise<void> {
    const existing = await this.addresses.duplicate(tx, customerId, key);
    if (existing !== undefined && existing.id !== ownId) {
      throw new ProblemException({
        code: "saved_address_duplicate",
        detail: "This place is already in your address book.",
        members: { existingId: existing.id },
      });
    }
  }

  private async requireProvider(tx: Transaction, payload: SavedAddressPayload): Promise<void> {
    if (
      payload.kind === "pickup_point" &&
      !(await this.resolver.isStillOffered(payload.providerCode, tx))
    ) {
      throw providerNotOffered();
    }
  }

  private async resolve(
    body: { address: unknown } | { providerCode: string; pickupPointRef: string },
  ): Promise<SavedAddressPayload> {
    if ("address" in body) {
      const result = parseSavedAddressPayload(body.address);
      if (!result.ok) {
        throw validationFailed(
          result.errors.map(({ field, reason }) => ({
            path: field === "" ? "address" : `address.${field}`,
            code: reason,
          })),
        );
      }
      return { kind: "address", address: result.address };
    }
    const result = await this.resolver.resolve(body.providerCode, body.pickupPointRef);
    switch (result.status) {
      case "not_offered":
        throw providerNotOffered();
      case "unknown":
        throw validationFailed([{ path: "pickupPointRef", code: "unknown_pickup_point" }]);
      case "unavailable":
        throw shippingProviderUnavailable(SHIPPING_STORE_LIMITS.retryAfterSeconds);
      case "found":
        return {
          kind: "pickup_point",
          providerCode: body.providerCode,
          pickupPoint: {
            ...pickupDestination(result.point),
            countryCode: result.point.countryCode,
          },
        };
    }
  }

  private async consumeWrite(customerId: string): Promise<void> {
    const limit = await this.limiter.attempt("accountAddressWrite", customerId);
    if (!limit.allowed)
      throw tooManyRequests("Too many address changes. Try again later.", limit.retryAfterSeconds);
  }

  private async write<T>(customerId: string, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return withTransaction(
      this.db,
      async (tx) => {
        if (!(await this.addresses.lockOwner(tx, customerId))) throw notFound("Saved address");
        return work(tx);
      },
      { isolationLevel: "read committed" },
    );
  }
}
