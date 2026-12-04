import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";

// Fixed-window request limits kept in this process. With one replica that is exact; with N replicas each pod
// enforces its own share, so the effective limit is at most N times the setting (still a hard ceiling).
type Window = { start: number; count: number };

export function createRateLimiter(options: { limit: number; windowMs: number; maxKeys?: number }) {
  const windows = new Map<string, Window>();
  const maxKeys = options.maxKeys ?? 50_000;
  return {
    hit(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
      let window = windows.get(key);
      if (!window || now - window.start >= options.windowMs) {
        if (!window && windows.size >= maxKeys) {
          for (const [oldKey, old] of windows) if (now - old.start >= options.windowMs) windows.delete(oldKey);
          if (windows.size >= maxKeys) windows.delete(windows.keys().next().value!);
        }
        window = { start: now, count: 0 };
        windows.set(key, window);
      }
      window.count += 1;
      const allowed = window.count <= options.limit;
      return {
        allowed,
        remaining: Math.max(0, options.limit - window.count),
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((window.start + options.windowMs - now) / 1000)),
      };
    },
  };
}

// Traffic reaches the app only through Cloudflare -> APISIX, and Cloudflare overwrites CF-Connecting-IP.
export function clientAddress(c: Context): string {
  return c.req.header("cf-connecting-ip")?.trim()
    || c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
    || c.req.header("x-real-ip")?.trim()
    || "unknown";
}

// Signed-in callers are counted per user token (the gateway passes the session's access token), others per address.
export function callerKey(c: Context): string {
  const token = c.req.header("x-access-token") ?? c.req.header("authorization");
  return token ? `t:${createHash("sha256").update(token).digest("hex").slice(0, 32)}` : `ip:${clientAddress(c)}`;
}

export function rateLimit(options: { limit: number; windowMs: number; key: (c: Context) => string; name: string }): MiddlewareHandler {
  const limiter = createRateLimiter(options);
  return async (c, next) => {
    const result = limiter.hit(`${options.name}:${options.key(c)}`);
    if (!result.allowed) {
      return c.json({ error: "Too many requests. Slow down and try again shortly." }, 429, {
        "retry-after": String(result.retryAfterSeconds),
      });
    }
    await next();
  };
}
