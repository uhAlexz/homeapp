"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { CronInput, DEFAULT_CRON } from "@/components/ui/cron-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import {
  SCHEDULE_KIND_DESCRIPTION,
  SCHEDULE_KIND_LABEL,
  SUPPORTED_SCHEDULE_KINDS,
  UPCOMING_SCHEDULE_KINDS,
  type ScheduleInput,
  type ScheduleView,
  type SupportedScheduleKind,
} from "@/lib/schedules/types";
import { ComingSoonBadge, type StackOption } from "./tab-shared";

const ALL_STACKS = "__all__";

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

let zoneOptionsCache: ComboboxOption[] | null = null;
function timeZoneOptions(): ComboboxOption[] {
  if (zoneOptionsCache) return zoneOptionsCache;
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = [];
  }
  if (!zones.includes("UTC")) zones = ["UTC", ...zones];
  zoneOptionsCache = zones.map((z) => ({ value: z, label: z.replace(/_/g, " "), keywords: [z] }));
  return zoneOptionsCache;
}

function isSupported(kind: string): kind is SupportedScheduleKind {
  return (SUPPORTED_SCHEDULE_KINDS as readonly string[]).includes(kind);
}

interface FieldErrors {
  name?: string;
  cron?: string;
  stackId?: string;
  timezone?: string;
}

export function ScheduleDialog({
  open,
  onOpenChange,
  projectId,
  stacks,
  schedule,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  stacks: StackOption[];
  /** Edit this schedule; omit to create. */
  schedule?: ScheduleView | null;
  onSaved: (schedule: ScheduleView) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="schedule-dialog">
        {/* Remount the form for each open so it starts from the schedule's current values. */}
        {open ? (
          <ScheduleForm
            projectId={projectId}
            stacks={stacks}
            schedule={schedule ?? null}
            onCancel={() => onOpenChange(false)}
            onSaved={(s) => {
              onSaved(s);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ScheduleForm({
  projectId,
  stacks,
  schedule,
  onCancel,
  onSaved,
}: {
  projectId: string;
  stacks: StackOption[];
  schedule: ScheduleView | null;
  onCancel: () => void;
  onSaved: (schedule: ScheduleView) => void;
}) {
  const uid = useId();
  const editing = schedule !== null;
  const [name, setName] = useState(schedule?.name ?? "");
  const [kind, setKind] = useState<SupportedScheduleKind>(
    schedule && isSupported(schedule.kind) ? schedule.kind : "restart",
  );
  const [target, setTarget] = useState<string>(
    schedule ? (schedule.stackId ?? ALL_STACKS) : stacks.length === 1 ? stacks[0].id : ALL_STACKS,
  );
  const [cron, setCron] = useState(schedule?.cron ?? DEFAULT_CRON);
  const [cronState, setCronState] = useState<{ valid: boolean; error?: string }>({ valid: true });
  const [timezone, setTimezone] = useState<string>(schedule?.timezone ?? browserTimeZone());
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<{ message: string; hint?: string } | null>(null);
  const zones = useMemo(() => timeZoneOptions(), []);

  const suggestedName = `${SCHEDULE_KIND_LABEL[kind]} ${target === ALL_STACKS ? "all stacks" : (stacks.find((s) => s.id === target)?.name ?? "")}`.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: FieldErrors = {};
    const finalName = name.trim() || suggestedName;
    if (!finalName) next.name = "Give the schedule a name.";
    if (!cronState.valid) next.cron = cronState.error ?? "Fix the schedule pattern.";
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length > 0) return;

    const body: ScheduleInput = {
      name: finalName,
      kind,
      stackId: target === ALL_STACKS ? null : target,
      cron: cron.trim(),
      timezone: timezone || null,
      enabled,
    };
    setSaving(true);
    const out = editing
      ? await apiFetch<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(schedule!.id)}`, { method: "PATCH", json: body })
      : await apiFetch<{ schedule: ScheduleView }>(`/api/projects/${encodeURIComponent(projectId)}/schedules`, { json: body });
    setSaving(false);
    if (!out.ok) {
      if (out.status === 401) return;
      const field = out.field as keyof FieldErrors | undefined;
      if (field && ["name", "cron", "stackId", "timezone"].includes(field)) {
        setErrors({ [field]: out.hint ? `${out.error} ${out.hint}` : out.error });
      } else {
        setFormError({ message: out.error, hint: out.hint });
      }
      return;
    }
    toast.success(editing ? "Schedule saved" : "Schedule created", {
      description: out.data.schedule.enabled ? undefined : "It's paused. Turn it on when you're ready.",
    });
    onSaved(out.data.schedule);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>{editing ? "Edit schedule" : "Create schedule"}</DialogTitle>
        <DialogDescription>Run an action on a stack at a set time. Home runs it even when this page is closed.</DialogDescription>
      </DialogHeader>

      {formError ? (
        <FormError>
          {formError.message}
          {formError.hint ? <span className="mt-0.5 block text-muted-foreground">{formError.hint}</span> : null}
        </FormError>
      ) : null}

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-kind`}>Action</Label>
        <Select value={kind} onValueChange={(v) => isSupported(v) && setKind(v)}>
          <SelectTrigger id={`${uid}-kind`} className="w-full max-md:h-11" data-testid="schedule-kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {SUPPORTED_SCHEDULE_KINDS.map((k) => (
              <SelectItem key={k} value={k} className="pointer-coarse:min-h-11">
                {SCHEDULE_KIND_LABEL[k]}
              </SelectItem>
            ))}
            <SelectSeparator />
            {UPCOMING_SCHEDULE_KINDS.map((k) => (
              <SelectItem key={k} value={k} disabled className="pointer-coarse:min-h-11">
                <span className="flex items-center gap-2">
                  {SCHEDULE_KIND_LABEL[k]}
                  <ComingSoonBadge />
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{SCHEDULE_KIND_DESCRIPTION[kind]}</p>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-target`}>Stack</Label>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger
            id={`${uid}-target`}
            className="w-full max-md:h-11"
            aria-invalid={!!errors.stackId || undefined}
            data-testid="schedule-target"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {stacks.length > 1 ? (
              <SelectItem value={ALL_STACKS} className="pointer-coarse:min-h-11">
                All stacks in this project
              </SelectItem>
            ) : null}
            {stacks.map((s) => (
              <SelectItem key={s.id} value={s.id} className="pointer-coarse:min-h-11">
                {s.name}
              </SelectItem>
            ))}
            {stacks.length <= 1 && target === ALL_STACKS ? (
              <SelectItem value={ALL_STACKS} className="pointer-coarse:min-h-11">
                All stacks in this project
              </SelectItem>
            ) : null}
          </SelectContent>
        </Select>
        {errors.stackId ? <p className="text-xs text-destructive">{errors.stackId}</p> : null}
      </div>

      <div className="grid gap-1.5">
        <Label id={`${uid}-when`}>When</Label>
        <CronInput
          value={cron}
          timezone={timezone || undefined}
          onChange={(value, info) => {
            setCron(value);
            setCronState(info);
            if (errors.cron) setErrors((p) => ({ ...p, cron: undefined }));
          }}
          aria-labelledby={`${uid}-when`}
          data-testid="schedule-cron"
        />
        {errors.cron ? <p className="text-xs text-destructive">{errors.cron}</p> : null}
      </div>

      <div className="grid gap-1.5">
        <Label id={`${uid}-tz`}>Time zone</Label>
        <Combobox
          value={timezone}
          onChange={(v) => setTimezone(v ?? browserTimeZone())}
          options={zones}
          placeholder="Choose a time zone"
          searchPlaceholder="Search time zones…"
          aria-labelledby={`${uid}-tz`}
          aria-invalid={!!errors.timezone}
          data-testid="schedule-timezone"
        />
        {errors.timezone ? <p className="text-xs text-destructive">{errors.timezone}</p> : null}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-name`}>Name</Label>
        <Input
          id={`${uid}-name`}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (errors.name) setErrors((p) => ({ ...p, name: undefined }));
          }}
          placeholder={suggestedName}
          maxLength={80}
          aria-invalid={!!errors.name || undefined}
          className="max-md:h-11"
          data-testid="schedule-name"
        />
        {errors.name ? <p className="text-xs text-destructive">{errors.name}</p> : null}
      </div>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
        <div className="space-y-0.5">
          <Label htmlFor={`${uid}-enabled`}>Enabled</Label>
          <p className="text-xs text-muted-foreground">Paused schedules keep their settings but don&apos;t run.</p>
        </div>
        <Switch id={`${uid}-enabled`} checked={enabled} onCheckedChange={setEnabled} data-testid="schedule-enabled" />
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} className="max-md:h-11">
          Cancel
        </Button>
        <Button type="submit" disabled={saving} className="max-md:h-11" data-testid="schedule-save">
          {saving ? <Spinner /> : null}
          {editing ? "Save schedule" : "Create schedule"}
        </Button>
      </DialogFooter>
    </form>
  );
}
