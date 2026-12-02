// Store API shapes of the customer account. Test-only; `contract.spec.ts` compares them with `docs/api/openapi.json`.

import type {
  AccountResult,
  AuthResult,
  ChangePasswordBody,
  Customer,
  LoginBody,
  PasswordResetAccepted,
  PasswordResetConfirmBody,
  PasswordResetRequestBody,
  RegisterBody,
  UpdateAccountBody,
  VerifyEmailBody,
} from "../../types.js";
import type { Shape } from "../shape.js";
import { cartNotices } from "./cart.js";

export const customer: Shape<Customer> = {
  object: {
    id: "string",
    email: "string",
    emailVerified: "boolean",
    firstName: { nullable: "string" },
    lastName: { nullable: "string" },
    phone: { nullable: "string" },
    createdAt: "string",
  },
};

export const authResult: Shape<AuthResult> = { object: { customer, cartNotices } };
export const accountResult: Shape<AccountResult> = { object: { customer } };

export const registerBody: Shape<RegisterBody> = {
  object: {
    email: "string",
    password: "string",
    firstName: { optional: "string" },
    lastName: { optional: "string" },
    phone: { optional: "string" },
  },
};
export const loginBody: Shape<LoginBody> = { object: { email: "string", password: "string" } };
export const updateAccountBody: Shape<UpdateAccountBody> = {
  object: {
    firstName: { optional: { nullable: "string" } },
    lastName: { optional: { nullable: "string" } },
    phone: { optional: { nullable: "string" } },
  },
};

export const changePasswordBody: Shape<ChangePasswordBody> = {
  object: { currentPassword: "string", newPassword: "string" },
};
export const passwordResetRequestBody: Shape<PasswordResetRequestBody> = {
  object: { email: "string", locale: "string" },
};
export const passwordResetAccepted: Shape<PasswordResetAccepted> = { object: {} };
export const passwordResetConfirmBody: Shape<PasswordResetConfirmBody> = {
  object: { token: "string", newPassword: "string" },
};
export const verifyEmailBody: Shape<VerifyEmailBody> = { object: { token: "string" } };
