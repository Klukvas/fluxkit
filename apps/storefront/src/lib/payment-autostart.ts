import { selectedPaymentProvider, type PaymentSectionModel } from "./payment-model";

export const PAYMENT_AUTOSTART_TTL_MS = 2 * 60 * 1000;

// Shared by the checkout and order page during a client navigation, never by a new document.
let marker: Readonly<{ number: string; savedAt: number }> | null = null;

export function rememberOnlineOrder(orderNumber: string, now = Date.now()): void {
  marker = { number: orderNumber, savedAt: now };
}

export function takePaymentAutostart(orderNumber: string, now: number): boolean {
  const placedOrder = marker;
  marker = null;
  if (placedOrder === null || placedOrder.number !== orderNumber) return false;
  const age = now - placedOrder.savedAt;
  return age >= 0 && age < PAYMENT_AUTOSTART_TTL_MS;
}

export function shouldAutostartPayment(model: PaymentSectionModel): boolean {
  if (model.action !== "pay" || model.paymentId !== null) return false;
  return model.paymentMethod == null
    ? selectedPaymentProvider(model.providers, null) !== null
    : model.providers.includes(model.paymentMethod);
}
