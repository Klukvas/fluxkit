import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "../../database/schema/index.js";
import { coreInventory } from "./index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SKIPPED = new Set([
  "node_modules",
  "dist",
  ".next",
  "coverage",
  "test-results",
  "playwright-report",
]);

function sourceFiles(directory: string, pattern: RegExp): string[] {
  const found: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return found;
  }
  for (const name of entries) {
    if (SKIPPED.has(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path, pattern));
    else if (pattern.test(name)) found.push(path);
  }
  return found;
}

const isSpec = (path: string) => /\.(spec|e2e)\.tsx?$/.test(path);
const text = (path: string) => readFileSync(path, "utf8");
const rel = (path: string) => relative(ROOT, path);

/** `import { a, b as c } from "<path>"` statements, as [names, path]. */
function namedImports(source: string): { names: string[]; from: string }[] {
  const imports: { names: string[]; from: string }[] = [];
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g)) {
    const names = (match[1] ?? "")
      .split(",")
      .map((part) => part.trim().split(/\s+as\s+/)[0] ?? "")
      .filter((name) => name !== "");
    imports.push({ names, from: match[2] ?? "" });
  }
  return imports;
}

describe("seeds write no personal data (plan row X9)", () => {
  const seedFiles = [
    ...sourceFiles(join(ROOT, "apps/api/src/seed"), /\.ts$/),
    ...sourceFiles(join(ROOT, "seeds/src"), /\.ts$/),
  ].filter((path) => !isSpec(path));
  const tableByExport = new Map<string, string>();
  for (const [exportName, value] of Object.entries(schema)) {
    if (is(value, PgTable)) tableByExport.set(exportName, getTableConfig(value).name);
  }
  const holdsPersonalData = (table: string): boolean =>
    Object.values(coreInventory[table] ?? {}).some(
      (entry) =>
        entry.class === "personal" || entry.class === "staff" || entry.class === "free_text",
    );

  it("finds the seed sources (the checks below are not vacuous)", () => {
    expect(seedFiles.length).toBeGreaterThan(5);
    expect(tableByExport.size).toBeGreaterThan(40);
  });

  it("imports no table that holds personal, staff or free-text data", () => {
    const offenders: string[] = [];
    for (const file of seedFiles) {
      for (const { names, from } of namedImports(text(file))) {
        if (!/database\/schema/.test(from)) continue;
        for (const name of names) {
          const table = tableByExport.get(name);
          if (table !== undefined && holdsPersonalData(table))
            offenders.push(`${rel(file)}: ${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("imports no service of the customer, order, payment, shipment, email or auth areas", () => {
    const offenders: string[] = [];
    for (const file of seedFiles) {
      for (const { from } of namedImports(text(file))) {
        if (
          /\/(customers|orders|payments|email|auth|cart|shipping\/(shipments|store))\//.test(from)
        ) {
          offenders.push(`${rel(file)}: ${from}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("test data uses reserved example domains only (plan row X7)", () => {
  const files = [
    ...sourceFiles(join(ROOT, "apps/api/src/test"), /\.ts$/),
    ...sourceFiles(join(ROOT, "apps/api/src/seed"), /\.ts$/),
    ...sourceFiles(join(ROOT, "apps/storefront/e2e"), /\.tsx?$/),
    ...sourceFiles(join(ROOT, "apps/admin/e2e"), /\.tsx?$/),
    ...sourceFiles(join(ROOT, "seeds/src"), /\.ts$/),
  ];
  // Numeric hosts are database URLs with credentials (`user:password@127.0.0.1`), not mailboxes.
  const RESERVED =
    /^((.+\.)?(example\.(com|net|org)|[^.]+\.test|[^.]+\.invalid|localhost)|[0-9.]+)$/i;

  it("finds the files (the check below is not vacuous)", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it("has no email address on a real domain", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const match of text(file).matchAll(
        /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g,
      )) {
        const domain = match[1] ?? "";
        if (!RESERVED.test(domain)) offenders.push(`${rel(file)}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

const DECLARES_TABLES = /drizzle-orm\/pg-core|pgTable\(/;
const FEATURE_SCHEMA = /^packages\/features\/([^/]+)\/src\/schema\.ts$/;
const EXPORTS_INVENTORY =
  /export\s+(?:const|let|var)\s+personalDataInventory\b|export\s*\{[^}]*\bpersonalDataInventory\b[^}]*\}/;

/**
 * The files (repository-relative) that may not declare tables but do. A provider never may; a feature only in its
 * `src/schema.ts`, and only when the same package's `src/index.ts` exports `personalDataInventory` (ADR 0049, E3), so
 * every feature table is classified by the feature's own inventory (merged at startup, checked by its own spec).
 */
function tableOffenders(
  files: readonly string[],
  read: (relativePath: string) => string | undefined,
): string[] {
  return files.filter((file) => {
    if (!DECLARES_TABLES.test(read(file) ?? "")) return false;
    const feature = FEATURE_SCHEMA.exec(file)?.[1];
    if (feature === undefined) return true;
    return !EXPORTS_INVENTORY.test(read(`packages/features/${feature}/src/index.ts`) ?? "");
  });
}

describe("a feature or provider package declares no database table outside the feature rule (ADR 0033 decision 3, ADR 0049)", () => {
  const files = [
    ...sourceFiles(join(ROOT, "packages/features"), /\.tsx?$/),
    ...sourceFiles(join(ROOT, "packages/providers"), /\.tsx?$/),
  ].map(rel);
  const readRepoFile = (path: string): string | undefined => {
    try {
      return text(join(ROOT, path));
    } catch (error) {
      // A feature without src/index.ts exports no inventory; any other read error fails the spec.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  };

  // The feature matrix deletes the features (`deleted`) or the providers (`providers-deleted`) in turn, never both, so
  // only one of the two roots is guaranteed to hold files; the check needs at least one file to be a real scan.
  it("finds the packages (the check below is not vacuous)", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("imports the Drizzle table builders only in a feature's src/schema.ts that comes with an inventory", () => {
    expect(tableOffenders(files, readRepoFile)).toEqual([]);
  });

  it("refuses a provider table, a feature table outside schema.ts and a schema.ts without an inventory", () => {
    const tree: Record<string, string> = {
      "packages/providers/x/src/schema.ts": 'import { pgTable } from "drizzle-orm/pg-core";',
      "packages/features/a/src/schema.ts": 'import { pgTable } from "drizzle-orm/pg-core";',
      "packages/features/a/src/index.ts": "export const featureModule = A;",
      "packages/features/b/src/tables.ts": 'const t = pgTable("t", {});',
      "packages/features/b/src/index.ts": "export const personalDataInventory = {};",
      "packages/features/c/src/schema.ts": 'import { pgTable } from "drizzle-orm/pg-core";',
      "packages/features/c/src/index.ts":
        "export { featureModule, personalDataInventory } from './m.js';",
      "packages/features/d/src/schema.ts": 'import { pgTable } from "drizzle-orm/pg-core";',
      "packages/features/d/src/index.ts": "export const personalDataInventory = {};",
    };
    expect(tableOffenders(Object.keys(tree), (path) => tree[path])).toEqual([
      "packages/providers/x/src/schema.ts",
      "packages/features/a/src/schema.ts",
      "packages/features/b/src/tables.ts",
    ]);
  });
});

describe("the API sets only the documented cookies (ADR 0033 decision 11)", () => {
  const sources = sourceFiles(join(ROOT, "apps/api/src"), /\.ts$/).filter(
    (path) => !isSpec(path) && !rel(path).startsWith("apps/api/src/test/"),
  );
  const COOKIE_MODULES = new Map([
    [
      "apps/api/src/auth/session-cookie.ts",
      { name: "fluxkit_admin_session", sameSite: "strict", path: "/admin" },
    ],
    [
      "apps/api/src/customers/auth/customer-session-cookie.ts",
      { name: "fluxkit_customer_session", sameSite: "lax", path: "/store" },
    ],
    ["apps/api/src/cart/cart-cookie.ts", { name: "fluxkit_cart", sameSite: "lax", path: "/store" }],
  ]);

  it("writes a cookie only in the three cookie modules", () => {
    const writers = sources
      .filter((path) => /\.(cookie|clearCookie)\(|["']set-cookie["']/i.test(text(path)))
      .map(rel)
      .sort();
    expect(writers).toEqual([...COOKIE_MODULES.keys()].sort());
  });

  it("gives each cookie its documented name, HttpOnly, SameSite and path", () => {
    for (const [path, expected] of COOKIE_MODULES) {
      const source = text(join(ROOT, path));
      expect(source, path).toContain(`"${expected.name}"`);
      expect(source, path).toContain("httpOnly: true");
      expect(source, path).toContain(`sameSite: "${expected.sameSite}"`);
      expect(source, path).toContain(`path: "${expected.path}"`);
      expect(source.match(/_COOKIE_NAME\s*=/g) ?? [], path).toHaveLength(1);
    }
  });

  it("names no other cookie anywhere in the API", () => {
    const named = new Set<string>();
    for (const path of sources) {
      for (const match of text(path).matchAll(/["'`](fluxkit_[a-z_]+)["'`]/g)) {
        named.add(match[1] ?? "");
      }
    }
    expect([...named].sort()).toEqual([
      "fluxkit_admin_session",
      "fluxkit_cart",
      "fluxkit_customer_session",
    ]);
  });
});

describe("core provider removal boundary", () => {
  it("uses fixture packages in API specs instead of installed providers", () => {
    const allowed = new Set([
      "source-guards.spec.ts",
      "feature-boundaries.spec.ts",
      "email-fallback-packages.spec.ts",
    ]);
    const files = sourceFiles(join(ROOT, "apps/api/src"), /\.spec\.ts$/);
    expect(files.length).toBeGreaterThan(100);
    expect(
      files
        .filter((file) => !allowed.has(basename(file)) && text(file).includes("packages/providers"))
        .map(rel),
    ).toEqual([]);
  });
});

const COD_BANK_PROFILE_CONSUMERS = new Set([
  "apps/api/src/database/schema/cod-bank-profile.ts",
  "apps/api/src/database/schema/orders.ts",
  "apps/api/src/database/schema/shipping.ts",
  "apps/api/src/database/schema/index.ts",
  "apps/api/src/integrations/cod-bank-profile.service.ts",
  "apps/api/src/integrations/cod-bank-profile-metadata.ts",
  "apps/api/src/integrations/cod-bank-profile-runtime.ts",
  "apps/api/src/privacy/inventory/tables-fulfilment.ts",
]);

function bankProfileOffenders(files: readonly string[], read: (path: string) => string): string[] {
  return files.filter(
    (path) =>
      !COD_BANK_PROFILE_CONSUMERS.has(path) &&
      /\bcodBankProfileVersion\b|\bcod_bank_profile_version\b|schema\/cod-bank-profile\.[jt]s\b/.test(
        read(path),
      ),
  );
}

describe("COD bank data stays inside the restricted integration store (ADR 0064)", () => {
  it("keeps all other production consumers away from the table", () => {
    const files = ["apps/api/src", "apps/admin/src", "apps/storefront/src", "packages", "seeds/src"]
      .flatMap((root) => sourceFiles(join(ROOT, root), /\.tsx?$/))
      .filter((path) => !isSpec(path) && !rel(path).startsWith("apps/api/src/test/"))
      .map(rel);
    expect(files).toContain("apps/api/src/integrations/cod-bank-profile.service.ts");
    expect(bankProfileOffenders(files, (path) => text(join(ROOT, path)))).toEqual([]);
  });

  it("catches an aliased table import from shipping and a raw export query", () => {
    const sources: Record<string, string> = {
      "apps/api/src/shipping/shipments/shipment.ts":
        'import { codBankProfileVersion as profiles } from "../../database/schema/index.js";',
      "apps/api/src/privacy/export/customer-export.ts":
        'const rows = sql`select * from "cod_bank_profile_version"`;',
    };
    expect(bankProfileOffenders(Object.keys(sources), (path) => sources[path] ?? "")).toEqual(
      Object.keys(sources),
    );
  });
});

const RUNTIME_READER = "apps/api/src/integrations/cod-bank-profile-runtime.ts";
const SHIPMENT_CREATE = "apps/api/src/shipping/shipments/shipments.service.ts";
const SHIPPING_PORT = "packages/core/src/shipping/provider-port.ts";
const COD_BUILDER = "packages/providers/nova-post/src/cod-request.ts";

const METADATA_PROJECTIONS = new Set([
  "{id:codBankProfileVersion.id}",
  "{id:integration.id}",
  "{orderId:salesOrder.id,orderNumber:salesOrder.number}",
  "{id:shipment.id}",
]);

function metadataProjectionOffenders(source: string): string[] {
  const projections = [...source.matchAll(/\.\s*select\s*\(([^)]*)\)/g)].map((match) =>
    (match[1] ?? "").replace(/\s/g, "").replace(/,}/g, "}"),
  );
  return [
    ...projections.filter((projection) => !METADATA_PROJECTIONS.has(projection)),
    // Alternate query APIs bypass the explicit Drizzle projection allowlist.
    ...(source.match(/\.\s*(?:selectDistinct(?:On)?|query|execute)\b|\bsql`[^`]*\bselect\b/gi) ??
      []),
  ];
}

describe("COD bank profile metadata selects only approved IDs and order numbers", () => {
  it("keeps bank columns and implicit full rows out of checkout and staff queries", () => {
    const source = text(join(ROOT, "apps/api/src/integrations/cod-bank-profile-metadata.ts"));
    expect(source).toMatch(/\.from\(codBankProfileVersion\)/);
    expect(metadataProjectionOffenders(source)).toEqual([]);
  });

  it.each([
    "db.select().from(codBankProfileVersion)",
    "db.select({ ...getTableColumns(codBankProfileVersion) }).from(codBankProfileVersion)",
    "db.select({ id: codBankProfileVersion.id, payout: codBankProfileVersion.iban })",
    "db.select({ payout: codBankProfileVersion.contractNumber })",
    "db.select({ payout: codBankProfileVersion.merchantTaxId })",
    "sql`select * from cod_bank_profile_version`",
  ])("rejects an unsafe projection: %s", (source) => {
    expect(metadataProjectionOffenders(source)).not.toEqual([]);
  });
});

it("documents Recipient as the fixed fixture commission payer and defers configuration", () => {
  for (const path of ["docs/HANDOFF.md", "packages/providers/nova-post/README.md"]) {
    const source = text(join(ROOT, path));
    expect(source.includes("The stub fixture fixes `commissionPayer` to `Recipient`."), path).toBe(
      true,
    );
    expect(
      source.includes(
        "The payer is not configurable and changing that needs the owner's approval.",
      ),
      path,
    ).toBe(true);
  }
});

function bankRuntimeOffenders(files: readonly string[], read: (path: string) => string): string[] {
  return files.filter((path) => {
    const source = read(path);
    const forbiddenReader =
      path !== RUNTIME_READER &&
      path !== SHIPMENT_CREATE &&
      /cod-bank-profile-runtime|\bresolvePinnedCodBankProfile\b/.test(source);
    // Shipment preparation may attach the accessor, but only the builder may invoke it.
    const forbiddenAccessor =
      path !== COD_BUILDER &&
      /\breadBankProfile\b/.test(
        path === SHIPPING_PORT
          ? source.replace(/\breadBankProfile\?\s*:/g, "")
          : path === SHIPMENT_CREATE
            ? source.replace(/\breadBankProfile\s*:\s*input\.bankProfile\b/g, "")
            : source,
      );
    return forbiddenReader || forbiddenAccessor;
  });
}

describe("the pinned payout reader and request-local accessor have one consumer each", () => {
  it("keeps the restricted reader in shipment preparation and the accessor in the COD wire builder", () => {
    const files = ["apps/api/src", "apps/admin/src", "apps/storefront/src", "packages", "seeds/src"]
      .flatMap((root) => sourceFiles(join(ROOT, root), /\.tsx?$/))
      .filter((path) => !isSpec(path) && !rel(path).startsWith("apps/api/src/test/"))
      .map(rel);
    expect(files).toEqual(expect.arrayContaining([RUNTIME_READER, SHIPMENT_CREATE, SHIPPING_PORT]));
    expect(bankRuntimeOffenders(files, (path) => text(join(ROOT, path)))).toEqual([]);
  });

  it("catches aliased imports and accessor reads outside the builder", () => {
    const sources: Record<string, string> = {
      "checkout.ts":
        'import { resolvePinnedCodBankProfile as load } from "../cod-bank-profile-runtime.js";',
      "fake.ts": "const { readBankProfile: read } = request.cod;",
      [SHIPMENT_CREATE]: 'request.cod?.["readBankProfile"]?.();',
    };
    expect(bankRuntimeOffenders(Object.keys(sources), (path) => sources[path] ?? "")).toEqual(
      Object.keys(sources),
    );
  });
});
