import type { FormEvent, ReactNode } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Dokploy-style settings section: a Card with title + description, the form body,
 * and a footer with a muted hint on the left and the primary action on the right.
 * With `onSubmit` the whole card is a <form> (Enter submits).
 */
export function SettingsSection({
  title,
  description,
  hint,
  dirty = false,
  action,
  onSubmit,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  hint?: ReactNode;
  /** When true the footer hint reads "Unsaved changes" (the section differs from what's saved). */
  dirty?: boolean;
  action?: ReactNode;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
  className?: string;
}) {
  const card = (
    <Card className={cn("gap-5", className)}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-5">{children}</CardContent>
      {hint || action || dirty ? (
        <CardFooter className="justify-between gap-4 py-3">
          <div className="min-w-0 text-xs text-muted-foreground sm:text-sm" aria-live="polite">
            {dirty ? (
              <span className="inline-flex items-center gap-2">
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-foreground/60" />
                Unsaved changes
              </span>
            ) : (
              hint
            )}
          </div>
          {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
        </CardFooter>
      ) : null}
    </Card>
  );
  if (!onSubmit) return card;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(e);
      }}
    >
      {card}
    </form>
  );
}

/** Live "12 / 40" character counter for a length-limited field. */
export function CharCount({ value, max, id }: { value: string; max: number; id?: string }) {
  return (
    <span id={id} className="block text-right tabular-nums">
      <span className="sr-only">Characters used: </span>
      {value.length} / {max}
    </span>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  hintId,
  children,
  className,
  labelClassName,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  /** id for the hint paragraph, so the control can reference it with aria-describedby. */
  hintId?: string;
  children: ReactNode;
  className?: string;
  labelClassName?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      {htmlFor ? (
        <Label htmlFor={htmlFor} className={labelClassName}>
          {label}
        </Label>
      ) : (
        <p className={cn("text-sm leading-none font-medium", labelClassName)}>{label}</p>
      )}
      {children}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
