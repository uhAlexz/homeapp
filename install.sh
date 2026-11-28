#!/usr/bin/env bash
# Home — "There's nothing like Home."
# One-line installer: builds the image from source and starts Home via Docker Compose.
#
#   curl -fsSL https://raw.githubusercontent.com/uhAlexz/homeapp/main/install.sh | bash
#
# Options (env vars):
#   HOME_INSTALL_DIR   install location           (default: ~/home)
#   HOME_PORT          host port                  (default: 3000)
#   HOME_REPO          git repo URL               (default: this repo's URL)
#   HOME_REF           git ref to build           (default: main)
#   HOME_IMAGE         prebuilt image to use      (skip build, e.g. ghcr.io/uhAlexz/homeapp:latest)
set -euo pipefail

INSTALL_DIR="${HOME_INSTALL_DIR:-$HOME/home}"
PORT="${HOME_PORT:-3000}"
REPO="${HOME_REPO:-https://github.com/uhAlexz/homeapp.git}"
REF="${HOME_REF:-main}"
IMAGE="${HOME_IMAGE:-}"

say()  { printf '\033[1m%s\033[0m\n' "$*"; }
ok()   { printf '  ✓ %s\n' "$*"; }
die()  { printf 'Error: %s\n' "$*" >&2; exit 1; }

say "Home — There's nothing like Home."
echo

# ── Preflight ────────────────────────────────────────────────────────────────
command -v docker >/dev/null || die "Docker isn't installed. Get it first: https://docs.docker.com/engine/install"
docker info >/dev/null 2>&1 || die "Can't reach the Docker daemon. Is it running, and is '$USER' in the docker group?"
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin missing (docker compose version). Install docker-compose-plugin."
ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo found) + Compose"

[ -S /var/run/docker.sock ] || die "/var/run/docker.sock not found — Home needs the Docker socket."

# ── Port ───────────────────────────────────────────────────────────────────
# Probe before the build so a busy port fails in seconds, not after minutes.
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && { exec 3>&- 3<&-; return 0; } || return 1; }

if [ -n "${HOME_PORT:-}" ]; then
  port_in_use "$PORT" && die "Port $PORT is already in use. Pick another: HOME_PORT=3101 … | bash"
else
  while port_in_use "$PORT" && [ "$PORT" -lt 3020 ]; do PORT=$((PORT+1)); done
  port_in_use "$PORT" && die "Ports 3000–3020 are all busy. Set HOME_PORT to a free port and rerun."
  [ "$PORT" != "3000" ] && say "Port 3000 is busy — using $PORT instead"
fi

# ── Source ───────────────────────────────────────────────────────────────────
if [ -n "$IMAGE" ]; then
  ok "Using prebuilt image: $IMAGE"
else
  command -v git >/dev/null || die "git isn't installed (needed to fetch the source)."
fi

mkdir -p "$INSTALL_DIR"
cd "$INSTALL_DIR"

if [ -z "$IMAGE" ]; then
  if [ -d .git ]; then
    say "Updating source in $INSTALL_DIR"
    git fetch --depth 1 origin "$REF" && git checkout -q FETCH_HEAD
  else
    say "Fetching Home ($REF) into $INSTALL_DIR"
    git clone --depth 1 --branch "$REF" "$REPO" .
  fi
  ok "Source ready"
fi

# ── Compose file ─────────────────────────────────────────────────────────────
cat > compose.yaml <<EOF
# Home — self-hosted homelab control plane
services:
  home:
    ${IMAGE:+image: $IMAGE}${IMAGE:-build: .}
    container_name: home
    restart: unless-stopped
    ports:
      - "$PORT:3000"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock   # required — Home manages Docker
      - ./data:/data                                 # database, secrets, projects, backups
    environment:
      HOME_DATA_DIR: /data
      # The host path backing /data — helpers (backups, file manager) bind-mount
      # host paths, so this must match the ./data bind mount above.
      HOME_HOST_DATA_DIR: $INSTALL_DIR/data
      HOME_BACKUP_VOLUME: $INSTALL_DIR/data/backups
      # HOME_SECRET_KEY: ""                        # base64 of 32 bytes (optional — auto-generated)
      # HOME_MCP_TOKEN: ""                         # bearer token for the MCP API
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
EOF
ok "compose.yaml written"

# ── Build + start ────────────────────────────────────────────────────────────
say "Building Home (first run takes a few minutes)…"
docker compose up -d --build

ok "Home is up"

# ── `home` CLI wrapper ───────────────────────────────────────────────────────
# Execs into the container so the CLI runs where better-sqlite3 + /data live.
# `home update` is handled on the host: the container can't rebuild itself.
CLI_DIR=""
if [ -w /usr/local/bin ]; then
  CLI_DIR=/usr/local/bin
else
  mkdir -p "$HOME/.local/bin" && CLI_DIR="$HOME/.local/bin"
fi
{
  printf '#!/usr/bin/env bash\n'
  printf '# home — admin CLI for Home (docker-exec wrapper; the real CLI is in the image)\n'
  printf 'if [ "$1" = update ]; then\n'
  printf '  cd %q && git fetch --depth 1 origin %q && git checkout -q FETCH_HEAD && exec docker compose up -d --build\n' "$INSTALL_DIR" "$REF"
  printf 'fi\n'
  printf 'FLAGS="-i"; [ -t 0 ] && [ -t 1 ] && FLAGS="-it"\n'
  printf 'exec docker exec "$FLAGS" home node /app/cli/home.mjs "$@"\n'
} > "$CLI_DIR/home"
chmod +x "$CLI_DIR/home"
if [ "$CLI_DIR" = /usr/local/bin ] || [[ ":$PATH:" == *":$CLI_DIR:"* ]]; then
  ok "\`home\` CLI installed"
else
  ok "\`home\` CLI installed to $CLI_DIR — add it to PATH to use it everywhere"
fi

HOST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
echo
say "Open Home at:"
echo "    http://localhost:$PORT"
[ -n "${HOST_IP:-}" ] && echo "    http://$HOST_IP:$PORT"
echo
echo "First visit runs the setup wizard — create your admin account there."
echo
echo "Manage:"
echo "    home status                                        # instance summary"
echo "    home reset-password                                # reset the admin password"
echo "    home help                                          # all CLI commands"
echo "    home update                                        # pull + rebuild + restart"
echo "    docker compose -f $INSTALL_DIR/compose.yaml logs -f    # logs"
echo
echo "Note: mounting the Docker socket gives Home root-level control of this"
echo "host's containers. Put it behind your tailnet/VPN, not the public internet."
