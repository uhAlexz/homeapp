"use client"

/**
 * Combobox — Popover + Command (cmdk). Single or multi select, searchable, optional async
 * options (`loadOptions`, debounced, abortable), loading/empty/error states and an optional
 * "Create …" item. The trigger is a button with role="combobox" (select-only combobox
 * pattern), so tests use getByRole("combobox", { name }) + click an option, not selectOption.
 */

import * as React from "react"
import { cn } from "cn"
import { ChevronsUpDownIcon, Loader2Icon, PlusIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

interface ComboboxOption {
  value: string
  label: string
  description?: string
  /** Leading visual (e.g. <AppIcon size="sm" />). */
  icon?: React.ReactNode
  disabled?: boolean
  /** Extra search terms. */
  keywords?: string[]
  /** Options with the same group render under one heading (in first-seen order). */
  group?: string
}

interface ComboboxCommonProps {
  options?: ComboboxOption[]
  /** Async source; receives the query ("" on open). Replaces client-side filtering. */
  loadOptions?: (query: string, signal: AbortSignal) => Promise<ComboboxOption[]>
  debounceMs?: number
  /** Labels for already-selected values that aren't in the current (async) results. */
  selectedOptions?: ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  loadingText?: string
  /** Show a "Create “query”" item when nothing matches the query exactly. */
  creatable?: boolean
  /** Return the created option (selected afterwards). Without it, the query itself becomes the value. */
  onCreate?: (query: string) => ComboboxOption | void | Promise<ComboboxOption | void>
  createLabel?: (query: string) => string
  /** Applied to the trigger so `<Label htmlFor>` works. */
  id?: string
  /** Hidden input(s) for native form posts. */
  name?: string
  disabled?: boolean
  className?: string
  contentClassName?: string
  align?: "start" | "center" | "end"
  open?: boolean
  onOpenChange?: (open: boolean) => void
  "aria-label"?: string
  "aria-labelledby"?: string
  "aria-describedby"?: string
  "aria-invalid"?: boolean
  "data-testid"?: string
}

interface ComboboxSingleProps extends ComboboxCommonProps {
  multiple?: false
  value: string | null
  onChange: (value: string | null, option: ComboboxOption | null) => void
  /** Show a clear (×) button and allow deselecting the current option. */
  clearable?: boolean
}

interface ComboboxMultipleProps extends ComboboxCommonProps {
  multiple: true
  value: string[]
  onChange: (value: string[], options: ComboboxOption[]) => void
  /** Labels shown in the trigger before "+N". Default 2. */
  maxDisplay?: number
}

type ComboboxProps = ComboboxSingleProps | ComboboxMultipleProps

const CREATE_PREFIX = "\u0000create:"

function groupOptions(options: ComboboxOption[]): { heading?: string; options: ComboboxOption[] }[] {
  const groups: { heading?: string; options: ComboboxOption[] }[] = []
  const byName = new Map<string | undefined, { heading?: string; options: ComboboxOption[] }>()
  for (const option of options) {
    let group = byName.get(option.group)
    if (!group) {
      group = { heading: option.group, options: [] }
      byName.set(option.group, group)
      groups.push(group)
    }
    group.options.push(option)
  }
  return groups
}

function Combobox(props: ComboboxProps) {
  const {
    options,
    loadOptions,
    debounceMs = 250,
    selectedOptions,
    placeholder = "Select…",
    searchPlaceholder = "Search…",
    emptyText = "No results. Try another search.",
    loadingText = "Loading…",
    creatable,
    onCreate,
    createLabel = (q: string) => `Create “${q}”`,
    id,
    name,
    disabled,
    className,
    contentClassName,
    align = "start",
    open: openProp,
    onOpenChange,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    "data-testid": testId,
  } = props

  const [openInner, setOpenInner] = React.useState(false)
  const open = openProp ?? openInner
  const [query, setQuery] = React.useState("")
  const [remote, setRemote] = React.useState<ComboboxOption[] | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [known, setKnown] = React.useState<Record<string, ComboboxOption>>({})
  const [creating, setCreating] = React.useState(false)

  const timer = React.useRef<number | null>(null)
  const abort = React.useRef<AbortController | null>(null)
  const valueId = React.useId()
  const nameId = React.useId()

  React.useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      abort.current?.abort()
    },
    []
  )

  const requestLoad = (q: string) => {
    if (!loadOptions) return
    if (timer.current !== null) window.clearTimeout(timer.current)
    abort.current?.abort()
    const run = () => {
      timer.current = null
      const controller = new AbortController()
      abort.current = controller
      setLoading(true)
      setLoadError(null)
      loadOptions(q, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return
          setRemote(result)
          setKnown((prev) => {
            const next = { ...prev }
            for (const o of result) next[o.value] = o
            return next
          })
          setLoading(false)
        },
        () => {
          if (controller.signal.aborted) return
          setLoading(false)
          setLoadError("Couldn't load options. Check your connection and search again.")
        }
      )
    }
    if (q) timer.current = window.setTimeout(run, debounceMs)
    else run()
  }

  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOpenInner(next)
    onOpenChange?.(next)
    if (next) {
      requestLoad("")
    } else {
      setQuery("")
      setLoadError(null)
      if (timer.current !== null) window.clearTimeout(timer.current)
      abort.current?.abort()
      setLoading(false)
    }
  }

  const list = loadOptions ? (remote ?? []) : (options ?? [])

  const findOption = (value: string): ComboboxOption =>
    list.find((o) => o.value === value) ??
    options?.find((o) => o.value === value) ??
    known[value] ??
    selectedOptions?.find((o) => o.value === value) ?? { value, label: value }

  const selectedValues = props.multiple ? props.value : props.value === null ? [] : [props.value]
  const isSelected = (value: string) => selectedValues.includes(value)

  const choose = (option: ComboboxOption) => {
    if (props.multiple) {
      const next = isSelected(option.value)
        ? props.value.filter((v) => v !== option.value)
        : [...props.value, option.value]
      props.onChange(next, next.map(findOption))
      return
    }
    if (props.value === option.value && props.clearable) props.onChange(null, null)
    else props.onChange(option.value, option)
    setOpen(false)
  }

  const trimmed = query.trim()
  const canCreate =
    Boolean(creatable) &&
    trimmed.length > 0 &&
    !list.some((o) => o.label.toLowerCase() === trimmed.toLowerCase() || o.value === trimmed)

  const create = async () => {
    if (creating) return
    setCreating(true)
    try {
      const result: unknown = await onCreate?.(trimmed)
      const created: ComboboxOption =
        typeof result === "object" && result !== null ? (result as ComboboxOption) : { value: trimmed, label: trimmed }
      setKnown((prev) => ({ ...prev, [created.value]: created }))
      setQuery("")
      choose(created)
    } catch (err) {
      setLoadError(
        err instanceof Error && err.message ? err.message : `Couldn't create “${trimmed}”. Try again.`
      )
    } finally {
      setCreating(false)
    }
  }

  // Trigger text
  let display: string | null = null
  if (props.multiple) {
    const labels = props.value.map((v) => findOption(v).label)
    const max = props.maxDisplay ?? 2
    if (labels.length > 0) {
      display = labels.slice(0, max).join(", ") + (labels.length > max ? ` +${labels.length - max}` : "")
    }
  } else if (props.value !== null) {
    display = findOption(props.value).label
  }
  const showClear = !props.multiple && props.clearable && props.value !== null && !disabled

  const labelledBy = ariaLabelledBy
    ? `${ariaLabelledBy} ${valueId}`
    : ariaLabel
      ? `${nameId} ${valueId}`
      : undefined

  return (
    <div className={cn("relative w-full", className)} data-slot="combobox">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-labelledby={labelledBy}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid || undefined}
            disabled={disabled}
            data-testid={testId}
            data-empty={display === null || undefined}
            className={cn(
              "w-full justify-between gap-2 font-normal pointer-coarse:h-11 data-empty:text-muted-foreground",
              showClear && "pr-9"
            )}
          >
            {ariaLabel && !ariaLabelledBy ? (
              <span id={nameId} className="sr-only">
                {ariaLabel}
              </span>
            ) : null}
            <span id={valueId} className="truncate">
              {display ?? placeholder}
            </span>
            {showClear ? null : <ChevronsUpDownIcon aria-hidden="true" className="text-muted-foreground" />}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align={align}
          className={cn("w-(--radix-popover-trigger-width) min-w-56 p-0", contentClassName)}
        >
          <Command shouldFilter={!loadOptions} loop label={searchPlaceholder}>
            <CommandInput
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              value={query}
              onValueChange={(next) => {
                setQuery(next)
                setLoadError(null)
                requestLoad(next)
              }}
            />
            <CommandList className="max-h-[min(18rem,50dvh)]">
              {loading ? (
                <div role="status" className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                  <Loader2Icon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
                  {loadingText}
                </div>
              ) : loadError ? (
                <div role="alert" className="px-2 py-3 text-sm text-destructive">
                  {loadError}
                </div>
              ) : (
                <CommandEmpty className="py-4 text-muted-foreground">{emptyText}</CommandEmpty>
              )}
              {!loading || list.length > 0
                ? groupOptions(list).map((group, index) => (
                    <CommandGroup key={group.heading ?? `group-${index}`} heading={group.heading}>
                      {group.options.map((option) => (
                        <CommandItem
                          key={option.value}
                          value={option.value}
                          keywords={[option.label, ...(option.keywords ?? [])]}
                          disabled={option.disabled}
                          data-checked={isSelected(option.value)}
                          onSelect={() => choose(option)}
                          className="pointer-coarse:min-h-11"
                        >
                          {option.icon}
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">{option.label}</span>
                            {option.description ? (
                              <span className="truncate text-xs text-muted-foreground">{option.description}</span>
                            ) : null}
                          </span>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  ))
                : null}
              {canCreate ? (
                <CommandGroup>
                  <CommandItem
                    forceMount
                    value={`${CREATE_PREFIX}${trimmed}`}
                    disabled={creating}
                    onSelect={() => void create()}
                    className="pointer-coarse:min-h-11"
                  >
                    <PlusIcon aria-hidden="true" />
                    <span className="truncate">{createLabel(trimmed)}</span>
                  </CommandItem>
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {showClear ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Clear selection"
          className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground pointer-coarse:size-8"
          onClick={() => {
            if (!props.multiple) props.onChange(null, null)
          }}
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
      {name
        ? selectedValues.map((v) => <input key={v} type="hidden" name={name} value={v} />)
        : null}
    </div>
  )
}

export { Combobox }
export type { ComboboxMultipleProps, ComboboxOption, ComboboxProps, ComboboxSingleProps }
