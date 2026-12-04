import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ACTIVE_CONTENT_TYPES, LocalStorage, fileResponseHeaders, verifyFileSignature } from "./lib/local-storage";
import { createRateLimiter, rateLimit } from "./lib/rate-limit";
import { blockedAddress, guardedLookup } from "./seo/technical";
import { jobAlive } from "./providers/local-media";

// Regression tests for the 2026-12-03 QA findings (D-01, D-07, D-08, D-09, D-10, D-12).

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "mkt-hardening-"));
  process.env.STORAGE_DIR = dir;
  process.env.APP_SECRET ??= "test-secret-for-signed-links-0123456789";
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("D-01 uploaded files cannot run script on the app origin", () => {
  it("serves HTML and SVG as neutral downloads with nosniff and a sandbox CSP", () => {
    for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/html; charset=utf-8"]) {
      const headers = fileResponseHeaders(type, "workspaces/2/users/1/x.html", false);
      expect(headers["content-type"]).toBe("application/octet-stream");
      expect(headers["content-disposition"]).toMatch(/^attachment;/);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["content-security-policy"]).toMatch(/^sandbox;/);
    }
  });
  it("still shows passive media inline", () => {
    for (const type of ["image/png", "video/mp4", "audio/wav", "application/pdf"]) {
      const headers = fileResponseHeaders(type, "workspaces/2/video/1/a.mp4", false);
      expect(headers["content-type"]).toBe(type);
      expect(headers["content-disposition"]).toMatch(/^inline;/);
      expect(headers["x-content-type-options"]).toBe("nosniff");
    }
  });
  it("forces a download when asked and keeps the file name header-safe", () => {
    const headers = fileResponseHeaders("image/png", 'workspaces/2/a"b\r\nc.png', true);
    expect(headers["content-disposition"]).toBe('attachment; filename="a_b_c.png"');
  });
  it("lists the script-capable types refused at upload", () => {
    for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", "application/javascript"]) {
      expect(ACTIVE_CONTENT_TYPES.has(type)).toBe(true);
    }
  });
});

describe("signed file links", () => {
  it("accept their own signature only, and not after expiry or with another key", async () => {
    const result = await new LocalStorage().getPresignedUrl({ key: "workspaces/2/a.png" });
    const url = new URL((result as { url: string }).url, "http://x");
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig")!;
    expect(verifyFileSignature("workspaces/2/a.png", exp, false, sig)).toBe(true);
    expect(verifyFileSignature("workspaces/3/a.png", exp, false, sig)).toBe(false);
    expect(verifyFileSignature("workspaces/2/a.png", exp + 60, false, sig)).toBe(false);
    expect(verifyFileSignature("workspaces/2/a.png", exp, true, sig)).toBe(false);
    expect(verifyFileSignature("workspaces/2/a.png", 1, false, sig)).toBe(false);
  });
});

describe("D-09 crawler connections cannot reach private networks", () => {
  it("classifies private, loopback, link-local, CGNAT and mapped addresses as blocked", () => {
    for (const address of ["127.0.0.1", "10.96.0.1", "172.16.4.2", "192.168.1.1", "169.254.169.254", "100.88.112.5", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0"]) {
      expect(blockedAddress(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "104.16.1.1", "2606:4700::1111"]) expect(blockedAddress(address), address).toBe(false);
  });
  it("refuses the connection inside the socket's own DNS lookup", async () => {
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      guardedLookup("localhost", { family: 0 }, (err) => resolve(err));
    });
    expect(error?.code).toBe("EADDRBLOCKED");
  });
});

describe("D-10 rate limits", () => {
  it("allows up to the limit per window, then refuses with a retry delay, then resets", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 1_000 });
    expect([1, 2, 3].map(() => limiter.hit("a", 0).allowed)).toEqual([true, true, true]);
    const refused = limiter.hit("a", 10);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1);
    expect(limiter.hit("b", 10).allowed).toBe(true);
    expect(limiter.hit("a", 1_000).allowed).toBe(true);
  });
  it("answers 429 with Retry-After from the middleware", async () => {
    const app = new Hono();
    app.use("*", rateLimit({ name: "t", limit: 1, windowMs: 60_000, key: () => "same" }));
    app.get("/", (c) => c.text("ok"));
    expect((await app.request("/")).status).toBe(200);
    const second = await app.request("/");
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("D-07 media jobs are judged by their heartbeat, not by process memory", () => {
  it("treats a fresh heartbeat as alive and a stale or missing one as dead", async () => {
    const job = path.join(dir, "job");
    await writeFile(path.join(dir, "placeholder"), "");
    expect(await jobAlive(job)).toBe(false);
    await import("node:fs/promises").then(fs => fs.mkdir(job, { recursive: true }));
    await writeFile(path.join(job, "heartbeat"), new Date().toISOString());
    expect(await jobAlive(job)).toBe(true);
    const old = new Date(Date.now() - 5 * 60_000);
    await utimes(path.join(job, "heartbeat"), old, old);
    expect(await jobAlive(job)).toBe(false);
  });
});
