import { Skeleton } from "@/components/ui/skeleton";

/** Catalog placeholder while the page resolves `?project=`. */
export default function TemplatesLoading() {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading templates
      </span>
      <div className="space-y-2 border-b border-border px-4 py-5 md:px-6">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="space-y-5 px-4 py-5 md:px-6">
        <Skeleton className="h-9 w-full max-w-md" />
        <div className="flex gap-1.5">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-20 rounded-full" />
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-44 rounded-xl" />
          ))}
        </div>
      </div>
    </div>
  );
}
