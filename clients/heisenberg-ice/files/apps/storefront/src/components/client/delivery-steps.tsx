import { Container, textStyles } from "@fluxkit/ui";
import type { CustomSectionProps } from "../../lib/custom-sections";

const STEPS = ["order", "deliver", "business"] as const;

/** A slim full-width delivery strip directly below the hero, without numbered panels. */
export function DeliverySteps({ id, headingId, t }: CustomSectionProps) {
  return (
    <section
      data-home-section="custom"
      data-home-section-id={id}
      aria-labelledby={headingId}
      className="border-b border-border bg-background py-8 text-foreground"
    >
      <Container>
        <div className="grid gap-5 lg:grid-cols-4">
          <h2 id={headingId} className={textStyles.sectionTitle}>
            {t("custom.deliverySteps.title")}
          </h2>
          <ul className="grid gap-5 sm:grid-cols-3 lg:col-span-3">
            {STEPS.map((step) => (
              <li key={step} className="flex flex-col gap-1">
                {/* Ink, not green: green means "act" in this shop, and these titles are not links (colour review C10). */}
                <strong className="text-foreground">
                  {t(`custom.deliverySteps.${step}.title`)}
                </strong>
                <p className="text-sm text-muted-foreground">
                  {t(`custom.deliverySteps.${step}.text`)}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </Container>
    </section>
  );
}
