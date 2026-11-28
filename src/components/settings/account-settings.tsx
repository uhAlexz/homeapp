"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader } from "@/components/icons";
import { PasswordInput } from "@/components/password-input";
import { Button } from "@/components/ui/button";
import { apiFetch, useBeforeUnload } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Field, SettingsSection } from "./settings-section";
import { PasskeysSettings } from "./passkeys-settings";
import { TOUCH, useHydrated } from "./use-settings";

type PwField = "current" | "next" | "confirm";

const MIN_PASSWORD = 10;

export function AccountSettings({ username }: { username: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pw, setPw] = useState<Record<PwField, string>>({ current: "", next: "", confirm: "" });
  // A message tied to one field (shown under it), or a general one (field: null).
  const [pwError, setPwError] = useState<{ field: PwField | null; message: string } | null>(null);
  const [pwSaving, setPwSaving] = useState(false);
  const [done, setDone] = useState(false);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const dirty = !done && Boolean(pw.current || pw.next || pw.confirm);
  useBeforeUnload(dirty);

  function fail(field: PwField | null, message: string) {
    setPwError({ field, message });
    const ref = field === "current" ? currentRef : field === "next" ? nextRef : field === "confirm" ? confirmRef : null;
    ref?.current?.focus();
  }

  function update(field: PwField, value: string) {
    setPw((prev) => ({ ...prev, [field]: value }));
    if (pwError && (pwError.field === field || pwError.field === null)) setPwError(null);
  }

  async function changePassword() {
    setPwError(null);
    if (pw.next.length < MIN_PASSWORD) {
      fail("next", `New password must be at least ${MIN_PASSWORD} characters. Add ${MIN_PASSWORD - pw.next.length} more.`);
      return;
    }
    if (pw.next !== pw.confirm) {
      fail("confirm", "New passwords don't match. Re-enter the new password to confirm it.");
      return;
    }
    setPwSaving(true);
    const res = await apiFetch<{ ok: true }>("/api/account/password", {
      method: "POST",
      json: { currentPassword: pw.current, newPassword: pw.next },
    });
    if (!res.ok) {
      setPwSaving(false);
      if (res.status === 401) return; // apiFetch is already sending us to /login.
      const raw = (res.data as { field?: unknown } | null | undefined)?.field;
      const field: PwField | null = raw === "current" || raw === "next" || raw === "confirm" ? raw : null;
      fail(field, res.error || "Password didn't change. Try again.");
      return;
    }
    // Every session (this one included) is gone now; the login page says what happened.
    // Client-side navigation, so the unsaved-changes guard (beforeunload) can't fire.
    setDone(true);
    router.replace("/login?changed=1");
    router.refresh();
  }

  const errorFor = (field: PwField) => (pwError?.field === field ? pwError.message : null);
  const describedBy = (field: PwField, hintId?: string) => {
    const ids = [hintId, errorFor(field) ? `pw-${field}-error` : null].filter(Boolean);
    return ids.length ? ids.join(" ") : undefined;
  };

  const fieldError = (field: PwField) => {
    const message = errorFor(field);
    if (!message) return null;
    return (
      <p id={`pw-${field}-error`} className="text-sm text-destructive" role="alert">
        {message}
      </p>
    );
  };

  return (
    <>
    <SettingsSection
      title="Password"
      description={
        <>
          Change the password for <span className="font-medium text-foreground">{username}</span>.
        </>
      }
      onSubmit={() => void changePassword()}
      hint="Changing your password signs out every device, including this one."
      action={
        <Button
          type="submit"
          className={cn(TOUCH, "px-4 md:px-3")}
          disabled={!hydrated || pwSaving || done || !pw.current || !pw.next || !pw.confirm}
        >
          {pwSaving || done ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
          {pwSaving || done ? "Changing…" : "Change password"}
        </Button>
      }
    >
      {/* Lets password managers attach the new password to the right account. */}
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <div className="max-w-sm space-y-4">
        <Field label="Current password" htmlFor="pw-current">
          <PasswordInput
            ref={currentRef}
            id="pw-current"
            name="current-password"
            autoComplete="current-password"
            className="h-10 md:h-9"
            value={pw.current}
            onChange={(e) => update("current", e.target.value)}
            aria-invalid={errorFor("current") ? true : undefined}
            aria-describedby={describedBy("current")}
            required
          />
          {fieldError("current")}
        </Field>
        <Field label="New password" htmlFor="pw-next">
          <PasswordInput
            ref={nextRef}
            id="pw-next"
            name="new-password"
            autoComplete="new-password"
            className="h-10 md:h-9"
            value={pw.next}
            onChange={(e) => update("next", e.target.value)}
            aria-invalid={errorFor("next") ? true : undefined}
            aria-describedby={describedBy("next", errorFor("next") ? undefined : "pw-next-hint")}
            required
          />
          {errorFor("next") ? (
            fieldError("next")
          ) : (
            <p id="pw-next-hint" className="text-xs text-muted-foreground">
              At least 10 characters.
            </p>
          )}
        </Field>
        <Field label="Confirm new password" htmlFor="pw-confirm">
          <PasswordInput
            ref={confirmRef}
            id="pw-confirm"
            name="confirm-password"
            autoComplete="new-password"
            className="h-10 md:h-9"
            value={pw.confirm}
            onChange={(e) => update("confirm", e.target.value)}
            aria-invalid={errorFor("confirm") ? true : undefined}
            aria-describedby={describedBy("confirm")}
            required
          />
          {fieldError("confirm")}
        </Field>
        {pwError && pwError.field === null ? (
          <p className="text-sm text-destructive" role="alert">
            {pwError.message}
          </p>
        ) : null}
      </div>
    </SettingsSection>
    <PasskeysSettings />
    </>
  );
}
