import { createTranslator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { messagesByLocale } from "../messages";
import { initialOrderListState } from "../lib/order-store";
import { AccountOrders, AccountOrdersView } from "./account-orders";
import { I18nProvider } from "./i18n-provider";

const searchParams = new Promise<URLSearchParams>(() => {});
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    throw searchParams;
  },
}));
vi.mock("./account-gate", () => ({
  AccountGate: ({ children }: { children: () => ReactNode }) => children(),
}));

it("renders the same order cards while the query suspends as while the list loads", () => {
  const shop = { currency: "UAH", exponent: 2 };
  const messages = messagesByLocale.en;
  const t = createTranslator(messages, "en");
  const loadingHtml = renderToString(
    <AccountOrdersView
      t={t}
      locale="en"
      state={initialOrderListState}
      page={1}
      shop={shop}
      onRetry={vi.fn()}
    />,
  );
  const suspendedHtml = renderToString(
    <I18nProvider locale="en" messages={messages}>
      <AccountOrders shop={shop} />
    </I18nProvider>,
  );
  expect(suspendedHtml).toContain(loadingHtml);
  expect(suspendedHtml).toContain(messages["account.orders.loading"]);
  expect(suspendedHtml.match(/h-6 w-40/g)).toHaveLength(3);
});
