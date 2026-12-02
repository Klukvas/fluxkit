import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  initialSection,
  incompleteSectionsThrough,
  nextSection,
  sectionOfFailure,
  sectionOfPath,
  type CheckoutSectionId,
  type CheckoutSectionState,
} from "../lib/checkout-sections";
import type { Failure } from "../lib/failure";
import { checkoutSectionHeaderId } from "./checkout-section";

/** Section navigation never changes values, validation rules or store state. */
export function useCheckoutSections({
  sections,
  failure,
  dismissedFailure,
  fieldOrder,
  ready,
  pending,
  setFailure,
}: {
  sections: readonly CheckoutSectionState[];
  failure: Failure | null;
  dismissedFailure?: Failure | null;
  fieldOrder: readonly string[];
  ready: boolean;
  pending: boolean;
  setFailure: (failure: Failure | null) => void;
}) {
  const [navigation, setNavigation] = useState<{
    open: CheckoutSectionId;
    failure: Failure | null;
  }>({ open: "contact", failure: null });
  const [settled, setSettled] = useState(false);
  const initialized = useRef(false);
  const focusNext = useRef<CheckoutSectionId | null>(null);
  const failureSection =
    failure !== navigation.failure && failure !== dismissedFailure
      ? sectionOfFailure(failure, fieldOrder)
      : null;
  const open =
    failureSection !== null && sections.some((entry) => entry.id === failureSection)
      ? failureSection
      : sections.length === 0 || sections.some((entry) => entry.id === navigation.open)
        ? navigation.open
        : "contact";
  // Derive the new failure's panel above, before useForm's focus effect; retain it after acknowledging the failure.
  useEffect(() => {
    if (failure !== navigation.failure) {
      // A queued acknowledgement must not overwrite a newer Continue or header choice.
      setNavigation((current) => (current === navigation ? { open, failure } : current));
    }
  }, [failure, navigation, open]);
  useEffect(() => {
    if (!ready || initialized.current) return;
    initialized.current = true;
    setNavigation({ open: initialSection(sections), failure });
    setSettled(true);
  }, [ready, sections, failure]);
  useEffect(() => {
    if (focusNext.current !== open) return;
    focusNext.current = null;
    const header = document.getElementById(checkoutSectionHeaderId(open));
    header?.focus();
    header?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [open]);
  function interact(): void {
    initialized.current = true;
    setSettled(true);
  }
  function navigate(id: CheckoutSectionId): void {
    interact();
    const section = sections.find((entry) => entry.id === id);
    if (pending || id === open || !section?.reachable) return;
    setNavigation({ open: id, failure });
  }
  function continueSection(): void {
    interact();
    if (pending) return;
    const current = sections.find((entry) => entry.id === open);
    if (current === undefined || current.status === "loading") return;
    const incomplete = incompleteSectionsThrough(sections, open);
    if (incomplete !== null) {
      if (incomplete.failure !== null) setFailure(incomplete.failure);
      setNavigation({ open: incomplete.open, failure: incomplete.failure ?? failure });
      return;
    }
    const next = nextSection(sections, open);
    focusNext.current = next;
    setFailure(null);
    setNavigation({ open: next, failure: null });
  }
  function navigateError(path: string): void {
    interact();
    const target = sectionOfPath(path);
    if (pending || target === null || !sections.some((entry) => entry.id === target)) return;
    // The fragment's default focus must see a visible target even though this click is batched by React.
    flushSync(() => setNavigation({ open: target, failure }));
  }
  function navigateIncomplete(): void {
    interact();
    if (pending) return;
    const incomplete = incompleteSectionsThrough(sections, "payment");
    if (incomplete?.failure != null) setFailure(incomplete.failure);
    setNavigation({
      open: incomplete?.open ?? "payment",
      failure: incomplete?.failure ?? failure,
    });
  }
  return { open, settled, interact, navigate, continueSection, navigateError, navigateIncomplete };
}
