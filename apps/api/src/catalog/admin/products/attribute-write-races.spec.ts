import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startApp, type RunningApp } from "../../../test/app.js";
import { caller, newRunId } from "../../../test/catalog-fixtures.js";
import { requireTestDatabaseUrl } from "../../../test/env.js";
import type { HttpResult } from "../../../test/http.js";
import { ensureMigrated } from "../../../test/migrate.js";
import { required } from "../../shared/rules.js";
import type { ProductDetailResponse } from "./products.schemas.js";

describe("catalog definition locks (real Postgres)", () => {
  const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl() });
  const runId = newRunId();
  let running: RunningApp;
  const call = caller(() => running.baseUrl);
  let sequence = 0;
  // Every test builds its own type, attributes and options, so tests share nothing and can run alone or in any order.
  const typeIds: string[] = [];
  const attributeIds: string[] = [];
  const optionIds: string[] = [];

  beforeAll(async () => {
    await ensureMigrated();
    running = await startApp();
  });

  afterAll(async () => {
    if (running) await running.app.close();
    // Products first (cascade to variants and option rows), then what they referenced.
    await pool.query("delete from product where product_type_id = any($1::uuid[])", [typeIds]);
    await pool.query("delete from product_type where id = any($1::uuid[])", [typeIds]);
    await pool.query("delete from attribute where id = any($1::uuid[])", [attributeIds]);
    await pool.query("delete from option where id = any($1::uuid[])", [optionIds]);
    await pool.end();
  });

  function uniqueCode(prefix: string) {
    return `${prefix}_${runId}_${++sequence}`;
  }

  async function created(path: string, body: unknown) {
    const result = await call<{ id: string }>("POST", path, body);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return result.body.id;
  }

  async function createType() {
    const id = await created("/admin/product-types", {
      code: uniqueCode("type"),
      name: { uk: "Тип" },
    });
    typeIds.push(id);
    return id;
  }

  async function createAttribute(
    body: { inputType: "select" | "text" | "number"; unit?: string },
    optionCodes: string[] = [],
  ) {
    const code = uniqueCode("attr");
    const id = await created("/admin/attributes", {
      code,
      name: { uk: "Атрибут" },
      isLocalized: false,
      ...body,
    });
    attributeIds.push(id);
    for (const optionCode of optionCodes) {
      await created(`/admin/attributes/${id}/options`, {
        code: optionCode,
        label: { uk: optionCode },
      });
    }
    return { id, code };
  }

  async function assign(typeId: string, attributeId: string, level: "product" | "variant") {
    const result = await call("PUT", assignment(typeId, attributeId), { level });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
  }

  async function createAllowedOption(typeId: string, valueCode: string) {
    const id = await created("/admin/options", { code: uniqueCode("opt"), name: { uk: "Опція" } });
    optionIds.push(id);
    const valueId = await created(`/admin/options/${id}/values`, {
      code: valueCode,
      label: { uk: valueCode },
    });
    const allowed = await call("PUT", `/admin/product-types/${typeId}/options/${id}`, {});
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
    return { id, valueId };
  }

  function assignment(typeId: string, attributeId: string) {
    return `/admin/product-types/${typeId}/attributes/${attributeId}`;
  }

  function create(typeId: string, attributes: Record<string, unknown> = {}) {
    return call<ProductDetailResponse>("POST", "/admin/products", {
      productTypeId: typeId,
      title: { uk: `Товар ${runId} ${++sequence}` },
      attributes,
    });
  }

  async function draft(typeId: string) {
    const result = await create(typeId);
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    return result.body;
  }

  function writeAttribute(productId: string, code: string, value: unknown) {
    return call("PATCH", `/admin/products/${productId}`, { attributes: { [code]: value } });
  }

  async function selectScenario(optionCodes: string[]) {
    const typeId = await createType();
    const material = await createAttribute({ inputType: "select" }, optionCodes);
    await assign(typeId, material.id, "product");
    return { typeId, material };
  }

  // Observe the actual wait chain. A slow request alone is no evidence that it locked the definition.
  async function blockedBy(blockers: number[], count = 1) {
    for (let attempt = 0; attempt < 120; attempt++) {
      const { rows } = await pool.query<{ pid: number }>(
        `select pid from pg_stat_activity
          where datname = current_database() and pg_blocking_pids(pid) && $1::int[]`,
        [blockers],
      );
      if (rows.length >= count) return rows.map((row) => row.pid);
      await delay(25);
    }
    throw new Error(
      `Expected ${count} request(s) to wait for Postgres backends ${blockers.join(", ")}`,
    );
  }

  // Hold the definition itself, or a child row so the real definition edit pauses after its usage check.
  // Drain every request after releasing the lock, including when a missing wait fails the assertion.
  async function race(
    sql: string,
    ids: string[],
    start: (pid: number, send: (request: Promise<HttpResult>) => void) => Promise<void>,
  ) {
    const lock = await pool.connect();
    const pending: Promise<HttpResult>[] = [];
    try {
      await lock.query("begin");
      const { rows } = await lock.query<{ pid: number }>("select pg_backend_pid() as pid");
      expect((await lock.query(sql, ids)).rowCount).toBe(1);
      await start(required(rows[0]).pid, (request) => pending.push(request));
      await lock.query("commit");
      return await Promise.all(pending);
    } finally {
      try {
        await lock.query("rollback");
        await Promise.allSettled(pending);
      } finally {
        lock.release();
      }
    }
  }

  it("waits for an attribute held FOR UPDATE before patching a product", async () => {
    const { typeId, material } = await selectScenario(["cotton"]);
    const product = await draft(typeId);
    const results = await race(
      "select id from attribute where id = $1 for update",
      [material.id],
      async (pid, send) => {
        send(writeAttribute(product.id, material.code, "cotton"));
        await blockedBy([pid]);
      },
    );
    expect(results).toMatchObject([{ status: 200 }]);
  });

  it("rejects a select code deleted while the product write waits", async () => {
    const { typeId, material } = await selectScenario(["cotton", "linen"]);
    const product = await draft(typeId);
    const option = await pool.query<{ id: string }>(
      "select id from attribute_option where attribute_id = $1 and code = 'linen'",
      [material.id],
    );
    const optionId = required(option.rows[0]).id;
    const results = await race(
      "select id from attribute_option where id = $1 for update",
      [optionId],
      async (pid, send) => {
        send(call("DELETE", `/admin/attributes/${material.id}/options/${optionId}`));
        const deleting = await blockedBy([pid]);
        send(writeAttribute(product.id, material.code, "linen"));
        await blockedBy(deleting);
      },
    );
    expect(results).toMatchObject([
      { status: 204 },
      { status: 400, body: { errors: [{ code: "unknown_option" }] } },
    ]);
    expect(
      (await call<ProductDetailResponse>("GET", `/admin/products/${product.id}`)).body.attributes,
    ).toEqual({});
  });

  it("sees the new level after a type edit releases FOR UPDATE", async () => {
    const typeId = await createType();
    const supplier = await createAttribute({ inputType: "text" });
    await assign(typeId, supplier.id, "variant");
    const product = await draft(typeId);
    const path = `/admin/products/${product.id}/variants/${required(product.variants[0]).id}`;
    const results = await race(
      "select 1 from product_type_attribute where product_type_id = $1 and attribute_id = $2 for update",
      [typeId, supplier.id],
      async (pid, send) => {
        send(call("PUT", assignment(typeId, supplier.id), { level: "product" }));
        const changing = await blockedBy([pid]);
        send(call("PATCH", path, { attributes: { [supplier.code]: "supplier" } }));
        await blockedBy(changing);
      },
    );
    expect(results).toMatchObject([
      { status: 200 },
      { status: 400, body: { errors: [{ code: "unknown_attribute" }] } },
    ]);
    expect((await call<{ attributes: unknown }>("GET", path)).body.attributes).toEqual({});
  });

  it("waits for a unit change before creating a product with a number", async () => {
    const typeId = await createType();
    const length = await createAttribute({ inputType: "number", unit: "mm" });
    await assign(typeId, length.id, "product");
    const attributes = { [length.code]: 12 };
    const results = await race(
      "update attribute set unit = 'cm' where id = $1",
      [length.id],
      async (pid, send) => {
        send(create(typeId, attributes));
        await blockedBy([pid]);
      },
    );
    expect(results).toMatchObject([{ status: 201, body: { attributes } }]);
  });

  it("allows parallel writers to hold the type together and putAttribute to finish without deadlock", async () => {
    const { typeId, material } = await selectScenario(["cotton"]);
    const first = await draft(typeId);
    const second = await draft(typeId);
    const results = await race(
      "select id from attribute where id = $1 for update",
      [material.id],
      async (pid, send) => {
        send(writeAttribute(first.id, material.code, "cotton"));
        send(writeAttribute(second.id, material.code, "cotton"));
        const writers = await blockedBy([pid], 2);
        send(
          call("PUT", assignment(typeId, material.id), {
            level: "product",
            isRequired: true,
            position: 1,
          }),
        );
        await blockedBy(writers);
      },
    );
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
  }, 15_000);

  it.each(["put", "addValue"])(
    "%s checks allowed options after removeOption commits",
    async (method) => {
      const typeId = await createType();
      const { id, valueId } = await createAllowedOption(typeId, "v1");
      const product = await draft(typeId);
      const path = `/admin/products/${product.id}/options`;
      const results = await race(
        "select 1 from product_type_option where product_type_id = $1 and option_id = $2 for update",
        [typeId, id],
        async (pid, send) => {
          send(call("DELETE", `/admin/product-types/${typeId}/options/${id}`));
          const removing = await blockedBy([pid]);
          send(
            method === "put"
              ? call("PUT", path, { options: [{ optionId: id, valueIds: [valueId] }] })
              : call("POST", `${path}/${id}/values`, { valueId }),
          );
          await blockedBy(removing);
        },
      );
      expect(results).toMatchObject([
        { status: 204 },
        { status: 400, body: { errors: [{ code: "option_not_allowed" }] } },
      ]);
      expect(
        (await call<ProductDetailResponse>("GET", `/admin/products/${product.id}`)).body.options,
      ).toEqual([]);
    },
  );
});
