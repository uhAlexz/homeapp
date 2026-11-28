"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { Info, Loader, Passkey, User } from "@/components/icons";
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

const PASSKEY_FAILED = "That passkey didn't work — try again or use your password.";

const subscribeNoop = () => () => {};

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
 *
 * `account` is the single admin on single-user installs: the form shows a
 * recent-account tile, pre-fills the username and focuses the password field.
 */
export function LoginForm({
  next,
  notice = null,
  account = null,
}: {
  next?: string | null;
  notice?: LoginNotice;
  account?: { username: string } | null;
}) {
  const router = useRouter();
  const passwordRef = useRef<HTMLInputElement>(null);
  const [username, setUsername] = useState(account?.username ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  // Checked client-side: the passkey button renders only when WebAuthn is available.
  const passkeySupported = useSyncExternalStore(subscribeNoop, browserSupportsWebAuthn, () => false);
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

  async function onPasskey() {
    if (passkeyBusy || submitting || locked) return;
    setPasskeyBusy(true);
    setError(null);
    const opts = await apiFetch<{ options: PublicKeyCredentialRequestOptionsJSON }>(
      "/api/auth/passkey/auth/options",
      {
        method: "POST",
        json: username.trim() ? { username: username.trim() } : {},
        redirectOn401: false,
      },
    );
    if (!opts.ok) {
      setPasskeyBusy(false);
      setError(opts.error || "Couldn't start passkey sign-in. Try again.");
      return;
    }
    try {
      const response = await startAuthentication({ optionsJSON: opts.data.options });
      const res = await apiFetch<{ ok: true }>("/api/auth/passkey/auth/verify", {
        method: "POST",
        json: { response },
        redirectOn401: false,
      });
      if (res.ok) {
        router.replace(safeNextPath(next));
        router.refresh();
        return;
      }
      if (res.status === 429) {
        const retryAfter = (res.data as { retryAfter?: unknown } | null | undefined)?.retryAfter;
        const seconds = typeof retryAfter === "number" && retryAfter > 0 ? Math.ceil(retryAfter) : 60;
        const t = Date.now();
        setNow(t);
        setLockedUntil(t + seconds * 1000);
        setError(lockoutMessage(seconds));
      } else {
        setError(res.error || PASSKEY_FAILED);
      }
    } catch (err) {
      // Cancelling the OS prompt (or no matching credential) lands here.
      if (err instanceof Error && err.name === "NotAllowedError") {
        setError("Passkey sign-in was cancelled — try again or use your password.");
      } else {
        setError(PASSKEY_FAILED);
      }
    }
    setPasskeyBusy(false);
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

      {account ? (
        <div
          data-testid="login-account"
          className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/25 px-3.5 py-3"
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-[22%] border border-white/10 bg-white/[0.08]">
            <User aria-hidden className="size-5 text-white/85" />
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-sm font-medium text-white">{account.username}</span>
            <span className="block text-xs text-white/60">Your account</span>
          </span>
        </div>
      ) : null}

      {passkeySupported ? (
        <div className="space-y-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => void onPasskey()}
            disabled={submitting || passkeyBusy || locked}
            className={cn(
              "h-11 w-full rounded-xl border-white/15 bg-white/[0.04] text-[15px] text-white hover:bg-white/10 hover:text-white active:scale-[0.97] md:text-sm",
            )}
            data-testid="login-passkey"
          >
            {passkeyBusy ? (
              <Loader aria-hidden className="size-4 animate-spin" />
            ) : (
              <Passkey aria-hidden className="size-4" />
            )}
            {passkeyBusy ? "Follow the prompt on your device…" : "Sign in with a passkey"}
          </Button>
          <div className="flex items-center gap-3" aria-hidden>
            <span className="h-px flex-1 bg-white/10" />
            <span className="text-xs text-white/50">or</span>
            <span className="h-px flex-1 bg-white/10" />
          </div>
        </div>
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
          autoFocus={!account}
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
          autoFocus={Boolean(account)}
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
        disabled={submitting || passkeyBusy || locked || !username || !password}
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
