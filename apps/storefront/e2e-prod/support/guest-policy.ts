import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { Ledger } from "./ledger.ts";
import { ledgerRoot } from "./runtime.ts";

export class GuestCleanupFailure extends Error {}

/** Refuse historical credential ledgers by name before opening any file contents. */
export function guestCleanupPath(raw: string): string {
  const path = resolve(raw);
  if (
    dirname(path) !== ledgerRoot ||
    !/^ledger-(?:guest|payment-operator)-[a-z0-9]+-[a-f0-9]{8}\.json$/.test(basename(path))
  )
    throw new GuestCleanupFailure(
      "Standalone cleanup accepts only current guest/operator ledgers; preserve historical ledgers for separately authorized operator recovery.",
    );
  const directory = lstatSync(ledgerRoot);
  const file = lstatSync(path);
  if (
    !directory.isDirectory() ||
    realpathSync(ledgerRoot) !== ledgerRoot ||
    !file.isFile() ||
    realpathSync(path) !== path ||
    file.nlink !== 1 ||
    (file.mode & 0o777) !== 0o600
  )
    throw new GuestCleanupFailure(
      "Standalone cleanup requires a regular private ledger without symlinks.",
    );
  return path;
}

export function assertGuestCleanupLedger(ledger: Ledger): void {
  if (
    ledger.accounts.some(
      (entry) =>
        entry.guestOnly !== true ||
        entry.state !== "reserved" ||
        entry.password !== "" ||
        entry.pendingPassword !== undefined ||
        entry.originalPassword !== undefined,
    ) ||
    ledger.orders.some((entry) => entry.access !== "guest") ||
    ledger.checkouts.some((entry) => entry.identityId !== undefined)
  )
    throw new GuestCleanupFailure(
      "Standalone cleanup refuses account credentials or customer recovery.",
    );
}
