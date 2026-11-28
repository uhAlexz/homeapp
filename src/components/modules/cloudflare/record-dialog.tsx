"use client";

import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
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
import type { CloudflareRecordMutationResponse, CloudflareZoneView } from "@/lib/cloudflare/types";
import { cn } from "@/lib/utils";

const CONTROL = "h-9 max-md:h-11";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

export const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA"] as const;
type RecordType = (typeof RECORD_TYPES)[number];

/** Only these types can ride Cloudflare's proxy; everything else is DNS only. */
const PROXIABLE = new Set<string>(["A", "AAAA", "CNAME"]);

const CONTENT_HINT: Record<RecordType, string> = {
  A: "IPv4 address, e.g. 192.0.2.10",
  AAAA: "IPv6 address, e.g. 2001:db8::10",
  CNAME: "Another hostname, e.g. app.example.com",
  TXT: "Text value, e.g. a verification token",
  MX: "Mail server, e.g. 10 mail.example.com",
  SRV: "Service target, e.g. 0 5 443 sip.example.com",
  CAA: "CA policy, e.g. 0 issue \"letsencrypt.org\"",
};

interface FieldErrors {
  type?: string;
  name?: string;
  content?: string;
  ttl?: string;
}

const FIELD_KEYS = new Set(["type", "name", "content", "ttl"]);

/**
 * "@"/"app" → the FQDN Cloudflare stores ("zone.example"/"app.zone.example").
 * Names already under the zone (or outside it) pass through untouched.
 */
export function recordFqdn(name: string, zoneName: string): string {
  const n = name.trim().toLowerCase().replace(/\.$/, "");
  const z = zoneName.toLowerCase();
  if (n === "@" || n === "") return z;
  if (n === z || n.endsWith(`.${z}`)) return n;
  if (!n.includes(".")) return `${n}.${z}`;
  return n;
}

/** "Add record" dialog for a zone — creates or updates by type+name. */
export function RecordDialog({
  open,
  onOpenChange,
  zone,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The zone the record lands in. */
  zone: CloudflareZoneView;
  onSaved: (created: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="cf-record-dialog">
        {open ? (
          <RecordForm
            zone={zone}
            onCancel={() => onOpenChange(false)}
            onSaved={(created) => {
              onSaved(created);
              onOpenChange(false);
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RecordForm({
  zone,
  onCancel,
  onSaved,
}: {
  zone: CloudflareZoneView;
  onCancel: () => void;
  onSaved: (created: boolean) => void;
}) {
  const uid = useId();
  const [type, setType] = useState<RecordType>("A");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [ttlText, setTtlText] = useState("1");
  const [proxied, setProxied] = useState(true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<{ message: string; hint?: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const canProxy = PROXIABLE.has(type);
  const proxiedEffective = canProxy && proxied;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const nextErrors: FieldErrors = {};
    if (!type) nextErrors.type = "Pick a record type.";
    if (!name.trim()) nextErrors.name = "Enter a name.";
    if (!content.trim()) nextErrors.content = "Enter the record value.";
    const ttl = Number(ttlText);
    if (!/^\d+$/.test(ttlText.trim()) || ttl < 1 || ttl > 86400) nextErrors.ttl = "Use 1 (automatic) or a number of seconds up to 86400.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    setFormError(null);
    const fqdn = recordFqdn(name, zone.name);
    const out = await apiFetch<CloudflareRecordMutationResponse>(
      `/api/cloudflare/zones/${encodeURIComponent(zone.id)}/records?integration=${encodeURIComponent(zone.integrationId)}`,
      {
        json: {
          type,
          name: fqdn,
          content: content.trim(),
          ttl,
          ...(canProxy ? { proxied: proxiedEffective } : {}),
        },
      },
    );
    setSaving(false);
    if (!out.ok) {
      if (out.field && FIELD_KEYS.has(out.field)) {
        setErrors((prev) => ({ ...prev, [out.field as keyof FieldErrors]: out.error }));
      } else {
        setFormError({ message: out.error, ...(out.hint ? { hint: out.hint } : {}) });
      }
      requestAnimationFrame(() => document.getElementById(`${uid}-error`)?.focus());
      return;
    }
    toast.success(out.data.created ? `Added ${type} record for ${fqdn}` : `Updated ${type} record for ${fqdn}`);
    onSaved(out.data.created);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
      <DialogHeader>
        <DialogTitle>Add a DNS record</DialogTitle>
        <DialogDescription>
          Creates a record in <span className="font-mono text-xs">{zone.name}</span> — or updates it when the same
          type and name already exist.
        </DialogDescription>
      </DialogHeader>

      {formError ? (
        <FormError id={`${uid}-error`}>
          {formError.message}
          {formError.hint ? <span className="mt-0.5 block text-muted-foreground">{formError.hint}</span> : null}
        </FormError>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <div className="grid gap-1.5">
          <Label htmlFor={`${uid}-type`}>Type</Label>
          <Select value={type} onValueChange={(v) => setType(v as RecordType)}>
            <SelectTrigger id={`${uid}-type`} className={cn("w-full", CONTROL)} aria-invalid={!!errors.type || undefined} data-testid="cf-record-type">
              <SelectValue placeholder="Type" />
            </SelectTrigger>
            <SelectContent position="popper">
              {RECORD_TYPES.map((t) => (
                <SelectItem key={t} value={t} className="pointer-coarse:min-h-11">
                  {t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.type ? <p className={ERROR}>{errors.type}</p> : null}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${uid}-name`}>Name</Label>
          <Input
            id={`${uid}-name`}
            className={cn("font-mono", CONTROL)}
            placeholder={`app.${zone.name}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!errors.name || undefined}
            data-testid="cf-record-name"
            autoComplete="off"
          />
          {errors.name ? <p className={ERROR}>{errors.name}</p> : <p className={HELP}>Use @ for the zone root.</p>}
        </div>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${uid}-content`}>Content</Label>
        <Input
          id={`${uid}-content`}
          className={cn("font-mono", CONTROL)}
          placeholder={CONTENT_HINT[type]}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          aria-invalid={!!errors.content || undefined}
          data-testid="cf-record-content"
          autoComplete="off"
        />
        {errors.content ? <p className={ERROR}>{errors.content}</p> : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${uid}-ttl`}>TTL (seconds)</Label>
          <Input
            id={`${uid}-ttl`}
            type="number"
            inputMode="numeric"
            min={1}
            max={86400}
            className={cn("font-mono tabular-nums", CONTROL)}
            value={ttlText}
            onChange={(e) => setTtlText(e.target.value)}
            aria-invalid={!!errors.ttl || undefined}
            data-testid="cf-record-ttl"
          />
          {errors.ttl ? <p className={ERROR}>{errors.ttl}</p> : <p className={HELP}>1 means automatic.</p>}
        </div>
        <div className="grid gap-1.5">
          <Label id={`${uid}-proxied-label`} htmlFor={`${uid}-proxied`}>
            Proxy
          </Label>
          <div className="flex h-9 items-center gap-2 max-md:h-11">
            <Switch
              id={`${uid}-proxied`}
              checked={proxiedEffective}
              disabled={!canProxy}
              onCheckedChange={setProxied}
              data-testid="cf-record-proxied"
            />
            <span className="text-sm text-muted-foreground">Proxied through Cloudflare</span>
          </div>
          {!canProxy ? <p className={HELP}>Only A, AAAA and CNAME records can be proxied.</p> : null}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" className={CONTROL} onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" className={CONTROL} disabled={saving} data-testid="cf-record-save">
          {saving ? <Spinner /> : null}
          Save record
        </Button>
      </DialogFooter>
    </form>
  );
}
