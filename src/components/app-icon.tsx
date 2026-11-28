import { cn } from "@/lib/utils";
import {
  appIconUrl,
  monogramLetter,
  resolveGroupIcon,
  resolveImageIcon,
  type AppIconGroupInput,
  type ResolvedGroupIcon,
} from "@/lib/app-icons";
import { Apps, LogoGlyph, Pause, Warning } from "@/components/icons";

const SIZES = {
  sm: { px: 32, text: "text-sm", glyph: 12, badge: "size-4 -right-0.5 -bottom-0.5", badgeIcon: 10 },
  md: { px: 48, text: "text-lg", glyph: 18, badge: "size-5 -right-1 -bottom-1", badgeIcon: 12 },
  lg: { px: 64, text: "text-2xl", glyph: 22, badge: "size-6 -right-1 -bottom-1", badgeIcon: 14 },
  xl: { px: 88, text: "text-4xl", glyph: 30, badge: "size-7 -right-1 -bottom-1", badgeIcon: 16 },
} as const;

export type AppIconSize = keyof typeof SIZES;

type AppIconSource =
  /** A project/group: resolved with resolveGroupIcon (logo, preset or monogram). */
  | { group: AppIconGroupInput; resolved?: never; image?: never }
  /** An already resolved icon. */
  | { resolved: ResolvedGroupIcon; group?: never; image?: never }
  /** A single container image (+ name for the monogram fallback). */
  | { image: string; name?: string; group?: never; resolved?: never };

export type AppIconProps = AppIconSource & {
  size?: AppIconSize;
  /** Stopped app (Umbrel): dimmed tile with a pause glyph. */
  dimmed?: boolean;
  /** Degraded/partial app: small warning badge in the corner. */
  warning?: boolean;
  /** Monochrome artwork (the dimmed pause glyph and warning badge keep their colour). */
  mono?: boolean;
  className?: string;
};

function resolve(props: AppIconSource): ResolvedGroupIcon {
  if (props.resolved) return props.resolved;
  if (props.group) return resolveGroupIcon(props.group);
  const slug = resolveImageIcon(props.image);
  if (slug) return { kind: "image", src: appIconUrl(slug), slug };
  return { kind: "monogram", letter: monogramLetter(props.name ?? props.image.split("/").pop() ?? "") };
}

/**
 * Umbrel-style app squircle. Decorative (aria-hidden): the parent provides the accessible label.
 * Server-safe (no hooks).
 */
export function AppIcon({ size = "md", dimmed, warning, mono, className, ...source }: AppIconProps) {
  const s = SIZES[size];
  const icon = resolve(source as AppIconSource);

  return (
    <span
      aria-hidden="true"
      data-slot="app-icon"
      data-dimmed={dimmed ? "" : undefined}
      className={cn("relative inline-flex shrink-0", className)}
      style={{ width: s.px, height: s.px }}
    >
      <span
        className={cn(
          "relative flex size-full items-center justify-center overflow-hidden rounded-[22%]",
          "shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]",
          icon.kind === "monogram" || icon.kind === "glyph"
            ? "bg-linear-to-b from-neutral-800 to-neutral-900"
            : "bg-neutral-900",
          dimmed && "opacity-45 grayscale",
          mono && "grayscale",
        )}
        style={icon.kind === "image" ? { padding: "18%" } : undefined}
      >
        {icon.kind === "image" && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={icon.src}
            alt=""
            width={s.px}
            height={s.px}
            loading="eager"
            decoding="async"
            draggable={false}
            className="size-full object-contain"
          />
        )}
        {icon.kind === "monogram" && (
          <span className={cn("font-semibold leading-none tracking-tight text-white", s.text)}>
            {icon.letter}
          </span>
        )}
        {icon.kind === "glyph" && (
          <Apps size={Math.round(s.px * 0.46)} className="text-white/75" />
        )}
        {icon.kind === "preset" && (
          <LogoGlyph preset={icon.icon} size={Math.round(s.px * 0.5)} className="text-white" />
        )}
      </span>
      {dimmed && (
        <span className="absolute inset-0 flex items-center justify-center text-white">
          <Pause size={s.glyph} weight="Filled" />
        </span>
      )}
      {warning && (
        <span
          className={cn(
            "absolute flex items-center justify-center rounded-full bg-status-warning text-black ring-2 ring-black",
            s.badge,
          )}
        >
          <Warning size={s.badgeIcon} weight="Filled" />
        </span>
      )}
    </span>
  );
}
