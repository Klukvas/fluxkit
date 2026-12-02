import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Manifest,
  guardSecretReads,
  secretNames,
  added,
  base,
  baseBytes,
  client,
  commit,
  git,
  manifest,
  removed,
  replaced,
  repository,
  run,
  runWithEnv,
  unchanged,
  write,
} from "./test-support/client-apply";

describe("client:apply (real script, disposable repositories)", () => {
  it.each([undefined, ""])(
    "does nothing for an unset/empty name (%s), even in a dirty applied tree",
    (name) => {
      const repo = repository();
      write(repo, ".fluxkit-client", "previous\n");
      expect(run(repo, name).status).toBe(0);
      expect(readFileSync(join(repo, replaced), "utf8")).toBe(baseBytes);
    },
  );

  it.each(["unknown", "Bad Name", "../sample", "sample--two", "sample-", "/sample"])(
    "refuses unknown or malformed names (%s), listing known clients",
    (name) => {
      const repo = repository();
      const result = run(repo, name);
      expect(result.status).toBe(1);
      expect(result.output).toContain("Known clients: sample");
      unchanged(repo);
    },
  );

  it.each(["untracked", "tracked", "staged"])("refuses a %s dirty tree", (kind) => {
    const repo = repository();
    write(repo, kind === "tracked" ? removed : "dirty.txt");
    if (kind === "tracked") write(repo, removed, "changed");
    if (kind === "staged") git(repo, "add", "dirty.txt");
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain("must be clean");
    expect(existsSync(join(repo, added))).toBe(false);
  });

  it("applies bytes, new files and removals, writes the name, then refuses a second apply", () => {
    const repo = repository();
    expect(run(repo, "sample").status).toBe(0);
    expect(readFileSync(join(repo, replaced), "utf8")).toBe("client\n");
    expect(readFileSync(join(repo, added), "utf8")).toBe("new\n");
    expect(existsSync(join(repo, removed))).toBe(false);
    expect(readFileSync(join(repo, ".fluxkit-client"), "utf8")).toBe("sample\n");
    const second = run(repo, "sample");
    expect(second.status).toBe(1);
    expect(second.output).toContain("second apply is refused");
    expect(run(repo, "sample", "--check").status).toBe(1);
  });

  it("works without .git (Docker context) and --check never writes", () => {
    const repo = repository(true, false);
    expect(run(repo, "sample", "--check").status).toBe(0);
    unchanged(repo);
    expect(run(repo, "sample").status).toBe(0);
  });

  it("reports drift without echoing unverified manifest blobs", () => {
    const repo = repository();
    write(repo, replaced, "upstream changed\n");
    rmSync(join(repo, removed));
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain(replaced);
    expect(result.output).toContain(removed);
    expect(result.output).not.toContain(base.blob);
    expect(result.output).toContain(`${replaced} (see client.json)`);
    expect(result.output).toContain(`${removed} (see client.json)`);
    expect(result.output).toContain("git merge-file");
    expect(readFileSync(join(repo, replaced), "utf8")).toBe("upstream changed\n");
    expect(existsSync(join(repo, added))).toBe(false);
    expect(existsSync(join(repo, ".fluxkit-client"))).toBe(false);
  });

  it("refuses an unlisted overlay path that already exists", () => {
    const repo = repository();
    write(repo, added, "already here\n");
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain("new overlay path already exists");
    expect(readFileSync(join(repo, replaced), "utf8")).toBe(baseBytes);
    expect(readFileSync(join(repo, added), "utf8")).toBe("already here\n");
  });

  const deniedPaths = [
    ...[
      "/absolute",
      "C:/absolute",
      "apps/storefront/src/../escape.ts",
      "apps\\storefront\\src\\escape.ts",
      "apps/storefront/src/./escape.ts",
    ].map((path) => ({ path, reason: "unsafe path" })),
    ...[
      "apps/storefront/src/package.json",
      "package.json",
      "pnpm-lock.yaml",
      "apps/storefront/src/pnpm-lock.yaml",
      ".github/workflows/ci.yml",
      "apps/storefront/src/.github/workflows/ci.yml",
      "Dockerfile",
      "Dockerfile.client",
      "apps/storefront/src/Dockerfile.client",
      ".env",
      ".env.local",
      "apps/storefront/src/.env.example",
      "apps/api/drizzle/0000.sql",
      "packages/core/src/index.ts",
      "scripts/client-apply.mjs",
      "scripts/client-scan.mjs",
    ].map((path) => ({ path, reason: "denied path" })),
    ...[
      "README.md",
      "scripts/third-party-notices.mjs.extra",
      "apps/admin/src/config/brand.ts",
      "apps/storefront/e2e/tests/guest-purchase.e2e.ts",
      "apps/storefront/src/fork-marker.upstream.spec.ts",
      "apps/admin/src/arbitrary.upstream.spec.ts",
    ].map((path) => ({ path, reason: "allowlist" })),
  ];
  it.each(deniedPaths)("refuses a replacement path: $path", ({ path, reason }) => {
    const repo = repository();
    // Keep the valid client intact; add only the forbidden record and its bytes.
    if (reason !== "unsafe path" && !path.includes(".env")) {
      write(repo, path);
      write(repo, `clients/sample/files/${path}`, "client");
    }
    manifest(repo, {
      name: "sample",
      replaces: { [replaced]: base, [path]: base },
      removes: { [removed]: base },
    });
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `Refused ${reason === "allowlist" ? "replacement outside the replaceable allowlist" : reason}:`,
    );
    unchanged(repo);
  });

  it.each(deniedPaths)("refuses a removal path: $path", ({ path, reason }) => {
    const repo = repository();
    if (reason !== "unsafe path" && !path.includes(".env")) write(repo, path);
    manifest(repo, {
      name: "sample",
      replaces: { [replaced]: base },
      removes: { [removed]: base, [path]: base },
    });
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `Refused ${reason === "allowlist" ? "removal outside the design-pinning allowlist" : reason}:`,
    );
    unchanged(repo);
  });

  it.each([".env.example", "package.json", "outside.txt"])(
    "validates unlisted overlay files (%s)",
    (path) => {
      const repo = repository();
      const target = path === "outside.txt" ? path : `apps/storefront/src/${path}`;
      write(repo, `clients/sample/files/${target}`, "refused");
      commit(repo);
      const result = run(repo, "sample");
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        path === "outside.txt"
          ? "Refused write outside the client file allowlists:"
          : "Refused denied path:",
      );
      unchanged(repo);
    },
  );

  it.each(["overlay file", "overlay parent", "target file", "target parent", "client folder"])(
    "refuses symlinks in a %s",
    (kind) => {
      const repo = repository();
      const paths: Record<string, string> = {
        "overlay file": `clients/sample/files/${replaced}`,
        "overlay parent": "clients/sample/files/apps/storefront/src/config/fonts",
        "target file": replaced,
        "target parent": "apps/storefront/src",
        "client folder": "clients/sample",
      };
      const path = paths[kind];
      if (path === undefined) throw new Error("missing fixture path");
      rmSync(join(repo, path), { recursive: true, force: true });
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      symlinkSync("/nonexistent-client-apply-target", join(repo, path));
      commit(repo);
      const result = run(repo, "sample");
      expect(result.status).toBe(1);
      expect(result.output).toContain("Refused symlink:");
      expect(existsSync(join(repo, ".fluxkit-client"))).toBe(false);
    },
  );

  it("allows explicitly listed design removals but never bypasses the denylist", () => {
    const repo = repository();
    const e2e = "apps/storefront/e2e/tests/design-a.e2e.ts";
    const upstream = "apps/storefront/src/config/slots.upstream.spec.ts";
    write(repo, e2e);
    write(repo, upstream);
    manifest(repo, {
      name: "sample",
      replaces: { [replaced]: base },
      removes: { [e2e]: base, [upstream]: base },
    });
    commit(repo);
    expect(run(repo, "sample").status).toBe(0);
    expect(existsSync(join(repo, e2e))).toBe(false);
    expect(existsSync(join(repo, upstream))).toBe(false);
    const denied = repository();
    manifest(denied, {
      name: "sample",
      replaces: {},
      removes: { "packages/core/bad.upstream.spec.ts": base },
    });
    commit(denied);
    expect(run(denied, "sample").output).toContain(
      "Refused denied path: packages/core/bad.upstream.spec.ts",
    );
  });

  it.each([
    ["missing overlay", "Missing overlay file for replaced path:"],
    ["overlap", "Path is both replaced and removed:"],
    ["invalid hash", "Invalid base record for"],
    ["invalid blob", "Invalid base record for"],
    ["wrong name", "Invalid clients/sample/client.json:"],
    ["invalid map", "Invalid clients/sample/client.json:"],
    ["invalid JSON", "Cannot parse clients/sample/client.json:"],
  ])("refuses a malformed manifest (%s)", (kind, diagnostic) => {
    const repo = repository();
    const value: Manifest = {
      name: "sample",
      replaces: { [replaced]: base },
      removes: { [removed]: base },
    };
    if (kind === "missing overlay") rmSync(join(repo, `clients/sample/files/${replaced}`));
    if (kind === "overlap") value.removes = { [replaced]: base };
    if (kind === "invalid hash") value.replaces = { [replaced]: { ...base, sha256: "wrong" } };
    if (kind === "invalid blob") value.replaces = { [replaced]: { ...base, blob: "wrong" } };
    if (kind === "wrong name") value.name = "other";
    manifest(repo, value);
    if (kind === "invalid map")
      write(repo, "clients/sample/client.json", '{"name":"sample","replaces":[],"removes":{}}');
    if (kind === "invalid JSON") write(repo, "clients/sample/client.json", "invalid");
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain(diagnostic);
    unchanged(repo);
  });

  it.each([0, 1, 2])("--check --all checks %i clients without applying", (count) => {
    const repo = repository(false);
    if (count > 0) client(repo);
    if (count > 1) client(repo, "second");
    write(repo, "clients/reference-only/README.md", "No manifest; not a client.\n");
    commit(repo);
    const result = run(repo, "ignored", "--check", "--all");
    expect(result.status).toBe(0);
    expect(result.output).toContain(`(${count} client`);
    unchanged(repo);
  });

  it("--check --all accepts an absent clients directory and rejects a drifted client", () => {
    const empty = repository(false);
    expect(run(empty, undefined, "--check", "--all").status).toBe(0);
    const repo = repository();
    client(repo, "second");
    manifest(
      repo,
      {
        name: "second",
        replaces: { [replaced]: { ...base, sha256: "a".repeat(64) } },
        removes: {},
      },
      "second",
    );
    commit(repo);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.status).toBe(1);
    expect(result.output).toContain("Client second has template drift");
    unchanged(repo);
  });

  it("rejects a well-formed blob id that does not hash the current base bytes", () => {
    const repo = repository();
    manifest(repo, {
      name: "sample",
      replaces: { [replaced]: { ...base, blob: "a".repeat(40) } },
      removes: { [removed]: base },
    });
    const result = run(repo, "sample", "--check");
    expect(result.output).toContain(`Manifest blob mismatch: ${replaced}`);
    expect(result.status).toBe(1);
    unchanged(repo);
  });

  it("--check accepts unrelated tracked and untracked dirt without writing", () => {
    const repo = repository();
    write(repo, "unrelated.txt", "before");
    commit(repo);
    write(repo, "unrelated.txt", "after");
    write(repo, "untracked.txt", "untracked");
    expect(run(repo, "sample", "--check").status).toBe(0);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    expect(readFileSync(join(repo, "unrelated.txt"), "utf8")).toBe("after");
    unchanged(repo);
  });

  it.each([
    "apps/storefront/src/proxy.ts",
    "apps/storefront/src/app/page.tsx",
    "apps/storefront/src/lib/cart-store.ts",
    "apps/storefront/src/config/arbitrary.ts",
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
      chmodSync(join(repo, `clients/sample/files/${replaced}`), 0o644);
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
