"use client";

import { useId } from "react";
import { ChevronDown } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { DebloatCategory, DebloatItem } from "@/lib/docker/types";
import { CATEGORY_META, exactBytes, testIdFor } from "./copy";
import { TriCheckbox } from "./tri-checkbox";

const EASE = "ease-[cubic-bezier(0.2,0,0,1)]";

/** Human size with the exact byte count in a tooltip. */
export function Bytes({ bytes, className }: { bytes: number; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("cursor-default tabular-nums", className)}>{formatBytes(bytes)}</span>
      </TooltipTrigger>
      <TooltipContent side="left" className="tabular-nums">
        {exactBytes(bytes)}
      </TooltipContent>
    </Tooltip>
  );
}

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
    <Card data-testid={`debloat-category-${category}`} className="gap-0 py-0">
      <div className="flex items-center gap-3 py-2 pr-2 pl-4 sm:pr-3">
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
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md py-1 pr-1 pl-1 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{meta.name}</span>
              <Badge variant="secondary" className="tabular-nums">
                {selectedCount > 0 && selectedCount < count ? `${selectedCount} of ${count}` : count}
              </Badge>
            </span>
            <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground sm:line-clamp-1">
              {meta.description}
            </span>
          </span>
          <span
            className="shrink-0 text-sm font-medium text-foreground tabular-nums"
            title={exactBytes(bytes)}
          >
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
          <div className="border-t border-border">
            {count === 0 ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">{meta.empty}</p>
            ) : (
              <Table className="w-full table-fixed">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 w-11 pl-4">
                      <span className="sr-only">Selected</span>
                    </TableHead>
                    <TableHead className="h-8 text-xs font-normal text-muted-foreground">Name</TableHead>
                    <TableHead className="hidden h-8 w-[38%] text-xs font-normal text-muted-foreground sm:table-cell">
                      Details
                    </TableHead>
                    <TableHead className="h-8 w-24 pr-4 text-right text-xs font-normal text-muted-foreground">
                      Size
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const checked = selected.has(item.id);
                    return (
                      <TableRow
                        key={item.id}
                        data-testid={`debloat-item-${testIdFor(item.id)}`}
                        onClick={disabled ? undefined : () => onToggleItem(item.id, !checked)}
                        className={cn(disabled ? "cursor-default" : "cursor-pointer")}
                      >
                        <TableCell className="py-2.5 pl-4">
                          <TriCheckbox
                            checked={checked}
                            disabled={disabled}
                            onClick={(e) => e.stopPropagation()}
                            onCheckedChange={(v) => onToggleItem(item.id, v === true)}
                            aria-label={`${item.label} (${formatBytes(item.bytes)})`}
                          />
                        </TableCell>
                        {/* max-w-0 + table-fixed: long mono labels (64-char volume hashes) truncate instead of widening the table. */}
                        <TableCell className="max-w-0 overflow-hidden py-2.5">
                          <span
                            className="block truncate font-mono text-[13px] text-foreground"
                            title={item.label}
                          >
                            {item.label}
                          </span>
                          <span
                            className="block truncate text-xs text-muted-foreground sm:hidden"
                            title={item.detail}
                          >
                            {item.detail}
                          </span>
                        </TableCell>
                        <TableCell className="hidden max-w-0 overflow-hidden py-2.5 sm:table-cell">
                          <span className="block truncate text-muted-foreground" title={item.detail}>
                            {item.detail}
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5 pr-4 text-right text-muted-foreground">
                          <Bytes bytes={item.bytes} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
