// Writes the storefront's feature registry (plan docs/plans/2026-11-13-blog.md, E6; contract docs/contracts/README.md, "Feature
// extension points"): `apps/storefront/src/features/registry.generated.ts`, git-ignored, from the feature slices present on disk,
// `apps/storefront/src/app/[locale]/(feature-<name>)/_feature/feature.ts`. Next 16 with Turbopack has no glob import, so the one
// module that imports the slices is generated. Without a slice the registry is empty. Run by the storefront's `predev`,
// `prebuild`, `pretypecheck` and `pretest` scripts, so also inside the Docker build and after a feature's folders are deleted.
// It also writes the client entry of the slices' controls (discounts plan 4.1, contract docs/contracts/slots.md, "Feature
// control mounts"): `apps/storefront/src/features/controls.generated.tsx`, git-ignored, one lazy `import()` of
// `_feature/controls.tsx` per slice that has one (so each is a chunk of its own, loaded only while its feature is enabled).
//
// Usage: node scripts/generate-feature-registry.mjs [--app <dir>] [--out <file>] [--controls-out <file>]
// --app: the app router folder holding `[locale]` (default apps/storefront/src/app); --out: the registry to write (default
// apps/storefront/src/features/registry.generated.ts); --controls-out: the controls entry to write (default
// controls.generated.tsx next to --out). A file is rewritten only when its content changes. No dependency; plain Node 22.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const usage =
  "Usage: node scripts/generate-feature-registry.mjs [--app <dir>] [--out <file>] [--controls-out <file>]";
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The route group of a slice; the name follows `FEATURES_ENABLED` (packages/config/src/features.ts), at most 32 characters. */
const SLICE_GROUP = /^\(feature-([a-z][a-z0-9-]*)\)$/;
const MAX_FEATURE_NAME_LENGTH = 32;
/** Any route group that claims to be a slice: a malformed name must fail loudly, not be skipped. */
const SLICE_LIKE = /^\(feature-/;

/** The value after `name`; a missing value or another flag in its place is a usage error, never taken as a path. */
function option(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    console.error(`${name} needs a value.\n${usage}`);
    process.exit(2);
  }
  return value;
}

/**
 * The first URL segments of a slice's pages (`(feature-blog)/blog/[slug]/page.tsx` -> `blog`): every `page.tsx` outside the
 * private `_` folders, route groups skipped. A page at the slice's root or with a dynamic first segment is left out here
 * (`route-structure.spec.ts` refuses it).
 */
function pageSegments(sliceDir) {
  const segments = new Set();
  const walk = (directory, path) => {
    for (const entry of readdirSync(directory)) {
      const full = join(directory, entry);
      if (statSync(full).isDirectory()) {
        if (entry.startsWith("_")) continue;
        walk(full, /^\(.*\)$/.test(entry) ? path : [...path, entry]);
      } else if (entry === "page.tsx" && path[0] !== undefined && !path[0].startsWith("[")) {
        segments.add(path[0]);
      }
    }
  };
  walk(sliceDir, []);
  return [...segments].sort();
}

/**
 * The slices under `<appDir>/[locale]`, sorted by name, each with its pages' first segments; throws on a malformed group, a
 * slice without its manifest and two slices claiming the same first segment.
 */
function findSlices(appDir) {
  const localeDir = join(appDir, "[locale]");
  if (!existsSync(localeDir)) {
    throw new Error(
      `${localeDir} was not found: --app must be the app router folder holding [locale].`,
    );
  }
  const slices = [];
  for (const entry of readdirSync(localeDir).sort()) {
    if (!SLICE_LIKE.test(entry) || !statSync(join(localeDir, entry)).isDirectory()) continue;
    const name = SLICE_GROUP.exec(entry)?.[1];
    if (name === undefined || name.length > MAX_FEATURE_NAME_LENGTH) {
      throw new Error(
        `${join(localeDir, entry)}: a feature slice is "(feature-<name>)" with <name> a feature name of FEATURES_ENABLED (a-z, 0-9 and "-", starting with a letter, at most ${MAX_FEATURE_NAME_LENGTH} characters).`,
      );
    }
    const manifest = join(localeDir, entry, "_feature", "feature.ts");
    if (!existsSync(manifest)) {
      throw new Error(`${join(localeDir, entry)} has no manifest _feature/feature.ts.`);
    }
    const controls = join(localeDir, entry, "_feature", "controls.tsx");
    slices.push({
      name,
      manifest,
      controls: existsSync(controls) ? controls : null,
      segments: pageSegments(join(localeDir, entry)),
    });
  }
  const owners = new Map();
  for (const slice of slices) {
    for (const segment of slice.segments) {
      const owner = owners.get(segment);
      if (owner !== undefined) {
        throw new Error(
          `the slices "${owner}" and "${slice.name}" both have pages under /${segment}: a path segment belongs to one feature.`,
        );
      }
      owners.set(segment, slice.name);
    }
  }
  return slices;
}

/** The module specifier of `file` from `outFile`'s folder, without its extension. */
function specifierOf(outFile, file) {
  const path = relative(dirname(outFile), file)
    .split(sep)
    .join("/")
    .replace(/\.tsx?$/, "");
  return path.startsWith(".") ? path : `./${path}`;
}

/** The registry's source: one import per slice, in name order. Formatted as Prettier would (the file is lint-checked). */
function registrySource(slices, outFile) {
  const header = [
    "// GENERATED by scripts/generate-feature-registry.mjs from the feature slices on disk",
    "// (src/app/[locale]/(feature-<name>)/_feature/feature.ts). Do not edit; not committed (.gitignore).",
    'import type { RegisteredFeature } from "./types";',
  ];
  const imports = slices.map(
    (slice, index) =>
      `import { feature as feature${index} } from ${JSON.stringify(specifierOf(outFile, slice.manifest))};`,
  );
  const list =
    slices.length === 0
      ? "export const generatedFeatures: readonly RegisteredFeature[] = [];"
      : [
          "export const generatedFeatures: readonly RegisteredFeature[] = [",
          ...slices.flatMap((slice, index) => [
            "  {",
            `    folder: ${JSON.stringify(slice.name)},`,
            `    segments: ${JSON.stringify(slice.segments)},`,
            `    hasControls: ${String(slice.controls !== null)},`,
            `    feature: feature${index},`,
            "  },",
          ]),
          "];",
        ].join("\n");
  return `${[...header, ...imports].join("\n")}\n\n${list}\n`;
}

/**
 * The controls entry's source: one lazy loader per slice with `_feature/controls.tsx`, in name order. Only a dynamic `import()`:
 * a static import would put every slice's controls into every page that has a mount. A client module (the host that renders the
 * mounts is one). Formatted as Prettier would.
 */
function controlsSource(slices, outFile) {
  const withControls = slices.filter((slice) => slice.controls !== null);
  const header = [
    '"use client";',
    "",
    "// GENERATED by scripts/generate-feature-registry.mjs from the feature slices on disk",
    "// (src/app/[locale]/(feature-<name>)/_feature/controls.tsx). Do not edit; not committed (.gitignore).",
    'import type { GeneratedControlEntry } from "./control-types";',
  ];
  const list =
    withControls.length === 0
      ? "export const generatedControls: readonly GeneratedControlEntry[] = [];"
      : [
          "export const generatedControls: readonly GeneratedControlEntry[] = [",
          ...withControls.flatMap((slice) => [
            "  {",
            `    folder: ${JSON.stringify(slice.name)},`,
            `    load: () => import(${JSON.stringify(specifierOf(outFile, slice.controls))}),`,
            "  },",
          ]),
          "];",
        ].join("\n");
  return `${header.join("\n")}\n\n${list}\n`;
}

/** Writes `source` to `file` unless it already holds exactly that; true when it wrote. */
function writeIfChanged(file, source) {
  if (existsSync(file) && readFileSync(file, "utf8") === source) return false;
  mkdirSync(dirname(file), { recursive: true });
  // Written next to the target and renamed over it: turbo may run two storefront tasks (build and typecheck) at once, and
  // neither may read a half-written file.
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, source);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return true;
}

function main() {
  const appDir = option("--app") ?? join(repositoryRoot, "apps", "storefront", "src", "app");
  const outFile =
    option("--out") ??
    join(repositoryRoot, "apps", "storefront", "src", "features", "registry.generated.ts");
  const controlsOut = option("--controls-out") ?? join(dirname(outFile), "controls.generated.tsx");
  const slices = findSlices(appDir);
  const wroteRegistry = writeIfChanged(outFile, registrySource(slices, outFile));
  const wroteControls = writeIfChanged(controlsOut, controlsSource(slices, controlsOut));
  if (!wroteRegistry && !wroteControls) return;
  const names = slices.map((slice) =>
    slice.controls === null ? slice.name : `${slice.name} (controls)`,
  );
  console.log(
    `feature registry: ${names.length === 0 ? "no feature slices" : names.join(", ")} -> ${relative(process.cwd(), outFile)}, ${relative(process.cwd(), controlsOut)}`,
  );
}

try {
  main();
} catch (error) {
  console.error(`generate-feature-registry: ${error.message}`);
  process.exit(1);
}
