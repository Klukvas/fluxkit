import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../components/i18n-provider";
import { SessionProvider } from "../components/session-provider";
import type { GeneratedControlEntry } from "./control-types";
import { FeatureControls } from "./controls";
import { NO_CONTROLS, type EnabledControls } from "./enabled-controls";

/** The control-only fixture slice (`fixtures/app/[locale]/(feature-stamp)`), as the generated entry would list it. */
function stampEntries(): { entries: GeneratedControlEntry[]; load: ReturnType<typeof vi.fn> } {
  const load = vi.fn(() => import("./fixtures/app/[locale]/(feature-stamp)/_feature/controls"));
  return { entries: [{ folder: "stamp", load }], load };
}

const stampEnabled: EnabledControls = {
  features: [{ name: "stamp", mounts: ["cart.code", "checkout.code"] }],
  messages: { "features.stamp.label": "Stamp" },
};

function page(children: ReactNode): ReactNode {
  return (
    <I18nProvider locale="en" messages={{ "site.name": "Shop" }}>
      <SessionProvider locale="en">{children}</SessionProvider>
    </I18nProvider>
  );
}

/** The fully loaded markup, without React's Suspense boundary comments (`<!--$-->`), which are no elements. */
async function prerendered(children: ReactNode): Promise<string> {
  const { prelude } = await prerender(page(children));
  return (await new Response(prelude).text()).replace(/<!--[^>]*-->/g, "");
}

describe("feature control host (discounts plan 4.1)", () => {
  it("renders nothing at all, not even a wrapper, and loads no module while no feature with a control is enabled", () => {
    const { entries, load } = stampEntries();
    expect(
      renderToStaticMarkup(
        page(<FeatureControls mount="cart.code" controls={NO_CONTROLS} entries={entries} />),
      ),
    ).toBe("");
    // Enabled, but for another mount only.
    expect(
      renderToStaticMarkup(
        page(
          <FeatureControls
            mount="checkout.code"
            controls={{ ...stampEnabled, features: [{ name: "stamp", mounts: ["cart.code"] }] }}
            entries={entries}
          />,
        ),
      ),
    ).toBe("");
    expect(load).not.toHaveBeenCalled();
  });

  it("loads an enabled feature's controls lazily and renders its control at the mount with the feature's texts and the lock", async () => {
    const { entries, load } = stampEntries();
    const html = await prerendered(
      <FeatureControls mount="checkout.code" controls={stampEnabled} entries={entries} disabled />,
    );
    expect(load).toHaveBeenCalledTimes(1);
    // The control's own markup only: the host adds no element of its own.
    expect(html).toBe('<p data-stamp="checkout.code" data-disabled="true">Stamp</p>');
  });

  it("renders a feature whose module lacks the mount as nothing", async () => {
    const entries: GeneratedControlEntry[] = [
      { folder: "stamp", load: () => Promise.resolve({ controls: {} }) },
    ];
    expect(
      await prerendered(
        <FeatureControls mount="cart.code" controls={stampEnabled} entries={entries} />,
      ),
    ).toBe("");
  });
});
