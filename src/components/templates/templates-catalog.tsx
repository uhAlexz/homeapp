"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Close, Search, Sparkles, Warning } from "@/components/icons";
import { PageBody, PageHeader } from "@/components/page-header";
import { EmptyState, Spinner } from "@/components/projects/parts";
import { writeSearchParams } from "@/components/projects/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiFetch } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ProjectBanner, type TargetProject } from "./project-banner";
import {
  matchesQuery,
  matchesTag,
  popularTags,
  sortTemplates,
  SORTS,
  testIdPart,
  type CatalogResponse,
  type SortKey,
} from "./shared";
import { TemplateCard } from "./template-card";

const SEARCH_DEBOUNCE_MS = 250;
const FEATURED_COUNT = 6;
const CHIP_TAGS = 10;
const CONTROL_H = "h-9 max-md:h-11";
const SELECT_H = "h-9! max-md:h-11!";
const CHIP =
  "h-8 rounded-full border border-border px-3 text-[13px] font-normal text-muted-foreground hover:bg-accent hover:text-foreground data-[state=on]:border-foreground data-[state=on]:bg-foreground data-[state=on]:text-background max-md:h-10 max-md:px-4";

interface LoadError {
  error: string;
  hint?: string;
}

/** Shown under the catalog: where templates come from (Dokploy MIT + selfh.st). */
export function CatalogSourceNote({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      Templates from{" "}
      <a
        href="https://github.com/Dokploy/templates"
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-4 hover:text-foreground"
      >
        Dokploy
      </a>{" "}
      (MIT) and{" "}
      <a
        href="https://selfh.st/apps/"
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-4 hover:text-foreground"
      >
        selfh.st
      </a>
      .
    </p>
  );
}

export function OfflineBadge({ testId }: { testId?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant="outline"
          tabIndex={0}
          data-testid={testId}
          className="cursor-default font-normal text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Offline catalog
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        Home couldn&rsquo;t reach the template index, so it shows the small catalog bundled with Home. Check the
        internet connection, or unset HOME_TEMPLATES_OFFLINE, to see every template.
      </TooltipContent>
    </Tooltip>
  );
}

function CardSkeletons({ count, featured = false }: { count: number; featured?: boolean }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className={cn("flex flex-col rounded-xl border border-border bg-card", featured ? "gap-4 p-5" : "gap-3 p-4")}
        >
          <div className="flex items-start gap-3">
            <Skeleton className={cn("rounded-[22%]", featured ? "size-16" : "size-12")} />
            <div className="flex-1 space-y-2 pt-1">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
          <div className="flex items-center justify-between pt-1">
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-7 w-16" />
          </div>
        </div>
      ))}
    </>
  );
}

const FEATURED_GRID = "grid gap-4 @xl:grid-cols-2 @4xl:grid-cols-3";
const GRID = "grid gap-3 @lg:grid-cols-2 @3xl:grid-cols-3 @6xl:grid-cols-4";

export function TemplatesCatalog({
  initialQuery,
  initialTag,
  initialSort,
  target,
  missingProject,
}: {
  initialQuery: string;
  initialTag: string | null;
  initialSort: SortKey;
  target: TargetProject | null;
  missingProject: string | null;
}) {
  const [data, setData] = useState<CatalogResponse | null>(null);
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [tag, setTag] = useState<string | null>(initialTag);
  const [sort, setSort] = useState<SortKey>(initialSort);
  const searchRef = useRef<HTMLInputElement>(null);
  const projectSlug = target?.slug ?? null;

  const load = useCallback(async () => {
    const out = await apiFetch<CatalogResponse>("/api/templates");
    if (out.ok) {
      setData(out.data);
      setLoadError(null);
    } else if (out.status !== 401) {
      setLoadError({ error: out.error, hint: out.hint });
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  // URL state: ?q= (debounced), ?tag=, ?sort= (replace, no history spam).
  useEffect(() => {
    const t = window.setTimeout(() => {
      writeSearchParams((p) => {
        const q = query.trim();
        if (q) p.set("q", q);
        else p.delete("q");
      });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  function chooseTag(next: string | null) {
    setTag(next);
    writeSearchParams((p) => {
      if (next) p.set("tag", next);
      else p.delete("tag");
    });
  }

  function chooseSort(next: SortKey) {
    setSort(next);
    writeSearchParams((p) => {
      if (next !== "popular") p.set("sort", next);
      else p.delete("sort");
    });
  }

  function clearFilters() {
    setQuery("");
    chooseTag(null);
    searchRef.current?.focus();
  }

  async function retry() {
    setRetrying(true);
    await load();
    setRetrying(false);
  }

  const templates = useMemo(() => data?.templates ?? [], [data]);
  const chipTags = useMemo(() => popularTags(templates, CHIP_TAGS), [templates]);
  const allTags = useMemo(() => data?.tags ?? [], [data]);
  const extraTagSelected = !!tag && !chipTags.some((t) => t.toLowerCase() === tag.toLowerCase());

  const filtering = query.trim() !== "" || !!tag;
  const visible = useMemo(
    () => sortTemplates(templates.filter((t) => matchesQuery(t, query) && matchesTag(t, tag)), sort),
    [templates, query, tag, sort],
  );
  // Featured row only on the default view (no search, no tag, popular first). Featured
  // templates are left out of the grid below so every card (and its test id) appears once.
  const showFeatured = !filtering && sort === "popular" && templates.length > FEATURED_COUNT;
  const featured = useMemo(
    () => (showFeatured ? visible.filter((t) => t.stars !== null).slice(0, FEATURED_COUNT) : []),
    [visible, showFeatured],
  );
  const rest = useMemo(() => {
    if (featured.length === 0) return visible;
    const ids = new Set(featured.map((t) => t.id));
    return visible.filter((t) => !ids.has(t.id));
  }, [visible, featured]);

  const offline = data?.source === "snapshot";
  const source = data?.source ?? null;

  let content: ReactNode;
  if (!data) {
    content = loadError ? (
      <EmptyState
        icon={Warning}
        tone="error"
        title="Couldn't load templates"
        description={
          <>
            {loadError.error}
            {loadError.hint ? <span className="mt-1 block">{loadError.hint}</span> : null}
          </>
        }
        action={
          <Button variant="outline" className={cn(CONTROL_H, "gap-1.5")} disabled={retrying} onClick={() => void retry()}>
            {retrying ? <Spinner /> : null}
            Try again
          </Button>
        }
      />
    ) : (
      <div className="space-y-8" aria-busy="true">
        <span className="sr-only" role="status">
          Loading templates
        </span>
        <div className={FEATURED_GRID}>
          <CardSkeletons count={3} featured />
        </div>
        <div className={GRID}>
          <CardSkeletons count={8} />
        </div>
      </div>
    );
  } else if (templates.length === 0) {
    content = (
      <EmptyState
        icon={Sparkles}
        title="No templates available"
        description="The catalog is empty. Check that Home can reach templates.dokploy.com, then try again."
        action={
          <Button variant="outline" className={CONTROL_H} onClick={() => void retry()}>
            Try again
          </Button>
        }
      />
    );
  } else if (visible.length === 0) {
    content = (
      <EmptyState
        icon={Search}
        title={query.trim() ? `No templates match “${query.trim()}”` : "No templates with this tag"}
        description={
          offline
            ? "Try another search or tag. Only the bundled templates are available offline."
            : "Try another search or tag, or deploy your own compose file from Projects."
        }
        action={
          <Button variant="outline" className={CONTROL_H} onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    );
  } else {
    content = (
      <div className="space-y-8">
        {featured.length > 0 ? (
          <section aria-labelledby="templates-featured" className="space-y-3">
            <h2 id="templates-featured" className="text-sm font-medium text-foreground">
              Featured
            </h2>
            <div className={FEATURED_GRID}>
              {featured.map((t) => (
                <TemplateCard key={t.id} template={t} source={source} projectSlug={projectSlug} featured />
              ))}
            </div>
          </section>
        ) : null}
        {rest.length > 0 ? (
          <section aria-labelledby="templates-all" className="space-y-3">
            <h2 id="templates-all" className="flex items-baseline gap-2 text-sm font-medium text-foreground">
              {filtering ? "Results" : featured.length > 0 ? "More templates" : "All templates"}
              <span className="text-xs font-normal tabular-nums text-muted-foreground">
                {filtering ? visible.length : rest.length}
              </span>
            </h2>
            <div className={GRID}>
              {rest.map((t) => (
                <TemplateCard key={t.id} template={t} source={source} projectSlug={projectSlug} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  return (
    <div data-testid="templates-page">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2">
            Templates
            {offline ? <OfflineBadge testId="templates-offline-badge" /> : null}
          </span>
        }
        description="Deploy popular self-hosted apps in a few clicks."
      />

      <PageBody className="@container space-y-5">
        <ProjectBanner target={target} missingSlug={missingProject} cancelHref="/templates" />

        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center">
            <InputGroup className={cn(CONTROL_H, "@lg:max-w-md @lg:flex-1")}>
              <InputGroupAddon>
                <Search size={16} aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchRef}
                data-testid="template-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    setQuery("");
                  }
                }}
                placeholder="Search apps, e.g. photos or Jellyfin"
                aria-label="Search templates"
                autoComplete="off"
                spellCheck={false}
                enterKeyHint="search"
                className="[&::-webkit-search-cancel-button]:hidden"
              />
              {query ? (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => setQuery("")}>
                    <Close size={14} aria-hidden />
                  </InputGroupButton>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            <div className="flex gap-2 @lg:ml-auto">
              {allTags.length > chipTags.length ? (
                <Combobox
                  aria-label="Filter by tag"
                  value={tag}
                  onChange={(v) => chooseTag(v)}
                  clearable
                  options={allTags.map((t) => ({ value: t, label: t }))}
                  placeholder="All tags"
                  searchPlaceholder="Search tags…"
                  emptyText="No tags match."
                  className="flex-1 @lg:w-44 @lg:flex-none [&_button[role=combobox]]:h-9 max-md:[&_button[role=combobox]]:h-11"
                  align="end"
                />
              ) : null}
              <Select value={sort} onValueChange={(v) => chooseSort(v as SortKey)}>
                <SelectTrigger aria-label="Sort templates" className={cn(SELECT_H, "w-full flex-1 @lg:w-44 @lg:flex-none")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  {SORTS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {chipTags.length > 0 ? (
            <div className="-mx-4 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:-mx-6 md:px-6 [&::-webkit-scrollbar]:hidden">
              <ToggleGroup
                type="single"
                aria-label="Tags"
                value={
                  extraTagSelected && tag
                    ? tag
                    : (chipTags.find((t) => t.toLowerCase() === tag?.toLowerCase()) ?? "__all")
                }
                onValueChange={(v) => {
                  // Radix sends "" when the pressed chip is clicked again: back to all.
                  if (!v || v === "__all") chooseTag(null);
                  else chooseTag(v);
                }}
                spacing={1.5}
                className="w-max flex-nowrap"
              >
                <ToggleGroupItem
                  value="__all"
                  data-testid="template-tag-all"
                  className={CHIP}
                >
                  All
                </ToggleGroupItem>
                {chipTags.map((t) => (
                  <ToggleGroupItem key={t} value={t} data-testid={`template-tag-${testIdPart(t)}`} className={CHIP}>
                    {t}
                  </ToggleGroupItem>
                ))}
                {extraTagSelected && tag ? (
                  <ToggleGroupItem value={tag} className={CHIP} data-testid={`template-tag-${testIdPart(tag)}`}>
                    {tag}
                  </ToggleGroupItem>
                ) : null}
              </ToggleGroup>
            </div>
          ) : null}
        </div>

        {data && loadError ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Warning size={16} aria-hidden className="shrink-0 text-status-error" />
            Couldn&rsquo;t refresh the catalog. {loadError.error}
          </p>
        ) : null}

        {content}

        <footer className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-4">
          <CatalogSourceNote />
          {offline ? <OfflineBadge /> : null}
        </footer>
      </PageBody>
    </div>
  );
}
