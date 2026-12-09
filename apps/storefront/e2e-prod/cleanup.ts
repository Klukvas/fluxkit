import { Ledger } from "./support/ledger.ts";
import { CleanupFailure, cleanupLedger } from "./support/cleanup.ts";
import { runtime } from "./support/runtime.ts";
import {
  assertGuestCleanupLedger,
  GuestCleanupFailure,
  guestCleanupPath,
} from "./support/guest-policy.ts";

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3)
    throw new Error(
      "Usage: node --experimental-strip-types e2e-prod/cleanup.ts test-results-prod/ledger-<runId>.json",
    );
  const approvedPath = guestCleanupPath(path);
  const config = runtime();
  const ledger = new Ledger(config, approvedPath);
  assertGuestCleanupLedger(ledger);
  await cleanupLedger(ledger, config.baseURL);
  process.stdout.write("Production smoke cleanup complete. Private ledger retained.\n");
}

main().catch((error: unknown) => {
  if (error instanceof CleanupFailure || error instanceof GuestCleanupFailure)
    process.stderr.write(`${error.message}\n`);
  process.stderr.write(
    "Production smoke cleanup incomplete. Check the origin/env and private ledger; uncertain checkouts need operator investigation. No placement is replayed.\n",
  );
  process.exitCode = 1;
});
