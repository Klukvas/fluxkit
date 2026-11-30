import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { callPaymentProvider, describePaymentCall } from "./payment-provider-call.js";

describe("payment credential admission diagnostics", () => {
  it.each(["credential_revoked", "credential_unavailable"] as const)(
    "retains only the safe %s code without claiming an ambiguous operation was unsent",
    async (code) => {
      const error = Object.assign(new Error("SENSITIVE_PROVIDER_TEXT"), {
        name: "CredentialAdmissionDenied",
        code,
      });
      const result = await callPaymentProvider(() => Promise.reject(error));
      expect(result).toMatchObject({
        kind: "failed",
        result: { ok: false, reason: "unavailable", providerCodes: [code] },
      });
      expect(describePaymentCall(result)).toContain(code);
      expect(JSON.stringify(result)).not.toContain("SENSITIVE_PROVIDER_TEXT");
    },
  );
});

describe("opt-in create late-result observation", () => {
  it("observes the original successful promise once after timeout without a second call", async () => {
    let finish: (value: { ok: true; value: string }) => void = () => {
      throw new Error("not started");
    };
    const late = vi.fn();
    const work = vi.fn(
      () =>
        new Promise<{ ok: true; value: string }>((resolve) => {
          finish = resolve;
        }),
    );
    expect((await callPaymentProvider(work, 1, late)).kind).toBe("timed_out");
    finish({ ok: true, value: "original-url" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(work).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledExactlyOnceWith({ ok: true, value: "original-url" });
  });
  it.each([
    ["a malformed answer", null, { ok: false, reason: "unavailable", providerCodes: [] }],
    [
      "a failure with an invalid code",
      { ok: false, reason: "not_sent", providerCodes: ["Not A Code"] },
      { ok: false, reason: "unavailable", providerCodes: [] },
    ],
  ])("validates %s that arrives late like an on-time one", async (_name, answer, expected) => {
    let finish: (value: unknown) => void = () => {
      throw new Error("not started");
    };
    const late = vi.fn();
    const work = () =>
      new Promise<never>((resolve) => {
        finish = resolve as (value: unknown) => void;
      });
    expect((await callPaymentProvider(work, 1, late)).kind).toBe("timed_out");
    finish(answer);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late).toHaveBeenCalledExactlyOnceWith(expected);
  });
  it("logs a late rejection by class name only and never hands it to the observer", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    let fail: (error: Error) => void = () => {
      throw new Error("not started");
    };
    const late = vi.fn();
    const work = () =>
      new Promise<never>((_resolve, reject) => {
        fail = reject;
      });
    expect((await callPaymentProvider(work, 1, late)).kind).toBe("timed_out");
    fail(new TypeError("SENSITIVE_PROVIDER_TEXT"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith("late_create_result_rejected error=TypeError");
    warn.mockRestore();
  });
  it("does not observe an on-time result", async () => {
    const late = vi.fn();
    await callPaymentProvider(async () => ({ ok: true, value: "on-time" }), 100, late);
    expect(late).not.toHaveBeenCalled();
  });
});
