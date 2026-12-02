/*
 * Exact formatting of decimal digit strings on engines whose `Intl.NumberFormat` rounds a decimal STRING (before
 * NumberFormat v3 a string goes through Number, so "9007199254740993" silently becomes ...992). Everything the locale
 * decides (its digits, group separator, grouping sizes, minimum grouping, sign and currency placement) is read from
 * `formatToParts` of small numbers, which every engine formats exactly; the digits themselves are never a Number.
 */

/** The part of `Intl.NumberFormat` used here (a test can hand in an engine that rounds). */
export interface PartsFormatter {
  format(value: `${number}`): string;
  formatToParts(value: number | `${number}`): Intl.NumberFormatPart[];
}

interface DigitShape {
  /** The locale's digit for 0 to 9 (Arabic-Indic, Devanagari, ... or ASCII). */
  digits: readonly string[];
  group: string;
  /** The size of the last group (3) and of the groups before it (3, or 2 in en-IN). */
  primary: number;
  secondary: number;
  /** 1: "1 234"; 2: "1234" but "12 345" (pl, es). */
  minimumGroupingDigits: number;
}

/** A safe integer whose formatted parts show every digit 0-9 and at least three groups. */
const SHAPE_PROBE = 1_234_567_890;
const PROBE_DIGITS = "1234567890";

function integerParts(parts: readonly Intl.NumberFormatPart[]): string[] {
  return parts.filter((part) => part.type === "integer").map((part) => part.value);
}

function shapeOf(formatter: PartsFormatter): DigitShape {
  const parts = formatter.formatToParts(SHAPE_PROBE);
  const groups = integerParts(parts);
  const shown = Array.from(groups.join(""));
  if (shown.length !== PROBE_DIGITS.length) {
    throw new Error("The locale's digits could not be read from formatToParts.");
  }
  const digits = Array.from({ length: 10 }, (_, digit) => {
    const at = PROBE_DIGITS.indexOf(String(digit));
    return shown[at] as string;
  });
  const lastGroup = groups.at(-1) ?? "";
  const beforeLast = groups.at(-2) ?? lastGroup;
  const primary = Array.from(lastGroup).length;
  const grouped = groups.length > 1;
  return {
    digits,
    group: parts.find((part) => part.type === "group")?.value ?? "",
    primary: grouped ? primary : Number.POSITIVE_INFINITY,
    secondary: grouped && groups.length > 2 ? Array.from(beforeLast).length : primary,
    minimumGroupingDigits: integerParts(formatter.formatToParts(1000)).length > 1 ? 1 : 2,
  };
}

const shapes = new WeakMap<PartsFormatter, DigitShape>();

function cachedShape(formatter: PartsFormatter): DigitShape {
  let shape = shapes.get(formatter);
  if (shape === undefined) {
    shape = shapeOf(formatter);
    shapes.set(formatter, shape);
  }
  return shape;
}

function localDigits(ascii: string, shape: DigitShape): string {
  return Array.from(ascii, (digit) => shape.digits[Number(digit)] as string).join("");
}

/** The digits cut into groups from the right: the last one `width` long, every one before it `nextWidth`. */
function splitGroups(ascii: string, width: number, nextWidth: number): string[] {
  if (ascii.length <= width) return [ascii];
  return [...splitGroups(ascii.slice(0, -width), nextWidth, nextWidth), ascii.slice(-width)];
}

/** "9007199254740993" grouped as the locale groups it, in its digits. */
function groupInteger(ascii: string, shape: DigitShape): string {
  const groupedAtAll =
    Number.isFinite(shape.primary) && ascii.length >= shape.primary + shape.minimumGroupingDigits;
  if (!groupedAtAll) return localDigits(ascii, shape);
  return splitGroups(ascii, shape.primary, shape.secondary)
    .map((group) => localDigits(group, shape))
    .join(shape.group);
}

/**
 * Formats a base-10 decimal string (`"-91000000000000.01"`, digits already validated) exactly with `formatter`: the
 * template is the formatter's own parts for 1 or -1, so the sign, the currency and its spacing stay where the locale puts
 * them; its integer is replaced by the grouped digits and its fraction by the given fraction digits.
 */
export function formatDecimalByHand(decimal: string, formatter: PartsFormatter): string {
  const shape = cachedShape(formatter);
  const negative = decimal.startsWith("-");
  const [integer = "", fraction = ""] = (negative ? decimal.slice(1) : decimal).split(".");
  // 1 and -1 have exactly one integer part and no group.
  return formatter
    .formatToParts(negative ? -1 : 1)
    .map((part) => {
      if (part.type === "integer") return groupInteger(integer, shape);
      if (part.type === "fraction") return localDigits(fraction, shape);
      return part.value;
    })
    .join("");
}

/** A value above 2^53 whose neighbours round to it differently: an engine going through Number prints ...992. */
const EXACTNESS_PROBE = "9007199254740993";

/**
 * True when `formatter` formats a decimal string exactly (NumberFormat v3). It formats the probe and reads its digits back
 * in the locale's numbering system: any grouping is ignored, only the digits must survive.
 */
export function formatsDecimalStringsExactly(formatter: PartsFormatter): boolean {
  const shape = cachedShape(formatter);
  const shown = Array.from(formatter.format(EXACTNESS_PROBE))
    .map((character) => shape.digits.indexOf(character))
    .filter((digit) => digit >= 0)
    .join("");
  return shown === EXACTNESS_PROBE;
}
