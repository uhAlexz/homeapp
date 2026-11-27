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
                        shell/ (sidebar, topbar), projects/, debloat/, settings/, auth/,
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
manual folder assignment > registered compose project (label match) > auto group per unregistered compose label > "Ungrouped".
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
`<Wallpaper>`. Same wallpaper on Home and login. Uploads (png/jpeg/webp ≤1 MB) still allowed. Stored in `login_background`.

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
