import { Container, textStyles } from "@fluxkit/ui";
import Link from "next/link";
import { freshHeroImage, freshHeroLinks } from "../../config/home";
import type { CustomSectionProps } from "../../lib/custom-sections";
import { localizedHref } from "../../lib/locale-path";
import { LocalPicture } from "../local-picture";
import { linkButton, secondaryLinkButton } from "../styles";

/**
 * Direction E's opening block: a pine card inside the page width, scoped to the dark tokens even on light pages (so its
 * primary link is the mint one), with the catalog as the first action and ice as the second. The picture is a demo
 * placeholder for the client's photograph and shows from `lg` only: lazy, so a phone never downloads the hidden file, and
 * positioned over its grid cell, so the text column alone sets the block's height (nothing moves when it loads).
 */
export function FreshHero({ id, headingId, locale, t }: CustomSectionProps) {
  return (
    <section
      data-hero=""
      data-home-section="custom"
      data-home-section-id={id}
      aria-labelledby={headingId}
      className="pt-4 sm:pt-6"
    >
      <Container>
        <div
          data-theme="dark"
          className="grid overflow-hidden rounded-card bg-muted text-foreground lg:grid-cols-5"
        >
          <div className="flex flex-col items-start justify-center gap-5 px-6 py-10 sm:px-10 sm:py-14 lg:col-span-3 lg:px-16 lg:py-20">
            {/* Muted ink, not mint: text needs a listed 4.5:1 pair, and the contrast guard reads text classes against the
                page background, which it cannot see is dark here (colour review C11). */}
            <p className="text-sm font-medium tracking-widest text-muted-foreground uppercase">
              {t("custom.freshHero.eyebrow")}
            </p>
            <h2 id={headingId} className={`${textStyles.displayTitle} text-balance sm:text-4xl`}>
              {t("custom.freshHero.title")}
            </h2>
            <p className="max-w-prose text-lg text-muted-foreground">
              {t("custom.freshHero.text")}
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href={localizedHref(locale, freshHeroLinks.primary)} className={linkButton}>
                {t("custom.freshHero.catalog")}
              </Link>
              <Link
                href={localizedHref(locale, freshHeroLinks.secondary)}
                className={secondaryLinkButton}
              >
                {t("custom.freshHero.ice")}
              </Link>
            </div>
          </div>
          <div className="relative hidden bg-background lg:col-span-2 lg:block">
            <LocalPicture
              image={freshHeroImage}
              t={t}
              eager={false}
              sizes="(min-width: 1024px) 40vw, 100vw"
              className="absolute inset-0 h-full w-full object-cover"
            />
          </div>
        </div>
      </Container>
    </section>
  );
}
