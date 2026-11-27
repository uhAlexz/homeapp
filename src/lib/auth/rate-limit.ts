/**
 * Simple in-memory login rate limiter: 10 attempts per 5 minutes per IP+username.
 * Suitable for a single-instance homelab app; resets on restart.
 */

const WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

function keyFor(ip: string, username: string): string {
  return `${ip}:${username.toLowerCase()}`;
}

export function checkLoginRateLimit(
  ip: string,
  username: string,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = keyFor(ip, username);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (bucket.count >= MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordLoginAttempt(ip: string, username: string): void {
  const now = Date.now();
  const key = keyFor(ip, username);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  bucket.count += 1;
}

export function clearLoginAttempts(ip: string, username: string): void {
  buckets.delete(keyFor(ip, username));
}

/** Opportunistic cleanup so the map does not grow unbounded. */
export function sweepLoginRateLimits(): void {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}
