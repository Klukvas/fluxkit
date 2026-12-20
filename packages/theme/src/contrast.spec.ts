import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  adminTokens,
  brandOverridesFile,
  adminOverridesFile,
  storefrontTokens,
} from "./theme-run.testing.js";
import { parseTokenBlocks, themeSelectors, tokenBlock } from "./token-blocks.js";

// WCAG 2.x contrast (https://www.w3.org/TR/WCAG21/#dfn-contrast-ratio), pure code, no dependency.
// Text/background pairs use 6-digit hex; the overlay scrim alone uses 8-digit hex with alpha. Unsupported formats fail loudly.
// The pairs are checked on the EFFECTIVE values (`theme-run.testing.ts`): the storefront's `tokens.css` plus its fork-owned
// overrides in every mode it renders, and the admin's `tokens.css`, the storefront overrides (light rule) and its own
// fork-owned overrides (light only, ADR 0047),
// so a fork's palette in either overrides file is checked like the template's.
const tokensCss = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");
const lightTokens = tokenBlock(parseTokenBlocks(tokensCss), themeSelectors.light).tokens;

function colorValues(tokens: Map<string, string>): Map<string, string> {
  return new Map([...tokens].filter(([name]) => name.startsWith("--fk-color-")));
}

function channel(value: number): number {
  const scaled = value / 255;
  return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) {
    throw new Error(
      `Unsupported color format "${hex}": use a 6-digit hex color in tokens.css and the overrides files`,
    );
  }
  const [r, g, b] = [match[1], match[2], match[3]].map((part) =>
    channel(Number.parseInt(part as string, 16)),
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Browser-style sRGB alpha blend BEFORE converting the resulting channels to linear luminance.
function scrimmedLuminance(scrim: string, surface: string): number {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(scrim);
  if (!match) throw new Error(`Unsupported scrim format "${scrim}": use #rrggbbaa`);
  luminance(surface); // Validate the opaque surface with the same strict parser as the contrast pairs.
  const alpha = Number.parseInt(match[2] as string, 16) / 255;
  const blended = [0, 2, 4].map((offset) => {
    const overlayChannel = Number.parseInt((match[1] as string).slice(offset, offset + 2), 16);
    const surfaceChannel = Number.parseInt(surface.slice(offset + 1, offset + 3), 16);
    return channel(overlayChannel * alpha + surfaceChannel * (1 - alpha));
  });
  const [r, g, b] = blended as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

// The derived `primary-hover` utility of `tailwind.css`: `color-mix(in oklab, primary 85%, foreground)` (colour review C6).
// OKLab per https://bottosson.github.io/posts/oklab/, pure code; the result is clamped and rounded to a 6-digit hex.
const hoverPrimaryShare = 0.85;

function hexChannels(hex: string): [number, number, number] {
  luminance(hex); // The same strict 6-digit parser as the pairs.
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
}

function toLinear(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

function toOklab(hex: string): [number, number, number] {
  const [r, g, b] = hexChannels(hex).map(toLinear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([lightness, a, b]: [number, number, number]): string {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${linear
    .map((value) => Math.round(Math.min(1, Math.max(0, fromLinear(value))) * 255))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
}

function mixOklab(first: string, second: string, firstShare: number): string {
  const [a, b] = [toOklab(first), toOklab(second)];
  return fromOklab(
    a.map((value, index) => value * firstShare + (b[index] as number) * (1 - firstShare)) as [
      number,
      number,
      number,
    ],
  );
}

const textMinimum = 4.5;
const nonTextMinimum = 3;

// [foreground token, background token, minimum ratio]
const pairs: [string, string, number][] = [
  ["foreground", "background", textMinimum],
  ["primary-foreground", "primary", textMinimum],
  // Text on a danger fill (the cart count badge of the storefront header, 2026-11-02).
  ["danger-foreground", "danger", textMinimum],
  ["muted-foreground", "muted", textMinimum],
  ["danger", "background", textMinimum],
  ["success", "background", textMinimum],
  ["warning", "background", textMinimum],
  ["ring", "background", nonTextMinimum],
  ["danger", "muted", textMinimum],
  ["success", "muted", textMinimum],
  ["warning", "muted", textMinimum],
  // Used by components, once missing from this list (review M3): a rebrand could break them unnoticed.
  ["muted-foreground", "background", textMinimum],
  ["foreground", "muted", textMinimum],
  // Selected and current marks are an ink fill with page-coloured text: option chips, the current page and step (colour review C7).
  ["background", "foreground", textMinimum],
  ["ring", "muted", nonTextMinimum],
  ["primary", "background", nonTextMinimum],
  ["primary", "muted", nonTextMinimum],
  // WCAG 1.4.11: the border that identifies an input, textarea, select or checkbox. `border` stays decorative.
  ["border-input", "background", nonTextMinimum],
  ["border-input", "muted", nonTextMinimum],
  // The accent pair (plan 2026-11-08-design-changeability.md, T2): checked unconditionally, not only when the class scan below
  // finds a use, because the token is reserved for client code a fork adds (the banner `accent` tone is its one use upstream).
  ["accent-foreground", "accent", textMinimum],
  ["accent", "background", nonTextMinimum],
  ["accent", "muted", nonTextMinimum],
  // The free-shipping progress fill on its track (`.fk-progress` in `@fluxkit/ui/motion.css`, colour review C9).
  ["success", "border", nonTextMinimum],
];

// Pairs components use on purpose WITHOUT a contrast requirement, each with its reason.
const decorative: [string, string, string][] = [
  [
    "border",
    "background",
    "outline of cards, badges, buttons and dividers: the content is identified by its text, not by the line",
  ],
  ["border", "muted", "outline of cards and alerts"],
  // The card frame colour (`--fk-color-border-card`) is the text colour upstream; a fork may quiet it down to the `border` grey.
  [
    "border-card",
    "background",
    "outline of product, order and blog cards, category tiles and banner cards: a surface is identified by its content, not by the line",
  ],
  ["border-card", "muted", "outline of the `Card` surface"],
];

describe("contrast helper", () => {
  it("matches the WCAG reference values", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("mixes in OKLab like the browser's color-mix", () => {
    // Values of the colour review C6 (template light primary toward its ink).
    const mixed = hexChannels(mixOklab("#db3b18", "#2b1a12", hoverPrimaryShare));
    hexChannels("#be381a").forEach((expected, index) => {
      expect(Math.abs((mixed[index] as number) - expected) * 255).toBeLessThanOrEqual(1);
    });
    expect(mixOklab("#123456", "#abcdef", 1)).toBe("#123456");
  });

  it("rejects color formats it cannot parse", () => {
    expect(() => luminance("rgb(1 2 3)")).toThrow(/Unsupported color format/);
    expect(() => luminance("#fff")).toThrow(/Unsupported color format/);
  });
});

const effectiveSets: [string, Map<string, string>][] = [
  ...Object.entries(storefrontTokens).map(
    ([mode, tokens]) => [`storefront ${mode}`, tokens] as [string, Map<string, string>],
  ),
  ["admin (light)", adminTokens],
];

describe("token contrast (WCAG 2.x) on the effective values", () => {
  it("reads both overrides files of this run", () => {
    expect(brandOverridesFile).toMatch(/brand-overrides\.css$/);
    expect(adminOverridesFile).toMatch(/admin-overrides\.css$/);
  });

  for (const [theme, tokens] of effectiveSets) {
    const values = colorValues(tokens);
    for (const [foreground, background, minimum] of pairs) {
      it(`${theme}: ${foreground} on ${background} is at least ${minimum}:1`, () => {
        const foregroundValue = values.get(`--fk-color-${foreground}`);
        const backgroundValue = values.get(`--fk-color-${background}`);
        expect(foregroundValue, `--fk-color-${foreground} is not defined`).toBeDefined();
        expect(backgroundValue, `--fk-color-${background} is not defined`).toBeDefined();
        const ratio = contrastRatio(foregroundValue as string, backgroundValue as string);
        expect(ratio, `${foregroundValue} on ${backgroundValue}`).toBeGreaterThanOrEqual(minimum);
      });
    }
    it(`${theme}: the primary hover mix keeps its label at 4.5:1 and its edge at 3:1 on the page`, () => {
      const [primary, foreground, label, page] = [
        "primary",
        "foreground",
        "primary-foreground",
        "background",
      ].map((name) => values.get(`--fk-color-${name}`) as string);
      const hover = mixOklab(primary as string, foreground as string, hoverPrimaryShare);
      expect(contrastRatio(label as string, hover), `${label} on ${hover}`).toBeGreaterThanOrEqual(
        textMinimum,
      );
      expect(contrastRatio(hover, page as string), `${hover} on ${page}`).toBeGreaterThanOrEqual(
        nonTextMinimum,
      );
    });
  }
});

describe("overlay scrim dimming on the effective values", () => {
  it("blends in sRGB and refuses unsupported formats", () => {
    expect(scrimmedLuminance("#00000080", "#ffffff")).toBeCloseTo(luminance("#7f7f7f"), 10);
    for (const scrim of ["#000000", "#0008", "rgba(0, 0, 0, 0.5)"]) {
      expect(() => scrimmedLuminance(scrim, "#ffffff")).toThrow(/Unsupported scrim format/);
    }
    expect(() => scrimmedLuminance("#00000080", "#fff")).toThrow(/Unsupported color format/);
    // The former dark-mode foreground/50 backdrop washes out the dark page.
    expect(scrimmedLuminance("#fff3e380", "#1f130d")).toBeGreaterThan(luminance("#1f130d"));
  });

  for (const [theme, tokens] of effectiveSets) {
    it(`${theme}: dims both surfaces and retains 15–35% of the lighter surface luminance`, () => {
      const required = (name: string): string => {
        const value = tokens.get(`--fk-color-${name}`);
        if (value === undefined) throw new Error(`${theme}: --fk-color-${name} is not defined`);
        return value;
      };
      const scrim = required("scrim");
      const surfaces = [required("background"), required("foreground")];
      for (const surface of surfaces) {
        expect(
          scrimmedLuminance(scrim, surface),
          `${theme}: scrim over ${surface}`,
        ).toBeLessThanOrEqual(luminance(surface));
      }
      const lighter = surfaces.reduce((first, second) =>
        luminance(first) >= luminance(second) ? first : second,
      );
      const retained = scrimmedLuminance(scrim, lighter) / luminance(lighter);
      expect(retained).toBeGreaterThanOrEqual(0.15);
      expect(retained).toBeLessThanOrEqual(0.35);
    });
  }
});

// Every foreground/background pair the components use must be listed above (or be decorative with a reason). Found by reading
// the class strings of packages/ui, apps/storefront and apps/admin: in a string with a `bg-<token>` the pair is (text/border/outline/ring
// token, that background); without one it is the page `background`. A pair of a token with itself (a selected option's
// primary border on a primary fill) has no contrast to measure.
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const scannedRoots = ["packages/ui/src", "apps/storefront/src", "apps/admin/src"];
const colorTokens = [...colorValues(lightTokens).keys()].map((name) =>
  name.replace("--fk-color-", ""),
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) && !/\.spec\.tsx?$/.test(entry) ? [full] : [];
  });
}

/** What the scanner found in one source: the pairs, split by use, and colour classes it cannot measure. */
export interface UsedPairs {
  /** `text-<token>`: the token colours text, so its pair needs 4.5:1. */
  text: Set<string>;
  /** `border-`, `outline-` or `ring-<token>`: a non-text edge, 3:1. */
  nonText: Set<string>;
  /** Colour classes with an opacity modifier (`bg-primary/90`): their real colour is a mix this scan cannot measure. */
  translucent: Set<string>;
}

/** Exported for its own test below. */
export function usedPairs(source: string, tokens: readonly string[]): UsedPairs {
  const used: UsedPairs = { text: new Set(), nonText: new Set(), translucent: new Set() };
  // One map lookup per class: the scan reads every string literal of three apps, and comparing each class with every
  // `${prefix}-${token}` (built anew each time) made it slow enough to time out on a busy CI runner. The name before an
  // opacity modifier is matched exactly, so `muted-foreground` is never read as `muted`.
  const tokenByClass = new Map<string, string>(
    ["text", "border", "outline", "ring", "bg"].flatMap((prefix) =>
      tokens.map((token) => [`${prefix}-${token}`, token] as const),
    ),
  );
  const read = (classes: string[], prefix: string): string[] =>
    classes.flatMap((name) => {
      const bare = name.split(":").pop() as string;
      if (!bare.startsWith(`${prefix}-`)) return [];
      const slash = bare.indexOf("/");
      const token = tokenByClass.get(slash === -1 ? bare : bare.slice(0, slash));
      if (token === undefined) return [];
      // `bg-primary/90` was read as `bg-primary` once, and the lighter hover it paints fell below AA unseen (colour review C11).
      if (slash !== -1) used.translucent.add(name);
      return [token];
    });
  for (const match of source.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
    const classes = (match[2] as string).split(/\s+/);
    const texts = read(classes, "text");
    const edges = ["border", "outline", "ring"].flatMap((prefix) => read(classes, prefix));
    const backgrounds = read(classes, "bg");
    for (const [foregrounds, target] of [
      [texts, used.text],
      [edges, used.nonText],
    ] as const) {
      for (const foreground of foregrounds) {
        for (const background of backgrounds.length === 0 ? ["background"] : backgrounds) {
          if (foreground !== background) target.add(`${foreground} on ${background}`);
        }
      }
    }
  }
  return used;
}

describe("pairs the components use", () => {
  const key = ([foreground, background]: readonly [string, string, ...unknown[]]): string =>
    `${foreground} on ${background}`;
  // A text use needs a pair checked at the text minimum; a non-text use any listed pair or a decorative one.
  const coveredText = new Set(pairs.filter(([, , minimum]) => minimum >= textMinimum).map(key));
  const coveredNonText = new Set([...pairs.map(key), ...decorative.map(key)]);

  const sorted = (found: Set<string>): string[] => [...found].sort();

  it("reads class strings (the scanner itself)", () => {
    const mixed = usedPairs(
      `"bg-muted text-muted-foreground hover:border-danger/50 text-sm"`,
      colorTokens,
    );
    expect(sorted(mixed.text)).toEqual(["muted-foreground on muted"]);
    expect(sorted(mixed.nonText)).toEqual(["danger on muted"]);
    expect(sorted(mixed.translucent)).toEqual(["hover:border-danger/50"]);
    const page = usedPairs(`"text-foreground outline-ring"`, colorTokens);
    expect(sorted(page.text)).toEqual(["foreground on background"]);
    expect(sorted(page.nonText)).toEqual(["ring on background"]);
    expect(page.translucent.size).toBe(0);
    const self = usedPairs(`"bg-primary border-primary"`, colorTokens);
    expect([...self.text, ...self.nonText]).toEqual([]);
    expect(
      sorted(usedPairs(`"bg-primary enabled:hover:bg-primary/90"`, colorTokens).translucent),
    ).toEqual(["enabled:hover:bg-primary/90"]);
  });

  it("checks text uses at the text minimum (primary as text is not covered by its 3:1 edge pair)", () => {
    const found = usedPairs(`"bg-muted text-primary"`, colorTokens);
    expect(sorted(found.text)).toEqual(["primary on muted"]);
    expect(coveredNonText.has("primary on muted")).toBe(true);
    expect(coveredText.has("primary on muted")).toBe(false);
  });

  it("keeps the derived hover mix of tailwind.css in step with this spec", () => {
    const tailwindCss = readFileSync(
      fileURLToPath(new URL("./tailwind.css", import.meta.url)),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(tailwindCss).toContain(
      `--color-primary-hover: color-mix( in oklab, var(--fk-color-primary) ${String(hoverPrimaryShare * 100)}%, var(--fk-color-foreground) );`,
    );
  });

  it("scans every root with at least one source file (a renamed folder must not drop out silently)", () => {
    for (const root of scannedRoots) {
      expect(sourceFiles(join(repoRoot, root)).length, root).toBeGreaterThan(0);
    }
  });

  it("finds the pairs of the real components", () => {
    const scans = scannedRoots.flatMap((root) =>
      sourceFiles(join(repoRoot, root)).map((file) => ({
        file: file.slice(repoRoot.length),
        found: usedPairs(readFileSync(file, "utf8"), colorTokens),
      })),
    );
    const text = new Set(scans.flatMap(({ found }) => [...found.text]));
    const nonText = new Set(scans.flatMap(({ found }) => [...found.nonText]));
    expect(text.has("foreground on background")).toBe(true);
    expect(text.has("muted-foreground on background")).toBe(true);
    expect(nonText.has("border-input on background")).toBe(true);
    expect(
      scans.flatMap(({ file, found }) => [...found.translucent].map((name) => `${file}: ${name}`)),
      "an opacity modifier on a colour token paints a mix no pair checks: use a token or a derived utility of tailwind.css",
    ).toEqual([]);
    expect(
      [...text].filter((pair) => !coveredText.has(pair)),
      "text uses: add these pairs to `pairs` at the text minimum",
    ).toEqual([]);
    expect(
      [...nonText].filter((pair) => !coveredNonText.has(pair)),
      "add these pairs to `pairs` (with a minimum) or to `decorative` (with a reason)",
    ).toEqual([]);
  });
});

it("admin current navigation item: foreground on muted is at least 4.5:1", () => {
  expect(
    contrastRatio(
      adminTokens.get("--fk-color-foreground") as string,
      adminTokens.get("--fk-color-muted") as string,
    ),
  ).toBeGreaterThanOrEqual(4.5);
});
