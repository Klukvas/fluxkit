import type {
  CreatePaymentInput,
  IntegrationTransportGate,
  ProviderAbortSignal,
} from "@fluxkit/core";
export const PAYMENT_ID = "6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
export const REFUND_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
export const NOW = new Date("2026-11-30T10:00:00Z");
export const gate: IntegrationTransportGate = { start: (_signal, begin) => begin().completion };
export const createFence = { dispatch: gate, marginMs: 10000 };
export const live = (): ProviderAbortSignal => new AbortController().signal;
export const aborted = (): ProviderAbortSignal => {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
};
export function createInput(overrides: Partial<CreatePaymentInput> = {}): CreatePaymentInput {
  return {
    paymentId: PAYMENT_ID,
    orderNumber: "DEMO-1",
    description: "Замовлення DEMO-1",
    amount: { amount: 125000, currency: "UAH" },
    lines: [
      {
        name: "Демо товар",
        quantity: 2,
        unitAmount: { amount: 62500, currency: "UAH" },
        total: { amount: 125000, currency: "UAH" },
        code: "demo",
      },
    ],
    webhookUrl: "https://api.shop.example/webhooks/payments/wayforpay",
    returnUrl: `https://shop.example/uk/payment/return?payment=${PAYMENT_ID}`,
    expiresAt: new Date(NOW.getTime() + 600000),
    ...overrides,
  };
}
