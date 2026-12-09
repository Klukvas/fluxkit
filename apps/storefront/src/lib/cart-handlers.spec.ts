import { createTranslator } from "@fluxkit/ui";
import { describe, expect, it, vi } from "vitest";
import { messagesByLocale } from "../messages";
import { cartPageHandlers, type CartUndoNotice } from "./cart-handlers";
import { createCartStore } from "./cart-store";
import { createAutosaveRegistry, createQuantityAutosave } from "./quantity-autosave";
import { json, problem, settle, stagedClient } from "./test-fetch";
import { cartLine, cartOf } from "./test-fixtures";

const originalCart = cartOf([cartLine("v1", { quantity: 2 })]);
const emptyCart = cartOf([]);
const t = createTranslator(messagesByLocale.en, "en");

function setup() {
  const { client, calls } = stagedClient();
  const store = createCartStore({ client, locale: "en", events: new EventTarget() });
  store.applyCart(originalCart);
  const registry = createAutosaveRegistry();
  const notify = vi.fn<(notice: CartUndoNotice) => void>();
  const handlers = cartPageHandlers(store, t, notify, registry);

  async function remove(result = emptyCart) {
    const request = handlers.onRemove("v1");
    calls.at(-1)?.answer(json(result));
    await request;
    const notice = notify.mock.lastCall?.[0];
    if (notice?.tone !== "neutral") throw new Error("Expected an undo notice");
    return notice;
  }

  return { calls, handlers, notify, registry, remove, store };
}

describe("cartPageHandlers", () => {
  it("retries a read and acknowledges through their own store actions", async () => {
    const { calls, handlers, store } = setup();
    handlers.onRetry();
    calls[0]?.answer(json(originalCart));
    await settle();
    handlers.onAcknowledge();
    calls[1]?.answer(json(originalCart));
    await settle();

    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      "GET /store/cart?locale=en",
      "POST /store/cart/acknowledge?locale=en",
    ]);
    expect(store.getState().announcement).toBe("acknowledged");
  });

  it("keeps an on-page quantity failure with the line but reports a final save in the shared cart", async () => {
    const { calls, handlers, store } = setup();
    const inline = handlers.onSetQuantity("v1", 4);
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { quantity: 4 } });
    calls[0]?.answer(problem(429, "too_many_requests"));
    expect(await inline).toMatchObject({ status: "failed" });
    expect(store.getState().failure).toBeNull();

    const final = handlers.onSetQuantity("v1", 5, true);
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { quantity: 5 } });
    calls[1]?.answer(problem(429, "too_many_requests"));
    expect(await final).toMatchObject({ status: "failed" });
    expect(store.getState().failure).toMatchObject({ messageKey: "errors.too_many_requests" });
    handlers.onDismissFailure();
    expect(store.getState().failure).toBeNull();
  });

  it("offers Undo only after a successful removal and leaves the existing announcement in place", async () => {
    const { calls, handlers, notify, store } = setup();
    const request = handlers.onRemove("v1");
    expect(calls[0]).toMatchObject({ method: "DELETE", url: "/store/cart/items/v1?locale=en" });
    expect(notify).not.toHaveBeenCalled();
    calls[0]?.answer(json(emptyCart));
    await request;
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      tone: "neutral",
      variantId: "v1",
      name: originalCart.lines[0]?.title,
      isValid: expect.any(Function),
      restore: expect.any(Function),
    });
    expect(store.getState().announcement).toBe("removed");
  });

  it("does not offer Undo for a failed removal", async () => {
    const { calls, handlers, notify } = setup();
    const request = handlers.onRemove("v1");
    calls[0]?.answer(problem(429, "too_many_requests"));
    await request;
    expect(notify).not.toHaveBeenCalled();
  });

  it("offers and restores Undo when another line's PATCH finishes before the DELETE", async () => {
    const { calls, handlers, notify, store } = setup();
    const remaining = cartLine("v2");
    const saved = cartOf([{ ...remaining, quantity: 3 }]);
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const quantity = handlers.onSetQuantity("v2", 3);
    const removal = handlers.onRemove("v1");
    expect(calls.map(({ method }) => method)).toEqual(["PATCH", "DELETE"]);
    calls[0]?.answer(json(cartOf([...originalCart.lines, ...saved.lines])));
    await quantity;
    calls[1]?.answer(json(saved));
    await expect(removal).resolves.toBe(true);
    const notice = notify.mock.lastCall?.[0];
    if (notice?.tone !== "neutral") throw new Error("Expected an undo notice for v1");

    const restoring = notice.restore();
    expect(calls[2]?.method).toBe("GET");
    calls[2]?.answer(json(saved));
    await settle();
    expect(calls[3]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[3]?.answer(json(cartOf([...saved.lines, ...originalCart.lines])));
    await expect(restoring).resolves.toBe(true);
  });

  it("restores both removals in reverse order", async () => {
    const { calls, handlers, notify, remove, store } = setup();
    const remaining = cartLine("v2");
    const withoutA = cartOf([remaining]);
    const both = cartOf([...originalCart.lines, remaining]);
    store.applyCart(both);
    const first = await remove(withoutA);
    const removal = handlers.onRemove("v2");
    calls[1]?.answer(json(emptyCart));
    await removal;
    const second = notify.mock.lastCall?.[0];
    if (second?.tone !== "neutral") throw new Error("Expected an undo notice for v2");

    const restoreB = second.restore();
    expect(calls[2]?.method).toBe("GET");
    calls[2]?.answer(json(emptyCart));
    await settle();
    expect(calls[3]).toMatchObject({ method: "POST", body: { variantId: "v2", quantity: 1 } });
    calls[3]?.answer(json(withoutA));
    await expect(restoreB).resolves.toBe(true);
    const restoreA = first.restore();
    expect(calls[4]?.method).toBe("GET");
    calls[4]?.answer(json(withoutA));
    await settle();
    expect(calls[5]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[5]?.answer(json(both));
    await expect(restoreA).resolves.toBe(true);
  });

  it.each([200, 429])(
    "rechecks Undo after a different line starts removing during its guard GET (DELETE %s)",
    async (status) => {
      const { calls, handlers, remove, store } = setup();
      const remaining = cartLine("v2");
      const withoutA = cartOf([remaining]);
      store.applyCart(cartOf([...originalCart.lines, remaining]));
      const notice = await remove(withoutA);
      const restoring = notice.restore();
      expect(calls[1]?.method).toBe("GET");
      const removal = handlers.onRemove("v2");
      expect(calls).toHaveLength(2);
      calls[1]?.answer(json(withoutA));
      await settle();
      expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "DELETE"]);
      const afterRemoval = status === 200 ? emptyCart : withoutA;
      calls[2]?.answer(status === 200 ? json(afterRemoval) : problem(429, "too_many_requests"));
      await expect(removal).resolves.toBe(status === 200);
      await settle();
      expect(calls[3]?.method).toBe("GET");
      calls[3]?.answer(json(afterRemoval));
      await settle();
      expect(calls[4]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
      calls[4]?.answer(json(cartOf([...afterRemoval.lines, ...originalCart.lines])));
      await expect(restoring).resolves.toBe(true);
    },
  );

  it("marks the line as removing from acceptance through DELETE, even while a read blocks it", async () => {
    const { calls, handlers, store } = setup();
    const reading = store.refresh();
    const removal = handlers.onRemove("v1");
    expect(store.getState().removing).toEqual(["v1"]);
    expect(calls.map(({ method }) => method)).toEqual(["GET"]);
    calls[0]?.answer(json(originalCart));
    await reading;
    await settle();
    expect(calls.map(({ method }) => method)).toEqual(["GET", "DELETE"]);
    expect(store.getState().removing).toEqual(["v1"]);
    calls[1]?.answer(json(emptyCart));
    await removal;
    expect(store.getState().removing).toEqual([]);
  });

  it("settles a pending quantity for the removed line and restores the newly saved quantity", async () => {
    const { calls, handlers, notify, registry, store } = setup();
    const autosave = createQuantityAutosave({
      save: (quantity, final) => handlers.onSetQuantity("v1", quantity, final),
      serverQuantity: () => store.getState().cart?.lines[0]?.quantity ?? 2,
    });
    const savedCart = cartOf([cartLine("v1", { quantity: 3 })]);
    registry.register("v1", autosave);
    autosave.change(3);

    const removal = handlers.onRemove("v1");
    expect(calls.map(({ method }) => method)).toEqual(["PATCH"]);
    expect(calls[0]?.body).toEqual({ quantity: 3 });
    calls[0]?.answer(json(savedCart));
    await settle();
    expect(calls.map(({ method }) => method)).toEqual(["PATCH", "DELETE"]);
    calls[1]?.answer(json(emptyCart));
    await removal;
    autosave.dispose();
    const notice = notify.mock.lastCall?.[0];
    if (notice?.tone !== "neutral") throw new Error("Expected an undo notice");

    const undo = notice.restore();
    expect(calls[2]?.method).toBe("GET");
    calls[2]?.answer(json(emptyCart));
    await settle();
    expect(calls[3]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 3 } });
    calls[3]?.answer(json(savedCart));
    await expect(undo).resolves.toBe(true);
  });

  it("removes once after a draft PATCH and a still-pending price acknowledgement", async () => {
    const { calls, handlers, notify, registry, store } = setup();
    const autosave = createQuantityAutosave({
      save: handlers.onSetQuantity.bind(null, "v1"),
      serverQuantity: () => store.getState().cart?.lines[0]?.quantity ?? 2,
    });
    registry.register("v1", autosave);
    autosave.change(3);

    const removal = handlers.onRemove("v1");
    const acknowledging = store.acknowledge();
    const savedCart = cartOf([cartLine("v1", { quantity: 3 })]);
    calls[0]?.answer(json(savedCart));
    await settle();
    expect(calls.map(({ method }) => method)).toEqual(["PATCH", "POST"]);
    expect(notify).not.toHaveBeenCalled();

    calls[1]?.answer(json(savedCart));
    await acknowledging;
    await settle();
    expect(calls.map(({ method }) => method)).toEqual(["PATCH", "POST", "DELETE"]);
    calls[2]?.answer(json(emptyCart));
    await removal;
    expect(notify).toHaveBeenCalledTimes(1);
    expect(store.getState().cart?.lines).toEqual([]);
    autosave.dispose();
  });

  it("restores the same variant and quantity once after a fresh read confirms absence", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const first = restore();
    await expect(restore()).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    expect(calls[1]).toMatchObject({ url: "/store/cart?locale=en", init: { cache: "no-store" } });
    calls[1]?.answer(json(emptyCart));
    await settle();
    expect(calls[2]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    await expect(restore()).resolves.toBe(false);
    calls[2]?.answer(json(originalCart));
    await expect(first).resolves.toBe(true);
    expect(store.getState().cart?.lines).toEqual(originalCart.lines);
    await expect(restore()).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "POST"]);
  });

  it("restores an over-limit line at its order limit, the most the add accepts (review Q13)", async () => {
    const { calls, remove, store } = setup();
    store.applyCart(cartOf([cartLine("v1", { quantity: 5, maxOrderQuantity: 2 })]));
    const { restore } = await remove();
    const restored = restore();
    calls[1]?.answer(json(emptyCart));
    await settle();
    expect(calls[2]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[2]?.answer(json(cartOf([cartLine("v1", { quantity: 2, maxOrderQuantity: 2 })])));
    await expect(restored).resolves.toBe(true);
  });

  it("restores a line under its limit with its own quantity", async () => {
    const { calls, remove, store } = setup();
    store.applyCart(cartOf([cartLine("v1", { quantity: 2, maxOrderQuantity: 3 })]));
    const { restore } = await remove();
    void restore();
    calls[1]?.answer(json(emptyCart));
    await settle();
    expect(calls[2]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
  });

  it("does not add to a variant the shopper has already re-added", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const readded = cartOf([cartLine("v1", { quantity: 1 })]);
    const add = store.add("v1", 1);
    calls[1]?.answer(json(readded));
    await add;

    await expect(restore()).resolves.toBe(false);
    expect(calls).toHaveLength(2);
    expect(store.getState().cart?.lines).toEqual(readded.lines);
  });

  it("does not send an extra add while a re-add of that variant is still in flight", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const add = store.add("v1", 1);
    const undo = restore();

    expect(calls).toHaveLength(2);
    calls[1]?.answer(json(cartOf([cartLine("v1")])));
    await add;
    await expect(undo).resolves.toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("does not double-add when B's newer autosave answers before the manual re-add of A", async () => {
    const { calls, handlers, remove, store } = setup();
    const b = cartLine("v2");
    const savedB = { ...b, quantity: 2 };
    const withA = cartOf([savedB, cartLine("v1", { quantity: 1 })]);
    store.applyCart(cartOf([...originalCart.lines, b]));
    const { restore } = await remove(cartOf([b]));
    const add = store.add("v1", 1);
    const undo = restore();
    const autosave = handlers.onSetQuantity("v2", 2);

    calls[2]?.answer(json(cartOf([savedB])));
    await autosave;
    calls[1]?.answer(json(withA));
    await add;
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "POST", "PATCH", "GET"]);
    calls[3]?.answer(json(withA));
    await settle();
    await expect(undo).resolves.toBe(false);
    expect(store.getState().cart?.lines).toEqual(withA.lines);
  });

  it("waits behind a conflicting cart write and then restores the missing variant", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const acknowledging = store.acknowledge();
    const undo = restore();

    expect(calls).toHaveLength(2);
    calls[1]?.answer(json(emptyCart));
    await acknowledging;
    expect(calls[2]?.method).toBe("GET");
    calls[2]?.answer(json(emptyCart));
    await settle();
    expect(calls[3]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[3]?.answer(json(originalCart));
    await expect(undo).resolves.toBe(true);
  });

  it("never restores into a different cart identity, even after its read completes", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const refresh = store.refreshIdentity();
    calls[1]?.answer(json(emptyCart));
    await refresh;

    await expect(restore()).resolves.toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("does not restore a variant that has already returned on the server", async () => {
    const { calls, notify, remove, store } = setup();
    const { restore } = await remove();
    const undo = restore();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    const readded = cartOf([cartLine("v1", { quantity: 1 })]);
    calls[1]?.answer(json(readded));

    await expect(undo).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    expect(store.getState().cart?.lines).toEqual(readded.lines);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["different variants", cartOf([cartLine("v3")])],
    ["different quantities", cartOf([cartLine("v2", { quantity: 3 })])],
  ])("does not restore into a fresh cart with %s", async (_difference, freshCart) => {
    const { calls, notify, remove, store } = setup();
    const remaining = cartLine("v2", { quantity: 2 });
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const notice = await remove(cartOf([remaining]));
    const restoring = notice.restore();
    calls[1]?.answer(json(freshCart));
    await settle();

    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    await expect(restoring).resolves.toBe(false);
    expect(store.getState().cart?.lines).toEqual(freshCart.lines);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each(["guard", "page refresh"])(
    "invalidates both removals before the %s publishes a foreign cart",
    async (source) => {
      const { calls, handlers, notify, remove, store } = setup();
      const secondLine = cartLine("v2");
      const remaining = source === "guard" ? [] : [cartLine("v4")];
      const afterRemovals = cartOf(remaining);
      store.applyCart(cartOf([...originalCart.lines, secondLine, ...remaining]));
      const first = await remove(cartOf([secondLine, ...remaining]));
      const removing = handlers.onRemove("v2");
      calls[1]?.answer(json(afterRemovals));
      await expect(removing).resolves.toBe(true);
      const second = notify.mock.lastCall?.[0];
      if (second?.tone !== "neutral") throw new Error("Expected an undo notice for v2");
      expect(store.getState().cart?.lines).toEqual(afterRemovals.lines);
      expect([first.isValid(), second.isValid()]).toEqual([true, true]);

      const foreignCart = cartOf([cartLine("v3")]);
      const validityWhenShown = vi.fn();
      let shown = store.getState().cart;
      const unsubscribe = store.subscribe(() => {
        const cart = store.getState().cart;
        if (cart !== shown && cart?.lines[0]?.variantId === "v3") {
          validityWhenShown(first.isValid(), second.isValid());
        }
        shown = cart;
      });
      const undoSecond = second.restore();
      const undoFirst = first.restore();
      expect(calls.map(({ method }) => method)).toEqual(["DELETE", "DELETE", "GET"]);
      if (source === "page refresh") {
        // CartPage refreshes the same store when View cart navigates from the drawer.
        const pageRefresh = store.refresh();
        expect(calls[3]?.method).toBe("GET");
        calls[3]?.answer(json(foreignCart));
        await pageRefresh;
      }
      calls[2]?.answer(json(foreignCart));
      await expect(undoSecond).resolves.toBe(false);
      // If the queued guard still runs, the other tab's cart is unchanged on that read too.
      const queuedRead = calls[source === "guard" ? 3 : 4];
      queuedRead?.answer(json(foreignCart));
      await settle();
      unsubscribe();

      expect(calls.filter(({ method }) => method === "POST")).toHaveLength(0);
      await expect(undoFirst).resolves.toBe(false);
      expect(validityWhenShown).toHaveBeenCalledExactlyOnceWith(false, false);
      expect(store.getState().cart?.lines).toEqual(foreignCart.lines);
    },
  );

  it("retries Undo when a page refresh publishes the unchanged cart before its guard", async () => {
    const { calls, remove, store } = setup();
    const remaining = cartLine("v2");
    const withoutA = cartOf([remaining]);
    const both = cartOf([...originalCart.lines, remaining]);
    store.applyCart(both);
    const notice = await remove(withoutA);
    const restoring = notice.restore();
    const pageRefresh = store.refresh();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "GET"]);
    calls[2]?.answer(json(withoutA));
    await pageRefresh;
    calls[1]?.answer(json(withoutA));
    await settle();

    expect(calls[3]?.method).toBe("GET");
    calls[3]?.answer(json(withoutA));
    await settle();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "GET", "GET", "POST"]);
    expect(calls[4]?.body).toEqual({ variantId: "v1", quantity: 2 });
    calls[4]?.answer(json(both));
    await expect(restoring).resolves.toBe(true);
  });

  it("skips Undo silently when a second page refresh also supersedes its retry", async () => {
    const { calls, notify, remove, store } = setup();
    const notice = await remove();
    const restoring = notice.restore();
    for (const guardIndex of [1, 3]) {
      expect(calls[guardIndex]?.method).toBe("GET");
      const pageRefresh = store.refresh();
      calls[guardIndex + 1]?.answer(json(emptyCart));
      await pageRefresh;
      calls[guardIndex]?.answer(json(emptyCart));
      await settle();
    }

    await expect(restoring).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "GET", "GET", "GET"]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("restores after a matching read regardless of the order of the remaining lines", async () => {
    const { calls, remove, store } = setup();
    const remaining = [cartLine("v2", { quantity: 2 }), cartLine("v3")];
    store.applyCart(cartOf([...originalCart.lines, ...remaining]));
    const notice = await remove(cartOf(remaining));
    const restoring = notice.restore();
    calls[1]?.answer(json(cartOf(remaining.toReversed())));
    await settle();

    expect(calls[2]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[2]?.answer(json(cartOf([...remaining, ...originalCart.lines])));
    await expect(restoring).resolves.toBe(true);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "POST"]);
  });

  it.each([false, true])(
    "uses the latest cart after a local DELETE but rejects changes on the guard read (%s)",
    async (foreignChange) => {
      const { calls, handlers, remove, store } = setup();
      const remaining = cartLine("v2");
      store.applyCart(cartOf([...originalCart.lines, remaining]));
      const notice = await remove(cartOf([remaining]));
      const removal = handlers.onRemove("v2");
      calls[1]?.answer(json(emptyCart));
      await removal;
      expect(notice.isValid()).toBe(true);

      const restoring = notice.restore();
      calls[2]?.answer(json(foreignChange ? cartOf([cartLine("v3")]) : emptyCart));
      await settle();
      expect(calls.map(({ method }) => method)).toEqual(
        foreignChange ? ["DELETE", "DELETE", "GET"] : ["DELETE", "DELETE", "GET", "POST"],
      );
      if (!foreignChange) calls[3]?.answer(json(originalCart));
      await expect(restoring).resolves.toBe(!foreignChange);
    },
  );

  it("keeps earlier Undo after a successful local quantity change on another line", async () => {
    const { calls, handlers, remove, store } = setup();
    const remaining = cartLine("v2");
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const notice = await remove(cartOf([remaining]));
    const quantity = handlers.onSetQuantity("v2", 3);
    const saved = cartOf([{ ...remaining, quantity: 3 }]);
    calls[1]?.answer(json(saved));
    await quantity;
    expect(notice.isValid()).toBe(true);
    const restoring = notice.restore();
    expect(calls[2]?.method).toBe("GET");
    calls[2]?.answer(json(saved));
    await settle();
    expect(calls[3]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[3]?.answer(json(cartOf([...saved.lines, ...originalCart.lines])));
    await expect(restoring).resolves.toBe(true);
  });

  it("does not restore a guest removal when a PATCH reveals a cart merged in another tab", async () => {
    const { calls, handlers, remove, store } = setup();
    const remaining = cartLine("v2");
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const notice = await remove(cartOf([remaining]));
    expect(notice.isValid()).toBe(true);

    const merged = cartOf([{ ...remaining, quantity: 2 }, cartLine("v3")]);
    const validityWhenShown = vi.fn();
    const unsubscribe = store.subscribe(() => {
      if (store.getState().cart?.lines.some(({ variantId }) => variantId === "v3")) {
        validityWhenShown(notice.isValid());
      }
    });
    const quantity = handlers.onSetQuantity("v2", 2);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "PATCH"]);
    calls[1]?.answer(json(merged));
    await expect(quantity).resolves.toEqual({ status: "ok" });
    unsubscribe();
    expect(store.getState().cart).toEqual(merged);

    const restoring = notice.restore();
    // If Undo still checks, the server now matches the displayed cart, so the GET cannot catch the merge.
    calls[2]?.answer(json(merged));
    await settle();
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(0);
    await expect(restoring).resolves.toBe(false);
    expect(validityWhenShown).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("rechecks a page refresh that sees a local quantity write before its response", async () => {
    const { calls, handlers, remove, store } = setup();
    const remaining = cartLine("v2");
    const withoutA = cartOf([remaining]);
    const saved = cartOf([{ ...remaining, quantity: 3 }]);
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const notice = await remove(withoutA);
    const quantity = handlers.onSetQuantity("v2", 3);
    const pageRefresh = store.refresh();
    calls[2]?.answer(json(saved));
    await settle();
    expect(store.getState().cart).toEqual(withoutA);
    expect(notice.isValid()).toBe(true);

    calls[1]?.answer(json(saved));
    await quantity;
    expect(calls[3]?.method).toBe("GET");
    calls[3]?.answer(json(saved));
    await pageRefresh;
    expect(notice.isValid()).toBe(true);
    const restoring = notice.restore();
    calls[4]?.answer(json(saved));
    await settle();
    expect(calls[5]).toMatchObject({ method: "POST", body: { variantId: "v1", quantity: 2 } });
    calls[5]?.answer(json(cartOf([...saved.lines, ...originalCart.lines])));
    await expect(restoring).resolves.toBe(true);
  });

  it.each([
    ["confirms the variant is absent", emptyCart, true],
    ["shows the variant has returned", originalCart, false],
  ])(
    "handles an overlapping DELETE when reconciliation %s",
    async (_case, settledCart, shouldRestore) => {
      const { calls, handlers, notify, store } = setup();
      const remaining = cartLine("v2");
      store.applyCart(cartOf([...originalCart.lines, remaining]));
      const first = handlers.onRemove("v2");
      const second = handlers.onRemove("v1");
      calls[1]?.answer(json(cartOf([remaining])));
      await second;
      const notice = notify.mock.lastCall?.[0];
      if (notice?.tone !== "neutral") throw new Error("Expected an undo notice for v1");

      calls[0]?.answer(json(originalCart));
      await first;
      calls[2]?.answer(json(settledCart));
      await settle();
      const restoring = notice.restore();
      if (shouldRestore) calls[3]?.answer(json(settledCart));
      await settle();

      expect(calls.map(({ method }) => method)).toEqual(
        shouldRestore ? ["DELETE", "DELETE", "GET", "GET", "POST"] : ["DELETE", "DELETE", "GET"],
      );
      if (shouldRestore) calls[4]?.answer(json(originalCart));
      await expect(restoring).resolves.toBe(shouldRestore);
    },
  );

  it("does not POST when overlapping removals' responses arrive out of snapshot order", async () => {
    const { calls, handlers, notify, store } = setup();
    const remaining = cartLine("v2");
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const first = handlers.onRemove("v1");
    const second = handlers.onRemove("v2");
    const afterFirst = cartOf([remaining]);
    calls[0]?.answer(json(afterFirst));
    await expect(first).resolves.toBe(true);
    const notice = notify.mock.lastCall?.[0];
    if (notice?.tone !== "neutral") throw new Error("Expected an undo notice for v1");

    // This older snapshot shows v1 again after the first response hid it.
    calls[1]?.answer(json(originalCart));
    await expect(second).resolves.toBe(true);
    expect(store.getState().cart).toEqual(originalCart);
    expect(notice.isValid()).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);
    await expect(notice.restore()).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "DELETE"]);
  });

  it("does not POST when the newer DELETE answers first and already includes both removals", async () => {
    const { calls, handlers, notify, store } = setup();
    const remaining = cartLine("v2");
    store.applyCart(cartOf([...originalCart.lines, remaining]));
    const first = handlers.onRemove("v1");
    const second = handlers.onRemove("v2");

    calls[1]?.answer(json(emptyCart));
    await expect(second).resolves.toBe(true);
    calls[0]?.answer(json(cartOf([remaining])));
    await expect(first).resolves.toBe(true);
    calls[2]?.answer(json(emptyCart));
    await settle();

    expect(notify).not.toHaveBeenCalled();
    expect(store.getState().cart).toEqual(emptyCart);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "DELETE", "GET"]);
  });

  it("does not POST when identity changes during the guard read", async () => {
    const { calls, notify, remove, store } = setup();
    const notice = await remove();
    const undo = notice.restore();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    const identity = store.refreshIdentity();
    calls[1]?.answer(json(emptyCart));
    expect(notice.isValid()).toBe(false);

    await expect(undo).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "GET"]);
    calls[2]?.answer(json(emptyCart));
    await identity;
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("does not restore when a newer write to the variant starts during the guard read", async () => {
    const { calls, notify, remove, store } = setup();
    const { restore } = await remove();
    const undo = restore();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    const add = store.add("v1", 1);
    calls[1]?.answer(json(emptyCart));

    await expect(undo).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "POST"]);
    expect(calls[2]?.body).toEqual({ variantId: "v1", quantity: 1 });
    calls[2]?.answer(json(cartOf([cartLine("v1", { quantity: 1 })])));
    await add;
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("shows a translated danger toast when the guard read fails", async () => {
    const { calls, notify, remove, store } = setup();
    const { restore } = await remove();
    const undo = restore();
    calls[1]?.answer(problem(429, "too_many_requests"));

    await expect(undo).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    expect(store.getState().failure).toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith({
      tone: "danger",
      message: t("errors.too_many_requests"),
    });
  });

  it("does not restore when a local clear starts during the guard read", async () => {
    const { calls, remove, store } = setup();
    const { restore } = await remove();
    const undo = restore();
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET"]);
    const clear = store.clear();
    calls[1]?.answer(json(emptyCart));

    await expect(undo).resolves.toBe(false);
    expect(calls.map(({ method }) => method)).toEqual(["DELETE", "GET", "DELETE"]);
    calls[2]?.answer(new Response(null, { status: 204 }));
    await settle();
    calls[3]?.answer(json(emptyCart));
    await clear;
  });

  it("shows a translated danger toast when restoring fails", async () => {
    const { calls, notify, remove, store } = setup();
    const { restore } = await remove();
    const attempt = restore();
    expect(calls[1]?.method).toBe("GET");
    calls[1]?.answer(json(emptyCart));
    await settle();
    calls[2]?.answer(problem(429, "too_many_requests", {}, { "Retry-After": "5" }));
    await expect(attempt).resolves.toBe(false);
    expect(notify).toHaveBeenLastCalledWith({
      tone: "danger",
      message: `${t("errors.too_many_requests")} ${t.plural("errors.retryAfter", 5)}`,
    });
    expect(store.getState().failure).toBeNull();
    expect(store.getState().cart?.lines).toEqual([]);
    await expect(restore()).resolves.toBe(false);
    expect(calls).toHaveLength(3);
  });
});
