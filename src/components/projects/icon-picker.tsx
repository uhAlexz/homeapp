"use client";

import { useMemo, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { LogoGlyph, Search } from "@/components/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  APP_ICON_PREFIX,
  APP_ICON_SLUGS,
  appIconUrl,
  type AppIconSlug,
} from "@/lib/app-icons";
import { LOGO_PRESETS, LOGO_PRESET_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";

function slugLabel(slug: string): string {
  return slug
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

const TILE =
  "relative flex aspect-square min-h-11 items-center justify-center rounded-lg border transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const TILE_IDLE = "border-transparent hover:bg-accent/60";
const TILE_ON = "border-foreground/60 bg-accent";

/**
 * Searchable icon grid. Value is the projects.icon string:
 * null (automatic, resolved from the containers), "app:<slug>" (app logo) or a logo preset name.
 */
export function IconPicker({
  value,
  onChange,
  idPrefix,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  idPrefix: string;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  const apps = useMemo(
    () =>
      (APP_ICON_SLUGS as readonly AppIconSlug[]).filter(
        (slug) => !q || slug.includes(q) || slugLabel(slug).toLowerCase().includes(q),
      ),
    [q],
  );
  const presets = useMemo(
    () =>
      LOGO_PRESETS.filter(
        (p) => !q || p.includes(q) || LOGO_PRESET_LABELS[p].toLowerCase().includes(q),
      ),
    [q],
  );
  const showAuto = !q || "automatic".includes(q);

  return (
    <div className="space-y-2">
      <InputGroup className="h-9 max-md:h-11">
        <InputGroupInput
          id={`${idPrefix}-icon-search`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search icons..."
          aria-label="Search icons"
          autoComplete="off"
        />
        <InputGroupAddon align="inline-end">
          <Search size={16} aria-hidden />
        </InputGroupAddon>
      </InputGroup>

      <div
        role="group"
        aria-label="Icon"
        className="max-h-60 overflow-y-auto rounded-lg border border-border p-1.5"
      >
        {showAuto || apps.length > 0 ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1">
            {showAuto ? (
              <button
                type="button"
                title="Automatic"
                aria-label="Automatic (from the container images)"
                aria-pressed={value === null}
                onClick={() => onChange(null)}
                className={cn(TILE, value === null ? TILE_ON : TILE_IDLE)}
              >
                <span aria-hidden className="text-[11px] font-medium text-muted-foreground">
                  Auto
                </span>
              </button>
            ) : null}
            {apps.map((slug) => {
              const v = `${APP_ICON_PREFIX}${slug}`;
              const on = value === v;
              return (
                <button
                  key={slug}
                  type="button"
                  title={slugLabel(slug)}
                  aria-label={slugLabel(slug)}
                  aria-pressed={on}
                  onClick={() => onChange(v)}
                  className={cn(TILE, on ? TILE_ON : TILE_IDLE)}
                >
                  <AppIcon resolved={{ kind: "image", src: appIconUrl(slug), slug }} size="sm" />
                </button>
              );
            })}
          </div>
        ) : null}

        {presets.length > 0 ? (
          <>
            <p className="px-1 pt-2 pb-1 text-xs text-muted-foreground">Glyphs</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1">
              {presets.map((preset) => {
                const on = value === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    title={LOGO_PRESET_LABELS[preset]}
                    aria-label={LOGO_PRESET_LABELS[preset]}
                    aria-pressed={on}
                    onClick={() => onChange(preset)}
                    className={cn(TILE, on ? TILE_ON : TILE_IDLE, "text-muted-foreground")}
                  >
                    <LogoGlyph preset={preset} size={18} aria-hidden />
                  </button>
                );
              })}
            </div>
          </>
        ) : null}

        {!showAuto && apps.length === 0 && presets.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">
            No icons match &ldquo;{query.trim()}&rdquo;.
          </p>
        ) : null}
      </div>
    </div>
  );
}
