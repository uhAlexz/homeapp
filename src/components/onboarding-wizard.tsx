"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo, LogoIcon } from "@/components/logo";
import { cn } from "@/lib/utils";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  DEFAULT_SLOGAN,
  DEFAULT_TITLE,
  LOGO_PRESET_LABELS,
  LOGO_PRESETS,
} from "@/lib/constants";

const STEPS = ["Account", "Make it yours", "Done"] as const;

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;

export function OnboardingWizard() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [slogan, setSlogan] = useState(DEFAULT_SLOGAN);
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [customHex, setCustomHex] = useState("");
  const [logoPreset, setLogoPreset] = useState<string>("house");
  const [loginMessage, setLoginMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function validateStep(): string | null {
    if (step === 0) {
      const u = username.trim().toLowerCase();
      if (!USERNAME_RE.test(u)) {
        return "Username must be 3-32 characters: lowercase letters, numbers, _ or -.";
      }
      if (password.length < 10) return "Password must be at least 10 characters.";
      if (password !== confirm) return "Passwords do not match.";
      return null;
    }
    if (step === 1) {
      if (!title.trim()) return "Give your Home a title.";
      if (title.trim().length > 40) return "Title must be 40 characters or fewer.";
      if (slogan.length > 120) return "Slogan must be 120 characters or fewer.";
      if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return "Accent must be a hex color like #F2B544.";
      return null;
    }
    return null;
  }

  function next() {
    const err = validateStep();
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function finish() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          password,
          title: title.trim(),
          slogan: slogan.trim(),
          accent,
          logoPreset,
          loginMessage: loginMessage.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Setup failed. Try again.");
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
    <div className="glass w-full max-w-lg rounded-[16px] p-6 sm:p-8">
      <div className="mb-6 flex items-center gap-3">
        <Logo logoType="preset" logoPreset={logoPreset} accent={accent} size="lg" />
        <div>
          <h1 className="font-display text-xl font-semibold text-foreground">
            Set up your Home
          </h1>
          <p className="text-sm text-muted-foreground">
            Create the admin account and make it yours.
          </p>
        </div>
      </div>

      <ol className="mb-6 flex items-center gap-2" aria-label="Setup steps">
        {STEPS.map((label, i) => (
          <li key={label} className="flex flex-1 items-center gap-2">
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs",
                i < step && "border-primary/50 bg-primary/15 text-primary",
                i === step && "border-primary bg-primary text-primary-foreground",
                i > step && "border-border text-muted-foreground",
              )}
            >
              {i < step ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span
              className={cn(
                "truncate text-xs",
                i === step ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {label}
            </span>
            {i < STEPS.length - 1 && <span className="h-px flex-1 bg-border" />}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ob-username">Username</Label>
            <Input
              id="ob-username"
              autoComplete="username"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ob-password">Password</Label>
            <Input
              id="ob-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ob-confirm">Confirm password</Label>
            <Input
              id="ob-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && next()}
            />
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ob-title">Title</Label>
              <Input
                id="ob-title"
                value={title}
                maxLength={40}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ob-slogan">Slogan</Label>
              <Input
                id="ob-slogan"
                value={slogan}
                maxLength={120}
                onChange={(e) => setSlogan(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Accent</Label>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  title={p.name}
                  aria-label={`Accent ${p.name}`}
                  onClick={() => {
                    setAccent(p.value);
                    setCustomHex("");
                  }}
                  className={cn(
                    "size-8 rounded-full border transition-colors",
                    accent === p.value
                      ? "border-foreground/70 ring-2 ring-foreground/30"
                      : "border-white/15 hover:border-white/40",
                  )}
                  style={{ backgroundColor: p.value }}
                />
              ))}
              <div className="relative ml-1">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  #
                </span>
                <Input
                  value={customHex}
                  onChange={(e) => {
                    const v = e.target.value.replace(/[^0-9a-fA-F]/g, "").slice(0, 6);
                    setCustomHex(v);
                    setAccent(v ? `#${v}`.toUpperCase() : DEFAULT_ACCENT);
                  }}
                  placeholder="custom"
                  className="h-8 w-28 pl-6 text-xs"
                  aria-label="Custom accent color"
                />
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Logo</Label>
            <div className="grid grid-cols-6 gap-2">
              {LOGO_PRESETS.map((p) => (
                <button
                  key={p}
                  type="button"
                  title={LOGO_PRESET_LABELS[p]}
                  aria-label={`Logo ${LOGO_PRESET_LABELS[p]}`}
                  aria-pressed={logoPreset === p}
                  onClick={() => setLogoPreset(p)}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-lg border text-muted-foreground transition-colors",
                    logoPreset === p
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border hover:border-foreground/40 hover:text-foreground",
                  )}
                >
                  <span className="size-5">
                    <LogoIcon preset={p} />
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ob-login-message">Login message</Label>
            <Input
              id="ob-login-message"
              value={loginMessage}
              maxLength={200}
              onChange={(e) => setLoginMessage(e.target.value)}
              placeholder="Optional note shown on the login screen"
            />
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-4">
          <dl className="space-y-3 rounded-xl border border-border bg-background/40 p-4 text-sm">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Account</dt>
              <dd className="truncate text-foreground">{username.trim().toLowerCase()}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Title</dt>
              <dd className="flex items-center gap-2 text-foreground">
                <span
                  className="inline-block size-3 rounded-full border border-white/20"
                  style={{ backgroundColor: accent }}
                />
                {title.trim()}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted-foreground">Logo</dt>
              <dd className="text-foreground">{LOGO_PRESET_LABELS[logoPreset as keyof typeof LOGO_PRESET_LABELS] ?? logoPreset}</dd>
            </div>
          </dl>
          <p className="text-sm text-muted-foreground">
            You can change all of this later in Settings.
          </p>
        </div>
      )}

      {error && (
        <p className="mt-4 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <div className="mt-6 flex items-center justify-between">
        <Button
          variant="ghost"
          onClick={() => {
            setError(null);
            setStep((s) => Math.max(s - 1, 0));
          }}
          disabled={step === 0 || submitting}
          className={step === 0 ? "invisible" : ""}
        >
          Back
        </Button>
        {step < STEPS.length - 1 ? (
          <Button onClick={next}>Continue</Button>
        ) : (
          <Button onClick={finish} disabled={submitting}>
            {submitting ? "Setting up…" : "Finish setup"}
          </Button>
        )}
      </div>
    </div>
  );
}
