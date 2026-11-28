"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "@/components/icons";
import { Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { apiFetch } from "@/lib/api-client";
import type { StackUpdateCheck } from "@/lib/updates/checker";

/**
 * "Update available" chip on a stack card: asks /api/updates?stack=<id> once on
 * mount (the check itself is registry-cached server-side for 6h) and renders
 * nothing unless at least one image moved on. The popover lists the outdated
 * images and offers "Pull & redeploy" (the engine's redeploy = pull + up).
 */
export function StackUpdateChip({
  stackId,
  stackName,
  disabled,
  pending,
  onUpdate,
}: {
  stackId: string;
  stackName: string;
  /** True while a stack action is running — hides the update CTA. */
  disabled: boolean;
  pending: boolean;
  onUpdate: () => void;
}) {
  const [check, setCheck] = useState<StackUpdateCheck | null>(null);
  const [open, setOpen] = useState(false);
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    void (async () => {
      const out = await apiFetch<{ check: StackUpdateCheck }>(
        `/api/updates?stack=${encodeURIComponent(stackId)}`,
        { redirectOn401: false },
      );
      if (out.ok) setCheck(out.data.check);
    })();
  }, [stackId]);

  const outdated = check?.images.filter((i) => i.outdated) ?? [];
  if (outdated.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`update-chip-${stackId}`}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[#f59e0b]/40 bg-[#f59e0b]/10 px-2 py-0.5 text-xs font-medium text-[#f59e0b] transition-colors hover:bg-[#f59e0b]/20"
        >
          <Download size={11} aria-hidden />
          Update{outdated.length > 1 ? ` ×${outdated.length}` : ""}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <div className="border-b border-border px-3 py-2">
          <p className="text-sm font-medium">Update{outdated.length > 1 ? "s" : ""} available</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            The registry has a newer image than the one {stackName} runs.
          </p>
        </div>
        <ul className="max-h-48 overflow-y-auto px-3 py-2">
          {outdated.map((img) => (
            <li key={img.image} className="truncate py-0.5 font-mono text-xs text-muted-foreground" title={img.image}>
              {img.image}
            </li>
          ))}
        </ul>
        <div className="border-t border-border p-2">
          <Button
            className="h-8 w-full gap-1.5 active:scale-[0.97]"
            disabled={disabled || pending}
            onClick={() => {
              setOpen(false);
              onUpdate();
            }}
          >
            {pending ? <Spinner /> : <Download size={14} aria-hidden />}
            Pull &amp; redeploy
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
