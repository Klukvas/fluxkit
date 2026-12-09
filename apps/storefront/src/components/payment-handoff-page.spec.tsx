import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PaymentReturn } from "../lib/payment-return";
import { PaymentHandoffView, type PaymentHandoffViewProps } from "./payment-handoff-page";
import { leftoverText, sentinelTranslator } from "./test-helpers";

vi.mock("./i18n-provider", () => ({
  useI18n: () => ({ locale: "uk", t: sentinelTranslator(), messages: {} }),
}));

const t = sentinelTranslator();
const guestEntry: PaymentReturn = {
  kind: "guest",
  number: "7K3M-9QX2",
  accessToken: "A".repeat(43),
  paymentId: "6f1c1d8e-5f0a-4f6e-9a0b-0c2f4b7d1a11",
};

type State = PaymentHandoffViewProps["state"];

function render(state: State, entry: PaymentReturn | null): string {
  return renderToStaticMarkup(<PaymentHandoffView t={t} state={state} entry={entry} />);
}

/** Elements filled with the primary colour: a class list holding `bg-primary` itself (not `hover:bg-primary/90`). */
function primaryCount(html: string): number {
  return [...html.matchAll(/class="([^"]*)"/g)].filter((match) =>
    (match[1] as string).split(/\s+/).includes("bg-primary"),
  ).length;
}

const allStates: State[] = [
  { kind: "loading" },
  { kind: "submitting" },
  { kind: "no_entry" },
  { kind: "not_found" },
  { kind: "unavailable" },
  { kind: "error" },
];

describe("PaymentHandoffView", () => {
  it.each(
    allStates.flatMap((state) => [
      [state.kind, state, guestEntry] as const,
      [state.kind, state, null] as const,
    ]),
  )(
    "%s: spacing comes from the theme's numeric scale only, inside one live region",
    (_name, state, entry) => {
      const html = render(state, entry);
      expect(html).not.toMatch(/\bpy-xl\b/);
      expect(html).not.toMatch(/\bspace-y-md\b/);
      expect(html).toContain('class="mx-auto flex max-w-lg flex-col gap-4"');
      expect(html.match(/role="status"/g)).toHaveLength(1);
      expect(html.match(/<h1[ >]/g)).toHaveLength(1);
      expect(leftoverText(html)).toBe("");
    },
  );

  it.each([
    ["error with the order", { kind: "error" }, guestEntry],
    ["error without the order", { kind: "error" }, null],
    ["unavailable with the order", { kind: "unavailable" }, guestEntry],
    ["unavailable without the order", { kind: "unavailable" }, null],
  ] as const)("%s: one primary action, retry is secondary", (_name, state, entry) => {
    const html = render(state, entry);
    expect(html).toContain("§payment.handoff.retry");
    expect(primaryCount(html)).toBe(1);
    expect(html).toMatch(
      /<button[^>]*class="[^"]*border-foreground[^"]*"[^>]*>§payment\.handoff\.retry/,
    );
  });

  it("shows no actions while the hand-off is working", () => {
    for (const state of [{ kind: "loading" }, { kind: "submitting" }] as const) {
      const html = render(state, guestEntry);
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("<button");
    }
  });

  it("keeps the order link before retry, and the home link after it", () => {
    const withOrder = render({ kind: "error" }, guestEntry);
    expect(withOrder.indexOf("§payment.return.backToOrder")).toBeLessThan(
      withOrder.indexOf("§payment.handoff.retry"),
    );
    const withoutOrder = render({ kind: "error" }, null);
    expect(withoutOrder.indexOf("§payment.handoff.retry")).toBeLessThan(
      withoutOrder.indexOf("§nav.home"),
    );
    expect(withoutOrder).toContain('href="/uk"');
  });
});
