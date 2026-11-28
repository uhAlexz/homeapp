"use client"

/**
 * TimePicker — segmented hour/minute (+ AM/PM on 12-hour locales) spinbuttons, never a native
 * <input type="time">. Value is a 24-hour "HH:mm" string (or null). Keyboard: ↑/↓ change the
 * focused segment (minutes by `minuteStep`), typing digits auto-advances, ←/→ move between
 * segments, A/P set the period. 44px tall on coarse pointers; numeric keyboard on mobile.
 */

import * as React from "react"
import { cn } from "cn"

// ---------------------------------------------------------------------------
// Helpers (exported for DateTimePicker / CronInput)
// ---------------------------------------------------------------------------

const subscribeNoop = () => () => {}

/** false during SSR + hydration, true afterwards — for locale/timezone-dependent output. */
function useIsHydrated(): boolean {
  return React.useSyncExternalStore(subscribeNoop, () => true, () => false)
}

const pad = (n: number) => String(n).padStart(2, "0")

function parseTime(value: string | null | undefined): { h: number; m: number } | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value ?? "")
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h > 23 || m > 59) return null
  return { h, m }
}

const formatTimeValue = (h: number, m: number) => `${pad(h)}:${pad(m)}`

/** Whether the locale formats hours on a 12-hour clock (en-US yes, en-GB/de no). */
function localeUses12h(locale?: string): boolean {
  try {
    return Boolean(new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12)
  } catch {
    return false
  }
}

/** Localised "AM"/"PM" labels. */
function dayPeriodLabels(locale?: string): [string, string] {
  try {
    const fmt = new Intl.DateTimeFormat(locale, { hour: "numeric", hour12: true, timeZone: "UTC" })
    const label = (h: number) =>
      fmt.formatToParts(new Date(Date.UTC(2020, 0, 1, h))).find((p) => p.type === "dayPeriod")?.value
    return [label(9) ?? "AM", label(21) ?? "PM"]
  } catch {
    return ["AM", "PM"]
  }
}

/** Format "HH:mm" for display in the user's locale, e.g. "3:00 AM" / "03:00". */
function formatTimeLabel(value: string, locale?: string, hourCycle?: 12 | 24): string {
  const t = parseTime(value)
  if (!t) return value
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
      ...(hourCycle ? { hour12: hourCycle === 12 } : {}),
    }).format(new Date(Date.UTC(2020, 0, 1, t.h, t.m)))
  } catch {
    return value
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

type Segment = "hour" | "minute"

interface TimePickerProps {
  /** "HH:mm" (24-hour). `undefined` = uncontrolled (use `defaultValue`). */
  value?: string | null
  defaultValue?: string | null
  onChange?: (value: string | null) => void
  /** Applied to the hour segment, so `<Label htmlFor>` focuses it. */
  id?: string
  /** Renders a hidden input with the "HH:mm" value for native form posts. */
  name?: string
  disabled?: boolean
  /** Minute increment for ↑/↓ (typed minutes are kept as typed). Default 1; use 5 for schedules. */
  minuteStep?: number
  /** Force 12/24-hour display; default follows the locale (after hydration). */
  hourCycle?: 12 | 24
  locale?: string
  className?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
  "data-testid"?: string
}

const SEGMENT_CLASS =
  "h-full w-[2.25ch] min-w-0 rounded-sm bg-transparent p-0 text-center tabular-nums outline-none caret-transparent placeholder:text-muted-foreground focus:bg-accent focus:text-accent-foreground disabled:cursor-not-allowed"

function TimePicker({
  value,
  defaultValue = null,
  onChange,
  id,
  name,
  disabled,
  minuteStep = 1,
  hourCycle,
  locale,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
}: TimePickerProps) {
  const hydrated = useIsHydrated()
  const twelve = hourCycle ? hourCycle === 12 : hydrated && localeUses12h(locale)
  const [amLabel, pmLabel] = React.useMemo(() => dayPeriodLabels(locale), [locale])

  const [inner, setInner] = React.useState<string | null>(defaultValue)
  const current = value !== undefined ? value : inner
  const parsed = parseTime(current)

  const [draft, setDraftState] = React.useState<{ seg: Segment; text: string } | null>(null)
  // Mirror for blur handlers that run synchronously after a focus move (state would be stale).
  const draftRef = React.useRef(draft)
  const setDraft = (next: { seg: Segment; text: string } | null) => {
    draftRef.current = next
    setDraftState(next)
  }

  const hourRef = React.useRef<HTMLInputElement>(null)
  const minuteRef = React.useRef<HTMLInputElement>(null)
  const periodRef = React.useRef<HTMLSpanElement>(null)
  const uid = React.useId()
  const hourLabelId = `${uid}-h`
  const minuteLabelId = `${uid}-m`
  const periodLabelId = `${uid}-p`
  const step = Math.min(Math.max(1, Math.floor(minuteStep)), 30)

  const emit = (next: string | null) => {
    if (value === undefined) setInner(next)
    onChange?.(next)
  }

  const isPM = parsed ? parsed.h >= 12 : false

  const commitHour = (display: number) => {
    const h24 = twelve ? (display % 12) + (isPM ? 12 : 0) : display
    emit(formatTimeValue(Math.min(Math.max(h24, 0), 23), parsed?.m ?? 0))
  }
  const commitMinute = (m: number) => {
    emit(formatTimeValue(parsed?.h ?? 0, Math.min(Math.max(m, 0), 59)))
  }

  const focusSegment = (el: HTMLElement | null) => {
    el?.focus()
    if (el instanceof HTMLInputElement) el.select()
  }

  const stepHour = (dir: 1 | -1) => {
    const base = parsed ?? { h: dir > 0 ? -1 : 0, m: 0 }
    emit(formatTimeValue((base.h + dir + 24) % 24, base.m))
  }
  const stepMinute = (dir: 1 | -1) => {
    const base = parsed ?? { h: 0, m: dir > 0 ? -step : 0 }
    const raw = dir > 0 ? (Math.floor(base.m / step) + 1) * step : (Math.ceil(base.m / step) - 1) * step
    emit(formatTimeValue(base.h, ((raw % 60) + 60) % 60))
  }
  const togglePeriod = (pm?: boolean) => {
    const base = parsed ?? { h: 0, m: 0 }
    const wantPM = pm ?? !(base.h >= 12)
    if (wantPM === base.h >= 12) return
    emit(formatTimeValue((base.h + 12) % 24, base.m))
  }

  /** Digits typed into a segment; a fresh edit (no draft yet) only counts the new keystroke. */
  const typedDigits = (seg: Segment, raw: string, previous: string) => {
    const fresh = draftRef.current?.seg !== seg
    const text = fresh && raw.length > previous.length ? raw.slice(-1) : raw
    return text.replace(/\D/g, "").slice(0, 2)
  }

  const onHourInput = (raw: string) => {
    const digits = typedDigits("hour", raw, hourText)
    if (!digits) return setDraft({ seg: "hour", text: "" })
    const n = Number(digits)
    const firstDigitMax = twelve ? 1 : 2
    if (digits.length === 2 || n > firstDigitMax) {
      const display = twelve ? Math.min(Math.max(n, 1), 12) : Math.min(n, 23)
      setDraft(null)
      commitHour(display)
      focusSegment(minuteRef.current)
    } else {
      setDraft({ seg: "hour", text: digits })
    }
  }

  const onMinuteInput = (raw: string) => {
    const digits = typedDigits("minute", raw, minuteText)
    if (!digits) return setDraft({ seg: "minute", text: "" })
    const n = Number(digits)
    if (digits.length === 2 || n > 5) {
      setDraft(null)
      commitMinute(n)
      if (twelve) focusSegment(periodRef.current)
    } else {
      setDraft({ seg: "minute", text: digits })
    }
  }

  const onSegmentBlur = (seg: Segment) => {
    const d = draftRef.current
    if (!d || d.seg !== seg) return
    setDraft(null)
    if (!d.text) return // emptied then left: keep the previous value
    const n = Number(d.text)
    if (seg === "hour") commitHour(twelve ? Math.min(Math.max(n, 1), 12) : Math.min(n, 23))
    else commitMinute(n)
  }

  // Called from inline handlers (not a curried factory invoked during render) so the refs it
  // touches are only read in event handlers.
  const onSegmentKeyDown = (seg: Segment, event: React.KeyboardEvent<HTMLInputElement>) => {
    const el = event.currentTarget
    switch (event.key) {
      case "ArrowUp":
      case "ArrowDown": {
        event.preventDefault()
        setDraft(null)
        const dir = event.key === "ArrowUp" ? 1 : -1
        if (seg === "hour") stepHour(dir)
        else stepMinute(dir)
        requestAnimationFrame(() => el.select())
        return
      }
      case "ArrowRight":
        if (el.selectionStart === el.value.length || el.selectionEnd === el.value.length) {
          event.preventDefault()
          focusSegment(seg === "hour" ? minuteRef.current : twelve ? periodRef.current : null)
        }
        return
      case "ArrowLeft":
        if (el.selectionStart === 0 && seg === "minute") {
          event.preventDefault()
          focusSegment(hourRef.current)
        }
        return
      case "Backspace":
        if (seg === "minute" && el.value === "") {
          event.preventDefault()
          focusSegment(hourRef.current)
        }
        return
      case ":":
      case ".":
        if (seg === "hour") {
          event.preventDefault()
          focusSegment(minuteRef.current)
        }
        return
      default:
        if (twelve && (event.key === "a" || event.key === "A" || event.key === "p" || event.key === "P")) {
          event.preventDefault()
          togglePeriod(event.key.toLowerCase() === "p")
        }
    }
  }

  const displayHour = parsed ? (twelve ? parsed.h % 12 || 12 : parsed.h) : null
  const hourText = draft?.seg === "hour" ? draft.text : displayHour === null ? "" : pad(displayHour)
  const minuteText = draft?.seg === "minute" ? draft.text : parsed ? pad(parsed.m) : ""

  const labelled = (segmentId: string) => (ariaLabelledBy ? `${ariaLabelledBy} ${segmentId}` : segmentId)

  return (
    <div
      role="group"
      aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? "Time")}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      aria-disabled={disabled || undefined}
      data-slot="time-picker"
      data-testid={testId}
      data-invalid={ariaInvalid || undefined}
      className={cn(
        "flex h-8 w-fit items-center gap-0.5 rounded-lg border border-input bg-transparent px-2 text-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 data-invalid:border-destructive data-invalid:ring-3 data-invalid:ring-destructive/20 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 pointer-coarse:h-11 dark:bg-input/30",
        className
      )}
      onClick={(event) => {
        // Clicking the frame (not a segment) focuses the hour, like a native field.
        if (event.target === event.currentTarget && !disabled) focusSegment(hourRef.current)
      }}
    >
      <span id={hourLabelId} className="sr-only">Hours</span>
      <span id={minuteLabelId} className="sr-only">Minutes</span>
      <span id={periodLabelId} className="sr-only">AM/PM</span>
      <input
        ref={hourRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        role="spinbutton"
        aria-labelledby={labelled(hourLabelId)}
        aria-valuenow={displayHour ?? undefined}
        aria-valuemin={twelve ? 1 : 0}
        aria-valuemax={twelve ? 12 : 23}
        aria-valuetext={displayHour === null ? "Empty" : String(displayHour)}
        aria-invalid={ariaInvalid || undefined}
        placeholder="--"
        disabled={disabled}
        value={hourText}
        className={SEGMENT_CLASS}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onHourInput(e.currentTarget.value)}
        onBlur={() => onSegmentBlur("hour")}
        onKeyDown={(e) => onSegmentKeyDown("hour", e)}
      />
      <span aria-hidden="true" className="text-muted-foreground">:</span>
      <input
        ref={minuteRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        role="spinbutton"
        aria-labelledby={labelled(minuteLabelId)}
        aria-valuenow={parsed?.m}
        aria-valuemin={0}
        aria-valuemax={59}
        aria-valuetext={parsed ? pad(parsed.m) : "Empty"}
        aria-invalid={ariaInvalid || undefined}
        placeholder="--"
        disabled={disabled}
        value={minuteText}
        className={SEGMENT_CLASS}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onMinuteInput(e.currentTarget.value)}
        onBlur={() => onSegmentBlur("minute")}
        onKeyDown={(e) => onSegmentKeyDown("minute", e)}
      />
      {twelve ? (
        <span
          ref={periodRef}
          role="spinbutton"
          tabIndex={disabled ? -1 : 0}
          aria-labelledby={labelled(periodLabelId)}
          aria-valuenow={isPM ? 1 : 0}
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuetext={isPM ? pmLabel : amLabel}
          aria-disabled={disabled || undefined}
          className="ml-1 flex h-full cursor-default items-center rounded-sm px-1 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground aria-disabled:cursor-not-allowed"
          onClick={() => {
            if (!disabled) togglePeriod()
          }}
          onKeyDown={(event) => {
            if (disabled) return
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault()
              togglePeriod()
            } else if (event.key === "ArrowLeft" || event.key === "Backspace") {
              event.preventDefault()
              focusSegment(minuteRef.current)
            } else if (/^[ap]$/i.test(event.key)) {
              event.preventDefault()
              togglePeriod(event.key.toLowerCase() === "p")
            }
          }}
        >
          {isPM ? pmLabel : amLabel}
        </span>
      ) : null}
      {name ? <input type="hidden" name={name} value={current ?? ""} /> : null}
    </div>
  )
}

export {
  TimePicker,
  formatTimeLabel,
  formatTimeValue,
  localeUses12h,
  parseTime,
  useIsHydrated,
}
export type { TimePickerProps }
