import { createServer, type ServerResponse } from "node:http";
import { createHmac } from "node:crypto";

/** Synthetic fixtures, independently signed; not captured vendor answers or S1 evidence. */
export const STUB_MERCHANT = "synthetic_merchant";
export const STUB_SECRET = "synthetic_secret_0123456789";
export function syntheticSignature(fields: readonly string[]): string {
  return createHmac("md5", STUB_SECRET).update(fields.join(";"), "utf8").digest("hex");
}
export function syntheticFact(
  reference: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const fact = {
    merchantAccount: STUB_MERCHANT,
    orderReference: reference,
    amount: "1250.00",
    currency: "UAH",
    authCode: "",
    cardPan: "",
    transactionStatus: "Approved",
    reasonCode: 1100,
    ...overrides,
  };
  const fields = [
    "merchantAccount",
    "orderReference",
    "amount",
    "currency",
    "authCode",
    "cardPan",
    "transactionStatus",
    "reasonCode",
  ];
  return {
    ...fact,
    merchantSignature: syntheticSignature(
      fields.map((key) => String(fact[key as keyof typeof fact])),
    ),
  };
}
export function syntheticRefund(
  reference: string,
  status = "Refunded",
  code: string | number = 1100,
): Record<string, unknown> {
  return {
    merchantAccount: STUB_MERCHANT,
    orderReference: reference,
    transactionStatus: status,
    reasonCode: code,
    merchantSignature: syntheticSignature([STUB_MERCHANT, reference, status, String(code)]),
  };
}

/** Independent synthetic server verification of the documented REFUND request order. */
export function refundRequestSignatureValid(body: Record<string, unknown>): boolean {
  if (
    body.transactionType !== "REFUND" ||
    [
      body.merchantAccount,
      body.orderReference,
      body.amount,
      body.currency,
      body.merchantSignature,
    ].some((value) => typeof value !== "string")
  )
    return false;
  const expected = createHmac("md5", STUB_SECRET)
    .update(
      `${String(body.merchantAccount)};${String(body.orderReference)};${String(body.amount)};${String(body.currency)}`,
      "utf8",
    )
    .digest("hex");
  return body.merchantAccount === STUB_MERCHANT && body.merchantSignature === expected;
}

export async function startStubWayForPay() {
  const requests: Record<string, unknown>[] = [];
  let responder: ((body: Record<string, unknown>, response: ServerResponse) => void) | undefined;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(body);
      if (body.transactionType === "REFUND" && !refundRequestSignatureValid(body)) {
        response.statusCode = 400;
        response.end(JSON.stringify({ reasonCode: "invalid_signature" }));
        return;
      }
      if (responder !== undefined) {
        responder(body, response);
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          body.transactionType === "CREATE_INVOICE"
            ? { invoiceUrl: "https://secure.wayforpay.com/invoice/synthetic" }
            : body.transactionType === "REFUND"
              ? syntheticRefund(String(body.orderReference))
              : syntheticFact(String(body.orderReference)),
        ),
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Stub did not bind");
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    requests,
    respond: (handler: typeof responder) => {
      responder = handler;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
