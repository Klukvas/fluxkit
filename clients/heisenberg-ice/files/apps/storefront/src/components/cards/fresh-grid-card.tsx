import { Badge, textStyles, VisuallyHidden } from "@fluxkit/ui";
import Link from "next/link";
import { slots } from "../../config/slots";
import { renderSlot } from "../../lib/slots";
import { StoreImage } from "../store-image";
import { focusRing } from "../styles";
import { CardPurchaseAction } from "./card-purchase";
import type { CardProps } from "./types";

/** Direction D's soft grid card; all product, availability and purchase decisions come from the shared view model. */
export function FreshGridCard({ card, headingLevel: Heading, eager, locale, t }: CardProps) {
  const { availability } = card;
  const slotProps = { card, kind: "grid", locale, t };
  const badges = renderSlot("product-card.badges", slotProps, slots);
  const actions = renderSlot("product-card.actions", slotProps, slots);

  return (
    <article className="group relative flex h-full min-w-0 flex-col gap-2 rounded-card border border-border bg-background p-3 shadow-card transition-shadow hover:shadow-raised focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring motion-reduce:transition-none">
      <div className="relative">
        <div className="overflow-hidden rounded-media bg-muted">
          <StoreImage
            src={card.image.src}
            alt={card.image.alt}
            width={480}
            height={480}
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw"
            eager={eager}
          />
        </div>
        {actions === null ? null : (
          <div className="absolute right-2 bottom-2 z-10 flex gap-1">{actions}</div>
        )}
      </div>
      {badges === null ? null : <div className="flex flex-wrap gap-1">{badges}</div>}
      {card.brand === null ? null : card.brand.href === null ? (
        <p className="text-sm text-muted-foreground">{card.brand.name}</p>
      ) : (
        <Link
          href={card.brand.href}
          className={`relative z-10 inline-flex min-h-6 w-fit items-center rounded-control text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:pointer-events-none ${focusRing}`}
        >
          {card.brand.name}
        </Link>
      )}
      <Heading
        className={`${textStyles.cardTitle} line-clamp-4 sm:line-clamp-2`}
        title={card.title}
      >
        <Link
          href={card.href}
          className="after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4 focus-visible:outline-none"
        >
          {card.title}
        </Link>
      </Heading>
      <div className="mt-auto flex flex-col gap-2 pt-2">
        {card.note === null ? null : <p className="text-sm text-muted-foreground">{card.note}</p>}
        <span className="min-w-0 font-display font-bold text-foreground tabular-nums">
          <VisuallyHidden>{card.priceLabel}</VisuallyHidden>
          <span>{card.price}</span>
        </span>
        {availability === null ? null : availability.badge ? (
          <Badge
            variant={availability.variant}
            className="pointer-events-none absolute top-5 right-5 left-5 w-fit max-w-full shadow-card max-sm:px-1.5 max-sm:text-xs"
          >
            {availability.text}
          </Badge>
        ) : (
          <VisuallyHidden>{availability.text}</VisuallyHidden>
        )}
      </div>
      {/* Reserve the same action height even when unavailable, keeping every price in the row aligned. */}
      <div className="flex min-h-11 w-full flex-col">
        <CardPurchaseAction card={card} />
      </div>
    </article>
  );
}
