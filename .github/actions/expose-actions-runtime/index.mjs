import { appendFileSync } from "node:fs";

// ACTIONS_CACHE_SERVICE_V2 tells buildx to use cache service v2 (ACTIONS_RESULTS_URL) rather than the retired v1 at
// ACTIONS_CACHE_URL; passed through as the runner sets it, so buildx follows the runner.
const names = [
  "ACTIONS_RUNTIME_TOKEN",
  "ACTIONS_RESULTS_URL",
  "ACTIONS_CACHE_URL",
  "ACTIONS_CACHE_SERVICE_V2",
];
const envFile = process.env.GITHUB_ENV;
if (!envFile) {
  throw new Error("GITHUB_ENV is not set: this action only runs inside GitHub Actions.");
}
if (!process.env.ACTIONS_RUNTIME_TOKEN) {
  throw new Error(
    "ACTIONS_RUNTIME_TOKEN is not set: the runner gave this action no Actions runtime.",
  );
}
const lines = names
  .filter((name) => process.env[name])
  .map((name) => `${name}=${process.env[name]}\n`)
  .join("");
appendFileSync(envFile, lines);
console.log(`exposed ${names.filter((name) => process.env[name]).join(", ")}`);
