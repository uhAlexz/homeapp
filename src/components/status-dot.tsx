import { cn } from "@/lib/utils";

export type StatusDotStatus = "running" | "partial" | "degraded" | "stopped" | "empty";

const STATUS: Record<StatusDotStatus, { label: string; className: string }> = {
  running: { label: "Running", className: "bg-status-running" },
  partial: { label: "Partially running", className: "bg-status-warning" },
  degraded: { label: "Degraded", className: "bg-status-error" },
  stopped: { label: "Stopped", className: "bg-status-stopped" },
  empty: { label: "No containers", className: "border-[1.5px] border-status-stopped bg-transparent" },
};

export function statusLabel(status: StatusDotStatus): string {
  return STATUS[status].label;
}

interface StatusDotProps {
  status: StatusDotStatus;
  /** Override the accessible label (defaults to e.g. "Running"). */
  label?: string;
  className?: string;
}

/**
 * Dokploy status dot (size-2.5). Pin it to a card corner with e.g.
 * `className="absolute -right-1 -top-1 ring-4 ring-card"`. Static: no pulsing.
 */
export function StatusDot({ status, label, className }: StatusDotProps) {
  const s = STATUS[status];
  return (
    <span
      role="img"
      aria-label={label ?? s.label}
      data-status={status}
      className={cn("inline-block size-2.5 shrink-0 rounded-full", s.className, className)}
    />
  );
}
