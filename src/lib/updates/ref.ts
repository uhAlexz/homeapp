/**
 * Docker image reference parsing for the update checker.
 *
 * `name` is the string from `services.<svc>.image` (after .env interpolation):
 * `redis`, `redis:6.2-alpine`, `jellyfin/jellyfin:10.9.11`,
 * `ghcr.io/immich-app/immich-server:release`, `lscr.io/linuxserver/radarr:latest`,
 * `registry.example.com:5000/acme/app:1.2.3`. A reference pinned by digest
 * (`name@sha256:…`) is immutable — the checker skips it.
 *
 * Default registry is Docker Hub (`docker.io`); official images (`redis`) are
 * the `library/` namespace, matching how Docker normalizes repo tags and
 * RepoDigests (`redis@sha256:…` ↔ `docker.io/library/redis`).
 */

export interface ImageRef {
  /** `docker.io`, `ghcr.io`, `lscr.io`, `registry.example.com:5000`, … */
  registry: string;
  /** `library/redis`, `jellyfin/jellyfin`, `immich-app/immich-server`, … (no registry, no tag). */
  repository: string;
  /** `latest` when the reference has no tag. */
  tag: string;
}

/** True when `name` is pinned (`name@sha256:…`) — nothing to check for updates. */
export function isDigestPinned(name: string): boolean {
  return name.includes("@");
}

export function parseImageRef(raw: string): ImageRef | null {
  const s = raw.trim();
  if (!s || isDigestPinned(s)) return null;

  // Split tag: a ":" after the last "/" separates repo from tag.
  let repo = s;
  let tag = "latest";
  const lastSlash = s.lastIndexOf("/");
  const lastColon = s.lastIndexOf(":");
  if (lastColon > lastSlash) {
    tag = s.slice(lastColon + 1);
    repo = s.slice(0, lastColon);
  }
  if (!repo || !tag || repo.endsWith("/")) return null;

  // A registry is present only when the first segment looks like a host
  // (contains "." or ":", or is literally "localhost").
  let registry = "docker.io";
  let repository = repo;
  const first = repo.slice(0, repo.indexOf("/") === -1 ? repo.length : repo.indexOf("/"));
  if (repo.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")) {
    registry = first;
    repository = repo.slice(first.length + 1);
  }
  if (!repository) return null;
  if (registry === "docker.io" && !repository.includes("/")) repository = `library/${repository}`;
  return { registry, repository, tag };
}
