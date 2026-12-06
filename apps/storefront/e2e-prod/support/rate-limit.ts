export class RateLimitError extends Error {
  readonly retryAfter: number | undefined;

  constructor(route: string, retryAfter: number | undefined) {
    super(
      `rate limited: ${route}, ${retryAfter === undefined ? "Retry-After missing or invalid; wait unknown" : `retry after ${String(retryAfter)} s`}`,
    );
    this.retryAfter = retryAfter;
  }
}

/** Use only a sanitized requestSummary; dynamic route segments and query values stay private. */
export function rateLimitError(summary: string, header: string | undefined): RateLimitError {
  const value = header?.trim() ?? "";
  let seconds: number | undefined;
  if (/^\d+$/.test(value)) {
    const delay = Number(value);
    if (Number.isSafeInteger(delay)) seconds = delay;
  } else if (/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
    const until = Date.parse(value);
    if (Number.isFinite(until)) seconds = Math.max(0, Math.ceil((until - Date.now()) / 1_000));
  }
  return new RateLimitError(summary.split(" ").at(-1) ?? "/[redacted]", seconds);
}

export async function withCleanupRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (
      !(error instanceof RateLimitError) ||
      error.retryAfter === undefined ||
      error.retryAfter > 120
    )
      throw error;
    const delay = error.retryAfter * 1_000;
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    return operation();
  }
}
