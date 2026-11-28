"use client";

import Link from "next/link";
import { useId, useMemo, useState, type FormEvent } from "react";
import { Cloud, Link as LinkIcon, Network, Server, type IconComponent } from "@/components/icons";
import { radioGroupKeyDown } from "@/components/project/choice-card";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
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
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api-client";
import { isValidPort, portKey, suggestHostPort, validateHostPort } from "@/lib/compose/ports";
import type { DeploymentView } from "@/lib/deploy/engine";
import {
  DOMAIN_PROVIDER_LABEL,
  type DomainInput,
  type DomainPatch,
  type DomainProvider,
  type DomainProvidersStatus,
  type DomainView,
} from "@/lib/domains/types";
import { cn } from "@/lib/utils";

const CONTROL = "h-9 max-md:h-11";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

/** One exposable service of a project's stacks (built by the Domains tab from its service rows). */
export interface DomainServiceOption {
  stackId: string;
  stackName: string;
  managed: boolean;
  service: string;
  /** The running container's name, when there is one. */
  containerName: string | null;
  /** Container ports (deduped, containers + compose declarations). */
  ports: { container: number; host?: number; protocol: "tcp" | "udp" }[];
}

export interface DomainMutationPayload {
  domain: DomainView;
  deployment: DeploymentView | null;
}

interface ProviderMeta {
  icon: IconComponent;
  title: string;
  description: string;
}

const PROVIDER_META: Record<DomainProvider, ProviderMeta> = {
  cloudflare: {
    icon: Cloud,
    title: "Cloudflare Tunnel",
    description: "Public HTTPS hostname on your Cloudflare domain. No open ports, no public IP needed.",
  },
  tailscale: {
    icon: Network,
    title: "Tailscale Serve",
    description: "HTTPS on your tailnet (machine.tail-abc.ts.net). Only your devices can reach it.",
  },
  port: {
    icon: Server,
    title: "Host port",
    description: "Publish a port on this machine. Anyone on your network can open it.",
  },
};

interface FieldErrors {
  stackId?: string;
  service?: string;
  containerPort?: string;
  hostname?: string;
  zone?: string;
  path?: string;
  hostPort?: string;
  funnel?: string;
}

const FIELD_KEYS = new Set(["stackId", "service", "containerPort", "hostname", "zone", "path", "hostPort", "funnel"]);

/** Why a provider can't be picked right now; null = usable. */
export function providerDisabledReason(providers: DomainProvidersStatus, provider: DomainProvider): string | null {
  if (provider === "cloudflare") {
    if (providers.cloudflare.state === "connected") return null;
    return providers.cloudflare.state === "error"
      ? `The ${providers.cloudflare.name ?? "Cloudflare"} connection stopped working — reconnect it first.`
      : "Connect Cloudflare first.";
  }
  if (provider === "tailscale") {
    if (providers.tailscale.state !== "connected") {
      return providers.tailscale.state === "error"
        ? `The ${providers.tailscale.name ?? "Tailscale"} connection stopped working — reconnect it first.`
        : "Connect Tailscale first.";
    }
    if (providers.tailscale.mode === "apikey") {
      return "This Tailscale integration uses an API key, which can't manage Serve — reconnect it in socket mode.";
    }
    return null;
  }
  return providers.host.detected ? null : "Home can't reach Docker, so it can't publish ports.";
}

function ProviderChoice({
  provider,
  selected,
  reason,
  onSelect,
}: {
  provider: DomainProvider;
  selected: boolean;
  reason: string | null;
  onSelect: () => void;
}) {
  const meta = PROVIDER_META[provider];
  const Icon = meta.icon;
  const connectHref = `/settings/integrations?connect=${provider}`;
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-disabled={reason !== null || undefined}
        data-testid={`domain-provider-${provider}`}
        onClick={() => {
          if (reason === null) onSelect();
        }}
        className={cn(
          "group relative flex w-full items-start gap-3 rounded-xl border bg-card p-3 text-left outline-none transition-colors duration-150 ease-standard focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none",
          reason !== null
            ? "cursor-not-allowed border-border opacity-60"
            : selected
              ? "border-foreground/60 bg-accent/40"
              : "border-border hover:bg-accent/40",
        )}
      >
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground",
            selected && "border-foreground/40 text-foreground",
          )}
        >
          <Icon size={16} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block text-sm font-medium text-foreground">{meta.title}</span>
          <span className="block text-xs text-muted-foreground">{reason ?? meta.description}</span>
        </span>
        <span
          aria-hidden
          className={cn(
            "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
            selected ? "border-foreground bg-foreground text-background" : "border-input",
          )}
        >
          {selected ? <span className="size-1.5 rounded-full bg-current" /> : null}
        </span>
      </button>
      {reason !== null && provider !== "port" ? (
        <Button asChild variant="link" size="sm" className="h-auto px-1 text-xs" data-testid={`domain-connect-${provider}`}>
          <Link href={connectHref}>
            <LinkIcon size={12} aria-hidden />
            {reason.startsWith("Connect") ? `Connect ${provider === "cloudflare" ? "Cloudflare" : "Tailscale"}` : `Fix the connection`}
          </Link>
        </Button>
      ) : null}
    </div>
  );
}

export function DomainsDialog({
  open,
  onOpenChange,
  projectId,
  providers,
  services,
  usedPorts,
  domain,
  initialProvider,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  providers: DomainProvidersStatus;
  /** Services the dialog offers (stacks with at least one known service). */
  services: DomainServiceOption[];
  /** Host ports already taken (`port/proto` → owner name), incl. existing domains. */
  usedPorts: ReadonlyMap<string, string>;
  /** Edit this domain; omit to create. */
  domain?: DomainView | null;
  /** Preselect a provider for "Add domain" buttons on the provider cards. */
  initialProvider?: DomainProvider;
  onSaved: (domain: DomainView, deployment: DeploymentView | null) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="domains-dialog">
        {/* Remount the form per open so it starts from the domain's current values. */}
        {open ? (
          <DomainForm
            projectId={projectId}
            providers={providers}
            services={services}
            usedPorts={usedPorts}
            domain={domain ?? null}
            initialProvider={initialProvider ?? null}
            onCancel={() => onOpenChange(false)}
            onSaved={(d, dep) => {
              onSaved(d, dep);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function DomainForm({
  projectId,
  providers,
  services,
  usedPorts,
  domain,
  initialProvider,
  onCancel,
  onSaved,
}: {
  projectId: string;
  providers: DomainProvidersStatus;
  services: DomainServiceOption[];
  usedPorts: ReadonlyMap<string, string>;
  domain: DomainView | null;
  initialProvider: DomainProvider | null;
  onCancel: () => void;
  onSaved: (domain: DomainView, deployment: DeploymentView | null) => void;
}) {
  const uid = useId();
  const editing = domain !== null;
  const [provider, setProvider] = useState<DomainProvider>(
    domain?.provider ?? initialProvider ?? (providerDisabledReason(providers, "cloudflare") === null ? "cloudflare" : "port"),
  );

  // ----- Stack / service / container port (create only; fixed when editing) -----
  const stackOptions = useMemo(() => {
    const seen = new Map<string, { stackId: string; stackName: string; managed: boolean }>();
    for (const s of services) if (!seen.has(s.stackId)) seen.set(s.stackId, { stackId: s.stackId, stackName: s.stackName, managed: s.managed });
    return [...seen.values()];
  }, [services]);
  const [stackId, setStackId] = useState<string>(() => stackOptions[0]?.stackId ?? "");
  const serviceOptions = useMemo(() => services.filter((s) => s.stackId === stackId), [services, stackId]);
  const [serviceName, setServiceName] = useState<string>(() => serviceOptions[0]?.service ?? "");
  const svc = services.find((s) => s.stackId === stackId && s.service === serviceName) ?? null;
  const tcpPorts = useMemo(
    () => (svc?.ports ?? []).filter((p) => p.protocol === "tcp"),
    [svc],
  );
  const [containerPort, setContainerPort] = useState<string | null>(
    domain ? String(domain.containerPort) : tcpPorts[0] ? String(tcpPorts[0].container) : null,
  );
  const containerPortNum = containerPort !== null && /^\d+$/.test(containerPort) ? Number(containerPort) : null;
  const declaredHost = containerPortNum !== null ? (tcpPorts.find((p) => p.container === containerPortNum)?.host ?? null) : null;

  // ----- Per-provider fields -----
  const zones = providers.cloudflare.zones;
  const [zone, setZone] = useState<string | null>(zones[0]?.name ?? null);
  const [sub, setSub] = useState("");
  const [hostnameText, setHostnameText] = useState(domain?.hostname ?? "");
  const [path, setPath] = useState(domain?.path ?? "");
  const [hostPortText, setHostPortText] = useState(domain?.hostPort ? String(domain.hostPort) : "");
  const [funnel, setFunnel] = useState(domain?.funnel === true);
  const [hostPortTouched, setHostPortTouched] = useState(false);

  /** Host ports off-limits for this form (the edited domain's own port stays usable). */
  const takenPorts = useMemo(() => {
    const taken = new Map(usedPorts);
    if (editing && domain?.hostPort) taken.delete(portKey(domain.hostPort, "tcp"));
    return taken;
  }, [usedPorts, editing, domain]);

  const suggestedHostPort = useMemo(
    () => suggestHostPort(declaredHost ?? (containerPortNum && containerPortNum >= 1024 ? containerPortNum : 8080), takenPorts, "tcp"),
    [takenPorts, declaredHost, containerPortNum],
  );

  // Default the host port once per container-port/service change; the user can override.
  const effectiveHostPort = hostPortTouched || editing ? hostPortText : hostPortText || (declaredHost ? String(declaredHost) : suggestedHostPort ? String(suggestedHostPort) : "");

  const hostname =
    provider !== "cloudflare"
      ? null
      : zones.length > 0
        ? (() => {
            const s = sub.trim().toLowerCase().replace(/\.$/, "");
            return zone ? (s ? `${s}.${zone}` : zone) : null;
          })()
        : hostnameText.trim().toLowerCase() || null;

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<{ message: string; hint?: string } | null>(null);

  function pickStack(next: string) {
    setStackId(next);
    const first = services.find((s) => s.stackId === next);
    setServiceName(first?.service ?? "");
    const port = first?.ports.find((p) => p.protocol === "tcp");
    setContainerPort(port ? String(port.container) : null);
    setHostPortTouched(false);
    setHostPortText("");
    setErrors({});
  }

  function pickService(next: string) {
    setServiceName(next);
    const opt = serviceOptions.find((s) => s.service === next);
    const port = opt?.ports.find((p) => p.protocol === "tcp");
    setContainerPort(port ? String(port.container) : null);
    setHostPortTouched(false);
    setHostPortText("");
    setErrors({});
  }

  function pickContainerPort(value: string | null) {
    setContainerPort(value);
    setHostPortTouched(false);
    setHostPortText("");
    if (errors.containerPort) setErrors((p) => ({ ...p, containerPort: undefined }));
  }

  const portOptions: ComboboxOption[] = tcpPorts.map((p) => ({
    value: String(p.container),
    label: String(p.container),
    description: p.host ? `already published on host port ${p.host}` : undefined,
  }));

  function validate(): boolean {
    const next: FieldErrors = {};
    if (!editing) {
      if (!stackId) next.stackId = "Pick a stack.";
      if (!serviceName) next.service = "Pick a service.";
      if (containerPortNum === null || !isValidPort(containerPortNum)) {
        next.containerPort = "Use a whole number between 1 and 65535.";
      }
      if (provider === "cloudflare" && !hostname) {
        next.hostname = zones.length > 0 ? "Pick a zone." : "Enter a hostname like photos.example.com.";
      }
      if ((provider === "port" || provider === "tailscale") && effectiveHostPort.trim()) {
        // The service's own declared publish isn't a conflict — the server treats
        // declared === hostPort as a no-op and activates the domain immediately.
        const isDeclared = declaredHost !== null && Number(effectiveHostPort.trim()) === declaredHost;
        const err = validateHostPort(effectiveHostPort, isDeclared ? {} : { used: takenPorts });
        if (err) next.hostPort = err;
      }
      if (provider === "port" && !effectiveHostPort.trim()) {
        next.hostPort = "Pick a host port to publish.";
      }
      if (provider === "tailscale" && !effectiveHostPort.trim() && declaredHost === null) {
        next.hostPort = `Tailscale Serve forwards to a host port, but ${serviceName}:${containerPortNum ?? "?"} isn't published — give one to publish it on.`;
      }
    } else {
      // Edit mode: hostPort only editable for port + tailscale; required for port.
      if (provider === "port" || provider === "tailscale") {
        if (!hostPortText.trim()) {
          if (provider === "port") next.hostPort = "A host port domain needs a host port.";
        } else {
          const err = validateHostPort(hostPortText, { used: takenPorts });
          if (err) next.hostPort = err;
        }
      }
    }
    setErrors(next);
    setFormError(null);
    return Object.keys(next).length === 0;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || !validate()) return;
    setSaving(true);
    const trimmedPath = path.trim();
    const out = editing
      ? await apiFetch<DomainMutationPayload>(`/api/domains/${encodeURIComponent(domain.id)}`, {
          method: "PATCH",
          json: (() => {
            const body: DomainPatch = { path: trimmedPath === "" ? null : trimmedPath };
            if (provider === "port") body.hostPort = Number(hostPortText);
            else if (provider === "tailscale" && hostPortText.trim()) body.hostPort = Number(hostPortText);
            if (provider === "tailscale") body.funnel = funnel;
            return body;
          })(),
        })
      : await apiFetch<DomainMutationPayload>(`/api/projects/${encodeURIComponent(projectId)}/domains`, {
          json: (() => {
            const body: DomainInput = {
              stackId,
              service: serviceName,
              containerPort: containerPortNum!,
              provider,
              ...(hostname ? { hostname } : {}),
              ...((provider === "port" || provider === "tailscale") && effectiveHostPort.trim()
                ? { hostPort: Number(effectiveHostPort) }
                : {}),
              ...(trimmedPath ? { path: trimmedPath } : {}),
              ...(provider === "tailscale" ? { funnel } : {}),
            };
            return body;
          })(),
        });
    setSaving(false);
    if (out.ok) {
      onSaved(out.data.domain, out.data.deployment);
      return;
    }
    if (out.status === 401) return;
    const field = out.field;
    if (field && FIELD_KEYS.has(field)) {
      setErrors({ [field]: out.hint ? `${out.error} ${out.hint}` : out.error });
    } else if (out.field === "integrationId" || out.code === "integration_required" || out.code === "socket_required") {
      // The provider dropped between page load and submit — call it out at the form level.
      setFormError({ message: out.error, hint: out.hint });
    } else {
      setFormError({ message: out.error, hint: out.hint });
    }
    requestAnimationFrame(() => document.getElementById(`${uid}-error`)?.focus());
  }

  const noServices = services.length === 0;
  const unmanaged = svc !== null && !svc.managed;

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>{editing ? `Edit ${domain.hostname ?? `port ${domain.hostPort}`}` : "Add a domain"}</DialogTitle>
        <DialogDescription>
          {editing
            ? "Change what this domain points at. The provider and target service stay fixed."
            : "Publish a service through a provider. Home fills in the DNS, routing and port details."}
        </DialogDescription>
      </DialogHeader>

      {formError ? (
        <FormError id={`${uid}-error`}>
          {formError.message}
          {formError.hint ? <span className="mt-0.5 block text-muted-foreground">{formError.hint}</span> : null}
        </FormError>
      ) : null}

      {!editing ? (
        <div className="grid gap-1.5">
          <Label>How to reach it</Label>
          <div role="radiogroup" onKeyDown={radioGroupKeyDown} className="grid gap-2 sm:grid-cols-3" data-testid="domain-provider-group">
            {(Object.keys(PROVIDER_META) as DomainProvider[]).map((p) => (
              <ProviderChoice
                key={p}
                provider={p}
                selected={provider === p}
                reason={providerDisabledReason(providers, p)}
                onSelect={() => setProvider(p)}
              />
            ))}
          </div>
        </div>
      ) : (
        <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {DOMAIN_PROVIDER_LABEL[provider]} · {domain.hostname ?? `${domain.service}:${domain.containerPort}`}
          {domain.stackName ? ` · ${domain.stackName}` : ""}
        </p>
      )}

      {noServices && !editing ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-3 text-sm text-muted-foreground" data-testid="domain-no-services">
          No services found yet. Deploy a stack first — its services and ports show up here.
        </p>
      ) : null}

      {!editing && !noServices ? (
        <>
          <div className={cn("grid gap-3", stackOptions.length > 1 ? "sm:grid-cols-2" : "")}>
            {stackOptions.length > 1 ? (
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-stack`}>Stack</Label>
                <Select value={stackId} onValueChange={pickStack}>
                  <SelectTrigger id={`${uid}-stack`} className={cn("w-full", CONTROL)} aria-invalid={!!errors.stackId || undefined} data-testid="domain-stack">
                    <SelectValue placeholder="Pick a stack" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    {stackOptions.map((s) => (
                      <SelectItem key={s.stackId} value={s.stackId} className="pointer-coarse:min-h-11">
                        {s.stackName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.stackId ? <p className={ERROR}>{errors.stackId}</p> : null}
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-service`}>Service</Label>
              <Select value={serviceName} onValueChange={pickService}>
                <SelectTrigger id={`${uid}-service`} className={cn("w-full", CONTROL)} aria-invalid={!!errors.service || undefined} data-testid="domain-service">
                  <SelectValue placeholder="Pick a service" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {serviceOptions.map((s) => (
                    <SelectItem key={s.service} value={s.service} className="pointer-coarse:min-h-11">
                      {s.service}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.service ? (
                <p className={ERROR}>{errors.service}</p>
              ) : svc?.containerName ? (
                <p className={HELP}>Runs as <span className="font-mono">{svc.containerName}</span></p>
              ) : null}
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label id={`${uid}-cport`}>Container port</Label>
            <Combobox
              value={containerPort}
              onChange={(v) => pickContainerPort(v)}
              options={portOptions}
              creatable
              createLabel={(q) => `Use port ${q}`}
              onCreate={(q) => {
                const n = /^\d+$/.test(q.trim()) ? Number(q.trim()) : NaN;
                if (!isValidPort(n)) throw new Error("Use a whole number between 1 and 65535.");
                return { value: String(n), label: String(n) };
              }}
              placeholder={portOptions.length ? "Pick a port" : "Type the port number"}
              searchPlaceholder="Type a port number…"
              emptyText="No declared ports — type the number instead."
              aria-labelledby={`${uid}-cport`}
              aria-invalid={!!errors.containerPort || undefined}
              data-testid="domain-port"
            />
            {errors.containerPort ? (
              <p className={ERROR}>{errors.containerPort}</p>
            ) : (
              <p className={HELP}>
                {provider === "cloudflare"
                  ? "The port the app listens on inside the container."
                  : "The port the app listens on inside the container — Home publishes it below."}
              </p>
            )}
          </div>
        </>
      ) : null}

      {/* ------- Cloudflare (create only — hostname/service/port are fixed once created) ------- */}
      {provider === "cloudflare" && !editing ? (
        <>
          {zones.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${uid}-sub`}>Subdomain</Label>
                <Input
                  id={`${uid}-sub`}
                  value={sub}
                  onChange={(e) => {
                    setSub(e.target.value);
                    if (errors.hostname) setErrors((p) => ({ ...p, hostname: undefined }));
                  }}
                  placeholder="photos"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(CONTROL, "font-mono text-[13px]")}
                  aria-invalid={!!errors.hostname || undefined}
                  data-testid="domain-subdomain"
                />
                <p className={HELP}>Leave empty for the apex domain.</p>
              </div>
              <div className="grid gap-1.5">
                <Label id={`${uid}-zone`}>Zone</Label>
                <Combobox
                  value={zone}
                  onChange={setZone}
                  options={zones.map((z) => ({ value: z.name, label: z.name }))}
                  placeholder="Pick a zone"
                  searchPlaceholder="Search zones…"
                  aria-labelledby={`${uid}-zone`}
                  aria-invalid={!!errors.hostname || undefined}
                  data-testid="domain-zone"
                />
              </div>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-hostname`}>Hostname</Label>
              <Input
                id={`${uid}-hostname`}
                value={hostnameText}
                onChange={(e) => {
                  setHostnameText(e.target.value);
                  if (errors.hostname) setErrors((p) => ({ ...p, hostname: undefined }));
                }}
                placeholder="photos.example.com"
                autoComplete="off"
                spellCheck={false}
                className={cn(CONTROL, "font-mono text-[13px]")}
                aria-invalid={!!errors.hostname || undefined}
                data-testid="domain-hostname"
              />
              <p className={HELP}>
                Use a hostname under a zone in your Cloudflare account — Home couldn&apos;t list your zones.
              </p>
            </div>
          )}
          {errors.hostname ? <p className={ERROR}>{errors.hostname}</p> : null}
          {hostname ? (
            <p className={HELP}>
              Will publish <span className="font-mono">https://{hostname}{path.trim() || ""}</span>
            </p>
          ) : null}
        </>
      ) : null}

      {/* ------- Tailscale ------- */}
      {provider === "tailscale" ? (
        <>
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" data-testid="domain-tailscale-note">
            Tailscale serves this machine at{" "}
            <span className="font-mono text-foreground">https://{providers.tailscale.dnsName ?? "machine.tailnet.ts.net"}</span>{" "}
            (HTTPS, port 443). Each Tailscale domain needs its own path — like <span className="font-mono">/grafana</span> —
            unless it&apos;s the only one.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor={`${uid}-hostport`}>Host port</Label>
            <Input
              id={`${uid}-hostport`}
              value={effectiveHostPort}
              onChange={(e) => {
                setHostPortText(e.target.value);
                setHostPortTouched(true);
                if (errors.hostPort) setErrors((p) => ({ ...p, hostPort: undefined }));
              }}
              placeholder={suggestedHostPort ? String(suggestedHostPort) : "8080"}
              inputMode="numeric"
              autoComplete="off"
              className={cn(CONTROL, "font-mono text-[13px]")}
              aria-invalid={!!errors.hostPort || undefined}
              data-testid="domain-hostport"
            />
            {errors.hostPort ? (
              <p className={ERROR}>{errors.hostPort}</p>
            ) : editing ? (
              <p className={HELP}>
                Serve forwards to <span className="font-mono">http://127.0.0.1:{effectiveHostPort || "…"}</span> — changing it
                republishes the port and redeploys the stack.
              </p>
            ) : declaredHost !== null ? (
              <p className={HELP}>
                Serve forwards to <span className="font-mono">http://127.0.0.1:{effectiveHostPort || declaredHost}</span> — the
                service already publishes it.
              </p>
            ) : unmanaged ? (
              <p className={HELP}>
                This stack&apos;s compose file isn&apos;t managed by Home — publish the port in the file yourself, then
                enter the same port here.
              </p>
            ) : (
              <p className={HELP}>
                Serve forwards to <span className="font-mono">http://127.0.0.1:{effectiveHostPort || "…"}</span> — Home
                publishes it on the stack and redeploys.
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <div className="space-y-0.5">
              <Label htmlFor={`${uid}-funnel`}>Expose with Funnel</Label>
              <p className={HELP}>
                {funnel ? (
                  <span className="text-status-warning">
                    Public: anyone on the internet can open this URL, not just your tailnet.
                  </span>
                ) : (
                  "Tailnet only: only your devices can open it."
                )}
              </p>
            </div>
            <Switch id={`${uid}-funnel`} checked={funnel} onCheckedChange={setFunnel} aria-invalid={!!errors.funnel || undefined} data-testid="domain-funnel" />
          </div>
          {errors.funnel ? <p className={ERROR}>{errors.funnel}</p> : null}
        </>
      ) : null}

      {/* ------- Host port ------- */}
      {provider === "port" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${uid}-hostport`}>Host port</Label>
          <Input
            id={`${uid}-hostport`}
            value={effectiveHostPort}
            onChange={(e) => {
              setHostPortText(e.target.value);
              setHostPortTouched(true);
              if (errors.hostPort) setErrors((p) => ({ ...p, hostPort: undefined }));
            }}
            placeholder={suggestedHostPort ? String(suggestedHostPort) : "8080"}
            inputMode="numeric"
            autoComplete="off"
            className={cn(CONTROL, "font-mono text-[13px]")}
            aria-invalid={!!errors.hostPort || undefined}
            data-testid="domain-hostport"
          />
          {errors.hostPort ? (
            <p className={ERROR}>{errors.hostPort}</p>
          ) : editing ? (
            <p className={HELP}>Changing it republishes the port in the compose file and redeploys the stack.</p>
          ) : unmanaged && declaredHost === null ? (
            <p className={HELP}>
              This stack&apos;s compose file isn&apos;t managed by Home — publish the port in the file yourself, then enter
              the same port here.
            </p>
          ) : (
            <p className={HELP}>
              {declaredHost !== null
                ? "The service already publishes this port."
                : "Home adds it to the compose file and redeploys."}{" "}
              Anyone on your network can open it — no HTTPS.
            </p>
          )}
        </div>
      ) : null}

      {/* ------- Path (all providers) ------- */}
      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-path`}>
          Path <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id={`${uid}-path`}
          value={path}
          onChange={(e) => {
            setPath(e.target.value);
            if (errors.path) setErrors((p) => ({ ...p, path: undefined }));
          }}
          placeholder="/grafana"
          autoComplete="off"
          spellCheck={false}
          className={cn(CONTROL, "font-mono text-[13px]")}
          aria-invalid={!!errors.path || undefined}
          data-testid="domain-path"
        />
        {errors.path ? (
          <p className={ERROR}>{errors.path}</p>
        ) : (
          <p className={HELP}>
            {provider === "cloudflare"
              ? "Only requests under this path route to this service."
              : provider === "tailscale"
                ? "Mount the service under this path on the tailnet URL."
                : "Shown on links to this port; the app must answer on it."}
          </p>
        )}
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} className={CONTROL}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || (!editing && noServices)} className={CONTROL} data-testid="domain-submit">
          {saving ? <Spinner /> : null}
          {editing ? "Save domain" : "Add domain"}
        </Button>
      </DialogFooter>
    </form>
  );
}
