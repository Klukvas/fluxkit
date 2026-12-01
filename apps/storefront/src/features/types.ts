/**
 * The storefront slice of an optional feature (plan docs/plans/2026-11-13-blog.md, E5 to E7; contract
 * `docs/contracts/README.md`, "Feature extension points"): a route group `app/[locale]/(feature-<name>)/` whose private
 * `_feature/feature.ts` exports `feature: StorefrontFeature`. Only `features/registry.generated.ts` imports a manifest. A manifest
 * imports nothing but these types, the storefront's constants and its own messages: the registry feeds the messages, the
 * header and the footer, so anything heavier would be in every page (and an import of those back would be a cycle).
 *
 * A slice has pages (with their layout), controls (discounts plan 4.1: `_feature/controls.tsx`, client components rendered at
 * the named mounts of `control-mounts.ts`), or both. A control-only slice has no layout and no page: nothing of it routes.
 */
import type { Locale } from "@fluxkit/ui";
import type { CatalogOutcome, FeatureCall, ReadOptions } from "../lib/store-data";
import type { FeatureControlMount } from "./control-mounts";

/** Where a feature's link shows: after the header's configured links, or in the footer (`docs/contracts/header-footer.md`). */
export type FeatureLinkPlacement = "header" | "footer";

export interface FeatureNavigationLink {
  placement: FeatureLinkPlacement;
  /** A key of the feature's own messages (`features.<name>.`). */
  labelKey: string;
  /** A plain storefront path without the locale, one of the slice's pages (`/blog`). */
  path: string;
}

/**
 * A page of the sitemap: a plain storefront path without the locale; `lastModified` an ISO date when known. `locales`: the
 * locales the page exists in (a post written in some languages only), listed and linked as alternates in those alone;
 * absent, every locale.
 */
export interface FeatureSitemapPage {
  path: string;
  lastModified?: string;
  locales?: readonly Locale[];
}

/** The reads of one feature (`StoreData.featureRead` bound to its name): never served from the last-good copy. */
export interface FeatureData {
  read<T>(operation: string, call: FeatureCall<T>, read?: ReadOptions): Promise<CatalogOutcome<T>>;
}

export interface FeatureSitemapContext {
  /** The locale the sitemap reads the API in (the default locale); each path is then listed once per locale. */
  locale: Locale;
  data: FeatureData;
}

export interface StorefrontFeature {
  /** The feature name of `FEATURES_ENABLED` and `GET /store/config` `features`; equal to the slice folder's `<name>`. */
  name: string;
  /** The header and footer links to the slice's own pages; none when absent (a control-only slice has no page to link). */
  navigation?: readonly FeatureNavigationLink[];
  /**
   * The slice's public pages for `/sitemap.xml`, asked only while the feature is enabled. A failed read throws: a silently
   * short sitemap would hide pages. Absent: the slice lists no page.
   */
  sitemap?(context: FeatureSitemapContext): Promise<readonly FeatureSitemapPage[]>;
  /**
   * The mounts `_feature/controls.tsx` supplies a control for, each once; required exactly when that file exists (the
   * registry checks both). The host loads the controls module only while the feature is enabled.
   */
  controls?: readonly FeatureControlMount[];
  /**
   * The slice's texts per locale, flat keys under `features.<name>.` only, the same keys in every locale: the content of
   * `_feature/messages/<locale>.json` (the release check of `next.config.ts` reads those files). Merged after the area files and
   * before a fork's extras and overrides, so a fork overrides them like any upstream text.
   */
  messages: Readonly<Record<Locale, Readonly<Record<string, string>>>>;
}

/**
 * A registry entry: the slice folder's `<name>`, the first path segments of its pages and whether it has
 * `_feature/controls.tsx` (all from the generator, read from disk), and its manifest.
 */
export interface RegisteredFeature {
  folder: string;
  segments: readonly string[];
  hasControls: boolean;
  feature: StorefrontFeature;
}
