import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "@db/pg-schema";
import { apiTokens, auditLogs, memberships, performanceDaily } from "@db/pg-schema";
import type { TrpcContext } from "./context";

const originalEnvironment = { ...process.env };
const client = new PGlite();
let server: PGLiteSocketServer;
let owner: User;
let outsider: User;
let workspaceId: number;
let campaignId: number;
let rawToken: string;
let connection: typeof import("./queries/connection");
let identity: typeof import("./queries/identity");
let appRouter: typeof import("./router").appRouter;
let ingestionRoutes: typeof import("./routes/ingestion").ingestionRoutes;
let dashboards: typeof import("@db/pg-schema").dashboards;

function context(user?: User): TrpcContext {
  return {
    req: new Request("http://application.test/api/trpc"),
    resHeaders: new Headers(),
    user,
  };
}

beforeAll(async () => {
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
  ({ ingestionRoutes } = await import("./routes/ingestion"));
  ({ dashboards } = await import("@db/pg-schema"));

  owner = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
    unionId: "integration-owner",
    name: "Integration Owner",
    email: "owner@integration.test",
  }, true)))!;
  outsider = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
    unionId: "integration-outsider",
    name: "Integration Outsider",
    email: "outsider@integration.test",
  }, true)))!;

  const ownerCaller = appRouter.createCaller(context(owner));
  const workspace = await ownerCaller.workspace.create({ name: "PostgreSQL Integration", brandUrl: "" });
  workspaceId = workspace.id;
  const campaign = await ownerCaller.workspace.createCampaign({
    workspaceId,
    name: "Warehouse Search",
    channel: "google",
    ownerId: owner.id,
    dailyBudget: 250,
  });
  campaignId = campaign.id;
  const token = await ownerCaller.token.create({
    workspaceId,
    name: "Integration ingestion",
    scopes: ["metrics:write"],
    expiresInDays: 30,
  });
  rawToken = token.token;
}, 120_000);

afterAll(async () => {
  if (connection) await connection.getPostgresPool().end();
  if (server) await server.stop();
  await client.close();
  process.env = { ...originalEnvironment };
}, 30_000);

describe("PostgreSQL application integration", () => {
  it("provisions camelCase identity records and audits workspace onboarding", async () => {
    expect(owner.unionId).toBe("integration-owner");
    expect(owner.lastSignInAt).toBeInstanceOf(Date);
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const membership = await connection.getDb().query.memberships.findFirst({
        where: eq(memberships.userId, owner.id),
      });
      expect(membership?.role).toBe("owner");
      const audits = await connection.getDb().select().from(auditLogs);
      expect(audits.some((row) => row.action === "workspace.created" && row.entityId === String(workspaceId))).toBe(true);
    });
  });

  it("binds tRPC calls to the requested tenant and rejects non-members", async () => {
    const workspace = await appRouter.createCaller(context(owner)).workspace.get({ workspaceId });
    expect(workspace.id).toBe(workspaceId);
    expect(workspace.role).toBe("owner");
    await expect(appRouter.createCaller(context(outsider)).workspace.get({ workspaceId }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps nested tenant work visible and restores the outer identity context", async () => {
    await connection.withSystemTransaction(owner.id, async () => {
      const nested = await identity.provisionWorkspaceRecord({
        userId: owner.id,
        name: "Nested onboarding",
        slug: "nested-onboarding",
        isDemo: false,
        monthlySpendCap: "1000",
      });
      expect(nested).toBeDefined();
      await connection.withTenantTransaction({ workspaceId: nested!.id, userId: owner.id }, async () => {
        const visible = await connection.getDb().query.workspaces.findFirst({
          where: (table, { eq: equals }) => equals(table.id, nested!.id),
        });
        expect(visible?.name).toBe("Nested onboarding");
      });
      const restoredIdentity = await connection.getDb().query.users.findFirst({
        where: (table, { eq: equals }) => equals(table.id, owner.id),
      });
      expect(restoredIdentity?.unionId).toBe("integration-owner");
    });
  });

  it("authenticates scoped ingestion and updates token usage in the tenant transaction", async () => {
    const response = await ingestionRoutes.request("/metrics", {
      method: "POST",
      headers: { authorization: `Bearer ${rawToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId,
        campaignId,
        rows: [{
          date: "2026-11-01",
          spend: 125.5,
          revenue: 500,
          ltvRevenue: 575,
          impressions: 10000,
          clicks: 400,
          conversions: 20,
        }],
      }),
    });
    expect(response.status).toBe(200);
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const facts = await connection.getDb().select().from(performanceDaily);
      expect(facts).toHaveLength(1);
      expect(facts[0]?.spend).toBe("125.50");
      const token = await connection.getDb().query.apiTokens.findFirst({
        where: eq(apiTokens.tokenHash, (await import("./token-auth")).hashToken(rawToken)),
      });
      expect(token?.lastUsedAt).toBeInstanceOf(Date);
    });
  });

  it("discovers a published dashboard then reads only its tenant analytics", async () => {
    const token = "integrationpublishedtoken0000001";
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().insert(dashboards).values({
        workspaceId,
        ownerId: owner.id,
        title: "Published integration view",
        config: { range: 7 },
        visibility: "published",
        publishToken: token,
      });
      await connection.getDb().insert(performanceDaily).values({
        workspaceId,
        campaignId,
        ownerId: owner.id,
        date: yesterday,
        spend: "40.00",
        platformRevenue: "120.00",
        impressions: 1000,
        clicks: 50,
        conversions: "4.00",
        source: "api",
      });
    });
    const result = await appRouter.createCaller(context()).data.embed({ token });
    expect(result.workspace.name).toBe("PostgreSQL Integration");
    expect(result.dashboard.workspaceId).toBe(workspaceId);
    expect(result.analytics.totals.spend).toBe(40);
    expect(result.analytics.totals.revenue).toBe(0);
    expect(result.analytics.campaigns[0]?.campaign.id).toBe(campaignId);
  });

  it("bootstraps the complete public demo and serves its PostgreSQL analytics", async () => {
    const publicCaller = appRouter.createCaller(context());
    const bootstrap = await publicCaller.workspace.bootstrap();
    expect(bootstrap.workspaces[0]?.name).toBe("Northstar Demo");
    expect(bootstrap.readOnlyDemo).toBe(true);
    const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const analytics = await publicCaller.data.overview({
      workspaceId: bootstrap.activeWorkspaceId,
      start,
      end,
    });
    expect(analytics.totals.spend).toBeGreaterThan(0);
    expect(analytics.totals.revenue).toBeGreaterThan(0);
    expect(analytics.campaigns.length).toBe(6);
  }, 120_000);
});
