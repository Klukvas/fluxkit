import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The module boundary of the storefront's feature slices (`.dependency-cruiser.cjs`, the `storefront-*slice*` and
 * `storefront-*-entry-*` rules; discounts plan 4.1): exactly two app modules may import a slice, each only one file of it. The
 * generated registry reaches only `_feature/feature.ts` (the manifest); the generated controls entry reaches only
 * `_feature/controls.tsx`, and only through a dynamic `import()` (the lazy chunk). The REAL rule file runs over a scratch tree
 * with the same paths, so a rule edit that lets another module or file through (or blocks an allowed one) fails here.
 */
const repositoryRoot = join(import.meta.dirname, "..", "..", "..", "..");
const cruiser = join(
  repositoryRoot,
  "node_modules",
  "dependency-cruiser",
  "bin",
  "dependency-cruiser.mjs",
);
const SLICE = "apps/storefront/src/app/[locale]/(feature-alpha)/_feature";
const OTHER_SLICE = "apps/storefront/src/app/[locale]/(feature-beta)/_feature";

const REGISTRY = "apps/storefront/src/features/registry.generated.ts";
const CONTROLS_ENTRY = "apps/storefront/src/features/controls.generated.tsx";

/** The scratch files: path -> source. */
const files: Record<string, string> = {
  [`${SLICE}/feature.ts`]: "export const feature = { name: 'alpha' };\n",
  [`${SLICE}/controls.tsx`]: "export const controls = {};\n",
  [`${SLICE}/helpers.ts`]: "export const helper = 1;\n",
  // The two generated entries: each imports its one allowed file of a slice, and (refused) other files and import kinds.
  [REGISTRY]: [
    'import { feature } from "../app/[locale]/(feature-alpha)/_feature/feature";',
    'import { helper } from "../app/[locale]/(feature-alpha)/_feature/helpers";',
    'import { controls } from "../app/[locale]/(feature-alpha)/_feature/controls";',
    "export const all = [feature, helper, controls];",
    "",
  ].join("\n"),
  [CONTROLS_ENTRY]: [
    'import { controls } from "../app/[locale]/(feature-beta)/_feature/controls";',
    "export const all = [",
    '  { load: () => import("../app/[locale]/(feature-alpha)/_feature/controls") },',
    '  { load: () => import("../app/[locale]/(feature-alpha)/_feature/helpers") },',
    "  controls,",
    "];",
    "",
  ].join("\n"),
  // Refused: any other module, static or dynamic, a look-alike name in another folder, and another slice.
  "apps/storefront/src/features/controls.tsx":
    'import { controls } from "../app/[locale]/(feature-alpha)/_feature/controls";\nexport const all = controls;\n',
  "apps/storefront/src/components/cart-page.tsx":
    'export const load = () => import("../app/[locale]/(feature-alpha)/_feature/controls");\n',
  "apps/storefront/src/features/extra/controls.generated.tsx":
    'export const load = () => import("../../app/[locale]/(feature-alpha)/_feature/controls");\n',
  [`${OTHER_SLICE}/controls.tsx`]:
    'import { controls } from "../../(feature-alpha)/_feature/controls";\nexport const all = controls;\n',
};

let scratch = "";
let violations: { rule: string; from: string; to: string }[] = [];

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "storefront-slice-imports-"));
  writeFileSync(
    join(scratch, ".dependency-cruiser.cjs"),
    readFileSync(join(repositoryRoot, ".dependency-cruiser.cjs"), "utf8"),
  );
  writeFileSync(
    join(scratch, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { jsx: "react-jsx", moduleResolution: "bundler" } }),
  );
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), source);
  }
  const run = spawnSync(
    process.execPath,
    [cruiser, "--config", ".dependency-cruiser.cjs", "--output-type", "json", "apps"],
    { cwd: scratch, encoding: "utf8" },
  );
  const report = JSON.parse(run.stdout) as {
    summary: {
      totalCruised: number;
      violations: { rule: { name: string }; from: string; to: string }[];
    };
  };
  expect(report.summary.totalCruised, run.stderr).toBe(Object.keys(files).length);
  violations = report.summary.violations.map((violation) => ({
    rule: violation.rule.name,
    from: violation.from,
    to: violation.to,
  }));
}, 60_000);

afterAll(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
});

const lines = () =>
  violations.map((violation) => `${violation.rule}: ${violation.from} -> ${violation.to}`).sort();

describe("storefront slice imports (dependency-cruiser)", () => {
  it("lets the registry import a slice's manifest and the controls entry import a slice's controls lazily", () => {
    const allowed = [
      `${REGISTRY} -> ${SLICE}/feature.ts`,
      `${CONTROLS_ENTRY} -> ${SLICE}/controls.tsx`,
    ];
    expect(
      violations.filter((violation) => allowed.includes(`${violation.from} -> ${violation.to}`)),
    ).toEqual([]);
  });

  it("refuses any other file of a slice from the two entries, and a static import of controls", () => {
    expect(lines().filter((line) => line.includes(": apps/storefront/src/features/"))).toEqual(
      expect.arrayContaining([
        `storefront-registry-reaches-only-slice-manifests: ${REGISTRY} -> ${SLICE}/helpers.ts`,
        `storefront-registry-reaches-only-slice-manifests: ${REGISTRY} -> ${SLICE}/controls.tsx`,
        `storefront-controls-entry-reaches-only-slice-controls: ${CONTROLS_ENTRY} -> ${SLICE}/helpers.ts`,
        `storefront-controls-entry-imports-slice-controls-lazily: ${CONTROLS_ENTRY} -> ${OTHER_SLICE}/controls.tsx`,
      ]),
    );
  });

  it("refuses every other import of a slice, static or dynamic, and a slice importing another (the complete list)", () => {
    expect(lines()).toEqual(
      [
        `storefront-controls-entry-imports-slice-controls-lazily: ${CONTROLS_ENTRY} -> ${OTHER_SLICE}/controls.tsx`,
        `storefront-controls-entry-reaches-only-slice-controls: ${CONTROLS_ENTRY} -> ${SLICE}/helpers.ts`,
        `storefront-reaches-slices-only-through-the-registry: apps/storefront/src/components/cart-page.tsx -> ${SLICE}/controls.tsx`,
        `storefront-reaches-slices-only-through-the-registry: apps/storefront/src/features/controls.tsx -> ${SLICE}/controls.tsx`,
        `storefront-reaches-slices-only-through-the-registry: apps/storefront/src/features/extra/controls.generated.tsx -> ${SLICE}/controls.tsx`,
        `storefront-registry-reaches-only-slice-manifests: ${REGISTRY} -> ${SLICE}/controls.tsx`,
        `storefront-registry-reaches-only-slice-manifests: ${REGISTRY} -> ${SLICE}/helpers.ts`,
        `storefront-slices-must-not-import-each-other: ${OTHER_SLICE}/controls.tsx -> ${SLICE}/controls.tsx`,
      ].sort(),
    );
  });
});
