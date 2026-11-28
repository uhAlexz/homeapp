"use client";

import { ContextMenuTarget, copyText } from "@/components/context-menu";
import { Copy, Edit, External, More, Restart, Trash, Warning } from "@/components/icons";
import { RelativeTime } from "@/components/project/shared";
import { CopyButton, Spinner } from "@/components/projects/parts";
import { StatusDot, type StatusDotStatus } from "@/components/status-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DOMAIN_PROVIDER_LABEL, type DomainView } from "@/lib/domains/types";

const STATUS: Record<DomainView["status"], { dot: StatusDotStatus; label: string }> = {
  pending: { dot: "partial", label: "Pending" },
  active: { dot: "running", label: "Active" },
  error: { dot: "degraded", label: "Error" },
};

/** The address shown in the Domain column (host:port for host ports, hostname+path otherwise). */
export function domainAddress(d: DomainView, hostname: string): string {
  if (d.provider === "port") {
    return `${hostname || "localhost"}:${d.hostPort ?? "?"}${d.path ?? ""}`;
  }
  return `${d.hostname ?? "?"}${d.path ?? ""}`;
}

/** Clickable URL — the server fills it for cloudflare/tailscale; host ports are computed here. */
export function domainHref(d: DomainView, hostname: string): string | null {
  if (d.url) return d.url;
  if (d.provider === "port" && d.hostPort) {
    const host = hostname || "localhost";
    return `http://${host.includes(":") ? `[${host}]` : host}:${d.hostPort}${d.path ?? ""}`;
  }
  return null;
}

/** Short name for toasts/dialogs: the hostname, else `port 8080`. */
export function domainLabel(d: DomainView): string {
  return d.hostname ?? `port ${d.hostPort ?? "?"}`;
}

export function DomainsTable({
  domains,
  hostname,
  showStack,
  busy,
  onCheck,
  onEdit,
  onRemove,
}: {
  domains: DomainView[];
  /** window.location.hostname ("" before hydration). */
  hostname: string;
  /** Show the stack name under the target when the project has several stacks. */
  showStack: boolean;
  /** Row action in flight, keyed by domain id. */
  busy: Record<string, "check" | undefined>;
  onCheck: (d: DomainView) => void;
  onEdit: (d: DomainView) => void;
  onRemove: (d: DomainView) => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border" data-testid="domains-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Domain</TableHead>
            <TableHead className="hidden sm:table-cell">Provider</TableHead>
            <TableHead className="hidden md:table-cell">Points at</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden lg:table-cell">Last checked</TableHead>
            <TableHead className="w-0">
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {domains.map((d) => {
            const status = STATUS[d.status] ?? STATUS.error;
            const address = domainAddress(d, hostname);
            const href = domainHref(d, hostname);
            const checking = busy[d.id] === "check";
            return (
              <ContextMenuTarget
                key={d.id}
                label={address}
                items={() => [
                  ...(href
                    ? [
                        {
                          label: `Open ${address}`,
                          icon: External,
                          onSelect: () => {
                            window.open(href, "_blank", "noreferrer,noopener");
                          },
                        },
                        { label: "Copy URL", icon: Copy, onSelect: () => void copyText(href) },
                      ]
                    : [{ label: `Copy ${address}`, icon: Copy, onSelect: () => void copyText(address) }]),
                  { label: "Check now", icon: Restart, onSelect: () => onCheck(d) },
                  { label: "Edit", icon: Edit, onSelect: () => onEdit(d) },
                  { type: "separator" as const },
                  { label: "Remove", icon: Trash, variant: "destructive" as const, onSelect: () => onRemove(d) },
                ]}
              >
                <TableRow data-testid={`domain-row-${d.id}`}>
                  <TableCell>
                    <div className="flex min-w-0 items-center gap-1">
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="truncate font-mono text-[13px] underline-offset-2 hover:underline"
                          title={href}
                          data-testid={`domain-url-${d.id}`}
                        >
                          {address}
                        </a>
                      ) : (
                        <span className="truncate font-mono text-[13px]" data-testid={`domain-url-${d.id}`}>
                          {address}
                        </span>
                      )}
                      {d.funnel ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Badge variant="outline" className="font-normal text-status-warning">
                              Public
                            </Badge>
                          </TooltipTrigger>
                          <TooltipContent>Tailscale Funnel is on — anyone on the internet can open this URL.</TooltipContent>
                        </Tooltip>
                      ) : null}
                      <CopyButton value={href ?? address} label="Copy URL" className="shrink-0" />
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="secondary" className="font-normal">
                      {DOMAIN_PROVIDER_LABEL[d.provider]}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <span className="font-mono text-xs">
                      {d.service}:{d.containerPort}
                    </span>
                    {showStack && d.stackName ? (
                      <span className="block truncate text-xs text-muted-foreground">{d.stackName}</span>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5" data-testid={`domain-status-${d.id}`}>
                      <StatusDot status={status.dot} label={status.label} />
                      <span className="text-sm">{status.label}</span>
                      {d.lastError ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Warning size={12} aria-hidden className="shrink-0 text-status-warning" />
                          </TooltipTrigger>
                          <TooltipContent className="max-w-64 text-balance">{d.lastError}</TooltipContent>
                        </Tooltip>
                      ) : null}
                    </div>
                    {d.lastError && d.status === "error" ? (
                      <p className="mt-0.5 max-w-56 truncate text-xs text-muted-foreground" title={d.lastError}>
                        {d.lastError}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground lg:table-cell">
                    <RelativeTime value={d.updatedAt} />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="max-md:h-11"
                        disabled={checking}
                        onClick={() => onCheck(d)}
                        data-testid={`domain-check-${d.id}`}
                      >
                        {checking ? <Spinner /> : <Restart size={14} aria-hidden />}
                        Check
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:size-11"
                            aria-label={`More actions for ${address}`}
                            data-testid={`domain-more-${d.id}`}
                          >
                            <More size={16} aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {href ? (
                            <DropdownMenuItem onSelect={() => window.open(href, "_blank", "noreferrer,noopener")}>
                              <External size={14} aria-hidden />
                              Open
                            </DropdownMenuItem>
                          ) : null}
                          <DropdownMenuItem onSelect={() => void copyText(href ?? address)}>
                            <Copy size={14} aria-hidden />
                            Copy URL
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onCheck(d)} data-testid={`domain-menu-check-${d.id}`}>
                            <Restart size={14} aria-hidden />
                            Check now
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => onEdit(d)} data-testid={`domain-edit-${d.id}`}>
                            <Edit size={14} aria-hidden />
                            Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => onRemove(d)} data-testid={`domain-remove-${d.id}`}>
                            <Trash size={14} aria-hidden />
                            Remove
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </TableCell>
                </TableRow>
              </ContextMenuTarget>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
