import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ProductRowSection } from "../config/home";
import type { HomeSectionResult } from "../lib/home-data";
import { summary } from "../lib/test-fixtures";
import { HomeSections } from "./home-sections";
import { deferred, sentinelTranslator } from "./test-helpers";

vi.mock("./cards/custom", () => ({
  customCards: {
    grid: {
      Card: () => <article className="p-8">Custom card</article>,
      listClassName: "grid grid-cols-1",
      maxEagerImages: 1,
    },
  },
}));

it("waits for custom cards instead of streaming a skeleton with unrelated geometry", async () => {
  const row: ProductRowSection = {
    kind: "productRow",
    id: "products",
    titleKey: "home.newProducts.title",
    limit: 8,
    source: { sort: "newest" },
  };
  const products = deferred<HomeSectionResult>();
  let shellReady = false;
  const pending = renderToReadableStream(
    <HomeSections
      sections={[row]}
      context={{ locale: "uk", t: sentinelTranslator(), imageHosts: [] }}
      load={() => products.promise}
    />,
  ).then((stream) => {
    shellReady = true;
    return stream;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const readyBeforeProducts = shellReady;
  products.resolve({
    status: "ok",
    data: { kind: "productRow", products: [summary("one")], exponent: 2 },
  });
  const html = await new Response(await pending).text();
  expect(readyBeforeProducts).toBe(false);
  expect(html).toContain("Custom card");
  expect(html).not.toContain('aria-busy="true"');
  expect(html).not.toContain("aspect-square");
});
