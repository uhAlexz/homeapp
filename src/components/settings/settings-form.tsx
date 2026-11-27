"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Logo, LogoIcon } from "@/components/logo";
import { presetBackgroundStyle } from "@/components/auth/auth-backdrop";
import { parseLoginBackground } from "@/lib/login-background";
import { cn } from "@/lib/utils";
import {
  ACCENT_PRESETS,
  APP_VERSION,
  LOGIN_BG_LABELS,
  LOGIN_BG_PRESETS,
  LOGO_PRESET_LABELS,
  LOGO_PRESETS,
} from "@/lib/constants";
import type { LogoPreset, LoginBgPreset } from "@/lib/constants";

export interface SettingsFormData {
  title: string;
  slogan: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  hasLogoUpload: boolean;
  loginBackground: string;
  loginMessage: string;
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-4 border-b border-border py-8 md:grid-cols-[200px_minmax(0,1fr)] md:gap-10">
      <div className="space-y-1">
        <h2 className="text-base font-medium text-foreground">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0 space-y-5">{children}</div>
    </section>
  );
}

function Field({
  label,
  htmlFor,
  children,
  hint,
}: {
  label: string;
  htmlFor?: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

async function uploadFile(url: string, file: File): Promise<string | null> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(url, { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) return data.error ?? "Upload failed";
  return null;
}

function isImageFile(file: File): boolean {
  return ["image/png", "image/jpeg", "image/webp"].includes(file.type);
}

export function SettingsForm({
  settings,
  demoMode,
}: {
  settings: SettingsFormData;
  demoMode: boolean;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(settings.title);
  const [slogan, setSlogan] = useState(settings.slogan);
  const [accent, setAccent] = useState(settings.accent);
  const [customHex, setCustomHex] = useState("");
  const [logoType, setLogoType] = useState<"preset" | "upload">(settings.logoType);
  const [logoPreset, setLogoPreset] = useState<string>(settings.logoPreset ?? "house");
  const [loginMessage, setLoginMessage] = useState(settings.loginMessage);
  const [loginBg, setLoginBg] = useState(settings.loginBackground);
  const [savingBranding, setSavingBranding] = useState(false);
  const [savingLogin, setSavingLogin] = useState(false);
  const [uploading, setUploading] = useState<"logo" | "background" | null>(null);

  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const bgInputRef = useRef<HTMLInputElement>(null);

  const accentIsCustom = !ACCENT_PRESETS.some((p) => p.value.toUpperCase() === accent.toUpperCase());
  const bgParsed = parseLoginBackground(loginBg);

  async function patchSettings(patch: Record<string, unknown>) {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      toast.error(data.error ?? "Could not save settings");
      return false;
    }
    toast.success("Settings saved");
    router.refresh();
    return true;
  }

  async function saveBranding() {
    setSavingBranding(true);
    try {
      const patch: Record<string, unknown> = {
        title: title.trim(),
        slogan: slogan.trim(),
        accent,
      };
      if (logoType === "preset") patch.logoPreset = logoPreset;
      await patchSettings(patch);
    } finally {
      setSavingBranding(false);
    }
  }

  async function saveLoginScreen() {
    setSavingLogin(true);
    try {
      const patch: Record<string, unknown> = { loginMessage: loginMessage.trim() };
      if (bgParsed.kind === "preset") {
        patch.loginBackgroundPreset = bgParsed.name;
      }
      await patchSettings(patch);
    } finally {
      setSavingLogin(false);
    }
  }

  async function handleLogoFile(file: File | undefined) {
    if (!file) return;
    if (!isImageFile(file)) {
      toast.error("Only PNG, JPEG and WebP images are allowed");
      return;
    }
    if (file.size > 1024 * 1024) {
      toast.error("Image must be 1 MB or smaller");
      return;
    }
    setUploading("logo");
    try {
      const err = await uploadFile("/api/settings/logo", file);
      if (err) {
        toast.error(err);
        return;
      }
      setLogoType("upload");
      toast.success("Logo updated");
      router.refresh();
    } finally {
      setUploading(null);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  }

  async function handleBgFile(file: File | undefined) {
    if (!file) return;
    if (!isImageFile(file)) {
      toast.error("Only PNG, JPEG and WebP images are allowed");
      return;
    }
    if (file.size > 1024 * 1024) {
      toast.error("Image must be 1 MB or smaller");
      return;
    }
    setUploading("background");
    try {
      const err = await uploadFile("/api/settings/login-background", file);
      if (err) {
        toast.error(err);
        return;
      }
      toast.success("Login background updated");
      router.refresh();
    } finally {
      setUploading(null);
      if (bgInputRef.current) bgInputRef.current.value = "";
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError(null);
    if (pw.next.length < 10) {
      setPwError("New password must be at least 10 characters.");
      return;
    }
    if (pw.next !== pw.confirm) {
      setPwError("New passwords do not match.");
      return;
    }
    setPwSaving(true);
    try {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: pw.current,
          newPassword: pw.next,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setPwError(data.error ?? "Could not change password");
        return;
      }
      toast.success("Password updated. Sign in again.");
      router.push("/login");
      router.refresh();
    } finally {
      setPwSaving(false);
    }
  }

  const previewLogoType = logoType === "upload" && settings.hasLogoUpload ? "upload" : "preset";

  return (
    <div className="space-y-2">
      <header className="pb-4">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">
          Settings
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Make Home yours. Changes apply across the app.
        </p>
      </header>

      <Section title="Branding" description="Name, slogan, accent color and logo.">
        <div className="flex items-center gap-4">
          <Logo
            logoType={previewLogoType}
            logoPreset={logoPreset}
            accent={accent}
            size="lg"
          />
          <p className="text-sm text-muted-foreground">
            This is how your Home appears in the sidebar, on the login screen and as the app icon.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Title" htmlFor="set-title">
            <Input
              id="set-title"
              value={title}
              maxLength={40}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <Field label="Slogan" htmlFor="set-slogan">
            <Input
              id="set-slogan"
              value={slogan}
              maxLength={120}
              onChange={(e) => setSlogan(e.target.value)}
            />
          </Field>
        </div>

        <Field label="Accent" hint="Used for buttons, focus rings and the lit-window glow.">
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
                  accent.toUpperCase() === p.value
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
                  setAccent(v ? `#${v}`.toUpperCase() : ACCENT_PRESETS[0].value);
                }}
                placeholder="custom"
                className="h-8 w-28 pl-6 text-xs"
                aria-label="Custom accent color"
              />
            </div>
            {accentIsCustom && customHex.length === 6 && (
              <span className="text-xs text-muted-foreground">{accent}</span>
            )}
          </div>
        </Field>

        <Field label="Logo">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-border p-0.5">
              {(["preset", "upload"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setLogoType(t)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-sm transition-colors",
                    logoType === t
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t === "preset" ? "Preset" : "Upload"}
                </button>
              ))}
            </div>
            {logoType === "preset" ? (
              <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
                {LOGO_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    title={LOGO_PRESET_LABELS[p as LogoPreset]}
                    aria-label={`Logo ${LOGO_PRESET_LABELS[p as LogoPreset]}`}
                    aria-pressed={logoPreset === p}
                    onClick={() => setLogoPreset(p)}
                    className={cn(
                      "flex aspect-square items-center justify-center rounded-lg border transition-colors",
                      logoPreset === p
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                    )}
                  >
                    <span className="size-4">
                      <LogoIcon preset={p} />
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleLogoFile(e.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploading === "logo"}
                  onClick={() => logoInputRef.current?.click()}
                >
                  {uploading === "logo" ? "Uploading…" : "Choose image"}
                </Button>
                <span className="text-xs text-muted-foreground">
                  PNG, JPEG or WebP, up to 1 MB. No SVG.
                </span>
              </div>
            )}
          </div>
        </Field>

        <div>
          <Button onClick={() => void saveBranding()} disabled={savingBranding || !title.trim()}>
            {savingBranding ? "Saving…" : "Save branding"}
          </Button>
        </div>
      </Section>

      <Section title="Login screen" description="Wallpaper and message shown before sign-in.">
        <Field label="Background">
          <div className="flex flex-wrap items-center gap-2">
            {LOGIN_BG_PRESETS.map((p: LoginBgPreset) => (
              <button
                key={p}
                type="button"
                title={LOGIN_BG_LABELS[p]}
                aria-label={`Background ${LOGIN_BG_LABELS[p]}`}
                aria-pressed={bgParsed.kind === "preset" && bgParsed.name === p}
                onClick={() => {
                  setLoginBg(`preset:${p}`);
                }}
                className={cn(
                  "h-14 w-24 overflow-hidden rounded-lg border transition-colors",
                  bgParsed.kind === "preset" && bgParsed.name === p
                    ? "border-primary ring-2 ring-primary/40"
                    : "border-border hover:border-foreground/40",
                )}
                style={presetBackgroundStyle(p)}
              />
            ))}
            <input
              ref={bgInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void handleBgFile(e.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading === "background"}
              onClick={() => bgInputRef.current?.click()}
            >
              {uploading === "background" ? "Uploading…" : "Upload image"}
            </Button>
            {bgParsed.kind === "file" && (
              <Badge variant="secondary">Custom image</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            PNG, JPEG or WebP, up to 1 MB. Uploads replace the preset until you pick one again.
          </p>
        </Field>

        <Field label="Login message" htmlFor="set-login-message">
          <Textarea
            id="set-login-message"
            value={loginMessage}
            maxLength={200}
            rows={2}
            onChange={(e) => setLoginMessage(e.target.value)}
            placeholder="Optional note shown above the sign-in form"
          />
        </Field>

        <div>
          <Button onClick={() => void saveLoginScreen()} disabled={savingLogin}>
            {savingLogin ? "Saving…" : "Save login screen"}
          </Button>
        </div>
      </Section>

      <Section title="Account" description="Change the password for this admin account.">
        <form onSubmit={(e) => void changePassword(e)} className="max-w-sm space-y-4">
          <Field label="Current password" htmlFor="pw-current">
            <Input
              id="pw-current"
              type="password"
              autoComplete="current-password"
              value={pw.current}
              onChange={(e) => setPw({ ...pw, current: e.target.value })}
              required
            />
          </Field>
          <Field label="New password" htmlFor="pw-next">
            <Input
              id="pw-next"
              type="password"
              autoComplete="new-password"
              value={pw.next}
              onChange={(e) => setPw({ ...pw, next: e.target.value })}
              required
            />
          </Field>
          <Field label="Confirm new password" htmlFor="pw-confirm">
            <Input
              id="pw-confirm"
              type="password"
              autoComplete="new-password"
              value={pw.confirm}
              onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
              required
            />
          </Field>
          {pwError && (
            <p className="text-sm text-destructive" role="alert">
              {pwError}
            </p>
          )}
          <Button type="submit" disabled={pwSaving || !pw.current || !pw.next || !pw.confirm}>
            {pwSaving ? "Updating…" : "Change password"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Changing your password signs out every device, including this one.
          </p>
        </form>
      </Section>

      <Section title="About" description="Version and runtime details.">
        <dl className="max-w-sm space-y-3 text-sm">
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">Version</dt>
            <dd className="text-foreground tabular-nums">v{APP_VERSION}</dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">Mode</dt>
            <dd>
              {demoMode ? (
                <Badge variant="secondary">Demo mode</Badge>
              ) : (
                <span className="text-foreground">Live</span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-muted-foreground">Storage</dt>
            <dd className="text-foreground">SQLite</dd>
          </div>
        </dl>
      </Section>
    </div>
  );
}
