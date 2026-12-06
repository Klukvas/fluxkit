import { LOADING_REVEAL_DELAY_MS } from "./loading-reveal";

const NAVIGATION_PENDING_TIMEOUT_MS = 10_000;
type NavigationStatus = "idle" | "pending" | "visible";

function routeKey(pathname: string, search: string): string {
  return `${pathname}?${search}`;
}

export function createNavigationFeedback(initialUrl?: URL) {
  let committed =
    initialUrl === undefined
      ? undefined
      : routeKey(initialUrl.pathname, initialUrl.searchParams.toString());
  let status: NavigationStatus = "idle";
  let reveal: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function publish(next: NavigationStatus) {
    if (status === next) return;
    status = next;
    for (const listener of listeners) listener();
  }

  function finish() {
    clearTimeout(reveal);
    clearTimeout(timeout);
    publish("idle");
  }

  return {
    getSnapshot: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    finish,
    start(destination: URL) {
      // On Back/Forward, location already points at the destination. Compare with the last rendered route.
      if (routeKey(destination.pathname, destination.searchParams.toString()) === committed) {
        // This supersedes pending work without a pathname or query change for the detector to see.
        if (status !== "idle") finish();
        return;
      }
      if (status === "idle") {
        reveal = setTimeout(() => publish("visible"), LOADING_REVEAL_DELAY_MS);
        publish("pending");
      }
      // A new transition while pending keeps the indicator and gets its own watchdog.
      clearTimeout(timeout);
      timeout = setTimeout(finish, NAVIGATION_PENDING_TIMEOUT_MS);
    },
    commit(pathname: string, search: string) {
      const current = routeKey(pathname, search);
      if (current === committed) return;
      committed = current;
      finish();
    },
  };
}

export const navigationFeedback = createNavigationFeedback(
  typeof window === "undefined" ? undefined : new URL(window.location.toString()),
);
