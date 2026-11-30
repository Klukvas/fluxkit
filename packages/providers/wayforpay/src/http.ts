import {
  paymentProviderFailure,
  type IntegrationTransportGate,
  type PaymentProviderFailure,
  type ProviderAbortSignal,
} from "@fluxkit/core";
import { WAYFORPAY_API_URL, WAYFORPAY_READINESS, type WayForPayConfig } from "./config.js";
import { parseRawObject, type RawObject } from "./signature.js";

export const WAYFORPAY_MAX_ANSWER_BYTES = 64 * 1024;
export interface WayForPayHttpOptions extends WayForPayConfig {
  readonly origin?: string;
  readonly transport?: IntegrationTransportGate;
  readonly providerTimeoutMs?: number;
}
export type Exchange = { readonly ok: true; readonly raw: RawObject } | PaymentProviderFailure;
export type RequestBody = Readonly<Record<string, unknown>> | PaymentProviderFailure;

class ResponseLimit extends Error {}

async function readCapped(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  const reader = response.body?.getReader();
  if (declared > WAYFORPAY_MAX_ANSWER_BYTES) {
    await reader?.cancel();
    throw new ResponseLimit();
  }
  if (reader === undefined) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > WAYFORPAY_MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw new ResponseLimit();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export class WayForPayHttp {
  readonly merchantAccount: string;
  readonly secretKey: string;
  readonly providerTimeoutMs: number;
  private readonly origin: string | undefined;
  private readonly transport: IntegrationTransportGate | undefined;

  constructor(options: WayForPayHttpOptions) {
    if (options.origin !== undefined) {
      if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(options.origin))
        throw new RangeError("WayForPay test origin must be explicit loopback");
      const url = new URL(options.origin);
      if (url.port === "" || Number(url.port) > 65535)
        throw new RangeError("Invalid loopback port");
    }
    if (
      options.providerTimeoutMs !== undefined &&
      (!Number.isSafeInteger(options.providerTimeoutMs) || options.providerTimeoutMs < 0)
    )
      throw new RangeError("Invalid provider budget");
    this.providerTimeoutMs = options.providerTimeoutMs ?? 10000;
    this.merchantAccount = options.merchantAccount;
    this.secretKey = options.secretKey;
    this.origin = options.origin;
    this.transport = options.transport;
  }

  /**
   * One request. The caller's abort refuses locally before the transport starts and, by default, aborts it afterwards.
   * With `readCapMs` (CREATE only) a started request is no longer aborted by the caller: its answer is read until the
   * cap, then abandoned as `unavailable/create_read_cap` (owner decision 2026-11-30, ADR 0062 Open question 8).
   */
  async call(
    build: () => RequestBody,
    callerSignal: ProviderAbortSignal,
    dispatch?: IntegrationTransportGate,
    readCapMs?: number,
  ): Promise<Exchange> {
    const local = (code: string) => paymentProviderFailure("not_sent", { providerCodes: [code] });
    if (callerSignal.aborted) return local("aborted");
    // Code-owned readiness; neither credentials nor NODE_ENV can enable production I/O.
    if (WAYFORPAY_READINESS === "stub_only" && this.origin === undefined)
      return local("wayforpay_stub_only");
    const controller = new AbortController();
    const reading = { started: false, capped: false };
    let cap: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (!reading.started || readCapMs === undefined) controller.abort();
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    try {
      const begin = (): { completion: Promise<Response | PaymentProviderFailure> } => {
        if (callerSignal.aborted) return { completion: Promise.resolve(local("aborted")) };
        const body = build();
        if ("ok" in body && body.ok === false)
          return { completion: Promise.resolve(body as PaymentProviderFailure) };
        reading.started = true;
        if (readCapMs !== undefined)
          cap = setTimeout(() => {
            reading.capped = true;
            controller.abort();
          }, readCapMs);
        // This synchronous callback is the last authority/fence check before fetch starts.
        return {
          completion: fetch(this.origin === undefined ? WAYFORPAY_API_URL : `${this.origin}/api`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(body),
            redirect: "error",
            signal: controller.signal,
          }),
        };
      };
      // A complete create/refund dispatch gate includes managed authority and replaces the default gate (ADR 0062).
      const gate = dispatch ?? this.transport;
      const response = await (gate === undefined
        ? begin().completion
        : gate.start(callerSignal, begin));
      if (!(response instanceof Response)) return response;
      const bytes = await readCapped(response);
      if (response.status < 200 || response.status >= 300)
        return paymentProviderFailure("unavailable", {
          providerCodes: [`http_${String(response.status)}`],
        });
      return { ok: true, raw: parseRawObject(bytes) };
    } catch (error) {
      if (error instanceof Error && error.name === "CredentialAdmissionDenied") throw error;
      return paymentProviderFailure("unavailable", {
        providerCodes: [
          error instanceof ResponseLimit
            ? "response_too_large"
            : reading.capped
              ? "create_read_cap"
              : callerSignal.aborted
                ? "aborted_after_send"
                : "uncertain_response",
        ],
      });
    } finally {
      clearTimeout(cap);
      callerSignal.removeEventListener("abort", onAbort);
    }
  }
}
