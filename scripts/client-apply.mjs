// Build-time client overlay (ADR 0065). Validate the whole manifest before changing the checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, posix, win32 } from "node:path";

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PREFIXES = [
  "apps/storefront/src/",
  "apps/storefront/e2e/tests/client-",
  "apps/storefront/public/",
  "apps/admin/src/messages-overrides/",
  "apps/admin/public/",
  "packages/theme/src/",
  "seeds/src/",
  "seeds/assets/",
  "scripts/generate-",
];
const BINARY_EXTENSIONS = new Set([
  ".woff2",
  ".woff",
  ".ttf",
  ".otf",
  ".webp",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".avif",
]);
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
    posix.isAbsolute(path) ||
    win32.isAbsolute(path) ||
    path.includes("\\") ||
    path.includes(":") ||
    [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    parts.some((part) => part === ".." || part === "." || part === "")
  )
    refuse(
      `Refused path ${JSON.stringify(path)}: use a relative path without .. or empty segments.`,
    );
  for (let index = 1; index <= parts.length; index++) {
    const component = parts.slice(0, index).join("/");
    const info = stat(component);
    if (info?.isSymbolicLink()) refuse(`Refused symlink: ${component}`);
    if (info && index < parts.length && !info.isDirectory())
      refuse(`Refused path ${path}: parent ${component} is not a directory.`);
  }
}

function allowedPath(path, removal = false) {
  safePath(path);
  const parts = path.split("/");
  if (
    parts.some(
      (part) =>
        part === "package.json" ||
        part === "pnpm-lock.yaml" ||
        part === ".github" ||
        part.startsWith("Dockerfile") ||
        part.startsWith(".env"),
    ) ||
    path.startsWith("apps/api/drizzle/") ||
    path.startsWith("packages/core/") ||
    path === "scripts/client-apply.mjs"
  )
    refuse(`Refused denied path: ${path}`);
  const removalException =
    removal &&
    (/\.upstream\.spec\.tsx?$/.test(path) ||
      /^apps\/storefront\/e2e\/tests\/[^/]+\.e2e\.ts$/.test(path));
  if (
    !PREFIXES.some((prefix) => path.startsWith(prefix)) &&
    path !== "scripts/third-party-notices.mjs" &&
    !removalException
  )
    refuse(`Refused path outside the allowed prefixes: ${path}`);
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
  const path = `clients/${name}/client.json`;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, path), "utf8"));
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
      if (
        !object(base) ||
        typeof base.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(base.sha256) ||
        typeof base.blob !== "string" ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base.blob)
      )
        refuse(`Invalid base record for ${file} in ${path}: expected sha256 and a git blob id.`);
      if (kind === "removes" && Object.hasOwn(manifest.replaces, file))
        refuse(`Path is both replaced and removed: ${file}`);
    }
  }
  return manifest;
}

function validateClient(name, manifest) {
  for (const target of Object.keys(manifest.replaces)) allowedPath(target);
  for (const target of Object.keys(manifest.removes)) allowedPath(target, true);
  const directory = `clients/${name}/files`;
  const overlay = filesUnder(directory).map((source) => ({
    source,
    target: source.slice(directory.length + 1),
  }));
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
    if (
      !info?.isFile() ||
      createHash("sha256")
        .update(readFileSync(join(root, target)))
        .digest("hex") !== base.sha256
    )
      drift.push(`${target} (base blob ${base.blob})`);
  }
  for (const { target } of overlay) {
    if (!Object.hasOwn(manifest.replaces, target) && stat(target))
      drift.push(`${target} (new overlay path already exists)`);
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

// Explicit placeholders: RFC 2606 example domains (including subdomains), and the template's
// unassigned +380 00 range (config/contacts.ts, demo-content.json). No blanket test-key exemption.
function placeholderEmail(address) {
  return /@(?:[a-z0-9-]+\.)*example\.(?:com|org|net)$/i.test(address);
}

function scanClients() {
  const problems = [];
  const patterns = [
    ["key/token", /\b(?:sk|pk)_[a-z0-9_-]{12,}\b/i],
    [
      "assigned secret",
      /["']?[\w.-]*(?:key|token|secret|password|credential)[\w.-]*["']?\s*[:=]\s*["']?[a-z0-9+/_=-]{32,}/i,
    ],
    ["PEM block", /-----BEGIN (?:[A-Z0-9]+ )*(?:KEY|CERTIFICATE)-----/],
    ["JWT", /\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/i],
    ["URL credentials", /[a-z][a-z0-9+.-]*:\/\/[^\s/"'<>]+@/i],
  ];
  for (const path of filesUnder("clients")) {
    // Never open local env files, including accidental ones inside a client folder.
    if (path.split("/").some((part) => part.startsWith(".env"))) {
      problems.push(`${path}:1: env file`);
      continue;
    }
    if (BINARY_EXTENSIONS.has(extname(path).toLowerCase())) continue;
    for (const [index, line] of readFileSync(join(root, path), "utf8").split(/\r?\n/).entries()) {
      const kinds = patterns.filter(([, pattern]) => pattern.test(line)).map(([kind]) => kind);
      const emails = [...line.matchAll(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)];
      if (emails.some(([address]) => !placeholderEmail(address))) kinds.push("email address");
      const phones = [...line.matchAll(/(?<![\w])\+?\d[\d ().-]{7,}\d(?![\w])/g)];
      if (
        phones.some(([phone]) => {
          const digits = phone.replace(/\D/g, "");
          return digits.length >= 9 && digits.length <= 15 && !/^38000\d{7}$/.test(digits);
        })
      )
        kinds.push("phone number");
      for (const kind of kinds) problems.push(`${path}:${index + 1}: ${kind}`);
    }
  }
  return problems;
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
    ...(all ? scanClients() : []),
  ];
  if (problems.length) refuse(problems.join("\n"));
  if (check) {
    console.log(
      `Client check passed (${names.length} client${names.length === 1 ? "" : "s"}${all ? "; secrets/PII scan passed" : ""}). Nothing written.`,
    );
    return 0;
  }
  const client = validated[0];
  for (const { source, target } of client.overlay) {
    mkdirSync(dirname(join(root, target)), { recursive: true });
    copyFileSync(join(root, source), join(root, target));
  }
  for (const target of Object.keys(client.manifest.removes)) unlinkSync(join(root, target));
  writeFileSync(join(root, marker), `${name}\n`, { flag: "wx" });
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
