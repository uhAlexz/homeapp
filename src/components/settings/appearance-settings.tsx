"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader, LogoGlyph, Upload } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { ACCENT_PRESETS, LOGO_PRESET_LABELS, LOGO_PRESETS, type LogoPreset } from "@/lib/constants";
import {
  GRID_ICON_SIZES,
  type GridIconSize,
  type GridPrefs,
  type GridTint,
} from "@/lib/grid-prefs";
import { cn } from "@/lib/utils";
import { WALLPAPER_PRESETS, parseWallpaper } from "@/lib/wallpapers";
import { CharCount, Field, SettingsSection } from "./settings-section";
import {
  IMAGE_ACCEPT,
  TOUCH,
  checkImageFile,
  removeUpload,
  uploadFile,
  useHydrated,
  usePatchSettings,
  type SettingsSnapshot,
} from "./use-settings";
import { WallpaperPreview, WallpaperSwatch } from "./wallpaper-swatch";

export interface AppearanceSettingsData {
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  hasLogoUpload: boolean;
  loginBackground: string;
  loginMessage: string;
  gridPrefs: GridPrefs | null;
}

const LOGIN_MESSAGE_MAX = 200;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function SaveButton({
  label,
  saving,
  disabled,
}: {
  label: string;
  saving: boolean;
  disabled?: boolean;
}) {
  return (
    <Button type="submit" aria-label={label} className={cn(TOUCH, "px-4 md:px-3")} disabled={saving || disabled}>
      {saving ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
      {saving ? "Saving…" : "Save"}
    </Button>
  );
}

export function AppearanceSettings({ settings }: { settings: AppearanceSettingsData }) {
  return (
    <>
      <LogoSection
        accent={settings.accent}
        logoType={settings.logoType}
        logoPreset={settings.logoPreset}
        hasLogoUpload={settings.hasLogoUpload}
      />
      <WallpaperSection loginBackground={settings.loginBackground} />
      <AccentSection accent={settings.accent} logoPreset={settings.logoPreset} />
      <HomeGridSection gridPrefs={settings.gridPrefs} />
      <LoginMessageSection loginMessage={settings.loginMessage} />
    </>
  );
}

/** Same value for "preset:graphite" and legacy/unprefixed spellings of it. */
function wallpaperKey(value: string): string {
  const wp = parseWallpaper(value);
  return wp.type === "preset" ? `preset:${wp.preset}` : `file:${wp.file}`;
}

function LogoSection({
  accent,
  logoType: initialLogoType,
  logoPreset: initialLogoPreset,
  hasLogoUpload,
}: {
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  hasLogoUpload: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [logoType, setLogoType] = useState<"preset" | "upload">(initialLogoType);
  const [logoPreset, setLogoPreset] = useState<string>(initialLogoPreset ?? "house");
  const [baseline, setBaseline] = useState<{ logoType: "preset" | "upload"; logoPreset: string }>({
    logoType: initialLogoType,
    logoPreset: initialLogoPreset ?? "house",
  });
  const [hasUpload, setHasUpload] = useState(hasLogoUpload);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Busts the browser cache of /api/branding/logo after a new upload.
  const [logoVersion, setLogoVersion] = useState(0);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const showUpload = logoType === "upload" && hasUpload;
  const uploadSrc = `/api/branding/logo${logoVersion ? `?v=${logoVersion}` : ""}`;

  const dirty =
    logoType === "preset" && (baseline.logoType !== "preset" || logoPreset !== baseline.logoPreset);
  useBeforeUnload(dirty);

  async function save() {
    if (!dirty) return;
    setSaving(true);
    try {
      // Switching from an uploaded logo to an icon: remove the upload first so the file is
      // deleted from disk (a plain PATCH would only forget it).
      if (baseline.logoType === "upload" && hasUpload) {
        const removed = await removeUpload("/api/settings/logo");
        if (!removed) return;
        setHasUpload(false);
        setBaseline({ logoType: "preset", logoPreset: removed.logoPreset ?? "house" });
      }
      const saved = await patchSettings({ logoPreset });
      if (saved) {
        setBaseline({ logoType: "preset", logoPreset: saved.logoPreset ?? "house" });
        if (saved.logoType === "preset") setHasUpload(false);
      }
    } finally {
      setSaving(false);
    }
  }

  function resetFileInput() {
    if (logoInputRef.current) logoInputRef.current.value = "";
  }

  async function handleLogoFile(file: File | undefined) {
    if (!file) return;
    const invalid = checkImageFile(file);
    if (invalid) {
      setUploadError(invalid);
      resetFileInput();
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      const res = await uploadFile("/api/settings/logo", file);
      if (!res.ok) {
        setUploadError(res.error);
        return;
      }
      setLogoType("upload");
      setHasUpload(true);
      setLogoVersion(Date.now());
      setBaseline((b) => ({ ...b, logoType: "upload" }));
      toast.success("Logo updated");
      router.refresh();
    } finally {
      setUploading(false);
      resetFileInput();
    }
  }

  async function removeLogo() {
    setRemoving(true);
    setUploadError(null);
    try {
      const saved = await removeUpload("/api/settings/logo");
      if (!saved) return;
      setHasUpload(false);
      setLogoType("preset");
      setLogoPreset(saved.logoPreset ?? "house");
      setBaseline({ logoType: "preset", logoPreset: saved.logoPreset ?? "house" });
      toast.success("Logo removed");
      router.refresh();
    } finally {
      setRemoving(false);
    }
  }

  return (
    <SettingsSection
      title="Logo"
      description="Shown in the sidebar, on the login screen and as the app icon."
      onSubmit={() => void save()}
      hint="Uploads apply right away."
      dirty={dirty}
      action={<SaveButton label="Save logo" saving={saving} disabled={!hydrated || !dirty} />}
    >
      <div className="flex items-center gap-4 rounded-lg border border-border bg-background/40 p-3">
        <Logo
          logoType={showUpload ? "upload" : "preset"}
          logoPreset={logoPreset}
          accent={accent}
          uploadSrc={uploadSrc}
          size="md"
        />
        <p className="min-w-0 text-sm text-muted-foreground">
          {showUpload ? "Your uploaded image" : "Pick an icon, or upload your own image."}
        </p>
      </div>

      <Field label="Logo" labelClassName="sr-only" hint="Pick an icon, or upload a PNG, JPEG or WebP up to 8 MB. No SVG.">
        <div role="group" aria-label="Logo" className="grid grid-cols-6 gap-2 sm:grid-cols-[repeat(14,minmax(0,1fr))]">
          {LOGO_PRESETS.map((p) => {
            const selected = logoType === "preset" && logoPreset === p;
            const name = LOGO_PRESET_LABELS[p as LogoPreset];
            return (
              <button
                key={p}
                type="button"
                title={name}
                aria-label={`Logo ${name}`}
                aria-pressed={selected}
                onClick={() => {
                  setLogoType("preset");
                  setLogoPreset(p);
                }}
                className={cn(
                  "flex aspect-square min-h-11 items-center justify-center rounded-lg border transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-0",
                  selected
                    ? "border-foreground bg-foreground text-background"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <LogoGlyph preset={p} aria-hidden className="size-5" />
              </button>
            );
          })}
          {hasUpload ? (
            <button
              type="button"
              title="Uploaded image"
              aria-label="Logo uploaded image"
              aria-pressed={showUpload}
              onClick={() => setLogoType("upload")}
              className={cn(
                "relative flex aspect-square min-h-11 items-center justify-center overflow-hidden rounded-lg border transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:min-h-0",
                showUpload ? "border-foreground outline-2 outline-offset-2 outline-white" : "border-border",
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={uploadSrc} alt="" className="absolute inset-0 size-full object-cover" />
            </button>
          ) : null}
          <button
            type="button"
            title={uploading ? "Uploading…" : "Upload image"}
            aria-label={uploading ? "Uploading logo image…" : "Upload logo image"}
            aria-busy={uploading || undefined}
            aria-describedby={uploadError ? "logo-upload-error" : undefined}
            disabled={uploading || removing}
            onClick={() => logoInputRef.current?.click()}
            className="flex aspect-square min-h-11 items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground transition-colors duration-150 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 md:min-h-0"
          >
            {uploading ? (
              <Loader aria-hidden className="size-5 animate-spin" />
            ) : (
              <Upload aria-hidden className="size-5" />
            )}
          </button>
        </div>
        <input
          ref={logoInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => void handleLogoFile(e.target.files?.[0])}
        />
        {uploading ? (
          <p className="text-sm text-muted-foreground" role="status">
            Uploading…
          </p>
        ) : null}
        {uploadError ? (
          <p id="logo-upload-error" className="text-sm text-destructive" role="alert">
            {uploadError}
          </p>
        ) : null}
        {hasUpload ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(TOUCH, "-ml-2 px-2 text-muted-foreground hover:text-foreground")}
            disabled={removing || uploading}
            onClick={() => void removeLogo()}
          >
            {removing ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
            {removing ? "Removing…" : "Remove uploaded logo"}
          </Button>
        ) : null}
      </Field>
    </SettingsSection>
  );
}

function WallpaperSection({ loginBackground }: { loginBackground: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [baseline, setBaseline] = useState(loginBackground);
  const [value, setValue] = useState(loginBackground);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const current = parseWallpaper(value);
  // The stored upload (if any) stays selectable until a preset is saved over it.
  const [upload, setUpload] = useState(() => {
    const initial = parseWallpaper(loginBackground);
    return initial.type === "upload" ? initial : null;
  });

  const dirty = wallpaperKey(value) !== wallpaperKey(baseline);
  useBeforeUnload(dirty);

  function applySaved(settings: Pick<SettingsSnapshot, "loginBackground">) {
    const stored = settings.loginBackground;
    const parsed = parseWallpaper(stored);
    setBaseline(stored);
    setValue(stored);
    setUpload(parsed.type === "upload" ? parsed : null);
  }

  async function save() {
    if (current.type !== "preset" || !dirty) return;
    setSaving(true);
    try {
      // This route also deletes a replaced upload from disk (PATCH /api/settings would orphan it).
      const res = await apiFetch<{ ok: true; settings: SettingsSnapshot }>("/api/settings/login-background", {
        method: "POST",
        json: { preset: current.preset },
      });
      if (!res.ok) {
        if (res.status !== 401) toast.error(res.error || "Settings didn't save. Try again.");
        return;
      }
      applySaved(res.data.settings);
      toast.success("Settings saved");
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  function resetFileInput() {
    if (inputRef.current) inputRef.current.value = "";
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const invalid = checkImageFile(file);
    if (invalid) {
      setUploadError(invalid);
      resetFileInput();
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      const res = await uploadFile("/api/settings/login-background", file);
      if (!res.ok) {
        setUploadError(res.error);
        return;
      }
      if (res.settings) applySaved(res.settings);
      toast.success("Wallpaper updated");
      router.refresh();
    } finally {
      setUploading(false);
      resetFileInput();
    }
  }

  async function removeImage() {
    setRemoving(true);
    setUploadError(null);
    try {
      const saved = await removeUpload("/api/settings/login-background");
      if (!saved) return;
      applySaved(saved);
      toast.success("Wallpaper removed");
      router.refresh();
    } finally {
      setRemoving(false);
    }
  }

  return (
    <SettingsSection
      title="Wallpaper"
      description="Shown behind Home and the login screen."
      onSubmit={() => void save()}
      hint="Upload a PNG, JPEG or WebP up to 8 MB."
      dirty={dirty}
      action={
        current.type === "upload" ? (
          <p className="text-xs text-muted-foreground sm:text-sm">Uploads apply right away</p>
        ) : (
          <SaveButton label="Save wallpaper" saving={saving} disabled={!hydrated || !dirty} />
        )
      }
    >
      <div role="group" aria-label="Wallpaper" className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
        {WALLPAPER_PRESETS.map((p) => (
          <WallpaperSwatch
            key={p.id}
            label={p.name}
            selected={current.type === "preset" && current.preset === p.id}
            onSelect={() => setValue(`preset:${p.id}`)}
          >
            <WallpaperPreview preset={p.id} />
          </WallpaperSwatch>
        ))}
        {upload ? (
          <WallpaperSwatch
            label="Your image"
            selected={current.type === "upload"}
            onSelect={() => setValue(`file:${upload.file}`)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={upload.url} alt="" className="absolute inset-0 size-full object-cover" />
          </WallpaperSwatch>
        ) : null}
        <button
          type="button"
          disabled={uploading || removing}
          aria-busy={uploading || undefined}
          aria-describedby={uploadError ? "wallpaper-upload-error" : undefined}
          onClick={() => inputRef.current?.click()}
          className="group/up flex min-w-0 flex-col gap-1.5 text-left outline-none disabled:opacity-50"
        >
          <span className="flex aspect-[16/10] w-full items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground transition-colors duration-150 group-hover/up:bg-accent group-hover/up:text-foreground group-focus-visible/up:ring-3 group-focus-visible/up:ring-ring/60">
            {uploading ? (
              <Loader aria-hidden className="size-5 animate-spin" />
            ) : (
              <Upload aria-hidden className="size-5" />
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground group-hover/up:text-foreground">
            {uploading ? "Uploading…" : "Upload image"}
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="hidden"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => void handleFile(e.target.files?.[0])}
        />
      </div>
      {uploadError ? (
        <p id="wallpaper-upload-error" className="text-sm text-destructive" role="alert">
          {uploadError}
        </p>
      ) : null}
      {upload ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(TOUCH, "-ml-2 px-2 text-muted-foreground hover:text-foreground")}
          disabled={removing || uploading}
          onClick={() => void removeImage()}
        >
          {removing ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
          {removing ? "Removing…" : "Remove uploaded image"}
        </Button>
      ) : null}
    </SettingsSection>
  );
}

function AccentSection({ accent: initialAccent, logoPreset }: { accent: string; logoPreset: string | null }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [baseline, setBaseline] = useState(initialAccent.toUpperCase());
  const [accent, setAccent] = useState(initialAccent.toUpperCase());
  // The accent to fall back to when the custom hex field is emptied.
  const [fallbackAccent, setFallbackAccent] = useState(initialAccent.toUpperCase());
  const [customHex, setCustomHex] = useState(() =>
    ACCENT_PRESETS.some((p) => p.value === initialAccent.toUpperCase()) ? "" : initialAccent.replace("#", ""),
  );
  const [saving, setSaving] = useState(false);
  const hexInvalid = customHex.length > 0 && customHex.length < 6;
  const valid = HEX_RE.test(accent) && !hexInvalid;
  const dirty = valid && accent !== baseline;
  useBeforeUnload(dirty);

  async function save() {
    if (!valid || !dirty) return;
    setSaving(true);
    try {
      const saved = await patchSettings({ accent });
      if (saved) {
        const next = saved.accent.toUpperCase();
        setBaseline(next);
        setAccent(next);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      title="Accent"
      description="Used for your logo tile and app icon."
      onSubmit={() => void save()}
      hint="Buttons and the rest of the interface stay black and white."
      dirty={dirty}
      action={<SaveButton label="Save accent" saving={saving} disabled={!hydrated || !dirty} />}
    >
      <div className="flex flex-wrap items-center gap-4">
        {/* Always the preset tile: an uploaded logo image doesn't show the accent. */}
        <Logo logoType="preset" logoPreset={logoPreset} accent={valid ? accent : baseline} size="md" />
        <div role="group" aria-label="Accent" className="flex flex-wrap items-center gap-2.5">
          {ACCENT_PRESETS.map((p) => {
            const selected = !hexInvalid && accent === p.value;
            return (
              <button
                key={p.value}
                type="button"
                title={p.name}
                aria-label={`Accent ${p.name}`}
                aria-pressed={selected}
                onClick={() => {
                  setAccent(p.value);
                  setFallbackAccent(p.value);
                  setCustomHex("");
                }}
                className={cn(
                  "relative size-8 rounded-full border border-white/15 outline-2 outline-offset-2 transition-[outline-color] duration-150 after:absolute after:-inset-1.5 focus-visible:ring-3 focus-visible:ring-ring/50",
                  selected ? "outline-white" : "outline-transparent hover:border-white/40",
                )}
                style={{ backgroundColor: p.value }}
              />
            );
          })}
        </div>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 font-mono text-xs text-muted-foreground">
            #
          </span>
          <Input
            value={customHex}
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9a-fA-F]/g, "").slice(0, 6);
              setCustomHex(v);
              // Only a complete hex changes the accent; an emptied field keeps the previous one.
              if (v.length === 6) setAccent(`#${v}`.toUpperCase());
              else if (v.length === 0) setAccent(fallbackAccent);
            }}
            placeholder="Custom…"
            spellCheck={false}
            autoComplete="off"
            className="h-10 w-28 pl-6 font-mono text-xs md:h-8"
            aria-label="Custom accent color"
            aria-invalid={hexInvalid ? true : undefined}
            aria-describedby={hexInvalid ? "accent-hex-error" : undefined}
          />
        </div>
      </div>
      {hexInvalid ? (
        <p id="accent-hex-error" className="text-sm text-destructive">
          Enter all 6 hex digits, like FAFAFA.
        </p>
      ) : null}
    </SettingsSection>
  );
}

const ICON_SIZE_LABELS: Record<GridIconSize, string> = { sm: "Small", md: "Medium", lg: "Large" };
const TINT_LABELS: Record<GridTint, string> = { color: "Colour", mono: "Monochrome" };

/**
 * Home app-grid prefs (icon size, tint, open-app behaviour). Choices apply
 * immediately — each PATCH merges into the stored gridPrefs, so the saved
 * tile order is never touched.
 */
function HomeGridSection({ gridPrefs }: { gridPrefs: GridPrefs | null }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const saving = savingKey !== null;

  const tint: GridTint = gridPrefs?.tint === "mono" ? "mono" : "color";
  const iconSize: GridIconSize = gridPrefs?.iconSize ?? "md";
  const openApp = gridPrefs?.openApp === true;

  async function save(key: string, patch: GridPrefs) {
    if (saving) return;
    setSavingKey(key);
    try {
      await patchSettings({ gridPrefs: patch });
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <SettingsSection
      title="Home grid"
      description="How apps look and open on the Home page."
      hint={
        saving
          ? "Saving…"
          : "Choices apply right away. Rearrange tiles on the Home page with Edit grid."
      }
    >
      <Field label="Icon size">
        <div role="group" aria-label="Icon size" className="flex flex-wrap items-center gap-2">
          {GRID_ICON_SIZES.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={iconSize === s}
              disabled={!hydrated || saving}
              data-testid={`grid-icon-size-${s}`}
              onClick={() => void save("iconSize", { iconSize: s })}
              className={cn(
                TOUCH,
                "min-w-16 rounded-lg border px-3 text-sm transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                iconSize === s
                  ? "border-foreground bg-foreground text-background"
                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {ICON_SIZE_LABELS[s]}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Icon tint" hint="Monochrome mutes colourful app logos; status badges keep their colour.">
        <div role="group" aria-label="Icon tint" className="flex flex-wrap items-center gap-2">
          {(Object.keys(TINT_LABELS) as GridTint[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tint === t}
              disabled={!hydrated || saving}
              data-testid={`grid-tint-${t}`}
              onClick={() => void save("tint", { tint: t })}
              className={cn(
                TOUCH,
                "min-w-16 rounded-lg border px-3 text-sm transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                tint === t
                  ? "border-foreground bg-foreground text-background"
                  : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {TINT_LABELS[t]}
            </button>
          ))}
        </div>
      </Field>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <p className="text-sm leading-none font-medium">Open apps directly</p>
          <p className="text-xs text-muted-foreground">
            Clicking a tile opens the app itself (its domain or port) in a new tab. Right-click still
            opens the project actions.
          </p>
        </div>
        <Switch
          checked={openApp}
          disabled={!hydrated || saving}
          aria-label="Open apps directly"
          data-testid="grid-open-app"
          onCheckedChange={(v) => void save("openApp", { openApp: v })}
        />
      </div>
    </SettingsSection>
  );
}

function LoginMessageSection({ loginMessage: initial }: { loginMessage: string }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [baseline, setBaseline] = useState(initial);
  const [loginMessage, setLoginMessage] = useState(initial);
  const [saving, setSaving] = useState(false);
  const dirty = loginMessage.trim() !== baseline;
  useBeforeUnload(dirty);

  async function save() {
    if (!dirty) return;
    setSaving(true);
    try {
      const saved = await patchSettings({ loginMessage: loginMessage.trim() });
      if (saved) {
        setBaseline(saved.loginMessage);
        setLoginMessage(saved.loginMessage);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      title="Login message"
      description="An optional note shown above the sign-in form."
      onSubmit={() => void save()}
      hint="Leave it empty to show no message."
      dirty={dirty}
      action={<SaveButton label="Save login message" saving={saving} disabled={!hydrated || !dirty} />}
    >
      <Field
        label="Login message"
        htmlFor="set-login-message"
        labelClassName="sr-only"
        className="space-y-2"
        hint={<CharCount value={loginMessage} max={LOGIN_MESSAGE_MAX} />}
        hintId="set-login-message-count"
      >
        <Textarea
          id="set-login-message"
          value={loginMessage}
          maxLength={LOGIN_MESSAGE_MAX}
          rows={3}
          aria-describedby="set-login-message-count"
          onChange={(e) => setLoginMessage(e.target.value)}
          placeholder="For example: Ask Alex for an account…"
        />
      </Field>
    </SettingsSection>
  );
}
