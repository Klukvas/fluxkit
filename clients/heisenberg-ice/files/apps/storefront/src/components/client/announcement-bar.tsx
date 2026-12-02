import { Container } from "@fluxkit/ui";
import type { HeaderTopSlotProps } from "../../lib/slots";

/** A one-line announcement above the header row, from `lg` only (a sticky bar would push the header down on phones). */
export function AnnouncementBar({ t }: HeaderTopSlotProps) {
  return (
    <div data-theme="dark" className="bg-accent text-accent-foreground max-lg:hidden">
      <Container>
        <p className="py-2 text-center text-sm">{t("custom.announcement.text")}</p>
      </Container>
    </div>
  );
}
