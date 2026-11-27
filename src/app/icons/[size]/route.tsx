import { createElement, type ReactElement } from "react";
import { ImageResponse } from "next/og";
import { getInstanceSettings } from "@/lib/db/settings";
import { LOGO_ICON_NODES } from "@/lib/logo-icon-nodes";
import { accentForeground } from "@/lib/color";
import { DEFAULT_ACCENT } from "@/lib/constants";
import { readUpload } from "@/lib/uploads";
import type { LucideIconNode } from "lucide-react";

export const dynamic = "force-dynamic";

const SIZE_MAP: Record<string, number> = {
  "180": 180,
  "192": 192,
  "512": 512,
  maskable: 512,
};

function iconElements(nodes: LucideIconNode[], color: string): ReactElement[] {
  return nodes.map(([tag, attrs, children], i) =>
    createElement(
      tag,
      {
        ...attrs,
        stroke: color,
        strokeWidth: 2,
        fill: "none",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        key: i,
      },
      children ? iconElements(children, color) : undefined,
    ),
  );
}

/**
 * Uploaded logos render through a data URI — satori decodes PNG and JPEG
 * <img> sources. WebP uploads fall back to the preset glyph.
 */
function uploadedLogoDataUri(
  logoType: string,
  logoFile: string | null,
): string | null {
  if (logoType !== "upload" || !logoFile) return null;
  const file = readUpload(logoFile);
  if (!file || file.kind === "webp") return null;
  const mime = file.kind === "jpeg" ? "image/jpeg" : "image/png";
  return `data:${mime};base64,${file.data.toString("base64")}`;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ size: string }> },
) {
  const { size } = await params;
  const px = SIZE_MAP[size];
  if (!px) {
    return new Response("Not found", { status: 404 });
  }
  const maskable = size === "maskable";

  const settings = await getInstanceSettings();
  const accent = settings.accent || DEFAULT_ACCENT;
  const glyph = accentForeground(accent);
  const uploadUri = uploadedLogoDataUri(settings.logoType, settings.logoFile);

  const node = LOGO_ICON_NODES[settings.logoPreset ?? "house"] ?? LOGO_ICON_NODES.house;
  const iconPx = maskable ? px * 0.5 : px * 0.42;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: accent,
          borderRadius: maskable ? 0 : px * 0.22,
          overflow: "hidden",
        }}
      >
        {uploadUri
          ? // Satori renders a plain <img> from a PNG/JPEG data URI; maskable
            // keeps safe padding around the logo inside the accent tile.
            createElement("img", {
              src: uploadUri,
              width: maskable ? px * 0.6 : px,
              height: maskable ? px * 0.6 : px,
              style: {
                objectFit: "cover",
                width: maskable ? px * 0.6 : "100%",
                height: maskable ? px * 0.6 : "100%",
              },
            })
          : (
          <svg
            width={iconPx}
            height={iconPx}
            viewBox="0 0 24 24"
            fill="none"
            stroke={glyph}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {iconElements(node, glyph)}
          </svg>
        )}
      </div>
    ),
    { width: px, height: px },
  );
}
