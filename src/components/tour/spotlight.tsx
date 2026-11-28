"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/**
 * Lightweight spotlight tour: dims the page, cuts out a rounded hole around the current
 * target (found by CSS selector, e.g. `[data-tour="apps"]` or `[data-testid="dock"]`) and shows
 * a popover card next to it with "Step x of n", Back / Next / Skip.
 *
 * Accessibility: the card is a modal dialog (aria-modal, labelled by its title, described by
 * its body), focus is trapped inside it and restored on close, Esc skips, ←/→ step through.
 * Under prefers-reduced-motion the hole jumps instead of gliding and scrolling is instant.
 */

export interface SpotlightStep {
  /** CSS selector of the element to highlight. Missing/hidden targets get a centred card. */
  target: string;
  title: string;
  body: string;
  /** Extra space around the target (px). Default 8. */
  padding?: number;
  /** Corner radius of the hole (px). Default 20. */
  radius?: number;
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const MARGIN = 12;
const CARD_WIDTH = 340;
const CARD_SPACE = 210;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function findTarget(selector: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const list = Array.from(document.querySelectorAll<HTMLElement>(selector));
  // First one that is actually rendered (display:none copies have no client rects).
  return list.find((el) => el.getClientRects().length > 0) ?? null;
}

function measure(el: HTMLElement | null, padding: number): Rect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return { top: r.top - padding, left: r.left - padding, width: r.width + padding * 2, height: r.height + padding * 2 };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return a === b;
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export function Spotlight({
  steps,
  open,
  onClose,
}: {
  steps: SpotlightStep[];
  open: boolean;
  /** `completed` is true when the user reached the end (Done), false on Skip / Esc. */
  onClose: (completed: boolean) => void;
}) {
  if (!open || steps.length === 0 || typeof document === "undefined") return null;
  return createPortal(<SpotlightOverlay steps={steps} onClose={onClose} />, document.body);
}

function SpotlightOverlay({ steps, onClose }: { steps: SpotlightStep[]; onClose: (completed: boolean) => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  // False until the first measurement (avoids a one-frame full-screen dim before the hole).
  const [measured, setMeasured] = useState(false);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const ids = useId();
  const titleId = `${ids}-title`;
  const bodyId = `${ids}-body`;

  const step = steps[index];
  const last = index === steps.length - 1;
  const padding = step.padding ?? 8;
  const radius = step.radius ?? 20;

  // Remember and restore focus around the tour.
  useEffect(() => {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      restoreFocus.current?.focus?.({ preventScroll: true });
    };
  }, []);

  // Track the target: scroll it into view, then follow resizes/scrolls/layout shifts.
  useLayoutEffect(() => {
    const el = findTarget(step.target);
    const reduced = prefersReducedMotion();
    el?.scrollIntoView({ block: "center", inline: "nearest", behavior: reduced ? "auto" : "smooth" });

    let raf = 0;
    let frames = 0;
    const update = () => {
      const next = measure(findTarget(step.target), padding);
      setRect((prev) => (sameRect(prev, next) ? prev : next));
      setViewport((v) => (v.w === window.innerWidth && v.h === window.innerHeight ? v : { w: window.innerWidth, h: window.innerHeight }));
      setMeasured(true);
    };
    // Follow the smooth scroll for ~0.6s, then rely on events.
    const loop = () => {
      update();
      if (frames++ < 40) raf = window.requestAnimationFrame(loop);
    };
    raf = window.requestAnimationFrame(loop);
    const onChange = () => update();
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(onChange) : null;
    if (el) ro?.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
      ro?.disconnect();
    };
  }, [step.target, padding]);

  // Focus the primary button whenever the step changes.
  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [index]);

  const go = useCallback(
    (next: number) => {
      if (next >= steps.length) {
        onClose(true);
        return;
      }
      setIndex(Math.max(0, next));
    },
    [steps.length, onClose],
  );

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(false);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      go(index + 1);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(index - 1);
      return;
    }
    if (e.key === "Tab") {
      // Focus trap: cycle through the card's buttons.
      const focusables = Array.from(cardRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const lastEl = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  // Card placement: below the hole when there's room, else above, else centred.
  const vw = viewport.w || (typeof window !== "undefined" ? window.innerWidth : 1024);
  const vh = viewport.h || (typeof window !== "undefined" ? window.innerHeight : 768);
  const width = Math.min(CARD_WIDTH, vw - MARGIN * 2);
  let cardStyle: CSSProperties;
  if (rect) {
    const left = Math.min(Math.max(rect.left + rect.width / 2 - width / 2, MARGIN), vw - width - MARGIN);
    const below = vh - (rect.top + rect.height);
    if (below >= CARD_SPACE) cardStyle = { top: rect.top + rect.height + MARGIN, left, width };
    else if (rect.top >= CARD_SPACE) cardStyle = { bottom: vh - rect.top + MARGIN, left, width };
    else cardStyle = { top: Math.max(MARGIN, vh / 2 - 100), left: (vw - width) / 2, width };
  } else {
    cardStyle = { top: Math.max(MARGIN, vh / 2 - 100), left: (vw - width) / 2, width };
  }

  return (
    <div className="fixed inset-0 z-[100]" onKeyDown={onKeyDown}>
      {/* Click shield: the page stays visible but inert to the pointer while touring. */}
      <div aria-hidden className={cn("absolute inset-0", rect || !measured ? "bg-transparent" : "bg-black/60")} />
      {rect ? (
        <div
          aria-hidden
          className="pointer-events-none absolute ring-2 ring-white/70 transition-[top,left,width,height] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            borderRadius: radius,
            boxShadow: "0 0 0 200vmax rgb(0 0 0 / 0.62)",
          }}
        />
      ) : null}

      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        data-testid="tour-spotlight"
        data-step={index + 1}
        className={cn(
          "glass-strong absolute rounded-2xl p-4 text-left text-white animate-in fade-in-0 duration-200 motion-reduce:animate-none",
          !measured && "opacity-0",
        )}
        style={cardStyle}
      >
        <p className="text-xs text-white/60 tabular-nums" aria-live="polite">
          Step {index + 1} of {steps.length}
        </p>
        <h2 id={titleId} className="mt-1 text-base font-semibold tracking-tight">
          {step.title}
        </h2>
        <p id={bodyId} className="mt-1 text-sm text-pretty text-white/75">
          {step.body}
        </p>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onClose(false)}
            data-testid="tour-skip"
            className="mr-auto inline-flex min-h-11 items-center rounded-full px-3 text-sm text-white/70 outline-none transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:ring-3 focus-visible:ring-white/40 md:min-h-9"
          >
            Skip tour
          </button>
          {index > 0 ? (
            <button
              type="button"
              onClick={() => go(index - 1)}
              data-testid="tour-back"
              className="inline-flex min-h-11 items-center rounded-full px-3.5 text-sm font-medium text-white outline-none transition-colors duration-150 hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white/40 md:min-h-9"
            >
              Back
            </button>
          ) : null}
          <button
            ref={nextRef}
            type="button"
            onClick={() => go(index + 1)}
            data-testid="tour-next"
            className="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-sm font-medium text-black outline-none transition-[background-color,scale] duration-150 ease-standard hover:bg-white/90 focus-visible:ring-3 focus-visible:ring-white/60 active:scale-[0.97] md:min-h-9"
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
