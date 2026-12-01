import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  costEvents,
  creatives,
  performanceDaily,
  postizWebhookEvents,
  revenueEvents,
  socialPosts,
  storedFiles,
  tenantCredentials,
  type User,
} from "@db/pg-schema";
import type { TrpcContext } from "./context";
import { storage } from "./lib/storage";

vi.mock("./lib/storage", () => ({ storage: { readFile: vi.fn() } }));

const originalEnvironment = { ...process.env };
const client = new PGlite();
const storageRead = vi.mocked(storage.readFile);
let server: PGLiteSocketServer;
let connection: typeof import("./queries/connection");
let identity: typeof import("./queries/identity");
let appRouter: typeof import("./router").appRouter;
let socialRoutes: typeof import("./routes/social").socialRoutes;
let publicV1Routes: typeof import("./routes/public-v1").publicV1Routes;
let ingestionRoutes: typeof import("./routes/ingestion").ingestionRoutes;
let owner: User;
let reviewer: User;
let workspaceId: number;
let analyticsToken: string;

function context(user?: User): TrpcContext {
  return { req: new Request("http://application.test/api/trpc"), resHeaders: new Headers(), user };
}

async function inTenant<T>(work: () => Promise<T>): Promise<T> {
  return connection.withTenantTransaction({ workspaceId, userId: owner.id }, work);
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

beforeAll(async () => {
  process.env.TENANT_CREDENTIAL_KEY = Buffer.alloc(32, 29).toString("base64");
  process.env.TENANT_CREDENTIAL_KEY_VERSION = "1";
  for (const file of readdirSync("deploy/postgres/migrations").sort()) {
    await client.exec(readFileSync(`deploy/postgres/migrations/${file}`, "utf8"));
  }
  await client.exec("CREATE ROLE marketing_runtime LOGIN");
  await client.exec(readFileSync("deploy/postgres/runtime-grants.sql", "utf8"));
  server = new PGLiteSocketServer({ db: client, host: "127.0.0.1", port: 0, maxConnections: 10 });
  await server.start();
  process.env.DATABASE_URL = `postgresql://marketing_runtime@${server.getServerConn()}/postgres`;
  connection = await import("./queries/connection");
  identity = await import("./queries/identity");
  ({ appRouter } = await import("./router"));
  ({ socialRoutes } = await import("./routes/social"));
  ({ publicV1Routes } = await import("./routes/public-v1"));
  ({ ingestionRoutes } = await import("./routes/ingestion"));
  owner = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({ unionId: "postiz-owner", name: "Postiz Owner", email: "owner@postiz.test" }, true)))!;
  reviewer = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({ unionId: "postiz-reviewer", name: "Postiz Reviewer", email: "reviewer@postiz.test" }, true)))!;
  const ownerCaller = appRouter.createCaller(context(owner));
  const workspace = await ownerCaller.workspace.create({ name: "Postiz Application Integration", brandUrl: "" });
  workspaceId = workspace.id;
  const invitation = await ownerCaller.workspace.invite({ workspaceId, email: reviewer.email!, role: "admin" });
  await appRouter.createCaller(context(reviewer)).workspace.acceptInvitation({ token: invitation.token });
  analyticsToken = (await ownerCaller.token.create({ workspaceId, name: "Postiz read token", scopes: ["analytics:read"], expiresInDays: 1 })).token;
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  storageRead.mockReset();
});

afterAll(async () => {
  if (connection) await connection.getPostgresPool().end();
  if (server) await server.stop();
  await client.close();
  process.env = { ...originalEnvironment };
}, 30_000);

describe("Postiz governed application workflow", () => {
  it("keeps credentials, scheduling, receipts, reconciliation, analytics and read contracts within their evidence boundaries", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const credential = "postiz-application-secret";
    const saved = await ownerCaller.connectivity.saveDirectCredential({
      workspaceId,
      provider: "postiz",
      accountName: "Application Postiz",
      credential,
      credentialKind: "api_key",
      postizBaseUrl: "https://postiz.example.test/public/v1",
    });
    expect(saved.status).toBe("action_required");
    const storedCredential = await inTenant(() => connection.getDb().query.tenantCredentials.findFirst({
      where: and(eq(tenantCredentials.workspaceId, workspaceId), eq(tenantCredentials.connectionId, saved.id)),
    }));
    expect(storedCredential?.ciphertext).toBeTruthy();
    expect(storedCredential?.ciphertext).not.toContain(credential);
    expect(JSON.stringify(await ownerCaller.connectivity.overview({ workspaceId }))).not.toContain(credential);

    const mediaBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    let providerState = "SCHEDULED";
    let providerPostId = "postiz-ext-1";
    let scheduleResponseState = "SCHEDULED";
    let scheduleResponsePostId = "postiz-ext-1";
    let rejectScheduling = false;
    let scheduleRequests = 0;
    let uploadRequests = 0;
    const requests: Array<{ url: string; method: string; authorization: string | null; body?: Record<string, unknown>; upload?: { adjust: ReturnType<FormData["get"]>; name: string; type: string; bytes: number[] } }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const authorization = new Headers(init?.headers).get("authorization");
      const request: (typeof requests)[number] = { url, method, authorization };
      requests.push(request);
      if (method === "GET" && url === "https://postiz.example.test/public/v1/integrations") {
        return json([{ id: "integration-1", name: "Application LinkedIn", identifier: "linkedin", profile: "brand", disabled: false }]);
      }
      if (method === "GET" && url === "https://postiz.example.test/public/v1/integration-settings/integration-1") {
        return json({ output: { settings: { __type: "provider-discriminator", who: "brand" }, rules: [{ field: "who", required: true }], tools: ["mentions"], maxLength: 700 } });
      }
      if (method === "POST" && url === "https://postiz.example.test/public/v1/upload") {
        uploadRequests += 1;
        const form = init?.body as FormData;
        const file = form.get("file");
        if (!(file instanceof Blob)) return json({ error: "missing file" }, 400);
        request.upload = {
          adjust: form.get("adjust"),
          name: "name" in file ? String(file.name) : "",
          type: file.type,
          bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
        };
        return json({ id: "media-1", path: "/uploads/media-1.png" });
      }
      if (method === "POST" && url === "https://postiz.example.test/public/v1/posts") {
        scheduleRequests += 1;
        request.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (rejectScheduling) return json({ error: "synthetic provider rejection" }, 500);
        return json([{ postId: scheduleResponsePostId, integration: { id: "integration-1" }, state: scheduleResponseState }]);
      }
      if (method === "GET" && url.startsWith("https://postiz.example.test/public/v1/posts?")) {
        return json({ posts: [{
          id: providerPostId,
          content: "A rights-cleared application post",
          publishDate: providerState === "PUBLISHED" ? new Date().toISOString() : null,
          releaseURL: "https://social.example.test/posts/postiz-ext-1",
          state: providerState,
          integration: { id: "integration-1" },
        }] });
      }
      if (method === "GET" && url.startsWith("https://postiz.example.test/public/v1/analytics/post/postiz-ext-1")) {
        return json([{ label: "Engagement rate", aggregation: "average", ratio: true, notDaily: false, data: [{ date: "2026-12-01", total: "0.125" }] }]);
      }
      if (method === "GET" && url.startsWith("https://postiz.example.test/public/v1/analytics/integration-1")) {
        return json([{ label: "Followers", aggregation: "latest", ratio: false, notDaily: true, data: [{ date: "2026-12-01", total: 12 }] }]);
      }
      return json({ error: "unexpected synthetic request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await ownerCaller.connectivity.testConnection({ workspaceId, connectionId: saved.id })).toMatchObject({ status: "connected", externalCallMade: true });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.authorization).toBe(credential);
    expect(requests[0]?.authorization).not.toContain("Bearer");

    expect(await ownerCaller.social.syncPostizChannels({ workspaceId, connectionId: saved.id })).toMatchObject({ status: "completed", integrations: 1, settingsRead: 1, externalCallMade: true });
    const discovered = await ownerCaller.social.overview({ workspaceId });
    expect(discovered.channels).toHaveLength(1);
    const channel = discovered.channels[0]!;
    expect(channel).toMatchObject({ externalIntegrationId: "integration-1", identifier: "linkedin", maxLength: 700, disabled: false });
    expect(channel.settings).toEqual({ who: "brand" });
    expect(channel.rules).toMatchObject({ tools: ["mentions"] });

    const storageKey = `workspace-${workspaceId}/postiz-approved.png`;
    const creative = await inTenant(async () => {
      const [created] = await connection.getDb().insert(creatives).values({
        workspaceId,
        ownerId: owner.id,
        title: "Independently approved Postiz media",
        format: "static",
        status: "approved",
        rightsStatus: "cleared",
        storageKey,
        reviewedBy: reviewer.id,
        reviewedAt: new Date(),
      }).returning();
      await connection.getDb().insert(storedFiles).values({
        workspaceId,
        ownerId: owner.id,
        creativeId: created.id,
        key: storageKey,
        fileName: "approved.png",
        size: mediaBytes.byteLength,
        contentType: "image/png",
      });
      return created;
    });
    storageRead.mockResolvedValue(mediaBytes);
    const scheduledFor = new Date(Date.now() + 86_400_000).toISOString();
    const draft = await ownerCaller.social.create({
      workspaceId,
      connectionId: saved.id,
      postizChannelId: channel.id,
      creativeId: creative.id,
      body: "A rights-cleared application post",
      scheduledFor,
      providerSettings: { who: "brand", __type: "caller-controlled" },
      idempotencyKey: "postiz-application-0001",
    });
    expect(draft.status).toBe("waiting_review");
    await expect(ownerCaller.social.approve({ workspaceId, postId: draft.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(scheduleRequests).toBe(0);
    await reviewerCaller.social.approve({ workspaceId, postId: draft.id });
    expect(scheduleRequests).toBe(0);

    process.env.AUTOMATION_INTERNAL_TOKEN = "postiz-application-automation";
    const runDue = async () => {
      const response = await socialRoutes.request("/internal/run-due", {
        method: "POST",
        headers: { authorization: `Bearer ${process.env.AUTOMATION_INTERNAL_TOKEN}` },
      });
      expect(response.status).toBe(200);
      return await response.json() as {
        claimed: number;
        receiptsClaimed: number;
        automaticProviderRetries: number;
        outcomes: Array<Record<string, unknown>>;
        receiptOutcomes: Array<Record<string, unknown>>;
      };
    };
    const due = await runDue();
    expect(due).toMatchObject({ claimed: 1, receiptsClaimed: 0, automaticProviderRetries: 0 });
    expect(due.outcomes).toEqual([expect.objectContaining({ workspaceId, id: draft.id, status: "scheduled", idempotent: false })]);
    expect(scheduleRequests).toBe(1);
    expect(uploadRequests).toBe(1);
    expect(storageRead).toHaveBeenCalledWith({ fileKey: storageKey });
    const upload = requests.find(request => request.upload)?.upload;
    expect(upload).toEqual({ adjust: "false", name: "approved.png", type: "image/png", bytes: Array.from(mediaBytes) });
    const scheduleRequest = requests.find(request => request.method === "POST" && request.url.endsWith("/posts"));
    expect(scheduleRequest?.authorization).toBe(credential);
    expect(scheduleRequest?.body).toMatchObject({ type: "schedule", date: scheduledFor, shortLink: false });
    expect(scheduleRequest?.body?.posts).toEqual([{
      integration: { id: "integration-1" },
      value: [{ content: "A rights-cleared application post", image: [{ id: "media-1", path: "/uploads/media-1.png" }] }],
      settings: { who: "brand", __type: "linkedin" },
    }]);
    let storedPost = await inTenant(() => connection.getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, draft.id)) }));
    expect(storedPost).toMatchObject({ status: "scheduled", attemptCount: 1, externalCallMade: true, publishedAt: null, verifiedAt: null });
    expect(storedPost?.providerSettings).toEqual({ who: "brand" });

    expect(await ownerCaller.social.dispatch({ workspaceId, postId: draft.id })).toMatchObject({ status: "scheduled", idempotent: true });
    expect(scheduleRequests).toBe(1);
    expect(uploadRequests).toBe(1);

    const webhook = await ownerCaller.social.createPostizWebhook({ workspaceId, connectionId: saved.id });
    const token = webhook.callbackPath.split("/").at(-1)!;
    const rawReceipt = JSON.stringify({ postId: "postiz-ext-1", state: "PUBLISHED" });
    const receiptRequest = () => socialRoutes.request(`/postiz/webhooks/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: rawReceipt,
    });
    const firstReceipt = await receiptRequest();
    expect(firstReceipt.status).toBe(202);
    expect(await firstReceipt.json()).toEqual({ status: "received", duplicate: false });
    const duplicateReceipt = await receiptRequest();
    expect(duplicateReceipt.status).toBe(202);
    expect(await duplicateReceipt.json()).toEqual({ status: "received", duplicate: true });
    const afterReceipts = await ownerCaller.social.overview({ workspaceId });
    expect(afterReceipts.webhookReceipts).toHaveLength(1);
    expect(afterReceipts.webhookReceipts[0]?.status).toBe("received");
    expect(afterReceipts.posts.find(post => post.id === draft.id)?.status).toBe("scheduled");
    expect(scheduleRequests).toBe(1);
    expect(JSON.stringify(afterReceipts.webhookTokens)).not.toContain(token);

    providerState = "PUBLISHED";
    const reconciledDue = await runDue();
    expect(reconciledDue).toMatchObject({ claimed: 0, receiptsClaimed: 1, automaticProviderRetries: 0 });
    expect(reconciledDue.receiptOutcomes).toEqual([expect.objectContaining({ workspaceId, id: afterReceipts.webhookReceipts[0]!.id, status: "published", published: true })]);
    storedPost = await inTenant(() => connection.getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, draft.id)) }));
    expect(storedPost?.status).toBe("published");
    expect(storedPost?.publishedAt).toBeInstanceOf(Date);
    expect(storedPost?.verifiedAt).toBeInstanceOf(Date);
    expect(storedPost?.lastReconciledAt).toBeInstanceOf(Date);
    expect(storedPost?.publicationUrl).toBe("https://social.example.test/posts/postiz-ext-1");
    expect(storedPost?.providerEvidence?.reconciliation).toMatchObject({ provider: "postiz", state: "PUBLISHED", externalCallMade: true });
    expect(scheduleRequests).toBe(1);

    const publishedAt = storedPost!.publishedAt;
    const verifiedAt = storedPost!.verifiedAt;
    providerState = "DRAFT";
    expect(await ownerCaller.social.reconcilePostizPost({ workspaceId, postId: draft.id })).toMatchObject({ status: "published", matched: true, published: false });
    storedPost = await inTenant(() => connection.getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, draft.id)) }));
    expect(storedPost).toMatchObject({ status: "published", publishedAt, verifiedAt });
    expect(storedPost?.providerEvidence?.lastReconciliation).toMatchObject({ state: "DRAFT", published: false, preservedPublication: true });
    expect(scheduleRequests).toBe(1);
    providerState = "PUBLISHED";

    const commercialCounts = async () => inTenant(async () => ({
      performance: (await connection.getDb().select({ id: performanceDaily.id }).from(performanceDaily).where(eq(performanceDaily.workspaceId, workspaceId))).length,
      revenue: (await connection.getDb().select({ id: revenueEvents.id }).from(revenueEvents).where(eq(revenueEvents.workspaceId, workspaceId))).length,
      costs: (await connection.getDb().select({ id: costEvents.id }).from(costEvents).where(eq(costEvents.workspaceId, workspaceId))).length,
    }));
    const beforeAnalytics = await commercialCounts();
    expect(await ownerCaller.social.syncPostizAnalytics({ workspaceId, channelId: channel.id, days: 30 })).toMatchObject({ status: "completed", observations: 1 });
    expect(await ownerCaller.social.syncPostizAnalytics({ workspaceId, channelId: channel.id, postId: draft.id, days: 30 })).toMatchObject({ status: "completed", observations: 1 });
    expect(await commercialCounts()).toEqual(beforeAnalytics);
    const withMetrics = await ownerCaller.social.overview({ workspaceId });
    expect(withMetrics.metrics).toHaveLength(2);
    expect(withMetrics.metrics.find(metric => metric.scopeType === "channel")).toMatchObject({ metricKey: "Followers", metricValue: "12.00000000", aggregation: "latest", notDaily: true, socialPostId: null });
    expect(withMetrics.metrics.find(metric => metric.scopeType === "post")).toMatchObject({ metricKey: "Engagement rate", metricValue: "0.12500000", aggregation: "average", ratio: true, socialPostId: draft.id });

    const list = await ingestionRoutes.request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const tools = (await list.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name);
    expect(tools.filter(tool => tool.startsWith("postiz.") || tool.startsWith("social."))).toEqual(["postiz.list_channels", "social.list_posts", "social.list_metrics"]);
    expect(tools.some(tool => /postiz.*(?:create|write|upload|schedule|publish|delete|execute)/i.test(tool))).toBe(false);
    const mcp = await ingestionRoutes.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${analyticsToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "social.list_metrics", arguments: { workspaceId, limit: 10 } } }),
    });
    expect(mcp.status).toBe(200);
    const mcpBody = await mcp.json() as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(mcpBody.result.content[0]!.text).data).toHaveLength(2);
    const publicPosts = await publicV1Routes.request(`/workspaces/${workspaceId}/social_posts?limit=10`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    expect(publicPosts.status).toBe(200);
    const publicPostBody = await publicPosts.json() as { data: Array<Record<string, unknown>> };
    expect(publicPostBody.data[0]).toMatchObject({ id: draft.id, status: "published", externalPostId: "postiz-ext-1", attemptCount: 1 });
    expect(publicPostBody.data[0]).not.toHaveProperty("providerSettings");
    expect(publicPostBody.data[0]).not.toHaveProperty("providerEvidence");
    expect(publicPostBody.data[0]).not.toHaveProperty("idempotencyKey");
    expect(JSON.stringify(publicPostBody)).not.toContain(credential);
    const publicChannels = await publicV1Routes.request(`/workspaces/${workspaceId}/postiz_channels?limit=10`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    expect(publicChannels.status).toBe(200);
    const publicChannelBody = await publicChannels.json() as { data: Array<Record<string, unknown>> };
    expect(publicChannelBody.data[0]).toMatchObject({ id: channel.id, externalIntegrationId: "integration-1", rules: { items: [{ field: "who", required: true }], tools: ["mentions"] } });
    expect(publicChannelBody.data[0]).not.toHaveProperty("settings");
    expect(publicChannelBody.data[0]).not.toHaveProperty("payloadHash");
    expect(JSON.stringify(publicChannelBody)).not.toContain(credential);

    rejectScheduling = true;
    const failedDraft = await ownerCaller.social.create({
      workspaceId,
      connectionId: saved.id,
      postizChannelId: channel.id,
      body: "A deliberate failed application attempt",
      scheduledFor,
      providerSettings: { who: "brand" },
      idempotencyKey: "postiz-application-failed-0001",
    });
    await reviewerCaller.social.approve({ workspaceId, postId: failedDraft.id });
    expect(await ownerCaller.social.dispatch({ workspaceId, postId: failedDraft.id })).toMatchObject({ status: "failed", idempotent: false });
    expect(scheduleRequests).toBe(2);
    await expect(ownerCaller.social.dispatch({ workspaceId, postId: failedDraft.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(scheduleRequests).toBe(2);

    rejectScheduling = false;
    scheduleResponseState = "DRAFT";
    scheduleResponsePostId = "postiz-draft-1";
    const unexpectedDraft = await ownerCaller.social.create({
      workspaceId,
      connectionId: saved.id,
      postizChannelId: channel.id,
      body: "An unexpected immediate provider draft response",
      scheduledFor,
      providerSettings: { who: "brand" },
      idempotencyKey: "postiz-application-draft-0001",
    });
    await reviewerCaller.social.approve({ workspaceId, postId: unexpectedDraft.id });
    expect(await ownerCaller.social.dispatch({ workspaceId, postId: unexpectedDraft.id })).toMatchObject({ status: "failed", externalPostId: "postiz-draft-1", idempotent: false });
    expect(scheduleRequests).toBe(3);
    const draftResponsePost = await inTenant(() => connection.getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, unexpectedDraft.id)) }));
    expect(draftResponsePost).toMatchObject({ status: "failed", attemptCount: 1, externalCallMade: true, externalPostId: "postiz-draft-1", publishedAt: null, verifiedAt: null });
    expect(draftResponsePost?.providerEvidence?.scheduleResponse).toMatchObject({ responseState: "DRAFT", externalCallMade: true, automaticRetry: false });
    await expect(ownerCaller.social.dispatch({ workspaceId, postId: unexpectedDraft.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(scheduleRequests).toBe(3);
    providerState = "DRAFT";
    providerPostId = "postiz-draft-1";
    const failedReceipt = await socialRoutes.request(`/postiz/webhooks/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ postId: providerPostId, state: providerState }),
    });
    expect(failedReceipt.status).toBe(202);
    const failedReceiptDue = await runDue();
    expect(failedReceiptDue).toMatchObject({ claimed: 0, receiptsClaimed: 1, automaticProviderRetries: 0 });
    expect(failedReceiptDue.receiptOutcomes).toEqual([expect.objectContaining({ workspaceId, status: "failed", published: false })]);
    expect(scheduleRequests).toBe(3);

    const mismatchKey = `workspace-${workspaceId}/postiz-size-mismatch.png`;
    const mismatch = await inTenant(async () => {
      const [created] = await connection.getDb().insert(creatives).values({
        workspaceId,
        ownerId: owner.id,
        title: "Changed media fixture",
        format: "static",
        status: "approved",
        rightsStatus: "cleared",
        storageKey: mismatchKey,
        reviewedBy: reviewer.id,
        reviewedAt: new Date(),
      }).returning();
      await connection.getDb().insert(storedFiles).values({
        workspaceId,
        ownerId: owner.id,
        creativeId: created.id,
        key: mismatchKey,
        fileName: "changed.png",
        size: mediaBytes.byteLength + 1,
        contentType: "image/png",
      });
      return created;
    });
    const blockedDraft = await ownerCaller.social.create({
      workspaceId,
      connectionId: saved.id,
      postizChannelId: channel.id,
      creativeId: mismatch.id,
      body: "Blocked before provider request entry",
      scheduledFor,
      providerSettings: { who: "brand" },
      idempotencyKey: "postiz-application-blocked-0001",
    });
    await reviewerCaller.social.approve({ workspaceId, postId: blockedDraft.id });
    const providerCallsBeforeBlocked = requests.length;
    expect(await ownerCaller.social.dispatch({ workspaceId, postId: blockedDraft.id })).toMatchObject({ status: "blocked", idempotent: false });
    expect(requests).toHaveLength(providerCallsBeforeBlocked);
    const blockedPost = await inTenant(() => connection.getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, blockedDraft.id)) }));
    expect(blockedPost).toMatchObject({ status: "blocked", attemptCount: 1, externalCallMade: false });

    const receipts = await inTenant(() => connection.getDb().select().from(postizWebhookEvents).where(eq(postizWebhookEvents.workspaceId, workspaceId)));
    expect(receipts).toHaveLength(2);
    expect(receipts.find(receipt => receipt.externalPostId === "postiz-ext-1")?.status).toBe("reconciled");
    expect(receipts.find(receipt => receipt.externalPostId === "postiz-draft-1")?.status).toBe("failed");
  }, 120_000);
});
