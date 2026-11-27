# Home

Self-hosted homelab control plane. "There's nothing like Home."

Next.js (App Router) + TypeScript, Tailwind + shadcn/ui + Lucide, SQLite
(better-sqlite3) + Drizzle, dockerode, Vitest, Playwright.

## Getting started

```bash
npm install
npm run dev
```

Open http://localhost:3000 — the first run walks you through onboarding
(admin account, title, accent, logo).

## Commands

- `npm run dev` — dev server
- `npm run build` / `npm start` — production build and server
- `npm test` — Vitest unit tests
- `npm run test:e2e` — Playwright (builds and starts the app in demo mode on
  port 3100 with a fresh `./data-e2e` directory)
- `npm run lint` / `npm run typecheck`
- `npm run db:generate` — generate a Drizzle migration into `./drizzle`
  (migrations are applied automatically on startup)

## Environment

- `HOME_DATA_DIR` (default `./data`) — SQLite database (`home.db`), uploads,
  demo compose files.
- `HOME_DEMO_MODE=true` — in-memory mock Docker client with seeded fixtures.
- `DOCKER_SOCKET` (default `/var/run/docker.sock`; Windows falls back to
  `//./pipe/docker_engine`).
- `HOME_SECURE_COOKIES=true` — force `Secure` on session cookies.

See `AGENTS.md` for the architecture, database schema, design system and
copy/motion rules.
