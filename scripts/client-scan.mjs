// Secrets/PII guard for client sources and reference designs (ADR 0065).
import { Buffer, isUtf8 } from "node:buffer";
import { readFileSync } from "node:fs";
import { extname } from "node:path";

// One filename policy for overlay validation and scanning, always checked before opening bytes.
export function isSecretPath(path) {
  return path
    .split("/")
    .some((part) => /^(?:\.env|id_rsa)|\.env$|\.env\.|\.(?:pem|key|p12|pfx)$/i.test(part));
}

export function decodeText(path, bytes) {
  if (!isUtf8(bytes) || bytes.includes(0)) throw new Error(`${path}: unsupported text encoding`);
  return bytes.toString("utf8");
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Explicit placeholders: RFC 2606 example domains (including subdomains), and the template's
// unassigned +380 00 range (config/contacts.ts, demo-content.json). No blanket test-key exemption.
function placeholderEmail(address) {
  return /@(?:[a-z0-9-]+\.)*example\.(?:com|org|net)$/i.test(address);
}

function binaryAsset(path, bytes) {
  const starts = (hex) => bytes.subarray(0, hex.length / 2).equals(Buffer.from(hex, "hex"));
  switch (extname(path).toLowerCase()) {
    case ".woff2":
      return bytes.subarray(0, 4).toString() === "wOF2";
    case ".woff":
      return bytes.subarray(0, 4).toString() === "wOFF";
    case ".png":
      return starts("89504e470d0a1a0a");
    case ".webp":
      return (
        bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
      );
    case ".jpg":
    case ".jpeg":
      return starts("ffd8ff");
    case ".gif":
      return ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString());
    case ".ico":
      return starts("00000100");
    case ".avif":
      return bytes.subarray(4, 12).toString() === "ftypavif";
    default:
      return false;
  }
}

function hasPhone(line) {
  const text = line
    // A barcode label applies only to its following number, even on a "Phone case" line.
    .replace(
      /(?:^|[^\p{L}\p{N}_])(?:UPC|EAN|GTIN|barcode|штрихкод)["']?\s*[:=]?\s*["']?\d+\b/giu,
      " ",
    )
    .replace(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gi, "")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
    .replace(/(?:0x|#)[a-f0-9]+\b/gi, "")
    .replace(
      /(?<![\w:-])(?:d|points|viewBox|x|y|width|height)\s*=\s*["'][0-9\s.,+eEMmZzLlHhVvCcSsQqTtAa-]+["']/g,
      "",
    );
  const context =
    /(?:^|[^\p{L}\p{N}_])(?:phone|tel|telephone|mobile|телефон|тел)(?=$|[^\p{L}\p{N}_])|(?:phone|telephone|mobile)(?:number)?(?=$|[^\p{L}\p{N}_])|[a-z]+phone(?:number)?(?=$|[^\p{L}\p{N}_])/iu.test(
      text,
    );
  return [...text.matchAll(/(?<![\w.+-])\+?\d[\d ().-]*\d(?![\w-]|\.[\w])/g)].some(([phone]) => {
    const digits = phone.replace(/\D/g, "");
    if (/^38000\d{7}$/.test(digits)) return false;
    if (digits.length < 9 || digits.length > 15) return false;
    if (phone.startsWith("+")) return true;
    // Bare EAN/GTIN values are data, even on a line that also mentions a phone.
    if (/^\d{13}$/.test(phone)) return false;
    return context || /^0\d{2}[ .()-]+\d{3}[ .()-]+\d{2}[ .()-]+\d{2}$/.test(phone);
  });
}

// Only the two base-hash fields of manifest records are exempt, never arbitrary client JSON.
function maskManifestHashes(path, text) {
  if (!/^clients\/[^/]+\/client\.json$/.test(path)) return text;
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return text;
  }
  const hashes = new Set(
    ["replaces", "removes"].flatMap((kind) =>
      object(manifest?.[kind])
        ? Object.values(manifest[kind]).flatMap((base) =>
            object(base) ? [base.sha256, base.blob] : [],
          )
        : [],
    ),
  );
  return text.replace(/"(?:sha256|blob)"\s*:\s*"([a-f0-9]+)"/g, (field, hash) =>
    hashes.has(hash) ? field.replace(hash, " ".repeat(hash.length)) : field,
  );
}

// Exempt only numeric SVG geometry attributes in reference mockups, not their scripts, URLs or text.
function maskGeometry(path, text) {
  if (!/^clients\/[^/]+\/design\/.+\.(?:html|svg)$/.test(path)) return text;
  const blocks = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi;
  const tags = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<(?:svg|path|polyline|polygon)\b[^<>]*>/gi;
  return text.replace(blocks, (block, executable) =>
    executable
      ? block
      : block.replace(tags, (tag, nestedExecutable) =>
          nestedExecutable
            ? tag
            : tag.replace(
                /(?<![\w:-])(?:d|points|viewBox)\s*=\s*["'][0-9\s.,+eEMmZzLlHhVvCcSsQqTtAa-]+["']/g,
                (attribute) => attribute.replace(/[^\r\n]/g, " "),
              ),
        ),
  );
}

function hasLongBase64(line) {
  // Match complete encoded tokens, not the alphabet-compatible fragment before a filename's dot.
  const candidates = /(?<![a-z0-9+/_=.-])[a-z0-9+/_-]{40,}={0,2}(?=$|[\s"'`,;<>)}\]]|\.(?=$|\s))/gi;
  return [...line.matchAll(candidates)].some(([token]) => {
    // CSS custom property names are identifiers, including declarations and var() references.
    if (/^--[a-z0-9_-]+$/i.test(token)) return false;
    const normalized = token.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
    return Buffer.from(normalized, "base64").toString("base64").replace(/=+$/, "") === normalized;
  });
}

function maskHashContext(line) {
  return line.replace(/(?<![a-z0-9])[a-f0-9]{32,}(?![a-z0-9])/gi, (hash, offset) => {
    if (![40, 64].includes(hash.length)) return hash;
    const prefix = line.slice(0, offset);
    const labeled =
      /\b(?:commit|sha|sha1|sha-1|sha256|sha-256|digest|checksum|integrity)\b\s*(?:[:=]\s*)?[`"']?$/i.test(
        prefix,
      );
    const github = /(?<![a-z0-9.-])github\.com\/[^/\s]+\/[^/\s]+\/(?:tree|blob|commit)\/$/i.test(
      prefix,
    );
    return labeled || github ? " ".repeat(hash.length) : hash;
  });
}

// Data URIs need complete containers: magic alone could conceal arbitrary encoded text.
function completeImage(type, bytes) {
  if (type === "png") {
    if (!binaryAsset("image.png", bytes)) return false;
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset);
      const end = offset + length + 12;
      if (end > bytes.length) return false;
      if (bytes.subarray(offset + 4, offset + 8).toString() === "IEND")
        return (
          length === 0 &&
          end === bytes.length &&
          bytes.subarray(-4).equals(Buffer.from("ae426082", "hex"))
        );
      offset = end;
    }
    return false;
  }
  if (type === "webp")
    return (
      binaryAsset("image.webp", bytes) &&
      bytes.length >= 12 &&
      bytes.readUInt32LE(4) + 8 === bytes.length
    );
  if (type === "gif") return binaryAsset("image.gif", bytes) && bytes.at(-1) === 0x3b;
  if (type === "jpeg")
    return (
      bytes.length >= 4 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes.at(-2) === 0xff &&
      bytes.at(-1) === 0xd9
    );
  return false;
}

function imageText(line) {
  let invalid = false;
  const text = line.replace(
    /data:image\/(png|webp|gif|jpeg|svg\+xml);base64,([a-z0-9+/]*=*)(?=$|[\s"'`,;<>)}\]])/gi,
    (uri, type, payload) => {
      const bytes = Buffer.from(payload, "base64");
      const canonical = bytes.toString("base64").replace(/=+$/, "") === payload.replace(/=+$/, "");
      if (canonical && type.toLowerCase() === "svg+xml" && isUtf8(bytes) && !bytes.includes(0)) {
        const decoded = bytes.toString("utf8");
        if (/^(?:<svg|<\?xml)/.test(decoded)) return decoded;
      } else if (canonical && completeImage(type.toLowerCase(), bytes)) {
        return uri.replace(payload, " ".repeat(payload.length));
      }
      invalid = true;
      return uri;
    },
  );
  return { text, invalid };
}

export function scanClients(paths) {
  const problems = [];
  const patterns = [
    ["key/token", /\b(?:sk|pk)_[a-z0-9_-]{12,}\b/i],
    ["AWS access key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ["GitHub token", /\b(?:gh[pousr]_[a-z0-9]+|github_pat_[a-z0-9_]+)\b/i],
    ["Google API key", /\bAIza[a-zA-Z0-9_-]{35}(?![a-zA-Z0-9_-])/],
    ["Slack token", /\bxox[abprs]-[a-z0-9-]+/i],
    [
      "assigned secret",
      /["']?[\w.-]*(?:key|token|secret|password|credential)[\w.-]*["']?\s*[:=]\s*["']?[a-z0-9+/_=-]{32,}/i,
    ],
    ["PEM block", /-----BEGIN (?:[A-Z0-9]+ )*(?:KEY|CERTIFICATE)-----/],
    ["JWT", /\beyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+\b/i],
    ["URL credentials", /[a-z][a-z0-9+.-]*:\/\/[^\s/"'<>]+@/i],
  ];
  for (const path of paths) {
    // Never open local env files, including accidental ones inside a client folder.
    if (isSecretPath(path)) {
      problems.push(`${path}:1: secret file`);
      continue;
    }
    const bytes = readFileSync(path);
    if (binaryAsset(path, bytes)) continue;
    const text = maskManifestHashes(path, decodeText(path, bytes));
    const tokenLines = maskGeometry(path, text).split(/\r?\n/);
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const image = imageText(line);
      const kinds = patterns
        .filter(([, pattern]) => pattern.test(image.text))
        .map(([kind]) => kind);
      if (image.invalid) kinds.push("invalid image data");
      const tokens = maskHashContext(imageText(tokenLines[index]).text);
      if (/(?<![a-z0-9])[a-f0-9]{32,}(?![a-z0-9])/i.test(tokens)) kinds.push("long hex");
      if (hasLongBase64(tokens)) kinds.push("long base64");
      const emails = [
        ...image.text.matchAll(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi),
      ];
      if (emails.some(([address]) => !placeholderEmail(address))) kinds.push("email address");
      if (hasPhone(image.text)) kinds.push("phone number");
      for (const kind of kinds) problems.push(`${path}:${index + 1}: ${kind}`);
    }
  }
  return problems;
}
