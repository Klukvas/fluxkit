import { createHash } from "node:crypto";
import { Controller, HttpCode, Inject, Logger, Param, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { ApiBody, ApiOperation, ApiParam, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
  buildWebhookDedupeKey,
  isProviderPaymentFact,
  serializePaymentWebhookAcknowledgement,
  type PaymentWebhookAcknowledgement,
  type ProviderPaymentFact,
} from "@fluxkit/core";
import { CLOCK, type Clock } from "../../auth/clock.js";
import { summarizeError } from "../../common/error-summary.js";
import { ApiProblemResponses } from "../../common/openapi.js";
import {
  notFound,
  ProblemException,
  serviceUnavailable,
  validationFailed,
} from "../../common/problem.js";
import { RateLimit } from "../../rate-limit/rate-limit.decorator.js";
import { PaymentFactsService } from "../payment-facts.service.js";
import { callPaymentProvider, describePaymentCall } from "../payment-provider-call.js";
import { PAYMENTS_CONFIG, type PaymentsConfig } from "../payments-config.js";
import { PaymentProviders } from "../registry/payment-providers.js";
import { RAW_WEBHOOK_BODY, type RequestWithRawWebhookBody } from "./webhook-raw-body.js";

const JSON_CONTENT_TYPE = /^application\/json(\s*;.*)?$/i;
/** LiqPay (ADR 0059) posts `data`+`signature` as form fields; Monobank stays JSON. */
const FORM_URLENCODED_CONTENT_TYPE = /^application\/x-www-form-urlencoded(\s*;.*)?$/i;

function isAcceptedWebhookContentType(value: string | undefined): boolean {
  const header = value ?? "";
  return JSON_CONTENT_TYPE.test(header) || FORM_URLENCODED_CONTENT_TYPE.test(header);
}

/** Request headers as the provider port takes them: lower-case names, one string each. */
function headersOf(request: RequestWithRawWebhookBody): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") {
      headers[name.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      headers[name.toLowerCase()] = value.join(", ");
    }
  }
  return headers;
}

/**
 * `POST /webhooks/payments/{provider}` (ADR 0032 decision 12; red zone: an unauthenticated public route). The caller is
 * the payment provider: no session, no CSRF (the route is outside `/store` and `/admin`, whose guards do not apply),
 * `application/json` or `application/x-www-form-urlencoded` (ADR 0059), at most 64 KiB, limit `paymentWebhook` per
 * address. The raw body bytes are read by `paymentWebhookRawBody` (app factory) before any parser, and the signature is
 * checked by the provider port over EXACTLY those bytes BEFORE anything of the body is read: an invalid signature is
 * `401` with no detail and stores nothing. A verified fact goes through `PaymentFactsService` (dedupe by the SHA-256 of
 * the raw body, binding, ordering, `markPaidIn`) in one transaction. After handling, the same selected port may sign a
 * bounded JSON acknowledgement (ADR 0062); legacy ports keep an empty 200. An unknown attempt is successfully ignored,
 * not stored. Selection, persistence, authority and acknowledgement failures answer `503` so the provider retries (Monobank: up to 3 more times, M9). No outbound call on this path except
 * what the plugin needs to verify (its key refetch). Bodies, signatures and headers are never logged.
 */
@ApiTags("webhooks")
@Controller("webhooks/payments")
export class PaymentWebhookController {
  private readonly logger = new Logger("PaymentWebhook");

  constructor(
    @Inject(PaymentProviders) private readonly registry: PaymentProviders,
    @Inject(PaymentFactsService) private readonly facts: PaymentFactsService,
    @Inject(PAYMENTS_CONFIG) private readonly config: PaymentsConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post(":provider")
  @HttpCode(200)
  @RateLimit("paymentWebhook")
  @ApiOperation({
    summary: "Receive a payment provider's signed status notification",
    description:
      "Called by the payment provider, never by a browser. The signature is verified over the exact raw body bytes before anything is parsed. 200 after successful handling (also duplicates and verified unknown payments): empty for legacy providers, or the provider's bounded JSON acknowledgement. Missing or invalid signatures receive an empty 401. 404 when the provider is not enabled; 503 on selection, persistence, authority or acknowledgement failures (the provider retries).",
  })
  @ApiParam({ name: "provider", description: "An enabled payment provider code, e.g. `monobank`." })
  @ApiBody({
    description:
      "The provider's own notification: JSON (Monobank) or `application/x-www-form-urlencoded` with `data` and `signature` (LiqPay, ADR 0059). Verified by the plugin over the exact raw bytes.",
    schema: { type: "object" },
  })
  @ApiResponse({
    status: 200,
    description:
      "Successfully handled (or a duplicate, or not ours). Empty body for legacy providers; otherwise bounded provider JSON acknowledgement.",
    content: {
      "application/json": {
        schema: {
          type: "object",
          minProperties: 1,
          maxProperties: 8,
          description:
            "At most 2048 serialized UTF-8 bytes. Keys match ^[A-Za-z][A-Za-z0-9_]{0,63}$; own scalar data properties only.",
          additionalProperties: {
            oneOf: [
              { type: "string", maxLength: 256, nullable: true },
              {
                type: "integer",
                minimum: -Number.MAX_SAFE_INTEGER,
                maximum: Number.MAX_SAFE_INTEGER,
              },
              { type: "boolean" },
            ],
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description:
      "Invalid signature or malformed/conflicting locator hints. Empty body; no acknowledgement.",
  })
  @ApiProblemResponses(400, 404, 413, 415, 429, 503)
  async receive(
    @Param("provider") code: string,
    @Req() request: RequestWithRawWebhookBody,
    @Res() response: Response,
  ): Promise<void> {
    const rawBody = request[RAW_WEBHOOK_BODY] ?? Buffer.alloc(0);
    const input = { headers: headersOf(request), rawBody: new Uint8Array(rawBody) };
    let selected;
    try {
      selected = await this.registry.webhook(code, input);
    } catch (error) {
      // Malformed/conflicting locator hints are existing invalid-notification refusals, not retryable selection faults.
      if (error instanceof ProblemException && error.getStatus() === 401) {
        response.status(401).end();
        return;
      }
      this.logger.error(`Payment webhook selection failed: ${summarizeError(error)}`);
      throw serviceUnavailable(5);
    }
    if (selected === undefined) {
      throw notFound("Payment provider");
    }
    if (!isAcceptedWebhookContentType(request.headers["content-type"])) {
      throw new ProblemException({
        code: "validation_failed",
        status: 415,
        detail: "The notification must be JSON or form-urlencoded.",
      });
    }
    const provider = selected.port;
    const verified = await callPaymentProvider<ProviderPaymentFact>(
      (signal) => provider.verifyWebhook(input, signal),
      this.config.providerTimeoutMs,
    );
    if (!verified.result.ok) {
      const { reason } = verified.result;
      if (reason === "invalid_signature") {
        this.logger.warn(`Payment webhook of provider ${provider.code}: invalid signature`);
        response.status(401).end();
        return;
      }
      this.logger.warn(
        `Payment webhook of provider ${provider.code}: verifyWebhook ${describePaymentCall(verified)}`,
      );
      if (reason === "rejected" || reason === "not_found") {
        throw validationFailed([], "The notification could not be read.");
      }
      throw serviceUnavailable(5);
    }
    const fact = verified.result.value;
    if (!isProviderPaymentFact(fact)) {
      this.logger.error(
        `Payment webhook of provider ${provider.code}: the provider answered a malformed fact`,
      );
      throw validationFailed([], "The notification could not be read.");
    }
    const dedupeKey = buildWebhookDedupeKey(createHash("sha256").update(rawBody).digest("hex"));
    try {
      const result = await this.facts.applyProviderFact({
        providerCode: provider.code,
        verifiedVersionId: selected.versionId,
        fact,
        source: "webhook",
        webhookDedupeKey: dedupeKey,
        now: this.clock.now(),
      });
      if (result.kind === "unknown_attempt") {
        this.logger.warn(
          `Payment webhook of provider ${provider.code}: no attempt for payment ${fact.providerPaymentId}; ignored`,
        );
      }
    } catch (error) {
      // The class and the cause only: a database error text embeds the statement and its parameters.
      this.logger.error(
        `Payment webhook of provider ${provider.code}: not recorded: ${summarizeError(error)}`,
      );
      throw serviceUnavailable(5);
    }
    const acknowledge = provider.webhookAcknowledgement;
    if (acknowledge === undefined) {
      response.status(200).end();
      return;
    }
    try {
      const now = Math.floor(this.clock.now().getTime() / 1000);
      if (!Number.isSafeInteger(now) || now < 0)
        throw new RangeError("Invalid acknowledgement clock");
      const outcome = await callPaymentProvider<PaymentWebhookAcknowledgement>(
        () => acknowledge.call(provider, fact, now),
        this.config.providerTimeoutMs,
      );
      if (!outcome.result.ok) {
        this.logger.warn(
          `Payment webhook of provider ${provider.code}: acknowledgement ${describePaymentCall(outcome)}`,
        );
        throw serviceUnavailable(5);
      }
      const body = serializePaymentWebhookAcknowledgement(outcome.result.value);
      if (body === null) throw new TypeError("Malformed acknowledgement");
      response.status(200).type("application/json").send(body);
    } catch (error) {
      this.logger.error(
        `Payment webhook of provider ${provider.code}: not acknowledged: ${summarizeError(error)}`,
      );
      throw serviceUnavailable(5);
    }
  }
}
