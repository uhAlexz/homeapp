"use client";

import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { DebloatCategory, DebloatItem } from "@/lib/docker/types";
import { CATEGORY_META, exactBytes, testIdFor } from "./copy";
import { TriCheckbox } from "./tri-checkbox";

const EASE = "ease-[cubic-bezier(0.2,0,0,1)]";

export function CategorySection({
  category,
  items,
  bytes,
  selected,
  open,
  disabled,
  onOpenChange,
  onToggleItem,
  onToggleAll,
}: {
  category: DebloatCategory;
  items: DebloatItem[];
  bytes: number;
  selected: ReadonlySet<string>;
  open: boolean;
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
  onToggleItem: (id: string, checked: boolean) => void;
  onToggleAll: (checked: boolean) => void;
}) {
  const meta = CATEGORY_META[category];
  const bodyId = useId();
  const count = items.length;
  const selectedCount = items.reduce((n, i) => n + (selected.has(i.id) ? 1 : 0), 0);
  const allState = selectedCount === 0 ? false : selectedCount === count ? true : "indeterminate";

  return (
    <section data-testid={`debloat-category-${category}`} className="rounded-xl border border-border bg-card">
      <div className="flex min-h-14 items-center gap-2 pr-2 pl-4 sm:pr-3">
        <TriCheckbox
          checked={allState}
          disabled={disabled || count === 0}
          onCheckedChange={(v) => onToggleAll(v === true)}
          aria-label={`Select all ${meta.plural}`}
        />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-foreground">{meta.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {selectedCount > 0 && selectedCount < count ? `${selectedCount} of ${count}` : count}
            </span>
          </span>
          <span className="shrink-0 text-sm text-foreground tabular-nums" title={exactBytes(bytes)}>
            {formatBytes(bytes)}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
              EASE,
              open && "rotate-180",
            )}
          />
        </button>
      </div>

      <div
        id={bodyId}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows] duration-200 motion-reduce:transition-none",
          EASE,
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <p className="px-4 pb-3 text-xs text-muted-foreground">{meta.description}</p>
          {count === 0 ? (
            <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">{meta.empty}</p>
          ) : (
            <ul className="divide-y divide-border border-t border-border">
              {items.map((item) => (
                <li key={item.id}>
                  <label
                    data-testid={`debloat-item-${testIdFor(item.id)}`}
                    className={cn(
                      "flex min-h-11 items-center gap-3 px-4 py-2 transition-colors duration-150",
                      disabled ? "cursor-default" : "cursor-pointer hover:bg-muted/40",
                    )}
                  >
                    <TriCheckbox
                      checked={selected.has(item.id)}
                      disabled={disabled}
                      onCheckedChange={(v) => onToggleItem(item.id, v === true)}
                      aria-label={`${item.label} (${formatBytes(item.bytes)})`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-foreground" title={item.label}>
                        {item.label}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground" title={item.detail}>
                        {item.detail}
                      </span>
                    </span>
                    <span
                      className="shrink-0 text-sm text-muted-foreground tabular-nums"
                      title={exactBytes(item.bytes)}
                    >
                      {formatBytes(item.bytes)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
