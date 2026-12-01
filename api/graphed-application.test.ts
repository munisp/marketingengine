import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { connectorDeadLetters, connectorRecords, storedFiles, syncRuns, type User } from "@db/pg-schema";
import type { TrpcContext } from "./context";

const originalEnvironment = { ...process.env };
const client = new PGlite();
let server: PGLiteSocketServer;
let connection: typeof import("./queries/connection");
let identity: typeof import("./queries/identity");
let appRouter: typeof import("./router").appRouter;
let publicV1Routes: typeof import("./routes/public-v1").publicV1Routes;
let ingestionRoutes: typeof import("./routes/ingestion").ingestionRoutes;
let collaborationRoutes: typeof import("./routes/collaboration").collaborationRoutes;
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

beforeAll(async () => {
  process.env.TENANT_CREDENTIAL_KEY = Buffer.alloc(32, 23).toString("base64");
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
  ({ publicV1Routes } = await import("./routes/public-v1"));
  ({ ingestionRoutes } = await import("./routes/ingestion"));
  ({ collaborationRoutes } = await import("./routes/collaboration"));
  owner = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({ unionId: "graphed-owner", name: "Graphed Owner", email: "owner@graphed.test" }, true)))!;
  reviewer = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({ unionId: "graphed-reviewer", name: "Graphed Reviewer", email: "reviewer@graphed.test" }, true)))!;
  const ownerCaller = appRouter.createCaller(context(owner));
  const workspace = await ownerCaller.workspace.create({ name: "Graphed Capability Integration", brandUrl: "" });
  workspaceId = workspace.id;
  const invitation = await ownerCaller.workspace.invite({ workspaceId, email: reviewer.email!, role: "admin" });
  await appRouter.createCaller(context(reviewer)).workspace.acceptInvitation({ token: invitation.token });
  analyticsToken = (await ownerCaller.token.create({ workspaceId, name: "Graphed read token", scopes: ["analytics:read"], expiresInDays: 1 })).token;
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.SLACK_SIGNING_SECRET;
});

afterAll(async () => {
  if (connection) await connection.getPostgresPool().end();
  if (server) await server.stop();
  await client.close();
  process.env = { ...originalEnvironment };
}, 30_000);

describe("managed GA4 and Shopify application synchronization", () => {
  it("persists normalized GA4 records, quarantines drift, deduplicates reruns and overlaps the cursor", async () => {
    const caller = appRouter.createCaller(context(owner));
    const saved = await caller.connectivity.saveDirectCredential({
      workspaceId,
      provider: "ga4",
      accountName: "Integration GA4",
      externalAccountId: "123456789",
      credential: "ga4-integration-token",
      credentialKind: "access_token",
    });
    const requests: Array<{ url: string; body: Record<string, unknown>; authorization?: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(input), body, authorization: (init?.headers as Record<string, string> | undefined)?.authorization });
      const dimensions = body.dimensions as Array<{ name: string }>;
      const second = dimensions[1]?.name === "sessionSourceMedium" ? "google / organic" : "/landing";
      return new Response(JSON.stringify({
        rowCount: 2,
        rows: [
          { dimensionValues: [{ value: "20261130" }, { value: second }], metricValues: [{ value: "10" }, { value: "8" }, { value: "1" }] },
          { dimensionValues: [{ value: "invalid" }, { value: second }], metricValues: [{ value: "1" }, { value: "1" }, { value: "0" }] },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = await caller.connectivity.syncNow({ workspaceId, connectionId: saved.id, mode: "backfill", idempotencyKey: "ga4-backfill-0001" });
    expect(first).toMatchObject({ status: "completed", rowsRead: 4, rowsWritten: 2, externalCallMade: true, idempotent: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requests.every(request => request.url === "https://analyticsdata.googleapis.com/v1beta/properties/123456789:runReport" && request.authorization === "Bearer ga4-integration-token")).toBe(true);
    const repeated = await caller.connectivity.syncNow({ workspaceId, connectionId: saved.id, mode: "backfill", idempotencyKey: "ga4-backfill-0001" });
    expect(repeated.idempotent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstRun = await inTenant(() => connection.getDb().query.syncRuns.findFirst({ where: and(eq(syncRuns.workspaceId, workspaceId), eq(syncRuns.id, first.runId)) }));
    expect(firstRun?.cursor?.ga4Through).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(firstRun?.sourceRows).toBe(4);
    const secondRun = await caller.connectivity.syncNow({ workspaceId, connectionId: saved.id, mode: "incremental", idempotencyKey: "ga4-incremental-0001" });
    expect(secondRun).toMatchObject({ status: "completed", rowsRead: 4, rowsWritten: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const through = String(firstRun?.cursor?.ga4Through);
    const expectedStart = new Date(Date.parse(`${through}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
    expect((requests[2]?.body.dateRanges as Array<{ startDate: string }>)[0]?.startDate).toBe(expectedStart);
    const records = await inTenant(() => connection.getDb().select().from(connectorRecords).where(and(eq(connectorRecords.workspaceId, workspaceId), eq(connectorRecords.connectionId, saved.id))));
    expect(records).toHaveLength(2);
    const deadLetters = await inTenant(() => connection.getDb().select().from(connectorDeadLetters).where(and(eq(connectorDeadLetters.workspaceId, workspaceId), eq(connectorDeadLetters.connectionId, saved.id))));
    expect(deadLetters).toHaveLength(4);
    expect(deadLetters.every(item => item.reason.includes("schema drift"))).toBe(true);
  }, 60_000);

  it("follows bounded Shopify cursor pages and stores orders and refunds without contact PII", async () => {
    const caller = appRouter.createCaller(context(owner));
    const saved = await caller.connectivity.saveDirectCredential({
      workspaceId,
      provider: "shopify",
      accountName: "Integration Shopify",
      credential: "shopify-integration-token",
      credentialKind: "access_token",
      shop: "integration-store.myshopify.com",
    });
    const next = "https://integration-store.myshopify.com/admin/api/2026-10/orders.json?page_info=second-cursor&limit=250";
    const responses = [
      new Response(JSON.stringify({ orders: [{
        id: 5001, created_at: "2026-11-30T10:00:00Z", updated_at: "2026-11-30T11:00:00Z", currency: "NGN", total_price: "10000.00", financial_status: "paid",
        customer: { id: 91, email: "customer@private.test", phone: "+2348000000000" },
        refunds: [{ id: 6001, created_at: "2026-12-01T08:00:00Z", note: "Returned" }],
      }] }), { status: 200, headers: { "content-type": "application/json", link: `<${next}>; rel="next"` } }),
      new Response(JSON.stringify({ orders: [{ id: 5002, created_at: "2026-12-01T09:00:00Z", currency: "NGN", total_price: "20000.00", customer: { id: 92, email: "other@private.test" } }] }), { status: 200, headers: { "content-type": "application/json" } }),
    ];
    const fetchMock = vi.fn(async () => responses.shift() ?? new Response("unexpected page", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await caller.connectivity.syncNow({ workspaceId, connectionId: saved.id, mode: "backfill", idempotencyKey: "shopify-backfill-0001" });
    expect(result).toMatchObject({ status: "completed", rowsRead: 2, rowsWritten: 3, externalCallMade: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(firstUrl).toContain("https://integration-store.myshopify.com/admin/api/");
    expect(firstUrl).toContain("updated_at_min=");
    expect(firstUrl).toContain("updated_at_max=");
    expect(firstInit.headers).toMatchObject({ "x-shopify-access-token": "shopify-integration-token" });
    const records = await inTenant(() => connection.getDb().select().from(connectorRecords).where(and(eq(connectorRecords.workspaceId, workspaceId), eq(connectorRecords.connectionId, saved.id))));
    expect(records.map(record => record.recordKind).sort()).toEqual(["shopify_order", "shopify_order", "shopify_refund"]);
    expect(JSON.stringify(records)).not.toContain("customer@private.test");
    expect(JSON.stringify(records)).not.toContain("other@private.test");
    expect(JSON.stringify(records)).not.toContain("+2348000000000");
  }, 60_000);
});

describe("stable REST, MCP and tool-run application contracts", () => {
  it("shares scoped tenant reads, date filters and redaction across REST and MCP", async () => {
    const caller = appRouter.createCaller(context(owner));
    for (const observation of [
      { sourceReference: "observation-november", observedAt: "2026-11-15T12:00:00.000Z" },
      { sourceReference: "observation-december", observedAt: "2026-12-01T12:00:00.000Z" },
    ]) {
      await caller.intelligence.recordObservation({
        workspaceId, kind: "competitive_seo", subject: "example.test", source: "integration_export", query: "warehouse roi",
        metrics: { referringDomains: 4 }, evidence: { accessToken: "must-be-redacted", provider: "export" }, ...observation,
      });
    }
    const duplicate = await caller.intelligence.recordObservation({
      workspaceId, kind: "competitive_seo", subject: "changed", source: "integration_export", sourceReference: "observation-november",
      observedAt: "2026-11-15T12:00:00.000Z", metrics: { referringDomains: 99 }, evidence: {},
    });
    expect(duplicate.imported).toBe(false);
    await caller.platform.saveMemory({ workspaceId, key: "workspace:goal", content: "Inspect attributed revenue.", visibility: "workspace" });
    await caller.platform.saveMemory({ workspaceId, key: "owner:private", content: "Owner-only planning note.", visibility: "private" });
    const credential = await caller.connectivity.saveDirectCredential({ workspaceId, provider: "hubspot", accountName: "Read-redaction HubSpot", credential: "hubspot-integration-secret", credentialKind: "access_token" });
    const response = await publicV1Routes.request(`/workspaces/${workspaceId}/observations?kind=competitive_seo&start=2026-11-01&end=2026-11-30&limit=10`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-marketing-api-version")).toBe("2026-12-01");
    const body = await response.json() as { apiVersion: string; data: Array<Record<string, unknown>>; tokenId?: number; userId?: number };
    expect(body.apiVersion).toBe("2026-12-01");
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.sourceReference).toBe("observation-november");
    expect(JSON.stringify(body)).not.toContain("must-be-redacted");
    expect(body).not.toHaveProperty("tokenId");
    expect(body).not.toHaveProperty("userId");
    const invalidKind = await publicV1Routes.request(`/workspaces/${workspaceId}/observations?kind=other`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    expect(invalidKind.status).toBe(400);
    const connections = await publicV1Routes.request(`/workspaces/${workspaceId}/connections`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    const connectionBody = await connections.text();
    expect(connections.status).toBe(200);
    expect(connectionBody).toContain(`"id":${credential.id}`);
    expect(connectionBody).not.toContain("hubspot-integration-secret");
    expect(connectionBody).not.toContain("ciphertext");
    const writeOnly = (await caller.token.create({ workspaceId, name: "Write only", scopes: ["metrics:write"] })).token;
    const wrongScope = await publicV1Routes.request(`/workspaces/${workspaceId}/analytics`, { headers: { authorization: `Bearer ${writeOnly}` } });
    expect(wrongScope.status).toBe(401);
    const wrongWorkspace = await publicV1Routes.request(`/workspaces/${workspaceId + 1000}/analytics`, { headers: { authorization: `Bearer ${analyticsToken}` } });
    expect(wrongWorkspace.status).toBe(401);

    const list = await ingestionRoutes.request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
    const tools = (await list.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name);
    expect(tools).toEqual(expect.arrayContaining(["warehouse.explore_schema", "warehouse.query", "warehouse.list_sync_runs", "warehouse.list_connections", "platform.list_capabilities", "intelligence.list_observations", "workspace.recall"]));
    expect(tools.some(tool => /sql|execute|write/i.test(tool))).toBe(false);
    const mcp = await ingestionRoutes.request("/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${analyticsToken}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "intelligence.list_observations", arguments: { workspaceId, kind: "competitive_seo", start: "2026-11-01", end: "2026-11-30", limit: 10 } } }) });
    expect(mcp.status).toBe(200);
    const mcpBody = await mcp.json() as { result: { content: Array<{ text: string }> } };
    const mcpData = JSON.parse(mcpBody.result.content[0]!.text) as { data: unknown[] };
    expect(mcpData.data).toHaveLength(1);
    const invalidMcp = await ingestionRoutes.request("/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${analyticsToken}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "intelligence.list_observations", arguments: { workspaceId, kind: "other" } } }) });
    expect(invalidMcp.status).toBe(400);
    const deniedMcp = await ingestionRoutes.request("/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${writeOnly}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "workspace.recall", arguments: { workspaceId } } }) });
    expect(deniedMcp.status).toBe(401);
  }, 60_000);

  it("separates estimated and unpriced tool evidence and rejects idempotency conflicts", async () => {
    const caller = appRouter.createCaller(context(owner));
    const input = { workspaceId, toolName: "warehouse.explore_schema", input: {}, idempotencyKey: "tool-estimate-0001" };
    const first = await caller.tool.execute({ ...input, estimate: { amount: 1.25, currency: "USD", basis: "Integration estimate only", source: "test-pricing-evidence" } });
    expect(first.cost).toMatchObject({ semantics: "estimated", estimated: { amount: 1.25, currency: "USD" }, providerReported: null, platformCharge: null });
    const replay = await caller.tool.execute({ ...input, estimate: { amount: 1.25, currency: "USD", basis: "Integration estimate only", source: "test-pricing-evidence" } });
    expect(replay.idempotent).toBe(true);
    await expect(caller.tool.execute({ ...input, estimate: { amount: 2, currency: "USD", basis: "Changed estimate only", source: "test-pricing-evidence" } })).rejects.toMatchObject({ code: "CONFLICT" });
    await caller.tool.execute({ workspaceId, toolName: "warehouse.explore_schema", input: {}, idempotencyKey: "tool-unpriced-0001" });
    const runs = (await caller.tool.runs({ workspaceId })).filter(run => run.idempotencyKey?.startsWith("tool-"));
    expect(runs).toHaveLength(2);
    expect(runs.find(run => run.idempotencyKey === "tool-unpriced-0001")).toMatchObject({ cost: null, costSemantics: "unpriced", estimatedCost: null, providerReportedCost: null, platformCharge: null, costCurrency: null });
    expect(runs.find(run => run.idempotencyKey === "tool-estimate-0001")).toMatchObject({ cost: null, costSemantics: "estimated", estimatedCost: "1.25000000", providerReportedCost: null, platformCharge: null, costCurrency: "USD" });
  });
});

describe("collaboration, memory, creative and runtime application contracts", () => {
  it("enforces private-memory visibility and verifies signed Slack team binding", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    await ownerCaller.platform.saveMemory({ workspaceId, key: "workspace:goal", content: "Inspect attributed revenue.", visibility: "workspace" });
    await ownerCaller.platform.saveMemory({ workspaceId, key: "owner:private", content: "Owner-only planning note.", visibility: "private" });
    const ownerOverview = await ownerCaller.platform.overview({ workspaceId });
    const reviewerOverview = await reviewerCaller.platform.overview({ workspaceId });
    expect(ownerOverview.memories.some(memory => memory.memoryKey === "owner:private")).toBe(true);
    expect(reviewerOverview.memories.some(memory => memory.memoryKey === "owner:private")).toBe(false);
    expect(reviewerOverview.memories.some(memory => memory.memoryKey === "workspace:goal")).toBe(true);
    await ownerCaller.platform.installPlugin({ workspaceId, pluginKey: "slack-readonly", externalAccountId: "TGRAPHED" });
    process.env.SLACK_SIGNING_SECRET = "slack-integration-signing-secret";
    const raw = new URLSearchParams({ team_id: "TGRAPHED", user_id: "UOWNER", text: "remember workspace:goal" }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac("sha256", process.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${raw}`).digest("hex")}`;
    const slackRequest = () => collaborationRoutes.request("/slack/commands", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature }, body: raw });
    const response = await slackRequest();
    expect(response.status).toBe(200);
    const body = await response.json() as { response_type: string; text: string };
    expect(body).toEqual({ response_type: "ephemeral", text: "Inspect attributed revenue." });
    const after = await ownerCaller.platform.overview({ workspaceId });
    const audit = after.collaborationQueries.find(query => query.query === "remember workspace:goal");
    expect(audit?.evidence).toMatchObject({ signatureVerified: true, readOnly: true, type: "workspace_memory" });
    expect(audit?.externalActorHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(audit)).not.toContain("UOWNER");
    const installation = after.installations.find(plugin => plugin.pluginKey === "slack-readonly");
    await ownerCaller.platform.togglePlugin({ workspaceId, pluginId: installation!.id, enabled: false });
    const disabledResponse = await slackRequest();
    expect(disabledResponse.status, await disabledResponse.text()).toBe(403);
  }, 60_000);

  it("validates owned creative assets and persists only reviewed runtime and resource desired state", async () => {
    const caller = appRouter.createCaller(context(owner));
    await expect(caller.platform.createBatch({ workspaceId, name: "Missing asset batch", sourceAssetKeys: ["workspace/missing.mp4"], variations: 2 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await inTenant(() => connection.getDb().insert(storedFiles).values({ workspaceId, ownerId: owner.id, key: `workspace-${workspaceId}/source.mp4`, fileName: "source.mp4", size: 1000, contentType: "video/mp4" }));
    const batch = await caller.platform.createBatch({ workspaceId, name: "Reviewed source batch", sourceAssetKeys: [`workspace-${workspaceId}/source.mp4`], variations: 2 });
    expect(batch).toMatchObject({ status: "ready", externalCallMade: false });
    const script = "Our warehouse shows marketing cost and attributed revenue for every business owner.";
    const qa = await caller.platform.transcriptQa({ workspaceId, batchId: batch.id, expectedScript: script, transcript: script });
    expect(qa).toMatchObject({ status: "completed", externalCallMade: false });
    expect(qa.qaResult.status).toBe("passed");
    await expect(caller.platform.planRuntime({ workspaceId, templateKey: "connector-sync", configuration: { apiKey: "not-allowed" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.platform.planRuntime({ workspaceId, templateKey: "unreviewed-image", configuration: {} })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const runtime = await caller.platform.planRuntime({ workspaceId, templateKey: "connector-sync", configuration: { region: "eu" } });
    expect(runtime.externalCallMade).toBe(false);
    expect(runtime.deployment).toMatchObject({ status: "planned", externalCallMade: false });
    expect(runtime.deployment.sandboxPolicy).toMatchObject({ arbitraryCode: false, automaticRetries: 0 });
    const resource = await caller.platform.requestResource({ workspaceId, kind: "postgres", name: "integration-postgres", desiredState: { region: "eu" } });
    expect(resource.resource).toMatchObject({ status: "requested", observedState: { provisionerContacted: false } });
    expect(resource.note).toContain("No managed infrastructure was provisioned");
  });
});
