export type TransportClass =
  | "ECONNRESET"
  | "EPIPE"
  | "SOCKET_HANG_UP"
  | "ECONNREFUSED"
  | "TIMEOUT"
  | "RESPONSE_BODY"
  | "OTHER";

/** Pre-response connection failures that a read may retry once; anything else is final. */
export const RETRYABLE_TRANSPORT: readonly TransportClass[] = [
  "ECONNRESET",
  "EPIPE",
  "SOCKET_HANG_UP",
];

export function transportClass(error: unknown): TransportClass {
  if (!(error instanceof Error)) return "OTHER";
  const firstLine = (error.message.split("\n")[0] ?? "").replace(/^route\.fetch: /, "");
  if (/\bETIMEDOUT\b|Timeout \d+ms exceeded/.test(firstLine)) return "TIMEOUT";
  // Playwright 1.64.1 buffers the body before fetch resolves. Its response log marks
  // received headers even when a compressed-body reset rejects with a raw socket error.
  if (/^\s*(?:-\s*)?← \d{3}(?:\s|$)/m.test(error.message)) return "RESPONSE_BODY";
  if (/^(?:(?:read|write|connect) )?ECONNRESET\b/.test(firstLine)) return "ECONNRESET";
  if (/^(?:write )?EPIPE\b/.test(firstLine)) return "EPIPE";
  if (/^socket hang up(?:\s|$)/.test(firstLine)) return "SOCKET_HANG_UP";
  if (/^(?:connect )?ECONNREFUSED\b/.test(firstLine)) return "ECONNREFUSED";
  return "OTHER";
}
