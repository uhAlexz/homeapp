import {
  House,
  Server,
  Cpu,
  HardDrive,
  Cloud,
  Router,
  Box,
  Flame,
  Leaf,
  Moon,
  Mountain,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { accentForeground } from "@/lib/color";
import type { LogoPreset } from "@/lib/constants";

const ICONS: Record<LogoPreset, LucideIcon> = {
  house: House,
  server: Server,
  cpu: Cpu,
  "hard-drive": HardDrive,
  cloud: Cloud,
  router: Router,
  box: Box,
  flame: Flame,
  leaf: Leaf,
  moon: Moon,
  mountain: Mountain,
  sparkles: Sparkles,
};

const SIZES = {
  sm: { box: "size-7", icon: "size-4", radius: "rounded-lg" },
  md: { box: "size-10", icon: "size-5", radius: "rounded-[12px]" },
  lg: { box: "size-14", icon: "size-7", radius: "rounded-2xl" },
} as const;

export function LogoIcon({ preset }: { preset: string }) {
  const Icon = ICONS[preset as LogoPreset] ?? House;
  return <Icon className="size-full" strokeWidth={1.8} />;
}

interface LogoProps {
  logoType: "preset" | "upload";
  logoPreset?: string | null;
  accent: string;
  size?: keyof typeof SIZES;
  className?: string;
  /** Override the upload image URL (defaults to /api/branding/logo). */
  uploadSrc?: string;
}

export function Logo({
  logoType,
  logoPreset,
  accent,
  size = "md",
  className,
  uploadSrc = "/api/branding/logo",
}: LogoProps) {
  const s = SIZES[size];
  if (logoType === "upload") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={uploadSrc}
        alt=""
        className={cn(s.box, "object-cover", s.radius, className)}
      />
    );
  }
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        s.box,
        s.radius,
        className,
      )}
      style={{ backgroundColor: accent, color: accentForeground(accent) }}
      aria-hidden="true"
    >
      <span className={s.icon}>
        <LogoIcon preset={logoPreset ?? "house"} />
      </span>
    </span>
  );
}
