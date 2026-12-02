import { ProblemException } from "@fluxkit/api-kit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, startCouponRoutes, type CouponRoutesApp } from "./test/app.js";

/*
 * `PUT` / `DELETE /store/cart/coupon` (discounts plan 9 and 10): strict request validation (400 before the host is asked),
 * and nothing but a call of the host's `CART_EXTENSION_PORT` with the feature's own source. The host's own behaviour
 * (owner, CSRF, no-store, windows, 404, 409) is proven with the real API in `apps/api/src/test/feature-coupons/`.
 */
describe("the coupon store routes", () => {
  let routes: CouponRoutesApp;

  beforeAll(async () => {
    routes = await startCouponRoutes();
  });
  beforeEach(() => {
    routes.port.calls.length = 0;
    routes.port.failure = undefined;
  });
  afterAll(async () => {
    await routes.app.close();
  });

  describe("PUT /store/cart/coupon", () => {
    it("passes the normalized code with the source `coupons` and the locale, and answers the host's cart", async () => {
      const answer = await call(
        routes,
        "PUT",
        "/store/cart/coupon?locale=en",
        JSON.stringify({ code: " spring-10 " }),
      );
      expect(answer).toMatchObject({ status: 200, body: { items: [], discount: null } });
      expect(routes.port.calls).toEqual([
        {
          operation: "apply",
          source: "coupons",
          code: "SPRING-10",
          locale: "en",
          hasRequest: true,
          hasResponse: true,
        },
      ]);
    });

    it.each([
      ["no body", undefined, "", "required"],
      ["a missing code", "{}", "code", "required"],
      ["a code that is not a string", JSON.stringify({ code: 10 }), "code", "invalid_type"],
      ["an empty code", JSON.stringify({ code: "" }), "code", "too_small"],
      ["a code longer than 128", JSON.stringify({ code: "A".repeat(129) }), "code", "too_big"],
      [
        "an extra field",
        JSON.stringify({ code: "SPRING10", source: "promo" }),
        "source",
        "unknown_field",
      ],
      ["a code of 2 characters", JSON.stringify({ code: "ab" }), "code", "invalid_format"],
      [
        "a code of 33 characters",
        JSON.stringify({ code: "A".repeat(33) }),
        "code",
        "invalid_format",
      ],
      ["a Unicode letter", JSON.stringify({ code: "SPRİNG" }), "code", "invalid_format"],
      ["a control character", JSON.stringify({ code: "SPR\u0000ING" }), "code", "invalid_format"],
      ["an array body", JSON.stringify(["SPRING10"]), "", "invalid_type"],
    ])("400 validation_failed for %s, without asking the host", async (_, body, path, code) => {
      const answer = await call(routes, "PUT", "/store/cart/coupon", body);
      expect(answer.status, answer.text).toBe(400);
      expect(answer.body).toMatchObject({
        code: "validation_failed",
        errors: [expect.objectContaining({ path, code })],
      });
      expect(routes.port.calls).toEqual([]);
    });

    it("never echoes the submitted code in an error", async () => {
      const answer = await call(
        routes,
        "PUT",
        "/store/cart/coupon",
        JSON.stringify({ code: "SECRET-x.y" }),
      );
      expect(answer.status).toBe(400);
      expect(answer.text).not.toMatch(/secret/i);
    });

    it("refuses an unknown query parameter and passes the host's problems through", async () => {
      const unknown = await call(
        routes,
        "PUT",
        "/store/cart/coupon?code=SPRING10",
        JSON.stringify({ code: "SPRING10" }),
      );
      expect(unknown.status).toBe(400);
      expect(unknown.body).toMatchObject({ errors: [{ path: "code", code: "unknown_field" }] });
      expect(routes.port.calls).toEqual([]);

      routes.port.failure = new ProblemException({
        code: "discount_unavailable",
        detail: "This code cannot be used.",
      });
      const refused = await call(
        routes,
        "PUT",
        "/store/cart/coupon",
        JSON.stringify({ code: "SPRING10" }),
      );
      expect(refused).toMatchObject({ status: 409, body: { code: "discount_unavailable" } });
    });
  });

  describe("DELETE /store/cart/coupon", () => {
    it("removes the coupons selection only, with the locale", async () => {
      const answer = await call(routes, "DELETE", "/store/cart/coupon?locale=uk");
      expect(answer.status).toBe(200);
      expect(routes.port.calls).toEqual([
        {
          operation: "remove",
          source: "coupons",
          locale: "uk",
          hasRequest: true,
          hasResponse: true,
        },
      ]);
    });

    it("accepts an empty JSON object, refuses a body with fields and unknown query parameters", async () => {
      expect((await call(routes, "DELETE", "/store/cart/coupon", "{}")).status).toBe(200);
      const withBody = await call(
        routes,
        "DELETE",
        "/store/cart/coupon",
        JSON.stringify({ source: "promo" }),
      );
      expect(withBody.status).toBe(400);
      const withQuery = await call(routes, "DELETE", "/store/cart/coupon?source=promo");
      expect(withQuery.status).toBe(400);
      expect(routes.port.calls.map((entry) => entry.operation)).toEqual(["remove"]);
    });
  });
});
