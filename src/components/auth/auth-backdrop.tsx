import type { CSSProperties } from "react";
import { parseLoginBackground } from "@/lib/login-background";

/**
 * CSS-only wallpaper presets for the login screen. These are backgrounds, not
 * UI chrome, so layered gradients are the intended technique here.
 */
const PRESET_BACKGROUNDS: Record<string, CSSProperties> = {
  dusk: {
    background:
      "radial-gradient(90% 60% at 50% 110%, rgba(242,181,68,0.14) 0%, rgba(242,181,68,0) 60%)," +
      "linear-gradient(180deg, #131c30 0%, #0f1521 55%, #0b1120 100%)",
  },
  porch: {
    background:
      "radial-gradient(70% 55% at 50% 100%, rgba(255,160,90,0.20) 0%, rgba(255,160,90,0) 65%)," +
      "linear-gradient(180deg, #1a1420 0%, #120e18 60%, #0d0a12 100%)",
  },
  fog: {
    background:
      "radial-gradient(80% 60% at 50% 0%, rgba(148,163,190,0.12) 0%, rgba(148,163,190,0) 60%)," +
      "linear-gradient(180deg, #161d2b 0%, #101623 55%, #0c111d 100%)",
  },
  plain: {
    background: "var(--background)",
  },
};

export function presetBackgroundStyle(name: string): CSSProperties {
  return PRESET_BACKGROUNDS[name] ?? PRESET_BACKGROUNDS.plain;
}

interface AuthBackdropProps {
  /** Raw instance_settings.login_background value, e.g. "preset:dusk" or "file:abc.png". */
  loginBackground: string;
}

export function AuthBackdrop({ loginBackground }: AuthBackdropProps) {
  const bg = parseLoginBackground(loginBackground);
  return (
    <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
      {bg.kind === "file" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src="/api/branding/login-background"
          alt=""
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="h-full w-full" style={presetBackgroundStyle(bg.kind === "preset" ? bg.name : "plain")} />
      )}
      {/* Readability scrim over whatever is behind the card. */}
      <div className="absolute inset-0 bg-[#0b1120]/45" />
    </div>
  );
}
