"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader, LogoGlyph, Upload } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LOGO_PRESET_LABELS, LOGO_PRESETS, type LogoPreset } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { Field, SettingsSection } from "./settings-section";
import {
  IMAGE_ACCEPT,
  TOUCH,
  checkImageFile,
  uploadFile,
  useHydrated,
  usePatchSettings,
} from "./use-settings";

export interface GeneralSettingsData {
  title: string;
  slogan: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  hasLogoUpload: boolean;
}

export function GeneralSettings({ settings }: { settings: GeneralSettingsData }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  const [title, setTitle] = useState(settings.title);
  const [slogan, setSlogan] = useState(settings.slogan);
  const [logoType, setLogoType] = useState<"preset" | "upload">(settings.logoType);
  const [logoPreset, setLogoPreset] = useState<string>(settings.logoPreset ?? "house");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Busts the browser cache of /api/branding/logo after a new upload.
  const [logoVersion, setLogoVersion] = useState(0);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const showUpload = logoType === "upload" && (settings.hasLogoUpload || logoVersion > 0);
  const uploadSrc = `/api/branding/logo${logoVersion ? `?v=${logoVersion}` : ""}`;

  async function save() {
    setSaving(true);
    try {
      const patch: Record<string, unknown> = { title: title.trim(), slogan: slogan.trim() };
      if (logoType === "preset") patch.logoPreset = logoPreset;
      await patchSettings(patch);
    } finally {
      setSaving(false);
    }
  }

  async function handleLogoFile(file: File | undefined) {
    if (!file) return;
    const invalid = checkImageFile(file);
    if (invalid) {
      toast.error(invalid);
      if (logoInputRef.current) logoInputRef.current.value = "";
      return;
    }
    setUploading(true);
    try {
      const err = await uploadFile("/api/settings/logo", file);
      if (err) {
        toast.error(err);
        return;
      }
      setLogoType("upload");
      setLogoVersion(Date.now());
      toast.success("Logo updated");
      router.refresh();
    } finally {
      setUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  }

  return (
    <SettingsSection
      title="Branding"
      description="How your Home appears in the sidebar, on the login screen and as the app icon."
      onSubmit={() => void save()}
      hint="Logo uploads apply right away."
      action={
        <Button
          type="submit"
          aria-label="Save branding"
          className={cn(TOUCH, "px-4 md:px-3")}
          disabled={!hydrated || saving || !title.trim()}
        >
          {saving ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
          {saving ? "Saving…" : "Save"}
        </Button>
      }
    >
      <div className="flex items-center gap-4 rounded-lg border border-border bg-background/40 p-3">
        <Logo
          logoType={showUpload ? "upload" : "preset"}
          logoPreset={logoPreset}
          accent={settings.accent}
          uploadSrc={uploadSrc}
          size="md"
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{title.trim() || "Untitled"}</p>
          <p className="truncate text-sm text-muted-foreground">{slogan.trim() || "No slogan"}</p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" htmlFor="set-title">
          <Input
            id="set-title"
            value={title}
            maxLength={40}
            autoComplete="off"
            className="h-10 md:h-9"
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field label="Slogan" htmlFor="set-slogan">
          <Input
            id="set-slogan"
            value={slogan}
            maxLength={120}
            autoComplete="off"
            className="h-10 md:h-9"
            onChange={(e) => setSlogan(e.target.value)}
          />
        </Field>
      </div>

      <Field label="Logo" hint="Pick an icon, or upload a PNG, JPEG or WebP up to 1 MB. No SVG.">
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
          {settings.hasLogoUpload || logoVersion > 0 ? (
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
            title="Upload image"
            aria-label="Upload logo image"
            disabled={uploading}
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
      </Field>
    </SettingsSection>
  );
}
