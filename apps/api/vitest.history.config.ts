import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

/*
 * The core check of discounted order history against a database a discount feature kept for it (discounts plan 13, PR 3
 * historical fixture): run by the `deleted` mode of `scripts/feature-matrix.sh` after the feature's folders are deleted,
 * with `DISCOUNT_HISTORY_MANIFEST` naming the manifest its spec wrote. Not part of `pnpm test` (its files end in
 * `.check.ts`, never `.spec.ts`).
 */
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    globalSetup: [],
    setupFiles: [],
    fileParallelism: false,
    maxWorkers: 1,
    include: ["src/test/discount-history.check.ts"],
  },
});
