"use client";

import { useId, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Volume } from "@/components/icons";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
  CLEANUP_CATEGORY_LABEL,
  SCHEDULE_KIND_DESCRIPTION,
  SCHEDULE_KIND_LABEL,
  SUPPORTED_SCHEDULE_KINDS,
  UPCOMING_SCHEDULE_KINDS,
  type BackupScheduleConfig,
  type CleanupCategory,
  type CleanupScheduleConfig,
  type CommandScheduleConfig,
  type ScheduleConfig,
  type ScheduleInput,
  type ScheduleView,
  type SupportedScheduleKind,
} from "@/lib/schedules/types";
import type { ProjectStorage } from "@/lib/storage/types";
import { ComingSoonBadge, sizeLabel, useApiGet, type StackOption } from "./tab-shared";

const ALL_STACKS = "__all__";
const DEFAULT_CLEANUP_CATEGORIES: CleanupCategory[] = ["danglingImages", "exitedContainers", "buildCache"];
const CLEANUP_CATEGORY_KEYS = Object.keys(CLEANUP_CATEGORY_LABEL) as CleanupCategory[];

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

/** Containers of the project (for the "Run command" kind picker). */
export interface ContainerOption {
  name: string;
  state: string;
}

interface FieldErrors {
  name?: string;
  cron?: string;
  stackId?: string;
  timezone?: string;
  config?: string;
}

export function ScheduleDialog({
  open,
  onOpenChange,
  projectId,
  stacks,
  containers,
  schedule,
  defaultKind,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  stacks: StackOption[];
  /** Project containers for the command kind's picker (empty when unknown). */
  containers?: ContainerOption[];
  /** Edit this schedule; omit to create. */
  schedule?: ScheduleView | null;
  /** Preselected kind when creating (e.g. ?new=backup deep link). */
  defaultKind?: SupportedScheduleKind;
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
            containers={containers ?? []}
            schedule={schedule ?? null}
            defaultKind={defaultKind}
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
  containers,
  schedule,
  defaultKind,
  onCancel,
  onSaved,
}: {
  projectId: string;
  stacks: StackOption[];
  containers: ContainerOption[];
  schedule: ScheduleView | null;
  defaultKind?: SupportedScheduleKind;
  onCancel: () => void;
  onSaved: (schedule: ScheduleView) => void;
}) {
  const uid = useId();
  const editing = schedule !== null;
  const [name, setName] = useState(schedule?.name ?? "");
  const [kind, setKind] = useState<SupportedScheduleKind>(
    schedule && isSupported(schedule.kind) ? schedule.kind : (defaultKind ?? "restart"),
  );
  const [target, setTarget] = useState<string>(
    schedule ? (schedule.stackId ?? ALL_STACKS) : stacks.length === 1 ? stacks[0].id : ALL_STACKS,
  );
  const [cron, setCron] = useState(schedule?.cron ?? DEFAULT_CRON);
  const [cronState, setCronState] = useState<{ valid: boolean; error?: string }>({ valid: true });
  const [timezone, setTimezone] = useState<string>(schedule?.timezone ?? browserTimeZone());
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);

  // Per-kind config, prefilled from schedule.config on edit.
  const initial = schedule?.config ?? null;
  const backupInit = initial && "volumes" in initial ? (initial as BackupScheduleConfig) : null;
  const commandInit = initial && "command" in initial ? (initial as CommandScheduleConfig) : null;
  const cleanupInit = initial && "categories" in initial ? (initial as CleanupScheduleConfig) : null;
  /** null = all volumes of the stack at run time. */
  const [volSelection, setVolSelection] = useState<ReadonlySet<string> | null>(
    backupInit && Array.isArray(backupInit.volumes) ? new Set(backupInit.volumes) : null,
  );
  const [bkIncludeFiles, setBkIncludeFiles] = useState(backupInit?.includeFiles ?? true);
  const [bkStopContainers, setBkStopContainers] = useState(backupInit?.stopContainers ?? false);
  const [bkKeepLastN, setBkKeepLastN] = useState<string>(backupInit?.keepLastN?.toString() ?? "");
  const [cmdContainer, setCmdContainer] = useState<string | null>(commandInit?.containerName ?? null);
  const [cmdCommand, setCmdCommand] = useState(commandInit?.command ?? "");
  const [cmdTimeout, setCmdTimeout] = useState<string>((commandInit?.timeoutSec ?? 60).toString());
  const [cleanupCats, setCleanupCats] = useState<ReadonlySet<CleanupCategory>>(
    new Set(cleanupInit?.categories ?? DEFAULT_CLEANUP_CATEGORIES),
  );

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<{ message: string; hint?: string } | null>(null);
  const zones = useMemo(() => timeZoneOptions(), []);

  // Volume checklist for the backup kind (only meaningful for a single stack).
  const storage = useApiGet<ProjectStorage>(
    kind === "backup" && target !== ALL_STACKS ? `/api/projects/${encodeURIComponent(projectId)}/storage` : null,
  );
  const stackVolumes = useMemo(
    () => (storage.data?.volumes ?? []).filter((v) => v.stackId === target),
    [storage.data, target],
  );

  const containerOptions = useMemo<ComboboxOption[]>(
    () =>
      containers.map((c) => ({
        value: c.name,
        label: c.name,
        description: c.state !== "running" ? `currently ${c.state}` : undefined,
        keywords: [c.name],
      })),
    [containers],
  );

  const suggestedName = `${SCHEDULE_KIND_LABEL[kind]} ${target === ALL_STACKS ? "all stacks" : (stacks.find((s) => s.id === target)?.name ?? "")}`.trim();

  function buildConfig(): ScheduleConfig | null {
    if (kind === "backup") {
      return {
        volumes: target === ALL_STACKS || volSelection === null ? "all" : [...volSelection],
        includeFiles: bkIncludeFiles,
        stopContainers: bkStopContainers,
        keepLastN: bkKeepLastN.trim() === "" ? null : Number(bkKeepLastN),
      };
    }
    if (kind === "command") {
      return {
        containerName: cmdContainer ?? "",
        command: cmdCommand.trim(),
        timeoutSec: Number(cmdTimeout) || 60,
      };
    }
    if (kind === "cleanup") {
      return { categories: CLEANUP_CATEGORY_KEYS.filter((c) => cleanupCats.has(c)) };
    }
    return null;
  }

  function validateConfig(next: FieldErrors): boolean {
    if (kind === "backup") {
      if (volSelection !== null && volSelection.size === 0) {
        next.config = "Pick at least one volume (or keep All volumes).";
        return false;
      }
      const n = bkKeepLastN.trim();
      if (n !== "" && (!Number.isInteger(Number(n)) || Number(n) < 1)) {
        next.config = "Keep at least 1 backup, or leave the field empty to keep them all.";
        return false;
      }
    }
    if (kind === "command") {
      if (!cmdContainer) {
        next.config = "Pick the container the command runs in.";
        return false;
      }
      if (!cmdCommand.trim()) {
        next.config = "Enter the command to run.";
        return false;
      }
    }
    if (kind === "cleanup" && cleanupCats.size === 0) {
      next.config = "Pick at least one thing to clean.";
      return false;
    }
    return true;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const next: FieldErrors = {};
    const finalName = name.trim() || suggestedName;
    if (!finalName) next.name = "Give the schedule a name.";
    if (!cronState.valid) next.cron = cronState.error ?? "Fix the schedule pattern.";
    const configOk = validateConfig(next);
    setErrors(next);
    setFormError(null);
    if (Object.keys(next).length > 0 || !configOk) return;

    const body: ScheduleInput = {
      name: finalName,
      kind,
      stackId: target === ALL_STACKS ? null : target,
      cron: cron.trim(),
      timezone: timezone || null,
      enabled,
      config: buildConfig(),
    };
    setSaving(true);
    const out = editing
      ? await apiFetch<{ schedule: ScheduleView }>(`/api/schedules/${encodeURIComponent(schedule!.id)}`, { method: "PATCH", json: body })
      : await apiFetch<{ schedule: ScheduleView }>(`/api/projects/${encodeURIComponent(projectId)}/schedules`, { json: body });
    setSaving(false);
    if (!out.ok) {
      if (out.status === 401) return;
      const field = out.field as keyof FieldErrors | string | undefined;
      if (field === "name" || field === "cron" || field === "stackId" || field === "timezone") {
        setErrors({ [field]: out.hint ? `${out.error} ${out.hint}` : out.error });
      } else {
        setFormError({ message: out.error, hint: out.hint });
        if (typeof field === "string" && field.startsWith("config")) setErrors((p) => ({ ...p, config: out.error }));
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
            {UPCOMING_SCHEDULE_KINDS.length > 0 ? <SelectSeparator /> : null}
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
        <Select
          value={target}
          onValueChange={(v) => {
            setTarget(v);
            setVolSelection(null); // per-stack volume choices don't carry over
          }}
        >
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

      {kind === "backup" ? (
        <BackupOptions
          uid={uid}
          targetIsAll={target === ALL_STACKS}
          volumes={stackVolumes}
          volumesLoading={storage.loading && !storage.data}
          selection={volSelection}
          onSelection={setVolSelection}
          includeFiles={bkIncludeFiles}
          onIncludeFiles={setBkIncludeFiles}
          stopContainers={bkStopContainers}
          onStopContainers={setBkStopContainers}
          keepLastN={bkKeepLastN}
          onKeepLastN={setBkKeepLastN}
        />
      ) : null}

      {kind === "command" ? (
        <CommandOptions
          uid={uid}
          container={cmdContainer}
          onContainer={setCmdContainer}
          containerOptions={containerOptions}
          command={cmdCommand}
          onCommand={setCmdCommand}
          timeout={cmdTimeout}
          onTimeout={setCmdTimeout}
        />
      ) : null}

      {kind === "cleanup" ? (
        <CleanupOptions uid={uid} categories={cleanupCats} onToggle={(c, on) => {
          setCleanupCats((prev) => {
            const next = new Set(prev);
            if (on) next.add(c);
            else next.delete(c);
            return next;
          });
        }} />
      ) : null}

      {errors.config ? <p className="text-xs text-destructive">{errors.config}</p> : null}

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

// ---------------------------------------------------------------------------
// Per-kind options
// ---------------------------------------------------------------------------

function SwitchRow({
  id,
  label,
  description,
  checked,
  onChange,
  testId,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
      <div className="space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} data-testid={testId} />
    </div>
  );
}

function BackupOptions({
  uid,
  targetIsAll,
  volumes,
  volumesLoading,
  selection,
  onSelection,
  includeFiles,
  onIncludeFiles,
  stopContainers,
  onStopContainers,
  keepLastN,
  onKeepLastN,
}: {
  uid: string;
  targetIsAll: boolean;
  volumes: ProjectStorage["volumes"];
  volumesLoading: boolean;
  selection: ReadonlySet<string> | null;
  onSelection: (v: ReadonlySet<string> | null) => void;
  includeFiles: boolean;
  onIncludeFiles: (v: boolean) => void;
  stopContainers: boolean;
  onStopContainers: (v: boolean) => void;
  keepLastN: string;
  onKeepLastN: (v: string) => void;
}) {
  return (
    <fieldset className="grid gap-3 rounded-lg border border-border p-3" data-testid="schedule-backup-options">
      <legend className="px-1 text-xs font-medium text-muted-foreground">Backup options</legend>

      {targetIsAll ? (
        <p className="text-xs text-muted-foreground">Every stack is backed up with all of its named volumes.</p>
      ) : (
        <div className="grid gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label id={`${uid}-vols`}>Volumes</Label>
            <button
              type="button"
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              onClick={() => onSelection(selection === null || selection.size !== volumes.length ? new Set(volumes.map((v) => v.name)) : null)}
            >
              {selection === null ? "Choose specific volumes" : "Back up all volumes"}
            </button>
          </div>
          {selection === null ? (
            <p className="text-xs text-muted-foreground">All named volumes, whatever the stack uses at run time.</p>
          ) : volumesLoading ? (
            <p className="text-xs text-muted-foreground">Loading volumes…</p>
          ) : volumes.length === 0 ? (
            <p className="text-xs text-muted-foreground">This stack has no named volumes.</p>
          ) : (
            <ul aria-labelledby={`${uid}-vols`} className="max-h-36 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {volumes.map((v) => (
                <li key={v.name}>
                  <label className="flex min-h-10 cursor-pointer items-center gap-3 px-3 py-1.5">
                    <Checkbox
                      checked={selection.has(v.name)}
                      onCheckedChange={(c) =>
                        onSelection(
                          (() => {
                            const next = new Set(selection);
                            if (c === true) next.add(v.name);
                            else next.delete(v.name);
                            return next;
                          })(),
                        )
                      }
                      aria-label={`Back up volume ${v.name}`}
                      data-testid={`schedule-volume-${v.name}`}
                    />
                    <Volume size={13} aria-hidden className="shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs" title={v.name}>
                      {v.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{sizeLabel(v.size)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <SwitchRow
        id={`${uid}-bkfiles`}
        label="Include stack files"
        description="Compose file, environment and anything else Home manages."
        checked={includeFiles}
        onChange={onIncludeFiles}
        testId="schedule-backup-files"
      />
      <SwitchRow
        id={`${uid}-bkstop`}
        label="Stop containers first"
        description="A consistent copy, but the stack is down while it archives."
        checked={stopContainers}
        onChange={onStopContainers}
        testId="schedule-backup-stop"
      />

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-keep`}>Keep last</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${uid}-keep`}
            value={keepLastN}
            onChange={(e) => onKeepLastN(e.target.value)}
            type="number"
            min={1}
            max={365}
            inputMode="numeric"
            placeholder="All"
            className="w-24 max-md:h-11"
            data-testid="schedule-backup-keep"
          />
          <span className="text-xs text-muted-foreground">successful backups per stack; older ones are deleted.</span>
        </div>
      </div>
    </fieldset>
  );
}

function CommandOptions({
  uid,
  container,
  onContainer,
  containerOptions,
  command,
  onCommand,
  timeout,
  onTimeout,
}: {
  uid: string;
  container: string | null;
  onContainer: (v: string | null) => void;
  containerOptions: ComboboxOption[];
  command: string;
  onCommand: (v: string) => void;
  timeout: string;
  onTimeout: (v: string) => void;
}) {
  return (
    <fieldset className="grid gap-3 rounded-lg border border-border p-3" data-testid="schedule-command-options">
      <legend className="px-1 text-xs font-medium text-muted-foreground">Command options</legend>

      <div className="grid gap-1.5">
        <Label id={`${uid}-ctr`}>Container</Label>
        {containerOptions.length > 0 ? (
          <Combobox
            value={container}
            onChange={(v) => onContainer(v)}
            options={containerOptions}
            placeholder="Choose a container"
            searchPlaceholder="Search containers…"
            creatable
            createLabel={(q) => `Run in "${q}"`}
            aria-labelledby={`${uid}-ctr`}
            data-testid="schedule-command-container"
          />
        ) : (
          <Input
            value={container ?? ""}
            onChange={(e) => onContainer(e.target.value || null)}
            placeholder="Container name"
            className="max-md:h-11"
            data-testid="schedule-command-container"
          />
        )}
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-cmd`}>Command</Label>
        <Input
          id={`${uid}-cmd`}
          value={command}
          onChange={(e) => onCommand(e.target.value)}
          placeholder="vacuumdb --analyze"
          maxLength={4000}
          className="font-mono max-md:h-11"
          data-testid="schedule-command-command"
        />
        <p className="text-xs text-muted-foreground">Runs as sh -lc inside the container.</p>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-tmo`}>Timeout</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${uid}-tmo`}
            value={timeout}
            onChange={(e) => onTimeout(e.target.value)}
            type="number"
            min={1}
            max={3600}
            inputMode="numeric"
            className="w-24 max-md:h-11"
            data-testid="schedule-command-timeout"
          />
          <span className="text-xs text-muted-foreground">seconds before the run fails.</span>
        </div>
      </div>
    </fieldset>
  );
}

function CleanupOptions({
  uid,
  categories,
  onToggle,
}: {
  uid: string;
  categories: ReadonlySet<CleanupCategory>;
  onToggle: (c: CleanupCategory, on: boolean) => void;
}) {
  return (
    <fieldset className="grid gap-1.5 rounded-lg border border-border p-3" data-testid="schedule-cleanup-options">
      <legend className="px-1 text-xs font-medium text-muted-foreground">What to clean</legend>
      <ul className="divide-y divide-border">
        {CLEANUP_CATEGORY_KEYS.map((c) => (
          <li key={c}>
            <label className="flex min-h-10 cursor-pointer items-center gap-3 py-1.5" htmlFor={`${uid}-cat-${c}`}>
              <Checkbox
                id={`${uid}-cat-${c}`}
                checked={categories.has(c)}
                onCheckedChange={(v) => onToggle(c, v === true)}
                data-testid={`schedule-cleanup-${c}`}
              />
              <span className="text-sm">{CLEANUP_CATEGORY_LABEL[c]}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
