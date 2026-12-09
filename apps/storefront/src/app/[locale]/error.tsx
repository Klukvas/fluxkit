"use client";

import { ErrorView } from "../../components/status-views";
import { useI18n } from "../../components/i18n-provider";
import { localizedHref } from "../../lib/locale-path";

/** Renders inside the shell for any error below the locale layout (an API outage, a locale mismatch). */
export default function LocaleError({
  error,
  reset,
  retry,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  retry?: () => void;
}) {
  const { locale, t } = useI18n();
  return (
    <ErrorView
      t={t}
      digest={error.digest}
      homeHref={localizedHref(locale, "/")}
      // Next's retry re-fetches the failed server render, then resets the boundary; reset alone re-throws the same payload.
      onRetry={retry ?? reset}
    />
  );
}
