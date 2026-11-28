"use client";

import { useState, type ComponentProps, type KeyboardEvent } from "react";
import { Eye, EyeOff } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type PasswordInputProps = Omit<ComponentProps<"input">, "type"> & {
  /** Show a "Caps Lock is on" hint under the field while it has focus. Default true. */
  capsLockHint?: boolean;
  /** Extra classes for the show/hide button (e.g. light icons on the auth glass). */
  toggleClassName?: string;
  /** Extra classes for the Caps Lock hint. */
  hintClassName?: string;
  /** Classes for the outer wrapper. */
  wrapperClassName?: string;
};

/**
 * shadcn Input for passwords with a trailing show/hide toggle and an optional Caps Lock hint.
 * All input props (id, name, autoComplete, aria-*, ref…) go to the <input>, so labels and
 * password managers keep working. The toggle never steals focus from the input on click.
 */
export function PasswordInput({
  className,
  capsLockHint = true,
  toggleClassName,
  hintClassName,
  wrapperClassName,
  disabled,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  const [capsOn, setCapsOn] = useState(false);
  const hintId = props.id ? `${props.id}-caps` : undefined;

  function readCaps(e: KeyboardEvent<HTMLInputElement>) {
    if (!capsLockHint || typeof e.getModifierState !== "function") return;
    setCapsOn(e.getModifierState("CapsLock"));
  }

  return (
    <div className={wrapperClassName}>
      <div className="relative">
        <Input
          {...props}
          type={visible ? "text" : "password"}
          disabled={disabled}
          // After `className` so a caller's px-* can't swallow the room for the toggle.
          className={cn(className, "pr-11")}
          onKeyDown={(e) => {
            readCaps(e);
            onKeyDown?.(e);
          }}
          onKeyUp={(e) => {
            readCaps(e);
            onKeyUp?.(e);
          }}
          onBlur={(e) => {
            setCapsOn(false);
            onBlur?.(e);
          }}
        />
        <button
          type="button"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          aria-controls={props.id}
          disabled={disabled}
          // Keep focus (and the caret) in the input when toggling with a pointer.
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setVisible((v) => !v)}
          className={cn(
            "absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50",
            toggleClassName,
          )}
        >
          {visible ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
        </button>
      </div>
      {capsLockHint ? (
        <p
          id={hintId}
          aria-live="polite"
          className={cn("text-xs text-muted-foreground", capsOn ? "mt-1.5" : "sr-only", hintClassName)}
        >
          {capsOn ? "Caps Lock is on" : ""}
        </p>
      ) : null}
    </div>
  );
}
