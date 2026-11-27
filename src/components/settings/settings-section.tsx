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
  action,
  onSubmit,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  hint?: ReactNode;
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
      {hint || action ? (
        <CardFooter className="justify-between gap-4 py-3">
          <div className="min-w-0 text-xs text-muted-foreground sm:text-sm">{hint}</div>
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

export function Field({
  label,
  htmlFor,
  hint,
  children,
  className,
  labelClassName,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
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
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
