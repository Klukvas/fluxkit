import { Button } from "@fluxkit/ui";
import { describe, expect, it, vi } from "vitest";
import { ErrorView } from "../../components/status-views";
import { findElements, sentinelTranslator } from "../../components/test-helpers";
import LocaleError from "./error";

vi.mock("../../components/i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", t: sentinelTranslator(), messages: {} }),
}));

function pressRetry(element: ReturnType<typeof LocaleError>): void {
  const [button] = findElements(element, (node) => node.type === Button, [ErrorView]);
  (button?.props.onClick as () => void)();
}

describe("route error boundary below the locale layout", () => {
  const error = Object.assign(new Error("internal details"), { digest: "demo-reference" });

  it("re-fetches the failed server render when Next passes retry", () => {
    const reset = vi.fn();
    const retry = vi.fn();
    pressRetry(LocaleError({ error, reset, retry }));
    expect(retry).toHaveBeenCalledOnce();
    expect(reset).not.toHaveBeenCalled();
  });

  it("falls back to reset when no retry is given", () => {
    const reset = vi.fn();
    pressRetry(LocaleError({ error, reset }));
    expect(reset).toHaveBeenCalledOnce();
  });
});
