"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader, LogoGlyph, Upload } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBeforeUnload } from "@/lib/api-client";
import { LOGO_PRESET_LABELS, LOGO_PRESETS, type LogoPreset } from "@/lib/constants";
import { cn } from "@/lib/utils";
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

export interface GeneralSettingsData {
  title: string;
  slogan: string;
  accent: string;
  logoType: "preset" | "upload";
  logoPreset: string | null;
  hasLogoUpload: boolean;
}

const TITLE_MAX = 40;
const SLOGAN_MAX = 120;

interface Baseline {
  title: string;
  slogan: string;
  logoType: "preset" | "upload";
  logoPreset: string;
}

function baselineFrom(s: Pick<SettingsSnapshot, "title" | "slogan" | "logoType" | "logoPreset">): Baseline {
  return { title: s.title, slogan: s.slogan, logoType: s.logoType, logoPreset: s.logoPreset ?? "house" };
}

export function GeneralSettings({ settings }: { settings: GeneralSettingsData }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  // Last saved values; edits are compared against these to decide whether Save is useful.
  const [baseline, setBaseline] = useState<Baseline>(() => baselineFrom(settings));
  const [title, setTitle] = useState(settings.title);
  const [slogan, setSlogan] = useState(settings.slogan);
  const [logoType, setLogoType] = useState<"preset" | "upload">(settings.logoType);
  const [logoPreset, setLogoPreset] = useState<string>(settings.logoPreset ?? "house");
  const [hasUpload, setHasUpload] = useState(settings.hasLogoUpload);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Busts the browser cache of /api/branding/logo after a new upload.
  const [logoVersion, setLogoVersion] = useState(0);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const showUpload = logoType === "upload" && hasUpload;
  const uploadSrc = `/api/branding/logo${logoVersion ? `?v=${logoVersion}` : ""}`;

  const logoDirty =
    logoType === "preset" && (baseline.logoType !== "preset" || logoPreset !== baseline.logoPreset);
  const dirty = title.trim() !== baseline.title || slogan.trim() !== baseline.slogan || logoDirty;
  useBeforeUnload(dirty);

  async function save() {
    if (!dirty || !title.trim()) return;
    setSaving(true);
    try {
      // Switching from an uploaded logo to an icon: remove the upload first so the file is
      // deleted from disk (a plain PATCH would only forget it).
      if (logoDirty && baseline.logoType === "upload" && hasUpload) {
        const removed = await removeUpload("/api/settings/logo");
        if (!removed) return;
        setHasUpload(false);
        setBaseline((b) => ({ ...b, logoType: "preset", logoPreset: removed.logoPreset ?? "house" }));
      }
      const patch: Record<string, unknown> = { title: title.trim(), slogan: slogan.trim() };
      if (logoDirty) patch.logoPreset = logoPreset;
      const saved = await patchSettings(patch);
      if (saved) {
        setBaseline(baselineFrom(saved));
        setTitle(saved.title);
        setSlogan(saved.slogan);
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
      setBaseline((b) => ({ ...b, logoType: "preset", logoPreset: saved.logoPreset ?? "house" }));
      toast.success("Logo removed");
      router.refresh();
    } finally {
      setRemoving(false);
    }
  }

  return (
    <SettingsSection
      title="Branding"
      description="How your Home appears in the sidebar, on the login screen and as the app icon."
      onSubmit={() => void save()}
      hint="Logo uploads apply right away."
      dirty={dirty}
      action={
        <Button
          type="submit"
          aria-label="Save branding"
          className={cn(TOUCH, "px-4 md:px-3")}
          disabled={!hydrated || saving || !dirty || !title.trim()}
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
        <Field
          label="Title"
          htmlFor="set-title"
          hint={<CharCount value={title} max={TITLE_MAX} />}
          hintId="set-title-count"
        >
          <Input
            id="set-title"
            value={title}
            maxLength={TITLE_MAX}
            autoComplete="off"
            placeholder="Name your Home…"
            className="h-10 md:h-9"
            aria-invalid={hydrated && !title.trim() ? true : undefined}
            aria-describedby="set-title-count"
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>
        <Field
          label="Slogan"
          htmlFor="set-slogan"
          hint={<CharCount value={slogan} max={SLOGAN_MAX} />}
          hintId="set-slogan-count"
        >
          <Input
            id="set-slogan"
            value={slogan}
            maxLength={SLOGAN_MAX}
            autoComplete="off"
            placeholder="Add a short line under the title…"
            className="h-10 md:h-9"
            aria-describedby="set-slogan-count"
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
