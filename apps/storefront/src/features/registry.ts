/**
 * The storefront's feature slices (plan docs/plans/2026-11-13-blog.md, E6): the generated list of the slices on disk
 * (`registry.generated.ts`, written by `scripts/generate-feature-registry.mjs` before `dev`, `build`, `typecheck` and `test`),
 * checked here once at load. App code reaches a slice only through this module; a slice is shown only while its name is in
 * `GET /store/config` `features` (`features/runtime.server.ts`).
 */
import { locales, type Locale } from "@fluxkit/ui";
import type { NavigationLink } from "../layout/navigation";
import { FEATURE_CONTROL_MOUNTS, isFeatureControlMount } from "./control-mounts";
import { featureMessagePrefix } from "./namespace";
import { featurePathProblem } from "./paths";
import { generatedFeatures } from "./registry.generated";
import type { FeatureLinkPlacement, RegisteredFeature, StorefrontFeature } from "./types";

const FEATURE_NAME = /^[a-z][a-z0-9-]*$/;
const PLACEMENTS: readonly FeatureLinkPlacement[] = ["header", "footer"];

export { FEATURES_NAMESPACE, featureMessagePrefix } from "./namespace";

function messageProblems(feature: StorefrontFeature, locales: readonly Locale[]): string[] {
  const problems: string[] = [];
  const prefix = featureMessagePrefix(feature.name);
  const keySets = locales.map((locale) => Object.keys(feature.messages[locale] ?? {}).sort());
  locales.forEach((locale, index) => {
    const messages = feature.messages[locale];
    if (messages === undefined) {
      problems.push(`feature "${feature.name}" has no ${locale} messages`);
      return;
    }
    for (const [key, value] of Object.entries(messages)) {
      if (!key.startsWith(prefix) || key.length === prefix.length) {
        problems.push(
          `feature "${feature.name}": ${locale} message "${key}" is outside its namespace "${prefix}"`,
        );
      }
      if (typeof value !== "string" || value.trim() === "") {
        problems.push(
          `feature "${feature.name}": ${locale} message "${key}" must be a non-empty string`,
        );
      }
    }
    if (index > 0 && keySets[index]?.join("\n") !== keySets[0]?.join("\n")) {
      problems.push(
        `feature "${feature.name}": the ${locale} messages do not have the same keys as the ${locales[0] ?? ""} ones`,
      );
    }
  });
  return problems;
}

function navigationProblems(
  feature: StorefrontFeature,
  segments: readonly string[],
  locales: readonly Locale[],
): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const link of feature.navigation ?? []) {
    if (!PLACEMENTS.includes(link.placement)) {
      problems.push(
        `feature "${feature.name}": unknown link placement "${String(link.placement)}"`,
      );
    }
    const pathProblem = featurePathProblem(link.path, segments);
    if (pathProblem !== null) problems.push(`feature "${feature.name}": link ${pathProblem}`);
    for (const locale of locales) {
      if (!Object.hasOwn(feature.messages[locale] ?? {}, link.labelKey)) {
        problems.push(
          `feature "${feature.name}": link "${link.path}": message key "${link.labelKey}" is not among its ${locale} messages`,
        );
      }
    }
    const id = `${link.placement} ${link.path}`;
    if (seen.has(id)) {
      problems.push(
        `feature "${feature.name}": ${link.placement} link "${link.path}" is listed twice`,
      );
    }
    seen.add(id);
  }
  return problems;
}

/**
 * What is wrong with a slice's controls (discounts plan 4.1): a mount that is not one of `FEATURE_CONTROL_MOUNTS` or is listed
 * twice; mounts without `_feature/controls.tsx` on disk, or the file without a mount; and a slice with neither a page nor a
 * control (it would be nothing).
 */
function controlProblems(entry: RegisteredFeature): string[] {
  const { feature, segments, hasControls } = entry;
  const mounts: readonly unknown[] = feature.controls ?? [];
  const problems: string[] = [];
  const seen = new Set<unknown>();
  for (const mount of mounts) {
    if (seen.has(mount)) {
      problems.push(
        `feature "${feature.name}": the control mount "${String(mount)}" is listed twice`,
      );
    } else if (!isFeatureControlMount(mount)) {
      problems.push(
        `feature "${feature.name}": "${String(mount)}" is not a control mount (${FEATURE_CONTROL_MOUNTS.join(", ")})`,
      );
    }
    seen.add(mount);
  }
  if (mounts.length > 0 && !hasControls) {
    problems.push(
      `feature "${feature.name}" names controls (${mounts.map(String).join(", ")}) but has no _feature/controls.tsx`,
    );
  } else if (mounts.length === 0 && hasControls) {
    problems.push(
      `feature "${feature.name}" has _feature/controls.tsx but its manifest names no control mount`,
    );
  } else if (mounts.length === 0 && segments.length === 0) {
    problems.push(`feature "${feature.name}" has neither a page nor a control`);
  }
  return problems;
}

/**
 * What is wrong with a list of registered slices (empty when nothing is): a manifest whose `name` is not its folder's, a name
 * that is not a feature name, a name listed twice, messages outside `features.<name>.`, empty or missing in a locale, a link
 * whose path is not one of the slice's own pages (`featurePathProblem`) or whose label is not one of the feature's own
 * messages, and the control problems (`controlProblems`).
 */
export function featureRegistryProblems(
  entries: readonly RegisteredFeature[],
  messageLocales: readonly Locale[] = locales,
): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  for (const entry of entries) {
    const { folder, segments, feature } = entry;
    if (feature.name !== folder) {
      problems.push(
        `the manifest of (feature-${folder}) is named "${feature.name}": a slice's name is its folder's`,
      );
    }
    if (!FEATURE_NAME.test(feature.name)) {
      problems.push(`"${feature.name}" is not a feature name (a-z, 0-9 and "-")`);
    }
    if (names.has(feature.name)) problems.push(`feature "${feature.name}" is registered twice`);
    names.add(feature.name);
    problems.push(...messageProblems(feature, messageLocales));
    problems.push(...navigationProblems(feature, segments, messageLocales));
    problems.push(...controlProblems(entry));
  }
  return problems;
}

/** Throws with every problem of the registered slices (see `featureRegistryProblems`). */
export function assertFeatureRegistry(entries: readonly RegisteredFeature[]): void {
  const problems = featureRegistryProblems(entries);
  if (problems.length > 0) {
    throw new Error(`The storefront feature slices are invalid: ${problems.join("; ")}`);
  }
}

function checkedEntries(entries: readonly RegisteredFeature[]): readonly RegisteredFeature[] {
  assertFeatureRegistry(entries);
  return entries;
}

/** Every slice on disk with its page segments, in name order. Checked at load: a broken manifest fails the build and every page. */
export const registeredFeatures: readonly RegisteredFeature[] = checkedEntries(generatedFeatures);

/** The manifests of `registeredFeatures`, enabled or not. */
export const storefrontFeatures: readonly StorefrontFeature[] = registeredFeatures.map(
  (entry) => entry.feature,
);

/** The slices whose name is in `enabled` (`GET /store/config` `features`), in registry order. */
export function enabledStorefrontFeatures(
  features: readonly StorefrontFeature[],
  enabled: readonly string[],
): StorefrontFeature[] {
  return features.filter((feature) => enabled.includes(feature.name));
}

/** The links of the enabled slices for one place, in registry order, as the header and the footer take them. */
export function featureNavigation(
  features: readonly StorefrontFeature[],
  enabled: readonly string[],
  placement: FeatureLinkPlacement,
): NavigationLink[] {
  return enabledStorefrontFeatures(features, enabled).flatMap((feature) =>
    (feature.navigation ?? [])
      .filter((link) => link.placement === placement)
      .map((link) => ({ labelKey: link.labelKey, href: link.path })),
  );
}
