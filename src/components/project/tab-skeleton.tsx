import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder for a project tab while it streams in (cards stacked like the real content). */
export function TabSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-4" aria-busy="true">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-6 w-40" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-40 w-full rounded-xl" />
      ))}
    </div>
  );
}

/** Full project page placeholder (header + tab bar + content), used while the layout loads. */
export function ProjectPageSkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading project</span>
      <div className="border-b border-border px-4 pt-5 md:px-6">
        <div className="flex items-start gap-3.5">
          <Skeleton className="size-12 rounded-[22%]" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-36" />
          </div>
        </div>
        <div className="mt-5 flex gap-4 pb-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-4 w-16" />
          ))}
        </div>
      </div>
      <div className="grid gap-4 px-4 py-5 md:px-6 lg:grid-cols-3">
        <Skeleton className="h-48 rounded-xl lg:col-span-2" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-40 rounded-xl lg:col-span-2" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
    </div>
  );
}
