import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: "es6" },
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    environment: "node",
    pool: "forks",
    // Tuned for 4-vCPU CI runners. Override with --maxWorkers=N; --maxWorkers=1 gives the old serial order.
    maxWorkers: 4,
    globalSetup: ["src/test/parallel-databases.ts"],
    setupFiles: ["src/test/parallel-worker.ts"],
    include: ["src/**/*.spec.ts"],
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
