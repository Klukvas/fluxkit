import { object, type Identity, type Ledger } from "./ledger.ts";

export function activeAccount(ledger: Ledger): Identity {
  const accounts = ledger.accounts.filter((entry) => entry.state === "registered");
  if (accounts.length !== 1)
    throw new Error("Account maintenance requires one registered synthetic account.");
  const account = accounts[0];
  if (!account) throw new Error("Missing tracked account.");
  return account;
}

function exactKeys(data: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(data).some((key) => !allowed.includes(key)))
    throw new Error("Account maintenance body contains unapproved fields.");
}

/** Validates exact synthetic payloads before either browser or API transport. */
export function approveMaintenance(
  ledger: Ledger,
  method: string,
  path: string,
  value: unknown,
): void {
  if (
    !/^\/store\/account\/(?:me|change-password|addresses(?:\/[^/]+)?)$/.test(path) ||
    method === "GET"
  )
    return;
  const identity = activeAccount(ledger);
  const data = object(value ?? {});
  if (path === "/store/account/me") {
    if (method !== "PATCH") throw new Error("Profile method refused.");
    exactKeys(data, ["firstName", "lastName", "phone"]);
    if (Object.entries(data).some(([key, value]) => value !== identity[key as keyof Identity]))
      throw new Error("Profile changes must retain synthetic QA contact.");
    return;
  }
  if (path === "/store/account/change-password") {
    const account = ledger.accounts.find((entry) => entry.id === identity.id);
    exactKeys(data, ["currentPassword", "newPassword"]);
    if (
      method !== "POST" ||
      !account?.pendingPassword ||
      data["currentPassword"] !== account.password ||
      data["newPassword"] !== account.pendingPassword
    )
      throw new Error("Password change requires a durable approved transition.");
    return;
  }
  const addressId = path.split("/")[4];
  const account = ledger.accounts.find((entry) => entry.id === identity.id);
  if (addressId && !account?.addressIds?.includes(addressId))
    throw new Error("Saved address write requires a captured account-owned id.");
  if ((addressId && !["PATCH", "DELETE"].includes(method)) || (!addressId && method !== "POST"))
    throw new Error("Saved address method refused.");
  exactKeys(data, addressId ? ["address", "isDefault"] : ["kind", "address", "isDefault"]);
  if (method === "DELETE") {
    exactKeys(data, []);
    return;
  }
  if (!addressId && data["kind"] !== "address")
    throw new Error("Only synthetic courier addresses may be saved.");
  if (data["isDefault"] !== undefined && data["isDefault"] !== true)
    throw new Error("Invalid default address choice.");
  if (data["address"] === undefined) {
    if (addressId && data["isDefault"] === true) return;
    throw new Error("Missing synthetic saved address.");
  }
  const address = object(data["address"]);
  exactKeys(address, ["countryCode", "city", "line1", "line2", "region", "postalCode"]);
  if (
    address["countryCode"] !== "UA" ||
    address["city"] !== "QA Smoke" ||
    ![1, 2, 3].some(
      (number) => address["line1"] === `QA Smoke ${identity.tag} ${String(number)}`,
    ) ||
    ["line2", "region", "postalCode"].some(
      (key) => address[key] !== undefined && address[key] !== "",
    )
  )
    throw new Error("Saved address must use tagged QA Smoke placeholder data.");
}

export function captureMaintenance(
  ledger: Ledger,
  method: string,
  path: string,
  status: number,
  body?: unknown,
): void {
  if (path === "/store/account/change-password") {
    const identity = activeAccount(ledger);
    if (status === 204) ledger.passwordChanged(identity.id, true);
    else if (status >= 400 && status < 500 && status !== 429)
      ledger.passwordChanged(identity.id, false);
  }
  if (path === "/store/account/addresses" && method === "POST" && status === 201) {
    const identity = activeAccount(ledger);
    ledger.trackAddress(identity.id, object(body)["id"]);
  }
}
