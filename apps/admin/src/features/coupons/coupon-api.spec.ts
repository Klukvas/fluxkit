import { createTransport } from "@fluxkit/api-client";
import { describe, expect, it } from "vitest";
import { createCouponApi } from "./coupon-api";
import { couponFixture, reportFixture } from "./test-fixtures";

interface Sent {
  url: string;
  method: string;
  csrf: string | null;
  body: unknown;
}

function fakeApi(status: number, answer: unknown) {
  const sent: Sent[] = [];
  const send = createTransport({
    baseUrl: "",
    fetch: (url, init) => {
      const headers = new Headers(init.headers);
      sent.push({
        url,
        method: init.method ?? "GET",
        csrf: headers.get("X-Fluxkit-CSRF"),
        body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      });
      return Promise.resolve(
        status === 204
          ? new Response(null, { status })
          : new Response(JSON.stringify(answer), {
              status,
              headers: {
                "Content-Type": status >= 400 ? "application/problem+json" : "application/json",
              },
            }),
      );
    },
  });
  return { api: createCouponApi(send), sent };
}

const ID = couponFixture().id;

describe("the coupons' admin requests (docs/api/features-coupons.md)", () => {
  it("lists with the filters as query strings (booleans as text)", async () => {
    const { api, sent } = fakeApi(200, { items: [], total: 0, page: 2, limit: 20 });
    await api.listCoupons({ page: 2, limit: 20, active: "false", type: "fixed", deleted: "true" });
    expect(sent[0]).toMatchObject({
      method: "GET",
      url: "/admin/coupons?page=2&limit=20&active=false&type=fixed&deleted=true",
      csrf: null,
    });
  });

  it("writes with the CSRF header: create, patch with the revision, delete, a code suggestion without a body", async () => {
    const created = fakeApi(201, couponFixture());
    await created.api.createCoupon({
      code: "SPRING10",
      type: "percentage",
      scope: "order",
      basisPoints: 1000,
    });
    expect(created.sent[0]).toMatchObject({ method: "POST", url: "/admin/coupons", csrf: "1" });
    const patched = fakeApi(200, couponFixture({ revision: 2 }));
    await patched.api.updateCoupon(ID, { revision: 1, active: true });
    expect(patched.sent[0]).toMatchObject({
      method: "PATCH",
      url: `/admin/coupons/${ID}`,
      csrf: "1",
      body: { revision: 1, active: true },
    });
    const deleted = fakeApi(204, null);
    expect(await deleted.api.deleteCoupon(ID)).toMatchObject({ ok: true, status: 204 });
    expect(deleted.sent[0]).toMatchObject({ method: "DELETE", csrf: "1" });
    const suggested = fakeApi(200, { code: "ABCDEFGHIJKLMNOP" });
    expect(await suggested.api.suggestCouponCode()).toMatchObject({
      ok: true,
      data: { code: "ABCDEFGHIJKLMNOP" },
    });
    expect(suggested.sent[0]).toMatchObject({
      method: "POST",
      url: "/admin/coupons/code-suggestions",
      csrf: "1",
      body: undefined,
    });
  });

  it("reads uses and the report; the report's integer strings stay strings", async () => {
    const uses = fakeApi(200, { items: [], total: 0, page: 1, limit: 20 });
    await uses.api.listCouponUses(ID, { page: 1, limit: 20 });
    expect(uses.sent[0]?.url).toBe(`/admin/coupons/${ID}/uses?page=1&limit=20`);
    const report = fakeApi(200, reportFixture());
    const answer = await report.api.getCouponReport({
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-12-01T00:00:00.000Z",
    });
    expect(report.sent[0]?.url).toBe(
      "/admin/coupons/report?from=2026-11-01T00%3A00%3A00.000Z&to=2026-12-01T00%3A00%3A00.000Z",
    );
    expect(answer.ok && answer.data.rows[0]?.grantedSavings).toBe("9100000000000001");
  });

  it("answers a refusal as the problem, never a throw", async () => {
    const { api } = fakeApi(409, {
      type: "about:blank",
      title: "Conflict",
      status: 409,
      code: "rule_violation",
      rule: "coupon_revision_stale",
      detail: "Stale.",
    });
    expect(await api.updateCoupon(ID, { revision: 1, totalLimit: 3 })).toMatchObject({
      ok: false,
      status: 409,
      problem: { rule: "coupon_revision_stale" },
    });
  });
});
