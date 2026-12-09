import { Container, textStyles } from "@fluxkit/ui";
import Link from "next/link";
import { freshHeroLinks } from "../../config/home";
import type { CustomSectionProps } from "../../lib/custom-sections";
import { localizedHref } from "../../lib/locale-path";
import { linkButton, secondaryLinkButton } from "../styles";

/**
 * Direction D's pine opening band, scoped to dark tokens even on light pages. The decorative ice is a placeholder for the
 * client's photograph; currentColor keeps it on the same palette without a separate image colour scheme.
 */
export function FreshHero({ id, headingId, locale, t }: CustomSectionProps) {
  return (
    <section
      data-hero=""
      data-home-section="custom"
      data-home-section-id={id}
      data-theme="dark"
      aria-labelledby={headingId}
      className="bg-muted py-12 text-foreground sm:py-16"
    >
      <Container>
        <div className="grid items-center gap-10 lg:grid-cols-2">
          <div className="flex flex-col items-start gap-5">
            {/* Ink, not green: green means "act" in this shop and text needs a 4.5:1 pair; the contrast guard reads text classes
                against the page background, which it cannot see is dark here (colour review C11). */}
            <p className="text-sm font-bold text-foreground">{t("custom.freshHero.eyebrow")}</p>
            <h2 id={headingId} className={`${textStyles.displayTitle} text-balance sm:text-4xl`}>
              {t("custom.freshHero.title")}
            </h2>
            <p className="max-w-prose text-lg text-muted-foreground">
              {t("custom.freshHero.text")}
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href={localizedHref(locale, freshHeroLinks.primary)} className={linkButton}>
                {t("custom.freshHero.cta")}
              </Link>
              <Link
                href={localizedHref(locale, freshHeroLinks.secondary)}
                className={secondaryLinkButton}
              >
                {t("custom.freshHero.catalog")}
              </Link>
            </div>
          </div>
          <div
            aria-hidden="true"
            className="hidden overflow-hidden rounded-media bg-background p-6 text-foreground lg:block"
          >
            <svg viewBox="0 0 400 300" fill="currentColor" focusable="false" className="w-full">
              <rect x="44" y="104" width="130" height="130" rx="24" opacity="0.9" />
              <rect x="196" y="40" width="116" height="116" rx="22" opacity="0.85" />
              <rect x="232" y="178" width="92" height="92" rx="18" opacity="0.8" />
              <path d="M130 78c0-28 22-48 52-48-5 30-22 48-52 48Z" className="fill-primary" />
            </svg>
          </div>
        </div>
      </Container>
    </section>
  );
}
