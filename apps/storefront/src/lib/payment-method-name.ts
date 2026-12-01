/** Historical codes retain translated names even when a plugin is removed. Unknown codes never reach shopper copy. */
export function paymentMethodKey(code: string): string {
  return ["monobank", "liqpay", "wayforpay", "cod", "fake"].includes(code)
    ? `payment.method.${code}`
    : "payment.method.unknown";
}
