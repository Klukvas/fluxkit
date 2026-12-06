import type { Page } from "@playwright/test";

export async function contrastFailures(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const parse = (value: string): [number, number, number, number] | null => {
      const match = /rgba?\(([^)]+)\)/.exec(value);
      if (!match) return null;
      const parts = (match[1] as string)
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
    };
    const luminance = ([r, g, b]: number[]) => {
      const channel = (value: number) => {
        const scaled = value / 255;
        return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r ?? 0) + 0.7152 * channel(g ?? 0) + 0.0722 * channel(b ?? 0);
    };
    const ratio = (a: number[], b: number[]) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
      return (high + 0.05) / (low + 0.05);
    };
    const background = (element: Element | null): number[] => {
      for (let node = element; node !== null; node = node.parentElement) {
        const color = parse(getComputedStyle(node).backgroundColor);
        if (color && color[3] >= 0.99) return color;
      }
      return parse(getComputedStyle(document.body).backgroundColor) ?? [255, 255, 255, 1];
    };
    const hidden = (element: Element) => {
      for (let node: Element | null = element; node !== null; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) < 1)
          return true;
        if (node.matches(":disabled, [aria-disabled='true']")) return true;
      }
      const box = element.getBoundingClientRect();
      return box.width <= 1 || box.height <= 1;
    };
    const failures: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      const element = text.parentElement;
      if (element === null || seen.has(element) || (text.textContent ?? "").trim() === "") continue;
      seen.add(element);
      if (element.closest("script, style, noscript, svg, [data-nextjs-toast], nextjs-portal"))
        continue;
      if (hidden(element)) continue;
      const color = parse(getComputedStyle(element).color);
      if (!color) continue;
      const measured = ratio(color, background(element));
      if (measured < 4.5) {
        failures.push(
          `${measured.toFixed(2)} "${(text.textContent ?? "").trim().slice(0, 30)}" <${element.tagName.toLowerCase()} class="${element.className}">`,
        );
      }
    }
    for (const field of document.querySelectorAll(
      "input:not([type=hidden]):not([type=radio]), select, textarea",
    )) {
      if (hidden(field)) continue;
      const border = parse(getComputedStyle(field).borderTopColor);
      if (!border) continue;
      const measured = ratio(border, background(field.parentElement));
      if (measured < 3)
        failures.push(
          `${measured.toFixed(2)} border of <${field.tagName.toLowerCase()} name="${field.getAttribute("name") ?? ""}">`,
        );
    }
    return failures;
  });
}
