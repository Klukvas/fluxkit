import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect } from "vitest";

// Exercise the real root script in disposable checkouts, as check-docs-fork.spec.ts does.
export const script = fileURLToPath(
  new URL("../../../../scripts/client-apply.mjs", import.meta.url),
);
export const replaced = "packages/theme/src/brand-overrides.css";
export const removed = "packages/theme/src/brand-overrides.upstream.spec.ts";
export const added = "apps/storefront/src/config/fonts/new.txt";
export const baseBytes = "template\r\n";
export const base = {
  sha256: createHash("sha256").update(baseBytes).digest("hex"),
  blob: createHash("sha1")
    .update(`blob ${Buffer.byteLength(baseBytes)}\0${baseBytes}`)
    .digest("hex"),
};
export type Manifest = {
  name: string;
  replaces: Record<string, typeof base>;
  removes: Record<string, typeof base>;
};
const repos: string[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

export function write(repo: string, path: string, bytes = baseBytes): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), bytes);
}

export function git(repo: string, ...args: string[]): void {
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

export function commit(repo: string): void {
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "fixture", "--allow-empty");
}

export function manifest(repo: string, value: Manifest, folder = "sample"): void {
  write(repo, `clients/${folder}/client.json`, JSON.stringify(value));
}

export function client(repo: string, name = "sample"): void {
  manifest(repo, { name, replaces: { [replaced]: base }, removes: { [removed]: base } }, name);
  write(repo, `clients/${name}/files/${replaced}`, "client\n");
  write(repo, `clients/${name}/files/${added}`, "new\n");
}

export function repository(withClient = true, withGit = true): string {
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

export function run(repo: string, name: string | undefined, ...args: string[]) {
  return runWithEnv(repo, name, args);
}

export function runWithEnv(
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

export function unchanged(repo: string): void {
  expect(readFileSync(join(repo, replaced), "utf8")).toBe(baseBytes);
  expect(readFileSync(join(repo, removed), "utf8")).toBe(baseBytes);
  expect(existsSync(join(repo, added))).toBe(false);
  expect(existsSync(join(repo, ".fluxkit-client"))).toBe(false);
}

export const secretNames = [
  ".env",
  ".env.local",
  ".environment",
  "production.env",
  "x.env.local",
  "X.ENV.LOCAL",
  "cert.pem",
  "private.key",
  "id_rsa",
  "id_rsa.pub",
  "archive.p12",
  "archive.pfx",
  "folder.env/safe.txt",
  "x.env.local/safe.txt",
];

// Fail if the real script ever tries to open these synthetic forbidden files.
export function guardSecretReads(repo: string): string {
  const preload = join(repo, "guard-secret-reads.mjs");
  writeFileSync(
    preload,
    `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const original = fs.readFileSync;
    fs.readFileSync = (path, ...args) => {
      if (String(path).split("/").some(part => /^(?:\\.env|id_rsa)|\\.env$|\\.env\\.|\\.(?:pem|key|p12|pfx)$/i.test(part)))
        throw new Error("forbidden fixture was opened");
      return original(path, ...args);
    }; syncBuiltinESMExports();`,
  );
  return preload;
}
