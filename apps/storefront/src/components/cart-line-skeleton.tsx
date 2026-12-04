import { Card, Skeleton } from "@fluxkit/ui";

/** Match the line's image, text and quantity control while the cart loads. */
export function CartLineSkeleton() {
  return (
    <Card className="flex gap-4 p-4" aria-hidden="true">
      <Skeleton className="h-24 w-24 shrink-0 bg-background!" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton className="h-6 w-1/2 bg-background!" />
        <Skeleton className="h-4 w-1/3 bg-background!" />
        <Skeleton className="h-4 w-1/4 bg-background!" />
        <Skeleton className="h-11 w-48 max-w-full bg-background!" />
      </div>
    </Card>
  );
}
