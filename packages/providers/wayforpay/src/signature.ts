import { createHmac, timingSafeEqual } from "node:crypto";

export function signFields(fields: readonly string[], secret: string): string {
  return createHmac("md5", secret).update(fields.join(";"), "utf8").digest("hex");
}

export function signatureValid(
  fields: readonly string[],
  signature: unknown,
  secret: string,
): boolean {
  if (typeof signature !== "string" || !/^[a-fA-F0-9]{32}$/.test(signature)) return false;
  return timingSafeEqual(
    Buffer.from(signFields(fields, secret), "hex"),
    Buffer.from(signature, "hex"),
  );
}

/** Scalars retain their JSON number spelling; strings retain their decoded UTF-8 value. */
export interface RawObject {
  readonly values: Readonly<Record<string, unknown>>;
  readonly scalars: Readonly<Record<string, string>>;
}

/** Bounded strict JSON reader: duplicate keys at any depth and nested signed scalars are rejected. */
export function parseRawObject(bytes: Uint8Array): RawObject {
  if (bytes.byteLength === 0 || bytes.byteLength > 65_536)
    throw new RangeError("Invalid body size");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  let position = 0;
  const scalars: Record<string, string> = Object.create(null) as Record<string, string>;
  const space = () => {
    while (/[\t\n\r ]/.test(text[position] ?? "x")) position++;
  };
  const string = (): string => {
    const start = position++;
    while (position < text.length) {
      const character = text[position++];
      if (character === "\\") {
        position++;
        continue;
      }
      if (character === '"') return JSON.parse(text.slice(start, position)) as string;
    }
    throw new SyntaxError("Invalid JSON string");
  };
  const value = (depth: number, field?: string): unknown => {
    if (depth > 16) throw new RangeError("JSON nesting limit");
    space();
    const start = position;
    const first = text[position];
    if (first === '"') {
      const decoded = string();
      if (field !== undefined) scalars[field] = decoded;
      return decoded;
    }
    if (first === "{") {
      position++;
      space();
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      if (text[position] === "}") {
        position++;
        return result;
      }
      for (;;) {
        space();
        if (text[position] !== '"') throw new SyntaxError("Invalid JSON key");
        const name = string();
        if (Object.hasOwn(result, name)) throw new SyntaxError("Duplicate JSON key");
        space();
        if (text[position++] !== ":") throw new SyntaxError("Invalid JSON colon");
        result[name] = value(depth + 1, depth === 0 ? name : undefined);
        space();
        const delimiter = text[position++];
        if (delimiter === "}") return result;
        if (delimiter !== ",") throw new SyntaxError("Invalid JSON delimiter");
      }
    }
    if (first === "[") {
      position++;
      space();
      const result: unknown[] = [];
      if (text[position] === "]") {
        position++;
        return result;
      }
      for (;;) {
        result.push(value(depth + 1));
        space();
        const delimiter = text[position++];
        if (delimiter === "]") return result;
        if (delimiter !== ",") throw new SyntaxError("Invalid JSON array");
      }
    }
    const token = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
      text.slice(position),
    )?.[0];
    if (token === undefined) throw new SyntaxError("Invalid JSON scalar");
    position += token.length;
    const parsed: unknown = JSON.parse(text.slice(start, position));
    if (field !== undefined && typeof parsed === "number") scalars[field] = token;
    return parsed;
  };
  const values = value(0);
  space();
  if (
    position !== text.length ||
    typeof values !== "object" ||
    values === null ||
    Array.isArray(values)
  )
    throw new SyntaxError("Expected JSON object");
  return { values: values as Record<string, unknown>, scalars };
}

export function unambiguousText(value: string): boolean {
  return [...value].every((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code >= 32 && code !== 127 && character !== ";" && (code < 0xd800 || code > 0xdfff);
  });
}

export function scalarFields(raw: RawObject, names: readonly string[]): string[] | undefined {
  const fields = names.map((name) => raw.scalars[name]);
  return fields.every(
    (field): field is string =>
      field !== undefined && field.length <= 256 && unambiguousText(field),
  )
    ? fields
    : undefined;
}
