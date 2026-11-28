import { Skeleton } from "@/components/ui/skeleton";

/** Streams while the template's files are downloaded (first visit) or read from the cache. */
export default function TemplateDetailLoading() {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading template
      </span>
      <div className="space-y-4 border-b border-border px-4 py-5 md:px-6">
        <Skeleton className="h-6 w-28" />
        <div className="flex items-start gap-4">
          <Skeleton className="size-16 rounded-[22%]" />
          <div className="flex-1 space-y-2 pt-1">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-full max-w-lg" />
            <Skeleton className="h-4 w-2/3 max-w-md" />
          </div>
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-24" />
        </div>
      </div>
      <div className="grid gap-6 px-4 py-5 md:px-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-3">
          <Skeleton className="h-4 w-32" />
          <div className="grid gap-3 md:grid-cols-2">
            <Skeleton className="h-32 rounded-xl" />
            <Skeleton className="h-32 rounded-xl" />
          </div>
          <Skeleton className="mt-6 h-72 rounded-lg" />
        </div>
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  );
}
