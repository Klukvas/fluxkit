import type { Type } from "@nestjs/common";

/**
 * The names of the features loaded from `FEATURES_ENABLED`, sorted (`readonly string[]`; ADR 0049, E4): `features` of
 * `GET /store/config` and `GET /admin/config`. Provided globally by `FeaturesModule`.
 */
export const ENABLED_FEATURES = Symbol("ENABLED_FEATURES");

export type EnabledFeatures = readonly string[];

/**
 * The module each loaded feature exported as `featureModule`, by feature name. Core uses it to check that a provider a
 * feature contributes through an extension point (a price adjuster) is declared by the feature it claims to act for.
 * Provided globally by `FeaturesModule`.
 */
export const ENABLED_FEATURE_MODULES = Symbol("ENABLED_FEATURE_MODULES");

export type EnabledFeatureModules = ReadonlyMap<string, Type<unknown>>;
