"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AUTH_GLASS, AUTH_INPUT, AUTH_LABEL } from "@/components/auth/auth-screen";
import { copyText } from "@/components/context-menu";
import { Apps, Check, Copy, Debloat, Loader, LogoGlyph, Plug, Restart, Warning } from "@/components/icons";
import { listIntegrations } from "@/components/integrations/api";
import { ConnectDialog } from "@/components/integrations/connect-dialog";
import { ProviderLogo } from "@/components/integrations/provider-logo";
import {
  PROVIDERS,
  accountName,
  type IntegrationKind,
  type IntegrationView,
  type ProviderCatalog,
} from "@/components/integrations/providers";
import { Logo } from "@/components/logo";
import { PasswordInput } from "@/components/password-input";
import { WallpaperPreview, WallpaperSwatch } from "@/components/settings/wallpaper-swatch";
import { useHydrated } from "@/components/settings/use-settings";
import { resetGettingStarted } from "@/components/tour/store";
import { TourSlides } from "@/components/tour/tour-slides";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Wallpaper } from "@/components/wallpaper";
import { apiFetch } from "@/lib/api-client";
import type { ProjectsOverview } from "@/lib/projects/service";
import { cn } from "@/lib/utils";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  DEFAULT_SLOGAN,
  DEFAULT_TITLE,
  LOGO_PRESET_LABELS,
  LOGO_PRESETS,
  type LogoPreset,
  type WallpaperId,
} from "@/lib/constants";
import { WALLPAPER_PRESETS } from "@/lib/wallpapers";

/**
 * Onboarding v2 (Umbrel-style, over the wallpaper):
 *   1 Welcome → 2 Account (creates the admin immediately and signs in) → 3 Make it yours
 *   → 4 Docker check → 5 Connect services (optional) → 6 Quick tour → "Finish setup".
 * After step 2 the URL becomes /onboarding/continue (the proxy sends signed-in users away from
 * /onboarding) and progress lives in sessionStorage, so a reload resumes where you were.
 */

const STEP = { welcome: 0, account: 1, look: 2, docker: 3, services: 4, tour: 5 } as const;

const STEPS = ["Welcome", "Account", "Make it yours", "Docker", "Services", "Tour"] as const;

const COPY: { title: string; sub: string }[] = [
  { title: "Welcome to Home", sub: "Your homelab in one calm place. Setup takes about two minutes." },
  { title: "Create your account", sub: "This is the admin account you'll sign in with." },
  { title: "Make it yours", sub: "Name your Home and pick a look. You can change all of this later." },
  { title: "Connect to Docker", sub: "Home runs and tidies your apps through Docker on this machine." },
  { title: "Connect services", sub: "Optional. Deploy from Git, put apps on your domain or reach them over your tailnet." },
  { title: "A quick tour", sub: "Four things worth knowing before you start." },
];

export const ONBOARDING_PROGRESS_KEY = "home.onboarding.v2";
export const ONBOARDING_CONTINUE_PATH = "/onboarding/continue";

const USERNAME_RE = /^[a-z0-9_-]{3,32}$/;
const MIN_PASSWORD = 10;
const USERNAME_HINT = "3–32 characters: lowercase letters, numbers, _ or -";
const PASSWORD_HINT = "At least 10 characters";

const DOCKER_SNIPPET = `services:
  home:
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock`;

const QUICK_CONNECT: IntegrationKind[] = ["github", "gitea", "gitlab", "gitbucket", "cloudflare", "tailscale"];

type AccountField = "username" | "password" | "confirm";
type FieldErrors = Partial<Record<AccountField, string>>;

type DockerState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; reachable: boolean; demo: boolean; containers: number; message?: string }
  | { status: "error"; message: string };

export interface OnboardingResume {
  username: string;
  title: string;
  slogan: string;
  accent: string;
  logoPreset: string;
}

function readProgress(): { step: number } | null {
  try {
    const raw = window.sessionStorage.getItem(ONBOARDING_PROGRESS_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { step?: unknown };
    return typeof v.step === "number" ? { step: v.step } : null;
  } catch {
    return null;
  }
}

function writeProgress(step: number) {
  try {
    window.sessionStorage.setItem(ONBOARDING_PROGRESS_KEY, JSON.stringify({ step }));
  } catch {
    // Storage unavailable: a reload just starts at "Make it yours".
  }
}

function clearProgress() {
  try {
    window.sessionStorage.removeItem(ONBOARDING_PROGRESS_KEY);
  } catch {
    // ignore
  }
}

const isEnterTarget = (el: EventTarget | null) =>
  el instanceof HTMLElement && !el.closest("input, textarea, button, a, select, [role='radio'], [role='button'], [contenteditable='true']");

/** Helper line under an auth field: the hint, or the error in its place. */
function FieldNote({ id, error, hint }: { id: string; error?: string; hint?: ReactNode }) {
  if (error) {
    return (
      <p id={id} className="text-[13px] text-destructive">
        {error}
      </p>
    );
  }
  if (!hint) return null;
  return (
    <p id={id} className="text-xs text-white/55">
      {hint}
    </p>
  );
}

function Progress({ step }: { step: number }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center px-5 pt-[max(1.25rem,env(safe-area-inset-top))]">
      <div className="flex w-full max-w-md flex-col items-center gap-2">
        <ol aria-label="Setup progress" className="flex w-full gap-1.5">
          {STEPS.map((label, i) => (
            <li key={label} aria-current={i === step ? "step" : undefined} className="h-1 flex-1 overflow-hidden rounded-full bg-white/15">
              <span
                aria-hidden
                className={cn(
                  "block h-full rounded-full bg-white transition-[width] duration-300 ease-standard motion-reduce:transition-none",
                  i < step ? "w-full" : i === step ? "w-1/2" : "w-0",
                )}
              />
              <span className="sr-only">
                {label}
                {i < step ? " (done)" : i === step ? " (current step)" : ""}
              </span>
            </li>
          ))}
        </ol>
        <p aria-hidden className="text-xs text-white/55 tabular-nums">
          Step {step + 1} of {STEPS.length}
        </p>
      </div>
    </div>
  );
}

function CopyBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl border border-white/10 bg-black/45 p-3.5 pr-12 text-left font-mono text-xs leading-relaxed text-white/85">
        {code}
      </pre>
      <button
        type="button"
        aria-label={label}
        onClick={async () => {
          const ok = await copyText(code);
          setCopied(ok);
          if (ok) toast.success("Copied");
          else toast.error("Couldn't copy. Select the text and copy it instead.");
        }}
        className="absolute top-1.5 right-1.5 flex size-9 items-center justify-center rounded-lg text-white/70 transition-colors duration-150 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-3 focus-visible:ring-white/30"
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
    </div>
  );
}

const GHOST_ON_GLASS =
  "h-11 rounded-xl px-4 text-white/80 hover:bg-white/10 hover:text-white dark:hover:bg-white/10";
const PRIMARY_ON_GLASS = "h-11 flex-1 gap-2 rounded-xl text-[15px] active:scale-[0.97] md:text-sm";

export function OnboardingWizard({
  initialWallpaper,
  catalog,
  resume = null,
}: {
  initialWallpaper: WallpaperId;
  catalog: ProviderCatalog;
  /** The admin already exists (reload after step 2, served from /onboarding/continue). */
  resume?: OnboardingResume | null;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [step, setStep] = useState<number>(resume ? STEP.look : STEP.welcome);
  // When resuming, wait for sessionStorage before showing a step (avoids a flash of the wrong one).
  const [ready, setReady] = useState(!resume);
  const [username, setUsername] = useState(resume?.username ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [title, setTitle] = useState(resume?.title ?? DEFAULT_TITLE);
  const [slogan, setSlogan] = useState(resume?.slogan ?? DEFAULT_SLOGAN);
  const [accent, setAccent] = useState<string>(resume?.accent ?? DEFAULT_ACCENT);
  const [logoPreset, setLogoPreset] = useState<string>(resume?.logoPreset ?? "house");
  const [wallpaper, setWallpaper] = useState<WallpaperId>(initialWallpaper);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [docker, setDocker] = useState<DockerState>({ status: "idle" });
  const [connections, setConnections] = useState<IntegrationView[]>([]);
  const [connectKind, setConnectKind] = useState<IntegrationKind | null>(null);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const shownStep = useRef<number | null>(resume ? null : step);
  const connectionsLoaded = useRef(false);
  const savedLook = useRef<string | null>(
    resume ? JSON.stringify([resume.title, resume.slogan, resume.accent.toUpperCase(), resume.logoPreset, initialWallpaper]) : null,
  );

  // Move focus to the new step's heading so screen readers announce it (not on first mount,
  // where the welcome button / username field gets focus naturally).
  useEffect(() => {
    if (!ready || shownStep.current === step) return;
    shownStep.current = step;
    headingRef.current?.focus({ preventScroll: false });
  }, [step, ready]);

  async function loadDocker() {
    setDocker({ status: "loading" });
    const res = await apiFetch<ProjectsOverview>("/api/projects");
    if (!res.ok) {
      if (res.status === 401) return; // apiFetch is sending us to /login.
      setDocker({ status: "error", message: res.error });
      return;
    }
    const d = res.data;
    const groups = Array.isArray(d?.groups) ? d.groups : [];
    const containers = groups.reduce((n, g) => n + (typeof g.total === "number" ? g.total : g.containers.length), 0);
    setDocker({
      status: "ready",
      reachable: d?.docker?.reachable !== false,
      demo: d?.demoMode === true,
      containers,
      message: d?.docker?.message,
    });
  }

  async function loadConnections() {
    connectionsLoaded.current = true;
    const res = await listIntegrations();
    if (res.ok) setConnections(res.integrations);
  }

  function goTo(next: number) {
    setError(null);
    setStep(next);
    if (next >= STEP.look) writeProgress(next);
    if (next === STEP.docker && (docker.status === "idle" || docker.status === "error")) void loadDocker();
    if (next === STEP.services && !connectionsLoaded.current) void loadConnections();
  }

  // Resume after a reload: pick the saved step (the admin exists; we're signed in).
  useEffect(() => {
    if (!resume) return;
    void Promise.resolve().then(() => {
      const saved = readProgress();
      if (!saved) {
        // Not mid-setup in this tab: nothing to resume.
        router.replace("/");
        return;
      }
      const s = Math.min(Math.max(saved.step, STEP.look), STEP.tour);
      setStep(s);
      setReady(true);
      if (s === STEP.docker) void loadDocker();
      if (s === STEP.services) void loadConnections();
    });
    // Runs once on mount by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function validateAccount(): FieldErrors {
    const errors: FieldErrors = {};
    const u = username.trim().toLowerCase();
    if (!u) errors.username = "Enter a username.";
    else if (!USERNAME_RE.test(u)) {
      errors.username = "Username must be 3–32 characters: lowercase letters, numbers, _ or -.";
    }
    if (!password) errors.password = "Enter a password.";
    else if (password.length < MIN_PASSWORD) {
      const missing = MIN_PASSWORD - password.length;
      errors.password = `Password must be at least ${MIN_PASSWORD} characters. Add ${missing} more.`;
    }
    if (!confirm) errors.confirm = "Re-enter the password to confirm it.";
    else if (password !== confirm) errors.confirm = "Passwords don't match. Re-enter the password to confirm it.";
    return errors;
  }

  function validateLook(): string | null {
    if (!title.trim()) return "Give your Home a title.";
    if (title.trim().length > 40) return "Title must be 40 characters or fewer.";
    if (slogan.length > 120) return "Slogan must be 120 characters or fewer.";
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return "Accent must be a hex color like #FAFAFA.";
    return null;
  }

  async function createAccount() {
    const errors = validateAccount();
    setFieldErrors(errors);
    const firstInvalid = errors.username ? usernameRef : errors.password ? passwordRef : errors.confirm ? confirmRef : null;
    if (firstInvalid) {
      firstInvalid.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    const res = await apiFetch<{ ok: true }>("/api/onboarding", {
      method: "POST",
      json: {
        username: username.trim().toLowerCase(),
        password,
        // Defaults for now; "Make it yours" saves the real look next.
        title: title.trim() || DEFAULT_TITLE,
        slogan: slogan.trim(),
        accent,
        logoPreset,
        loginMessage: "",
      },
      redirectOn401: false,
    });
    setSubmitting(false);
    if (!res.ok) {
      if (res.status === 409) {
        toast.error("Home is already set up. Sign in instead.");
        router.push("/login");
        return;
      }
      setError(
        res.status === 0
          ? res.error
          : res.status >= 500
            ? "Home couldn't create the account because of a server error. Try again in a moment; if it keeps failing, check Home's logs."
            : res.error || "The account wasn't created. Check the fields and try again.",
      );
      return;
    }
    setUsername((u) => u.trim().toLowerCase());
    setPassword("");
    setConfirm("");
    writeProgress(STEP.look);
    try {
      // The proxy redirects signed-in users away from /onboarding; this URL resumes on reload.
      window.history.replaceState(null, "", ONBOARDING_CONTINUE_PATH);
    } catch {
      // ignore
    }
    goTo(STEP.look);
  }

  async function saveLook() {
    const err = validateLook();
    if (err) {
      setError(err);
      if (!title.trim() || title.trim().length > 40) titleRef.current?.focus();
      return;
    }
    const key = JSON.stringify([title.trim(), slogan.trim(), accent.toUpperCase(), logoPreset, wallpaper]);
    if (savedLook.current === key) {
      goTo(STEP.docker);
      return;
    }
    setSubmitting(true);
    setError(null);
    const res = await apiFetch("/api/settings", {
      method: "PATCH",
      json: { title: title.trim(), slogan: slogan.trim(), accent, logoPreset, loginBackgroundPreset: wallpaper },
    });
    setSubmitting(false);
    if (!res.ok) {
      if (res.status === 401) return; // apiFetch is sending us to /login.
      setError(`Your look didn't save: ${res.error} Try again, or change it later in Settings.`);
      return;
    }
    savedLook.current = key;
    goTo(STEP.docker);
  }

  function finish() {
    setSubmitting(true);
    clearProgress();
    resetGettingStarted();
    router.push("/");
    router.refresh();
  }

  function primary() {
    if (submitting) return;
    switch (step) {
      case STEP.welcome:
        goTo(STEP.account);
        return;
      case STEP.account:
        void createAccount();
        return;
      case STEP.look:
        void saveLook();
        return;
      case STEP.docker:
        goTo(STEP.services);
        return;
      case STEP.services:
        goTo(STEP.tour);
        return;
      case STEP.tour:
        finish();
        return;
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!hydrated) return;
    primary();
  }

  /** Enter advances from anywhere in the step that isn't a control (e.g. the focused heading). */
  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || connectKind) return;
    if (!isEnterTarget(e.target)) return;
    e.preventDefault();
    primary();
  }

  const canGoBack = step === STEP.account || step > STEP.look;
  const backTo = step === STEP.account ? STEP.welcome : step - 1;

  function clearFieldError(field: AccountField) {
    if (fieldErrors[field]) setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
  }

  const passwordsMatch = confirm.length > 0 && password.length > 0 && confirm === password;
  const copy = COPY[step] ?? COPY[0];
  const wide = step === STEP.services || step === STEP.tour || step === STEP.welcome;

  if (!ready) {
    return (
      <>
        <Wallpaper value={`preset:${wallpaper}`} />
        <div role="status" className="flex items-center gap-2 text-sm text-white/70">
          <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          Picking up where you left off…
        </div>
      </>
    );
  }

  const primaryLabel =
    step === STEP.account
      ? submitting
        ? "Creating account…"
        : "Continue"
      : step === STEP.look
        ? submitting
          ? "Saving…"
          : "Continue"
        : step === STEP.services
          ? connections.length > 0
            ? "Continue"
            : "Skip for now"
          : step === STEP.tour
            ? submitting
              ? "Opening Home…"
              : "Finish setup"
            : step === STEP.docker && docker.status === "ready" && !docker.reachable
              ? "Continue anyway"
              : "Continue";

  return (
    <>
      <Wallpaper value={`preset:${wallpaper}`} />
      <Progress step={step} />

      <form
        noValidate
        onSubmit={onSubmit}
        onKeyDown={onKeyDown}
        data-testid={`onboarding-step-${step + 1}`}
        aria-labelledby="ob-heading"
        className={cn("flex w-full flex-col items-center text-center", wide ? "max-w-[560px]" : "max-w-[460px]")}
      >
        <Logo
          logoType="preset"
          logoPreset={logoPreset}
          accent={accent}
          size="lg"
          className={cn(
            "rounded-[22%] shadow-[0_12px_40px_-12px_rgb(0_0_0/0.8)]",
            step === STEP.welcome ? "size-20 [&>span]:size-10 md:size-24 md:[&>span]:size-12" : "size-14",
          )}
        />
        <h1
          id="ob-heading"
          ref={headingRef}
          tabIndex={-1}
          className={cn(
            "font-semibold tracking-tight text-balance text-white outline-none",
            step === STEP.welcome ? "mt-7 text-4xl md:text-5xl" : "mt-5 text-3xl",
          )}
        >
          {copy.title}
        </h1>
        <p className={cn("text-pretty text-white/70", step === STEP.welcome ? "mt-3 text-base" : "mt-2 text-sm")}>{copy.sub}</p>

        {step === STEP.welcome ? (
          <>
            <ul className="mt-10 grid w-full gap-3 text-left sm:grid-cols-3">
              {[
                { icon: Apps, title: "Run your apps", body: "Start, stop and update everything from one place." },
                { icon: Debloat, title: "Keep it tidy", body: "See what's safe to clean up before anything is deleted." },
                { icon: Plug, title: "Connect services", body: "Deploy from Git, use your domain or your tailnet." },
              ].map(({ icon: Icon, title: t, body }) => (
                <li key={t} className="glass flex gap-3 rounded-2xl p-4 sm:flex-col sm:gap-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white">
                    <Icon aria-hidden className="size-[18px]" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-white">{t}</span>
                    <span className="mt-0.5 block text-[13px] leading-snug text-white/60">{body}</span>
                  </span>
                </li>
              ))}
            </ul>
            <Button
              type="submit"
              autoFocus
              disabled={!hydrated}
              className="mt-10 h-12 w-full max-w-xs rounded-full text-[15px] active:scale-[0.97]"
            >
              Get started
            </Button>
          </>
        ) : (
          <div className={cn(AUTH_GLASS, "mt-7 w-full p-5 text-left sm:p-6")}>
            {step === STEP.account ? (
              <AccountStep
                username={username}
                password={password}
                confirm={confirm}
                fieldErrors={fieldErrors}
                passwordsMatch={passwordsMatch}
                refs={{ usernameRef, passwordRef, confirmRef }}
                onUsername={(v) => {
                  setUsername(v);
                  clearFieldError("username");
                }}
                onPassword={(v) => {
                  setPassword(v);
                  clearFieldError("password");
                }}
                onConfirm={(v) => {
                  setConfirm(v);
                  clearFieldError("confirm");
                }}
              />
            ) : null}

            {step === STEP.look ? (
              <LookStep
                title={title}
                slogan={slogan}
                accent={accent}
                logoPreset={logoPreset}
                wallpaper={wallpaper}
                error={error}
                titleRef={titleRef}
                onTitle={(v) => {
                  setTitle(v);
                  if (error) setError(null);
                }}
                onSlogan={setSlogan}
                onAccent={setAccent}
                onLogoPreset={setLogoPreset}
                onWallpaper={setWallpaper}
              />
            ) : null}

            {step === STEP.docker ? <DockerStep state={docker} onRetry={() => void loadDocker()} /> : null}

            {step === STEP.services ? (
              <ServicesStep connections={connections} onConnect={setConnectKind} />
            ) : null}

            {step === STEP.tour ? <TourSlides wallpaper={wallpaper} /> : null}

            {error ? (
              <p id="ob-error" className="mt-4 text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}

            <div className="mt-6 flex items-center gap-2">
              {canGoBack ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => goTo(backTo)}
                  disabled={submitting}
                  className={GHOST_ON_GLASS}
                >
                  Back
                </Button>
              ) : null}
              <Button
                type="submit"
                disabled={!hydrated || submitting}
                aria-busy={submitting || undefined}
                data-testid={step === STEP.services && connections.length === 0 ? "onboarding-skip" : undefined}
                className={PRIMARY_ON_GLASS}
              >
                {submitting ? <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
                {primaryLabel}
              </Button>
            </div>
          </div>
        )}
      </form>

      <ConnectDialog
        kind={connectKind}
        catalog={catalog}
        onOpenChange={(open) => {
          if (!open) setConnectKind(null);
        }}
        onSaved={(view) => {
          setConnections((prev) => [view, ...prev.filter((p) => p.id !== view.id)]);
          setConnectKind(null);
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function AccountStep({
  username,
  password,
  confirm,
  fieldErrors,
  passwordsMatch,
  refs: { usernameRef, passwordRef, confirmRef },
  onUsername,
  onPassword,
  onConfirm,
}: {
  username: string;
  password: string;
  confirm: string;
  fieldErrors: FieldErrors;
  passwordsMatch: boolean;
  refs: {
    usernameRef: RefObject<HTMLInputElement | null>;
    passwordRef: RefObject<HTMLInputElement | null>;
    confirmRef: RefObject<HTMLInputElement | null>;
  };
  onUsername: (v: string) => void;
  onPassword: (v: string) => void;
  onConfirm: (v: string) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="ob-username" className={AUTH_LABEL}>
          Username
        </Label>
        <Input
          ref={usernameRef}
          id="ob-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          maxLength={32}
          className={AUTH_INPUT}
          value={username}
          aria-invalid={fieldErrors.username ? true : undefined}
          aria-describedby="ob-username-note"
          onChange={(e) => onUsername(e.target.value)}
          placeholder="Choose a username…"
        />
        <FieldNote id="ob-username-note" error={fieldErrors.username} hint={USERNAME_HINT} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ob-password" className={AUTH_LABEL}>
          Password
        </Label>
        <PasswordInput
          ref={passwordRef}
          id="ob-password"
          name="new-password"
          autoComplete="new-password"
          className={AUTH_INPUT}
          toggleClassName="text-white/55 hover:text-white focus-visible:ring-white/25"
          hintClassName="text-white/70"
          value={password}
          aria-invalid={fieldErrors.password ? true : undefined}
          aria-describedby="ob-password-note"
          onChange={(e) => onPassword(e.target.value)}
        />
        <FieldNote id="ob-password-note" error={fieldErrors.password} hint={PASSWORD_HINT} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ob-confirm" className={AUTH_LABEL}>
          Confirm password
        </Label>
        <PasswordInput
          ref={confirmRef}
          id="ob-confirm"
          name="confirm-password"
          autoComplete="new-password"
          className={AUTH_INPUT}
          toggleClassName="text-white/55 hover:text-white focus-visible:ring-white/25"
          hintClassName="text-white/70"
          value={confirm}
          aria-invalid={fieldErrors.confirm ? true : undefined}
          aria-describedby={fieldErrors.confirm || passwordsMatch ? "ob-confirm-note" : undefined}
          onChange={(e) => onConfirm(e.target.value)}
        />
        <div aria-live="polite">
          <FieldNote
            id="ob-confirm-note"
            error={fieldErrors.confirm}
            hint={
              passwordsMatch ? (
                <span className="inline-flex items-center gap-1">
                  <Check aria-hidden className="size-3" />
                  Passwords match
                </span>
              ) : null
            }
          />
        </div>
      </div>
      <p className="text-xs text-white/55">Continue creates the account and signs you in. The next steps are optional to change.</p>
    </div>
  );
}

function LookStep({
  title,
  slogan,
  accent,
  logoPreset,
  wallpaper,
  error,
  titleRef,
  onTitle,
  onSlogan,
  onAccent,
  onLogoPreset,
  onWallpaper,
}: {
  title: string;
  slogan: string;
  accent: string;
  logoPreset: string;
  wallpaper: WallpaperId;
  error: string | null;
  titleRef: RefObject<HTMLInputElement | null>;
  onTitle: (v: string) => void;
  onSlogan: (v: string) => void;
  onAccent: (v: string) => void;
  onLogoPreset: (v: string) => void;
  onWallpaper: (v: WallpaperId) => void;
}) {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="ob-title" className={AUTH_LABEL}>
            Title
          </Label>
          <Input
            ref={titleRef}
            id="ob-title"
            value={title}
            aria-invalid={error && !title.trim() ? true : undefined}
            aria-describedby={error ? "ob-error" : undefined}
            maxLength={40}
            autoComplete="off"
            className={AUTH_INPUT}
            onChange={(e) => onTitle(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="ob-slogan" className={AUTH_LABEL}>
            Slogan
          </Label>
          <Input
            id="ob-slogan"
            value={slogan}
            maxLength={120}
            autoComplete="off"
            className={AUTH_INPUT}
            onChange={(e) => onSlogan(e.target.value)}
          />
        </div>
      </div>

      <div className="space-y-2">
        <p className={AUTH_LABEL}>Wallpaper</p>
        <div role="group" aria-label="Wallpaper" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {WALLPAPER_PRESETS.map((p) => (
            <WallpaperSwatch key={p.id} label={p.name} selected={wallpaper === p.id} onSelect={() => onWallpaper(p.id)}>
              <WallpaperPreview preset={p.id} />
            </WallpaperSwatch>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <p className={AUTH_LABEL}>Logo</p>
        <div role="group" aria-label="Logo" className="grid grid-cols-6 gap-2">
          {LOGO_PRESETS.map((p) => {
            const selected = logoPreset === p;
            const name = LOGO_PRESET_LABELS[p as LogoPreset];
            return (
              <button
                key={p}
                type="button"
                title={name}
                aria-label={`Logo ${name}`}
                aria-pressed={selected}
                onClick={() => onLogoPreset(p)}
                className={cn(
                  "flex aspect-square min-h-11 items-center justify-center rounded-xl border transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-white/30",
                  selected
                    ? "border-white bg-white text-black"
                    : "border-white/10 bg-black/20 text-white/70 hover:bg-white/10 hover:text-white",
                )}
              >
                <LogoGlyph preset={p} aria-hidden className="size-5" />
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <p className={AUTH_LABEL}>Logo color</p>
        <div role="group" aria-label="Logo color" className="flex flex-wrap items-center gap-3">
          {ACCENT_PRESETS.map((p) => {
            const selected = accent.toUpperCase() === p.value.toUpperCase();
            return (
              <button
                key={p.value}
                type="button"
                title={p.name}
                aria-label={`Accent ${p.name}`}
                aria-pressed={selected}
                onClick={() => onAccent(p.value)}
                className={cn(
                  "relative size-7 rounded-full border border-white/20 outline-2 outline-offset-2 transition-[outline-color] duration-150 after:absolute after:-inset-2 focus-visible:ring-3 focus-visible:ring-white/30",
                  selected ? "outline-white" : "outline-transparent hover:border-white/50",
                )}
                style={{ backgroundColor: p.value }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DockerStep({ state, onRetry }: { state: DockerState; onRetry: () => void }) {
  let body: ReactNode;
  if (state.status === "idle" || state.status === "loading") {
    body = (
      <p className="flex items-center gap-2.5 text-sm text-white/75">
        <Loader aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        Checking Docker…
      </p>
    );
  } else if (state.status === "error") {
    body = (
      <div className="space-y-3">
        <StatusHeadline tone="error" title="Home couldn't check Docker">
          {state.message} This is Home&apos;s own API, not Docker; check that the server is running, then check again.
        </StatusHeadline>
        <RetryButton onRetry={onRetry} />
      </div>
    );
  } else if (state.reachable) {
    const n = state.containers;
    body = state.demo ? (
      <StatusHeadline tone="ok" title="Demo mode: sample containers">
        {n} sample {n === 1 ? "container" : "containers"} to play with. Nothing on this machine is touched.
      </StatusHeadline>
    ) : (
      <StatusHeadline tone="ok" title={`Connected to Docker — ${n} ${n === 1 ? "container" : "containers"} found`}>
        {n > 0
          ? "Your apps show up on Home right away, grouped by compose project."
          : "No containers yet. Deploy one from Templates once you're in."}
      </StatusHeadline>
    );
  } else {
    body = (
      <div className="space-y-4">
        <StatusHeadline tone="error" title="Home can't reach Docker">
          {state.message ?? "The Docker socket isn't available to Home."}
        </StatusHeadline>
        <div className="space-y-2">
          <p className="text-sm text-white/75">
            If Home runs in a container, mount the Docker socket into it, then run{" "}
            <code className="rounded bg-white/10 px-1 py-0.5 font-mono text-xs">docker compose up -d</code> again:
          </p>
          <CopyBlock code={DOCKER_SNIPPET} label="Copy compose snippet" />
          <p className="text-xs text-white/55">
            You can continue without Docker. Home shows your apps as soon as it can reach it.
          </p>
        </div>
        <RetryButton onRetry={onRetry} />
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" data-testid="onboarding-docker-status" data-state={state.status === "ready" ? (state.reachable ? "ok" : "unreachable") : state.status}>
      {body}
    </div>
  );
}

function StatusHeadline({ tone, title, children }: { tone: "ok" | "error"; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-full",
          tone === "ok" ? "bg-status-running/15 text-status-running" : "bg-destructive/15 text-destructive",
        )}
      >
        {tone === "ok" ? <Check aria-hidden className="size-4" /> : <Warning aria-hidden className="size-4" />}
      </span>
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium text-white">{title}</p>
        <p className="text-sm text-pretty text-white/65">{children}</p>
      </div>
    </div>
  );
}

function RetryButton({ onRetry }: { onRetry: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={onRetry}
      className="h-10 gap-2 rounded-xl border border-white/15 px-3.5 text-white/85 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
    >
      <Restart aria-hidden className="size-4" />
      Check again
    </Button>
  );
}

function ServicesStep({
  connections,
  onConnect,
}: {
  connections: IntegrationView[];
  onConnect: (kind: IntegrationKind) => void;
}) {
  return (
    <div className="space-y-3">
      <ul className="grid gap-2 sm:grid-cols-2">
        {QUICK_CONNECT.map((kind) => {
          const meta = PROVIDERS[kind];
          const conn = connections.find((c) => c.kind === kind);
          const who = conn ? accountName(kind, conn.account) : null;
          const inner = (
            <>
              <ProviderLogo kind={kind} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-white">{meta.title}</span>
                <span className="block truncate text-xs text-white/55">
                  {conn ? (who ? `Connected as ${who}` : "Connected") : meta.enables}
                </span>
              </span>
              {conn ? (
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-status-running/15 text-status-running">
                  <Check aria-hidden className="size-3.5" />
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-1 text-xs font-medium text-white/85">Connect</span>
              )}
            </>
          );
          const base = "flex min-h-14 w-full items-center gap-3 rounded-2xl border border-white/10 bg-black/25 p-3 text-left";
          return (
            <li key={kind}>
              {conn ? (
                <div className={base} data-testid={`onboarding-connected-${kind}`}>
                  {inner}
                </div>
              ) : (
                <button
                  type="button"
                  data-testid={`integration-connect-${kind}`}
                  onClick={() => onConnect(kind)}
                  aria-label={`Connect ${meta.title}: ${meta.enables}`}
                  className={cn(
                    base,
                    "transition-colors duration-150 ease-standard outline-none hover:bg-white/10 focus-visible:ring-3 focus-visible:ring-white/30 active:scale-[0.99]",
                  )}
                >
                  {inner}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-white/55">You can connect these any time in Settings, Integrations.</p>
    </div>
  );
}
