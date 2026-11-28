"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AUTH_GLASS, AUTH_INPUT, AUTH_LABEL } from "@/components/auth/auth-screen";
import { Check, Loader, LogoGlyph } from "@/components/icons";
import { Logo } from "@/components/logo";
import { PasswordInput } from "@/components/password-input";
import { apiFetch } from "@/lib/api-client";
import { WallpaperPreview, WallpaperSwatch } from "@/components/settings/wallpaper-swatch";
import { useHydrated } from "@/components/settings/use-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Wallpaper } from "@/components/wallpaper";
import { cn } from "@/lib/utils";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  DEFAULT_SLOGAN,
  DEFAULT_TITLE,
  LOGO_PRESET_LABELS,
  LOGO_PRESETS,
  WALLPAPER_LABELS,
  type LogoPreset,
  type WallpaperId,
} from "@/lib/constants";
import { WALLPAPER_PRESETS } from "@/lib/wallpapers";

const STEPS = ["Account", "Make it yours", "Done"] as const;

const COPY = [
  { title: "Set up your Home", sub: "Create the admin account. You'll use it to sign in." },
  { title: "Make it yours", sub: "Name your Home and pick a look. You can change all of this later." },
  { title: "You're all set", sub: "Here's your Home. Finish setup to start using it." },
] as const;

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const MIN_PASSWORD = 10;

const USERNAME_HINT = "3–32 characters: lowercase letters, numbers, _ or -";
const PASSWORD_HINT = "At least 10 characters";

type AccountField = "username" | "password" | "confirm";
type FieldErrors = Partial<Record<AccountField, string>>;

/** Helper line under an auth field: the hint, or the error in its place. */
function FieldNote({ id, error, hint }: { id: string; error?: string; hint?: ReactNode }) {
  if (error) {
    return (
      <p id={id} className="text-[13px] text-destructive">
        {error}
      </p>
    );
  }
  if (!hint) return null;
  return (
    <p id={id} className="text-xs text-white/55">
      {hint}
    </p>
  );
}

function Stepper({ step }: { step: number }) {
  return (
    <ol aria-label="Setup steps" className="flex flex-wrap items-center justify-center gap-1.5">
      {STEPS.map((label, i) => {
        const done = i < step;
        const active = i === step;
        return (
          <li
            key={label}
            aria-current={active ? "step" : undefined}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-full pr-3 pl-1 text-xs font-medium transition-colors duration-200",
              active ? "bg-white text-black" : done ? "bg-white/15 text-white" : "bg-white/[0.06] text-white/50",
            )}
          >
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full text-[11px] tabular-nums",
                active ? "bg-black text-white" : done ? "bg-white text-black" : "bg-white/10",
              )}
            >
              {done ? <Check aria-hidden className="size-3" /> : i + 1}
            </span>
            {label}
            {done ? <span className="sr-only"> (done)</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function Summary({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <dt className="text-white/60">{label}</dt>
      <dd className="flex min-w-0 items-center gap-2 truncate text-white">{children}</dd>
    </div>
  );
}

export function OnboardingWizard({ initialWallpaper }: { initialWallpaper: WallpaperId }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [step, setStep] = useState(0);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [slogan, setSlogan] = useState(DEFAULT_SLOGAN);
  const [accent, setAccent] = useState<string>(DEFAULT_ACCENT);
  const [logoPreset, setLogoPreset] = useState<string>("house");
  const [wallpaper, setWallpaper] = useState<WallpaperId>(initialWallpaper);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const shownStep = useRef(step);

  // Move focus to the new step's heading so screen readers announce it (not on first mount,
  // where the username field has autofocus).
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    headingRef.current?.focus();
  }, [step]);

  function validateAccount(): FieldErrors {
    const errors: FieldErrors = {};
    const u = username.trim().toLowerCase();
    if (!u) errors.username = "Enter a username.";
    else if (!USERNAME_RE.test(u)) {
      errors.username = "Username must be 3–32 characters: lowercase letters, numbers, _ or -.";
    }
    if (!password) errors.password = "Enter a password.";
    else if (password.length < MIN_PASSWORD) {
      const missing = MIN_PASSWORD - password.length;
      errors.password = `Password must be at least ${MIN_PASSWORD} characters. Add ${missing} more.`;
    }
    if (!confirm) errors.confirm = "Re-enter the password to confirm it.";
    else if (password !== confirm) errors.confirm = "Passwords don't match. Re-enter the password to confirm it.";
    return errors;
  }

  function validateLook(): string | null {
    if (!title.trim()) return "Give your Home a title.";
    if (title.trim().length > 40) return "Title must be 40 characters or fewer.";
    if (slogan.length > 120) return "Slogan must be 120 characters or fewer.";
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return "Accent must be a hex color like #FAFAFA.";
    return null;
  }

  function next() {
    if (step === 0) {
      const errors = validateAccount();
      setFieldErrors(errors);
      const firstInvalid = errors.username
        ? usernameRef
        : errors.password
          ? passwordRef
          : errors.confirm
            ? confirmRef
            : null;
      if (firstInvalid) {
        firstInvalid.current?.focus();
        return;
      }
    }
    if (step === 1) {
      const err = validateLook();
      if (err) {
        setError(err);
        if (!title.trim() || title.trim().length > 40) titleRef.current?.focus();
        return;
      }
    }
    setError(null);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  function clearFieldError(field: AccountField) {
    if (fieldErrors[field]) setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  const passwordsMatch = confirm.length > 0 && password.length > 0 && confirm === password;

  function onEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      next();
    }
  }

  async function finish() {
    setSubmitting(true);
    setError(null);
    const res = await apiFetch<{ ok: true }>("/api/onboarding", {
      method: "POST",
      json: {
        username: username.trim().toLowerCase(),
        password,
        title: title.trim(),
        slogan: slogan.trim(),
        accent,
        logoPreset,
        loginMessage: "",
      },
      redirectOn401: false,
    });
    if (!res.ok) {
      setSubmitting(false);
      if (res.status === 409) {
        toast.error("Home is already set up. Sign in instead.");
        router.push("/login");
        return;
      }
      setError(
        res.status >= 500
          ? "Setup didn't finish. Try again in a moment."
          : res.error || "Setup failed. Try again.",
      );
      return;
    }
    // The onboarding API doesn't take a wallpaper; we're signed in now, so save it via settings.
    if (wallpaper !== initialWallpaper) {
      const saved = await apiFetch("/api/settings", {
        method: "PATCH",
        json: { loginBackgroundPreset: wallpaper },
        redirectOn401: false,
      });
      if (!saved.ok) toast.error("Your wallpaper didn't save. You can change it in Settings.");
    }
    router.push("/");
    router.refresh();
  }

  const copy = COPY[step] ?? COPY[0];

  return (
    <>
      <Wallpaper value={`preset:${wallpaper}`} />
      <div className="flex w-full max-w-[440px] flex-col items-center text-center">
        <Logo
          logoType="preset"
          logoPreset={logoPreset}
          accent={accent}
          size="lg"
          className="size-16 rounded-[22%] shadow-[0_12px_40px_-12px_rgb(0_0_0/0.8)]"
        />
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mt-6 text-3xl font-semibold tracking-tight text-balance text-white outline-none"
        >
          {copy.title}
        </h1>
        <p className="mt-2 text-sm text-pretty text-white/70">{copy.sub}</p>

        <div className="mt-6">
          <Stepper step={step} />
        </div>

        <div className={cn(AUTH_GLASS, "mt-6 w-full p-5 text-left sm:p-6")}>
          {step === 0 && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="ob-username" className={AUTH_LABEL}>
                  Username
                </Label>
                <Input
                  ref={usernameRef}
                  id="ob-username"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  maxLength={32}
                  className={AUTH_INPUT}
                  value={username}
                  aria-invalid={fieldErrors.username ? true : undefined}
                  aria-describedby="ob-username-note"
                  onChange={(e) => {
                    setUsername(e.target.value);
                    clearFieldError("username");
                  }}
                  onKeyDown={onEnter}
                  placeholder="Choose a username…"
                />
                <FieldNote id="ob-username-note" error={fieldErrors.username} hint={USERNAME_HINT} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ob-password" className={AUTH_LABEL}>
                  Password
                </Label>
                <PasswordInput
                  ref={passwordRef}
                  id="ob-password"
                  name="new-password"
                  autoComplete="new-password"
                  className={AUTH_INPUT}
                  toggleClassName="text-white/55 hover:text-white focus-visible:ring-white/25"
                  hintClassName="text-white/70"
                  value={password}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby="ob-password-note"
                  onChange={(e) => {
                    setPassword(e.target.value);
                    clearFieldError("password");
                  }}
                  onKeyDown={onEnter}
                />
                <FieldNote id="ob-password-note" error={fieldErrors.password} hint={PASSWORD_HINT} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ob-confirm" className={AUTH_LABEL}>
                  Confirm password
                </Label>
                <PasswordInput
                  ref={confirmRef}
                  id="ob-confirm"
                  name="confirm-password"
                  autoComplete="new-password"
                  className={AUTH_INPUT}
                  toggleClassName="text-white/55 hover:text-white focus-visible:ring-white/25"
                  hintClassName="text-white/70"
                  value={confirm}
                  aria-invalid={fieldErrors.confirm ? true : undefined}
                  aria-describedby={fieldErrors.confirm || passwordsMatch ? "ob-confirm-note" : undefined}
                  onChange={(e) => {
                    setConfirm(e.target.value);
                    clearFieldError("confirm");
                  }}
                  onKeyDown={onEnter}
                />
                <div aria-live="polite">
                  <FieldNote
                    id="ob-confirm-note"
                    error={fieldErrors.confirm}
                    hint={
                      passwordsMatch ? (
                        <span className="inline-flex items-center gap-1">
                          <Check aria-hidden className="size-3" />
                          Passwords match
                        </span>
                      ) : null
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ob-title" className={AUTH_LABEL}>
                    Title
                  </Label>
                  <Input
                    ref={titleRef}
                    id="ob-title"
                    value={title}
                    aria-invalid={error && !title.trim() ? true : undefined}
                    aria-describedby={error ? "ob-error" : undefined}
                    maxLength={40}
                    autoComplete="off"
                    className={AUTH_INPUT}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      if (error) setError(null);
                    }}
                    onKeyDown={onEnter}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ob-slogan" className={AUTH_LABEL}>
                    Slogan
                  </Label>
                  <Input
                    id="ob-slogan"
                    value={slogan}
                    maxLength={120}
                    autoComplete="off"
                    className={AUTH_INPUT}
                    onChange={(e) => setSlogan(e.target.value)}
                    onKeyDown={onEnter}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <p className={AUTH_LABEL}>Wallpaper</p>
                <div role="group" aria-label="Wallpaper" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {WALLPAPER_PRESETS.map((p) => (
                    <WallpaperSwatch
                      key={p.id}
                      label={p.name}
                      selected={wallpaper === p.id}
                      onSelect={() => setWallpaper(p.id)}
                    >
                      <WallpaperPreview preset={p.id} />
                    </WallpaperSwatch>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <p className={AUTH_LABEL}>Logo</p>
                <div role="group" aria-label="Logo" className="grid grid-cols-6 gap-2">
                  {LOGO_PRESETS.map((p) => {
                    const selected = logoPreset === p;
                    const name = LOGO_PRESET_LABELS[p as LogoPreset];
                    return (
                      <button
                        key={p}
                        type="button"
                        title={name}
                        aria-label={`Logo ${name}`}
                        aria-pressed={selected}
                        onClick={() => setLogoPreset(p)}
                        className={cn(
                          "flex aspect-square min-h-11 items-center justify-center rounded-xl border transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-white/30",
                          selected
                            ? "border-white bg-white text-black"
                            : "border-white/10 bg-black/20 text-white/70 hover:bg-white/10 hover:text-white",
                        )}
                      >
                        <LogoGlyph preset={p} aria-hidden className="size-5" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <p className={AUTH_LABEL}>Logo color</p>
                <div role="group" aria-label="Logo color" className="flex flex-wrap items-center gap-3">
                  {ACCENT_PRESETS.map((p) => {
                    const selected = accent === p.value;
                    return (
                      <button
                        key={p.value}
                        type="button"
                        title={p.name}
                        aria-label={`Accent ${p.name}`}
                        aria-pressed={selected}
                        onClick={() => setAccent(p.value)}
                        className={cn(
                          "relative size-7 rounded-full border border-white/20 outline-2 outline-offset-2 transition-[outline-color] duration-150 after:absolute after:-inset-2 focus-visible:ring-3 focus-visible:ring-white/30",
                          selected ? "outline-white" : "outline-transparent hover:border-white/50",
                        )}
                        style={{ backgroundColor: p.value }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <dl className="divide-y divide-white/10 rounded-xl border border-white/10 bg-black/25 text-sm">
                <Summary label="Account">{username.trim().toLowerCase()}</Summary>
                <Summary label="Title">
                  <span className="truncate">{title.trim()}</span>
                </Summary>
                <Summary label="Wallpaper">{WALLPAPER_LABELS[wallpaper]}</Summary>
                <Summary label="Logo">
                  <Logo logoType="preset" logoPreset={logoPreset} accent={accent} size="sm" />
                  {LOGO_PRESET_LABELS[logoPreset as LogoPreset] ?? logoPreset}
                </Summary>
              </dl>
              <p className="text-sm text-white/60">You can change all of this later in Settings.</p>
            </div>
          )}

          {error && (
            <p id="ob-error" className="mt-4 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}

          <div className="mt-6 flex items-center gap-2">
            {step > 0 ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setError(null);
                  setStep((s) => Math.max(s - 1, 0));
                }}
                disabled={submitting}
                className="h-11 rounded-xl px-4 text-white/80 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
              >
                Back
              </Button>
            ) : null}
            {step < STEPS.length - 1 ? (
              <Button
                type="button"
                onClick={next}
                disabled={!hydrated}
                className="h-11 flex-1 rounded-xl text-[15px] active:scale-[0.97] md:text-sm"
              >
                Continue
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => void finish()}
                disabled={submitting}
                className="h-11 flex-1 rounded-xl text-[15px] active:scale-[0.97] md:text-sm"
              >
                {submitting ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
                {submitting ? "Setting up…" : "Finish setup"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
