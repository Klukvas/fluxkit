import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  guardSecretReads,
  secretNames,
  runWithEnv,
  base,
  commit,
  removed,
  replaced,
  repository,
  run,
  unchanged,
  write,
} from "./test-support/client-apply";

describe("client secrets/PII scan (real script)", () => {
  it.each([
    ["key/token", ["sk", "live", "aB9".repeat(12)].join("_")],
    ["key/token", ["pk", "test", "xY8".repeat(12)].join("_")],
    ["assigned secret", `API_KEY = "${"abcdef0192".repeat(5)}"`],
    ["assigned secret", `"accessToken": "${"AbCdE+/9".repeat(6)}"`],
    ["PEM block", ["-----BEGIN", "PRIVATE KEY-----"].join(" ")],
    ["JWT", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "dGVzdFNpZ25hdHVyZQ"].join(".")],
    ["URL credentials", `https://${"username:password"}@host.invalid/path`],
    ["URL credentials", `https://${"token-only"}@host.invalid/path`],
    ["email address", ["person", "private.invalid"].join("@")],
    ["phone number", ["+380", "67", "123", "45", "67"].join(" ")],
    ["phone number", ["067", "123", "45", "67"].join("-")],
    ["phone number", "tel:0671234567"],
    ["phone number", "Телефон: 067 123 45 67"],
    ...["AKIA", "ASIA"].map((prefix) => ["AWS access key", prefix + "A1".repeat(8)]),
    ...["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"].map((prefix) => [
      "GitHub token",
      prefix + "aB9".repeat(12),
    ]),
    ["Google API key", "AIza" + "aB9x_".repeat(7)],
    ...["a", "b", "p", "r", "s"].map((type) => [
      "Slack token",
      "xox" + type + "-" + "aB9-".repeat(10),
    ]),
    ["long hex", "0123456789abcdef".repeat(2)],
    ["long base64", "AbC+/0xy".repeat(5)],
    ["long base64", "AbC_/0-x".repeat(5) + "."],
  ])("scan rejects %s without printing its value", (kind, value) => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", `Safe heading\n${value}\n`);
    commit(repo);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.status).toBe(1);
    expect(result.output).toContain(`clients/sample/design/reference.txt:2: ${kind}`);
    expect(result.output).not.toContain(value);
    unchanged(repo);
  });

  it("scan allows only explicit contact placeholders and verified binary signatures", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/README.md",
      "shop@example.com sales@shop.example.org demo@example.net\n+380000000000\n+380 00 000 00 00\n2026-12-02\n",
    );
    const magic: Record<string, Buffer> = {
      woff2: Buffer.from("wOF2"),
      woff: Buffer.from("wOFF"),
      png: Buffer.from("89504e470d0a1a0a", "hex"),
      webp: Buffer.from("RIFF0000WEBP"),
      jpg: Buffer.from("ffd8ff", "hex"),
      jpeg: Buffer.from("ffd8ff", "hex"),
      gif: Buffer.from("GIF89a"),
      ico: Buffer.from("00000100", "hex"),
      avif: Buffer.from("0000ftypavif"),
    };
    for (const [extension, signature] of Object.entries(magic)) {
      const target = `clients/sample/design/image.${extension}`;
      write(repo, target, "");
      writeFileSync(
        join(repo, target),
        Buffer.concat([signature, Buffer.from("person@private.invalid")]),
      );
    }
    commit(repo);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    unchanged(repo);
  });

  it("accepts UUIDs, SVG coordinates, EANs, minor units and dates in the scan", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/design/reference.txt",
      [
        'id: "5eedba22-0000-4000-8000-0000000c0f01",',
        '<path d="M11 21c0-6 4-10 10-10-1 6-4 10-10 10Z" />',
        'ean: "4820001234567", amount: 12000, compareAtAmount: 9999999999,',
        "2026-12-02",
      ].join("\n"),
    );
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
  });

  it("recognizes complete base64 tokens instead of filename and public URL fragments", () => {
    const repo = repository();
    write(
      repo,
      "clients/sample/design/reference.txt",
      '"apps/storefront/src/config/fonts/montserrat/OFL.txt"\nhttps://github.com/googlefonts/golos-text\n`packages/core/src/search/stemmers/snowball/`',
    );
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
  });

  it.each(["woff2", "woff", "webp", "png", "jpg", "jpeg", "gif", "ico", "avif", "ttf", "otf"])(
    "scans text disguised as a binary file (%s)",
    (extension) => {
      const repo = repository();
      write(repo, `clients/sample/design/asset.${extension}`, "heading\nperson@private.invalid\n");
      const result = run(repo, undefined, "--check", "--all");
      expect(result.output).toContain(`clients/sample/design/asset.${extension}:2: email address`);
      expect(result.output).not.toContain("person@private.invalid");
      expect(result.status).toBe(1);
    },
  );

  it("does not exempt unrelated client.json hashes or long tokens in mockup scripts/styles", () => {
    const repo = repository();
    const token = "0123456789abcdef".repeat(4);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<style>/* ${token} */</style>\n<script>const key = "${token}";</script>`,
    );
    const value = {
      name: "sample",
      replaces: { [replaced]: base },
      removes: { [removed]: base },
      extra: { value: token },
    };
    write(repo, "clients/sample/client.json", JSON.stringify(value, null, 2));
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("clients/sample/design/mockup.html:1: long hex");
    expect(result.output).toContain("clients/sample/design/mockup.html:2: long hex");
    expect(result.output).toContain("clients/sample/client.json:16: long hex");
    expect(result.output).not.toContain(token);
    expect(result.status).toBe(1);
  });

  it("exempts only numeric SVG geometry in reference mockups", () => {
    const repo = repository();
    const geometry = "M0 0 L" + "1".repeat(43) + " 0Z";
    write(repo, "clients/sample/design/mockup.html", `<svg><path d="${geometry}" /></svg>`);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<svg><path data-token="${geometry}" /></svg>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
    write(
      repo,
      "clients/sample/design/mockup.html",
      `<script>const text = '<svg><path d="${geometry}" /></svg>';</script>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
    write(
      repo,
      "clients/sample/files/apps/storefront/public/new.svg",
      `<svg><path d="${geometry}" /></svg>`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
  });

  it.each(secretNames)("scan refuses secret filenames before reading (%s)", (filename) => {
    const repo = repository();
    const path = `clients/sample/design/${filename}`;
    write(repo, path, "unread fixture");
    const preload = guardSecretReads(repo);
    const result = runWithEnv(repo, undefined, ["--check", "--all"], {
      NODE_OPTIONS: `--import=${preload}`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${path}:1: secret file`);
    expect(result.output).not.toContain("forbidden fixture was opened");
  });

  it.each([
    Buffer.from([0xff, 0xfe, 0x41, 0x00]),
    Buffer.from([0xfe, 0xff, 0x00, 0x41]),
    Buffer.from([0xc3, 0x28]),
  ])("rejects unsupported text encoding with a path-only diagnostic (%j)", (bytes) => {
    const repo = repository();
    const path = "clients/sample/design/reference.txt";
    write(repo, path, "");
    writeFileSync(join(repo, path), bytes);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.status).toBe(1);
    expect(result.output.trim()).toBe(`client:apply: ${path}: unsupported text encoding`);
  });

  it.each([
    "Phone case, UPC: 012345678905",
    "EAN: 4820000000000",
    ...["UPC", "EAN", "GTIN", "barcode", "штрихкод"].map(
      (label) => `Phone case, ${label}: 012345678905`,
    ),
    "var(--fk-product-card-compare-at-price-color)",
    // Built from two parts: the theme's design guard refuses a hex colour written in a storefront source file.
    `--fk-product-card-compare-at-price-color: ${"#"}123456;`,
  ])("accepts barcode labels and CSS properties (%s)", (line) => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", line);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
  });

  it("a barcode label exempts only its following number", () => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", "UPC: 012345678905 phone: 0671234567");
    expect(run(repo, undefined, "--check", "--all").output).toContain("phone number");
  });

  it.each([
    ...[
      "commit",
      "sha",
      "sha1",
      "sha-1",
      "sha256",
      "sha-256",
      "digest",
      "checksum",
      "INTEGRITY",
    ].flatMap((label) => [40, 64].map((length) => `${label}: ${"a".repeat(length)}`)),
    ...["tree", "blob", "commit"].map(
      (kind) => `https://github.com/owner/repo/${kind}/${"a".repeat(40)}/file`,
    ),
  ])("accepts a labeled provenance hash (%s)", (line) => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", line);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.output).toContain("secrets/PII scan passed");
    expect(result.status).toBe(0);
  });

  it.each([
    "a".repeat(40),
    "a".repeat(64),
    `data:image/png;base64,${Buffer.from("this is not a png image and must be rejected").toString("base64")}`,
  ])("rejects unlabeled hashes and fake image data without values (%s)", (line) => {
    const repo = repository();
    write(repo, "clients/sample/design/reference.txt", line);
    const result = run(repo, undefined, "--check", "--all");
    expect(result.status).toBe(1);
    expect(result.output).toMatch(/long (?:hex|base64)/);
    expect(result.output).not.toContain(line);
  });

  it.each([
    ["png", Buffer.from("89504e470d0a1a0a", "hex")],
    ["webp", Buffer.from("RIFF0000WEBP")],
    ["gif", Buffer.from("GIF89a")],
    ["jpeg", Buffer.from("ffd8ff", "hex")],
    ["svg+xml", Buffer.from("<svg")],
    ["svg+xml", Buffer.from("<?xml")],
  ] as const)("accepts only image data with matching %s magic", (type, magic) => {
    const repo = repository();
    const payload = Buffer.concat([magic, Buffer.from("x".repeat(80))]).toString("base64");
    write(repo, "clients/sample/design/reference.txt", `data:image/${type};base64,${payload}`);
    expect(run(repo, undefined, "--check", "--all").status).toBe(0);
    write(
      repo,
      "clients/sample/design/reference.txt",
      `data:image/png;base64,${Buffer.from("GIF89a" + "x".repeat(80)).toString("base64")}`,
    );
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
    write(repo, "clients/sample/design/reference.txt", payload);
    expect(run(repo, undefined, "--check", "--all").status).toBe(1);
  });
});
