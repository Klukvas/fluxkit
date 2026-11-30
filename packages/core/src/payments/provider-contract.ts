import { isSupportedCurrency } from "../pricing/currency.js";
import type { Money } from "../pricing/money.js";
import type { ProviderAbortSignal } from "../shipping/provider-port.js";
import type { IntegrationTransportGate } from "../integrations/transport-gate.js";
import { isPaymentWebhookAcknowledgement } from "./acknowledgement.js";
import { bindFact } from "./binding.js";
import { providerPaymentFactProblems } from "./fact.js";
import {
  PAYMENT_CODE_PATTERN,
  PAYMENT_LIMITS,
  PAYMENT_PROVIDER_CODE_PATTERN,
  PROVIDER_PAYMENT_ID_PATTERN,
} from "./limits.js";
import {
  PAYMENT_PROVIDER_FAILURE_REASONS,
  PROVIDER_REFUND_STATUSES,
  type CreatePaymentInput,
  type PaymentCreateFence,
  type PaymentProviderPort,
  type PaymentProviderResult,
  type PaymentWebhookInput,
  type ProviderPaymentFact,
  type RefundInput,
} from "./provider-port.js";

/*
 * The reusable payment provider contract check (ADR 0032 decisions 3 and 15: "the contract suite run by `_fake-payment`
 * and `monobank`"; the `checkShippingProviderContract` / `checkEmailProviderContract` pattern). Pure and framework-free:
 * it calls the provider with a scenario the provider's own spec supplies (a stub service that signs webhooks, a payment
 * the stub reports as paid) and returns every rule the answers break, as plain sentences. A provider spec asserts that
 * the list is empty. It checks shapes and port rules only, never a provider's business data.
 */

export interface PaymentProviderContractScenario {
  /** A create the stub accepts (its currency one the provider takes). */
  readonly create: CreatePaymentInput;
  /** Complete create authority and shared recovery margin for providers that require a fenced send. */
  readonly createFence?: PaymentCreateFence;
  /** A payment the stub reports as succeeded, to refund; `null` when the stub has none (refunds are then not checked). */
  readonly succeededPayment: {
    readonly providerPaymentId: string;
    /** The reference the stub reports for it (an attempt id). */
    readonly reference: string;
    readonly amount: Money;
  } | null;
  /** A well-formed provider id the stub does not know. */
  readonly unknownProviderPaymentId: string;
  /** A correctly signed webhook about `providerPaymentId`, exactly as the provider would send it. */
  readonly webhookFor: (providerPaymentId: string) => PaymentWebhookInput;
  /** A signal that never fires, and one that has already fired (core has no AbortController). */
  readonly liveSignal: () => ProviderAbortSignal;
  readonly abortedSignal: () => ProviderAbortSignal;
  /** Defaults retain the header-signature scenario. Body signatures must supply both equivalent negative cases. */
  readonly webhookSignature?: {
    readonly kind: "body";
    readonly withoutSignature: (input: PaymentWebhookInput) => PaymentWebhookInput;
    readonly tamperSignedField: (input: PaymentWebhookInput) => PaymentWebhookInput;
  };
  /** Ambiguous absence must remain unavailable, never conclusive not_found. */
  readonly unknownLookup?: "ambiguous";
  /** One direct full refund with no provider-listed local UUID; polling must preserve non-attribution. */
  readonly refundRecovery?: {
    readonly kind: "non_attributable_full";
    readonly expectedDirectStatus: "succeeded" | "processing";
    readonly dispatch: IntegrationTransportGate;
  };
}

type Violations = string[];

/** A refund id the suite sends (a uuid, as the API's refund row ids are). */
const CONTRACT_REFUND_ID = "00000000-0000-4000-8000-0000000000f1";

/** An `https` URL with a host, no white space (core has no URL class). */
const HTTPS_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/[^\s]*)?$/;

/** A well-formed result: success with a value, or a failure with a known reason and codes (not text). */
function isResult(value: unknown): value is PaymentProviderResult<unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const result = value as Record<string, unknown>;
  if (result.ok === true) {
    return "value" in result;
  }
  const retryAfter = result.retryAfterSeconds;
  return (
    result.ok === false &&
    PAYMENT_PROVIDER_FAILURE_REASONS.includes(result.reason as never) &&
    Array.isArray(result.providerCodes) &&
    result.providerCodes.length <= PAYMENT_LIMITS.maxProviderCodes &&
    result.providerCodes.every(
      (code: unknown) => typeof code === "string" && PAYMENT_CODE_PATTERN.test(code),
    ) &&
    (retryAfter === undefined || (Number.isSafeInteger(retryAfter) && (retryAfter as number) >= 0))
  );
}

/** Runs `work`; a rejection is recorded as a violation and answers `undefined`. */
async function attempt<T>(
  violations: Violations,
  operation: string,
  work: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    violations.push(
      `${operation} threw (${error instanceof Error ? error.constructor.name : typeof error})`,
    );
    return undefined;
  }
}

/** The answer as a well-formed result, or a violation and `undefined`. */
function result<T>(
  violations: Violations,
  operation: string,
  answer: PaymentProviderResult<T> | undefined,
): PaymentProviderResult<T> | undefined {
  if (answer === undefined) {
    return undefined;
  }
  if (!isResult(answer)) {
    violations.push(`${operation} did not answer a PaymentProviderResult with codes, not text`);
    return undefined;
  }
  return answer;
}

/** A well-formed fact that binds to `attempt`, or the violations of the one answered. */
function checkFact(
  violations: Violations,
  operation: string,
  fact: unknown,
  attempt: { id: string; providerPaymentId: string; amount: Money },
): fact is ProviderPaymentFact {
  const problems = providerPaymentFactProblems(fact);
  for (const problem of problems) {
    violations.push(`${operation} answered a fact that breaks the port: ${problem}`);
  }
  if (problems.length > 0) {
    return false;
  }
  const bound = bindFact(fact as ProviderPaymentFact, attempt);
  if (!bound.ok) {
    violations.push(
      `${operation} answered a fact that does not bind to the created payment (${bound.reason})`,
    );
    return false;
  }
  return true;
}

/** A copy of `input` whose last body byte is changed. */
function tampered(input: PaymentWebhookInput): PaymentWebhookInput {
  const rawBody = Uint8Array.from(input.rawBody);
  const last = rawBody.length - 1;
  if (last >= 0) {
    rawBody[last] = (rawBody[last] as number) ^ 0x01;
  }
  return { headers: input.headers, rawBody };
}

/**
 * Every rule of `PaymentProviderPort` the provider breaks under `scenario`, as sentences; empty when it keeps them all.
 * Creates one payment, invalidates it (when offered), refunds the scenario's succeeded payment once (partly when the
 * provider takes partial refunds), and checks that the refund is listed under its refund id, the only way a lost refund
 * answer can be settled (decision 13).
 */
export async function checkPaymentProviderContract(
  provider: PaymentProviderPort,
  scenario: PaymentProviderContractScenario,
): Promise<string[]> {
  const violations: Violations = [];
  const live = scenario.liveSignal;

  // Explicit variants must exercise every operation; a missing answer cannot bypass a guarded assertion.
  // Keep the legacy scenario helper and its default behavior unchanged.
  const strictResults =
    scenario.webhookSignature !== undefined ||
    scenario.unknownLookup !== undefined ||
    scenario.refundRecovery !== undefined;
  function checkedResult<T>(
    operation: string,
    answer: PaymentProviderResult<T> | undefined,
  ): PaymentProviderResult<T> | undefined {
    if (strictResults && answer === undefined) {
      violations.push(`${operation} did not answer a PaymentProviderResult with codes, not text`);
    }
    return result(violations, operation, answer);
  }

  // Identity and capabilities.
  if (typeof provider.code !== "string" || !PAYMENT_PROVIDER_CODE_PATTERN.test(provider.code)) {
    violations.push("code breaks PAYMENT_PROVIDER_CODE_PATTERN");
  }
  const capabilities = provider.capabilities as unknown as Record<string, unknown> | null;
  const currencies = capabilities?.currencies;
  if (
    !Array.isArray(currencies) ||
    currencies.length === 0 ||
    new Set(currencies).size !== currencies.length ||
    !currencies.every((code: unknown) => isSupportedCurrency(code))
  ) {
    violations.push(
      "capabilities.currencies is not a non-empty list of distinct supported currencies",
    );
  }
  for (const name of [
    "partialRefunds",
    "multipleRefunds",
    "invalidateUnpaid",
    "webhooks",
    "formHandoff",
  ]) {
    if (typeof capabilities?.[name] !== "boolean") {
      violations.push(`capabilities.${name} is not a boolean`);
    }
  }
  if (
    typeof capabilities === "object" &&
    capabilities !== null &&
    "referenceLookup" in capabilities &&
    typeof capabilities.referenceLookup !== "boolean"
  ) {
    violations.push("capabilities.referenceLookup is not a boolean");
  }
  if (
    "webhookAcknowledgement" in provider &&
    typeof provider.webhookAcknowledgement !== "function"
  ) {
    violations.push("webhookAcknowledgement is not a function");
  }
  if (
    scenario.refundRecovery !== undefined &&
    (capabilities?.partialRefunds !== false ||
      capabilities.multipleRefunds !== false ||
      scenario.succeededPayment === null)
  ) {
    violations.push(
      "non-attributable refund scenario requires one full refund and a succeeded payment",
    );
  }
  if (
    capabilities?.referenceLookup === true &&
    scenario.refundRecovery === undefined &&
    scenario.succeededPayment !== null
  ) {
    // The API gives a referenceLookup provider's refund a dispatch gate; only a gated scenario can check that obligation.
    violations.push(
      "a referenceLookup provider's refund scenario must supply refundRecovery.dispatch (fix the scenario)",
    );
  }
  if (Array.isArray(currencies) && !currencies.includes(scenario.create.amount.currency)) {
    violations.push(
      "the scenario's create amount is not in a currency the provider takes (fix the scenario)",
    );
  }

  // Create, then read the payment back.
  const created = checkedResult(
    "createPayment",
    await attempt(violations, "createPayment", () =>
      provider.createPayment(
        scenario.create,
        live(),
        ...(scenario.createFence === undefined ? [] : ([scenario.createFence] as const)),
      ),
    ),
  );
  let providerPaymentId: string | undefined;
  if (created !== undefined) {
    if (!created.ok) {
      violations.push("createPayment did not create a payment for the scenario's request");
    } else {
      const value = created.value as { providerPaymentId?: unknown; redirectUrl?: unknown };
      if (
        typeof value.providerPaymentId !== "string" ||
        !PROVIDER_PAYMENT_ID_PATTERN.test(value.providerPaymentId)
      ) {
        violations.push("createPayment answered a providerPaymentId that breaks the pattern");
      } else {
        providerPaymentId = value.providerPaymentId;
      }
      if (typeof value.redirectUrl !== "string" || !HTTPS_URL.test(value.redirectUrl)) {
        violations.push("createPayment answered a redirectUrl that is not an https URL");
      }
    }
  }
  if (providerPaymentId !== undefined) {
    const createdAttempt = {
      id: scenario.create.paymentId,
      providerPaymentId,
      amount: scenario.create.amount,
    };
    const read = checkedResult(
      "getPayment",
      await attempt(violations, "getPayment", () =>
        provider.getPayment(providerPaymentId as string, live()),
      ),
    );
    if (read !== undefined) {
      if (!read.ok) {
        violations.push("getPayment did not read the created payment");
      } else {
        checkFact(violations, "getPayment", read.value, createdAttempt);
      }
    }

    // Webhooks: a signed one verifies and binds; a changed byte or a missing signature does not.
    const webhook = scenario.webhookFor(providerPaymentId);
    const verified = checkedResult(
      "verifyWebhook",
      await attempt(violations, "verifyWebhook", () => provider.verifyWebhook(webhook, live())),
    );
    if (verified !== undefined) {
      if (!verified.ok) {
        violations.push("verifyWebhook refused the scenario's signed webhook");
      } else {
        if (
          checkFact(violations, "verifyWebhook", verified.value, createdAttempt) &&
          typeof provider.webhookAcknowledgement === "function"
        ) {
          const acknowledge = provider.webhookAcknowledgement.bind(provider);
          const acknowledged = checkedResult(
            "webhookAcknowledgement",
            await attempt(violations, "webhookAcknowledgement", () =>
              acknowledge(verified.value, 1_796_032_800),
            ),
          );
          if (
            acknowledged === undefined ||
            !acknowledged.ok ||
            !isPaymentWebhookAcknowledgement(acknowledged.value)
          )
            violations.push("webhookAcknowledgement answered an invalid acknowledgement");
        }
      }
    }
    const forged = checkedResult(
      "verifyWebhook (changed body)",
      await attempt(violations, "verifyWebhook (changed body)", () =>
        provider.verifyWebhook(tampered(webhook), live()),
      ),
    );
    if (forged !== undefined && (forged.ok || forged.reason !== "invalid_signature")) {
      violations.push("verifyWebhook accepted a body that was changed after signing");
    }
    const unsigned = checkedResult(
      "verifyWebhook (no headers)",
      await attempt(violations, "verifyWebhook (no headers)", () =>
        provider.verifyWebhook(
          scenario.webhookSignature === undefined
            ? { headers: {}, rawBody: webhook.rawBody }
            : scenario.webhookSignature.withoutSignature(webhook),
          live(),
        ),
      ),
    );
    if (unsigned !== undefined && (unsigned.ok || unsigned.reason !== "invalid_signature")) {
      violations.push(
        scenario.webhookSignature === undefined
          ? "verifyWebhook accepted a webhook without its signature header"
          : "verifyWebhook accepted a webhook without its body signature",
      );
    }

    if (scenario.webhookSignature !== undefined) {
      const signatureScenario = scenario.webhookSignature;
      const changed = checkedResult(
        "verifyWebhook (signed field changed)",
        await attempt(violations, "verifyWebhook (signed field changed)", () =>
          provider.verifyWebhook(signatureScenario.tamperSignedField(webhook), live()),
        ),
      );
      if (changed !== undefined && (changed.ok || changed.reason !== "invalid_signature"))
        violations.push("verifyWebhook accepted a changed signed field");
    }

    if (provider.capabilities.invalidateUnpaid) {
      const invalidated = checkedResult(
        "invalidatePayment",
        await attempt(violations, "invalidatePayment", () =>
          provider.invalidatePayment(providerPaymentId as string, live()),
        ),
      );
      if (
        invalidated !== undefined &&
        !(invalidated.ok && typeof invalidated.value.invalidated === "boolean")
      ) {
        violations.push(
          "invalidatePayment did not answer {invalidated: boolean} for an unpaid payment",
        );
      }
    }
  }

  const unknown = checkedResult(
    "getPayment (unknown)",
    await attempt(violations, "getPayment (unknown)", () =>
      provider.getPayment(scenario.unknownProviderPaymentId, live()),
    ),
  );
  if (unknown !== undefined) {
    if (scenario.unknownLookup === "ambiguous") {
      if (unknown.ok || unknown.reason !== "unavailable")
        violations.push("getPayment did not preserve uncertainty for an ambiguous unknown payment");
    } else if (unknown.ok || unknown.reason !== "not_found") {
      violations.push("getPayment did not answer not_found for an unknown payment");
    }
  }

  // Refund the paid payment once; the refund must be listed under its refund id afterwards.
  const paid = scenario.succeededPayment;
  const dispatch =
    scenario.refundRecovery === undefined
      ? undefined
      : countingGate(scenario.refundRecovery.dispatch);
  if (paid !== null) {
    const partial = provider.capabilities.partialRefunds && paid.amount.amount > 1;
    const amount = { amount: partial ? 1 : paid.amount.amount, currency: paid.amount.currency };
    const input: RefundInput = {
      providerPaymentId: paid.providerPaymentId,
      refundId: CONTRACT_REFUND_ID,
      amount,
      full: !partial,
    };
    if (dispatch !== undefined) {
      await checkRefusesWithoutDispatch(violations, provider, input, live());
    }
    const refunded = checkedResult(
      "refund",
      await attempt(violations, "refund", () =>
        provider.refund(input, live(), ...(dispatch === undefined ? [] : [dispatch.gate])),
      ),
    );
    if (refunded?.ok === true && dispatch !== undefined && dispatch.started() !== 1) {
      violations.push(
        "refund answered without starting exactly one transport inside dispatch.start",
      );
    }
    if (refunded !== undefined) {
      const recovery = scenario.refundRecovery;
      if (
        recovery !== undefined &&
        (!refunded.ok || refunded.value.status !== recovery.expectedDirectStatus)
      ) {
        violations.push(
          `refund did not answer the scenario's expected direct full-refund outcome (${recovery.expectedDirectStatus})`,
        );
      }
      if (!refunded.ok || !PROVIDER_REFUND_STATUSES.includes(refunded.value.status)) {
        violations.push("refund did not refund the scenario's succeeded payment");
      } else {
        const after = checkedResult(
          "getPayment (refunded)",
          await attempt(violations, "getPayment (refunded)", () =>
            provider.getPayment(paid.providerPaymentId, live()),
          ),
        );
        if (scenario.refundRecovery !== undefined) {
          if (
            after !== undefined &&
            !(
              after.ok &&
              checkFact(violations, "getPayment (refunded)", after.value, {
                id: paid.reference,
                providerPaymentId: paid.providerPaymentId,
                amount: paid.amount,
              }) &&
              after.value.refunds.length === 0
            )
          ) {
            violations.push("getPayment fabricated attribution for a non-attributable full refund");
          }
        } else if (
          after !== undefined &&
          !(
            after.ok &&
            providerPaymentFactProblems(after.value).length === 0 &&
            after.value.refunds.some(
              (entry) =>
                entry.refundId === CONTRACT_REFUND_ID && entry.amount.amount === amount.amount,
            )
          )
        ) {
          violations.push(
            "getPayment does not list the refund under its refundId (lost refund answers cannot be settled)",
          );
        }
      }
    }
  }

  // An already aborted signal: every operation rejects or answers a failure, never a success.
  const id = providerPaymentId ?? scenario.unknownProviderPaymentId;
  const calls: [string, (signal: ProviderAbortSignal) => Promise<unknown>][] = [
    [
      "createPayment",
      (s) =>
        provider.createPayment(
          scenario.create,
          s,
          ...(scenario.createFence === undefined ? [] : ([scenario.createFence] as const)),
        ),
    ],
    ["getPayment", (s) => provider.getPayment(id, s)],
    ["invalidatePayment", (s) => provider.invalidatePayment(id, s)],
    [
      "refund",
      (s) =>
        provider.refund(
          {
            providerPaymentId: paid?.providerPaymentId ?? id,
            refundId: CONTRACT_REFUND_ID,
            amount: paid?.amount ?? scenario.create.amount,
            full: true,
          },
          s,
          ...(dispatch === undefined ? [] : [dispatch.gate]),
        ),
    ],
    ["verifyWebhook", (s) => provider.verifyWebhook(scenario.webhookFor(id), s)],
    ["buildCheckoutHandoff", (s) => provider.buildCheckoutHandoff(scenario.create, s)],
  ];
  const startedBeforeAbort = dispatch?.started() ?? 0;
  for (const [operation, call] of calls) {
    let answer: unknown;
    try {
      answer = await call(scenario.abortedSignal());
    } catch {
      continue;
    }
    if (!(isResult(answer) && !answer.ok)) {
      violations.push(`${operation} succeeded with an aborted signal`);
    }
  }
  if ((dispatch?.started() ?? 0) !== startedBeforeAbort) {
    violations.push("refund started a transport inside dispatch.start with an aborted signal");
  }
  return violations;
}

/** The scenario's dispatch gate, counting the transports a provider starts inside it (ADR 0062 §5). */
function countingGate(gate: IntegrationTransportGate): {
  readonly gate: IntegrationTransportGate;
  readonly started: () => number;
} {
  let started = 0;
  return {
    gate: {
      start: <T>(signal: ProviderAbortSignal, begin: () => { completion: Promise<T> }) =>
        gate.start(signal, () => {
          started += 1;
          return begin();
        }),
    },
    started: () => started,
  };
}

/**
 * ADR 0062 §5: a provider whose refunds go through a dispatch gate must refuse a refund without one, locally
 * (`not_sent`), because the API only treats a refusal before transport as proof that nothing was sent.
 */
async function checkRefusesWithoutDispatch(
  violations: Violations,
  provider: PaymentProviderPort,
  input: RefundInput,
  signal: ProviderAbortSignal,
): Promise<void> {
  const answer = await attempt(violations, "refund (no dispatch)", () =>
    provider.refund(input, signal),
  );
  if (answer !== undefined && (!isResult(answer) || answer.ok || answer.reason !== "not_sent")) {
    violations.push("refund without its dispatch gate did not refuse locally with not_sent");
  }
}
