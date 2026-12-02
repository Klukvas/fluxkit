import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
  return runWithEnv(repo, name, args);
}

function runWithEnv(
  repo: string,
  name: string | undefined,
  args: string[],
  extra: Record<string, string> = {},
) {
  const env = { ...process.env, ...extra };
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
    ["phone number", "tel:0671234567"],
    ["phone number", "Телефон: 067 123 45 67"],
    ...["AKIA", "ASIA"].map((prefix) => ["AWS access key", prefix + "A1".repeat(8)]),
    ...["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"].map((prefix) => [
      "GitHub token",
      prefix + "aB9".repeat(12),
    ]),
    ["Google API key", "AIza" + "aB9x_".repeat(7)],
    ...["a", "b", "p", "r", "s"].map((type) => [
      "Slack token",
      "xox" + type + "-" + "aB9-".repeat(10),
    ]),
    ["long hex", "0123456789abcdef".repeat(2)],
    ["long base64", "AbC+/0xy".repeat(5)],
    ["long base64", "AbC_/0-x".repeat(5) + "."],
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

  it("scan allows only explicit contact placeholders and verified binary signatures", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/README.md",
      "shop@example.com sales@shop.example.org demo@example.net\n+380000000000\n+380 00 000 00 00\n2026-12-02\n",
    );
    const magic: Record<string, Buffer> = {
      woff2: Buffer.from("wOF2"),
      woff: Buffer.from("wOFF"),
      png: Buffer.from("89504e470d0a1a0a", "hex"),
      webp: Buffer.from("RIFF0000WEBP"),
      jpg: Buffer.from("ffd8ff", "hex"),
      jpeg: Buffer.from("ffd8ff", "hex"),
      gif: Buffer.from("GIF89a"),
      ico: Buffer.from("00000100", "hex"),
      avif: Buffer.from("0000ftypavif"),
    };
    for (const [extension, signature] of Object.entries(magic)) {
      const target = `clients/sample/design/image.${extension}`;
      write(repo, target, "");
      writeFileSync(
        join(repo, target),
        Buffer.concat([signature, Buffer.from("person@private.invalid")]),
      );
    }
    commit(repo);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    unchanged(repo);
  });

  it("accepts UUIDs, SVG coordinates, EANs, minor units and dates in the scan", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/design/reference.txt",
      [
        'id: "5eedba22-0000-4000-8000-0000000c0f01",',
        '<path d="M11 21c0-6 4-10 10-10-1 6-4 10-10 10Z" />',
        'ean: "4820001234567", amount: 12000, compareAtAmount: 9999999999,',
        "2026-12-02",
      ].join("\n"),
    );
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
  });

  it("recognizes complete base64 tokens instead of filename and public URL fragments", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/design/reference.txt",
      '"apps/storefront/src/config/fonts/montserrat/OFL.txt"\nhttps://github.com/googlefonts/golos-text\n`packages/core/src/search/stemmers/snowball/`',
    );
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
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
      "apps/storefront/src/components/client/hero.tsx",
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

  it.each(["woff2", "woff", "webp", "png", "jpg", "jpeg", "gif", "ico", "avif", "ttf", "otf"])(
    "scans text disguised as a binary file (%s)",
    (extension) => {
      const repo = repository();
      write(repo, `clients/sample/design/asset.${extension}`, "heading\nperson@private.invalid\n");
      const result = run(repo, undefined, "--check", "--all");
      expect(result.output).toContain(`clients/sample/design/asset.${extension}:2: email address`);
      expect(result.output).not.toContain("person@private.invalid");
      expect(result.status).toBe(1);
    },
  );

  it("does not exempt unrelated client.json hashes or long tokens in mockup scripts/styles", () => {
    const repo = repository();
    const token = "0123456789abcdef".repeat(4);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<style>/* ${token} */</style>\n<script>const key = "${token}";</script>`,
    );
    const value = {
      name: "sample",
      replaces: { [replaced]: base },
      removes: { [removed]: base },
      extra: { sha256: token },
    };
    write(repo, "clients/sample/client.json", JSON.stringify(value));
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("clients/sample/design/mockup.html:1: long hex");
    expect(result.output).toContain("clients/sample/design/mockup.html:2: long hex");
    expect(result.output).toContain("clients/sample/client.json:1: long hex");
    expect(result.output).not.toContain(token);
    expect(result.status).toBe(1);
  });

  it("exempts only numeric SVG geometry in reference mockups", () => {
    const repo = repository();
    const geometry = "M0 0 L" + "1".repeat(43) + " 0Z";
    write(repo, "clients/sample/design/mockup.html", `<svg><path d="${geometry}" /></svg>`);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<svg><path data-token="${geometry}" /></svg>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<script>const text = '<svg><path d="${geometry}" /></svg>';</script>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
    write(
      repo,
      "clients/sample/files/apps/storefront/public/new.svg",
      `<svg><path d="${geometry}" /></svg>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
  });

  it.each(["copy", "remove", "marker"])(
    "rolls back bytes and created directories after a late %s failure",
    (phase) => {
      const repo = repository();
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
