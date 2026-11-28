"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Read-only compose viewer: the project page's CodeMirror `ComposeEditor`, loaded lazily so
 * the catalog and wizard don't ship CodeMirror until a compose file is actually shown.
 */
const ComposeEditor = dynamic(
  () => import("@/components/project/compose-editor").then((m) => m.ComposeEditor),
  {
    ssr: false,
    loading: () => <Skeleton className="h-64 w-full rounded-lg" aria-label="Loading compose file" />,
  },
);

export function ComposePreview({
  value,
  height = "26rem",
  ariaLabel = "Compose file (read-only)",
}: {
  value: string;
  height?: string;
  ariaLabel?: string;
}) {
  return (
    <ComposeEditor
      value={value}
      readOnly
      height={height}
      ariaLabel={ariaLabel}
      data-testid="template-compose-preview"
    />
  );
}
