"use client";

/** TEST FIXTURE: the controls of the control-only fixture slice (`feature.ts`). */
import type { FeatureControlProps, FeatureControls } from "../../../../../control-types";

function Stamp({ mount, t, disabled }: FeatureControlProps) {
  return (
    <p data-stamp={mount} data-disabled={disabled ? "true" : "false"}>
      {t("features.stamp.label")}
    </p>
  );
}

export const controls: FeatureControls = { "cart.code": Stamp, "checkout.code": Stamp };
