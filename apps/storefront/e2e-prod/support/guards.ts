import { Ledger, object, type Identity } from "./ledger.ts";

export function approvedIdentity(ledger: Ledger, value: unknown): Identity {
  const data = object(value);
  const identity = ledger.accounts.find((entry) => entry.email === data["email"]);
  if (!identity) throw new Error("Smoke write refused: email is not a tracked run alias.");
  return identity;
}

export function approveContact(data: Record<string, unknown>, identity: Identity): void {
  for (const key of ["firstName", "lastName", "phone"] as const) {
    if (data[key] !== undefined && data[key] !== identity[key]) {
      throw new Error(
        "Smoke contact write refused: only QA / Smoke and the synthetic phone are allowed.",
      );
    }
  }
}

export function approveAccountWrite(
  ledger: Ledger,
  path: string,
  value: unknown,
): Identity | undefined {
  if (
    ["/store/account/register", "/store/account/login", "/store/account/password-reset"].includes(
      path,
    )
  ) {
    const identity = approvedIdentity(ledger, value);
    const data = object(value);
    if (ledger.accounts.find((entry) => entry.id === identity.id)?.guestOnly) {
      if (path !== "/store/account/password-reset")
        throw new Error("Guest-only aliases cannot register or log in.");
      if (
        Object.keys(data).some((key) => !["email", "locale"].includes(key)) ||
        (data["locale"] !== undefined && !["uk", "en"].includes(String(data["locale"])))
      )
        throw new Error("Guest reset requests accept only the tracked QA email and locale.");
    }
    if (path !== "/store/account/password-reset" && data["password"] !== identity.password) {
      if (path === "/store/account/login" && data["password"] === `${identity.password}-wrong`)
        ledger.wrongLogin(identity.id);
      else
        throw new Error(
          "Smoke credential write refused: password is not the tracked run credential.",
        );
    }
    approveContact(data, identity);
    if (path === "/store/account/register") {
      const account = ledger.accounts.find((entry) => entry.id === identity.id);
      if (account?.state !== "reserved")
        throw new Error("Smoke registration may be attempted only once per identity.");
      ledger.accountState(identity.id, "registration_pending");
    }
    return identity;
  }
  return undefined;
}

export function approvedWriteRoute(method: string, path: string, allowCheckout: boolean): boolean {
  if (method === "POST")
    return (
      path === "/store/cart/items" ||
      path === "/store/cart/acknowledge" ||
      /^\/store\/account\/(?:register|login|logout|delete|password-reset|change-password|addresses)$/.test(
        path,
      ) ||
      path === "/store/checkout/payment-methods" ||
      (allowCheckout && path === "/store/checkout") ||
      /^\/store\/orders\/(?:lookup|cancel)$/.test(path) ||
      /^\/store\/account\/orders\/[^/]+\/cancel$/.test(path)
    );
  if (method === "PATCH")
    return (
      path === "/store/account/me" ||
      /^\/store\/(?:cart\/items|account\/addresses)\/[^/]+$/.test(path)
    );
  if (method === "DELETE")
    return (
      path === "/store/cart" || /^\/store\/(?:cart\/items|account\/addresses)\/[^/]+$/.test(path)
    );
  return false;
}

export function approveOrderWrite(ledger: Ledger, path: string, value: unknown): void {
  if (/^\/store\/orders\/(?:lookup|cancel)$/.test(path)) {
    const data = object(value);
    if (
      Object.keys(data).some((key) => !["number", "accessToken", "locale"].includes(key)) ||
      !ledger.orders.some(
        (entry) =>
          entry.access === "guest" &&
          entry.number === data["number"] &&
          entry.accessToken === data["accessToken"],
      )
    )
      throw new Error("Guest order access must use a captured run order.");
  }
  const customer = /^\/store\/account\/orders\/([^/]+)\/cancel$/.exec(path);
  if (
    customer &&
    !ledger.orders.some((entry) => entry.access === "customer" && entry.number === customer[1])
  )
    throw new Error("Customer cancellation requires a captured run order.");
  if (path === "/store/account/delete") {
    const data = object(value);
    if (
      data["confirm"] !== true ||
      Object.keys(data).some((key) => !["password", "confirm"].includes(key)) ||
      !ledger.accounts.some(
        (entry) =>
          ["registered", "deleting"].includes(entry.state) &&
          !entry.pendingPassword &&
          entry.password === data["password"],
      )
    )
      throw new Error("Erasure requires the captured synthetic account credential.");
  }
}

export function approveCheckoutAddress(data: Record<string, unknown>, identity: Identity): void {
  if (data["saveAddress"] === true)
    throw new Error("Placement must not create an untracked saved address.");
  for (const key of ["shippingAddress", "billingAddress"]) {
    if (data[key] === undefined || data[key] === null) continue;
    const address = object(data[key]);
    if (
      Object.keys(address).some(
        (key) => !["countryCode", "city", "line1", "line2", "region", "postalCode"].includes(key),
      ) ||
      address["countryCode"] !== "UA" ||
      !["Київ", "QA Smoke"].includes(String(address["city"])) ||
      ![
        "QA Smoke, 1",
        ...[1, 2, 3].map((number) => `QA Smoke ${identity.tag} ${String(number)}`),
      ].includes(String(address["line1"])) ||
      ["line2", "region", "postalCode"].some(
        (key) => address[key] !== undefined && address[key] !== "",
      )
    )
      throw new Error("Order address must use the approved synthetic QA placeholder.");
  }
}
