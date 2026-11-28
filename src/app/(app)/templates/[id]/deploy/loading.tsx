import { Skeleton } from "@/components/ui/skeleton";

/** Wizard placeholder while the page resolves `?project=` (the wizard shows its own skeleton next). */
export default function TemplateDeployLoading() {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">
        Loading setup
      </span>
      <div className="flex items-center gap-3 border-b border-border px-4 py-5 md:px-6">
        <Skeleton className="size-8 rounded-[22%]" />
        <div className="space-y-2">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
      </div>
      <div className="px-4 py-5 md:px-6">
        <div className="mx-auto w-full max-w-3xl space-y-6">
          <div className="grid grid-cols-4 gap-2">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-1 w-full rounded-full" />
            ))}
          </div>
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
