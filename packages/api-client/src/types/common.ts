/** Minor units of the shop currency (integer) and its ISO 4217 code. Never a float. */
export interface Money {
  amount: number;
  currency: string;
}

export type Availability = "in_stock" | "low_stock" | "out_of_stock";

export type OrderStatus = "awaiting_payment" | "paid" | "fulfilled" | "cancelled" | "expired";

export interface OptionValueLabel {
  option: string;
  value: string;
}
