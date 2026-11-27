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
src/app/(app)/  page (dashboard), projects, debloat, settings, modules/[slug] (coming soon)
src/app/api/... route handlers (all require session except auth/onboarding; mutating routes check same-origin)
src/app/manifest.ts, src/app/icons/[size]/route.tsx (PWA, dynamic from instance settings)
public/sw.js            hand-written service worker
src/lib/db/             schema.ts, client.ts (singleton + auto-migrate), queries
src/lib/auth/           password.ts (node:crypto scrypt), session.ts, guards (requireUser)
src/lib/docker/         types.ts (DockerClient interface), real.ts (dockerode), mock.ts (stateful demo), index.ts (factory)
src/lib/projects/       grouping.ts (pure), env-file.ts (.env parse/serialize preserving comments)
src/lib/debloat/        plan.ts (pure dry-run calc), execute.ts
src/lib/adapters/       future module interfaces + registry (Cloudflare, Tailscale, GitProvider, Importer, Minecraft, McpToolRegistry)
src/components/         shell (sidebar, bottom nav), status-window, ui/ (shadcn)
```
- Next middleware/proxy only checks cookie presence (edge can't hit SQLite); real validation happens in server layouts and route handlers via `requireUser()`.
- Sessions: 32-byte random token in `home_session` cookie (httpOnly, sameSite=lax, 30 days); DB stores sha256(token).
- Passwords: `scrypt$N$r$p$saltB64$hashB64`, verify with `timingSafeEqual`.

### Schema (Drizzle, SQLite)
- `users(id text pk, username unique, password_hash, created_at)`
- `sessions(id text pk = sha256(token), user_id fk→users cascade, expires_at, created_at)`
- `instance_settings(id=1 singleton, title='Home', slogan="There's nothing like Home.", accent='#F2B544', logo_type 'preset'|'upload', logo_preset='house', logo_file, login_background, login_message, onboarded_at, updated_at)`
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

## Design system ("Night house")
Signature: the **StatusWindow** — a small rounded-square "lit window" glyph. Running = filled with accent + soft glow,
partial = half-lit, stopped = dim outline, degraded = error color. Used everywhere status is shown. Spend boldness here
and on the dashboard title; keep everything else quiet.
- Colors: bg Dusk `#0F1521`, surface Wall `#161E2D`, glass `rgba(30,40,58,0.72)` + backdrop-blur + 1px `rgba(148,163,190,0.12)` border,
  line `#263044`, text Chalk `#E6EBF3`, muted Fog `#8A95AB`, accent (user-set, default Porch light `#F2B544`),
  running `#5BD69A`, partial `#7AA7FF`, error `#F07167`.
  Accent presets: Porch `#F2B544`, Lagoon `#4FC3D9`, Fern `#6DD39A`, Iris `#9C8CFF`, Coral `#FF8A7A`, Slate `#A7B4C8`.
- Type: Bricolage Grotesque Variable (display: instance title, page h1, big numbers) + IBM Plex Sans (UI/body),
  IBM Plex Mono only in the log viewer. Self-hosted via @fontsource (no network fonts). `tabular-nums` for metrics.
- Radii hierarchy: shell panels 16px, cards 12px, controls 8px, pills full. No identical soft grey shadows; use borders.
- Copy: sentence case, plain verbs ("Start", "Clean up 1.2 GB"), no ALL-CAPS eyebrows, no "→" on buttons,
  no middle-dot meta strings, no decorative gradients. Empty states tell the user what to do next.
- Layout: desktop left sidebar 240px (logo+title, Home/Projects/Debloat/Settings, "Coming soon" group dimmed, user menu);
  mobile (<768px) top bar + bottom nav (Home, Projects, Debloat, Settings, More sheet) with safe-area insets, ≥44px targets.
  Content left-aligned, max-width ~1200px. Respect `prefers-reduced-motion`; visible focus rings in accent.

### Structure borrowed from references
- Dokploy: project detail = slide-over/sheet with tabs **Containers / Logs / Environment**; actions (Start/Stop/Restart) in the header.
- Umbrel: Home dashboard is an app-grid of project tiles; login screen uses the customizable background ("wallpaper"); destructive actions go through a confirmation dialog.
- shadcn/ui blocks for settings (sectioned cards with left label column on desktop) and login (centered card over wallpaper).

### Motion (productivity tool: restraint first)
- No motion on mount for text/nav, no staggered lists, no hover-scale, no pulsing/breathing indicators (StatusWindow glow is static).
- UI transitions 150–200ms with `cubic-bezier(0.2, 0, 0, 1)`; sheets/drawers 300ms `cubic-bezier(0.32, 0.72, 0, 1)`; buttons `active:scale-[0.97]`.
- Dropdowns/popovers originate from their trigger; exits subtler than enters. Everything disabled under `prefers-reduced-motion`.
