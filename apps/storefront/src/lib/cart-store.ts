import type { Cart, StoreClient, StoreResult } from "@fluxkit/api-client";
import { MAX_LINE_QUANTITY, MIN_LINE_QUANTITY } from "./add-to-cart";
import { publishCartChange, subscribeToCartChanges } from "./cart-events";
import { clientFailure, failureFromResult, failureFromThrown, type Failure } from "./failure";

/**
 * The cart as the browser knows it (plan, step 6): one small store per page, no state or fetching library. The header
 * badge, the cart page and the add-to-cart island all read and write through it, so a page load costs ONE `GET /store/cart`
 * (the badge used to make its own read; it now reads this state).
 *
 * Rules, each with a test:
 * - Money is the server's. There are no optimistic updates: a quantity or an amount changes only when an answer arrives.
 * - Every answer that has a cart in it (a `200`, and the `cart` inside a `409 cart_changed`) replaces the state and tells
 *   the page through `fluxkit:cart-changed` (`lib/cart-events.ts`, the event of step 5).
 * - Requests are numbered when they START. An answer replaces the state only when its number is higher than the last
 *   applied one, so a slow older answer cannot undo a newer one ("last request wins").
 * - A failed write (429, network, a refused rule) keeps the previous cart and shows a translated message.
 * - An identity refresh (`refreshIdentity`: sign-in with its merge, registration, sign-out) drops every answer of a request
 *   that started before it, even one arriving before its own read: that answer is the previous identity's cart. The
 *   previous identity's cart is not shown meanwhile: the state is loading again, and an error state when that read fails.
 */

export type CartAnnouncement = "updated" | "removed" | "cleared" | "acknowledged";

export interface CartState {
  /** `loading` until the first answer; `error` only when the first read failed and there is no cart to show. */
  status: "loading" | "ready" | "error";
  cart: Cart | null;
  /** The last failed action of the cart page, or the failed first read; `null` after the next success or a dismissal. */
  failure: Failure | null;
  /** Variant ids with a write in flight, `CART_BUSY_KEY` for a whole-cart write, `LOAD_BUSY_KEY` for a read. */
  busy: readonly string[];
  /** Accepted line removals, including while they wait for a read or a queued quantity save. */
  removing: readonly string[];
  /** What the last user action did, for the live region; a plain read sets none. */
  announcement: CartAnnouncement | null;
  /** The number of the newest request whose answer was applied. */
  appliedSeq: number;
  /**
   * The applied cart is the success answer of this page's own feature write (`writeExtension`); false after any other
   * applied answer (a read, another write, `applyCart`). The checkout uses it to tell a code the shopper changed here from
   * one changed elsewhere.
   */
  extensionWriteApplied: boolean;
}

export const CART_BUSY_KEY = "cart";
export const LOAD_BUSY_KEY = "load";
/** A feature's cart write (`writeExtension`: a promo code applied or removed) is in flight. */
export const EXTENSION_BUSY_KEY = "extension";
/** Never in `busy`: `applyCart` marks nothing as busy, it only needs a key for the reducer. */
const APPLY_KEY = "apply";

export const initialCartState: CartState = {
  status: "loading",
  cart: null,
  failure: null,
  busy: [],
  removing: [],
  announcement: null,
  appliedSeq: 0,
  extensionWriteApplied: false,
};

export type CartAction =
  | { type: "started"; key: string }
  | { type: "removalStarted" | "removalEnded"; variantId: string }
  | {
      type: "applied";
      seq: number;
      key: string;
      cart: Cart;
      announcement: CartAnnouncement | null;
      failure: Failure | null;
      /** The success answer of `writeExtension` (absent: false). */
      extensionWrite?: boolean;
    }
  | { type: "failed"; seq: number; key: string | null; failure: Failure }
  | { type: "released"; key: string }
  | { type: "dismissed" }
  /** The session changed: nothing of the previous identity's cart stays on screen (requests in flight stay busy). */
  | { type: "identityChanged" };

function withoutOne(keys: readonly string[], key: string | null): readonly string[] {
  if (key === null) return keys;
  const index = keys.indexOf(key);
  return index === -1 ? keys : [...keys.slice(0, index), ...keys.slice(index + 1)];
}

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case "started":
      return { ...state, busy: [...state.busy, action.key] };
    case "removalStarted":
      return { ...state, removing: [...state.removing, action.variantId] };
    case "removalEnded":
      return { ...state, removing: withoutOne(state.removing, action.variantId) };
    case "released":
      return { ...state, busy: withoutOne(state.busy, action.key) };
    case "identityChanged":
      return {
        ...initialCartState,
        busy: state.busy,
        removing: state.removing,
        appliedSeq: state.appliedSeq,
      };
    case "dismissed":
      return state.failure === null && state.announcement === null
        ? state
        : { ...state, failure: null, announcement: null };
    case "applied": {
      const busy = withoutOne(state.busy, action.key);
      // An older answer arriving late: its cart is outdated, drop it (the busy mark still ends).
      if (action.seq <= state.appliedSeq) return { ...state, busy };
      return {
        ...state,
        status: "ready",
        cart: action.cart,
        failure: action.failure,
        announcement: action.announcement,
        busy,
        appliedSeq: action.seq,
        extensionWriteApplied: action.extensionWrite ?? false,
      };
    }
    case "failed": {
      const busy = withoutOne(state.busy, action.key);
      if (action.seq < state.appliedSeq) return { ...state, busy };
      return {
        ...state,
        status: state.cart === null ? "error" : state.status,
        failure: action.failure,
        announcement: null,
        busy,
      };
    }
  }
}

/**
 * `previousIdentity`: the answer of a request that started before an identity refresh, dropped (never shown): its cart is
 * the previous identity's, so a caller must not announce it.
 */
export type CartOutcome =
  { status: "ok"; cart: Cart; previousIdentity?: true } | { status: "failed"; failure: Failure };

type CartApplication = Extract<CartAction, { type: "applied" }>;

type CartClient = Pick<
  StoreClient,
  | "getCart"
  | "addCartItem"
  | "setCartItemQuantity"
  | "removeCartItem"
  | "clearCart"
  | "acknowledgeCart"
>;

/** What a feature's cart request must send: the page's locale (as a query) and no cache. */
export interface CartWriteCall {
  locale: string;
  fetchOptions: { cache: "no-store" };
}

export interface CartStoreOptions {
  client: CartClient;
  /** The page's locale, so the texts in the cart answer (titles, option names) match the page. */
  locale: string;
  /** Where cart-changed events go; the browser's `window` unless a test passes its own. */
  events?: EventTarget;
}

export interface CartStore {
  getState(): CartState;
  /** Changes at the start of an identity refresh, including while its read is still pending. */
  getIdentityVersion(): number;
  /** Changes on ordinary writes to this variant and resets when all pending removals are invalidated. */
  getUndoVersion(variantId: string): number;
  beginRemoval(variantId: string): boolean;
  endRemoval(variantId: string): void;
  restoreRemovedLine(
    variantId: string,
    quantity: number,
    canRestore: () => boolean,
  ): Promise<CartOutcome | undefined>;
  subscribe(listener: () => void): () => void;
  /** Reads the cart once (idempotent) and starts following cart-changed events from other publishers. */
  start(): void;
  /** Stops following events. A request in flight still finishes and applies. */
  stop(): void;
  refresh(): Promise<CartOutcome>;
  /**
   * The session changed (sign-in, which merges the guest cart, registration, sign-out): reads the cart of the new identity.
   * Every request that started before it belongs to the previous identity: its answer is dropped (released, never shown or
   * published), whichever answer arrives first. A feature write dropped this way is followed by a read (`writeExtension`).
   * The previous identity's cart leaves the screen at once (the state is loading; an error state when the read fails).
   */
  refreshIdentity(): Promise<CartOutcome>;
  /** Failure of the call is returned, not kept in the shared state: the product page shows it itself. */
  add(variantId: string, quantity: number): Promise<CartOutcome>;
  /**
   * `reportFailure: false` keeps a failure out of the shared state: the cart page's line shows it next to its quantity
   * (autosave, 2026-11-02). A cart in a `409` answer is applied either way.
   */
  setQuantity(
    variantId: string,
    quantity: number,
    options?: { reportFailure?: boolean },
  ): Promise<CartOutcome>;
  remove(variantId: string): Promise<CartOutcome>;
  /** `DELETE /store/cart`, then a read: the empty cart (with its currency) is the server's, never built here. */
  clear(): Promise<CartOutcome>;
  acknowledge(): Promise<CartOutcome>;
  /**
   * A cart write of an enabled feature's own route (`PUT`/`DELETE /store/cart/coupon`, discounts plan 4.1 and 11): numbered
   * with every other request of the store and applied by the same rules (only the newest answer shows; a `409` with a cart
   * replaces it), so a slow quantity answer cannot undo a code and the reverse. A failure is returned to the caller (the
   * control shows it next to its field), never kept in the shared state; nothing is announced (the control announces).
   * `busy` holds `EXTENSION_BUSY_KEY` while it runs. An answer dropped because a newer one was applied is followed by a read,
   * so the shown cart ends up as the server's (the newer answer may have been priced before this write committed). The same
   * holds the other way round: a write that started before this one and answers after this one's answer was applied is
   * dropped, then the cart is read again (this answer may have been priced before that write committed).
   */
  writeExtension(
    request: (call: CartWriteCall) => Promise<StoreResult<Cart>>,
  ): Promise<CartOutcome>;
  /**
   * A cart the API sent in another answer (the `cart` of a checkout's `409 cart_changed`): it replaces the state like the
   * answer of a new request (so an older read still in flight cannot undo it) and is published.
   */
  applyCart(cart: Cart): void;
  dismissFailure(): void;
}

const NO_STORE = { cache: "no-store" } as const;

function validQuantity(quantity: number): boolean {
  return (
    Number.isInteger(quantity) && quantity >= MIN_LINE_QUANTITY && quantity <= MAX_LINE_QUANTITY
  );
}

export function nextCartChange(store: CartStore): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(() => {
      unsubscribe();
      resolve();
    });
  });
}

type UnappliedQuantity = { quantity: number; confirmedAt: number };
type LineChange = { variantId: string; nextQuantity: (previous: number) => number };

function matchesExpectedQuantities(
  cart: Cart,
  baseline: Cart,
  localChanges: ReadonlyMap<string, UnappliedQuantity>,
  lineChange?: LineChange,
): boolean {
  const expected = new Map(baseline.lines.map((line) => [line.variantId, line.quantity]));
  if (lineChange !== undefined) {
    const { variantId, nextQuantity } = lineChange;
    const next = nextQuantity(expected.get(variantId) ?? 0);
    if (next === 0) expected.delete(variantId);
    else expected.set(variantId, next);
  }
  for (const { variantId, quantity } of cart.lines) {
    if (expected.get(variantId) !== quantity && localChanges.get(variantId)?.quantity !== quantity)
      return false;
    expected.delete(variantId);
  }
  return [...expected.keys()].every((variantId) => localChanges.get(variantId)?.quantity === 0);
}

export function createCartStore(options: CartStoreOptions): CartStore {
  const { client, locale, events } = options;
  const call = { locale, fetchOptions: NO_STORE };
  let state = initialCartState;
  let lastSeq = 0;
  /** Requests numbered below it belong to the previous identity (`refreshIdentity`). */
  let identitySeq = 0;
  let latestWriteSeq = 0;
  /** The number of the newest applied `writeExtension` answer. */
  let appliedExtensionSeq = 0;
  let started = false;
  let stopListening: (() => void) | null = null;
  let publishing = false;
  const listeners = new Set<() => void>();
  const variantWrites = new Map<string, number>();
  const unappliedQuantities = new Map<string, UnappliedQuantity>();
  const hasPendingWrite = () => state.busy.some((key) => key !== LOAD_BUSY_KEY);

  function dispatch(action: CartAction): void {
    const next = cartReducer(state, action);
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function publish(cart: Cart): void {
    // Our own event must not come back as "another publisher changed the cart".
    publishing = true;
    try {
      publishCartChange({ itemCount: cart.itemCount }, events);
    } finally {
      publishing = false;
    }
  }

  function applyAnswer(action: CartApplication, read: boolean, lineChange?: LineChange): boolean {
    if (action.seq <= state.appliedSeq) {
      dispatch({ type: "released", key: action.key });
      return false;
    }
    // Check reads and writes before publishing: a write explains only the expected change to its own line.
    // Out-of-order overlapping removals can show a removed line again and lose both Undos rather than risk a restore.
    if (hasUnexpectedQuantities(action.cart, lineChange)) {
      variantWrites.clear();
      unappliedQuantities.clear();
    } else if (read) {
      // A read already in flight when the write was confirmed may still show the old quantities.
      for (const [variantId, change] of unappliedQuantities) {
        if (action.seq > change.confirmedAt) unappliedQuantities.delete(variantId);
      }
    }
    dispatch(action);
    if (state.appliedSeq !== action.seq) return false;
    if (action.key === EXTENSION_BUSY_KEY) appliedExtensionSeq = action.seq;
    publish(action.cart);
    return true;
  }

  function hasUnexpectedQuantities(cart: Cart, lineChange?: LineChange): boolean {
    return (
      state.cart !== null &&
      !matchesExpectedQuantities(cart, state.cart, unappliedQuantities, lineChange)
    );
  }

  /**
   * One numbered request. `reportFailure` false keeps a failure out of the shared state (the caller shows it). The answer is
   * applied only when its number beats the applied one; only an applied answer is published.
   */
  async function run(
    key: string,
    announcement: CartAnnouncement | null,
    request: () => Promise<StoreResult<Cart>>,
    reportFailure: boolean,
    options?: {
      undo?: boolean;
      acceptCart?: () => boolean;
      nextQuantity?: LineChange["nextQuantity"];
    },
  ): Promise<CartOutcome> {
    const seq = (lastSeq += 1);
    const write = key !== LOAD_BUSY_KEY;
    const startedDuringWrite = !write && hasPendingWrite();
    if (write) {
      latestWriteSeq = seq;
      if (!options?.undo && key !== CART_BUSY_KEY && key !== EXTENSION_BUSY_KEY) {
        variantWrites.set(key, seq);
      }
    }
    dispatch({ type: "started", key });
    let result: StoreResult<Cart>;
    try {
      result = await request();
    } catch (error) {
      let failure: Failure;
      try {
        failure = failureFromThrown(error);
      } catch (unexpected) {
        dispatch({ type: "released", key });
        throw unexpected;
      }
      if (reportFailure && !ofPreviousIdentity(seq))
        dispatch({ type: "failed", seq, key, failure });
      else dispatch({ type: "released", key });
      return { status: "failed", failure };
    }
    if (result.ok || result.problem.cart !== undefined) {
      const cart = result.ok ? result.data : (result.problem.cart as Cart);
      const failure = result.ok ? null : failureFromResult(result);
      const outcome: CartOutcome = result.ok
        ? { status: "ok", cart }
        : { status: "failed", failure: failure as Failure };
      if (ofPreviousIdentity(seq)) {
        dispatch({ type: "released", key });
        return outcome.status === "ok" ? { ...outcome, previousIdentity: true } : outcome;
      }
      if (seq > state.appliedSeq && options?.acceptCart?.() === false) {
        dispatch({ type: "released", key });
        return outcome;
      }
      if (
        !write &&
        seq > state.appliedSeq &&
        (startedDuringWrite || latestWriteSeq > seq) &&
        variantWrites.size > 0 &&
        hasUnexpectedQuantities(cart)
      ) {
        // A read overlapping a write can see either side of that write. Consult a fresh snapshot once it settles.
        try {
          while (hasPendingWrite() && seq > state.appliedSeq && !ofPreviousIdentity(seq)) {
            await nextCartChange(store);
          }
          if (ofPreviousIdentity(seq))
            return outcome.status === "ok" ? { ...outcome, previousIdentity: true } : outcome;
          if (seq > state.appliedSeq)
            return run(key, announcement, request, reportFailure, options);
          return outcome;
        } finally {
          dispatch({ type: "released", key });
        }
      }
      if (write && result.ok && key !== EXTENSION_BUSY_KEY && key !== CART_BUSY_KEY) {
        if (seq <= state.appliedSeq) {
          // A dropped write can explain a change to its own line on the reconciliation read, not to other lines.
          unappliedQuantities.set(key, {
            quantity: cart.lines.find((line) => line.variantId === key)?.quantity ?? 0,
            confirmedAt: lastSeq,
          });
        } else {
          unappliedQuantities.delete(key);
        }
      }
      const applied = applyAnswer(
        {
          type: "applied",
          seq,
          key,
          cart,
          announcement: result.ok ? announcement : null,
          // A 409 with a fresh cart is both: the cart replaces the state and the reason is still shown.
          failure: reportFailure ? failure : null,
          extensionWrite: key === EXTENSION_BUSY_KEY && result.ok,
        },
        !write || announcement === "cleared",
        result.ok && options?.nextQuantity !== undefined
          ? { variantId: key, nextQuantity: options.nextQuantity }
          : undefined,
      );
      if (!applied && ((write && result.ok) || supersededByExtensionWrite(key, seq))) {
        // A newer response may have been produced before this write committed.
        void store.refresh();
      }
      return outcome;
    }
    const failure = failureFromResult(result);
    if (reportFailure && !ofPreviousIdentity(seq)) dispatch({ type: "failed", seq, key, failure });
    else dispatch({ type: "released", key });
    return { status: "failed", failure };
  }

  function ofPreviousIdentity(seq: number): boolean {
    return seq < identitySeq;
  }

  /**
   * A dropped answer of a write (not a read: a read changed nothing) that started before an applied feature write: that
   * write's answer may have been priced before this one committed, so the shown cart may lack it. A feature write's own
   * dropped answer is handled by `writeExtension`.
   */
  function supersededByExtensionWrite(key: string, seq: number): boolean {
    return key !== LOAD_BUSY_KEY && key !== EXTENSION_BUSY_KEY && seq < appliedExtensionSeq;
  }

  function refuse(failure: Failure, reportFailure: boolean): CartOutcome {
    if (reportFailure) dispatch({ type: "failed", seq: (lastSeq += 1), key: null, failure });
    return { status: "failed", failure };
  }

  const invalidQuantity = () => clientFailure("errors.field.invalid_quantity");
  const readCart = (reportFailure: boolean, acceptCart?: () => boolean) =>
    run(LOAD_BUSY_KEY, null, () => client.getCart(call), reportFailure, { acceptCart });

  function addLine(variantId: string, quantity: number, undo = false): Promise<CartOutcome> {
    if (!validQuantity(quantity)) return Promise.resolve(refuse(invalidQuantity(), false));
    return run(
      variantId,
      "updated",
      () => client.addCartItem({ variantId, quantity }, call),
      false,
      {
        undo,
        nextQuantity: (previous) => previous + quantity,
      },
    );
  }

  const store: CartStore = {
    getState: () => state,
    getIdentityVersion: () => identitySeq,
    getUndoVersion: (variantId) => variantWrites.get(variantId) ?? 0,
    beginRemoval(variantId) {
      if (state.removing.includes(variantId)) return false;
      dispatch({ type: "removalStarted", variantId });
      return true;
    },
    endRemoval: (variantId) => dispatch({ type: "removalEnded", variantId }),
    async restoreRemovedLine(variantId, quantity, canRestore) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        while (canRestore() && (state.busy.length > 0 || state.removing.length > 0)) {
          await nextCartChange(store);
        }
        if (!canRestore()) return undefined;
        const writeSeq = latestWriteSeq;
        const interrupted = () => latestWriteSeq !== writeSeq || state.removing.length > 0;
        const readSeq = lastSeq + 1;
        const fresh = await readCart(false, () => canRestore() && !interrupted());
        if (!canRestore()) return undefined;
        if (interrupted() || state.appliedSeq > readSeq || state.busy.includes(LOAD_BUSY_KEY))
          continue;
        if (fresh.status === "failed") return fresh;
        // The additive POST cannot check the quantities atomically with the restore.
        if (
          state.appliedSeq !== readSeq ||
          fresh.cart.lines.some((line) => line.variantId === variantId)
        )
          return undefined;
        return addLine(variantId, quantity, true);
      }
      return undefined;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (stopListening === null) {
        stopListening = subscribeToCartChanges((change) => {
          if (publishing) return;
          if (state.cart?.itemCount !== change.itemCount) void store.refresh();
        }, events);
      }
      if (!started) {
        started = true;
        void store.refresh();
      }
    },
    stop() {
      stopListening?.();
      stopListening = null;
    },
    refresh: () => readCart(true),
    refreshIdentity() {
      identitySeq = ++lastSeq;
      variantWrites.clear();
      unappliedQuantities.clear();
      dispatch({ type: "identityChanged" });
      return store.refresh();
    },
    add: addLine,
    setQuantity(variantId, quantity, options) {
      const report = options?.reportFailure ?? true;
      if (!validQuantity(quantity)) return Promise.resolve(refuse(invalidQuantity(), report));
      return run(
        variantId,
        "updated",
        () => client.setCartItemQuantity(variantId, { quantity }, call),
        report,
        { nextQuantity: () => quantity },
      );
    },
    remove: (variantId) =>
      run(variantId, "removed", () => client.removeCartItem(variantId, call), true, {
        nextQuantity: () => 0,
      }),
    clear() {
      variantWrites.clear();
      unappliedQuantities.clear();
      return run(
        CART_BUSY_KEY,
        "cleared",
        async () => {
          const cleared = await client.clearCart({ fetchOptions: NO_STORE });
          return cleared.ok ? client.getCart(call) : cleared;
        },
        true,
      );
    },
    acknowledge: () => run(CART_BUSY_KEY, "acknowledged", () => client.acknowledgeCart(call), true),
    async writeExtension(request) {
      const outcome = await run(
        EXTENSION_BUSY_KEY,
        null,
        () => request({ locale, fetchOptions: NO_STORE }),
        false,
      );
      if (outcome.status === "ok" && outcome.previousIdentity) void store.refresh();
      return outcome;
    },
    applyCart(cart) {
      const seq = (lastSeq += 1);
      applyAnswer(
        { type: "applied", seq, key: APPLY_KEY, cart, announcement: null, failure: null },
        true,
      );
    },
    dismissFailure: () => dispatch({ type: "dismissed" }),
  };
  return store;
}
