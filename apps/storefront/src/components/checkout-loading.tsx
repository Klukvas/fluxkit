import { Card, Skeleton, VisuallyHidden } from "@fluxkit/ui";

function SectionHeaderSkeleton() {
  return (
    <div className="flex min-h-11 items-center gap-3 border-b border-transparent px-3 py-2">
      <Skeleton className="size-8 shrink-0 rounded-full" />
      <Skeleton className="h-5 w-1/3" />
    </div>
  );
}

function FieldSkeleton() {
  return (
    <div className="flex flex-col gap-1">
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-11 w-full rounded-control" />
    </div>
  );
}

/** Reserve the initial populated guest layout, including the open Contact panel and collapsed mobile summary. */
export function CheckoutLoading({ label }: { label: string }) {
  return (
    <>
      <VisuallyHidden role="status">{label}</VisuallyHidden>
      <div className="grid gap-8 lg:grid-cols-3" aria-busy="true" aria-hidden="true">
        <div className="flex flex-col gap-4 lg:col-start-3 lg:row-start-1">
          <Skeleton className="h-16 w-full lg:hidden" />
          <Skeleton className="hidden h-7 w-1/2 lg:block" />
          <Card className="hidden p-3 lg:block">
            <Skeleton className="h-5 w-3/4 bg-background!" />
            <Skeleton className="mt-2 h-4 w-1/3 bg-background!" />
          </Card>
          <Skeleton className="hidden h-6 w-full lg:block" />
        </div>
        <div className="flex flex-col gap-6 lg:col-span-2 lg:col-start-1 lg:row-start-1">
          <Skeleton className="h-6 w-1/3" />
          <section className="rounded-control border border-border p-4">
            <SectionHeaderSkeleton />
            <div className="mt-4 flex flex-col gap-4">
              <FieldSkeleton />
              <FieldSkeleton />
              <div className="grid gap-4 sm:grid-cols-2">
                <FieldSkeleton />
                <FieldSkeleton />
              </div>
              <Skeleton className="h-11 w-full rounded-control" />
            </div>
          </section>
          <section className="rounded-control border border-border p-4">
            <SectionHeaderSkeleton />
          </section>
          <section className="rounded-control border border-border p-4">
            <SectionHeaderSkeleton />
          </section>
        </div>
      </div>
    </>
  );
}
