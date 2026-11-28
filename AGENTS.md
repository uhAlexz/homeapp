# Home — "There's nothing like Home."

Self-hosted homelab control plane. Next.js (App Router) + TypeScript, Tailwind + shadcn/ui + Lucide,
SQLite (better-sqlite3) + Drizzle, dockerode, Vitest, Playwright.

## Commands
- `npm run dev` — dev server
- `npm run build` / `npm start` — production
- `npm test` — Vitest unit/API tests
- `npm run test:e2e` — Playwright (builds + starts app in demo mode on port 3100 with a fresh data dir)
- `npm run lint`, `npm run typecheck`
- `npm run db:generate` — drizzle-kit migration generation (migrations in `./drizzle`, applied automatically on startup)

## Environment
- `HOME_DATA_DIR` (default `./data`) — holds `home.db`, `uploads/`, demo compose files.
- `HOME_DEMO_MODE=true` — use the in-memory mock Docker client with seeded fixtures (no socket needed).
- `DOCKER_SOCKET` (default `/var/run/docker.sock`; on Windows fall back to `//./pipe/docker_engine`).
- `HOME_SECURE_COOKIES=true` — force `Secure` on cookies (otherwise inferred from `x-forwarded-proto`/https).
- `HOME_SECRET_KEY` — base64 of 32 bytes for secrets at rest; otherwise `HOME_DATA_DIR/secret.key` is generated (back it up).
- `HOME_HOST_DATA_DIR` — host path backing `HOME_DATA_DIR` when Home runs in a container (helpers bind-mount
  host paths; defaults to `HOME_DATA_DIR`). `HOME_BACKUP_VOLUME`/`HOME_BACKUP_DIR`/`HOME_BACKUP_IMAGE` — backup target
  (named volume or absolute host path), archive dir, helper image.
- `HOME_SCHEDULER=off` — don't start the in-process scheduler. `HOME_TEMPLATES_OFFLINE=true` — bundled template snapshot only.
- Foundation v3 modules: `src/lib/{secrets,errors,scheduler,startup}.ts`, `compose/` (parse, runner, cli, mock, errors),
  `deploy/engine.ts`, `stacks/service.ts`, `templates/` (catalog, variables, snapshot — refresh with
  `node scripts/fetch-template-snapshot.mjs`), `integrations/` (verify, service), `api/http.ts` (route helpers),
  `src/instrumentation.ts` (boot: recover deployments, start scheduler), `GET /api/health` (no auth).
- Admin CLI: `cli/home.mjs` (plain Node ESM + better-sqlite3, works directly on `HOME_DATA_DIR` — no app needed).
  `home status|reset-password|logout|passkeys clear|mcp-token|reset|version`. Shipped in the image at `/app/cli/`;
  install.sh writes a host `home` wrapper that docker-execs in; `package.json` `bin` exposes it for npm installs.
  Scrypt params must stay in sync with `src/lib/auth/password.ts`.

## Architecture
```
src/app/(auth)/onboarding, /login        public routes
src/app/(desktop)/ page (Umbrel home at `/`; layout = requireUser + <Wallpaper>, no sidebar)
src/app/(app)/  projects, debloat, settings, modules/[slug] (coming soon) — management shell
src/app/api/... route handlers (all require session except auth/onboarding; mutating routes check same-origin)
src/app/manifest.ts, src/app/icons/[size]/route.tsx (PWA, dynamic from instance settings)
public/sw.js            hand-written service worker
src/lib/db/             schema.ts, client.ts (singleton + auto-migrate), queries
src/lib/auth/           password.ts (node:crypto scrypt), session.ts, guards (requireUser)
src/lib/docker/         types.ts (DockerClient interface), real.ts (dockerode), mock.ts (stateful demo), index.ts (factory)
src/lib/projects/       grouping.ts (pure), env-file.ts (.env parse/serialize preserving comments)
src/lib/debloat/        plan.ts (pure dry-run calc), execute.ts
src/lib/adapters/       future module interfaces + registry (Cloudflare, Tailscale, GitProvider, Importer, Minecraft, McpToolRegistry)
src/lib/wallpapers.ts   WALLPAPER_PRESETS, parseWallpaper (legacy dusk/porch/fog/plain mapped)
src/lib/app-icons.ts    resolveImageIcon / resolveGroupIcon / appIconUrl; slugs in app-icons.generated.ts
src/components/         icons.tsx (semantic reicon map + LOGO_ICONS), app-icon, status-dot, wallpaper, command-menu (⌘K),
                        dock/ (glass dock; geometry in --dock-height/--dock-offset), home/ (Umbrel desktop),
                        shell/ (sidebar, topbar, breadcrumbs), projects/ (list), project/ (project page, tabs/,
                        compose-editor, new-project-wizard), templates/, integrations/, tour/, debloat/, settings/, auth/,
                        liquid-glass/ (vendored MIT, don't edit), ui/ (shadcn)
src/lib/nav.ts          HOME_NAV / SETTINGS_NAV / MODULE_NAV, breadcrumbs, isActive
public/app-icons/       vendored logos; regenerate with `node scripts/fetch-app-icons.mjs`
```
- Next middleware/proxy only checks cookie presence (edge can't hit SQLite); real validation happens in server layouts and route handlers via `requireUser()`.
- Sessions: 32-byte random token in `home_session` cookie (httpOnly, sameSite=lax, 30 days); DB stores sha256(token).
- Passwords: `scrypt$N$r$p$saltB64$hashB64`, verify with `timingSafeEqual`.

### Schema (Drizzle, SQLite)
- `users(id text pk, username unique, password_hash, created_at)`
- `sessions(id text pk = sha256(token), user_id fk→users cascade, expires_at, created_at)`
- `instance_settings(id=1 singleton, title='Home', slogan="There's nothing like Home.", accent='#FAFAFA', logo_type 'preset'|'upload', logo_preset='house', logo_file, login_background='preset:graphite' ('preset:<id>'|'file:<name>'), login_message, onboarded_at, updated_at)`
- `projects(id, name, slug unique, kind 'compose'|'folder', compose_path, compose_project (matches com.docker.compose.project label), description, icon, created_at, updated_at)`
- `project_containers(project_id fk cascade, container_name, pk(project_id, container_name))` — manual folder assignment by container *name* (ids change on recreate)
- `audit_log(id, at, user_id, action, target, details json, bytes_reclaimed)`

### Grouping precedence (src/lib/projects/grouping.ts)
manual folder assignment > registered stack (workload-key match) > auto group per unregistered key > "Ungrouped".
Workload key = `workloadKey(c)` (docker/types.ts) = `com.docker.compose.project` label, else `com.docker.swarm.service.name` —
Swarm-mode hosts (e.g. Dokploy Swarm) deploy task containers with no compose labels; the service name is stable
across replicas/redeploys (task names aren't). A stack's `compose_project` matches either, so adopting a swarm
service needs no schema change. Every container→stack lookup must go through `workloadKey`, never `c.composeProject` alone.
Aggregate status: all running → `running`; none running → `stopped`; mixed → `partial`; any restarting/unhealthy/dead → `degraded`.

### Debloat rules (src/lib/debloat/plan.ts)
- dangling images: no repo tags (`<none>:<none>`); reclaim = Size - SharedSize (when SharedSize ≥ 0)
- unused images: tagged, referenced by no container in any state
- orphaned volumes: RefCount 0 / referenced by no container; reclaim = UsageData.Size (≥0)
- exited containers: state exited/created/dead; reclaim = SizeRw
- build cache: entries with InUse=false; reclaim = Size
- Cleanup re-scans server-side and only deletes the intersection of requested ids with the fresh plan; requires `confirm: true`; writes one audit_log row with totals + per-item failures.
- Image removal always uses `force: true` — cleanup only ever targets images the fresh plan proved unreferenced, and multi-tagged images otherwise fail with "referenced in multiple repositories".

## Design system v2 ("Umbrel home, Dokploy rooms")
Black and white, shadcn-native. Two shells, one system:
- **Home (`/`)** is an Umbrel-style desktop: full-bleed generated monochrome wallpaper, centered logo + greeting
  ("Good evening, alex."), a row of glass widgets, a grid of large app icons, a "Search ⌘K" pill and a glass dock.
- **Management pages** (`/projects`, `/debloat`, `/settings/*`, `/modules/*`) use a Dokploy-style shadcn `Sidebar`
  (variant `inset`): sidebar groups + account footer, top bar with `SidebarTrigger` + `Breadcrumb`, content inside the
  rounded inset panel. Page header = title + description left, actions right, then a hairline divider.
- On mobile (<768px) the glass dock is the primary nav on every page (Home, Projects, Debloat, Settings);
  management pages also keep the top bar (sidebar opens as a sheet). Safe-area insets, ≥44px targets.

### Tokens (dark only; `<html class="dark">`)
Vercel/Dokploy neutral oklch scale, no hue anywhere in chrome:
- background `#000` · card/popover/sidebar `#0a0a0a` · muted/secondary `#171717` · accent (hover) `#262626`
- border `oklch(1 0 0 / 10%)` · input `oklch(1 0 0 / 15%)` · ring `#737373`
- foreground `#fafafa` · muted-foreground `#a1a1a1` · primary = white button with `#0a0a0a` text · secondary = outline
- Status (the only colour in the UI): running `#22c55e`, partial/warning `#f59e0b`, degraded/error `#ef4444`, stopped `#525252`.
  Shown as a Dokploy dot (`size-2.5 rounded-full` + `ring-4 ring-card`, pinned to a card corner) or Umbrel icon dimming.
- Instance "accent" setting (default `#FAFAFA`) only tints the logo tile and PWA icon. Never chrome, never buttons.
- Radius `0.625rem` base (shadcn default); inset panel `rounded-xl`; app icons `rounded-[22%]` squircles; dock `rounded-[28px]`.
- Glass (home + dock + login only): `bg-white/[0.06] backdrop-blur-2xl border border-white/10` with an inset top highlight;
  liquid-glass `GlassCard` for widgets/dock, `GlassSlideToConfirm` for destructive confirms.

### Type & icons
- Geist Variable (everything) + Geist Mono (logs, ids, ports, paths). Self-hosted @fontsource. `tabular-nums` for metrics.
  Page titles `text-xl font-semibold tracking-tight`; home greeting `text-4xl md:text-5xl font-semibold tracking-tight`.
- Icons: **reicon-react** via the semantic map in `src/components/icons.tsx` (Outline default, Filled for active nav/dock).
  Dock tiles: inactive = `bg-white/[0.08]` + inset `ring-white/10` with an Outline glyph; active = solid white tile with a
  black Filled glyph (no dot). Keyboard hints (⌘K / Ctrl K) are hidden on touch via `pointer-coarse:hidden`.
  Don't import reicon or lucide directly in feature code; lucide stays only inside shadcn `ui/` primitives.
- App icons: real logos vendored in `public/app-icons/*.svg` (from homarr-labs/dashboard-icons, Apache-2.0), resolved
  from container images by `src/lib/app-icons.ts`; fallback is a monogram squircle. Colourful logos on a black UI is
  intentional (Umbrel); everything else stays monochrome.

### Wallpapers
Generated, no image assets: presets in `src/lib/wallpapers.ts` (CSS gradients + inline SVG feTurbulence grain), rendered by
`<Wallpaper>`. Same wallpaper on Home and login. Uploads (png/jpeg/webp ≤8 MB) still allowed. Stored in `login_background`.

### Copy
Sentence case, plain verbs ("Start", "Clean up 1.2 GB"), no ALL-CAPS eyebrows, no "→" in buttons, no middle-dot
meta strings, no decorative gradients in chrome. Empty states say what to do next.

### Motion
- Productivity restraint: 150–200ms `cubic-bezier(0.2, 0, 0, 1)`; sheets 300ms `cubic-bezier(0.32, 0.72, 0, 1)`;
  buttons `active:scale-[0.97]`. No pulsing indicators, no stagger on lists, no mount animations on text.
- Deliberate Umbrel exceptions on Home only: dock magnification (pointer-driven, `motion`), app icon hover ring + scale.
- Everything disabled under `prefers-reduced-motion`.

### Structure borrowed from references
- Dokploy: sidebar groups (Home / Modules / Settings), breadcrumb top bar, framed inset panel, minimal service cards
  (name + type icon + meta line + corner status dot), white primary + outline secondary buttons, settings as separate
  sub-pages built from shadcn `Card`s (title, description, form, footer with save).
- Umbrel: desktop greeting + widgets + app grid + dock; right-click app icon → Start / Stop / Restart / Details / Logs;
  stopped apps dimmed with a pause glyph; login = big logo + greeting over the wallpaper.

## Platform v3 (design — source of truth for upcoming work)

### Roadmap (build in this order)
1. **Foundation v3**: schema (stacks, deployments, integrations, domains, schedules, backups), secrets, compose runner,
   deployment engine, grouping over stacks, API skeleton.
2. **In parallel**: (a) UI primitives — global custom context menu, Calendar/DatePicker/TimePicker/CronInput, Combobox,
   no native `<select>`; (b) Project page v3 + create project/stack; (c) Templates; (d) Integrations hub + Onboarding v2 + tour.
3. Git deploys; Domains (Cloudflare Tunnel, Tailscale Serve, host port); Backups; Schedules.
4. Importers (Dokploy/Umbrel) + MCP server; Minecraft.

### Model
- **Project** (`projects`) = what the user thinks of as an app or a cluster. It contains one or more **stacks**
  (compose projects) and optionally manually assigned containers (the old "folder" behaviour, `project_containers`).
  A "cluster" is simply a project with several stacks. `projects.kind`/`compose_project`/`compose_path` are legacy:
  migration 000N creates one stack per old compose project and keeps the columns nullable/unused.
- **Stack** (`stacks`): `id, project_id fk cascade, name, slug (unique per project), compose_project (unique, = docker
  label com.docker.compose.project), source 'local'|'inline'|'template'|'git', compose_path, managed bool,
  template_id, git json (provider integration id, repo, branch, compose_file, auto_deploy, poll_interval_min,
  webhook_secret_enc, last_commit_sha), created_at, updated_at`.
  - `managed = true` (inline/template/git): files live in `HOME_DATA_DIR/projects/<project-slug>/<stack-slug>/`
    (`compose.yaml`, `.env`, git checkout in `src/`). Home writes them and runs compose.
  - `local`: user's existing compose file path; Home can still run up/down/pull on it.
- **Grouping**: a project's containers = containers whose compose label matches any of its stacks + manual
  assignments. Unregistered compose labels still become auto groups ("Detected", one-click "Save as project").
  `ProjectGroup` gains `stacks: StackSummary[]` and `slug`.

### Tables (in addition to v1)
- `deployments(id, stack_id fk cascade, status queued|running|success|failed|cancelled, trigger manual|create|template|
  git_push|git_poll|schedule|rollback, commit_sha, commit_message, summary, started_at, finished_at, error, log_path)`
- `integrations(id, kind github|gitea|gitlab|gitbucket|cloudflare|tailscale, name, base_url, secret_enc, account json
  (login/email/account id/tailnet), scopes json, status ok|error, last_checked_at, last_error, created_at, updated_at)`
- `domains(id, stack_id fk cascade, service, container_port, hostname, provider cloudflare|tailscale|port,
  host_port, path, integration_id, status pending|active|error, last_error, created_at, updated_at)`
- `schedules(id, project_id fk cascade null, stack_id null, kind backup|restart|redeploy|pull|command|cleanup, name,
  cron, timezone, enabled, config json, next_run_at, last_run_at, last_status, created_at)` + `schedule_runs(id,
  schedule_id, status, started_at, finished_at, output, error)`
- `backups(id, stack_id fk cascade, volumes json, status, bytes, path, started_at, finished_at, error, trigger
  manual|schedule)` (local target `HOME_DATA_DIR/backups/<project>/<stack>/<ts>.tar.gz`; remote targets later)

### Engines (server, `src/lib/…`)
- `secrets.ts`: AES-256-GCM, key from `HOME_SECRET_KEY` (base64 32B) or generated `HOME_DATA_DIR/secret.key` (0600).
  Secrets never leave the server (APIs return `hint: "…abcd"`), never logged or audited.
- `compose/runner.ts`: `ComposeRunner { config, up, down, pull, restart }` streaming log lines; `CliComposeRunner`
  spawns `docker compose -p <compose_project> -f <file> …` (args array, no shell, timeout, AbortSignal);
  `MockComposeRunner` (demo) parses the compose file with `yaml` and creates/updates/removes containers in the mock
  Docker client with correct labels, emitting realistic pull/create/start log lines.
- `deploy/engine.ts`: globalThis queue; one job per stack, max 2 concurrent; steps logged with timestamps to
  `HOME_DATA_DIR/deployments/<id>.log`; on boot, leftover queued/running → failed ("Home restarted during this
  deployment"). Used by create-stack, templates, git, schedules, rollback.
- `scheduler.ts`: croner-based tick in-process (started from instrumentation.ts), persists next_run_at.
- `templates/catalog.ts`: catalog = Dokploy templates index (`https://templates.dokploy.com/meta.json`, MIT; blueprint
  files from `https://raw.githubusercontent.com/Dokploy/templates/main/blueprints/<id>/{docker-compose.yml,
  template.toml}`) enriched with selfh.st directory data (`https://cdn.jsdelivr.net/gh/selfhst/cdn@main/directory/
  software.json` — positional arrays: [0]=id, [1]=name, [2]=slug, [3]=website, [4]=repo, [5]=description,
  [13]=stars, [15]=last activity, [17]=tag ids; tags from `tags.json`) for descriptions, stars, tags and icons
  (`https://cdn.jsdelivr.net/gh/selfhst/icons/svg/<slug>.svg`). Cached in `HOME_DATA_DIR/cache/` for 24h; a small
  bundled snapshot (`src/lib/templates/snapshot/`) is used offline and in demo/tests. Template variables per Dokploy
  `template.toml`: `${domain}`, `${password[:n]}`, `${base64[:n]}`, `${hash[:n]}`, `${uuid}`, `${randomPort}`,
  `${email}`, `${username}`, `${timestamp}`, `${jwt:…}`; parsed with smol-toml.
- Integrations: verification calls per provider (GitHub `GET /user`, Gitea `GET /api/v1/user`, GitLab `GET /api/v4/user`,
  Cloudflare `GET /client/v4/user/tokens/verify` + accounts, Tailscale local API via `/var/run/tailscale/tailscaled.sock`
  `GET /localapi/v0/status` or API key `GET /api/v2/tailnet/-/devices`). "Connect" opens the provider's token page
  pre-filled with the exact scopes (GitHub `https://github.com/settings/tokens/new?scopes=repo,admin:repo_hook,read:user&description=Home`,
  GitLab `<base>/-/user_settings/personal_access_tokens?name=Home&scopes=api,read_user`, Gitea `<base>/user/settings/applications`,
  Cloudflare `https://dash.cloudflare.com/profile/api-tokens` with the required permission list shown,
  Tailscale `https://login.tailscale.com/admin/settings/keys`), then a paste field that verifies live and shows the account.
  Tailscale local socket is auto-detected (zero input).

### Project page v3 (`/projects/[slug]`, full page — the sheet is retired; `?open=` redirects here)
Header: icon, name, status, stack count, actions (Start/Stop/Restart/Redeploy, More). Tabs (each a sub-route
`/projects/[slug]/<tab>` so URLs deep-link): **Overview**, **Containers** (stacks + containers; add stack: from template /
compose editor / Git / existing file), **Domains**, **Environment**, **Storage** (volumes + bind mounts, sizes, browse
later), **Deployments**, **Backups**, **Schedules**, **Logs**, **Advanced** (compose editor with validation, restart
policy, resource limits, labels, networks; danger zone). "New project" flow: name/icon → first stack (template, compose
editor, Git, existing file) → deploy with live log.

### Phase 2 as built (where reality differs from / refines the design above)
- Routes: `/projects/new` (3-step wizard), `/projects/[slug]/<tab>` (layout loads `ProjectDetail` once; `ProjectProvider`
  polls every 5s; tabs read `useProject()`), `/templates` (`?q= ?tag= ?sort= ?project=<slug>` = add as a stack to that
  project), `/templates/[id]`, `/templates/[id]/deploy` (4 steps: basics, access, configuration, review),
  `/settings/integrations` (`?connect=<kind>` opens that provider's dialog), `/onboarding/continue`.
  Deploy flows land on `/projects/<slug>/deployments?deployment=<id>`; the Home checklist links to `/projects/<slug>/schedules`.
- Projects list: registered projects' "Details" / card click / right-click "Open details" navigate to the project page;
  only Detected (`auto:`) groups and Ungrouped still use the sheet (`?open=`); `?open=<projectId>` redirects.
- Onboarding v2 (6 steps): Welcome → Account (Continue creates the admin + session immediately and `replaceState`s to
  `/onboarding/continue`) → Make it yours → Docker check → Connect services (optional) → Quick tour → "Finish setup".
  Progress lives in `sessionStorage["home.onboarding.v2"]`; `/onboarding/continue` without it redirects Home. The proxy
  treats `/onboarding/continue` (and `/templates`) as app routes, so only `/login` and `/onboarding` bounce signed-in users.
- Home "Get started" card (`src/components/tour/`): checklist detected from data (Home-deployed stack, integration,
  schedule, cleanup), dismiss/tour state in `localStorage["home.gettingStarted.v1"]`, hidden when all done;
  "Take the tour" runs the spotlight over `data-tour`/testid targets.
- Unsaved forms on project tabs (Environment, Advanced) use `useLeaveGuard` (`src/components/project/leave-guard.tsx`):
  in-app link clicks ask "Discard unsaved changes?"; full unloads use `useBeforeUnload`.
- Deployment logs: compose writes progress to stderr, so only stderr lines that read like errors are tinted red.
- Demo mode: any provider token starting with `demo_` verifies (Git providers as account `demo`); anything else is
  rejected (401 `bad_token` + hint); the Tailscale socket reports `demo.ts.net`; the template catalog is the bundled snapshot ("Offline catalog"); compose actions go through
  `MockComposeRunner` (realistic pull/create/start lines, ~2s per deploy).
- Test ids: kebab-case `<area>-<thing>[-<id>]`, e.g. `project-tab-<id>`, `project-env-row-<KEY>`, `stack-card-<slug>`,
  `schedule-row-<id>`, `template-card-<id>`, `wizard-step-<n>`, `wizard-port-<service>-<port>`, `integration-connect-<kind>`,
  `onboarding-step-<n>` (1-based), `tour-spotlight`/`tour-next`. Minecraft module: `mc-card-<name>`,
  `mc-action-<start|stop|restart>-<name>`, `mc-tab-<console|files|mods|backups|settings>`, `mc-console{,-log,-input,-send}`,
  `mc-file-<name>` (+ `mc-file-mkdir/-upload/-save/-delete-confirm/-editor/-content`), `mc-mod-search`,
  `mc-mod-<slug>`/`mc-mod-install-<slug>`/`mc-mod-file-<name>`, `mc-import-pack` (+ `mc-pack-dialog/-pick/-import`),
  `mc-backup-now`, `mc-rename(-save)`, `mc-delete-server/-dialog/-confirm(-input)`. E2E screenshots go to `artifacts/screenshots/v3/`.

### UX primitives
- Native context menu never shows inside the app: a global `ContextMenuProvider` intercepts `contextmenu`, shows a
  shadcn-styled menu with contextual items registered by the element under the pointer (`data-context` + registry), text
  fields get Cut/Copy/Paste/Select all, everything else gets Back/Forward/Reload/Copy link/Search ⌘K. Shift+right-click
  falls through to the native menu (escape hatch for power users/devtools).
- No native `<select>`, date or time inputs: shadcn Select/Combobox, `Calendar` (react-day-picker), `DatePicker`,
  `TimePicker`, `CronInput` (presets + human-readable preview via croner next runs).
- Errors: every failure says what happened, why (when known), and the next step; server errors carry `code` + `hint`
  where possible (`{ error, code, hint, field? }`), and the UI shows hint text below the message.

### Phase 3 as built (git deploys, domains, backups — all shipped + verified)

**Git deploys**
- `src/lib/git/`: `providers/` (github, gitea, gitlab, gitbucket, demo + `getGitProvider` factory), `checkout.ts`
  (isomorphic-git shallow clone into `<stackDir>/src`, preserves `.env` across checkouts, demo materialises fixtures),
  `steps.ts` (`gitSteps` = Fetch-from-Git + validate/pull/up; engine `defaultSteps` uses it for git deploy/redeploy),
  `webhook.ts` (signature verify per kind, branch filter, 30s dedupe window, enqueue `git_push`), `poller.ts`
  (`poll_interval_min` → `git_poll` deploys, `lastCheckedAt` persisted, started from `startHome()`), `service.ts`
  (view/update/rotate-secret/check-for-updates), `fixtures.ts` (demo repos).
- APIs: `GET/PATCH /api/stacks/[id]/git`, `POST …/git/rotate-secret` + `…/git/check`, `POST /api/webhooks/git/[stackId]`
  (public, secret-verified), browse APIs `/api/git/[integrationId]/{repos,branches,tree,file}`.
- `createStack` git variant validates repo/branch/composeFile via provider (field errors), clones on first deploy;
  auto-registers webhook when `HOME_PUBLIC_URL` is set.
- UI: `src/components/project/git/` — `GitSourceForm` (shared by add-stack dialog + new-project wizard),
  `StackSourceCard` (webhook URL/secret hint/rotate, autoDeploy + poll toggles, check-for-updates).
- Watch out: `DeployContext` has no `db` — engine passes it via `defaultSteps(..., { db })` → `gitSteps(stack, {db})`.
  Tailscale funnel is per host:port (`AllowFunnel`), not per path — views/checks report the live entry value.
- Deploy enqueue with only `{db}` resolves runner via `getComposeRunner()` — tests need `setComposeRunnerForTests`.
- A `demo_*` token in a real `integrations` row routes `getGitProvider` to `DemoGitProvider` — seed one to test the
  full resolution path (as `tests/unit/git-deploys.test.ts` does).

**Domains**
- `src/lib/domains/service.ts` + `src/lib/cloudflare/` + `src/lib/tailscale/` (+ demo clients). Providers:
  `port` (publish host port via redeploy), `tailscale` (local socket serve config), `cloudflare` (named tunnel + DNS
  CNAME + ingress rules). APIs: `GET/POST /api/projects/[id]/domains`, `PATCH/DELETE /api/domains/[id]`, `POST …/check`.
- UI: domains tab (provider status cards, add-domain dialog, services + host ports tables).

**Backups**
- `src/lib/backups/`: `tar.ts` (pure ustar/gzip), `engine.ts` (demo: real tar.gz locally; real: alpine helper via
  `runEphemeral`; restore replace|merge; `recoverInterruptedBackups` from `startHome()`), `service.ts` (create/list/
  get/delete/download/restore APIs), `config.ts` (`HOME_BACKUP_DIR`, `HOME_BACKUP_VOLUME`, `HOME_BACKUP_IMAGE`).
- Schedule kinds `backup`/`command`/`cleanup` now in `SUPPORTED_SCHEDULE_KINDS` + scheduler dispatch + dialog config UI.
- Archives include `.env` — treat as secret-bearing.
- Dynamic-path fs access needs `/*turbopackIgnore: true*/` comments (see backups/engine, db/client) or build warns.

**eslint**: `^_`-prefixed params are allowed-unused (config override) for interface-conformance signatures.

### Phase 4 design (importers, MCP, Minecraft)

**Importers** (`src/lib/importers/`): Dokploy via HTTP API (base URL + API key → scan compose services,
fetch compose file + env → `DiscoveredApp`s); Umbrel via app-data dir scan (`<dataPath>/<app>/docker-compose.yml`
+ env). `apply` creates a project + stack per selected app — Dokploy as `inline` (fetched content), Umbrel as
`local` (existing path). UI at `/modules/importers`: source picker → connect form → scanned app checklist → apply →
summary. Demo mode: fixture plans, no network.

**MCP server**: JSON-RPC over `POST /api/mcp` using `@modelcontextprotocol/sdk`. initialize / tools/list /
tools/call over the in-memory `McpToolRegistry`. Auth: session cookie OR `Authorization: Bearer $HOME_MCP_TOKEN`.
Tools registered server-side wrap existing services (list_projects, get_project, deploy_stack, cancel_deployment,
debloat_scan, debloat_cleanup [confirm], list_backups, create_backup [confirm], list_domains). Destructive tools
carry `requiresConfirmation`; `ctx.confirmed` comes from a `confirm: true` arg.

**Minecraft** (`src/lib/minecraft/`): a server = an inline stack in the auto-created "Minecraft" project using
`itzg/minecraft-server` (env EULA/TYPE/VERSION/MEMORY/RCON). `execInContainer` runs `rcon-cli` for console commands
and `list` for players; world backup reuses the backup engine. Module page `/modules/minecraft`: server cards
(status, players, version), create dialog, start/stop/restart (stack actions), console input, backup button.
Demo mode: fixture servers, mock rcon responses.

### Phase 4 design (importers, MCP, Minecraft)

**Importers** (`src/lib/importers/`): Dokploy via HTTP API (`baseUrl` + API key → `project.all` → per-project
services → fetch compose + env → `DiscoveredApp[]`); Umbrel via app-data dir scan (`<dataPath>/<app>/` with
`docker-compose.yml` + optional `exports.sh` env). `apply` creates one project + stack per selected app — Dokploy
`inline` (fetched content), Umbrel `local` (existing path). UI `/modules/importers`: source picker → connect form
→ scanned app checklist → apply → per-app summary. Demo mode: fixture plans, no network / no real fs outside dataDir.

**MCP server**: `POST /api/mcp` JSON-RPC (initialize, tools/list, tools/call) over the in-memory
`McpToolRegistry` (`src/lib/adapters/mcp.ts`). Auth: session cookie OR `Authorization: Bearer $HOME_MCP_TOKEN`.
Tools registered in `src/lib/mcp/tools.ts` wrap existing services: list_projects, get_project, deploy_stack,
cancel_deployment, debloat_scan, debloat_cleanup, list_backups, create_backup, list_domains. Destructive tools set
`requiresConfirmation`; `ctx.confirmed` from `{confirm: true}` input field. `/modules/mcp-tools` page lists tools.

**Minecraft** (`src/lib/minecraft/`): a server = an inline stack in the auto-created "Minecraft" project using
`itzg/minecraft-server` (env: EULA=TRUE, TYPE, VERSION, MEMORY, ENABLE_RCON). `execInContainer` runs `rcon-cli`
for console + `list` for players. The compose bind-mounts `./data:/data` so server files live in the managed stack
dir (`managedStackDir(project,stack)/data`) — mods, pack imports and the Files tab all write there.
Module page `/modules/minecraft`: server cards (status, players, version, port), create dialog
(name/edition/type/version/memory); each card links to `/modules/minecraft/<id>` — a per-server page with
Console (rcon + ↑/↓ history in sessionStorage), Files (browser + ≤256 KB editor over the shared Files API,
feature-detected empty state when the API isn't in the build), Mods (Modrinth search scoped to plugins for
Paper/Purpur, mods for Fabric/Forge; one-click install of the newest compatible version; `.mrpack`/Prism pack
import via `src/lib/minecraft/{modrinth,mrpack}.ts` — client-only files skip per `env` markers), Backups
(shared engine on the managed dir) and Settings (rename, delete). Demo mode: fixture servers, mock rcon output,
fixture Modrinth results (`modrinth` deps are injectable: `{ fetch, demo, timeoutMs }`).

### Phase 5 design (polish)

**Files API** (shared contract — Files owns it, Minecraft reuses it):
`GET /api/files/list?stack=<id>&path=<rel>` → `{entries:[{name,type:'file'|'dir',bytes,mtime}]}` ·
`GET /api/files/read?stack=<id>&path=<rel>` → `{content}` text ≤256 KB ·
`PUT /api/files/write` `{stack,path,content}` · `POST /api/files/mkdir` `{stack,path,name}` ·
`DELETE /api/files` `{stack,path}` · `POST /api/files/upload?stack=&dir=` multipart.
Sources: `managed` stacks → fs under `managedStackDir` (path must resolve inside, `path.resolve` + prefix check);
volumes/containers → ephemeral alpine container (list via `ls`, read via `cat`, write via `tee` — same helper as backups).

**Notifications**: `notification_events` rows feed the topbar bell + `/settings/notifications` feed; dispatch to
`notification_channels` (discord embed, generic webhook POST, ntfy publish). `notify(db,kind,title,{body,target,href})`
in `src/lib/notifications/` — engines call it on deploy finish, backup finish, schedule failure, domain check error,
update-available detection.

**Passkeys**: `@simplewebauthn/server`+`browser`; `webauthn_credentials` table; registration in
Settings→Account, assertion on login ("Sign in with a passkey"), quick sign-in tile (username prefilled,
password field only). rpID = request host, origin = request origin (works on any hostname).

**App grid**: `instance_settings.gridPrefs` json `{order, tint, iconSize, widgets}` — icon drag reorder,
mono/color tint toggle, open-app-vs-details click behavior setting.

### Shipping Home itself
`Dockerfile` (node:22-bookworm-slim + docker CLI + compose plugin, standalone output, `HOME_DATA_DIR=/data`, healthcheck)
and an example `compose.yaml` mounting `/var/run/docker.sock` and `./data:/data`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
