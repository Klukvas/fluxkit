import type { TransactionReadPort, TransactionReadRow } from "@fluxkit/api-kit";
import type pg from "pg";

/**
 * TEST ONLY: a `TransactionReadPort` over one pg client (inside the transaction the spec opened), standing in for the
 * API's host-private port so the adjuster's statements run against the real tables. Like the host, it refuses anything
 * that is not one tagged-template SELECT and binds every value as a parameter; it records each statement it ran.
 */
export function clientReadPort(client: pg.PoolClient): {
  readonly port: TransactionReadPort;
  readonly statements: string[];
} {
  const statements: string[] = [];
  const port: TransactionReadPort = {
    async query(strings, ...parameters): Promise<readonly TransactionReadRow[]> {
      if (!Object.isFrozen(strings) || !Array.isArray(strings.raw)) {
        throw new Error("use the port as a tagged template");
      }
      const text = strings.reduce(
        (statement, fragment, index) =>
          index === 0 ? fragment : `${statement}$${String(index)}${fragment}`,
        "",
      );
      if (!/^\s*select\b/i.test(text) || /;|--|\/\*|\binto\b/i.test(text)) {
        throw new Error("only one SELECT statement is allowed");
      }
      statements.push(text.replace(/\s+/g, " ").trim());
      const result = await client.query<Record<string, unknown>>(text, [...parameters]);
      return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
    },
  };
  return { port, statements };
}
