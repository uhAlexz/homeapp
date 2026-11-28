"use client"

/**
 * DatePicker (Popover + Calendar) and DateTimePicker (DatePicker + TimePicker).
 * No native <input type="date|datetime-local">. Dates are local-time `Date`s; the
 * optional hidden input posts "YYYY-MM-DD" / "YYYY-MM-DDTHH:mm".
 */

import * as React from "react"
import { cn } from "cn"
import { CalendarIcon, XIcon } from "lucide-react"
import type { Matcher } from "react-day-picker"

import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { TimePicker, formatTimeValue, parseTime } from "@/components/ui/time-picker"

const pad = (n: number) => String(n).padStart(2, "0")

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/** Local calendar date as "YYYY-MM-DD". */
function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Parse "YYYY-MM-DD" as a local date (not UTC, unlike `new Date("2024-01-02")`). */
function parseISODate(value: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "")
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

function formatDate(date: Date, locale?: string, options?: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(locale, options ?? { dateStyle: "medium" }).format(date)
  } catch {
    return toISODate(date)
  }
}

function clampDate(date: Date, min?: Date, max?: Date): Date {
  if (min && date < startOfDay(min)) return startOfDay(min)
  if (max && date > startOfDay(max)) return startOfDay(max)
  return date
}

interface DatePickerProps {
  /** `undefined` = uncontrolled (use `defaultValue`). */
  value?: Date | null
  defaultValue?: Date | null
  onChange?: (date: Date | null) => void
  /** Applied to the trigger button so `<Label htmlFor>` works. */
  id?: string
  name?: string
  placeholder?: string
  /** Earliest/latest selectable day (inclusive). Also limits month navigation. */
  min?: Date
  max?: Date
  /** Extra DayPicker matchers, e.g. `{ dayOfWeek: [0, 6] }` or `(d) => isHoliday(d)`. */
  disabledDates?: Matcher | Matcher[]
  disabled?: boolean
  /** Show the clear (×) button when a date is set. Default true. */
  clearable?: boolean
  locale?: string
  /** Trigger text format. Default `{ dateStyle: "medium" }`. */
  formatOptions?: Intl.DateTimeFormatOptions
  /** "dropdown" adds month/year Selects (good for far-away dates). */
  captionLayout?: "label" | "dropdown"
  align?: "start" | "center" | "end"
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
  "data-testid"?: string
}

function DatePicker({
  value,
  defaultValue = null,
  onChange,
  id,
  name,
  placeholder = "Pick a date",
  min,
  max,
  disabledDates,
  disabled,
  clearable = true,
  locale,
  formatOptions,
  captionLayout = "label",
  align = "start",
  open: openProp,
  onOpenChange,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
}: DatePickerProps) {
  const [inner, setInner] = React.useState<Date | null>(defaultValue)
  const current = value !== undefined ? value : inner
  const [openInner, setOpenInner] = React.useState(false)
  const open = openProp ?? openInner
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOpenInner(next)
    onOpenChange?.(next)
  }
  const valueId = React.useId()
  const nameId = React.useId()

  const emit = (next: Date | null) => {
    if (value === undefined) setInner(next)
    onChange?.(next)
  }

  const matchers: Matcher[] = [
    ...(min ? [{ before: startOfDay(min) }] : []),
    ...(max ? [{ after: startOfDay(max) }] : []),
    ...(disabledDates === undefined ? [] : Array.isArray(disabledDates) ? disabledDates : [disabledDates]),
  ]

  const label = current ? formatDate(current, locale, formatOptions) : placeholder
  const showClear = clearable && current !== null && !disabled

  return (
    <div className={cn("relative w-full", className)} data-slot="date-picker">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            data-testid={testId}
            data-empty={current === null || undefined}
            // Name = field label + current value ("Start date Jan 3, 2026"). With only
            // <Label htmlFor={id}>, the label alone names the button.
            aria-labelledby={
              ariaLabelledBy ? `${ariaLabelledBy} ${valueId}` : ariaLabel ? `${nameId} ${valueId}` : undefined
            }
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid || undefined}
            className={cn(
              "w-full justify-start gap-2 text-left font-normal pointer-coarse:h-11 data-empty:text-muted-foreground",
              showClear && "pr-9"
            )}
          >
            {ariaLabel && !ariaLabelledBy ? (
              <span id={nameId} className="sr-only">
                {ariaLabel}
              </span>
            ) : null}
            <CalendarIcon aria-hidden="true" className="text-muted-foreground" />
            {/* Locale formatting can differ between server and browser. */}
            <span id={valueId} className="truncate tabular-nums" suppressHydrationWarning>
              {label}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align={align} className="w-auto p-0">
          <Calendar
            mode="single"
            autoFocus
            selected={current ?? undefined}
            defaultMonth={current ?? clampDate(startOfDay(new Date()), min, max)}
            startMonth={min}
            endMonth={max}
            captionLayout={captionLayout}
            disabled={matchers}
            onSelect={(day: Date | undefined) => {
              // Clicking the selected day again deselects in DayPicker; only clear when allowed.
              if (day || clearable) emit(day ?? null)
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
      {showClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear date"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground pointer-coarse:size-8"
          onClick={() => emit(null)}
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
      {name ? <input type="hidden" name={name} value={current ? toISODate(current) : ""} /> : null}
    </div>
  )
}

interface DateTimePickerProps
  extends Omit<DatePickerProps, "value" | "defaultValue" | "onChange" | "name" | "formatOptions"> {
  value?: Date | null
  defaultValue?: Date | null
  onChange?: (date: Date | null) => void
  /** Posts "YYYY-MM-DDTHH:mm" (local). */
  name?: string
  /** Time used when a date is picked before a time. Default "00:00". */
  defaultTime?: string
  minuteStep?: number
  hourCycle?: 12 | 24
  dateFormatOptions?: Intl.DateTimeFormatOptions
}

function DateTimePicker({
  value,
  defaultValue = null,
  onChange,
  name,
  defaultTime = "00:00",
  minuteStep,
  hourCycle,
  dateFormatOptions,
  id,
  locale,
  disabled,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "data-testid": testId,
  ...dateProps
}: DateTimePickerProps) {
  const [inner, setInner] = React.useState<Date | null>(defaultValue)
  const current = value !== undefined ? value : inner
  const emit = (next: Date | null) => {
    if (value === undefined) setInner(next)
    onChange?.(next)
  }
  const time = current ? formatTimeValue(current.getHours(), current.getMinutes()) : null

  const withTime = (day: Date, hhmm: string | null) => {
    const t = parseTime(hhmm) ?? parseTime(defaultTime) ?? { h: 0, m: 0 }
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), t.h, t.m)
  }

  return (
    <div
      role="group"
      aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? "Date and time")}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      data-slot="date-time-picker"
      data-testid={testId}
      className={cn("flex w-full flex-wrap items-center gap-2", className)}
    >
      <DatePicker
        {...dateProps}
        id={id}
        locale={locale}
        disabled={disabled}
        formatOptions={dateFormatOptions}
        aria-label="Date"
        aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid}
        className="min-w-0 flex-1"
        value={current ? startOfDay(current) : null}
        onChange={(day) => emit(day ? withTime(day, time) : null)}
      />
      <TimePicker
        aria-label="Time"
        aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid}
        disabled={disabled}
        locale={locale}
        hourCycle={hourCycle}
        minuteStep={minuteStep}
        value={time}
        onChange={(next) => emit(withTime(current ?? startOfDay(new Date()), next))}
      />
      {name ? (
        <input
          type="hidden"
          name={name}
          value={current ? `${toISODate(current)}T${formatTimeValue(current.getHours(), current.getMinutes())}` : ""}
        />
      ) : null}
    </div>
  )
}

export { DatePicker, DateTimePicker, formatDate, parseISODate, toISODate }
export type { DatePickerProps, DateTimePickerProps }
