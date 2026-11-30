import { Global, Module, type DynamicModule } from "@nestjs/common";
import { coreInventory, mergeFeatureInventories } from "../privacy/inventory/index.js";
import {
  ENABLED_FEATURE_MODULES,
  ENABLED_FEATURES,
  type EnabledFeatureModules,
} from "./enabled-features.js";
import type { LoadedFeature } from "./feature-loader.js";

/**
 * What core reads about the enabled features (ADR 0049): their names, their `featureModule` classes by name (so the price
 * adjuster registry can check which feature declares an adjuster), and their personal-data inventories, checked and
 * merged with the core one when the module is registered (before Nest builds anything). Global so the config routes read
 * the names without importing this module. Never mounts a feature itself (`AppModule` does); the startup refusal for
 * unapplied feature migrations runs in `createApp` (`assertFeatureMigrationsAppliedTo`).
 */
@Global()
@Module({})
export class FeaturesModule {
  static register(features: readonly LoadedFeature[]): DynamicModule {
    // Fails the start on a malformed or clashing feature inventory, or a feature with tables and none (ADR 0049, E3).
    mergeFeatureInventories(coreInventory, features);
    const names = Object.freeze(features.map((feature) => feature.name).sort());
    const modules: EnabledFeatureModules = new Map(
      features.map((feature) => [feature.name, feature.module]),
    );
    return {
      module: FeaturesModule,
      providers: [
        { provide: ENABLED_FEATURES, useValue: names },
        { provide: ENABLED_FEATURE_MODULES, useValue: modules },
      ],
      exports: [ENABLED_FEATURES, ENABLED_FEATURE_MODULES],
    };
  }
}
