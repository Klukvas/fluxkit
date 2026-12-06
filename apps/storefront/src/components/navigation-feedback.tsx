"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { MAIN_CONTENT_ID } from "../layout/navigation";
import { navigationFeedback } from "../lib/navigation-feedback-store";

const idle = () => "idle" as const;

function useNavigationStatus() {
  return useSyncExternalStore(navigationFeedback.subscribe, navigationFeedback.getSnapshot, idle);
}

function NavigationEndDetector() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  useEffect(() => {
    if (pathname !== null) navigationFeedback.commit(pathname, search);
  }, [pathname, search]);
  return null;
}

export function NavigationPendingBar() {
  const status = useNavigationStatus();
  return <div aria-hidden="true" hidden={status !== "visible"} className="fk-navigation-pending" />;
}

export function NavigationFeedback({ children }: { children: ReactNode }) {
  const status = useNavigationStatus();
  useEffect(() => {
    window.addEventListener("pagehide", navigationFeedback.finish);
    return () => window.removeEventListener("pagehide", navigationFeedback.finish);
  }, []);

  return (
    <>
      {/* ADR 0048 decision 2: only the detector suspends. It renders no content or input. */}
      <Suspense fallback={null}>
        <NavigationEndDetector />
      </Suspense>
      <main
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
        className="flex-1 focus:outline-none"
        aria-busy={status !== "idle" || undefined}
      >
        {children}
      </main>
    </>
  );
}
