import { Badge } from "@fluxkit/ui";
import type { ReactNode } from "react";
import { AlertIcon } from "./icons";

/**
 * A line problem that keeps the shopper from buying (colour review C2): the outlined `danger` badge with a glyph, so the
 * difference from the amber "worth knowing" badges (low stock, a changed price) does not rest on colour alone. The filled
 * `danger` look stays the discount badge's.
 */
export function BlockingBadge({ children }: { children: ReactNode }) {
  return (
    <Badge variant="danger" className="gap-1">
      <AlertIcon className="size-4 shrink-0" />
      {children}
    </Badge>
  );
}
