"use client";

import { useState } from "react";
import { Loader } from "@/components/icons";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBeforeUnload } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { CharCount, Field, SettingsSection } from "./settings-section";
import { TOUCH, useHydrated, usePatchSettings, type SettingsSnapshot } from "./use-settings";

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
}

function baselineFrom(s: Pick<SettingsSnapshot, "title" | "slogan">): Baseline {
  return { title: s.title, slogan: s.slogan };
}

/**
 * Identity: the instance name and the line under the greeting. The logo itself is
 * edited on the Appearance page — this preview reflects what's saved.
 */
export function GeneralSettings({ settings }: { settings: GeneralSettingsData }) {
  const hydrated = useHydrated();
  const patchSettings = usePatchSettings();
  // Last saved values; edits are compared against these to decide whether Save is useful.
  const [baseline, setBaseline] = useState<Baseline>(() => baselineFrom(settings));
  const [title, setTitle] = useState(settings.title);
  const [slogan, setSlogan] = useState(settings.slogan);
  const [saving, setSaving] = useState(false);

  const dirty = title.trim() !== baseline.title || slogan.trim() !== baseline.slogan;
  useBeforeUnload(dirty);

  async function save() {
    if (!dirty || !title.trim()) return;
    setSaving(true);
    try {
      const saved = await patchSettings({ title: title.trim(), slogan: slogan.trim() });
      if (saved) {
        setBaseline(baselineFrom(saved));
        setTitle(saved.title);
        setSlogan(saved.slogan);
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection
      title="Identity"
      description="Your Home's name and the line under the greeting on Home and the login screen."
      onSubmit={() => void save()}
      hint="The logo and wallpaper are edited under Appearance."
      dirty={dirty}
      action={
        <Button
          type="submit"
          aria-label="Save identity"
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
          logoType={settings.logoType === "upload" && settings.hasLogoUpload ? "upload" : "preset"}
          logoPreset={settings.logoPreset}
          accent={settings.accent}
          uploadSrc="/api/branding/logo"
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
    </SettingsSection>
  );
}
