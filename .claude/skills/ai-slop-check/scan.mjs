#!/usr/bin/env node
// Scans the template and every client overlay for the 20 "AI slop" design tells (rules.mjs).
// Usage: node .claude/skills/ai-slop-check/scan.mjs [--scope template|<client>] [--json] [--strict]
// --strict exits 1 when the verdict is not PASS, for use as a gate.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { rules } from "./rules.mjs";

const skillDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(skillDir, "../../..");
const SOFT_BUDGET = 4;
const MAX_LINES_PER_RULE = 8;

const templateRoots = [
  "packages/ui/src",
  "packages/theme/src",
  "packages/features",
  "apps/storefront/src",
  "apps/admin/src",
];
const skippedDirs = new Set([
  "node_modules",
  "dist",
  ".next",
  "e2e",
  "fork-fixture",
  "test-support",
]);
const skippedFile =
  /\.(spec|test|testing)\.[cm]?[jt]sx?$|\.upstream\.|fixture|package\.json$|tsconfig.*\.json$|client\.json$/;

function parseArgs(argv) {
  const args = { scope: null, json: false, strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--json") args.json = true;
    else if (argv[i] === "--strict") args.strict = true;
    else if (argv[i] === "--scope") args.scope = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return skippedDirs.has(entry) ? [] : walk(full);
    return /\.(tsx?|css|json)$/.test(entry) && !skippedFile.test(entry) ? [full] : [];
  });
}

function scopes() {
  const clientsDir = join(repoRoot, "clients");
  const clients = existsSync(clientsDir)
    ? readdirSync(clientsDir).filter((name) => existsSync(join(clientsDir, name, "client.json")))
    : [];
  return [
    { name: "template", files: templateRoots.flatMap((root) => walk(join(repoRoot, root))) },
    ...clients.map((name) => ({ name, files: walk(join(clientsDir, name, "files")) })),
  ];
}

function localeOf(path) {
  return /(^|\/)uk(\/|\.json$)/.test(path) ? "uk" : "en";
}

function copyStrings(value, key = "") {
  if (typeof value === "string") return [{ key, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, i) => copyStrings(item, `${key}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => copyStrings(v, key ? `${key}.${k}` : k));
  }
  return [];
}

function scanJson(path, source) {
  let data;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(`Cannot parse ${path}: ${error.message}`, { cause: error });
  }
  const locale = localeOf(path);
  const hits = [];
  for (const { key, text } of copyStrings(data)) {
    for (const rule of rules) {
      if (rule.skipKey?.test(key)) continue;
      const isCopyHit = rule.copy?.(locale).test(text);
      const isKeyHit = rule.copyKey?.test(key) && text.trim() !== "";
      if (isCopyHit || isKeyHit) hits.push({ rule: rule.id, path, where: key, text });
    }
  }
  return hits;
}

function scanSource(path, source) {
  const lines = source.split("\n");
  const hits = [];
  const add = (rule, index) =>
    hits.push({ rule: rule.id, path, where: `${index + 1}`, text: lines[index].trim() });
  for (const rule of rules) {
    if (rule.pathFilter && !rule.pathFilter.test(path)) continue;
    if (rule.code) {
      lines.forEach((text, index) => !isComment(text) && rule.code.test(text) && add(rule, index));
    }
    if (rule.file) rule.file(lines).forEach((index) => add(rule, index));
    if (rule.token && path.endsWith(".css")) {
      lines.forEach((text, index) => {
        const match = text.match(/(--[\w-]+)\s*:\s*([^;]+);/);
        if (match && rule.token(match[1], match[2])) add(rule, index);
      });
    }
  }
  return hits;
}

function isComment(line) {
  return /^\s*(\*|\/\/|\/\*)/.test(line);
}

function loadAllowlist() {
  const file = join(skillDir, "allowlist.json");
  if (!existsSync(file)) return [];
  const entries = JSON.parse(readFileSync(file, "utf8"));
  for (const entry of entries) {
    if (!entry.rule || !entry.path || !entry.reason) {
      throw new Error(
        `allowlist.json: every entry needs rule, path and reason: ${JSON.stringify(entry)}`,
      );
    }
  }
  return entries;
}

function isAllowed(hit, allowlist) {
  return allowlist.some(
    (entry) =>
      entry.rule === hit.rule &&
      hit.path.startsWith(entry.path) &&
      (!entry.contains || hit.text.includes(entry.contains)),
  );
}

function scanScope(scope, allowlist) {
  const hits = scope.files.flatMap((file) => {
    const path = relative(repoRoot, file);
    const source = readFileSync(file, "utf8");
    return path.endsWith(".json") ? scanJson(path, source) : scanSource(path, source);
  });
  const open = hits.filter((hit) => !isAllowed(hit, allowlist));
  const present = rules.filter((rule) => open.some((hit) => hit.rule === rule.id));
  const hard = present.filter((rule) => rule.severity === "hard");
  const soft = present.filter((rule) => rule.severity === "soft");
  const isPass = hard.length === 0 && soft.length <= SOFT_BUDGET;
  return {
    scope: scope.name,
    files: scope.files.length,
    allowed: hits.length - open.length,
    open,
    hard,
    soft,
    isPass,
  };
}

function printReport(result) {
  const verdict = result.isPass ? "PASS" : "FAIL";
  console.log(`\n## ${result.scope}: ${verdict}`);
  console.log(
    `files ${result.files} · hard ${result.hard.length}/0 · soft ${result.soft.length}/${SOFT_BUDGET} · allowlisted hits ${result.allowed}`,
  );
  for (const rule of [...result.hard, ...result.soft]) {
    const hits = result.open.filter((hit) => hit.rule === rule.id);
    console.log(
      `\n[${rule.severity}] ${rule.n}. ${rule.title} (${rule.id}): ${hits.length} hit(s)`,
    );
    console.log(`  ${rule.hint}`);
    for (const hit of hits.slice(0, MAX_LINES_PER_RULE)) {
      console.log(`  ${hit.path}:${hit.where}  ${hit.text.slice(0, 110)}`);
    }
    if (hits.length > MAX_LINES_PER_RULE)
      console.log(`  … ${hits.length - MAX_LINES_PER_RULE} more (--json for all)`);
  }
}

const args = parseArgs(process.argv.slice(2));
const allowlist = loadAllowlist();
const selected = scopes().filter((scope) => !args.scope || scope.name === args.scope);
if (selected.length === 0) throw new Error(`No scope named ${args.scope}`);
const results = selected.map((scope) => scanScope(scope, allowlist));

if (args.json) {
  console.log(JSON.stringify(results, (key, value) => (key === "hint" ? undefined : value), 2));
} else {
  results.forEach(printReport);
}
if (args.strict && results.some((result) => !result.isPass)) process.exit(1);
