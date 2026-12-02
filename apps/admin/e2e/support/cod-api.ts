// A SECOND API on the suite's database with cash on delivery switched ON (ADR 0063), for `tests/cod.e2e.ts` only. TEST-ONLY.
//
// The suite's own API keeps the template's default (`PAYMENT_COD_ENABLED` unset), so no other file sees a COD choice. The
// switch is read only by checkout discovery and placement (`apps/api/src/payments/payments-config.ts`): the COD scenarios
// PLACE their orders through this API and then work on them in the browser against the suite's own API, as a shop does
// after switching COD off while its COD orders drain. This API is the built `apps/api/dist/main.js` with the suite's
// environment (`apiEnvironment()`) plus the COD switch; it never migrates or seeds. Only API request contexts reach it,
// directly (no proxy: the browser never talks to it, and the checkout limit of one address is far above two orders).
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_E2E_PORT, ADMIN_E2E_SEARCH_KEY_FILE, apiEnvironment } from "./env.ts";

const apiMain = join(import.meta.dirname, "..", "..", "..", "api", "dist", "main.js");
const START_TIMEOUT_MS = 60_000;

/** Next to the suite's ports (3110, 3112), so suites on one machine stay apart. */
export const COD_API_PORT = ADMIN_E2E_PORT + 10;
/** `PAYMENT_COD_MAX_AMOUNT` of the COD API (minor units): far above the orders of the scenarios. */
export const COD_MAX_AMOUNT = 500_000;

export interface CodApi {
  origin: string;
  stop(): Promise<void>;
}

function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });
}

async function waitForHealth(origin: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`The COD API exited with ${String(child.exitCode)}`);
    }
    try {
      if ((await fetch(`${origin}/health`)).ok) return;
    } catch {
      // Not listening yet: try again below (the deadline ends the wait, loudly).
    }
    if (Date.now() > deadline)
      throw new Error(`The COD API did not answer ${origin}/health in time`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

export async function startCodApi(): Promise<CodApi> {
  const child = spawn(process.execPath, [apiMain], {
    env: {
      ...apiEnvironment(),
      PORT: String(COD_API_PORT),
      PAYMENT_COD_ENABLED: "true",
      PAYMENT_COD_MAX_AMOUNT: String(COD_MAX_AMOUNT),
      // The suite's scoped search key, as the main API's start command reads it (`playwright.config.ts`).
      MEILI_API_KEY: readFileSync(ADMIN_E2E_SEARCH_KEY_FILE, "utf8").trim(),
      // `apiEnvironment()` makes a new random integration key per process, which would not open what the suite's API
      // sealed; this API stores and reads no credential, so its integration store stays off.
      SECRETS_ENCRYPTION_KEY: "",
    } as NodeJS.ProcessEnv,
    stdio: ["ignore", "ignore", "pipe"],
  });
  // Loud: a COD API that fails must show why in the Playwright output.
  child.stderr?.on("data", (chunk: Buffer) =>
    process.stderr.write(`[cod api] ${chunk.toString()}`),
  );
  const origin = `http://127.0.0.1:${String(COD_API_PORT)}`;
  try {
    await waitForHealth(origin, child);
  } catch (error) {
    await stopped(child);
    throw error;
  }
  return { origin, stop: () => stopped(child) };
}
