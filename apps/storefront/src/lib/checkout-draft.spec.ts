import { describe, expect, it } from "vitest";
import { initialAccountState, type SessionState } from "./account-store";
import {
  CHECKOUT_DRAFT_KEY,
  CHECKOUT_DRAFT_TTL_MS,
  clearCheckoutDraft,
  clearDraftWhenSessionEnds,
  loadCheckoutDraft,
  saveCheckoutDraft,
  sessionDraftStorage,
  type DraftStorage,
} from "./checkout-draft";
import { prefillFromCustomer } from "./checkout-form";
import { checkPhone, phoneFieldNumber } from "./phone";
import { customer } from "./test-fixtures";

function memoryStorage(): DraftStorage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
    removeItem: (key) => void entries.delete(key),
  };
}

const blocked: DraftStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

const draft = {
  values: { email: "a@example.com", phone: "(50) 123-45-67", "shippingAddress.city": "Kyiv" },
  methodCode: "courier",
};

describe("checkout draft (review SQ-05: the language switch must not wipe the form)", () => {
  it("restores what was saved in this tab", () => {
    const storage = memoryStorage();
    saveCheckoutDraft(storage, draft, 1_000);
    expect(loadCheckoutDraft(storage, 2_000, "UA")).toEqual(draft);
  });

  it.each([
    ["050 123 4567", "(50) 123-45-67"],
    ["+380 50 123 4567", "(50) 123-45-67"],
    ["(50) 123-45-67", "(50) 123-45-67"],
    ["+48 512 345 678", "+48 512 345 678"],
    ["+44 7700 900123", "+44 7700 900123"],
    ["050 12", "(50) 12"],
    ["", ""],
  ])("restores the legacy phone %s into the shared mask", (phone, expected) => {
    const storage = memoryStorage();
    const legacy = { ...draft, values: { ...draft.values, phone } };
    saveCheckoutDraft(storage, legacy, 1_000);
    expect(loadCheckoutDraft(storage, 2_000, "UA")).toEqual({
      ...legacy,
      values: { ...legacy.values, phone: expected },
    });
    expect(legacy.values.phone).toBe(phone);
  });

  it.each(["050 123 4567 89", "+380 50123456789"])(
    "restores the overlong legacy phone %s without dropping digits or making it valid",
    (phone) => {
      const storage = memoryStorage();
      saveCheckoutDraft(storage, { ...draft, values: { ...draft.values, phone } }, 1_000);
      const restored = loadCheckoutDraft(storage, 2_000, "UA")?.values["phone"];
      expect(restored).toBe(phone);
      expect(checkPhone(phoneFieldNumber(restored ?? "", "UA"), "UA").ok).toBe(false);
    },
  );

  it("keeps every digit of an invalid account phone through prefill, save and restore", () => {
    const storedPhone = "+38050123456789";
    const values = prefillFromCustomer({ phone: "" }, customer({ phone: storedPhone }), "UA");
    expect(values["phone"]).toBe("+380 50123456789");
    const storage = memoryStorage();
    saveCheckoutDraft(storage, { ...draft, values }, 1_000);
    const restored = loadCheckoutDraft(storage, 2_000, "UA")?.values["phone"];
    expect(restored).toBe(values["phone"]);
    expect(phoneFieldNumber(restored ?? "", "UA").replace(/\D/g, "")).toBe(
      storedPhone.replace(/\D/g, ""),
    );
    expect(checkPhone(phoneFieldNumber(restored ?? "", "UA"), "UA").ok).toBe(false);
  });

  it("forgets a draft older than one hour and removes it", () => {
    const storage = memoryStorage();
    saveCheckoutDraft(storage, draft, 0);
    expect(loadCheckoutDraft(storage, CHECKOUT_DRAFT_TTL_MS, "UA")).toEqual(draft);
    expect(loadCheckoutDraft(storage, CHECKOUT_DRAFT_TTL_MS + 1, "UA")).toBeNull();
    expect(storage.entries.has(CHECKOUT_DRAFT_KEY)).toBe(false);
  });

  it("is removed by clear (order placed, sign-out)", () => {
    const storage = memoryStorage();
    saveCheckoutDraft(storage, draft, 0);
    clearCheckoutDraft(storage);
    expect(loadCheckoutDraft(storage, 1, "UA")).toBeNull();
  });

  it("drops a tampered or unreadable entry instead of filling the form with it", () => {
    const storage = memoryStorage();
    storage.setItem(CHECKOUT_DRAFT_KEY, "{not json");
    expect(loadCheckoutDraft(storage, 0, "UA")).toBeNull();
    expect(storage.entries.size).toBe(0);
    storage.setItem(
      CHECKOUT_DRAFT_KEY,
      JSON.stringify({ owner: null, savedAt: 0, values: { email: 5 }, methodCode: "x" }),
    );
    expect(loadCheckoutDraft(storage, 0, "UA")).toEqual({ values: {}, methodCode: "x" });
    storage.setItem(
      CHECKOUT_DRAFT_KEY,
      JSON.stringify({
        owner: null,
        savedAt: 0,
        values: { "bad name": "x", email: "y".repeat(1001) },
        methodCode: "",
      }),
    );
    expect(loadCheckoutDraft(storage, 0, "UA")).toEqual({ values: {}, methodCode: "" });
    storage.setItem(
      CHECKOUT_DRAFT_KEY,
      JSON.stringify({ owner: null, savedAt: 10, values: {}, methodCode: "" }),
    );
    expect(loadCheckoutDraft(storage, 0, "UA")).toBeNull();
  });

  // PR 213 review m2: every way a session ends (sign-out, expiry or a 401 anywhere, account deletion) clears the draft.
  it("clears the draft whenever a signed-in session ends, and not for a guest", () => {
    let session: SessionState = { status: "loading" };
    const listeners = new Set<() => void>();
    const account = {
      getState: () => ({ ...initialAccountState, session }),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const set = (next: SessionState) => {
      session = next;
      for (const listener of [...listeners]) listener();
    };
    let cleared = 0;
    const stop = clearDraftWhenSessionEnds(account, () => (cleared += 1));
    const signedIn = { status: "signedIn", customer: customer() } as const;
    const guest = { status: "guest" } as const;
    set(guest);
    expect(cleared).toBe(0);
    set(signedIn);
    set(signedIn);
    expect(cleared).toBe(0);
    set({ status: "error" });
    expect(cleared).toBe(0);
    set({ status: "signedIn", customer: customer({ id: "another" }) });
    expect(cleared).toBe(1);
    set(guest);
    expect(cleared).toBe(2);
    set(guest);
    expect(cleared).toBe(2);
    stop();
    set(signedIn);
    set(guest);
    expect(cleared).toBe(2);
  });

  it("does not restore signed-in data without the matching owner, including legacy unmarked drafts", () => {
    const storage = memoryStorage();
    saveCheckoutDraft(storage, draft, 1_000, "account-a");
    expect(loadCheckoutDraft(storage, 2_000, "UA", "account-a")).toEqual(draft);
    expect(loadCheckoutDraft(storage, 2_000, "UA")).toBeNull();
    expect(storage.getItem(CHECKOUT_DRAFT_KEY)).toBeNull();
    storage.setItem(CHECKOUT_DRAFT_KEY, JSON.stringify({ ...draft, savedAt: 1_000 }));
    expect(loadCheckoutDraft(storage, 2_000, "UA", "account-a")).toBeNull();
    saveCheckoutDraft(storage, draft, 1_000);
    expect(loadCheckoutDraft(storage, 2_000, "UA", "account-a")).toEqual(draft);
  });

  // PR 213 review m3: the checkout restores the draft first, then the account prefill fills only what is still empty.
  it("keeps the restored draft over the account's values (the prefill fills empty fields only)", () => {
    const storage = memoryStorage();
    saveCheckoutDraft(
      storage,
      { values: { email: "typed@example.com", phone: "" }, methodCode: "" },
      0,
    );
    const restored = { email: "", phone: "", ...loadCheckoutDraft(storage, 1, "UA")?.values };
    const prefilled = prefillFromCustomer(
      restored,
      {
        id: "c1",
        email: "account@example.com",
        firstName: "Olena",
        lastName: "Shevchenko",
        phone: "+380501234567",
        emailVerified: true,
        createdAt: "2026-10-01T10:00:00.000Z",
      },
      "UA",
    );
    expect(prefilled["email"]).toBe("typed@example.com");
    expect(prefilled["firstName"]).toBe("Olena");
    expect(prefilled["phone"]).not.toBe("");
  });

  it("works without storage and when every access throws (blocked site data)", () => {
    expect(
      sessionDraftStorage(() => {
        throw new Error("SecurityError");
      }),
    ).toBeNull();
    saveCheckoutDraft(null, draft, 0);
    expect(loadCheckoutDraft(null, 0, "UA")).toBeNull();
    saveCheckoutDraft(blocked, draft, 0);
    expect(loadCheckoutDraft(blocked, 0, "UA")).toBeNull();
    expect(() => clearCheckoutDraft(blocked)).not.toThrow();
  });
});
