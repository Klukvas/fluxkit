import { Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import { DiscoveryService } from "@nestjs/core";
import type { PriceAdjusterPort, PriceAdjusterStep } from "@fluxkit/api-kit";
import { PRICE_ADJUSTER_METADATA, priceAdjusterMetadata } from "@fluxkit/api-kit/internal";
import {
  ENABLED_FEATURE_MODULES,
  type EnabledFeatureModules,
} from "../features/enabled-features.js";

/** A discovered adjuster: its validated metadata, the provider's class name (for logs) and the instance. */
export interface RegisteredPriceAdjuster {
  readonly id: string;
  readonly source: string;
  readonly step: PriceAdjusterStep;
  readonly order: number;
  readonly name: string;
  readonly adjuster: PriceAdjusterPort;
}

/** What pricing reads from the registry (a test passes a plain object). */
export interface PriceAdjusterSource {
  /** Every adjuster, by `order`, then by ASCII `id`. Empty: pricing is the identity. */
  list(): readonly RegisteredPriceAdjuster[];
  /** The adjuster of one source (a cart selection's `source`): at most one; empty for an inactive source. */
  forSource(source: string): readonly RegisteredPriceAdjuster[];
}

function isAdjuster(value: unknown): value is PriceAdjusterPort {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { evaluate?: unknown }).evaluate === "function"
  );
}

function byOrderThenId(left: RegisteredPriceAdjuster, right: RegisteredPriceAdjuster): number {
  if (left.order !== right.order) {
    return left.order - right.order;
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * Finds the price adjusters once, at startup (discounts plan 4.1; the technique of `PaymentProviderRegistry`): every Nest
 * provider whose class carries `PRICE_ADJUSTER_METADATA` (written by `@PriceAdjuster` of the API kit). Only the modules
 * of LOADED features are mounted, so a disabled feature contributes none. Startup fails loudly (never a skipped
 * adjuster) when a marked class has malformed metadata, is not a static provider with `evaluate`, repeats another's id,
 * names a source that is not an enabled feature, is not declared directly by that feature's `featureModule`, or is a
 * second adjuster for one source. No adjuster: pricing is the identity, as before discounts.
 */
@Injectable()
export class PriceAdjusterRegistry implements OnApplicationBootstrap, PriceAdjusterSource {
  private readonly logger = new Logger(PriceAdjusterRegistry.name);
  private adjusters: readonly RegisteredPriceAdjuster[] = [];

  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(ENABLED_FEATURE_MODULES) private readonly featureModules: EnabledFeatureModules,
  ) {}

  onApplicationBootstrap(): void {
    this.discover();
    const ids = this.adjusters.map((entry) => entry.id);
    this.logger.log(`Price adjusters loaded: ${ids.length === 0 ? "none" : ids.join(",")}`);
  }

  /** Scans the providers and replaces the registry; called once at bootstrap (public so a test can assert on a fresh scan). */
  discover(): void {
    const found: RegisteredPriceAdjuster[] = [];
    for (const wrapper of this.discovery.getProviders()) {
      const target: unknown = wrapper.instance?.constructor ?? wrapper.metatype;
      if (typeof target !== "function") {
        continue;
      }
      const raw: unknown = Reflect.getMetadata(PRICE_ADJUSTER_METADATA, target);
      if (raw === undefined) {
        continue;
      }
      const name = target.name === "" ? String(wrapper.name) : target.name;
      let metadata;
      try {
        metadata = priceAdjusterMetadata(raw);
      } catch (error) {
        throw new Error(
          `Price adjuster ${name} declares invalid metadata: ${(error as Error).message}`,
          {
            cause: error,
          },
        );
      }
      const instance: unknown = wrapper.instance;
      // A request-scoped (or transient) provider has no single instance to call: its placeholder has no dependencies.
      if (!wrapper.isDependencyTreeStatic() || wrapper.isTransient || !isAdjuster(instance)) {
        throw new Error(
          `Price adjuster ${name} ("${metadata.id}") must be a static provider with an evaluate(request, context) method.`,
        );
      }
      if (found.some((entry) => entry.id === metadata.id)) {
        throw new Error(
          `Price adjuster id "${metadata.id}" is declared twice (${name} is the second).`,
        );
      }
      const featureModule = this.featureModules.get(metadata.source);
      if (featureModule === undefined) {
        throw new Error(
          `Price adjuster ${name} ("${metadata.id}") names the source "${metadata.source}", which is not an enabled feature.`,
        );
      }
      // The declaring module, not the class's file: a feature cannot price for another source, nor core for any.
      if (wrapper.host?.metatype !== featureModule) {
        throw new Error(
          `Price adjuster ${name} ("${metadata.id}") names the source "${metadata.source}" but is not declared by the module of the feature "${metadata.source}" (declare it in that feature's featureModule providers).`,
        );
      }
      const sameSource = found.find((entry) => entry.source === metadata.source);
      if (sameSource !== undefined) {
        throw new Error(
          `Price adjuster source "${metadata.source}" has a second adjuster ("${metadata.id}"); one adjuster per source ("${sameSource.id}" is the first).`,
        );
      }
      found.push(Object.freeze({ ...metadata, name, adjuster: instance }));
    }
    this.adjusters = Object.freeze(found.sort(byOrderThenId));
  }

  list(): readonly RegisteredPriceAdjuster[] {
    return this.adjusters;
  }

  forSource(source: string): readonly RegisteredPriceAdjuster[] {
    return this.adjusters.filter((entry) => entry.source === source);
  }
}
