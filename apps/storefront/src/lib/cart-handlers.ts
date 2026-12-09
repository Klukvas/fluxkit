import type { Translator } from "@fluxkit/ui";
import { effectiveLineLimit } from "./add-to-cart";
import { isLineBusy, lineName } from "./cart-model";
import { EXTENSION_BUSY_KEY, LOAD_BUSY_KEY, nextCartChange, type CartStore } from "./cart-store";
import { failureText } from "./failure";
import type { AutosaveRegistry, SaveOutcome } from "./quantity-autosave";

export type CartUndoNotice =
  | {
      tone: "neutral";
      variantId: string;
      name: string;
      isValid(): boolean;
      restore(): Promise<boolean>;
    }
  | { tone: "danger"; message: string };

/**
 * The page and drawer share the same actions, but report Undo on the surface that started the removal.
 */
export function cartPageHandlers(
  store: CartStore,
  t: Translator,
  onNotice: (notice: CartUndoNotice) => void,
  registry: Pick<AutosaveRegistry, "settleLine">,
) {
  async function removeLine(variantId: string): Promise<boolean> {
    const identity = store.getIdentityVersion();
    // Otherwise disposal can PATCH a removed line, and Undo would have captured a stale quantity.
    const pendingQuantity = registry.settleLine(variantId);
    if (pendingQuantity !== undefined) await pendingQuantity;
    let state = store.getState();
    while (
      store.getIdentityVersion() === identity &&
      (isLineBusy(state, variantId) ||
        state.busy.includes(EXTENSION_BUSY_KEY) ||
        state.busy.includes(LOAD_BUSY_KEY))
    ) {
      await nextCartChange(store);
      state = store.getState();
    }
    if (store.getIdentityVersion() !== identity) return false;
    const line = state.cart?.lines.find((item) => item.variantId === variantId);
    if (line === undefined) return false;
    const request = store.remove(variantId);
    const version = store.getUndoVersion(variantId);
    const isValid = () =>
      store.getIdentityVersion() === identity && store.getUndoVersion(variantId) === version;
    const removal = await request;
    if (removal.status !== "ok" || removal.previousIdentity) return false;
    if (!isValid()) return true;

    let consumed = false;
    onNotice({
      tone: "neutral",
      variantId,
      name: lineName(line),
      isValid,
      async restore() {
        // Claim this removal before the first await, even if another render still has its action.
        if (consumed) return false;
        consumed = true;
        // The add the restore sends is refused above the line's limit (ADR 0072): an over-limit line comes back at its
        // limit, where it says "At most N per order" (review Q13).
        const quantity = Math.min(line.quantity, effectiveLineLimit(line.maxOrderQuantity));
        const restored = await store.restoreRemovedLine(variantId, quantity, isValid);
        if (restored === undefined || store.getIdentityVersion() !== identity) return false;
        if (restored.status === "failed") {
          onNotice({ tone: "danger", message: failureText(t, restored.failure) });
          return false;
        }
        return !restored.previousIdentity;
      },
    });
    return true;
  }

  return {
    onRetry: (): void => {
      void store.refresh();
    },
    /**
     * The line shows a failure itself (next to its quantity), so it is not reported in the page's alert as well; a `final`
     * save (sent after the shopper left the page, review M1 of PR 211) has no line any more, so its failure is reported.
     */
    onSetQuantity: async (
      variantId: string,
      quantity: number,
      final = false,
    ): Promise<SaveOutcome> => {
      const outcome = await store.setQuantity(variantId, quantity, { reportFailure: final });
      return outcome.status === "ok" ? { status: "ok" } : outcome;
    },
    onRemove: async (variantId: string): Promise<boolean> => {
      if (!store.beginRemoval(variantId)) return false;
      try {
        return await removeLine(variantId);
      } finally {
        store.endRemoval(variantId);
      }
    },
    onAcknowledge: (): void => {
      void store.acknowledge();
    },
    onDismissFailure: (): void => {
      store.dismissFailure();
    },
  };
}
