/**
 * TEST FIXTURE of a CONTROL-ONLY feature slice (discounts plan 4.1; not routed: it lives outside `src/app`): no layout, no
 * page, one control per mount in `controls.tsx`. The specs of the control registry run on it.
 */
import type { StorefrontFeature } from "../../../../../types";
import en from "./messages/en.json";
import uk from "./messages/uk.json";

export const feature: StorefrontFeature = {
  name: "stamp",
  controls: ["cart.code", "checkout.code"],
  messages: { uk, en },
};
