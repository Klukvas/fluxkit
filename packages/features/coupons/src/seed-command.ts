import { runCouponsSeed, SeedRefused } from "./seed.js";

// Entry point of `pnpm --filter @fluxkit/feature-coupons seed` (built output, plain Node; `src/seed.ts`, seeds/README.md).
runCouponsSeed(process.env)
  .then((outcome) => {
    console.log(
      outcome.status === "created"
        ? `Coupons demo seed: ${outcome.code} created (inactive, 10 % off the whole order). Activate it in the admin.`
        : `Coupons demo seed: ${outcome.code} exists already; left unchanged.`,
    );
  })
  .catch((error: unknown) => {
    console.error(
      error instanceof SeedRefused
        ? error.message
        : `Coupons demo seed failed.\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    process.exit(1);
  });
