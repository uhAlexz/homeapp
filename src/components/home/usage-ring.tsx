import { cn } from "@/lib/utils";

export interface RingSegment {
  /** 0–1 share of the full circle. */
  fraction: number;
  /** White stroke opacity (0–1). */
  opacity: number;
}

interface UsageRingProps {
  /** Single white arc from 12 o'clock, 0–1 (clamped). */
  value?: number;
  /** Or: a full ring split into segments (a breakdown); ignored when `value` is set. */
  segments?: RingSegment[];
  size?: number;
  stroke?: number;
  className?: string;
}

/** Gap between breakdown segments, in pathLength units (circle = 100). */
const GAP = 2.5;

/**
 * Mini circular gauge: white stroke on a white/15 track. Decorative (aria-hidden); the
 * widget prints the value next to it. Server-safe.
 */
export function UsageRing({ value, segments, size = 44, stroke = 4, className }: UsageRingProps) {
  const c = size / 2;
  const r = (size - stroke) / 2;
  const common = {
    cx: c,
    cy: c,
    r,
    fill: "none",
    strokeWidth: stroke,
    pathLength: 100,
  } as const;

  let arcs: { len: number; offset: number; opacity: number; round: boolean }[] = [];
  if (value !== undefined) {
    const pct = Math.min(100, Math.max(0, (Number.isFinite(value) ? value : 0) * 100));
    if (pct > 0) arcs = [{ len: Math.max(pct, 0.5), offset: 0, opacity: 1, round: pct < 100 }];
  } else if (segments && segments.length > 0) {
    const gap = segments.length > 1 ? GAP : 0;
    let start = 0;
    for (const s of segments) {
      const share = Math.max(0, s.fraction) * 100;
      const len = Math.max(0, share - gap);
      if (len > 0) arcs.push({ len, offset: start, opacity: s.opacity, round: false });
      start += share;
    }
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn("-rotate-90 overflow-visible", className)}
    >
      <circle {...common} stroke="rgb(255 255 255 / 0.15)" />
      {arcs.map((a, i) => (
        <circle
          key={i}
          {...common}
          stroke={`rgb(255 255 255 / ${a.opacity})`}
          strokeLinecap={a.round ? "round" : "butt"}
          strokeDasharray={`${a.len} ${100 - a.len}`}
          strokeDashoffset={-a.offset}
          className="transition-[stroke-dasharray] duration-200 ease-standard"
        />
      ))}
    </svg>
  );
}
