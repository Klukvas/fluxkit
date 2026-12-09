import {
  AsYouType,
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  validatePhoneNumberLength,
  type CountryCode,
} from "libphonenumber-js/min";
import { Metadata } from "libphonenumber-js/core";
import metadata from "libphonenumber-js/metadata.min.json";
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

function maximumNationalLength(country: CountryCode): number {
  const plan = new Metadata(metadata);
  plan.selectNumberingPlan(country);
  return Math.max(...(plan.numberingPlan?.possibleLengths() ?? []));
}

function stripTrunkPrefix(digits: string, country: CountryCode): string {
  // Slot 5 is the literal national prefix in the pinned min metadata schema. Parsing also applies
  // transform rules that add territory area codes (JE/GG/IM, NANPA); editing must only remove digits.
  const convention = NATIONAL_PHONE_FORMATS[country];
  const prefix = convention?.trunkPrefix ?? metadata.countries[country]?.[5];
  if (typeof prefix !== "string" || prefix === "" || !digits.startsWith(prefix)) return digits;
  const national = digits.slice(prefix.length);
  if (convention === undefined && digits.length <= maximumNationalLength(country)) {
    const callingCode = getCountryCallingCode(country);
    const strippedNumber = `+${callingCode}${national}`;
    const unstrippedNumber = `+${callingCode}${digits}`;
    const stripped = checkPhone(strippedNumber, country);
    const unstripped = checkPhone(unstrippedNumber, country);
    // Even international parsing may remove a trunk prefix. Only an unchanged E.164 proves
    // that these exact digits are valid; ambiguous prefixes stay until length or validity decides.
    if (
      !stripped.ok ||
      stripped.e164 !== strippedNumber ||
      (unstripped.ok && unstripped.e164 === unstrippedNumber)
    )
      return digits;
  }
  return digits.endsWith(national) ? national : digits;
}

function formatNationalDigits(digits: string, country: CountryCode): string {
  if (digits === "") return "";
  const convention = NATIONAL_PHONE_FORMATS[country];
  if (convention === undefined) return new AsYouType(country).input(digits);
  // Reading stored values must never hide digits beyond a mask's capacity. Only edits cap them.
  if (digits.length > (convention.mask.match(/#/g)?.length ?? 0)) return digits;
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
function phoneEntryNationalDigits(
  raw: string,
  country: CountryCode,
  allowBareCallingCode = true,
): string | null {
  raw = normalizePhoneCharacters(raw);
  const digits = digitsOf(raw);
  const callingCode = getCountryCallingCode(country);
  if (raw.trimStart().startsWith("+")) {
    if (!digits.startsWith(callingCode)) return null;
    const national = digits.slice(callingCode.length);
    // International sources already contain national significant digits.
    return NATIONAL_PHONE_FORMATS[country] === undefined
      ? national
      : stripTrunkPrefix(national, country);
  }
  const convention = NATIONAL_PHONE_FORMATS[country];
  const nationalLength = convention?.mask.match(/#/g)?.length;
  const hasCallingCode =
    allowBareCallingCode &&
    digits.startsWith(callingCode) &&
    (nationalLength === undefined
      ? validatePhoneNumberLength(`+${digits}`) === undefined
      : digits.length > nationalLength);
  if (hasCallingCode && convention === undefined) return digits.slice(callingCode.length);
  return stripTrunkPrefix(hasCallingCode ? digits.slice(callingCode.length) : digits, country);
}

/** Full entries may include a calling code; typing `380…` digit by digit deliberately does not strip it. */
export function normalizePhoneEntry(
  raw: string,
  country: CountryCode,
  allowBareCallingCode = true,
): string {
  const national = phoneEntryNationalDigits(raw, country, allowBareCallingCode);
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
  return {
    text,
    caret:
      anchor === digits.length
        ? text.length
        : caretAfter(text, Math.max(0, anchor - (digits.length - national.length))),
  };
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
      NATIONAL_PHONE_FORMATS[country] !== undefined && stripTrunk,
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
export function editPhone(
  edit: PhoneEdit,
  country: CountryCode,
  allowBareCallingCode = true,
): PhoneEditResult {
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
    const text = normalizePhoneEntry(next, country, allowBareCallingCode);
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

/** Parsed territory when known, otherwise the metadata's main territory (US for +1, GB for +44). */
export function phoneCountryOf(
  value: string,
  defaultCountry: CountryCode,
): CountryCode | undefined {
  value = normalizePhoneCharacters(value).trimStart();
  if (!value.startsWith("+")) return defaultCountry;
  const parsed = parsePhoneNumberFromString(value);
  if (parsed?.country !== undefined) return parsed.country;
  const formatter = new AsYouType();
  formatter.input(value);
  const code = formatter.getCallingCode();
  // This is the numbering-plan order, NOT getCountries()' alphabetical order.
  return code === undefined ? undefined : metadata.country_calling_codes[code]?.[0];
}

/** Remove only the calling code; reading/prefilling a value never caps or strips national digits. */
export function phoneNationalText(
  value: string,
  country: CountryCode,
  defaultCountry: CountryCode,
): string {
  const normalized = normalizePhoneCharacters(value);
  if (country === defaultCountry && !normalized.startsWith("+")) return value;
  if (!normalized.startsWith("+")) return value;
  const digits = digitsOf(normalized);
  const code = getCountryCallingCode(country);
  if (!digits.startsWith(code) || digits.length <= code.length) return value;
  return formatNationalDigits(digits.slice(code.length), country);
}

/** The forms keep one string: shop-country national text, otherwise calling code plus national text. */
export function phoneValueOf(
  nationalText: string,
  country: CountryCode,
  defaultCountry: CountryCode,
): string {
  if (country === defaultCountry || nationalText === "" || nationalText.startsWith("+"))
    return nationalText;
  return `+${getCountryCallingCode(country)} ${nationalText}`;
}

/** A deliberate country change keeps digits up to the new mask's maximum (UA: nine); no mask means no cap. */
export function remaskPhoneNationalText(text: string, country: CountryCode): string {
  const digits = digitsOf(text).slice(0, NATIONAL_PHONE_FORMATS[country]?.mask.match(/#/g)?.length);
  return formatNationalDigits(digits, country);
}

/** Only an unambiguous complete shop-default number may omit its international marker. */
function isBareDefaultCountryEntry(
  digits: string,
  country: CountryCode,
  defaultCountry: CountryCode,
): boolean {
  if (!digits.startsWith(getCountryCallingCode(defaultCountry))) return false;
  if (digits.length <= maximumNationalLength(defaultCountry)) return false;
  const parsed = parsePhoneNumberFromString(`+${digits}`);
  return (
    parsed?.country === defaultCountry &&
    parsed.isValid() &&
    !checkPhone(phoneFieldNumber(digits, country), country).ok
  );
}

/** Bare digits stay national to the selection, except the unambiguous shop-default case; 00 needs full replacement. */
export function editPhoneEntry(
  edit: PhoneEdit,
  country: CountryCode,
  defaultCountry: CountryCode,
): { country: CountryCode; nationalText: string; caret: number } {
  edit = normalizePhoneEdit(edit);
  const change = changedRange(edit.previous, edit.next);
  const full = isFullReplacement(edit, change, isMultiInsertion(edit, change));
  const plus = edit.next.indexOf("+");
  const digits = digitsOf(edit.next);
  const candidate =
    plus >= 0
      ? `+${digitsOf(edit.next.slice(plus))}`
      : full && digits.startsWith("00")
        ? `+${digits.slice(2)}`
        : isBareDefaultCountryEntry(digits, country, defaultCountry)
          ? `+${digits}`
          : undefined;
  const detected = candidate === undefined ? undefined : phoneCountryOf(candidate, country);
  if (
    candidate !== undefined &&
    detected !== undefined &&
    digitsOf(candidate).length > getCountryCallingCode(detected).length
  ) {
    const result = editPhone(
      plus >= 0 ? edit : { ...edit, next: candidate, caret: candidate.length },
      detected,
    );
    return { country: detected, nationalText: result.text, caret: result.caret };
  }
  if (plus >= 0 || (candidate !== undefined && detected !== undefined)) {
    const text = new AsYouType().input(candidate ?? "+");
    return {
      country,
      nationalText: text,
      caret:
        plus < 0
          ? text.length
          : caretAfter(
              text,
              digitsOf(edit.next.slice(plus, edit.caret)).length + (edit.caret > plus ? 1 : 0),
            ),
    };
  }
  const result = editPhone(edit, country, false);
  return { country, nationalText: result.text, caret: result.caret };
}

export interface PhoneCountryOption {
  country: CountryCode;
  name: string;
  dial: string;
  flag: string;
}

/** Configured head first, then localized alphabetical order; names and flags are data, never template copy. */
export function phoneCountryOptions(
  locale: string,
  defaultCountry: CountryCode,
  preferred: readonly CountryCode[],
): PhoneCountryOption[] {
  const countries = getCountries();
  const names = new Intl.DisplayNames([locale], { type: "region" });
  const collator = new Intl.Collator(locale);
  const head = [
    ...new Set([defaultCountry, ...preferred.filter((country) => countries.includes(country))]),
  ];
  const option = (country: CountryCode): PhoneCountryOption => ({
    country,
    name: names.of(country) ?? country,
    dial: `+${getCountryCallingCode(country)}`,
    flag: [...country]
      .map((letter) => String.fromCodePoint(0x1f1e6 + letter.charCodeAt(0) - 65))
      .join(""),
  });
  return [
    ...head.map(option),
    ...countries
      .filter((country) => !head.includes(country))
      .map(option)
      .sort((a, b) => collator.compare(a.name, b.name) || a.country.localeCompare(b.country, "en")),
  ];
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

/** A stored phone (order contact, account) shown the way the checkout summary shows the same number. */
export function storedPhoneDisplay(stored: string, country: CountryCode): string {
  return phoneFieldDisplay(phoneFieldText(stored, country), country);
}
