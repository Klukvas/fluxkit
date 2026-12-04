// Build-time client overlay (ADR 0065). Validate the whole manifest before changing the checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { decodeText, isSecretPath, scanClients } from "./client-scan.mjs";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, posix, win32 } from "node:path";

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Existing files a client owns (customization guide section 2), plus reviewed rebrand hotspots.
export const REPLACEABLE = [
  "apps/storefront/src/messages-overrides/uk.json",
  "apps/storefront/src/messages-overrides/en.json",
  "apps/storefront/src/messages-extra/uk.json",
  "apps/storefront/src/messages-extra/en.json",
  "apps/storefront/src/config/fonts.ts",
  "apps/storefront/src/config/brand.ts",
  "apps/storefront/src/config/header.ts",
  "apps/storefront/src/config/footer.ts",
  "apps/storefront/src/config/custom-sections.ts",
  "apps/storefront/src/components/cards/custom.ts",
  "apps/storefront/src/config/slots.tsx",
  "packages/theme/src/brand-overrides.css",
  "packages/theme/src/admin-overrides.css",
  "apps/admin/src/messages-overrides/uk.json",
  "apps/admin/src/messages-overrides/en.json",
  "apps/storefront/src/config/home.ts",
  "apps/storefront/src/config/checkout-preferences.ts",
  "packages/theme/src/email-theme.ts",
  "packages/theme/src/theme-color.ts",
  "seeds/src/index.ts",
  "seeds/src/datasets.spec.ts",
  "scripts/third-party-notices.mjs",
];

// New paths only: existing template files, generators and seed folders cannot be overwritten.
export const NEW_PATHS = [
  /^apps\/storefront\/src\/components\/client\/.+$/,
  /^apps\/storefront\/src\/components\/cards\/.+$/,
  /^apps\/storefront\/src\/config\/fonts\/.+$/,
  /^apps\/storefront\/public\/.+$/,
  /^apps\/storefront\/e2e\/tests\/client-[^/]+\.e2e\.ts$/,
  /^apps\/admin\/public\/.+$/,
  /^seeds\/(?:src|assets)\/[^/]+\/.+$/,
  /^scripts\/generate-[^/]+\.mjs$/,
];

export const REMOVABLE = [
  // Pin the template header/footer markup, and their four saved markup fixtures (removed together).
  "apps/storefront/src/components/header-footer-defaults.upstream.spec.tsx",
  "apps/storefront/src/components/header-footer-defaults/header.uk.txt",
  "apps/storefront/src/components/header-footer-defaults/header.en.txt",
  "apps/storefront/src/components/header-footer-defaults/footer.uk.txt",
  "apps/storefront/src/components/header-footer-defaults/footer.en.txt",
  // Pin template brand defaults, empty slots/cards/overrides and the template home.
  "apps/storefront/src/config/slots.upstream.spec.ts",
  "apps/storefront/src/config/brand-defaults.upstream.spec.ts",
  "apps/storefront/src/components/cards/custom.upstream.spec.ts",
  "apps/storefront/src/lib/home-template-default.upstream.spec.ts",
  "packages/theme/src/brand-overrides.upstream.spec.ts",
  // Pin template design A/B, demo home banners and playful home decoration respectively.
  "apps/storefront/e2e/tests/design-a.e2e.ts",
  "apps/storefront/e2e/tests/design-b.e2e.ts",
  "apps/storefront/e2e/tests/home-banners.e2e.ts",
  "apps/storefront/e2e/tests/playful-home.e2e.ts",
  // Pin the template's demo delivery copy.
  "apps/storefront/src/components/shop-pages-demo-copy.upstream.spec.tsx",
  "apps/storefront/e2e/tests/shop-pages-demo-copy.e2e.ts",
];
// Mirror excluded source paths from .dockerignore; never accept an overlay Docker would omit.
const DOCKER_IGNORED = [
  /(?:^|\/)(?:node_modules|dist|\.next|\.turbo|coverage|test-results|playwright-report|blob-report|third-party|var|\.git|\.github|\.claude)(?:\/|$)/,
  /(?:^|\/)infra\/(?:certs|\.smoke)(?:\/|$)/,
  /(?:^|\/)[^/]*(?:\.tsbuildinfo|\.log)(?:\/|$)/,
  /(?:^|\/)[^/]*-findings[^/]*\.json(?:\/|$)/,
  // Env patterns are covered by the shared, stricter isSecretPath policy (including .env.example).
];
function dockerSource(path) {
  if (DOCKER_IGNORED.some((pattern) => pattern.test(folded(path))))
    refuse(`Refused Docker-ignored path: ${path}`);
}
const folded = (path) => path.normalize("NFC").toLowerCase();
const listed = (paths, path) => paths.some((entry) => folded(entry) === folded(path));
const root = process.cwd();
const marker = ".fluxkit-client";

function refuse(message) {
  throw new Error(message);
}

function stat(path) {
  try {
    return lstatSync(join(root, path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// lstat every component, including dangling links; existsSync would miss those.
function safePath(path) {
  const parts = path.split("/");
  if (
    !/^[a-z0-9._/-]+$/i.test(path) ||
    posix.isAbsolute(path) ||
    win32.isAbsolute(path) ||
    parts.some((part) => part === ".." || part === "." || part === "")
  )
    refuse(
      "Refused unsafe path: use ASCII letters, digits, dot, underscore, dash and relative slash-separated components.",
    );
  for (let index = 1; index <= parts.length; index++) {
    const component = parts.slice(0, index).join("/");
    const info = stat(component);
    if (info?.isSymbolicLink()) refuse(`Refused symlink: ${component}`);
    if (info && index < parts.length && !info.isDirectory())
      refuse(`Refused path ${path}: parent ${component} is not a directory.`);
  }
}

function allowedPath(path, kind = "overlay") {
  safePath(path);
  const normalized = folded(path);
  const parts = normalized.split("/");
  if (
    parts.some(
      (part) =>
        part === "package.json" ||
        part === "pnpm-lock.yaml" ||
        part === ".github" ||
        part.startsWith("dockerfile"),
    ) ||
    normalized.startsWith("apps/api/drizzle/") ||
    normalized.startsWith("packages/core/") ||
    isSecretPath(path) ||
    normalized === "scripts/client-apply.mjs" ||
    normalized === "scripts/client-scan.mjs"
  )
    refuse(`Refused denied path: ${path}`);
  if (DOCKER_IGNORED.some((pattern) => pattern.test(normalized)))
    refuse(`Refused Docker-ignored path: ${path}`);
  if (kind === "removal") {
    if (!listed(REMOVABLE, path))
      refuse(`Refused removal outside the design-pinning allowlist: ${path}`);
  } else if (kind === "replacement") {
    if (!listed(REPLACEABLE, path))
      refuse(`Refused replacement outside the replaceable allowlist: ${path}`);
  } else if (!listed(REPLACEABLE, path) && !NEW_PATHS.some((pattern) => pattern.test(normalized))) {
    refuse(`Refused write outside the client file allowlists: ${path}`);
  }
}

// Check components too: Foo/a and foo/b would merge on a case-insensitive filesystem.
function uniquePaths(paths) {
  const seen = new Map();
  for (const path of paths) {
    const parts = path.split("/");
    for (let index = 1; index <= parts.length; index++) {
      const component = parts.slice(0, index).join("/");
      const previous = seen.get(folded(component));
      if (previous && previous !== component)
        refuse(`Refused case-insensitive overlay collision: ${path}`);
      seen.set(folded(component), component);
    }
  }
}

function templateCase(path) {
  const parts = path.split("/");
  let directory = "";
  for (const part of parts) {
    if (!stat(directory || ".")?.isDirectory()) return;
    const collision = readdirSync(join(root, directory)).find(
      (entry) => folded(entry) === folded(part) && entry !== part,
    );
    if (collision) refuse(`Refused case-insensitive template collision: ${path}`);
    directory = directory ? `${directory}/${part}` : part;
  }
}

function newPath(path) {
  const directory = dirname(path);
  if (
    folded(path).startsWith("apps/storefront/src/components/cards/") &&
    stat(directory)?.isDirectory()
  ) {
    const stem = folded(basename(path, extname(path)));
    if (
      readdirSync(join(root, directory), { withFileTypes: true }).some(
        (entry) => entry.isFile() && folded(basename(entry.name, extname(entry.name))) === stem,
      )
    )
      refuse(`Refused card module shadowing: ${path}`);
  }
  const normalized = folded(path);
  if (!NEW_PATHS.some((pattern) => pattern.test(normalized)))
    refuse(`Refused new path outside the new-file allowlist: ${path}`);
  if (/^seeds\/(?:src|assets)\//.test(normalized)) {
    const folder = path.split("/").slice(0, 3).join("/");
    if (stat(folder)) refuse(`Refused new file in existing seed folder: ${path}`);
  }
}

function filesUnder(directory) {
  safePath(directory);
  const info = stat(directory);
  if (!info) return [];
  if (!info.isDirectory()) refuse(`Expected a directory: ${directory}`);
  return readdirSync(join(root, directory), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = `${directory}/${entry.name}`;
      safePath(path);
      if (entry.isDirectory()) return filesUnder(path);
      if (!entry.isFile()) refuse(`Refused non-regular file: ${path}`);
      return [path];
    });
}

function knownClients() {
  safePath("clients");
  if (!stat("clients")) return [];
  return readdirSync(join(root, "clients"), { withFileTypes: true })
    .filter((entry) => {
      const manifest = `clients/${entry.name}/client.json`;
      safePath(`clients/${entry.name}`);
      if (!entry.isDirectory()) return false;
      safePath(manifest);
      return stat(manifest)?.isFile();
    })
    .map((entry) => entry.name)
    .sort();
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readManifest(name, known) {
  if (!NAME.test(name) || !known.includes(name))
    refuse(
      `Unknown or malformed FLUXKIT_CLIENT. Use lowercase letters, digits and single dashes. Known clients: ${known.join(", ") || "(none)"}.`,
    );
  if (name === "template")
    refuse("FLUXKIT_CLIENT name template is reserved for the default build.");
  dockerSource(`clients/${name}/client.json`);
  const path = `clients/${name}/client.json`;
  const text = decodeText(path, readFileSync(join(root, path)));
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    // JSON parser errors can quote a credential from malformed input. Never echo the input.
    refuse(`Cannot parse ${path}: expected valid JSON.`);
  }
  if (
    !object(manifest) ||
    manifest.name !== name ||
    !object(manifest.replaces) ||
    !object(manifest.removes)
  )
    refuse(
      `Invalid ${path}: expected the matching name and replaces/removes maps. Known clients: ${known.join(", ") || "(none)"}.`,
    );
  for (const [kind, entries] of [
    ["replaces", manifest.replaces],
    ["removes", manifest.removes],
  ]) {
    for (const [file, base] of Object.entries(entries)) {
      safePath(file);
      if (
        !object(base) ||
        typeof base.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(base.sha256) ||
        typeof base.blob !== "string" ||
        !/^[a-f0-9]{40}$/.test(base.blob)
      )
        refuse(`Invalid base record for ${file} in ${path}: expected sha256 and a git blob id.`);
      if (kind === "removes" && Object.hasOwn(manifest.replaces, file))
        refuse(`Path is both replaced and removed: ${file}`);
    }
  }
  return manifest;
}

function validateClient(name, manifest) {
  for (const target of Object.keys(manifest.replaces)) allowedPath(target, "replacement");
  for (const target of Object.keys(manifest.removes)) allowedPath(target, "removal");
  const directory = `clients/${name}/files`;
  const overlay = filesUnder(directory).map((source) => {
    dockerSource(source);
    return { source, target: source.slice(directory.length + 1) };
  });
  uniquePaths([
    ...overlay.map(({ target }) => target),
    ...Object.keys(manifest.replaces),
    ...Object.keys(manifest.removes),
  ]);
  const headerRemovals = REMOVABLE.slice(0, 5);
  if (
    headerRemovals.some((path) => Object.hasOwn(manifest.removes, path)) &&
    !headerRemovals.every((path) => Object.hasOwn(manifest.removes, path))
  )
    refuse(
      "Refused partial header/footer removal: remove its design-pinning spec and all four fixtures together.",
    );
  for (const target of [...overlay.map(({ target }) => target), ...Object.keys(manifest.removes)])
    templateCase(target);
  for (const { target } of overlay) {
    allowedPath(target);
    if (Object.hasOwn(manifest.removes, target)) refuse(`Overlay file is also removed: ${target}`);
  }
  for (const target of Object.keys(manifest.replaces)) {
    if (!overlay.some((file) => file.target === target))
      refuse(`Missing overlay file for replaced path: ${target}`);
  }
  const drift = [];
  for (const [target, base] of Object.entries({ ...manifest.replaces, ...manifest.removes })) {
    const info = stat(target);
    if (!info?.isFile()) {
      drift.push(`${target} (see client.json)`);
      continue;
    }
    const bytes = readFileSync(join(root, target));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (sha256 !== base.sha256)
      drift.push(
        blob === base.blob ? `${target} (base blob ${base.blob})` : `${target} (see client.json)`,
      );
    else if (blob !== base.blob) refuse(`Manifest blob mismatch: ${target} (see client.json)`);
  }
  for (const { target } of overlay) {
    if (!Object.hasOwn(manifest.replaces, target)) {
      if (stat(target)) drift.push(`${target} (new overlay path already exists)`);
      else newPath(target);
    }
  }
  if (drift.length)
    return {
      overlay,
      problems: [
        `Client ${name} has template drift:\n${drift.map((line) => `  ${line}`).join("\n")}\n` +
          "Nothing was written. Extract each base with git cat-file blob <base-blob> > <base-file>, then use " +
          "git merge-file <client-copy> <base-file> <current-template-file> and review/update the manifest.",
      ],
    };
  return { overlay, problems: [] };
}

function cleanTree() {
  if (!stat(".git")) return;
  let status;
  try {
    status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    refuse(
      "Cannot check the git working tree. Run client:apply in a valid checkout or a Docker context without .git.",
    );
  }
  if (status.trim())
    refuse(
      "The git working tree must be clean. Use a separate clean checkout/worktree for this client.",
    );
}

function makeParents(target, directories) {
  const parts = target.split("/").slice(0, -1);
  for (let index = 1; index <= parts.length; index++) {
    const directory = parts.slice(0, index).join("/");
    if (!stat(directory)) {
      mkdirSync(join(root, directory));
      directories.push(directory);
    }
  }
}

function applyClient(client) {
  const originals = new Map(
    Object.keys({ ...client.manifest.replaces, ...client.manifest.removes }).map((path) => [
      path,
      { bytes: readFileSync(join(root, path)), mode: stat(path).mode },
    ]),
  );
  const changed = [];
  const directories = [];
  try {
    for (const { source, target } of client.overlay) {
      makeParents(target, directories);
      changed.push(target); // Also restore a destination when a failed copy truncated it.
      copyFileSync(join(root, source), join(root, target));
    }
    for (const target of Object.keys(client.manifest.removes)) {
      changed.push(target);
      unlinkSync(join(root, target));
    }
    changed.push(marker);
    writeFileSync(join(root, marker), `${client.name}\n`, { flag: "wx" });
  } catch {
    let failed = false;
    for (const target of changed.reverse()) {
      try {
        const original = originals.get(target);
        if (original) {
          const current = stat(target);
          if (current && !(current.mode & 0o200))
            chmodSync(join(root, target), (current.mode & 0o7777) | 0o200);
          writeFileSync(join(root, target), original.bytes);
          chmodSync(join(root, target), original.mode & 0o7777);
        } else if (stat(target)) unlinkSync(join(root, target));
      } catch {
        failed = true;
      }
    }
    for (const directory of directories.reverse()) {
      try {
        rmdirSync(join(root, directory));
      } catch {
        failed = true;
      }
    }
    refuse(
      failed
        ? "Apply failed; rollback could not restore every path. Restore this checkout before retrying."
        : "Apply failed; all original files restored and newly created files/directories removed. Check file permissions and retry.",
    );
  }
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes("--check");
  const all = args.includes("--all");
  if (
    args.some((arg) => !["--check", "--all"].includes(arg)) ||
    new Set(args).size !== args.length ||
    (all && !check)
  ) {
    console.error("Usage: pnpm client:apply [--check [--all]]");
    return 2;
  }
  const name = process.env.FLUXKIT_CLIENT;
  if (!all && !name) {
    console.log("FLUXKIT_CLIENT is empty: template unchanged.");
    return 0;
  }
  const known = knownClients();
  const names = all ? known : [name];
  const manifests = names.map((client) => ({
    name: client,
    manifest: readManifest(client, known),
  }));
  if (stat(marker))
    refuse(
      "This tree already has .fluxkit-client. Use a fresh checkout/worktree; a second apply is refused.",
    );
  if (!check) cleanTree();
  const validated = manifests.map(({ name, manifest }) => ({
    name,
    manifest,
    ...validateClient(name, manifest),
  }));
  const problems = [
    ...validated.flatMap((client) => client.problems),
    ...(all ? scanClients(filesUnder("clients")) : []),
  ];
  if (problems.length) refuse(problems.join("\n"));
  if (check) {
    console.log(
      `Client check passed (${names.length} client${names.length === 1 ? "" : "s"}${all ? "; secrets/PII scan passed" : ""}). Nothing written.`,
    );
    return 0;
  }
  const client = validated[0];
  applyClient(client);
  console.log(
    `Applied client ${name}: copied ${client.overlay.length} files, removed ${Object.keys(client.manifest.removes).length} files; wrote ${marker}.`,
  );
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  // Filesystem errors can contain source text; report only the operation code for unexpected failures.
  console.error(
    `client:apply: ${error.code ? `Filesystem/tool failure (${error.code}). Check file permissions and paths.` : error.message}`,
  );
  process.exitCode = 1;
}
