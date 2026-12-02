import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// Exercise the real root script in disposable checkouts, as check-docs-fork.spec.ts does.
const script = fileURLToPath(new URL("../../../scripts/client-apply.mjs", import.meta.url));
const replaced = "packages/theme/src/brand-overrides.css";
const removed = "packages/theme/src/brand-overrides.upstream.spec.ts";
const added = "apps/storefront/src/config/fonts/new.txt";
const baseBytes = "template\r\n";
const base = {
  sha256: createHash("sha256").update(baseBytes).digest("hex"),
  blob: createHash("sha1")
    .update(`blob ${Buffer.byteLength(baseBytes)}\0${baseBytes}`)
    .digest("hex"),
};
type Manifest = {
  name: string;
  replaces: Record<string, typeof base>;
  removes: Record<string, typeof base>;
};
const repos: string[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

function write(repo: string, path: string, bytes = baseBytes): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), bytes);
}

function git(repo: string, ...args: string[]): void {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=check",
      "-c",
      "user.email=check@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo, stdio: "ignore" },
  );
}

function commit(repo: string): void {
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "fixture", "--allow-empty");
}

function manifest(repo: string, value: Manifest, folder = "sample"): void {
  write(repo, `clients/${folder}/client.json`, JSON.stringify(value));
}

function client(repo: string, name = "sample"): void {
  manifest(repo, { name, replaces: { [replaced]: base }, removes: { [removed]: base } }, name);
  write(repo, `clients/${name}/files/${replaced}`, "client\n");
  write(repo, `clients/${name}/files/${added}`, "new\n");
}

function repository(withClient = true, withGit = true): string {
  const repo = mkdtempSync(join(tmpdir(), "client-apply-"));
  repos.push(repo);
  write(repo, replaced);
  write(repo, removed);
  if (withClient) client(repo);
  if (withGit) {
    git(repo, "init", "-q");
    commit(repo);
  }
  return repo;
}

function run(repo: string, name: string | undefined, ...args: string[]) {
  const env = { ...process.env };
  delete env.FLUXKIT_CLIENT;
  if (name !== undefined) env.FLUXKIT_CLIENT = name;
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function unchanged(repo: string): void {
  expect(readFileSync(join(repo, replaced), "utf8")).toBe(baseBytes);
  expect(readFileSync(join(repo, removed), "utf8")).toBe(baseBytes);
  expect(existsSync(join(repo, added))).toBe(false);
  expect(existsSync(join(repo, ".fluxkit-client"))).toBe(false);
}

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

  it("checks every manifest hash before writing and reports every drift with base blob ids", () => {
    const repo = repository();
    write(repo, replaced, "upstream changed\n");
    rmSync(join(repo, removed));
    commit(repo);
    const result = run(repo, "sample");
    expect(result.status).toBe(1);
    expect(result.output).toContain(replaced);
    expect(result.output).toContain(removed);
    expect(result.output).toContain(base.blob);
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
    "/absolute",
    "C:/absolute",
    "apps/storefront/src/../escape.ts",
    "README.md",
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
    "scripts/third-party-notices.mjs.extra",
    "apps/admin/src/config/brand.ts",
    "apps/storefront/e2e/tests/guest-purchase.e2e.ts",
    "apps\\storefront\\src\\escape.ts",
    "apps/storefront/src/./escape.ts",
  ];
  it.each(deniedPaths)("refuses a replacement path: %s", (path) => {
    const repo = repository();
    manifest(repo, { name: "sample", replaces: { [path]: base }, removes: {} });
    commit(repo);
    expect(run(repo, "sample").status).toBe(1);
    unchanged(repo);
  });

  it.each(deniedPaths.filter((path) => !path.endsWith("guest-purchase.e2e.ts")))(
    "refuses a removal path: %s",
    (path) => {
      const repo = repository();
      manifest(repo, { name: "sample", replaces: {}, removes: { [path]: base } });
      commit(repo);
      expect(run(repo, "sample").status).toBe(1);
      unchanged(repo);
    },
  );

  it.each([".env.example", "package.json", "outside.txt"])(
    "validates unlisted overlay files (%s)",
    (path) => {
      const repo = repository();
      const target = path === "outside.txt" ? path : `apps/storefront/src/${path}`;
      write(repo, `clients/sample/files/${target}`, "refused");
      commit(repo);
      expect(run(repo, "sample").status).toBe(1);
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
      expect(result.output).toContain("symlink");
      expect(existsSync(join(repo, ".fluxkit-client"))).toBe(false);
    },
  );

  it("allows removal exceptions but never lets them bypass the denylist", () => {
    const repo = repository();
    const e2e = "apps/storefront/e2e/tests/design-a.e2e.ts";
    const upstream = "apps/admin/src/example.upstream.spec.tsx";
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
    expect(run(denied, "sample").output).toContain("denied path");
  });

  it.each([
    "missing overlay",
    "overlap",
    "invalid hash",
    "invalid blob",
    "wrong name",
    "invalid map",
    "invalid JSON",
  ])("refuses a malformed manifest (%s)", (kind) => {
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
    expect(run(repo, "sample").status).toBe(1);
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

  it.each([
    ["key/token", ["sk", "live", "aB9".repeat(12)].join("_")],
    ["key/token", ["pk", "test", "xY8".repeat(12)].join("_")],
    ["assigned secret", `API_KEY = "${"abcdef0192".repeat(5)}"`],
    ["assigned secret", `"accessToken": "${"AbCdE+/9".repeat(6)}"`],
    ["PEM block", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
    ["JWT", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "dGVzdFNpZ25hdHVyZQ"].join(".")],
    ["URL credentials", `https://${"username:password"}@host.invalid/path`],
    ["URL credentials", `https://${"token-only"}@host.invalid/path`],
    ["email address", ["person", "private.invalid"].join("@")],
    ["phone number", ["+380", "67", "123", "45", "67"].join(" ")],
    ["phone number", ["067", "123", "45", "67"].join("-")],
  ])("scan rejects %s without printing its value", (kind, value) => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", `Safe heading\n${value}\n`);
    commit(repo);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.status).toBe(1);
    expect(result.output).toContain(`clients/sample/design/reference.txt:2: ${kind}`);
    expect(result.output).not.toContain(value);
    unchanged(repo);
  });

  it("scan allows only explicit contact placeholders and skips binary extensions", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/README.md",
      "shop@example.com sales@shop.example.org demo@example.net\n+380000000000\n+380 00 000 00 00\n2026-12-02\n",
    );
    for (const extension of ["woff2", "webp", "png"])
      write(repo, `clients/sample/design/image.${extension}`, "person@private.invalid");
    commit(repo);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    unchanged(repo);
  });

  it.each([{ args: ["--all"] }, { args: ["--unknown"] }, { args: ["--check", "--check"] }])(
    "returns usage error 2 for %j",
    ({ args }) => {
      const repo = repository();
      expect(run(repo, undefined, ...args).status).toBe(2);
      unchanged(repo);
    },
  );
});
