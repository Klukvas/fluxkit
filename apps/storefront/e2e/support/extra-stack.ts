import { spawn, type ChildProcess } from "node:child_process";
import { createServer, connect, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { E2E_PORT, E2E_STOREFRONT_PORT, apiEnvironment, type Env } from "./env.ts";

/**
 * A SECOND API (and its own same-origin proxy) on the suite's database, for scenarios the one API of `playwright.config.ts`
 * cannot show: the same shop with an optional feature switched OFF after a page rendered (the storefront's server still reads
 * the main API, the browser talks to this one), a Redis outage of the API's rate-limit store, and cash on delivery switched
 * ON (`PAYMENT_COD_ENABLED`) while the suite's own API keeps the template's default (off). TEST-ONLY. It never
 * migrates or seeds (the main API's `prepare-database.ts` did); it is the built `apps/api/dist/main.js`, started with the
 * suite's environment (`apiEnvironment()`) plus `overrides`. Cookies of `127.0.0.1` are sent to every port, so the browser's
 * cart and session follow it.
 */

const storefrontRoot = join(import.meta.dirname, "..", "..");
const apiMain = join(storefrontRoot, "..", "api", "dist", "main.js");
const proxyScript = join(storefrontRoot, "e2e", "proxy.ts");
const START_TIMEOUT_MS = 60_000;

export interface ExtraStack {
  /** The origin a browser page uses for this stack: `/store/*` reaches the extra API, pages the suite's storefront. */
  origin: string;
  stop(): Promise<void>;
}

async function waitForOk(url: string, what: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`${what} exited with ${String(child.exitCode)}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet: try again below (the deadline ends the wait, loudly).
    }
    if (Date.now() > deadline) throw new Error(`${what} did not answer ${url} in time`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

function started(command: string[], env: Env, what: string): ChildProcess {
  const child = spawn(process.execPath, command, {
    cwd: storefrontRoot,
    env: env as NodeJS.ProcessEnv,
    stdio: ["ignore", "ignore", "pipe"],
  });
  // Loud: an extra process that fails must show why in the Playwright output.
  child.stderr?.on("data", (chunk: Buffer) =>
    process.stderr.write(`[${what}] ${chunk.toString()}`),
  );
  return child;
}

function stopped(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((done) => {
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });
}

/**
 * Starts an API on `apiPort` with the suite's environment changed by `overrides` (for example `FEATURES_ENABLED: ""`) and a
 * proxy on `proxyPort` in front of it and the suite's storefront.
 */
export async function startExtraStack(options: {
  apiPort: number;
  proxyPort: number;
  overrides: Env;
}): Promise<ExtraStack> {
  const api = started(
    [apiMain],
    { ...apiEnvironment(), ...options.overrides, PORT: String(options.apiPort) },
    `extra api ${String(options.apiPort)}`,
  );
  try {
    await waitForOk(`http://127.0.0.1:${String(options.apiPort)}/health`, "the extra API", api);
  } catch (error) {
    await stopped(api);
    throw error;
  }
  const proxy = started(
    ["--experimental-strip-types", proxyScript],
    {
      ...process.env,
      E2E_PORT: String(options.proxyPort),
      E2E_API_PORT: String(options.apiPort),
      E2E_STOREFRONT_PORT: String(E2E_STOREFRONT_PORT),
    },
    `extra proxy ${String(options.proxyPort)}`,
  );
  const origin = `http://127.0.0.1:${String(options.proxyPort)}`;
  try {
    await waitForOk(`${origin}/store/config`, "the extra proxy", proxy);
  } catch (error) {
    await Promise.all([stopped(proxy), stopped(api)]);
    throw error;
  }
  return { origin, stop: async () => void (await Promise.all([stopped(proxy), stopped(api)])) };
}

/** Ports of the extra stacks: next to the suite's own (`E2E_PORT`), so several suites on one machine stay apart. */
export const EXTRA_PORTS = {
  offApi: E2E_PORT + 10,
  offProxy: E2E_PORT + 11,
  outageApi: E2E_PORT + 12,
  outageProxy: E2E_PORT + 13,
  outageRedis: E2E_PORT + 14,
  codApi: E2E_PORT + 15,
  codProxy: E2E_PORT + 16,
} as const;

/**
 * A TCP relay to the real Redis (`REDIS_URL`) that the test can cut: `cut()` closes it and every connection, so the API sees
 * Redis go away while it runs (a runtime outage, not a missing server at startup, which the API refuses).
 */
export interface RedisRelay {
  url: string;
  cut(): Promise<void>;
}

export async function startRedisRelay(redisUrl: string, port: number): Promise<RedisRelay> {
  const target = new URL(redisUrl);
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port || "6379"), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => socket.destroy());
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  const relayed = new URL(redisUrl);
  relayed.hostname = "127.0.0.1";
  relayed.port = String(port);
  return {
    url: relayed.toString(),
    cut: () =>
      new Promise<void>((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => done());
      }),
  };
}
