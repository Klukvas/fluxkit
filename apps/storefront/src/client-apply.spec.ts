import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Manifest,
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

  it.each(["template", "coverage", "dist", "node-modules", "third-party"])(
    "validates reserved and Docker-ignored client names (%s)",
    (name) => {
      const repo = repository(false);
      client(repo, name);
      const result = run(repo, name, "--check");
      expect(result.status).toBe(name === "node-modules" ? 0 : 1);
      if (name === "template") expect(result.output).toContain("reserved");
      else if (name !== "node-modules") expect(result.output).toContain("Docker-ignored path");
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
    "apps/storefront/src/components/shop-pages-demo-copy.upstream.spec.tsx",
    "apps/storefront/e2e/tests/shop-pages-demo-copy.e2e.ts",
  ])("allows removing the template demo delivery copy pin (%s)", (path) => {
    const repo = repository();
    write(repo, path);
    manifest(repo, { name: "sample", replaces: { [replaced]: base }, removes: { [path]: base } });
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status, result.output).toBe(0);
    expect(existsSync(join(repo, path))).toBe(false);
  });

  it.each([
    "apps/storefront/src/components/shop-pages.spec.tsx",
    "apps/storefront/e2e/tests/shop-pages.e2e.ts",
  ])("does not allow removing the structural shop pages test (%s)", (path) => {
    const repo = repository();
    write(repo, path);
    manifest(repo, { name: "sample", replaces: { [replaced]: base }, removes: { [path]: base } });
    const result = run(repo, "sample", "--check");
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `Refused removal outside the design-pinning allowlist: ${path}`,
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
});
