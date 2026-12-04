import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  guardSecretReads,
  secretNames,
  base,
  commit,
  manifest,
  removed,
  replaced,
  repository,
  run,
  runWithEnv,
  unchanged,
  write,
} from "./test-support/client-apply";

describe("client:apply policy and rollback (real script)", () => {
  it.each([
    "apps/storefront/src/proxy.ts",
    "apps/storefront/src/app/page.tsx",
    "apps/storefront/src/lib/cart-store.ts",
    "apps/storefront/src/config/arbitrary.ts",
    "apps/storefront/src/config/checkout.ts",
    "apps/storefront/src/components/checkout-page.tsx",
  ])("refuses non-design source writes with a policy diagnostic (%s)", (path) => {
    const repo = repository();
    write(repo, path);
    write(repo, `clients/sample/files/${path}`, "client");
    manifest(repo, { name: "sample", replaces: { [path]: base }, removes: { [removed]: base } });
    commit(repo);
    const result = run(repo, "sample");
    expect(result.output).toContain(
      `Refused replacement outside the replaceable allowlist: ${path}`,
    );
    expect(result.status).toBe(1);
  });

  it("allows replacing the checkout preference without opening other checkout files", () => {
    const path = "apps/storefront/src/config/checkout-preferences.ts";
    const repo = repository(false);
    write(repo, path);
    write(repo, `clients/sample/files/${path}`, "client");
    manifest(repo, { name: "sample", replaces: { [path]: base }, removes: { [removed]: base } });
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status, result.output).toBe(0);
    expect(readFileSync(join(repo, path), "utf8")).toBe("client");
  });

  it.each([
    "apps/storefront/src/components/cards/grid-card.tsx",
    "scripts/generate-existing.mjs",
    "seeds/src/coffee/new.ts",
    "seeds/assets/coffee/new.svg",
  ])("never overwrites an existing file or seed folder through new-only paths (%s)", (path) => {
    const repo = repository();
    if (path.startsWith("seeds/")) write(repo, path.replace("new.", "existing."));
    else write(repo, path);
    write(repo, `clients/sample/files/${path}`, "client");
    commit(repo);
    const result = run(repo, "sample");
    expect(result.output).toContain(
      path.startsWith("seeds/")
        ? "Refused new file in existing seed folder"
        : "new overlay path already exists",
    );
    expect(result.status).toBe(1);
    unchanged(repo);
  });

  it("allows new client components, cards, fonts, public assets, seeds, generators and client e2e", () => {
    const repo = repository();
    const paths = [
      "apps/storefront/src/components/client/fresh-hero.tsx",
      "apps/storefront/src/components/cards/new-card.tsx",
      "apps/storefront/public/new.svg",
      "apps/admin/public/favicon.svg",
      "seeds/src/new-data/index.ts",
      "seeds/assets/new-data/ice.svg",
      "scripts/generate-new.mjs",
      "apps/storefront/e2e/tests/client-home.e2e.ts",
    ];
    for (const path of paths) write(repo, `clients/sample/files/${path}`, "client");
    commit(repo);
    const result = run(repo, "sample");
    expect(result.output).toContain("Applied client sample");
    expect(result.status).toBe(0);
    for (const path of paths) expect(readFileSync(join(repo, path), "utf8")).toBe("client");
  });

  it.each([
    "apps/storefront/src/components/client/PACKAGE.JSON",
    "apps/storefront/public/.Env.local",
    "apps/storefront/public/DockERfile.client",
  ])("folds case for denied names (%s)", (path) => {
    const repo = repository();
    write(repo, `clients/sample/files/${path}`, "client");
    const result = run(repo, "sample", "--check");
    expect(result.output).toContain(`Refused denied path: ${path}`);
    expect(result.status).toBe(1);
    unchanged(repo);
  });

  it.each([
    "apps/storefront/public/сlient.svg",
    "apps/storefront/public/café.svg",
    "apps/storefront/public/a b.svg",
    "apps/storefront/public/a\nsecret.svg",
  ])("refuses unsafe names before scanning without echoing them (%s)", (path) => {
    const repo = repository();
    write(repo, `clients/sample/files/${path}`, "person@private.invalid");
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("Refused unsafe path:");
    expect(result.output).not.toContain(path);
    expect(result.output).not.toContain("private.invalid");
    expect(result.status).toBe(1);
  });

  it("rejects case collisions between overlay paths and manifest target components", () => {
    const repo = repository();
    // One physical overlay and a second spelling in the manifest work on either filesystem casing mode.
    manifest(repo, {
      name: "sample",
      replaces: { [replaced.replace("brand-overrides", "BRAND-OVERRIDES")]: base },
      removes: { [removed]: base },
    });
    const result = run(repo, "sample", "--check");
    expect(result.output).toContain("Refused case-insensitive overlay collision:");
    expect(result.status).toBe(1);
  });

  it("rejects case collisions with a different existing template path", () => {
    const repo = repository();
    write(repo, "apps/storefront/public/Logo.svg");
    write(repo, "clients/sample/files/apps/storefront/public/logo.svg", "client");
    const result = run(repo, "sample", "--check");
    expect(result.output).toContain("Refused case-insensitive template collision:");
    expect(result.status).toBe(1);
  });

  it.each(["spec only", "fixtures only"])(
    "requires header/footer fixture removal together with its spec (%s)",
    (kind) => {
      const repo = repository();
      const spec = "apps/storefront/src/components/header-footer-defaults.upstream.spec.tsx";
      const fixture = "apps/storefront/src/components/header-footer-defaults/header.uk.txt";
      write(repo, spec);
      write(repo, fixture);
      manifest(repo, {
        name: "sample",
        replaces: { [replaced]: base },
        removes: { [kind === "spec only" ? spec : fixture]: base },
      });
      const result = run(repo, "sample", "--check");
      expect(result.output).toContain("Refused partial header/footer removal:");
      expect(result.status).toBe(1);
    },
  );

  it("allows removal of all header/footer fixtures together with their design spec", () => {
    const repo = repository();
    const paths = [
      "apps/storefront/src/components/header-footer-defaults.upstream.spec.tsx",
      ...["header.uk", "header.en", "footer.uk", "footer.en"].map(
        (name) => `apps/storefront/src/components/header-footer-defaults/${name}.txt`,
      ),
    ];
    for (const path of paths) write(repo, path);
    manifest(repo, {
      name: "sample",
      replaces: { [replaced]: base },
      removes: Object.fromEntries(paths.map((path) => [path, base])),
    });
    commit(repo);
    expect(run(repo, "sample").status).toBe(0);
    for (const path of paths) expect(existsSync(join(repo, path))).toBe(false);
  });

  it.each(["grid-card.js", "grid-card.ts", "grid-card.jsx", "custom.tsx"])(
    "refuses a new card that shadows an existing module stem (%s)",
    (filename) => {
      const repo = repository();
      const path = `apps/storefront/src/components/cards/${filename}`;
      write(repo, "apps/storefront/src/components/cards/grid-card.tsx");
      write(repo, "apps/storefront/src/components/cards/custom.ts");
      write(repo, `clients/sample/files/${path}`, "client");
      const result = run(repo, "sample", "--check");
      expect(result.status).toBe(1);
      expect(result.output).toContain(`Refused card module shadowing: ${path}`);
      unchanged(repo);
    },
  );

  it.each([
    "node_modules/new.js",
    "dist/new.js",
    ".next/new.js",
    ".turbo/new.json",
    "coverage/new.txt",
    "new.tsbuildinfo",
    "x.tsbuildinfo/new.txt",
    "y-findings.json/new.txt",
    "test-results/new.txt",
    "playwright-report/new.html",
    "blob-report/new.zip",
    "new.log",
    "accessibility-findings.json",
    "third-party/new.txt",
    "var/new.txt",
    "infra/certs/new.txt",
    "infra/.smoke/new.txt",
    ".git/new.txt",
    ".github/new.txt",
    ".claude/new.txt",
  ])("refuses an overlay dropped by Docker (%s)", (suffix) => {
    const repo = repository();
    const path = `apps/storefront/public/${suffix}`;
    write(repo, `clients/sample/files/${path}`, "client");
    const result = run(repo, "sample", "--check");
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/Refused (?:Docker-ignored|denied) path:/);
    expect(result.output).toContain(path);
    unchanged(repo);
  });

  it("allows removal of the brand defaults spec while keeping brand validation", () => {
    const repo = repository();
    const path = "apps/storefront/src/config/brand-defaults.upstream.spec.ts";
    write(repo, path);
    manifest(repo, { name: "sample", replaces: { [replaced]: base }, removes: { [path]: base } });
    commit(repo);
    expect(run(repo, "sample").status).toBe(0);
    expect(existsSync(join(repo, path))).toBe(false);
  });

  it.each(secretNames)(
    "refuses secret filenames in overlay paths before reading (%s)",
    (filename) => {
      const repo = repository();
      const path = `apps/storefront/public/${filename}`;
      write(repo, `clients/sample/files/${path}`, "unread fixture");
      const preload = guardSecretReads(repo);
      const result = runWithEnv(repo, "sample", ["--check", "--all"], {
        NODE_OPTIONS: `--import=${preload}`,
      });
      expect(result.status).toBe(1);
      expect(result.output).toContain(`Refused denied path: ${path}`);
      expect(result.output).not.toContain("forbidden fixture was opened");
      unchanged(repo);
    },
  );

  it.each(["copy", "remove", "marker"])(
    "rolls back bytes and created directories after a late %s failure",
    (phase) => {
      const repo = repository();
      chmodSync(join(repo, replaced), 0o755);
      // As root the read-only mode is not enforced by the OS; the fault injection and restoration still run.
      chmodSync(join(repo, `clients/sample/files/${replaced}`), 0o444);
      chmodSync(join(repo, removed), 0o751);
      // Test-only Node preload faults the actual filesystem operation AFTER its write, including a partial marker.
      // No failure-injection setting is added to the production script.
      const preload = join(repo, "fail-operation.mjs");
      writeFileSync(
        preload,
        `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const phase = ${JSON.stringify(phase)};
      const operation = phase === "copy" ? "copyFileSync" : phase === "remove" ? "unlinkSync" : "writeFileSync";
      const original = fs[operation]; let failed = false;
      fs[operation] = (...args) => { const result = original(...args);
        if (!failed && (phase !== "marker" || String(args[0]).endsWith(".fluxkit-client"))) {
          failed = true; throw new Error("test-only late failure");
        } return result; };
      syncBuiltinESMExports();`,
      );
      commit(repo);
      const before = treeBytes(repo);
      const result = runWithEnv(repo, "sample", [], { NODE_OPTIONS: `--import=${preload}` });
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        "Apply failed; all original files restored and newly created files/directories removed.",
      );
      expect(result.output.trim().split("\n")).toHaveLength(1);
      expect(treeBytes(repo)).toEqual(before);
      expect(statSync(join(repo, replaced)).mode & 0o777).toBe(0o755);
      expect(statSync(join(repo, removed)).mode & 0o777).toBe(0o751);
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" })).toBe(
        "",
      );
      unchanged(repo);
    },
  );

  it.each([{ args: ["--all"] }, { args: ["--unknown"] }, { args: ["--check", "--check"] }])(
    "returns usage error 2 for %j",
    ({ args }) => {
      const repo = repository();
      expect(run(repo, undefined, ...args).status).toBe(2);
      unchanged(repo);
    },
  );
});

function treeBytes(repo: string, directory = ""): Record<string, string> {
  return Object.fromEntries(
    readdirSync(join(repo, directory), { withFileTypes: true })
      .filter((entry) => entry.name !== ".git")
      .flatMap((entry): [string, string][] => {
        const path = directory ? `${directory}/${entry.name}` : entry.name;
        return entry.isDirectory()
          ? [[`${path}/`, "directory"], ...Object.entries(treeBytes(repo, path))]
          : [[path, readFileSync(join(repo, path)).toString("base64")]];
      }),
  );
}
