/**
 * One action of the promo code control (apply or remove), outside React so it can be tested: the typed code is checked, the
 * write goes through the SHARED cart store (`writeExtension`, numbered with the page's other cart requests), and the control's
 * own state gets exactly one ending event for every start, whatever the answer.
 */
import type { CartOutcome } from "../../../../lib/cart-store";
import { codeErrorOf, draftProblem, type CodeAction, type CodeEvent } from "./code-control-model";

export interface CodeActionDependencies {
  /** Sends the action's request through the shared cart store. */
  write(action: CodeAction): Promise<CartOutcome>;
  /** After a `404`: whether the feature is still on (`FeatureControlProps.confirmEnabled`; the host removes the control when not). */
  confirmEnabled(): Promise<boolean>;
  dispatch(event: CodeEvent): void;
  /** Moves the focus to the code field. */
  focusField(): void;
}

export async function runCodeAction(
  action: CodeAction,
  dependencies: CodeActionDependencies,
): Promise<void> {
  const { write, confirmEnabled, dispatch, focusField } = dependencies;
  if (action.kind === "apply") {
    const problem = draftProblem(action.code);
    if (problem !== null) {
      dispatch({ type: "failed", action, error: problem });
      focusField();
      return;
    }
  }
  dispatch({ type: "started", action });
  const outcome = await write(action);
  if (outcome.status === "ok") {
    dispatch({ type: "succeeded", action, code: outcome.cart.discount?.code ?? null });
    // The Remove button is gone with the code: the field takes the focus instead of the page body.
    if (action.kind === "remove") focusField();
    return;
  }
  // Ends the busy state first, whatever follows: the control may stay mounted until the host has removed it.
  dispatch({ type: "failed", action, error: codeErrorOf(outcome.failure) });
  // A 404: no live cart, or the feature was switched off after the page rendered (the host then removes the control, so the
  // focus is not moved into it).
  if (outcome.failure.status === 404 && !(await confirmEnabled())) return;
  focusField();
}
