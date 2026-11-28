"use client"

/**
 * CronInput — schedule picker on top of a 5-field cron string.
 * Presets (Every hour / day / week / month) compose the expression from Selects, a TimePicker
 * and weekday toggles; "Custom" shows a monospace field with live validation. Below: a
 * human-readable sentence ("Runs every day at 3:00 AM"), the next 3 runs (croner, in the
 * schedule's timezone) and a timezone label. Pure helpers are exported for server/tests.
 */

import * as React from "react"
import { Cron } from "croner"
import { cn } from "cn"

import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { TimePicker, formatTimeLabel, formatTimeValue, useIsHydrated } from "@/components/ui/time-picker"

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

type CronPreset = "hourly" | "daily" | "weekly" | "monthly" | "custom"

interface CronParts {
  preset: CronPreset
  minute: number
  hour: number
  /** 0 = Sunday … 6 = Saturday (cron numbering; 7 is normalised to 0). */
  weekdays: number[]
  dayOfMonth: number
}

const DEFAULT_CRON = "0 3 * * *"
const DEFAULT_PARTS: Omit<CronParts, "preset"> = { minute: 0, hour: 3, weekdays: [1], dayOfMonth: 1 }
const NICKNAMES: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
}

const num = (s: string, min: number, max: number) => {
  if (!/^\d{1,2}$/.test(s)) return null
  const n = Number(s)
  return n >= min && n <= max ? n : null
}

/** Detects which preset (if any) an expression corresponds to. */
function parseCronPreset(expression: string): CronParts {
  const raw = expression.trim()
  const expr = NICKNAMES[raw.toLowerCase()] ?? raw
  const fields = expr.split(/\s+/)
  const custom: CronParts = { preset: "custom", ...DEFAULT_PARTS }
  if (fields.length !== 5) return custom
  const [mi, ho, dom, mon, dow] = fields
  const minute = num(mi, 0, 59)
  if (minute === null || mon !== "*") return custom
  if (ho === "*" && dom === "*" && dow === "*") return { ...DEFAULT_PARTS, preset: "hourly", minute }
  const hour = num(ho, 0, 23)
  if (hour === null) return custom
  if (dom === "*" && dow === "*") return { ...DEFAULT_PARTS, preset: "daily", minute, hour }
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow)) {
    const weekdays = [...new Set(dow.split(",").map((d) => Number(d) % 7))].sort((a, b) => a - b)
    return { ...DEFAULT_PARTS, preset: "weekly", minute, hour, weekdays }
  }
  const day = num(dom, 1, 31)
  if (day !== null && dow === "*") return { ...DEFAULT_PARTS, preset: "monthly", minute, hour, dayOfMonth: day }
  return custom
}

/** Builds a 5-field expression for a preset. */
function buildCron(parts: CronParts): string {
  const { minute: m, hour: h } = parts
  switch (parts.preset) {
    case "hourly":
      return `${m} * * * *`
    case "daily":
      return `${m} ${h} * * *`
    case "weekly": {
      const days = parts.weekdays.length ? [...parts.weekdays].sort((a, b) => a - b) : [1]
      return `${m} ${h} * * ${days.join(",")}`
    }
    case "monthly":
      return `${m} ${h} ${parts.dayOfMonth} * *`
    default:
      return DEFAULT_CRON
  }
}

interface CronInspection {
  valid: boolean
  error?: string
  /** Next runs (empty when invalid or `count` is 0). */
  runs: Date[]
}

/**
 * Validates with croner (5 fields or an @nickname; seconds are not allowed) and computes the
 * next `count` runs in `timezone` (IANA; default = this runtime's zone).
 */
function inspectCron(expression: string, timezone?: string, count = 3): CronInspection {
  const expr = expression.trim()
  if (!expr) return { valid: false, error: "Enter a cron expression, for example 0 3 * * *.", runs: [] }
  const isNickname = expr.startsWith("@")
  if (isNickname && !(expr.toLowerCase() in NICKNAMES)) {
    return { valid: false, error: "Unknown shortcut. Use @hourly, @daily, @weekly, @monthly or @yearly.", runs: [] }
  }
  if (!isNickname && expr.split(/\s+/).length !== 5) {
    return { valid: false, error: "Use 5 fields: minute, hour, day of month, month, day of week.", runs: [] }
  }
  let job: Cron
  try {
    job = new Cron(isNickname ? NICKNAMES[expr.toLowerCase()] : expr, { paused: true, timezone })
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/^CronPattern:\s*/i, "") : ""
    return { valid: false, error: message ? `Invalid schedule: ${message}` : "Invalid schedule. Check each field.", runs: [] }
  }
  const runs = count > 0 ? job.nextRuns(count) : []
  job.stop()
  if (count > 0 && runs.length === 0) {
    return { valid: false, error: "This schedule never runs (for example, February 30). Pick another day.", runs: [] }
  }
  return { valid: true, runs }
}

function weekdayName(day: number, locale: string | undefined, style: "long" | "short"): string {
  // 2024-01-07 was a Sunday (cron day 0).
  try {
    return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 7 + day)))
  } catch {
    return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day] ?? String(day)
  }
}

function listFormat(items: string[], locale?: string): string {
  try {
    return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(items)
  } catch {
    return items.join(", ")
  }
}

/** Human-readable sentence, e.g. "Runs every day at 3:00 AM". */
function describeCron(expression: string, options: { locale?: string; hourCycle?: 12 | 24 } = {}): string {
  const { locale, hourCycle } = options
  const parts = parseCronPreset(expression)
  const at = formatTimeLabel(formatTimeValue(parts.hour, parts.minute), locale, hourCycle)
  switch (parts.preset) {
    case "hourly":
      return parts.minute === 0 ? "Runs every hour, on the hour" : `Runs every hour at minute ${parts.minute}`
    case "daily":
      return `Runs every day at ${at}`
    case "weekly": {
      const days = parts.weekdays
      if (days.length === 7) return `Runs every day at ${at}`
      if (days.join(",") === "1,2,3,4,5") return `Runs every weekday at ${at}`
      // Monday-first ordering reads naturally ("Monday and Sunday" rather than "Sunday and Monday").
      const ordered = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      return `Runs every ${listFormat(ordered.map((d) => weekdayName(d, locale, "long")), locale)} at ${at}`
    }
    case "monthly":
      return `Runs on day ${parts.dayOfMonth} of every month at ${at}`
    default: {
      const expr = expression.trim()
      if (expr === "* * * * *") return "Runs every minute"
      const everyMinutes = /^\*\/(\d+) \* \* \* \*$/.exec(expr)
      if (everyMinutes) return `Runs every ${everyMinutes[1]} minutes`
      const everyHours = /^(\d{1,2}) \*\/(\d+) \* \* \*$/.exec(expr)
      if (everyHours) return `Runs every ${everyHours[2]} hours at minute ${Number(everyHours[1])}`
      if (expr.toLowerCase() === "@yearly" || expr.toLowerCase() === "@annually") return "Runs once a year on January 1 at midnight"
      return "Runs on a custom schedule"
    }
  }
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const PRESET_LABELS: Record<CronPreset, string> = {
  hourly: "Every hour",
  daily: "Every day",
  weekly: "Every week",
  monthly: "Every month",
  custom: "Custom",
}

/** Monday-first display order, cron numbering. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]
const MINUTE_OPTIONS = Array.from({ length: 12 }, (_, i) => i * 5)
const DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => i + 1)

interface CronInputProps {
  /** 5-field cron expression (or @daily etc.). Suggested default: "0 3 * * *". */
  value: string
  onChange: (value: string, info: { valid: boolean; error?: string }) => void
  /** IANA timezone the schedule runs in (e.g. schedules.timezone). Default: the browser's. */
  timezone?: string
  locale?: string
  hourCycle?: 12 | 24
  /** Applied to the frequency Select trigger so `<Label htmlFor>` works. */
  id?: string
  disabled?: boolean
  className?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  /** Prefix for sub-element test ids: `${testId}-preset`, `-custom`, `-preview`, `-runs`. */
  "data-testid"?: string
}

const SELECT_TRIGGER = "pointer-coarse:h-11"
const SELECT_ITEM = "pointer-coarse:min-h-11"

function CronInput({
  value,
  onChange,
  timezone,
  locale,
  hourCycle,
  id,
  disabled,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": testId,
}: CronInputProps) {
  const hydrated = useIsHydrated()
  // Server and first client render use a fixed locale/zone so hydration matches.
  const fmtLocale = hydrated ? locale : (locale ?? "en-US")
  const zone = timezone ?? (hydrated ? browserTimeZone() : undefined)

  const parsed = parseCronPreset(value)
  const [mode, setMode] = React.useState<CronPreset>(parsed.preset)
  const effective: CronPreset = mode === "custom" || parsed.preset === "custom" ? "custom" : parsed.preset

  const inspection = React.useMemo(
    // Next runs depend on "now" and the zone: only compute them in the browser.
    () => inspectCron(value, zone, hydrated ? 3 : 0),
    [value, zone, hydrated]
  )

  const uid = React.useId()
  const errorId = `${uid}-error`
  const helpId = `${uid}-help`
  const previewId = `${uid}-preview`

  const emit = (next: string) => {
    // count 1 so "never runs" patterns (Feb 30) are reported as invalid too.
    const result = inspectCron(next, zone, 1)
    onChange(next, { valid: result.valid, error: result.error })
  }

  const update = (patch: Partial<CronParts>) => {
    const base = parsed.preset === "custom" ? { ...DEFAULT_PARTS } : parsed
    emit(buildCron({ ...base, preset: effective, ...patch }))
  }

  const onPresetChange = (next: string) => {
    const preset = next as CronPreset
    setMode(preset)
    if (preset === "custom") return // keep the current expression as the starting point
    const base = parsed.preset === "custom" ? DEFAULT_PARTS : parsed
    emit(buildCron({ ...base, preset }))
  }

  const time = formatTimeValue(parsed.hour, parsed.minute)
  const sub = (suffix: string) => (testId ? `${testId}-${suffix}` : undefined)
  const runFormat = React.useMemo(() => {
    try {
      return new Intl.DateTimeFormat(fmtLocale, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: zone,
        ...(hourCycle ? { hour12: hourCycle === 12 } : {}),
      })
    } catch {
      return new Intl.DateTimeFormat(fmtLocale, { dateStyle: "medium", timeStyle: "short" })
    }
  }, [fmtLocale, zone, hourCycle])

  const muted = "text-sm text-muted-foreground"

  return (
    <div
      role="group"
      aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? "Schedule")}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={previewId}
      data-slot="cron-input"
      data-testid={testId}
      className={cn("flex flex-col gap-3", className)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select value={effective} onValueChange={onPresetChange} disabled={disabled}>
          <SelectTrigger id={id} aria-label="Frequency" data-testid={sub("preset")} className={cn("w-40", SELECT_TRIGGER)}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {(Object.keys(PRESET_LABELS) as CronPreset[]).map((preset) => (
              <SelectItem key={preset} value={preset} className={SELECT_ITEM}>
                {PRESET_LABELS[preset]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {effective === "hourly" ? (
          <>
            <span className={muted}>at minute</span>
            <Select
              value={String(parsed.minute)}
              onValueChange={(v) => update({ minute: Number(v) })}
              disabled={disabled}
            >
              <SelectTrigger aria-label="Minute past the hour" className={cn("w-20 tabular-nums", SELECT_TRIGGER)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-64">
                {[...new Set([...MINUTE_OPTIONS, parsed.minute])]
                  .sort((a, b) => a - b)
                  .map((m) => (
                    <SelectItem key={m} value={String(m)} className={cn("tabular-nums", SELECT_ITEM)}>
                      {String(m).padStart(2, "0")}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </>
        ) : null}

        {effective === "monthly" ? (
          <>
            <span className={muted}>on day</span>
            <Select
              value={String(parsed.dayOfMonth)}
              onValueChange={(v) => update({ dayOfMonth: Number(v) })}
              disabled={disabled}
            >
              <SelectTrigger aria-label="Day of month" className={cn("w-20 tabular-nums", SELECT_TRIGGER)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-64">
                {DAY_OPTIONS.map((d) => (
                  <SelectItem key={d} value={String(d)} className={cn("tabular-nums", SELECT_ITEM)}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        ) : null}

        {effective === "daily" || effective === "weekly" || effective === "monthly" ? (
          <>
            <span className={muted}>at</span>
            <TimePicker
              aria-label="Time"
              value={time}
              minuteStep={5}
              hourCycle={hourCycle}
              locale={locale}
              disabled={disabled}
              onChange={(next) => {
                if (!next) return
                const [h, m] = next.split(":").map(Number)
                update({ hour: h, minute: m })
              }}
            />
          </>
        ) : null}
      </div>

      {effective === "monthly" && parsed.dayOfMonth > 28 ? (
        <p className="text-xs text-muted-foreground">
          Months without day {parsed.dayOfMonth} are skipped. Pick day 28 or earlier to run every month.
        </p>
      ) : null}

      {effective === "weekly" ? (
        <ToggleGroup
          type="multiple"
          variant="outline"
          spacing={0}
          aria-label="Days of the week"
          disabled={disabled}
          value={parsed.weekdays.map(String)}
          onValueChange={(next: string[]) => {
            if (next.length === 0) return // at least one day
            update({ weekdays: next.map(Number) })
          }}
          className="flex-wrap"
        >
          {WEEK_ORDER.map((d) => (
            <ToggleGroupItem
              key={d}
              value={String(d)}
              aria-label={weekdayName(d, fmtLocale, "long")}
              className="min-w-11 pointer-coarse:h-11 aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90"
            >
              {weekdayName(d, fmtLocale, "short")}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}

      {effective === "custom" ? (
        <div className="flex flex-col gap-1.5">
          <Input
            value={value}
            onChange={(e) => emit(e.currentTarget.value)}
            disabled={disabled}
            aria-label="Cron expression"
            aria-invalid={!inspection.valid || undefined}
            aria-describedby={inspection.valid ? helpId : `${errorId} ${helpId}`}
            placeholder={DEFAULT_CRON}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            data-testid={sub("custom")}
            className="font-mono pointer-coarse:h-11"
          />
          <p id={helpId} className="text-xs text-muted-foreground">
            Five fields: minute, hour, day of month, month, day of week. For example{" "}
            <code className="font-mono">30 2 * * 1-5</code> runs at 02:30 on weekdays.
          </p>
        </div>
      ) : null}

      <div id={previewId} aria-live="polite" className="flex flex-col gap-1 text-sm" data-testid={sub("preview")}>
        {inspection.valid ? (
          <p>{describeCron(value, { locale: fmtLocale, hourCycle })}</p>
        ) : (
          <p id={errorId} className="text-destructive">
            {inspection.error}
          </p>
        )}
        {inspection.valid && inspection.runs.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            <span className="text-xs text-muted-foreground">Next runs</span>
            <ul className="flex flex-col gap-0.5 tabular-nums text-muted-foreground" data-testid={sub("runs")}>
              {inspection.runs.map((run) => (
                <li key={run.getTime()}>
                  <time dateTime={run.toISOString()}>{runFormat.format(run)}</time>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">{zone ? `Times in ${zone}` : "Times in your local time zone"}</p>
      </div>
    </div>
  )
}

export { CronInput, DEFAULT_CRON, buildCron, describeCron, inspectCron, parseCronPreset }
export type { CronInputProps, CronInspection, CronParts, CronPreset }
