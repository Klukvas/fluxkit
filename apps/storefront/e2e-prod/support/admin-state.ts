import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, BrowserContextOptions } from "@playwright/test";
import { sensitiveFailure } from "./privacy-policy.ts";
import { resultsRoot } from "./runtime.ts";

export const DEFAULT_ADMIN_STATE = resolve(resultsRoot, "private/admin-state.json");
export function privateAdminFailure(): Error {
  return new Error(sensitiveFailure);
}
export async function closeAdminContext(context: BrowserContext | undefined): Promise<void> {
  try {
    await context?.close();
  } catch {
    throw privateAdminFailure();
  }
}
export function refundLedgerPath(raw: string): string {
  if (!/^ledger-payment-operator-[a-z0-9]+-[a-f0-9]{8}\.json$/.test(basename(raw)))
    throw new Error("Refund accepts only a ledger created by the current operator-payment runner.");
  return privateAdminPath(raw);
}
export async function openAdminContext(
  browser: Browser,
  options: BrowserContextOptions,
): Promise<BrowserContext> {
  try {
    return await browser.newContext(options);
  } catch {
    throw new Error(sensitiveFailure);
  }
}
export function privateAdminPath(raw: string, mustExist = true): string {
  const path = resolve(raw);
  if (!path.startsWith(`${resultsRoot}${sep}`) || !path.endsWith(".json"))
    throw new Error("Admin private files must be JSON files under ignored test-results-prod.");
  let directory = dirname(path);
  while (directory !== dirname(resultsRoot)) {
    if (
      existsSync(directory) &&
      (!lstatSync(directory).isDirectory() || realpathSync(directory) !== directory)
    )
      throw new Error("Admin private paths refuse symlinks.");
    directory = dirname(directory);
  }
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1)
      throw new Error("Admin private file must be a regular, unlinked 0600 file.");
  } else if (mustExist) throw new Error("Admin private file does not exist.");
  return path;
}

function statePath(raw: string): string {
  const path = privateAdminPath(raw, false);
  if (dirname(path) !== resolve(resultsRoot, "private"))
    throw new Error("Admin state must be stored under ignored test-results-prod/private.");
  return path;
}
/** Treat saved authentication as opaque; only Playwright loads it into the isolated cookie jar. */
export function loadAdminState(): string | undefined {
  const path = statePath(process.env["PROD_SMOKE_ADMIN_STATE"] ?? DEFAULT_ADMIN_STATE);
  if (!existsSync(path)) return undefined;
  return path;
}
export async function saveAdminState(context: BrowserContext): Promise<void> {
  const path = statePath(process.env["PROD_SMOKE_ADMIN_STATE"] ?? DEFAULT_ADMIN_STATE);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  statePath(path);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  closeSync(descriptor);
  try {
    await context.storageState({ path: temporary });
    const written = openSync(temporary, "r");
    try {
      fsyncSync(written);
    } finally {
      closeSync(written);
    }
    privateAdminPath(path, false);
    renameSync(temporary, path);
    privateAdminPath(path);
  } catch {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw new Error("Could not save private admin state.");
  }
}

export function savePrivateJson(path: string, value: unknown): void {
  privateAdminPath(path, false);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  privateAdminPath(path, false);
  const temporary = `${path}.${randomUUID()}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
