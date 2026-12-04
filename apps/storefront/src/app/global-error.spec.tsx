import { Button, defaultLocale } from "@fluxkit/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ErrorView } from "../components/status-views";
import { secondaryLinkButton } from "../components/styles";
import { findElements } from "../components/test-helpers";
import { themeConfig } from "../config/theme";
import en from "../messages/en/shell.json";
import uk from "../messages/uk/shell.json";
import GlobalError from "./global-error";

const { route } = vi.hoisted(() => ({ route: { pathname: "/" } }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
vi.mock("../lib/template-fonts", () => ({ templateFonts: [{ variable: "template-font" }] }));
vi.mock("../config/fonts", () => ({ fonts: [{ variable: "client-font" }] }));
vi.mock("../messages-overrides/en.json", () => ({
  default: { "error.title": "Client error title", "site.name": "Client store" },
}));

const enWithOverrides = { ...en, "error.title": "Client error title" };

describe("global error without the locale layout", () => {
  it.each([
    ["/en/catalog", "en", enWithOverrides],
    ["/uk/checkout", "uk", uk],
    ["/unknown/en", defaultLocale, { en: enWithOverrides, uk }[defaultLocale]],
  ] as const)("renders a localized document for %s", (pathname, locale, messages) => {
    route.pathname = pathname;
    const error = Object.assign(new Error("internal details"), { digest: "demo-reference" });
    const reset = vi.fn();
    const element = GlobalError({ error, reset });
    const html = renderToStaticMarkup(element);

    expect(html).toContain(
      `<html lang="${locale}" data-theme="${themeConfig.defaultMode}" class="template-font client-font">`,
    );
    expect(html).toContain("<body");
    expect(html).toContain(`<title>${messages["error.title"]}</title>`);
    expect(html).toContain(messages["error.description"]);
    expect(html).toContain(`>${messages["error.retry"]}</button>`);
    expect(html).toContain(
      `<a href="/${locale}" class="${secondaryLinkButton}">${messages["error.home"]}</a>`,
    );
    expect(html).toContain("demo-reference");
    expect(html).not.toContain(error.message);

    const [retry] = findElements(element, (node) => node.type === Button, [ErrorView]);
    (retry?.props.onClick as () => void)();
    expect(reset).toHaveBeenCalledOnce();
  });

  it("can re-fetch a failed layout and still render a non-Error throw", () => {
    const reset = vi.fn();
    const retry = vi.fn();
    const element = GlobalError({ error: null, reset, retry });
    const [button] = findElements(element, (node) => node.type === Button, [ErrorView]);
    (button?.props.onClick as () => void)();
    expect(retry).toHaveBeenCalledOnce();
    expect(reset).not.toHaveBeenCalled();
  });
});
