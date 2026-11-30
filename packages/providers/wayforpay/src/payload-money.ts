/** Decimal wire amounts never pass through floating point multiplication or rounding. */
export function majorAmountOf(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new RangeError("Invalid minor amount");
  const units = BigInt(minor);
  return `${units / 100n}.${String(units % 100n).padStart(2, "0")}`;
}

export function minorAmountOf(major: string): number | undefined {
  if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(major) || major.length > 20) return undefined;
  const [whole = "0", fraction = ""] = major.split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : undefined;
}
