// Store API shapes of online payment attempts. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  CreateAccountOrderPaymentBody,
  CreateOrderPaymentBody,
  CreatedPayment,
  OrderPayment,
  OrderPaymentHandoffBody,
  OrderPaymentStatusBody,
  PaymentHandoff,
  PaymentState,
} from "../../types.js";
import type { Shape } from "../shape.js";
import { orderStatus } from "./common.js";

export const shopperPaymentStatus = {
  enum: ["waiting", "processing", "paid", "failed", "expired"],
} as const;
const shopperFailureCategory = {
  nullable: { enum: ["declined", "expired", "technical", "not_accepted"] },
} as const;

export const orderPayment: Shape<OrderPayment> = {
  object: {
    unavailableReason: { optional: { enum: ["payment_not_available"] } },
    canPay: "boolean",
    providers: { array: "string" },
    latest: {
      nullable: {
        object: {
          paymentId: "string",
          status: shopperPaymentStatus,
          failureCategory: shopperFailureCategory,
          expiresAt: "string",
          redirectUrl: { nullable: "string" },
        },
      },
    },
  },
};

export const createdPayment: Shape<CreatedPayment> = {
  object: {
    paymentId: "string",
    status: shopperPaymentStatus,
    redirectUrl: { nullable: "string" },
    expiresAt: "string",
  },
};

export const paymentState: Shape<PaymentState> = {
  object: {
    unavailableReason: { optional: { enum: ["payment_not_available"] } },
    paymentId: "string",
    status: shopperPaymentStatus,
    failureCategory: shopperFailureCategory,
    expiresAt: "string",
    orderStatus,
    canRetry: "boolean",
  },
};

export const paymentHandoff: Shape<PaymentHandoff> = {
  object: {
    actionUrl: "string",
    fields: { record: "string" },
  },
};

export const createOrderPaymentBody: Shape<CreateOrderPaymentBody> = {
  object: {
    number: "string",
    accessToken: "string",
    provider: { optional: "string" },
    locale: { optional: "string" },
  },
};
export const createAccountOrderPaymentBody: Shape<CreateAccountOrderPaymentBody> = {
  object: { provider: { optional: "string" }, locale: { optional: "string" } },
};
export const orderPaymentStatusBody: Shape<OrderPaymentStatusBody> = {
  object: { number: "string", accessToken: "string", paymentId: "string" },
};
export const orderPaymentHandoffBody: Shape<OrderPaymentHandoffBody> = orderPaymentStatusBody;
