"use client";

import { useState } from "react";
import { AppIcon, type AppIconSize } from "@/components/app-icon";
import { appIconUrl, monogramLetter } from "@/lib/app-icons";
import { cn } from "@/lib/utils";
import { templateLogoUrl, vendoredTemplateIcon } from "./logo-source";
import type { CatalogSource, TemplateSummary } from "./shared";

const PX: Record<AppIconSize, number> = { sm: 32, md: 48, lg: 64, xl: 88 };

/**
 * Template logo squircle. Order: vendored logo → remote logo through the same-origin proxy
 * (live/cached catalog only; never in snapshot/offline mode, so demo and tests stay off the
 * network) → monogram. Decorative: the parent provides the accessible name.
 */
export function TemplateLogo({
  template,
  source,
  size = "md",
  className,
}: {
  template: Pick<TemplateSummary, "id" | "name" | "selfhstSlug" | "iconUrl" | "logoUrl">;
  source: CatalogSource | null;
  size?: AppIconSize;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const vendored = vendoredTemplateIcon(template);
  if (vendored) {
    return (
      <AppIcon
        resolved={{ kind: "image", src: appIconUrl(vendored), slug: vendored }}
        size={size}
        className={className}
      />
    );
  }

  const canFetch = source !== null && source !== "snapshot" && !!(template.iconUrl || template.logoUrl);
  if (canFetch && !failed) {
    const px = PX[size];
    return (
      <span
        aria-hidden="true"
        data-slot="app-icon"
        className={cn("relative inline-flex shrink-0", className)}
        style={{ width: px, height: px }}
      >
        <span
          className="relative flex size-full items-center justify-center overflow-hidden rounded-[22%] bg-neutral-900 shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]"
          style={{ padding: "18%" }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={templateLogoUrl(template.id)}
            alt=""
            width={px}
            height={px}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="size-full object-contain"
            onError={() => setFailed(true)}
          />
        </span>
      </span>
    );
  }

  return (
    <AppIcon
      resolved={{ kind: "monogram", letter: monogramLetter(template.name || template.id) }}
      size={size}
      className={className}
    />
  );
}
