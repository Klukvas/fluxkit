/** What runs on the coupon page whose end rebuilds the edit form from a new revision. */
export interface EditorActivity {
  /** The page reads the coupon again (after an action, a save or a lost answer). */
  refreshing: boolean;
  /** An activation or deactivation is being sent; the coupon is read again when it ends. */
  statusAction: boolean;
  /** A save is being sent; the coupon is read again when it is saved or its answer is lost. */
  saving: boolean;
}

/**
 * The edit form is read-only, its save locked, from the moment one of these starts until the page has the new revision:
 * the form is keyed by the revision, so typing meanwhile would be dropped when it is rebuilt (review m2). A refused save
 * reads nothing again and unfreezes the form with the input kept.
 */
export function couponFormFrozen(activity: EditorActivity): boolean {
  return activity.refreshing || activity.statusAction || activity.saving;
}
