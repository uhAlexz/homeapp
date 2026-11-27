"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader, Upload } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ACCENT_PRESETS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { WALLPAPER_PRESETS, parseWallpaper } from "@/lib/wallpapers";
import { Field, SettingsSection } from "./settings-section";
import {
  IMAGE_ACCEPT,
  TOUCH,
  checkImageFile,
  uploadFile,
  useHydrated,
  usePatchSettings,
} from "./use-settings";
import { WallpaperPreview, WallpaperSwatch } from "./wallpaper-swatch";

export interface AppearanceSettingsData {
  accent: string;
  logoPreset: string | null;
  loginBackground: string;
  loginMessage: string;
}

const LOGIN_MESSAGE_MAX = 200;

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
      <WallpaperSection loginBackground={settings.loginBackground} />
      <AccentSection accent={settings.accent} logoPreset={settings.logoPreset} />
      <LoginMessageSection loginMessage={settings.loginMessage} />
    </>
  );
}

function WallpaperSection({ loginBackground }: { loginBackground: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [value, setValue] = useState(loginBackground);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const current = parseWallpaper(value);
  // The stored upload (if any) stays selectable until a preset is saved over it.
  const [upload, setUpload] = useState(() => {
    const initial = parseWallpaper(loginBackground);
    return initial.type === "upload" ? initial : null;
  });

  async function save() {
    if (current.type !== "preset") return;
    setSaving(true);
    try {
      await patchSettings({ loginBackgroundPreset: current.preset });
    } finally {
      setSaving(false);
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    const invalid = checkImageFile(file);
    if (invalid) {
      toast.error(invalid);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setUploading(true);
    try {
      const err = await uploadFile("/api/settings/login-background", file);
      if (err) {
        toast.error(err);
        return;
      }
      // Read back the stored "file:<name>" so the thumbnail shows the new image.
      const res = await fetch("/api/settings", { cache: "no-store" }).catch(() => null);
      const data = res?.ok ? ((await res.json().catch(() => null)) as { settings?: { loginBackground?: string } } | null) : null;
      const stored = data?.settings?.loginBackground;
      if (stored) {
        const parsed = parseWallpaper(stored);
        setValue(stored);
        if (parsed.type === "upload") setUpload(parsed);
      }
      toast.success("Wallpaper updated");
      router.refresh();
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <SettingsSection
      title="Wallpaper"
      description="Shown behind Home and the login screen."
      onSubmit={() => void save()}
      hint="Uploads (PNG, JPEG or WebP up to 1 MB) apply right away."
      action={
        <SaveButton label="Save wallpaper" saving={saving} disabled={!hydrated || current.type !== "preset"} />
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
          disabled={uploading}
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
    </SettingsSection>
  );
}

function AccentSection({ accent: initialAccent, logoPreset }: { accent: string; logoPreset: string | null }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [accent, setAccent] = useState(initialAccent.toUpperCase());
  const [customHex, setCustomHex] = useState(() =>
    ACCENT_PRESETS.some((p) => p.value === initialAccent.toUpperCase()) ? "" : initialAccent.replace("#", ""),
  );
  const [saving, setSaving] = useState(false);
  const valid = /^#[0-9a-fA-F]{6}$/.test(accent);

  async function save() {
    if (!valid) {
      toast.error("Accent must be a hex color like #FAFAFA");
      return;
    }
    setSaving(true);
    try {
      await patchSettings({ accent });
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
      action={<SaveButton label="Save accent" saving={saving} disabled={!hydrated} />}
    >
      <div className="flex flex-wrap items-center gap-4">
        {/* Always the preset tile: an uploaded logo image doesn't show the accent. */}
        <Logo logoType="preset" logoPreset={logoPreset} accent={valid ? accent : initialAccent} size="md" />
        <div role="group" aria-label="Accent" className="flex flex-wrap items-center gap-2.5">
          {ACCENT_PRESETS.map((p) => {
            const selected = accent === p.value;
            return (
              <button
                key={p.value}
                type="button"
                title={p.name}
                aria-label={`Accent ${p.name}`}
                aria-pressed={selected}
                onClick={() => {
                  setAccent(p.value);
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
              setAccent(v ? `#${v}`.toUpperCase() : ACCENT_PRESETS[0].value);
            }}
            placeholder="Custom"
            spellCheck={false}
            autoComplete="off"
            className="h-10 w-28 pl-6 font-mono text-xs md:h-8"
            aria-label="Custom accent color"
            aria-invalid={customHex.length > 0 && customHex.length < 6 ? true : undefined}
          />
        </div>
      </div>
    </SettingsSection>
  );
}

function LoginMessageSection({ loginMessage: initial }: { loginMessage: string }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [loginMessage, setLoginMessage] = useState(initial);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await patchSettings({ loginMessage: loginMessage.trim() });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      title="Login message"
      description="An optional note shown above the sign-in form."
      onSubmit={() => void save()}
      hint={
        <span className="tabular-nums">
          {loginMessage.length} / {LOGIN_MESSAGE_MAX}
        </span>
      }
      action={<SaveButton label="Save login message" saving={saving} disabled={!hydrated} />}
    >
      <Field label="Login message" htmlFor="set-login-message" labelClassName="sr-only" className="space-y-0">
        <Textarea
          id="set-login-message"
          value={loginMessage}
          maxLength={LOGIN_MESSAGE_MAX}
          rows={3}
          onChange={(e) => setLoginMessage(e.target.value)}
          placeholder="For example: Ask Alex for an account."
        />
      </Field>
    </SettingsSection>
  );
}
