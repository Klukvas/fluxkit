import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  renameSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { locales } from "@fluxkit/ui";
import { afterEach, describe, expect, it } from "vitest";
import { feature as fixtureFeature } from "./fixtures/app/[locale]/(feature-notebook)/_feature/feature";
import { feature as stampFeature } from "./fixtures/app/[locale]/(feature-stamp)/_feature/feature";
import { generatedControls } from "./controls.generated";
import { generatedFeatures } from "./registry.generated";
import { featureNavigation, featureRegistryProblems, storefrontFeatures } from "./registry";
import type { RegisteredFeature, StorefrontFeature } from "./types";

const generator = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "scripts",
  "generate-feature-registry.mjs",
);
const realApp = join(import.meta.dirname, "..", "app");
const fixtureApp = join(import.meta.dirname, "fixtures", "app");

const scratch: string[] = [];
afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function scratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "storefront-registry-"));
  scratch.push(directory);
  return directory;
}

function generate(appDir: string, outFile: string, controlsOut = `${outFile}.controls.tsx`) {
  return spawnSync(
    process.execPath,
    [generator, "--app", appDir, "--out", outFile, "--controls-out", controlsOut],
    { encoding: "utf8" },
  );
}

describe("feature registry generator (scripts/generate-feature-registry.mjs, plan E6)", () => {
  it("writes an empty registry when no slice is on disk", () => {
    const appDir = scratchDirectory();
    mkdirSync(join(appDir, "[locale]", "(site)"), { recursive: true });
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    const result = generate(appDir, outFile);
    expect(result.status, result.stderr).toBe(0);
    const source = readFileSync(outFile, "utf8");
    expect(source).toContain("export const generatedFeatures: readonly RegisteredFeature[] = [];");
    expect(source).not.toMatch(/import \{ feature/);
    const controls = readFileSync(`${outFile}.controls.tsx`, "utf8");
    expect(controls.startsWith('"use client";\n')).toBe(true);
    expect(controls).toContain(
      "export const generatedControls: readonly GeneratedControlEntry[] = [];",
    );
    expect(controls).not.toContain("import(");
  });

  it("lists every slice with _feature/controls.tsx in the controls entry, as a lazy import(), and marks it in the registry", async () => {
    const appDir = scratchDirectory();
    for (const name of ["notebook", "stamp"]) {
      cpSync(
        join(fixtureApp, "[locale]", `(feature-${name})`),
        join(appDir, "[locale]", `(feature-${name})`),
        {
          recursive: true,
        },
      );
    }
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    const controlsOut = join(dirname(outFile), "controls.generated.tsx");
    const result = generate(appDir, outFile, controlsOut);
    expect(result.status, result.stderr).toBe(0);
    const controls = readFileSync(controlsOut, "utf8");
    // A dynamic import only: the controls are a chunk of their own, loaded while the feature is enabled.
    expect(controls).toContain('load: () => import("../');
    expect(controls).toContain('(feature-stamp)/_feature/controls")');
    expect(controls).not.toContain("(feature-notebook)");
    expect(controls).not.toMatch(/^import [^t]/m);
    const loaded = (await import(outFile)) as { generatedFeatures: RegisteredFeature[] };
    expect(
      loaded.generatedFeatures.map((entry) => [entry.folder, entry.segments, entry.hasControls]),
    ).toEqual([
      ["notebook", ["notebook"], false],
      ["stamp", [], true],
    ]);
  });

  it("imports each slice's manifest, in name order, and the registry it writes loads", async () => {
    const appDir = scratchDirectory();
    const slice = join(fixtureApp, "[locale]", "(feature-notebook)");
    cpSync(slice, join(appDir, "[locale]", "(feature-notebook)"), { recursive: true });
    cpSync(slice, join(appDir, "[locale]", "(feature-atlas)"), { recursive: true });
    renameSync(
      join(appDir, "[locale]", "(feature-atlas)", "notebook"),
      join(appDir, "[locale]", "(feature-atlas)", "atlas"),
    );
    // Its type imports (`./types`) are erased, so the registry loads from anywhere.
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    const result = generate(appDir, outFile);
    expect(result.status, result.stderr).toBe(0);
    const source = readFileSync(outFile, "utf8");
    expect(source.indexOf("(feature-atlas)")).toBeLessThan(source.indexOf("(feature-notebook)"));
    const loaded = (await import(outFile)) as { generatedFeatures: RegisteredFeature[] };
    expect(loaded.generatedFeatures.map((entry) => entry.folder)).toEqual(["atlas", "notebook"]);
    // The first path segments of each slice's pages, read from disk (private folders and groups skipped).
    expect(loaded.generatedFeatures.map((entry) => entry.segments)).toEqual([
      ["atlas"],
      ["notebook"],
    ]);
    expect(loaded.generatedFeatures.map((entry) => entry.feature.name)).toEqual([
      "notebook",
      "notebook",
    ]);
    // The copy named "atlas" still says "notebook": the registry check refuses it.
    expect(featureRegistryProblems(loaded.generatedFeatures)).toContain(
      "the manifest of (feature-atlas) is named \"notebook\": a slice's name is its folder's",
    );
  });

  it("refuses two slices with pages under the same first path segment, naming both", () => {
    const appDir = scratchDirectory();
    const slice = join(fixtureApp, "[locale]", "(feature-notebook)");
    cpSync(slice, join(appDir, "[locale]", "(feature-notebook)"), { recursive: true });
    cpSync(slice, join(appDir, "[locale]", "(feature-atlas)"), { recursive: true });
    const result = generate(appDir, join(scratchDirectory(), "registry.generated.ts"));
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /the slices "atlas" and "notebook" both have pages under \/notebook: a path segment belongs to one feature/,
    );
  });

  it("leaves an unchanged registry file alone (no rebuild or reload for nothing)", () => {
    const appDir = scratchDirectory();
    mkdirSync(join(appDir, "[locale]"), { recursive: true });
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    expect(generate(appDir, outFile).status).toBe(0);
    const before = statSync(outFile).mtimeMs;
    writeFileSync(join(appDir, "unrelated.txt"), "x");
    expect(generate(appDir, outFile).status).toBe(0);
    expect(statSync(outFile).mtimeMs).toBe(before);
  });

  it("fails, naming the folder, on a slice without its manifest and on a malformed slice name", () => {
    const noManifest = scratchDirectory();
    mkdirSync(join(noManifest, "[locale]", "(feature-notes)", "notes"), { recursive: true });
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    const missing = generate(noManifest, outFile);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/\(feature-notes\) has no manifest _feature\/feature\.ts/);

    const badName = scratchDirectory();
    mkdirSync(join(badName, "[locale]", "(feature-Notes)", "_feature"), { recursive: true });
    const refused = generate(badName, outFile);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/\(feature-Notes\): a feature slice is "\(feature-<name>\)"/);
  });

  it("is what the app's registry and controls entry were generated from: the slices of src/app", () => {
    const outFile = join(scratchDirectory(), "registry.generated.ts");
    const controlsOut = join(dirname(outFile), "controls.generated.tsx");
    execFileSync(process.execPath, [
      generator,
      "--app",
      realApp,
      "--out",
      outFile,
      "--controls-out",
      controlsOut,
    ]);
    const relativePaths = (source: string) =>
      source.replace(/(from |import\()"[^"]*\/app\//g, '$1"');
    expect(
      relativePaths(readFileSync(join(import.meta.dirname, "registry.generated.ts"), "utf8")),
    ).toBe(relativePaths(readFileSync(outFile, "utf8")));
    expect(
      relativePaths(readFileSync(join(import.meta.dirname, "controls.generated.tsx"), "utf8")),
    ).toBe(relativePaths(readFileSync(controlsOut, "utf8")));
  });
});

/** A manifest built on the fixture's, with changes. */
function manifest(changes: Partial<StorefrontFeature> = {}): StorefrontFeature {
  return { ...fixtureFeature, ...changes };
}

describe("feature registry checks (features/registry.ts)", () => {
  it("accepts the fixture slice and the control-only fixture slice", () => {
    expect(
      featureRegistryProblems([
        { folder: "notebook", segments: ["notebook"], hasControls: false, feature: fixtureFeature },
        { folder: "stamp", segments: [], hasControls: true, feature: stampFeature },
      ]),
    ).toEqual([]);
  });

  it("refuses an unknown or repeated control mount, controls without their file and the reverse, and a slice with neither pages nor controls", () => {
    const stamp = (changes: Partial<StorefrontFeature>, hasControls = true): RegisteredFeature => ({
      folder: "stamp",
      segments: [],
      hasControls,
      feature: { ...stampFeature, ...changes },
    });
    expect(
      featureRegistryProblems([
        stamp({ controls: ["cart.code", "cart.code", "header.code" as "cart.code"] }),
      ]),
    ).toEqual([
      'feature "stamp": the control mount "cart.code" is listed twice',
      'feature "stamp": "header.code" is not a control mount (cart.code, checkout.code)',
    ]);
    expect(featureRegistryProblems([stamp({}, false)])).toEqual([
      'feature "stamp" names controls (cart.code, checkout.code) but has no _feature/controls.tsx',
    ]);
    const withoutControls: StorefrontFeature = { name: "stamp", messages: stampFeature.messages };
    expect(featureRegistryProblems([{ ...stamp({}), feature: withoutControls }])).toEqual([
      'feature "stamp" has _feature/controls.tsx but its manifest names no control mount',
    ]);
    expect(featureRegistryProblems([{ ...stamp({}, false), feature: withoutControls }])).toEqual([
      'feature "stamp" has neither a page nor a control',
    ]);
    // A control-only slice has no page to link or list.
    expect(
      featureRegistryProblems([
        stamp({
          navigation: [{ placement: "footer", labelKey: "features.stamp.label", path: "/stamp" }],
        }),
      ]),
    ).toEqual([
      'feature "stamp": link "/stamp" is not under one of the slice\'s own pages (it has none)',
    ]);
  });

  it("refuses a manifest named unlike its folder, a name twice, messages outside the namespace, empty or uneven", () => {
    const problems = featureRegistryProblems([
      { folder: "notes", segments: ["notes"], hasControls: false, feature: fixtureFeature },
      { folder: "notebook", segments: ["notebook"], hasControls: false, feature: fixtureFeature },
      {
        folder: "notebook",
        segments: ["notebook"],
        hasControls: false,
        feature: manifest({
          messages: {
            uk: {
              "features.notebook.nav": "Нотатник",
              "site.name": "x",
              "features.notebook.": "y",
            },
            en: { "features.notebook.nav": " " },
          },
        }),
      },
    ]);
    expect(problems).toEqual(
      expect.arrayContaining([
        "the manifest of (feature-notes) is named \"notebook\": a slice's name is its folder's",
        'feature "notebook" is registered twice',
        'feature "notebook": uk message "site.name" is outside its namespace "features.notebook."',
        'feature "notebook": uk message "features.notebook." is outside its namespace "features.notebook."',
        'feature "notebook": en message "features.notebook.nav" must be a non-empty string',
        'feature "notebook": the en messages do not have the same keys as the uk ones',
      ]),
    );
  });

  it("refuses a link that is not a plain path of one of the slice's own pages, an unknown label and a repeated link", () => {
    const problems = featureRegistryProblems([
      {
        folder: "notebook",
        segments: ["notebook"],
        hasControls: false,
        feature: manifest({
          navigation: [
            { placement: "header", labelKey: "features.notebook.nav", path: "https://example.com" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/catalog" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook?page=2" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook#top" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook/a b" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook/\u0007" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook/../cart" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/notebook//x" },
            { placement: "header", labelKey: "features.notebook.nav", path: "/" },
            { placement: "footer", labelKey: "nav.cart", path: "/notebook" },
            { placement: "footer", labelKey: "features.notebook.nav", path: "/notebook" },
          ],
        }),
      },
    ]);
    const notAPath = (path: string) =>
      `feature "notebook": link "${path}" is not a storefront path "/<segment>..." without query, fragment, spaces or dot segments`;
    expect(problems).toEqual([
      notAPath("https://example.com"),
      'feature "notebook": link "/catalog" is not under one of the slice\'s own pages (/notebook)',
      notAPath("/notebook?page=2"),
      notAPath("/notebook#top"),
      notAPath("/notebook/a b"),
      notAPath("/notebook/\u0007"),
      notAPath("/notebook/../cart"),
      notAPath("/notebook//x"),
      notAPath("/"),
      'feature "notebook": link "/notebook": message key "nav.cart" is not among its uk messages',
      'feature "notebook": link "/notebook": message key "nav.cart" is not among its en messages',
      'feature "notebook": footer link "/notebook" is listed twice',
    ]);
  });

  it("gives the links of the enabled slices only, per place, in registry order", () => {
    const atlas = manifest({
      name: "atlas",
      navigation: [{ placement: "footer", labelKey: "features.atlas.nav", path: "/atlas" }],
    });
    const features = [atlas, fixtureFeature];
    expect(featureNavigation(features, [], "header")).toEqual([]);
    expect(featureNavigation(features, ["notebook"], "header")).toEqual([
      { labelKey: "features.notebook.nav", href: "/notebook" },
    ]);
    expect(featureNavigation(features, ["notebook", "atlas"], "footer")).toEqual([
      { labelKey: "features.atlas.nav", href: "/atlas" },
      { labelKey: "features.notebook.nav", href: "/notebook" },
    ]);
  });

  it("lists exactly the generated slices with controls in the controls entry, each module supplying exactly its manifest's mounts", async () => {
    expect(generatedControls.map((entry) => entry.folder)).toEqual(
      generatedFeatures.filter((entry) => entry.hasControls).map((entry) => entry.folder),
    );
    for (const entry of generatedControls) {
      const manifestOf = generatedFeatures.find((registered) => registered.folder === entry.folder);
      const module = await entry.load();
      expect(Object.keys(module.controls).sort(), entry.folder).toEqual(
        [...(manifestOf?.feature.controls ?? [])].sort(),
      );
    }
  });

  it("registers the generated slices of the app, each manifest's messages equal to its message files (the release check reads those)", () => {
    expect(storefrontFeatures).toEqual(generatedFeatures.map((entry) => entry.feature));
    for (const { folder, feature } of generatedFeatures) {
      for (const locale of locales) {
        const file = join(
          realApp,
          "[locale]",
          `(feature-${folder})`,
          "_feature",
          "messages",
          `${locale}.json`,
        );
        expect(feature.messages[locale], file).toEqual(JSON.parse(readFileSync(file, "utf8")));
      }
    }
    for (const locale of locales) {
      const file = join(
        fixtureApp,
        "[locale]",
        "(feature-notebook)",
        "_feature",
        "messages",
        `${locale}.json`,
      );
      expect(fixtureFeature.messages[locale]).toEqual(JSON.parse(readFileSync(file, "utf8")));
    }
  });
});
