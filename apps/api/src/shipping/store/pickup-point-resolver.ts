import { Inject, Injectable } from "@nestjs/common";
import {
  resolveTextWithFallback,
  type PickupPoint,
  type SavedPickupPoint,
  type StoreLocale,
} from "@fluxkit/core";
import { z } from "zod";
import type { DbExecutor } from "../../common/transaction.js";
import {
  ShippingDirectoryService,
  type PickupPointResolution,
} from "./shipping-directory.service.js";
import { ShippingStoreRepository } from "./shipping-store.repository.js";

const titleMap = z.record(z.string(), z.string());

/** Cart-independent account directory. Only resolve() can call a carrier. */
@Injectable()
export class PickupPointResolver {
  constructor(
    @Inject(ShippingDirectoryService) private readonly directory: ShippingDirectoryService,
    @Inject(ShippingStoreRepository) private readonly repository: ShippingStoreRepository,
  ) {}

  async addressBookOptions(locale: StoreLocale) {
    const methods = await this.repository.listActiveAddressBookMethods();
    const providers = await this.directory.providers();
    const titles = new Map<string, string>();
    const courierCountries = new Set<string>();
    for (const method of methods) {
      if (method.kind === "address") {
        for (const country of method.countryCodes) courierCountries.add(country);
        continue;
      }
      const code = method.providerCode;
      if (code !== null && providers.has(code) && !titles.has(code)) {
        const title = resolveTextWithFallback(
          titleMap.parse(method.title),
          locale.locale,
          locale.defaultLocale,
        );
        titles.set(code, title ?? code);
      }
    }
    return {
      pickupProviders: [...titles].map(([code, title]) => ({ code, title })),
      courierCountries: [...courierCountries].sort(),
    };
  }

  async resolve(
    code: string,
    ref: string,
  ): Promise<PickupPointResolution | { readonly status: "not_offered" }> {
    if (!(await this.repository.hasActivePickupMethod(code))) return { status: "not_offered" };
    const provider = await this.directory.provider(code);
    if (provider === undefined) return { status: "not_offered" };
    return this.directory.resolvePickupPoint(provider, ref, "ordinary");
  }

  async isStillOffered(code: string, executor: DbExecutor): Promise<boolean> {
    return (
      (await this.repository.hasActivePickupMethod(code, executor)) &&
      (await this.directory.provider(code, executor)) !== undefined
    );
  }
}

export type PickupDestination = Omit<SavedPickupPoint, "countryCode">;

/** The carrier facts shared by the order destination and the saved point. */
export function pickupDestination(point: PickupPoint): PickupDestination {
  return {
    providerRef: point.ref,
    number: point.number,
    kind: point.kind,
    cityRef: point.cityRef,
    cityName: point.cityName,
    description: point.description,
  };
}
