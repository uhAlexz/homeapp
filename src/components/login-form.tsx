"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader } from "@/components/icons";
import { AUTH_INPUT, AUTH_LABEL } from "@/components/auth/auth-screen";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Sign-in form. Hydration-safe: the submit button is disabled until both fields have a value
 * in React state, so a pre-hydration click can't fall through to a native form submit.
 */
export function LoginForm() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Sign in failed. Try again.");
        setSubmitting(false);
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error. Try again.");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="login-username" className={AUTH_LABEL}>
          Username
        </Label>
        <Input
          id="login-username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          className={AUTH_INPUT}
          value={username}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setUsername(e.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="login-password" className={AUTH_LABEL}>
          Password
        </Label>
        <Input
          id="login-password"
          type="password"
          autoComplete="current-password"
          className={AUTH_INPUT}
          value={password}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
          onChange={(e) => setPassword(e.target.value)}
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
        disabled={submitting || !username || !password}
      >
        {submitting ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
        {submitting ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
