"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Field, SettingsSection } from "./settings-section";
import { TOUCH } from "./use-settings";

export function AccountSettings({ username }: { username: string }) {
  const router = useRouter();
  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSaving, setPwSaving] = useState(false);

  async function changePassword() {
    setPwError(null);
    if (pw.next.length < 10) {
      setPwError("New password must be at least 10 characters.");
      return;
    }
    if (pw.next !== pw.confirm) {
      setPwError("New passwords do not match.");
      return;
    }
    setPwSaving(true);
    try {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: pw.current, newPassword: pw.next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setPwError(data.error ?? "Could not change password");
        return;
      }
      toast.success("Password updated. Sign in again.");
      router.push("/login");
      router.refresh();
    } catch {
      setPwError("Couldn't reach Home. Check your connection and try again.");
    } finally {
      setPwSaving(false);
    }
  }

  return (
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
          disabled={pwSaving || !pw.current || !pw.next || !pw.confirm}
        >
          {pwSaving ? <Loader aria-hidden className="size-4 animate-spin" /> : null}
          {pwSaving ? "Updating…" : "Change password"}
        </Button>
      }
    >
      {/* Lets password managers attach the new password to the right account. */}
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <div className="max-w-sm space-y-4">
        <Field label="Current password" htmlFor="pw-current">
          <Input
            id="pw-current"
            type="password"
            autoComplete="current-password"
            className="h-10 md:h-9"
            value={pw.current}
            onChange={(e) => setPw({ ...pw, current: e.target.value })}
            required
          />
        </Field>
        <Field label="New password" htmlFor="pw-next" hint="At least 10 characters.">
          <Input
            id="pw-next"
            type="password"
            autoComplete="new-password"
            className="h-10 md:h-9"
            value={pw.next}
            onChange={(e) => setPw({ ...pw, next: e.target.value })}
            aria-invalid={pwError?.startsWith("New password") ? true : undefined}
            required
          />
        </Field>
        <Field label="Confirm new password" htmlFor="pw-confirm">
          <Input
            id="pw-confirm"
            type="password"
            autoComplete="new-password"
            className="h-10 md:h-9"
            value={pw.confirm}
            onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
            aria-invalid={pwError === "New passwords do not match." ? true : undefined}
            required
          />
        </Field>
        {pwError ? (
          <p className="text-sm text-destructive" role="alert">
            {pwError}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
