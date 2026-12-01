import { useContext } from "react";
import { EnabledFeatureNamesContext } from "../layout/enabled-features";
import { canAccess } from "../permissions";
import { useSession } from "../session/session-context";
import type { AdminFeatureManifest } from "./manifest";
import { ADMIN_FEATURES } from "./registry";

/*
 * The admin order detail's link from a discount snapshot to its definition (discounts plan 11, PR 5): an extension point,
 * not an import of a slice. A feature names its sources in its manifest (`discountSources`); the order detail asks here.
 * The link shows only while the feature is enabled (`GET /admin/config` `features`) and the role may open the route; with
 * the feature off or its folder deleted the panel keeps the plain id.
 */

export interface DiscountSourceLink {
  href: string;
  /** A key of the feature's messages, loaded with the enabled feature. */
  labelKey: string;
}

export function discountSourceLink(
  snapshot: { source: string; sourceId: string },
  enabledFeatures: readonly string[],
  permissions: readonly string[] | null,
  features: readonly AdminFeatureManifest[] = ADMIN_FEATURES,
): DiscountSourceLink | null {
  if (snapshot.sourceId === "") return null;
  for (const feature of features) {
    if (!enabledFeatures.includes(feature.name)) continue;
    const entry = feature.discountSources?.find(
      (candidate) => candidate.source === snapshot.source,
    );
    if (entry === undefined) continue;
    const route = feature.routes.find((candidate) => candidate.id === entry.routeId);
    if (route === undefined || !canAccess(permissions, route.permission)) return null;
    return {
      href: route.path.replace(":id", encodeURIComponent(snapshot.sourceId)),
      labelKey: entry.labelKey,
    };
  }
  return null;
}

/** The link of the order's first discount snapshot for the signed-in admin, or `null`. */
export function useDiscountSourceLink(
  snapshot: { source: string; sourceId: string } | undefined,
): DiscountSourceLink | null {
  const enabled = useContext(EnabledFeatureNamesContext);
  const session = useSession();
  if (snapshot === undefined) return null;
  return discountSourceLink(snapshot, enabled, session.state.me?.permissions ?? null);
}
