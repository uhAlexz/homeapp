"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ContextMenuTarget, copyText } from "@/components/context-menu";
import { Copy, More, Network, Plus, Trash } from "@/components/icons";
import type { ApiErrorInfo } from "@/components/project/tabs/tab-shared";
import { ErrorPanel, toastApiError, useApiGet } from "@/components/project/tabs/tab-shared";
import { CopyButton, EmptyState, Spinner } from "@/components/projects/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api-client";
import type { CloudflareRecordsResponse, CloudflareRecordView, CloudflareZoneView } from "@/lib/cloudflare/types";
import { RecordDialog } from "./record-dialog";

const zoneKey = (z: CloudflareZoneView) => `${z.integrationId}:${z.id}`;

function ttlLabel(ttl: number | null): string {
  if (ttl === null) return "—";
  return ttl === 1 ? "Auto" : `${ttl} s`;
}

/** Zone picker + DNS record editor (list, add, delete). */
export function ZonesCard({
  zones,
  loading,
  error,
  onRetry,
  hasIntegrations,
}: {
  /** null while the zones endpoint hasn't answered. */
  zones: CloudflareZoneView[] | null;
  loading: boolean;
  error: ApiErrorInfo | null;
  onRetry: () => void;
  /** A Cloudflare integration exists (connected or broken); null = still unknown. */
  hasIntegrations: boolean | null;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const zone = zones?.find((z) => zoneKey(z) === selected) ?? zones?.[0] ?? null;

  const recordsQ = useApiGet<CloudflareRecordsResponse>(
    zone ? `/api/cloudflare/zones/${encodeURIComponent(zone.id)}/records?integration=${encodeURIComponent(zone.integrationId)}` : null,
  );

  const [addOpen, setAddOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<CloudflareRecordView | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function deleteRecord() {
    if (!confirmDelete || !zone) return;
    setDeleting(true);
    const out = await apiFetch(
      `/api/cloudflare/zones/${encodeURIComponent(zone.id)}/records/${encodeURIComponent(confirmDelete.id)}?integration=${encodeURIComponent(zone.integrationId)}`,
      { method: "DELETE" },
    );
    setDeleting(false);
    if (!out.ok) {
      toastApiError(out, `Couldn't delete ${confirmDelete.name}.`);
      return;
    }
    toast.success(`Deleted ${confirmDelete.type} record for ${confirmDelete.name}`);
    setConfirmDelete(null);
    void recordsQ.reload();
  }

  const records = recordsQ.data?.records ?? null;
  const multiAccount = zones ? new Set(zones.map((z) => z.integrationId)).size > 1 : false;

  return (
    <Card size="sm" data-testid="cf-zones">
      <CardHeader>
        <CardTitle>DNS records</CardTitle>
        <CardDescription>
          Records in your zones. Ones marked Managed by Home belong to a project&apos;s domain — remove them there
          instead.
        </CardDescription>
        <CardAction className="flex items-center gap-2">
          {zones && zones.length > 0 ? (
            <Select value={zone ? zoneKey(zone) : undefined} onValueChange={setSelected}>
              <SelectTrigger aria-label="Zone" className="w-44 max-md:h-11" data-testid="cf-zone-select">
                <SelectValue placeholder="Pick a zone" />
              </SelectTrigger>
              <SelectContent position="popper">
                {zones.map((z) => (
                  <SelectItem key={zoneKey(z)} value={zoneKey(z)} className="pointer-coarse:min-h-11">
                    <span className="font-mono">{z.name}</span>
                    {multiAccount ? <span className="ml-1.5 text-xs text-muted-foreground">{z.integrationName}</span> : null}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button
            size="sm"
            className="max-md:h-11"
            disabled={!zone}
            onClick={() => setAddOpen(true)}
            data-testid="cf-add-record"
          >
            <Plus size={14} aria-hidden />
            Add record
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {error && !zones ? (
          <ErrorPanel title="Couldn't load zones" error={error} onRetry={onRetry} testId="cf-zones-error" />
        ) : loading && !zones ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : hasIntegrations === false ? (
          <EmptyState
            icon={Network}
            title="Connect Cloudflare first"
            description="Zones and their DNS records show up once an account is linked."
          />
        ) : zones && zones.length === 0 ? (
          <EmptyState
            icon={Network}
            title="No zones visible"
            description="The connected token can't see any zones. Add Zone › Zone › Read and Zone › DNS › Edit for your domains, then try again."
          />
        ) : recordsQ.error && !records ? (
          <ErrorPanel
            title={`Couldn't load the records for ${zone?.name ?? "this zone"}`}
            error={recordsQ.error}
            onRetry={() => void recordsQ.reload()}
            testId="cf-records-error"
          />
        ) : !records ? (
          <div className="space-y-2" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : records.length === 0 ? (
          <EmptyState
            icon={Network}
            title={`No records in ${zone?.name ?? "this zone"} yet`}
            description="Add one to point a name at a server or another hostname."
            action={
              <Button size="sm" className="max-md:h-11" onClick={() => setAddOpen(true)} data-testid="cf-add-record-empty">
                <Plus size={14} aria-hidden />
                Add record
              </Button>
            }
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border" data-testid="cf-records-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead className="hidden md:table-cell">Content</TableHead>
                  <TableHead className="hidden w-24 sm:table-cell">TTL</TableHead>
                  <TableHead className="hidden w-28 lg:table-cell">Proxy</TableHead>
                  <TableHead className="w-0">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {records.map((r) => (
                  <ContextMenuTarget
                    key={r.id}
                    label={r.name}
                    items={() => [
                      { label: "Copy name", icon: Copy, onSelect: () => void copyText(r.name) },
                      { label: "Copy content", icon: Copy, onSelect: () => void copyText(r.content) },
                      ...(!r.managed
                        ? [
                            { type: "separator" as const },
                            { label: "Delete", icon: Trash, variant: "destructive" as const, onSelect: () => setConfirmDelete(r) },
                          ]
                        : []),
                    ]}
                  >
                    <TableRow data-testid={`cf-record-${r.id}`}>
                      <TableCell>
                        <Badge variant="secondary" className="font-mono font-normal">
                          {r.type}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <span className="block max-w-52 truncate font-mono text-[13px] sm:max-w-none" title={r.name}>
                          {r.name}
                        </span>
                        {r.managed ? (
                          <Badge variant="outline" className="mt-1 font-normal text-muted-foreground">
                            Managed by Home
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <div className="flex max-w-72 items-center gap-1">
                          <span className="truncate font-mono text-xs text-muted-foreground" title={r.content}>
                            {r.content}
                          </span>
                          <CopyButton value={r.content} label="Copy content" className="shrink-0" />
                        </div>
                      </TableCell>
                      <TableCell className="hidden tabular-nums text-muted-foreground sm:table-cell">{ttlLabel(r.ttl)}</TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {r.proxied ? (
                          <Badge variant="outline" className="font-normal">
                            Proxied
                          </Badge>
                        ) : (
                          <span className="text-sm text-muted-foreground">DNS only</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center justify-end">
                          {r.managed ? null : (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  className="max-md:size-11"
                                  aria-label={`Actions for ${r.name}`}
                                  data-testid={`cf-record-more-${r.id}`}
                                >
                                  <More size={16} aria-hidden />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => void copyText(r.name)}>
                                  <Copy size={14} aria-hidden />
                                  Copy name
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => void copyText(r.content)}>
                                  <Copy size={14} aria-hidden />
                                  Copy content
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() => setConfirmDelete(r)}
                                  data-testid={`cf-record-delete-${r.id}`}
                                >
                                  <Trash size={14} aria-hidden />
                                  Delete
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  </ContextMenuTarget>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      {zone ? (
        <RecordDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          zone={zone}
          onSaved={() => void recordsQ.reload()}
        />
      ) : null}

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && !deleting && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {confirmDelete?.type} record for {confirmDelete?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The record is removed from {zone?.name ?? "the zone"}. Anything relying on it stops resolving.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void deleteRecord();
              }}
              data-testid="cf-delete-confirm"
            >
              {deleting ? <Spinner /> : null}
              Delete record
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
