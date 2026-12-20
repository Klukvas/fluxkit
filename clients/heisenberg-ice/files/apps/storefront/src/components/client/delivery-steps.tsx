import { Container, textStyles } from "@fluxkit/ui";
import type { CustomSectionProps } from "../../lib/custom-sections";

const STEPS = ["order", "deliver", "business"] as const;

/** Direction E's delivery line under the hero: a small label and three facts over one hairline, without numbered panels. */
export function DeliverySteps({ id, headingId, t }: CustomSectionProps) {
  return (
    <section
      data-home-section="custom"
      data-home-section-id={id}
      aria-labelledby={headingId}
      className="bg-background text-foreground"
    >
      <Container>
        <div className="grid gap-5 border-b border-border py-8 lg:grid-cols-4">
          <h2 id={headingId} className={`${textStyles.navGroupTitle} uppercase`}>
            {t("custom.deliverySteps.title")}
          </h2>
          <ul className="grid gap-5 sm:grid-cols-3 lg:col-span-3">
            {STEPS.map((step) => (
              <li key={step} className="flex flex-col gap-1">
                {/* Ink, not green: these titles are not links (colour review C10). */}
                <strong className="font-medium text-foreground">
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
