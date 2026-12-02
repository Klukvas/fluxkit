import {
  AsYouType,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  validatePhoneNumberLength,
  type CountryCode,
} from "libphonenumber-js/min";
import { clientFailure, type Failure } from "./failure";

/**
 * The checkout's phone field (owner decision 2026-11-02: `libphonenumber-js`, its small "min" metadata build). Pure.
 *
 * - The default country is the shop's (`checkoutConfig.phoneDefaultCountry`, `UA`): a number typed without `+` is read as a
 *   number of that country, one typed with `+` as international.
 * - The shared PhoneField shows a national mask beside the calling code, or an international entry after `+`.
 *   `editPhone` keeps the caret anchored to digits while typing, deleting or replacing text.
 * - On submit `checkPhone` refuses a number of a wrong length or one the metadata cannot read (friendly per-field texts),
 *   and gives the E.164 form (`+380501234567`) that the request carries. The API keeps its own, wider rule
 *   (`normalizePhone` in core: optional `+`, 7 to 15 digits): nothing on the server is loosened; E.164 passes it.
 * - The "min" metadata checks the length and the country, not every number range, so a well-formed but unassigned number
 *   can pass; that is accepted (the shop calls or messages the shopper).
 */

export type PhoneProblem = "too_short" | "too_long" | "invalid";

export type PhoneCheck = { ok: true; e164: string } | { ok: false; problem: PhoneProblem };

export function checkPhone(text: string, country: CountryCode): PhoneCheck {
  const trimmed = normalizePhoneCharacters(text).trim();
  const length = validatePhoneNumberLength(trimmed, country);
  if (length === "TOO_SHORT") return { ok: false, problem: "too_short" };
  if (length === "TOO_LONG") return { ok: false, problem: "too_long" };
  if (length !== undefined) return { ok: false, problem: "invalid" };
  const parsed = parsePhoneNumberFromString(trimmed, country);
  if (parsed === undefined || !parsed.isValid()) return { ok: false, problem: "invalid" };
  return { ok: true, e164: parsed.number };
}

/** The message of a refused phone, shown on the field (`checkout.field.phone.error.<problem>`). */
export function phoneFailure(path: string, problem: PhoneProblem): Failure {
  return clientFailure("errors.validation_failed", [
    { path, code: problem, messageKey: `checkout.field.phone.error.${problem}` },
  ]);
}

/** Country conventions, independent of a shop's design. Slots also bound national entry length. */
export const NATIONAL_PHONE_FORMATS: Partial<
  Record<CountryCode, Readonly<{ mask: string; trunkPrefix: string }>>
> = { UA: { mask: "(##) ###-##-##", trunkPrefix: "0" } };

function normalizePhoneCharacters(text: string): string {
  return text.replace(/[０-９＋]/g, (character) =>
    character === "＋" ? "+" : String(character.charCodeAt(0) - "０".charCodeAt(0)),
  );
}

const digitsOf = (text: string): string => normalizePhoneCharacters(text).replace(/\D/g, "");

function stripTrunkPrefix(digits: string, country: CountryCode): string {
  const convention = NATIONAL_PHONE_FORMATS[country];
  if (convention !== undefined) {
    return digits.startsWith(convention.trunkPrefix)
      ? digits.slice(convention.trunkPrefix.length)
      : digits;
  }
  // The library owns trunk rules for countries for which we have no explicit convention.
  return parsePhoneNumberFromString(digits, country)?.nationalNumber ?? digits;
}

function formatNationalDigits(digits: string, country: CountryCode): string {
  if (digits === "") return "";
  const convention = NATIONAL_PHONE_FORMATS[country];
  if (convention === undefined) return new AsYouType(country).input(digits);
  let used = 0;
  let text = "";
  for (const character of convention.mask) {
    if (character === "#") {
      if (used === digits.length) break;
      text += digits[used];
      used += 1;
    } else if (used < digits.length || character === ")") {
      text += character;
    }
  }
  return text;
}

/** Uncapped national digits after entry-prefix handling; null denotes another country's international entry. */
function phoneEntryNationalDigits(raw: string, country: CountryCode): string | null {
  raw = normalizePhoneCharacters(raw);
  const digits = digitsOf(raw);
  const callingCode = getCountryCallingCode(country);
  if (raw.trimStart().startsWith("+")) {
    if (!digits.startsWith(callingCode)) return null;
    return stripTrunkPrefix(digits.slice(callingCode.length), country);
  }
  const convention = NATIONAL_PHONE_FORMATS[country];
  const nationalLength = convention?.mask.match(/#/g)?.length;
  const hasCallingCode =
    digits.startsWith(callingCode) &&
    (nationalLength === undefined
      ? validatePhoneNumberLength(`+${digits}`) === undefined
      : digits.length > nationalLength);
  return stripTrunkPrefix(hasCallingCode ? digits.slice(callingCode.length) : digits, country);
}

/** Full entries may include a calling code; typing `380…` digit by digit deliberately does not strip it. */
export function normalizePhoneEntry(raw: string, country: CountryCode): string {
  const national = phoneEntryNationalDigits(raw, country);
  if (national === null) return new AsYouType().input(`+${digitsOf(raw)}`);
  const capped = national.slice(0, NATIONAL_PHONE_FORMATS[country]?.mask.match(/#/g)?.length);
  return formatNationalDigits(capped, country);
}

/**
 * Restoration may change punctuation and strip recognized entry prefixes, but must never cap digits.
 * Compare the result with the SAME uncapped prefix handling used by normalizePhoneEntry; foreign international entries
 * keep all their digits. If formatting loses any significant digit, leave the original text for validation to refuse.
 */
export function restorePhoneFieldText(text: string, country: CountryCode): string {
  const normalized = normalizePhoneEntry(text, country);
  const significant = phoneEntryNationalDigits(text, country) ?? digitsOf(text);
  return digitsOf(normalized) === significant ? normalized : text;
}

export interface PhoneEdit {
  previous: string;
  next: string;
  caret: number;
  inputType?: string | undefined;
  selection?: { value: string; start: number; end: number };
}

/** A caret is anchored to digits (and the international `+`), never to inserted punctuation. */
function caretAfter(text: string, count: number): number {
  if (count === 0) return text.startsWith("(") ? 1 : 0;
  let seen = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (/[\d+]/.test(text[index] as string)) seen += 1;
    if (seen === count) return index + 1;
  }
  return text.length;
}

function changedRange(
  previous: string,
  next: string,
): { start: number; end: number; inserted: string } {
  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start])
    start += 1;
  let suffix = 0;
  while (
    suffix < previous.length - start &&
    suffix < next.length - start &&
    previous[previous.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix += 1;
  return {
    start,
    end: previous.length - suffix,
    inserted: next.slice(start, next.length - suffix),
  };
}

type PhoneEditResult = { text: string; caret: number };
type PhoneChange = ReturnType<typeof changedRange>;

function isMultiInsertion(edit: PhoneEdit, change: PhoneChange): boolean {
  return (
    ["insertFromPaste", "insertFromDrop", "insertReplacementText"].includes(edit.inputType ?? "") ||
    (edit.selection !== undefined && change.inserted.length > 1) ||
    digitsOf(edit.next).length - digitsOf(edit.previous).length > 1 ||
    (edit.inputType === undefined && change.start === 0 && change.end === edit.previous.length)
  );
}

function startInternationalEntry(
  { next, caret }: PhoneEdit,
  country: CountryCode,
  fullEntry: boolean,
  stripTrunk: boolean,
): PhoneEditResult {
  // A plus entered anywhere starts a fresh international entry; preceding national digits are discarded.
  const plus = next.indexOf("+");
  const tail = `+${digitsOf(next.slice(plus))}`;
  if (fullEntry) {
    const text = normalizePhoneEntry(tail, country);
    return { text, caret: text.length };
  }
  const before = digitsOf(next.slice(plus, caret)).length + (caret > plus ? 1 : 0);
  return formatInternationalEdit(digitsOf(tail), before - 1, country, stripTrunk);
}

function digitsAfterEdit(
  { previous, next, caret, inputType, selection }: PhoneEdit,
  change: PhoneChange,
): { digits: string; anchor: number } {
  const digits = digitsOf(next);
  const anchor = digitsOf(next.slice(0, caret)).length;
  const removed = previous.slice(change.start, change.end);
  const singleDelete =
    (selection === undefined && inputType === undefined) ||
    inputType === "deleteContentBackward" ||
    inputType === "deleteContentForward";
  if (
    (selection !== undefined && selection.start !== selection.end) ||
    !singleDelete ||
    removed.length !== 1 ||
    /[\d+]/.test(removed) ||
    change.inserted !== "" ||
    digits !== digitsOf(previous)
  )
    return { digits, anchor };
  const before = digitsOf(previous.slice(0, change.start)).length;
  const forward = inputType === "deleteContentForward";
  const index = forward ? before : before - 1;
  if (index < 0 || index >= digits.length) return { digits, anchor };
  return {
    digits: digits.slice(0, index) + digits.slice(index + 1),
    anchor: forward ? before : index,
  };
}

function formatEditedDigits(
  digits: string,
  anchor: number,
  country: CountryCode,
  stripTrunk: boolean,
): PhoneEditResult {
  const national = stripTrunk ? stripTrunkPrefix(digits, country) : digits;
  const capped = national.slice(0, NATIONAL_PHONE_FORMATS[country]?.mask.match(/#/g)?.length);
  const text = formatNationalDigits(capped, country);
  // Length capping must not change the anchor before that cap.
  return { text, caret: caretAfter(text, Math.max(0, anchor - (digits.length - national.length))) };
}

function formatInternationalEdit(
  digits: string,
  anchor: number,
  country: CountryCode,
  stripTrunk: boolean,
): PhoneEditResult {
  const callingCode = getCountryCallingCode(country);
  if (digits.startsWith(callingCode) && digits.length > callingCode.length) {
    return formatEditedDigits(
      digits.slice(callingCode.length),
      anchor - callingCode.length,
      country,
      stripTrunk,
    );
  }
  const text = new AsYouType().input(`+${digits}`);
  return { text, caret: caretAfter(text, anchor + 1) };
}

function normalizePhoneEdit(edit: PhoneEdit): PhoneEdit {
  const { selection, ...entry } = edit;
  return {
    ...entry,
    previous: normalizePhoneCharacters(edit.previous),
    next: normalizePhoneCharacters(edit.next),
    ...(selection?.value === edit.previous ? { selection } : {}),
  };
}

function isFullReplacement(edit: PhoneEdit, change: PhoneChange, multiInsert: boolean): boolean {
  const { previous, next, inputType, selection } = edit;
  // A partial edit of a formatted value leaves its surrounding mask in place.
  const removedFormat = /[^\d+]/.test(previous) && /^\+?\d+$/.test(next);
  return (
    previous === "" ||
    removedFormat ||
    (selection === undefined
      ? multiInsert && change.start === 0 && change.end === previous.length
      : (selection.start === 0 && selection.end === previous.length) ||
        (inputType === undefined &&
          Math.max(change.end - change.start, change.inserted.length) > 1))
  );
}

/** Full replacements may carry prefixes; partial inserts must not reinterpret existing digits. */
export function editPhone(edit: PhoneEdit, country: CountryCode): PhoneEditResult {
  edit = normalizePhoneEdit(edit);
  const { previous, next, caret, inputType } = edit;
  const international = previous.startsWith("+");
  const change = changedRange(previous, next);
  const multiInsert = isMultiInsertion(edit, change);
  const fullEntry = isFullReplacement(edit, change, multiInsert);
  if (!international && next.includes("+")) {
    return startInternationalEntry(edit, country, fullEntry, !multiInsert);
  }
  if (fullEntry) {
    const text = normalizePhoneEntry(next, country);
    return { text, caret: text.length };
  }
  if (international && !next.includes("+")) {
    // Deleting the international marker clears the entry; full paste/autofill was normalized above.
    if (!inputType?.startsWith("insert")) return { text: "", caret: 0 };
    const { digits, anchor } = digitsAfterEdit(edit, change);
    return formatEditedDigits(digits, anchor, country, !multiInsert);
  }
  const { digits, anchor } = digitsAfterEdit(edit, change);
  return international
    ? formatInternationalEdit(digits, anchor - (caret === 0 ? 1 : 0), country, !multiInsert)
    : formatEditedDigits(digits, anchor, country, !multiInsert);
}

/** Validation and submission always include the adornment's calling code. */
export function phoneFieldNumber(fieldText: string, country: CountryCode): string {
  fieldText = normalizePhoneCharacters(fieldText);
  if (fieldText === "" || fieldText.startsWith("+")) return fieldText;
  return `+${getCountryCallingCode(country)}${digitsOf(fieldText)}`;
}

/** Stored values may predate this field; retain a best-effort editable representation even when invalid. */
export function phoneFieldText(stored: string, country: CountryCode): string {
  stored = normalizePhoneCharacters(stored);
  const parsed = parsePhoneNumberFromString(stored, country);
  if (parsed?.isValid()) {
    return parsed.country === country
      ? formatNationalDigits(parsed.nationalNumber, country)
      : parsed.formatInternational();
  }
  if (!stored.startsWith("+")) return stored;
  const formatted = new AsYouType().input(stored);
  // Legacy invalid values must survive an unrelated profile save without losing digits.
  return digitsOf(formatted) === digitsOf(stored) ? formatted : stored;
}

export function phonePlaceholder(country: CountryCode): string {
  return NATIONAL_PHONE_FORMATS[country]?.mask.replaceAll("#", "_") ?? "";
}

/** A summary includes the calling code displayed beside a national field entry. */
export function phoneFieldDisplay(fieldText: string, country: CountryCode): string {
  if (fieldText === "" || fieldText.startsWith("+")) return fieldText;
  return `+${getCountryCallingCode(country)} ${fieldText}`;
}
