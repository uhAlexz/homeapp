"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Info, Loader } from "@/components/icons";
import { AUTH_INPUT, AUTH_LABEL } from "@/components/auth/auth-screen";
import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SESSION_EXPIRED_MESSAGE, apiFetch, safeNextPath } from "@/lib/api-client";
import { cn } from "@/lib/utils";

export type LoginNotice = "expired" | "changed" | null;

const NOTICES: Record<Exclude<LoginNotice, null>, string> = {
  expired: SESSION_EXPIRED_MESSAGE,
  changed: "Password changed. Sign in with your new password.",
};

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function lockoutMessage(seconds: number): string {
  if (seconds < 60) return `Too many attempts. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
  const minutes = Math.ceil(seconds / 60);
  return `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

/**
 * Sign-in form. Hydration-safe: the submit button is disabled until both fields have a value
 * in React state, so a pre-hydration click can't fall through to a native form submit.
 * `next` is the page to return to after signing in (validated with safeNextPath).
 */
export function LoginForm({ next, notice = null }: { next?: string | null; notice?: LoginNotice }) {
  const router = useRouter();
  const passwordRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Rate-limit lockout: Sign in stays disabled until `lockedUntil` (epoch ms).
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (lockedUntil === null) return;
    const timer = window.setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= lockedUntil) {
        setLockedUntil(null);
        setError(null);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntil]);

  const remaining = lockedUntil !== null ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  const locked = remaining > 0;

  function clearError() {
    if (error && !locked) setError(null);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (locked || submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await apiFetch<{ ok: true }>("/api/auth/login", {
      method: "POST",
      json: { username: username.trim(), password },
      redirectOn401: false,
    });
    if (res.ok) {
      router.replace(safeNextPath(next));
      router.refresh();
      return;
    }
    setSubmitting(false);
    if (res.status === 429) {
      // Mirrors the Retry-After header (apiFetch doesn't expose headers).
      const retryAfter = (res.data as { retryAfter?: unknown } | null | undefined)?.retryAfter;
      const seconds = typeof retryAfter === "number" && retryAfter > 0 ? Math.ceil(retryAfter) : 60;
      const t = Date.now();
      setNow(t);
      setLockedUntil(t + seconds * 1000);
      setError(lockoutMessage(seconds));
      return;
    }
    setError(res.error || "Sign in failed. Try again.");
    // Most failures are a mistyped password: put the caret back there.
    requestAnimationFrame(() => {
      passwordRef.current?.focus();
      passwordRef.current?.select();
    });
  }

  const noticeText = notice ? NOTICES[notice] : null;

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {noticeText ? (
        <p
          role="status"
          className="flex items-start gap-2 rounded-xl border border-white/10 bg-white/[0.06] px-3.5 py-2.5 text-sm text-pretty text-white/85"
        >
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-white/70" />
          {noticeText}
        </p>
      ) : null}
      <div className="space-y-2">
        <Label htmlFor="login-username" className={AUTH_LABEL}>
          Username
        </Label>
        <Input
          id="login-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          className={AUTH_INPUT}
          value={username}
          aria-invalid={error && !locked ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
          onChange={(e) => {
            setUsername(e.target.value);
            clearError();
          }}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="login-password" className={AUTH_LABEL}>
          Password
        </Label>
        <PasswordInput
          ref={passwordRef}
          id="login-password"
          name="password"
          autoComplete="current-password"
          className={AUTH_INPUT}
          toggleClassName="text-white/55 hover:text-white focus-visible:ring-white/25"
          hintClassName="text-white/70"
          value={password}
          aria-invalid={error && !locked ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
          onChange={(e) => {
            setPassword(e.target.value);
            clearError();
          }}
        />
      </div>
      {error && (
        <p id="login-error" className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className={cn("h-11 w-full rounded-xl text-[15px] active:scale-[0.97] md:text-sm")}
        disabled={submitting || locked || !username || !password}
      >
        {submitting ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
        {submitting ? "Signing in…" : "Sign in"}
        {locked ? (
          <span className="tabular-nums opacity-70" aria-hidden>
            {formatCountdown(remaining)}
          </span>
        ) : null}
      </Button>
    </form>
  );
}
