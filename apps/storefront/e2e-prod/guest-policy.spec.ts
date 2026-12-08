import { randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SafeStoreApi } from "./support/api.ts";
import { approveAccountWrite } from "./support/guards.ts";
import { assertGuestCleanupLedger, guestCleanupPath } from "./support/guest-policy.ts";
import { Ledger } from "./support/ledger.ts";
import { ledgerRoot } from "./support/runtime.ts";

vi.mock("./support/runtime.ts", async (original) => ({
  ...(await original<typeof import("./support/runtime.ts")>()),
  ledgerRoot: mkdtempSync(join(realpathSync(tmpdir()), "fluxkit-guest-policy-")),
}));
afterAll(() => rmSync(ledgerRoot, { recursive: true }));
const config = { baseURL: "https://smoke.invalid", emailTemplate: "qa+{tag}@example.com" };
const runId = (prefix = "guest") =>
  `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;

describe("password-free guest production policy", () => {
  it("reopens guest aliases without persisting an account credential", () => {
    const ledger = new Ledger(config, undefined, runId());
    const identity = ledger.guestIdentity("checkout", config.emailTemplate);
    expect(identity.password).toBe("");
    expect(guestCleanupPath(ledger.path)).toBe(ledger.path);
    const reopened = new Ledger(config, ledger.path);
    expect(reopened.accounts).toEqual([{ ...identity, guestOnly: true, state: "reserved" }]);
    expect(() => assertGuestCleanupLedger(reopened)).not.toThrow();
  });

  it.each(["register", "login"])("blocks guest %s before either transport", async (operation) => {
    const ledger = new Ledger(config, undefined, runId());
    const identity = ledger.guestIdentity("guest", config.emailTemplate);
    const data = { email: identity.email, password: identity.password };
    const path = `/store/account/${operation}`;
    expect(() => approveAccountWrite(ledger, path, data)).toThrow("Guest-only aliases");
    const fetch = vi.fn();
    const api = new SafeStoreApi({ fetch } as unknown as APIRequestContext, config.baseURL, ledger);
    await expect(api.fetch(path, { method: "POST", data })).rejects.toThrow("authorization");
    expect(fetch).not.toHaveBeenCalled();
    expect(ledger.accounts[0]?.state).toBe("reserved");
  });

  it("permits the QA reset email while refusing credentials or arbitrary payload fields", async () => {
    const ledger = new Ledger(config, undefined, runId());
    const identity = ledger.guestIdentity("reset", config.emailTemplate);
    const fetch = vi.fn().mockResolvedValue({ status: () => 202 });
    const api = new SafeStoreApi({ fetch } as unknown as APIRequestContext, config.baseURL, ledger);
    await api.fetch("/store/account/password-reset", {
      method: "POST",
      data: { email: identity.email, locale: "uk" },
    });
    expect(fetch).toHaveBeenCalledOnce();
    for (const data of [
      { email: "untracked@example.com" },
      { email: identity.email, password: "" },
      { email: identity.email, firstName: "QA" },
      { email: identity.email, locale: "other" },
    ])
      expect(() => approveAccountWrite(ledger, "/store/account/password-reset", data)).toThrow();
  });

  it.each(["guest", "payment-operator"])(
    "accepts only current regular %s recovery files",
    (prefix) => {
      const ledger = new Ledger(config, undefined, runId(prefix));
      expect(guestCleanupPath(ledger.path)).toBe(ledger.path);
      const linked = join(ledgerRoot, `ledger-${runId(prefix)}.json`);
      symlinkSync(ledger.path, linked);
      expect(() => guestCleanupPath(linked)).toThrow("regular private ledger");
      const hardLinked = join(ledgerRoot, `ledger-${runId(prefix)}.json`);
      linkSync(ledger.path, hardLinked);
      expect(() => guestCleanupPath(hardLinked)).toThrow("regular private ledger");
    },
  );

  it("refuses historical names before opening or inspecting the target", () => {
    // Missing historical files must hit the filename policy rather than any filesystem operation.
    for (const name of ["ledger-old-account.json", "ledger-abc123-1234abcd.json"])
      expect(() => guestCleanupPath(join(ledgerRoot, name))).toThrow("historical ledgers");
    const historical = join(ledgerRoot, "ledger-historical-account.json");
    writeFileSync(historical, "synthetic historical fixture; never parse", { mode: 0o600 });
    expect(() => guestCleanupPath(historical)).toThrow("historical ledgers");
    expect(readFileSync(historical, "utf8")).toBe("synthetic historical fixture; never parse");
    expect(() =>
      guestCleanupPath(join(ledgerRoot, "..", "ledger-guest-abc123-1234abcd.json")),
    ).toThrow("historical ledgers");
  });

  it("refuses directories and nonprivate files", () => {
    const directory = join(ledgerRoot, `ledger-${runId()}.json`);
    mkdirSync(directory);
    expect(() => guestCleanupPath(directory)).toThrow("regular private ledger");
    const ledger = new Ledger(config, undefined, runId());
    chmodSync(ledger.path, 0o644);
    expect(() => guestCleanupPath(ledger.path)).toThrow("regular private ledger");
  });

  it("refuses account-bearing contents even in a current filename", () => {
    const ledger = new Ledger(config, undefined, runId());
    ledger.identity("legacy", config.emailTemplate);
    expect(() => assertGuestCleanupLedger(ledger)).toThrow("account credentials");
  });
});
