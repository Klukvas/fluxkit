import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { ledgerRoot, WRITE_LIMIT, type Runtime } from "./runtime.ts";

export type Identity = {
  id: string;
  tag: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone: string;
};
export type Account = Identity & {
  guestOnly?: boolean;
  state: "reserved" | "registration_pending" | "registered" | "deleting" | "deleted" | "rejected";
  wrongLoginAttempted?: boolean;
  originalPassword?: string;
  pendingPassword?: string;
  addressIds?: string[];
};
export type RecordedOrder = {
  id: string;
  number: string;
  status: "pending" | "cancelled" | "paid-retained";
} & OrderAccess;

type OrderAccess =
  | { access: "guest"; accessToken: string; identityId?: never }
  | { access: "customer"; identityId: string; accessToken?: never };

function orderAccess(token: unknown, owner: unknown): OrderAccess {
  if (typeof token === "string" && /^[A-Za-z0-9_-]{20,200}$/.test(token))
    return { access: "guest", accessToken: token };
  if (token === undefined && typeof owner === "string" && owner.length > 0)
    return { access: "customer", identityId: owner };
  throw new Error("Invalid checkout access credentials; inspect the private ledger.");
}
export type CheckoutIntent = {
  id: string;
  idempotencyKey: string;
  data: Record<string, unknown>;
  identityId?: string;
  state: "pending" | "captured" | "rejected";
};
export type PaymentRecord = {
  orderId: string;
  mode: "automatic" | "human";
  key: string;
  state: "creating" | "uncertain" | "waiting" | "processing" | "paid" | "failed" | "expired";
  paymentId?: string;
  redirectHost?: string;
  expiresAt?: string;
  statusReads: number;
  navigationAborts: number;
  unsignedSent: boolean;
  residual?:
    | "local_invalidation_job_pending_remote_confirmation"
    | "operator_review_required"
    | "paid_order_retained"
    | "partial_refund_paid_order_retained"
    | "fully_refunded_order_cancelled"
    | "invoice_terminal";
};

type Data = {
  version: 1;
  runId: string;
  baseURL: string;
  accounts: Account[];
  orders: RecordedOrder[];
  checkouts: CheckoutIntent[];
  checkoutRequests: number;
  payments?: PaymentRecord[];
};

export function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Production smoke expected an object; response details are withheld.");
  }
  return value as Record<string, unknown>;
}

export class Ledger {
  readonly path: string;
  private data: Data;

  constructor(config: Runtime, existingPath?: string, runId?: string) {
    if (runId && !/^[a-z0-9-]{5,80}$/.test(runId)) throw new Error("Invalid smoke run id.");
    const runPath = runId ? resolve(ledgerRoot, `ledger-${runId}.json`) : undefined;
    existingPath ??= runPath && existsSync(runPath) ? runPath : undefined;
    if (existingPath) {
      this.path = resolve(existingPath);
      if (
        dirname(this.path) !== ledgerRoot ||
        !/^ledger-[a-z0-9-]+\.json$/.test(this.path.split("/").at(-1) ?? "") ||
        !lstatSync(this.path).isFile()
      ) {
        throw new Error(
          "Cleanup accepts a regular ledger-<runId>.json file under test-results-prod.",
        );
      }
      const parsed = object(JSON.parse(readFileSync(this.path, "utf8")) as unknown);
      if (
        parsed["version"] !== 1 ||
        parsed["baseURL"] !== config.baseURL ||
        !Array.isArray(parsed["accounts"]) ||
        !Array.isArray(parsed["orders"]) ||
        !Array.isArray(parsed["checkouts"])
      ) {
        throw new Error("Cleanup ledger is invalid or belongs to a different origin.");
      }
      this.data = parsed as Data;
      // Earlier v1 ledgers may contain both the expected customer and the actual guest token.
      this.data.orders = this.data.orders.map((entry) => {
        const { accessToken, identityId, ...order } = entry;
        const access = orderAccess(accessToken, identityId);
        if (order.access !== undefined && order.access !== access.access)
          throw new Error("Inconsistent order access in private ledger.");
        return { ...order, ...access };
      });
      this.validate();
    } else {
      const selectedRunId = runId ?? `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
      this.path = resolve(ledgerRoot, `ledger-${selectedRunId}.json`);
      this.data = {
        version: 1,
        runId: selectedRunId,
        baseURL: config.baseURL,
        accounts: [],
        orders: [],
        checkouts: [],
        checkoutRequests: 0,
      };
      this.save();
    }
  }

  get accounts(): readonly Account[] {
    return this.data.accounts;
  }
  get orders(): readonly RecordedOrder[] {
    return this.data.orders;
  }
  get checkouts(): readonly CheckoutIntent[] {
    return this.data.checkouts;
  }

  get payments(): readonly PaymentRecord[] {
    return this.data.payments ?? [];
  }

  guestIdentity(label: string, template: string): Identity {
    return this.makeIdentity(label, template, true);
  }

  identity(label: string, template: string): Identity {
    return this.makeIdentity(label, template, false);
  }

  private makeIdentity(label: string, template: string, guestOnly: boolean): Identity {
    if (!/^[a-z][a-z0-9-]{0,20}$/.test(label) || this.accounts.length >= 12) {
      throw new Error("Production smoke identity label or identity budget refused.");
    }
    const tag = `smoke-${this.data.runId}-${label}`;
    const identity: Account = {
      id: randomUUID(),
      tag,
      email: template.replaceAll("{tag}", tag).toLowerCase(),
      password: guestOnly ? "" : `Qa!${randomBytes(24).toString("base64url")}`,
      ...(guestOnly ? { guestOnly: true } : {}),
      firstName: "QA",
      lastName: "Smoke",
      phone: "+380501234567",
      state: "reserved",
    };
    if (
      identity.email.length > 254 ||
      (identity.email.split("@")[0]?.length ?? 0) > 64 ||
      this.accounts.some((entry) => entry.email === identity.email)
    ) {
      throw new Error("Production smoke requires a unique, valid identity alias.");
    }
    this.data = { ...this.data, accounts: [...this.accounts, identity] };
    this.save();
    return identity;
  }

  accountState(id: string, state: Account["state"]): void {
    if (!this.accounts.some((account) => account.id === id))
      throw new Error("Untracked smoke identity.");
    if (
      state === "registration_pending" &&
      this.accounts.filter((account) => !["reserved"].includes(account.state)).length >= WRITE_LIMIT
    ) {
      throw new Error("Production smoke four-account registration budget refused.");
    }
    this.data = {
      ...this.data,
      accounts: this.accounts.map((entry) => (entry.id === id ? { ...entry, state } : entry)),
    };
    this.save();
  }

  wrongLogin(id: string): void {
    const account = this.accounts.find((entry) => entry.id === id);
    if (!account || account.wrongLoginAttempted)
      throw new Error("Smoke permits only one intentional incorrect login per test identity.");
    this.data = {
      ...this.data,
      accounts: this.accounts.map((entry) =>
        entry.id === id ? { ...entry, wrongLoginAttempted: true } : entry,
      ),
    };
    this.save();
  }

  beginPasswordChange(id: string, current: string, next: string): void {
    const account = this.accounts.find((entry) => entry.id === id);
    if (
      !account ||
      account.state !== "registered" ||
      account.password !== current ||
      account.pendingPassword ||
      next.length < 12
    )
      throw new Error(
        "Password transition requires the tracked current credential and no unresolved change.",
      );
    this.data = {
      ...this.data,
      accounts: this.accounts.map((entry) =>
        entry.id === id
          ? { ...entry, originalPassword: entry.originalPassword ?? current, pendingPassword: next }
          : entry,
      ),
    };
    this.save();
  }

  passwordChanged(id: string, succeeded: boolean): Identity {
    const account = this.accounts.find((entry) => entry.id === id);
    if (!account?.pendingPassword) throw new Error("No durable password transition is pending.");
    const { pendingPassword, ...prior } = account;
    const updated = { ...prior, password: succeeded ? pendingPassword : prior.password };
    this.data = {
      ...this.data,
      accounts: this.accounts.map((entry) => (entry.id === id ? updated : entry)),
    };
    this.save();
    return updated;
  }

  trackAddress(id: string, addressId: unknown): void {
    if (typeof addressId !== "string" || !/^[0-9a-f-]{36}$/i.test(addressId))
      throw new Error("Saved address succeeded without a valid cleanup id; retain private ledger.");
    this.data = {
      ...this.data,
      accounts: this.accounts.map((entry) =>
        entry.id === id
          ? { ...entry, addressIds: [...new Set([...(entry.addressIds ?? []), addressId])] }
          : entry,
      ),
    };
    this.save();
  }

  checkoutRequest(): void {
    if (!Number.isInteger(this.data.checkoutRequests) || this.data.checkoutRequests >= 10)
      throw new Error(
        "Smoke checkout discovery/placement budget exhausted (10 per run). Wait for the shared server window before another run.",
      );
    this.data = { ...this.data, checkoutRequests: this.data.checkoutRequests + 1 };
    this.save();
  }

  beginCheckout(data: Record<string, unknown>, key: string, identityId?: string): CheckoutIntent {
    if (!/^[0-9a-f-]{36}$/i.test(key) || this.checkouts.length >= WRITE_LIMIT) {
      throw new Error("Production smoke checkout key or four-order budget refused.");
    }
    if (this.checkouts.some((entry) => entry.state === "pending" || entry.idempotencyKey === key))
      throw new Error(
        "Duplicate or uncertain checkout blocked before transport; never replay placement.",
      );
    this.checkoutRequest();
    const intent: CheckoutIntent = {
      id: randomUUID(),
      idempotencyKey: key,
      data,
      state: "pending",
      ...(identityId === undefined ? {} : { identityId }),
    };
    this.data = { ...this.data, checkouts: [...this.checkouts, intent] };
    this.save();
    return intent;
  }

  checkoutState(id: string, state: CheckoutIntent["state"]): void {
    this.data = {
      ...this.data,
      checkouts: this.checkouts.map((entry) => (entry.id === id ? { ...entry, state } : entry)),
    };
    this.save();
  }

  capture(intent: CheckoutIntent, response: unknown): RecordedOrder {
    const body = object(response);
    const order = object(body["order"]);
    const number = order["number"];
    const token = body["accessToken"];
    if (typeof number !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(number))
      throw new Error(
        "Checkout succeeded but its cleanup credentials could not be captured; inspect private ledger.",
      );
    const recorded: RecordedOrder = {
      id: intent.id,
      number,
      status: "pending",
      ...orderAccess(token, intent.identityId),
    };
    this.data = {
      ...this.data,
      orders: [...this.orders, recorded],
      checkouts: this.checkouts.map((entry) =>
        entry.id === intent.id ? { ...entry, state: "captured" } : entry,
      ),
    };
    this.save();
    return recorded;
  }

  beginPayment(orderId: string, mode: PaymentRecord["mode"], key: string): PaymentRecord {
    const order = this.orders.find((entry) => entry.id === orderId);
    const intent = this.checkouts.find((entry) => entry.id === orderId);
    if (
      !order ||
      order.access !== "guest" ||
      order.status !== "pending" ||
      intent?.data["paymentMethod"] !== "monobank" ||
      this.payments.length !== 0 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)
    )
      throw new Error(
        "Payment requires one captured Monobank guest order and a fresh durable intent; never replay.",
      );
    const payment: PaymentRecord = {
      orderId,
      mode,
      key,
      state: "creating",
      statusReads: 0,
      navigationAborts: 0,
      unsignedSent: false,
    };
    this.data = { ...this.data, payments: [payment] };
    this.save();
    return payment;
  }

  updatePayment(update: Partial<Omit<PaymentRecord, "orderId" | "mode" | "key">>): void {
    const payment = this.payments[0];
    if (!payment) throw new Error("No durable payment intent exists.");
    this.data = { ...this.data, payments: [{ ...payment, ...update }] };
    this.save();
  }

  paid(id: string): void {
    if (!this.orders.some((entry) => entry.id === id)) throw new Error("Untracked paid order.");
    this.data = {
      ...this.data,
      orders: this.orders.map((entry) =>
        entry.id === id ? { ...entry, status: "paid-retained" } : entry,
      ),
    };
    this.updatePayment({ state: "paid", residual: "paid_order_retained" });
  }

  cancelled(id: string): void {
    this.data = {
      ...this.data,
      orders: this.orders.map((entry) =>
        entry.id === id ? { ...entry, status: "cancelled" } : entry,
      ),
    };
    this.save();
  }

  assertComplete(): void {
    if (
      this.orders.some((entry) => !["cancelled", "paid-retained"].includes(entry.status)) ||
      this.payments.some(
        (entry) =>
          ["creating", "uncertain"].includes(entry.state) ||
          entry.residual === "operator_review_required",
      ) ||
      this.checkouts.some((entry) => entry.state === "pending") ||
      this.accounts.some((entry) => !["reserved", "deleted", "rejected"].includes(entry.state))
    )
      throw new Error(
        "Production smoke cleanup incomplete. Keep private ledger; run cleanup.ts. Uncertain checkouts require operator investigation; never replay placement.",
      );
  }

  private save(): void {
    mkdirSync(ledgerRoot, { recursive: true, mode: 0o700 });
    if (!lstatSync(ledgerRoot).isDirectory())
      throw new Error("Smoke results must be a real private directory.");
    chmodSync(ledgerRoot, 0o700);
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    const descriptor = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(descriptor, `${JSON.stringify(this.data, null, 2)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, this.path);
    const directory = openSync(ledgerRoot, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }

  private validate(): void {
    if (
      !Number.isInteger(this.data.checkoutRequests) ||
      this.data.checkoutRequests < 0 ||
      this.data.checkoutRequests > 10
    )
      throw new Error("Invalid checkout-request budget in ledger.");
    if (
      this.accounts.length > 12 ||
      this.accounts.filter((entry) => entry.state !== "reserved").length > WRITE_LIMIT ||
      this.orders.length > WRITE_LIMIT ||
      this.checkouts.length > WRITE_LIMIT
    ) {
      throw new Error("Cleanup ledger exceeds the smoke write budget.");
    }
    for (const entry of this.accounts) {
      if (
        !/^smoke-[a-z0-9-]{5,80}-[a-z][a-z0-9-]{0,20}$/.test(entry.tag) ||
        !entry.email?.includes(entry.tag) ||
        (!entry.password && !(entry.guestOnly === true && entry.state === "reserved")) ||
        !entry.id ||
        ![
          "reserved",
          "registration_pending",
          "registered",
          "deleting",
          "deleted",
          "rejected",
        ].includes(entry.state)
      ) {
        throw new Error("Invalid smoke identity in private ledger.");
      }
    }
    if (this.payments.length > 1) throw new Error("Invalid payment budget in ledger.");
    for (const payment of this.payments) {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payment.key) ||
        (payment.paymentId !== undefined &&
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            payment.paymentId,
          )) ||
        (payment.redirectHost !== undefined &&
          !["pay.monobank.ua", "pay.mbnk.biz"].includes(payment.redirectHost)) ||
        (payment.expiresAt !== undefined && !Number.isFinite(Date.parse(payment.expiresAt))) ||
        (payment.residual !== undefined &&
          ![
            "local_invalidation_job_pending_remote_confirmation",
            "operator_review_required",
            "paid_order_retained",
            "partial_refund_paid_order_retained",
            "fully_refunded_order_cancelled",
            "invoice_terminal",
          ].includes(payment.residual))
      )
        throw new Error("Invalid private payment ownership or outcome record.");
      if (
        !this.orders.some((entry) => entry.id === payment.orderId && entry.access === "guest") ||
        !["automatic", "human"].includes(payment.mode) ||
        !["creating", "uncertain", "waiting", "processing", "paid", "failed", "expired"].includes(
          payment.state,
        ) ||
        !Number.isInteger(payment.statusReads) ||
        payment.statusReads < 0 ||
        // Historical private ledgers used an 80-read ceiling; recovery still accepts them.
        payment.statusReads > 80 ||
        !Number.isInteger(payment.navigationAborts) ||
        payment.navigationAborts < 0 ||
        typeof payment.unsignedSent !== "boolean"
      )
        throw new Error("Invalid payment record in ledger.");
    }
    for (const entry of this.orders) {
      if (
        !/^[A-Za-z0-9_-]{1,100}$/.test(entry.number) ||
        (entry.identityId === undefined &&
          !/^[A-Za-z0-9_-]{20,200}$/.test(entry.accessToken ?? "")) ||
        (entry.identityId !== undefined &&
          !this.accounts.some((account) => account.id === entry.identityId))
      ) {
        throw new Error("Invalid smoke order in private ledger.");
      }
    }
  }
}
