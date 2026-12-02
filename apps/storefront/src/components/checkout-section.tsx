import { Button, textStyles, type Translator } from "@fluxkit/ui";
import type { ReactNode } from "react";
import type { CheckoutSectionState } from "../lib/checkout-sections";
import { ChevronDownIcon } from "./icons";
import { focusRing } from "./styles";

export const checkoutSectionHeaderId = (id: CheckoutSectionState["id"]) =>
  `checkout-section-${id}-header`;

/** A controlled accordion panel. Closed content stays mounted so pickers retain their state. */
export function CheckoutSection({
  section,
  number,
  continueTo,
  open,
  pending,
  t,
  onOpen,
  onContinue,
  children,
}: {
  section: CheckoutSectionState;
  number: number;
  continueTo: "delivery" | "payment";
  open: boolean;
  pending: boolean;
  t: Translator;
  onOpen: () => void;
  onContinue: () => void;
  children: ReactNode;
}) {
  const { id, status, attention, reachable } = section;
  const headerId = checkoutSectionHeaderId(id);
  const contentId = `checkout-section-${id}-content`;
  const summaryId = `checkout-section-${id}-summary`;
  const lockedId = `checkout-section-${id}-locked`;
  const loadingId = `checkout-section-${id}-loading`;
  const titleKey =
    id === "contact"
      ? "checkout.contact.title"
      : id === "delivery"
        ? "checkout.shipping.title"
        : "checkout.payment.title";
  const loadingKey = id === "delivery" ? "checkout.shipping.loading" : "payment.method.loading";
  const summary =
    status === "complete"
      ? t(section.summary.key, section.summary.values)
      : status === "loading"
        ? t(loadingKey)
        : t(attention ? "checkout.section.attention" : "checkout.section.notFilled");
  return (
    <section className="rounded-control border border-border p-4">
      <h2 className={textStyles.sectionTitle}>
        <button
          type="button"
          id={headerId}
          aria-expanded={open}
          aria-controls={contentId}
          aria-disabled={pending || open || !reachable || undefined}
          disabled={pending}
          aria-describedby={!reachable ? lockedId : !open ? summaryId : undefined}
          onClick={onOpen}
          className={`flex min-h-11 w-full items-center gap-3 rounded-control border-b border-border bg-muted px-3 py-2 text-start ${reachable ? "text-foreground" : "text-muted-foreground"} ${focusRing}`}
        >
          <span
            aria-hidden="true"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-sm"
          >
            {!open && reachable && section.complete ? (
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="m5 12 4 4 10-10" />
              </svg>
            ) : (
              number
            )}
          </span>
          <span className="sr-only">{t("checkout.section.number", { number })} </span>
          <span className="flex-1">{t(titleKey)}</span>
          {!open && reachable ? (
            <span className="text-sm font-normal">{t("checkout.section.edit")}</span>
          ) : null}
          <ChevronDownIcon
            className={`shrink-0 motion-safe:transition-transform ${open ? "rotate-180" : ""}`}
          />
        </button>
      </h2>
      {!open && reachable ? (
        <p
          id={summaryId}
          className={`mt-2 text-sm ${status === "incomplete" && attention ? "text-warning" : "text-muted-foreground"}`}
        >
          {summary}
        </p>
      ) : null}
      {!reachable ? (
        <p id={lockedId} className="sr-only">
          {t("checkout.section.locked")}
        </p>
      ) : null}
      <div
        id={contentId}
        role="region"
        aria-labelledby={headerId}
        aria-busy={status === "loading"}
        hidden={!open}
      >
        <div className="mt-4 flex flex-col gap-4">
          {children}
          {id !== "payment" ? (
            <>
              {status === "loading" ? (
                <p id={loadingId} className="text-sm text-muted-foreground">
                  {t(loadingKey)}
                </p>
              ) : null}
              <Button
                type="button"
                className="min-h-11 w-full"
                onClick={onContinue}
                disabled={pending || status === "loading"}
                aria-disabled={pending || status === "loading" || undefined}
                aria-describedby={status === "loading" ? loadingId : undefined}
              >
                {t(`checkout.section.continue.${continueTo}`)}
              </Button>
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
