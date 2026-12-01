import type { Locale } from "@fluxkit/ui";
import { messagesByLocale } from "../messages";
import { enabledControls, NO_CONTROLS, type EnabledControls } from "./enabled-controls";
import { storefrontFeatures } from "./registry";
import { shellEnabledFeatures } from "./runtime.server";

/**
 * The feature controls of a page with a mount (the cart and the checkout; discounts plan 4.1), server code only. Without any
 * slice that has controls (the template without such a feature) nothing is read. The enabled state is the header's
 * (`shellEnabledFeatures`: an API that cannot be read means no control, a stale copy is used): a control shown for a feature
 * switched off since gets a `404` from its route, and the host then reads the config again and removes it.
 */
export async function pageControls(locale: Locale): Promise<EnabledControls> {
  if (!storefrontFeatures.some((feature) => (feature.controls ?? []).length > 0)) {
    return NO_CONTROLS;
  }
  return enabledControls(
    storefrontFeatures,
    await shellEnabledFeatures(),
    messagesByLocale[locale],
  );
}
