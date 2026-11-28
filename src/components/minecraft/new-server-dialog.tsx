"use client";

/**
 * "New server" dialog for the Minecraft module: name, edition (Java/Bedrock),
 * server type, version, port, memory and the required EULA accept. Posts to
 * /api/minecraft/servers — Home writes the compose stack and deploys it.
 */

import { useState, type FormEvent } from "react";
import { FormError, Spinner } from "@/components/projects/parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { apiFetch } from "@/lib/api-client";
import type {
  CreateServerInput,
  MinecraftEdition,
  MinecraftServer,
  MinecraftServerType,
} from "@/lib/adapters/minecraft";
import { cn } from "@/lib/utils";

const CONTROL = "h-9 max-md:h-11";
const FIELD = "space-y-2";
const HELP = "text-xs text-muted-foreground";
const ERROR = "text-xs text-destructive";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*[A-Za-z0-9]$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

const JAVA_TYPES: { value: MinecraftServerType; label: string }[] = [
  { value: "vanilla", label: "Vanilla" },
  { value: "paper", label: "Paper" },
  { value: "fabric", label: "Fabric" },
  { value: "forge", label: "Forge" },
  { value: "purpur", label: "Purpur" },
];

const DEFAULT_PORT: Record<MinecraftEdition, string> = { java: "25565", bedrock: "19132" };

interface FieldError {
  message: string;
  hint?: string;
}
type FieldKey = "name" | "type" | "version" | "port" | "memoryMb" | "maxPlayers" | "eula";
type FormErrors = Partial<Record<FieldKey, FieldError>> & { form?: FieldError | null };

const FIELD_IDS: Record<FieldKey, string> = {
  name: "mc-name",
  type: "mc-type",
  version: "mc-version",
  port: "mc-port",
  memoryMb: "mc-memory",
  maxPlayers: "mc-max-players",
  eula: "mc-eula",
};

export function NewServerDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (server: MinecraftServer) => void;
}) {
  const [name, setName] = useState("");
  const [edition, setEdition] = useState<MinecraftEdition>("java");
  const [type, setType] = useState<MinecraftServerType>("vanilla");
  const [version, setVersion] = useState("latest");
  const [port, setPort] = useState(DEFAULT_PORT.java);
  const [portTouched, setPortTouched] = useState(false);
  const [memory, setMemory] = useState("2048");
  const [maxPlayers, setMaxPlayers] = useState("20");
  const [eula, setEula] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});

  const java = edition === "java";

  function pickEdition(next: MinecraftEdition) {
    setEdition(next);
    if (!portTouched) setPort(DEFAULT_PORT[next]);
  }

  function clearError(key: FieldKey) {
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }

  function reset() {
    setName("");
    setEdition("java");
    setType("vanilla");
    setVersion("latest");
    setPort(DEFAULT_PORT.java);
    setPortTouched(false);
    setMemory("2048");
    setMaxPlayers("20");
    setEula(false);
    setErrors({});
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const errs: FormErrors = {};

    const trimmedName = name.trim();
    if (trimmedName.length < 3 || trimmedName.length > 32 || !NAME_RE.test(trimmedName)) {
      errs.name = { message: "3–32 letters, numbers, spaces, dashes or underscores — starting and ending with a letter or number." };
    }
    const trimmedVersion = version.trim() || "latest";
    if (trimmedVersion !== "latest" && !VERSION_RE.test(trimmedVersion)) {
      errs.version = { message: "Use a version like 1.21.1, or latest." };
    }
    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      errs.port = { message: "Ports run from 1024 to 65535." };
    }
    const memoryNum = Number(memory);
    if (java && (!Number.isInteger(memoryNum) || memoryNum < 512 || memoryNum > 65536)) {
      errs.memoryMb = { message: "Memory runs from 512 MB to 65536 MB." };
    }
    const playersText = maxPlayers.trim();
    const playersNum = playersText === "" ? undefined : Number(playersText);
    if (java && playersNum !== undefined && (!Number.isInteger(playersNum) || playersNum < 1 || playersNum > 1000)) {
      errs.maxPlayers = { message: "Player slots run from 1 to 1000." };
    }
    if (!eula) {
      errs.eula = { message: "You must accept the Minecraft EULA to run a server." };
    }

    setErrors(errs);
    const order: FieldKey[] = ["name", "type", "version", "port", "memoryMb", "maxPlayers", "eula"];
    const first = order.find((k) => errs[k]);
    if (first) {
      requestAnimationFrame(() => document.getElementById(FIELD_IDS[first])?.focus());
      return;
    }

    setSaving(true);
    const out = await apiFetch<{ server: MinecraftServer }>("/api/minecraft/servers", {
      json: {
        name: trimmedName,
        edition,
        type: java ? type : "bedrock",
        version: trimmedVersion,
        port: portNum,
        ...(java ? { memoryMb: memoryNum, ...(playersNum !== undefined ? { maxPlayers: playersNum } : {}) } : {}),
        eula: true,
      } satisfies Partial<CreateServerInput>,
    });
    setSaving(false);
    if (out.ok) {
      onOpenChange(false);
      reset();
      onCreated(out.data.server);
      return;
    }
    if (out.status === 401) return;
    const field = out.field as FieldKey | undefined;
    if (field && field in FIELD_IDS) {
      setErrors({ [field]: { message: out.error, hint: out.hint } });
      requestAnimationFrame(() => document.getElementById(FIELD_IDS[field])?.focus());
    } else {
      setErrors({ form: { message: out.error, hint: out.hint } });
      requestAnimationFrame(() => document.getElementById("mc-form-error")?.focus());
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Minecraft server</DialogTitle>
          <DialogDescription>
            Home creates a stack for it in the Minecraft project and deploys it right away.
          </DialogDescription>
        </DialogHeader>

        <form id="mc-create-form" onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
          {/* Name */}
          <div className={FIELD}>
            <Label htmlFor="mc-name">Name</Label>
            <Input
              id="mc-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearError("name");
              }}
              placeholder="survival-1"
              autoComplete="off"
              spellCheck={false}
              className={CONTROL}
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "mc-name-error" : undefined}
            />
            {errors.name ? (
              <p id="mc-name-error" className={ERROR}>
                {errors.name.message}
              </p>
            ) : (
              <p className={HELP}>Shown on the card and used for the compose project name.</p>
            )}
          </div>

          {/* Edition */}
          <div className={FIELD}>
            <Label id="mc-edition-label">Edition</Label>
            <ToggleGroup
              type="single"
              value={edition}
              onValueChange={(v) => v && pickEdition(v as MinecraftEdition)}
              aria-labelledby="mc-edition-label"
              className="w-full"
            >
              <ToggleGroupItem value="java" data-testid="mc-edition-java" className="flex-1 max-md:h-11" variant="outline">
                Java
              </ToggleGroupItem>
              <ToggleGroupItem value="bedrock" data-testid="mc-edition-bedrock" className="flex-1 max-md:h-11" variant="outline">
                Bedrock
              </ToggleGroupItem>
            </ToggleGroup>
            <p className={HELP}>
              {java ? "Java servers support types, rcon console commands and memory limits." : "Bedrock serves mobile, console and Windows players over UDP."}
            </p>
          </div>

          {/* Type (Java) */}
          {java ? (
            <div className={FIELD}>
              <Label htmlFor="mc-type">Server type</Label>
              <Select value={type} onValueChange={(v) => setType(v as MinecraftServerType)}>
                <SelectTrigger id="mc-type" className={cn("w-full", CONTROL)} data-testid="mc-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {JAVA_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value} className="pointer-coarse:min-h-11">
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className={HELP}>Paper, Purpur, Fabric and Forge download their jar on first start.</p>
            </div>
          ) : null}

          {/* Version */}
          <div className={FIELD}>
            <Label htmlFor="mc-version">Version</Label>
            <Input
              id="mc-version"
              value={version}
              onChange={(e) => {
                setVersion(e.target.value);
                clearError("version");
              }}
              placeholder="latest"
              autoComplete="off"
              spellCheck={false}
              className={cn(CONTROL, "font-mono text-[13px]")}
              aria-invalid={errors.version ? true : undefined}
              aria-describedby={errors.version ? "mc-version-error" : "mc-version-help"}
            />
            {errors.version ? (
              <p id="mc-version-error" className={ERROR}>
                {errors.version.message}
              </p>
            ) : (
              <p id="mc-version-help" className={HELP}>
                “latest” tracks the newest release.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            {/* Port */}
            <div className={FIELD}>
              <Label htmlFor="mc-port">Port</Label>
              <Input
                id="mc-port"
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                  setPortTouched(true);
                  clearError("port");
                }}
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                className={cn(CONTROL, "font-mono text-[13px]")}
                aria-invalid={errors.port ? true : undefined}
                aria-describedby={errors.port ? "mc-port-error" : undefined}
              />
              {errors.port ? (
                <p id="mc-port-error" className={ERROR}>
                  {errors.port.message}{" "}
                  {errors.port.hint ? <span className="text-muted-foreground">{errors.port.hint}</span> : null}
                </p>
              ) : (
                <p className={HELP}>{java ? "TCP" : "UDP"} on the host.</p>
              )}
            </div>

            {/* Memory (Java) */}
            {java ? (
              <div className={FIELD}>
                <Label htmlFor="mc-memory">Memory (MB)</Label>
                <Input
                  id="mc-memory"
                  value={memory}
                  onChange={(e) => {
                    setMemory(e.target.value);
                    clearError("memoryMb");
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(CONTROL, "font-mono text-[13px]")}
                  aria-invalid={errors.memoryMb ? true : undefined}
                  aria-describedby={errors.memoryMb ? "mc-memory-error" : undefined}
                />
                {errors.memoryMb ? (
                  <p id="mc-memory-error" className={ERROR}>
                    {errors.memoryMb.message}
                  </p>
                ) : (
                  <p className={HELP}>2 GB suits small worlds.</p>
                )}
              </div>
            ) : null}

            {/* Max players (Java) */}
            {java ? (
              <div className={FIELD}>
                <Label htmlFor="mc-max-players">Player slots</Label>
                <Input
                  id="mc-max-players"
                  value={maxPlayers}
                  onChange={(e) => {
                    setMaxPlayers(e.target.value);
                    clearError("maxPlayers");
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(CONTROL, "font-mono text-[13px]")}
                  aria-invalid={errors.maxPlayers ? true : undefined}
                  aria-describedby={errors.maxPlayers ? "mc-max-players-error" : undefined}
                />
                {errors.maxPlayers ? (
                  <p id="mc-max-players-error" className={ERROR}>
                    {errors.maxPlayers.message}
                  </p>
                ) : (
                  <p className={HELP}>Leave at 20 for a friends server.</p>
                )}
              </div>
            ) : null}
          </div>

          {/* EULA */}
          <div className={FIELD}>
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="mc-eula"
                checked={eula}
                onCheckedChange={(v) => {
                  setEula(v === true);
                  clearError("eula");
                }}
                aria-invalid={errors.eula ? true : undefined}
                aria-describedby={errors.eula ? "mc-eula-error" : "mc-eula-help"}
                className="mt-0.5"
              />
              <div className="space-y-1">
                <Label htmlFor="mc-eula" className="font-normal leading-5">
                  I agree to the{" "}
                  <a
                    href="https://www.minecraft.net/eula"
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium text-foreground underline underline-offset-4"
                  >
                    Minecraft EULA
                  </a>
                </Label>
                {errors.eula ? (
                  <p id="mc-eula-error" className={ERROR}>
                    {errors.eula.message}
                  </p>
                ) : (
                  <p id="mc-eula-help" className={HELP}>
                    Required — Mojang asks every server owner to accept it.
                  </p>
                )}
              </div>
            </div>
          </div>

          {errors.form ? (
            <FormError id="mc-form-error">
              {errors.form.message}
              {errors.form.hint ? <span className="block text-destructive/80">{errors.form.hint}</span> : null}
            </FormError>
          ) : null}
        </form>

        <DialogFooter>
          <Button type="button" variant="outline" className={CONTROL} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="mc-create-form"
            data-testid="mc-create"
            className={cn(CONTROL, "gap-1.5")}
            disabled={saving}
          >
            {saving ? <Spinner /> : null}
            Create and deploy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
