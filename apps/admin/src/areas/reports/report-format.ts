/** Format once per report. Passing BigInt to Intl keeps grouping exact even on engines that round decimal strings. */
export function reportNumbers(locale: string, currency: string, exponent: number) {
  const counts = new Intl.NumberFormat(locale);
  const amounts = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
  const scale = 10n ** BigInt(exponent);
  const fractions = new Intl.NumberFormat(locale, {
    useGrouping: false,
    minimumIntegerDigits: Math.max(1, exponent),
  });

  function money(value: string): string {
    const minor = BigInt(value);
    const whole = minor / scale;
    const remainder = (minor < 0n ? -minor : minor) % scale;
    // BigInt has no negative zero. Preserve the sign on amounts between -1 and 0.
    return amounts
      .formatToParts(minor < 0n && whole === 0n ? -0 : whole)
      .map((part) => (part.type === "fraction" ? fractions.format(remainder) : part.value))
      .join("");
  }

  return { count: (value: string) => counts.format(BigInt(value)), money };
}
