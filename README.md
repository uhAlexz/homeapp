# Home

**Self-hosted homelab control plane. "There's nothing like Home."**

One web app for the whole box: Umbrel-style desktop for your services, plus
Dokploy-style project management underneath — compose stacks, deployments,
domains, backups, schedules, file manager, debloat, Minecraft servers and an
MCP server for AI clients.

Next.js (App Router) + TypeScript · Tailwind + shadcn/ui · SQLite +
Drizzle · dockerode · no external services required.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/uhAlexz/homeapp/main/install.sh | bash
```

The script checks Docker + the Compose plugin, clones this repo into `./home`,
builds the image, writes a `compose.yaml`, and starts Home on port 3000.

Prefer a manual compose file?

```yaml
services:
  home:
    build: .
    ports:
      - "3000:3000"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock   # required — Home manages Docker
      - home-data:/data                              # database, uploads, managed stacks, backups
      - /srv/appdata:/srv/appdata                    # optional: mount dirs holding YOUR compose files
    environment:
      HOME_HOST_DATA_DIR: /var/lib/docker/volumes/home-data/_data  # host path of the /data mount
      HOME_BACKUP_VOLUME: /var/lib/docker/volumes/home-data/_data/backups
    restart: unless-stopped

volumes:
  home-data:
```

Then open `http://<host>:3000` — the first-run wizard creates your admin
account and walks through Docker, customization and services.

## What it does

- **Desktop** — wallpaper, live CPU/RAM widgets, an app grid of real service
  icons (reorderable, tintable, click-through to the app), magnifying dock,
  ⌘K command menu. PWA: install it on your phone.
- **Projects & stacks** — import existing compose projects or write compose
  in-app; logs, env editor, container actions, advanced compose editing.
- **Deployments** — queued engine with live logs, up/down/pull/redeploy,
  templates from the Dokploy catalog, git deploys (GitHub/Gitea/GitLab)
  with push webhooks and polling.
- **Domains** — Cloudflare Tunnel, Tailscale Serve/Funnel, or plain host
  ports — one click per service.
- **Backups & schedules** — volume archives with retention, cron schedules
  (redeploy/restart/pull/backup/command/cleanup) with run history.
- **Updates** — registry digest checks flag stale images; one click pulls
  and redeploys. Notifications to the in-app feed and Discord/webhook/ntfy.
- **File manager** — browse/edit/upload into managed stacks and volumes.
- **Debloat** — find dangling images, orphaned volumes, exited containers
  and build cache with exact byte math; slide-to-confirm cleanup.
- **Minecraft** — Java/Bedrock servers with console, files, Modrinth
  mod/plugin browser and `.mrpack`/Prism pack import (client-only mods are
  skipped automatically).
- **MCP server** — `POST /api/mcp` JSON-RPC with 9 tools; connect Claude,
  Codex or any MCP client and drive your homelab from chat.
- **Security** — scrypt passwords, AES-256-GCM secrets at rest, passkeys,
  login rate limiting, HMAC-verified webhooks.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOME_DATA_DIR` | `/data` | SQLite db, `secret.key`, uploads, managed stacks, backups |
| `HOME_HOST_DATA_DIR` | — | **Set when running in a container.** Host-side path of the `HOME_DATA_DIR` bind mount — lets backup/file helpers mount the right host directories |
| `HOME_BACKUP_VOLUME` | `HOME_DATA_DIR/backups` | Host path helpers mount as `/backup` (inside the container it's always under `HOME_DATA_DIR`) |
| `HOME_BACKUP_IMAGE` | `alpine:3.20` | Helper image for volume backup/file operations |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker socket path |
| `HOME_SECRET_KEY` | generated | base64 of 32 bytes for secret encryption. Otherwise `HOME_DATA_DIR/secret.key` is created — **back it up** |
| `HOME_SECURE_COOKIES` | auto | Force `Secure` on cookies (auto when behind HTTPS) |
| `HOME_MCP_TOKEN` | — | Bearer token for the MCP endpoint |
| `HOME_DEMO_MODE` | — | `true` = in-memory mock Docker with fixtures, no socket needed |

## The `home` CLI

On-machine admin tasks — works even when the web app is down, because it
operates on the data directory directly. The installer drops a `home`
wrapper on the host (`docker exec` into the container); with a plain npm
install, `npm link` or `npm i -g .` exposes the same command.

```bash
home status              # instance + data-dir summary
home reset-password      # new admin password (prompt, --password, or generated)
home logout              # revoke every session
home passkeys clear      # remove all passkeys (lockout recovery)
home mcp-token           # show the configured MCP bearer token
home reset               # factory reset: delete home.db, re-onboard on next boot
home help
```

Authentication is filesystem access — anyone who can read `HOME_DATA_DIR`
already owns the instance. Single-user by design: one admin, one account.

## Data & upgrading

Everything Home owns lives in `HOME_DATA_DIR`: `home.db` (accounts, stacks,
integrations — secrets encrypted), `secret.key`, `projects/` (managed
compose files), `backups/`, `uploads/`. **Back up this directory to back up
Home itself.** Restoring is a plain directory restore.

Migrations apply automatically on boot. To upgrade:

```bash
cd home && git pull && docker compose up -d --build
```

## Good to know

- **The Docker socket is root-equivalent.** Mounting it is how Home manages
  your containers; treat the app like root. Don't expose it unauthenticated
  on a network you don't trust.
- **Containerized Home reads compose files at host paths** — for stacks it
  *adopts* (e.g. existing `/etc/dokploy/compose/...` files), the file must
  be inside a mounted directory. Mount the parent dir and the path resolves;
  managed stacks (created in Home) always work.
- **Passkeys need a secure context** — HTTPS or `localhost`. Over plain
  `http://<lan-ip>` the passkey button simply doesn't appear; password
  sign-in always works.
- **Host-port domains** publish one host port per container port (the
  compose binding). Reach a container port from a second place by adding a
  Tailscale or Cloudflare domain on the same binding instead.

## Development

```bash
npm install
npm run dev        # or HOME_DEMO_MODE=true npm run dev — no Docker needed
```

`npm test` (unit), `npm run test:e2e` (Playwright, demo mode on :3100),
`npm run lint`, `npm run typecheck`, `npm run db:generate` (migrations).
Full architecture, schema and design-system rules live in
[`AGENTS.md`](./AGENTS.md); user-facing docs in [`docs/`](./docs).

## License

MIT
