import type { RouterTransitionType } from "next";
import { navigationFeedback } from "./lib/navigation-feedback-store";

export const onRouterTransitionStart: (
  url: string,
  navigationType: RouterTransitionType,
) => void = (url) => {
  const destination = new URL(url, window.location.toString());
  if (destination.origin === window.location.origin) navigationFeedback.start(destination);
};
