import { sql, type SQL, type SQLChunk } from "drizzle-orm";
import type {
  TransactionReadParameter,
  TransactionReadPort,
  TransactionReadRow,
} from "@fluxkit/api-kit";
import type { DbExecutor } from "../common/transaction.js";

/** A port the host can expire: after `expire()` every call rejects (plan 4.1, "expires when the callback ends"). */
export interface ExpiringPort<T> {
  readonly port: T;
  expire(): void;
}

/** Thrown for a statement or parameter the contract forbids, before anything reaches the database. */
export class TransactionReadRefused extends Error {
  constructor(readonly reason: string) {
    super(`Transaction read refused: ${reason}`);
    this.name = "TransactionReadRefused";
  }
}

// Comments are refused too, so "starts with SELECT" cannot be dodged by a leading comment or hidden behind one.
const SELECT_START = /^\s*select\b/i;
const FORBIDDEN_TEXT = /;|--|\/\*/;

function checkParameter(value: unknown, index: number): TransactionReadParameter {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...(value as string[])]);
  }
  throw new TransactionReadRefused(
    `parameter ${String(index + 1)} must be a string, a finite number, a boolean, null or an array of strings`,
  );
}

/** The statement as Drizzle SQL: the literal fragments as raw text, every value as a bound parameter. */
export function readStatement(strings: readonly string[], parameters: readonly unknown[]): SQL {
  if (!Array.isArray(strings) || strings.length !== parameters.length + 1) {
    throw new TransactionReadRefused("use the port as a tagged template");
  }
  const text = strings.join(" ");
  if (!SELECT_START.test(strings[0] ?? "")) {
    throw new TransactionReadRefused("only one SELECT statement is allowed");
  }
  if (FORBIDDEN_TEXT.test(text)) {
    throw new TransactionReadRefused("no ';' and no comments in the statement");
  }
  const checked = parameters.map(checkParameter);
  // sql.param, not sql`${value}`: Drizzle would expand an array into a parenthesised list instead of one array parameter.
  const chunks: SQLChunk[] = strings.flatMap((fragment, index) =>
    index < checked.length ? [sql.raw(fragment), sql.param(checked[index])] : [sql.raw(fragment)],
  );
  return sql.join(chunks);
}

/**
 * The host-private `TransactionReadPort` (plan 4.1): bound to the executor the caller already holds (the placement or
 * preview transaction), so a feature's `FOR UPDATE` lasts until that transaction ends and its reads see that
 * transaction's own writes. Rows are frozen copies. Expires with `expire()`; the caller does that when the evaluation it
 * handed the port to returns (`withAdjusterContext`).
 */
export function createTransactionReadPort(db: DbExecutor): ExpiringPort<TransactionReadPort> {
  let expired = false;
  const port: TransactionReadPort = {
    async query(statement, ...parameters): Promise<readonly TransactionReadRow[]> {
      if (expired) {
        throw new TransactionReadRefused("the port expired when its evaluation ended");
      }
      const result = await db.execute(readStatement(statement, parameters));
      return Object.freeze(result.rows.map((row) => Object.freeze({ ...row })));
    },
  };
  return {
    port: Object.freeze(port),
    expire: () => {
      expired = true;
    },
  };
}
