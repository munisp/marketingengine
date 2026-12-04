import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { env } from "./lib/env";
import { createOAuthCallbackHandler } from "./kimi/auth";
import { Paths } from "@contracts/constants";
import { log } from "./lib/logger";
import { handleClientLog } from "./lib/clientlog";
import { REQUEST_ID_HEADER, runWithRequestId } from "./lib/requestcontext";
import { ingestionRoutes } from "./routes/ingestion";
import { seoSchedulerRoutes } from "./routes/seo-scheduler";
import { connectivityRoutes } from "./routes/connectivity";
import { acquisitionRoutes } from "./routes/acquisition";
import { messagingRoutes } from "./routes/messaging";
import { socialRoutes } from "./routes/social";
import { publicV1Routes } from "./routes/public-v1";
import { collaborationRoutes } from "./routes/collaboration";
import { getPostgresPool } from "./queries/connection";
import { callerKey, clientAddress, rateLimit } from "./lib/rate-limit";
import { fileResponseHeaders, readLocalObject, verifyFileSignature } from "./lib/local-storage";

const app = new Hono<{ Bindings: HttpBindings }>();

// One middleware for both halves of request observability, because they need the
// same scope and the same id:
//   - G3 correlation: mint a request id, echo it on the response header (what the
//     browser logger reads), and run the rest of the request inside it so every
//     server log line carries it.
//   - G4 access log: one line per request with method/path/status/duration, so
//     "who called what and how long did it take" is answerable. Until now only
//     failures were logged at all, and success left no trace.
// /api/log is skipped: it is the browser's log sink, and an access line per
// POSTed batch would be self-amplifying noise in the very file it writes.
app.use("*", async (c, next) => {
  const requestId = crypto.randomUUID();
  if (c.req.path === "/api/log") {
    await next();
    return;
  }
  const start = Date.now();
  await runWithRequestId(requestId, async () => {
    await next();
    // Set the header AFTER next(): the tRPC route hands Hono a raw Response
    // built by fetchRequestHandler, which carries its own headers, so a
    // c.header() called before dispatch is dropped on that path. Setting it on
    // the resolved c.res covers every route, including the tRPC one.
    c.res.headers.set(REQUEST_ID_HEADER, requestId);
    // Only /api/* is logged. In production serveStaticFiles() registers a
    // catch-all AFTER this middleware, so a page load pulls in every asset as
    // its own request — logging those would bury the API calls the agent reads
    // this file for, and inflate the log for no diagnostic gain.
    if (!c.req.path.startsWith("/api/")) return;
    log.info("request", {
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start,
    });
  });
});

// Scoped to the tRPC route, NOT global: on the dev server (@hono/vite-dev-server)
// a global bodyLimit breaks bodyless requests. Hono's bodyLimit reads any truthy
// request stream to the end and then rebuilds the Request with `new Request(raw,
// { body, duplex: "half" })`; the dev server's Response/Request class makes that
// rebuild throw `TypeError: Cannot read private member #state ...`, so every
// bodyless request (DELETE/PATCH on the app's own REST routes) 500s at dispatch.
// /api/log keeps its own 64KB caps in lib/clientlog.ts, so it needs no middleware.
app.use("/api/trpc/*", bodyLimit({ maxSize: 50 * 1024 * 1024 }));
// Request ceilings: generous for people using the app, tight for the endpoints outside callers can reach.
const userLimit = rateLimit({ name: "app", limit: Number(process.env.RATE_LIMIT_USER_PER_MINUTE ?? 600), windowMs: 60_000, key: callerKey });
const publicLimit = rateLimit({ name: "public", limit: Number(process.env.RATE_LIMIT_PUBLIC_PER_MINUTE ?? 120), windowMs: 60_000, key: clientAddress });
app.use("/api/trpc/*", userLimit);
app.use("/api/files/*", userLimit);
for (const prefix of ["/api/ingest/*", "/api/v1/*", "/api/acquisition/*", "/api/messaging/*", "/api/social/*", "/api/connections/*", "/api/collaboration/*"]) {
  app.use(prefix, publicLimit);
}
app.get(Paths.oauthCallback, createOAuthCallbackHandler());
app.get("/healthz", (c) => c.json({ status: "ok" }));
app.get("/readyz", async (c) => {
  try {
    await getPostgresPool().query("SELECT 1");
    return c.json({ status: "ready" });
  } catch {
    return c.json({ status: "unavailable" }, 503);
  }
});
app.route("/api/ingest", ingestionRoutes);
app.route("/api/internal/seo", seoSchedulerRoutes);
app.route("/api/connections", connectivityRoutes);
app.route("/api/acquisition", acquisitionRoutes);
app.route("/api/messaging", messagingRoutes);
app.route("/api/social", socialRoutes);
app.route("/api/v1", publicV1Routes);
app.route("/api/collaboration", collaborationRoutes);
app.use("/api/trpc/*", async (c) => {
  return fetchRequestHandler({
    endpoint: "/api/trpc",
    req: c.req.raw,
    router: appRouter,
    createContext,
  });
});
// Browser-side log sink (see lib/clientlog.ts). Must be registered before the
// /api/* 404 catch-all below. bodyLimit guards it too: lib/clientlog.ts caps the
// body itself, but only AFTER Hono has read it into memory, and this route sits
// on the public preview URL — the cap has to bite before the read.
app.post(
  "/api/log",
  bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.body(null, 413) }),
  handleClientLog,
);
// Signed downloads for STORAGE_BACKEND=local (see lib/local-storage.ts). The signature,
// not the session, authorises the read, the same as the hosted storage's presigned URLs.
// Range requests are honoured so browsers can seek in videos.
app.get("/api/files/*", async (c) => {
  if (process.env.STORAGE_BACKEND !== "local") return c.json({ error: "Not Found" }, 404);
  let key: string;
  try {
    key = c.req.path.slice("/api/files/".length).split("/").map(decodeURIComponent).join("/");
  } catch {
    return c.json({ error: "Bad key" }, 400);
  }
  const download = c.req.query("download") === "1";
  if (!verifyFileSignature(key, Number(c.req.query("exp")), download, c.req.query("sig") ?? ""))
    return c.json({ error: "Link expired or invalid" }, 403);
  const object = await readLocalObject(key);
  if (!object) return c.json({ error: "Not Found" }, 404);
  const headers = fileResponseHeaders(object.contentType, key, download);
  const total = object.bytes.length;
  const slice = (start: number, end: number) =>
    object.bytes.buffer.slice(object.bytes.byteOffset + start, object.bytes.byteOffset + end) as ArrayBuffer;
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
    if (start >= total || start > end) return c.body(null, 416, { "content-range": `bytes */${total}` });
    return c.body(slice(start, end + 1), 206, {
      ...headers,
      "content-range": `bytes ${start}-${end}/${total}`,
      "content-length": String(end - start + 1),
    });
  }
  return c.body(slice(0, total), 200, { ...headers, "content-length": String(total) });
});
app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

// Unhandled request errors must reach /tmp/kimi-logs/app.log, not just stdout:
// that file is what the building agent reads when a preview 500s, and without
// this the log looks clean while the request actually failed. Response stays a
// generic 500 (no stack leaked to the caller); the detail goes to the log only.
app.onError((err, c) => {
  // A body that is not JSON is the caller's mistake (400), not a server failure.
  if (err instanceof SyntaxError && /JSON/i.test(err.message)) {
    return c.json({ error: "The request body is not valid JSON" }, 400);
  }
  log.error("unhandled request error", {
    method: c.req.method,
    path: c.req.path,
    error: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  return c.json({ error: "Internal Server Error" }, 500);
});

export default app;

if (env.isProduction) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);

  const port = parseInt(process.env.PORT || "3000");
  serve({ fetch: app.fetch, port }, () => {
    log.info(`Server running on http://localhost:${port}/`);
  });
}
