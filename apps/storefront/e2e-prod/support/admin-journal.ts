import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { object } from "./ledger.ts";
import { privateAdminPath, savePrivateJson } from "./admin-state.ts";
import type { AdminCapability } from "./admin-policy.ts";

type Entry = {
  id: string;
  operation: AdminCapability;
  state: "pending" | "confirmed";
  resourceId?: string;
};
type Data = { version: 1; ledger: string; baseURL: string; entries: Entry[] };
/** An exclusive durable claim survives uncertainty/crashes. Recovery is an operator investigation, never replay. */
export class AdminJournal {
  readonly path: string;
  private readonly claim: string;
  private data: Data;
  private closed = false;
  constructor(ledgerPath: string, baseURL: string) {
    privateAdminPath(ledgerPath);
    if (!/^ledger-[a-z0-9-]+\.json$/.test(basename(ledgerPath)))
      throw new Error("Admin journal requires a run ledger.");
    this.path = resolve(dirname(ledgerPath), `admin-${basename(ledgerPath)}`);
    privateAdminPath(this.path, false);
    this.claim = `${this.path}.claim`;
    try {
      const descriptor = openSync(this.claim, "wx", 0o600);
      try {
        writeFileSync(
          descriptor,
          "Exclusive admin run claim; do not remove without investigation.\n",
        );
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
    } catch {
      throw new Error("Admin run already claimed or uncertain; no request sent.");
    }
    this.data = { version: 1, ledger: basename(ledgerPath), baseURL, entries: [] };
    if (existsSync(this.path)) {
      const saved = object(JSON.parse(readFileSync(this.path, "utf8")) as unknown);
      if (
        saved["version"] !== 1 ||
        saved["ledger"] !== this.data.ledger ||
        saved["baseURL"] !== baseURL ||
        !Array.isArray(saved["entries"])
      )
        throw new Error("Admin action journal belongs to another run or origin.");
      const entries = saved["entries"].map((raw: unknown) => {
        const entry = object(raw);
        if (
          typeof entry["id"] !== "string" ||
          !["confirmed", "pending"].includes(String(entry["state"]))
        )
          throw new Error("Invalid admin journal entry.");
        return entry as Entry;
      });
      this.data = { ...this.data, entries };
      if (entries.some((entry) => entry.state === "pending"))
        throw new Error("Uncertain admin operation retained: investigate privately; never replay.");
    }
    savePrivateJson(this.path, this.data);
  }
  get entries(): readonly Entry[] {
    return this.data.entries;
  }
  begin(operation: AdminCapability): string {
    if (this.closed || this.entries.some((entry) => entry.state === "pending"))
      throw new Error("Unresolved admin action blocks another request.");
    if (
      this.entries.some(
        (entry) =>
          entry.operation.kind === operation.kind &&
          (operation.kind === "refund" ||
            operation.kind === "create-draft" ||
            operation.kind === "cancel-cod"),
      )
    )
      throw new Error("Admin action already attempted in this run; never replay.");
    const id = randomUUID();
    this.data = { ...this.data, entries: [...this.entries, { id, operation, state: "pending" }] };
    savePrivateJson(this.path, this.data);
    return id;
  }
  confirm(id: string, resourceId?: string): void {
    if (!this.entries.some((entry) => entry.id === id && entry.state === "pending"))
      throw new Error("No pending admin action.");
    this.data = {
      ...this.data,
      entries: this.entries.map((entry) =>
        entry.id === id
          ? { ...entry, state: "confirmed", ...(resourceId ? { resourceId } : {}) }
          : entry,
      ),
    };
    savePrivateJson(this.path, this.data);
  }
  observed(id: string, resourceId: string): void {
    if (!this.entries.some((entry) => entry.id === id && entry.state === "pending"))
      throw new Error("No pending admin action.");
    this.data = {
      ...this.data,
      entries: this.entries.map((entry) => (entry.id === id ? { ...entry, resourceId } : entry)),
    };
    savePrivateJson(this.path, this.data);
  }
  assertComplete(): void {
    if (this.entries.some((entry) => entry.state === "pending"))
      throw new Error(
        "Admin action outcome uncertain; private journal and exclusive claim retained.",
      );
    if (
      this.entries.some(
        (entry) =>
          entry.operation.kind === "create-draft" &&
          !this.entries.some(
            (cleanup) =>
              cleanup.state === "confirmed" &&
              cleanup.operation.kind === "delete-draft" &&
              cleanup.operation.id === entry.resourceId,
          ),
      )
    )
      throw new Error(
        "Owned draft remains; private journal and exclusive claim retained for cleanup investigation.",
      );
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.assertComplete();
    unlinkSync(this.claim);
  }
}
