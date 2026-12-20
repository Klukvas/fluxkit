import { Container } from "@fluxkit/ui";
import type { HeaderTopSlotProps } from "../../lib/slots";

/**
 * A one-line announcement above the header row, from `lg` only (a sticky bar would push the header down on phones).
 * Direction E: a pine bar (the dark tokens' `muted`, scoped by `data-theme`), no mint fill.
 */
export function AnnouncementBar({ t }: HeaderTopSlotProps) {
  return (
    <div data-theme="dark" className="bg-muted text-foreground max-lg:hidden">
      <Container>
        <p className="py-2 text-center text-sm">{t("custom.announcement.text")}</p>
      </Container>
    </div>
  );
}
