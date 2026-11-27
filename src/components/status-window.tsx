import { cn } from "@/lib/utils";

export type StatusWindowStatus =
  | "running"
  | "stopped"
  | "partial"
  | "degraded"
  | "empty";

const STATUS_LABELS: Record<StatusWindowStatus, string> = {
  running: "Running",
  stopped: "Stopped",
  partial: "Partially running",
  degraded: "Degraded",
  empty: "Empty",
};

const SIZES = {
  sm: "size-2.5 rounded-[4px]",
  md: "size-3.5 rounded-[5px]",
  lg: "size-5 rounded-[7px]",
} as const;

interface StatusWindowProps {
  status: StatusWindowStatus;
  size?: keyof typeof SIZES;
  className?: string;
}

/**
 * The signature "lit window" glyph. Static glow only — no animation.
 */
export function StatusWindow({ status, size = "md", className }: StatusWindowProps) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABELS[status]}
      title={STATUS_LABELS[status]}
      className={cn("inline-block shrink-0", SIZES[size], className)}
      style={windowStyle(status)}
    />
  );
}

function windowStyle(status: StatusWindowStatus): React.CSSProperties {
  switch (status) {
    case "running":
      return {
        backgroundColor: "var(--primary)",
        boxShadow:
          "0 0 8px 1px color-mix(in srgb, var(--primary) 45%, transparent)",
      };
    case "partial":
      return {
        background:
          "linear-gradient(90deg, var(--primary) 50%, color-mix(in srgb, var(--primary) 18%, transparent) 50%)",
        boxShadow:
          "0 0 6px 0px color-mix(in srgb, var(--primary) 30%, transparent)",
      };
    case "degraded":
      return {
        backgroundColor: "var(--status-error)",
        boxShadow:
          "0 0 8px 1px color-mix(in srgb, var(--status-error) 40%, transparent)",
      };
    case "stopped":
      return {
        backgroundColor: "transparent",
        border: "1.5px solid color-mix(in srgb, var(--fog) 45%, transparent)",
      };
    case "empty":
      return {
        backgroundColor: "transparent",
        border: "1.5px dashed color-mix(in srgb, var(--fog) 30%, transparent)",
      };
  }
}
