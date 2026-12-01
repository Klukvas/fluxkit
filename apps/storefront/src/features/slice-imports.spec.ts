import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The module boundary of the storefront's feature slices (`.dependency-cruiser.cjs`, rule
 * `storefront-reaches-slices-only-through-the-registry`; discounts plan 4.1): exactly two app modules may import a slice, the
 * generated registry (manifests) and the generated controls entry (lazy controls). The REAL rule file runs over a scratch tree
 * with the same paths, so a rule edit that lets another module through (or blocks one of the two) fails here.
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

/** The scratch files: path -> source. */
const files: Record<string, string> = {
  [`${SLICE}/feature.ts`]: "export const feature = { name: 'alpha' };\n",
  [`${SLICE}/controls.tsx`]: "export const controls = {};\n",
  // Allowed: the two generated entries.
  "apps/storefront/src/features/registry.generated.ts":
    'import { feature } from "../app/[locale]/(feature-alpha)/_feature/feature";\nexport const all = [feature];\n',
  "apps/storefront/src/features/controls.generated.tsx":
    'export const all = [{ load: () => import("../app/[locale]/(feature-alpha)/_feature/controls") }];\n',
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

describe("storefront slice imports (dependency-cruiser)", () => {
  it("lets the generated registry and the generated controls entry import a slice", () => {
    const allowed = [
      "apps/storefront/src/features/registry.generated.ts",
      "apps/storefront/src/features/controls.generated.tsx",
    ];
    expect(violations.filter((violation) => allowed.includes(violation.from))).toEqual([]);
  });

  it("refuses every other import of a slice, static or dynamic, and a slice importing another", () => {
    expect(violations.map((violation) => `${violation.rule}: ${violation.from}`).sort()).toEqual(
      [
        "storefront-reaches-slices-only-through-the-registry: apps/storefront/src/components/cart-page.tsx",
        "storefront-reaches-slices-only-through-the-registry: apps/storefront/src/features/controls.tsx",
        "storefront-reaches-slices-only-through-the-registry: apps/storefront/src/features/extra/controls.generated.tsx",
        `storefront-slices-must-not-import-each-other: ${OTHER_SLICE}/controls.tsx`,
      ].sort(),
    );
  });
});
