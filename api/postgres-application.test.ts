import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { User } from "@db/pg-schema";
import { apiTokens, auditLogs, campaigns, memberships, performanceDaily, prospects, revenueEvents, seoMetricsDaily, seoProjects, toolRuns } from "@db/pg-schema";
import { getDomainBlueprint, marketCatalog } from "@contracts/market-catalog";
import { growthStepId, recommendedGrowthGuides } from "@contracts/growth-catalog";
import type { TrpcContext } from "./context";

const originalEnvironment = { ...process.env };
const client = new PGlite();
let server: PGLiteSocketServer;
let owner: User;
let outsider: User;
let reviewer: User;
let workspaceId: number;
let campaignId: number;
let rawToken: string;
let connection: typeof import("./queries/connection");
let identity: typeof import("./queries/identity");
let appRouter: typeof import("./router").appRouter;
let ingestionRoutes: typeof import("./routes/ingestion").ingestionRoutes;
let seoSchedulerRoutes: typeof import("./routes/seo-scheduler").seoSchedulerRoutes;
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
  ({ seoSchedulerRoutes } = await import("./routes/seo-scheduler"));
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
  reviewer = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
    unionId: "integration-reviewer",
    name: "Integration Reviewer",
    email: "reviewer@integration.test",
  }, true)))!;

  const ownerCaller = appRouter.createCaller(context(owner));
  const workspace = await ownerCaller.workspace.create({ name: "PostgreSQL Integration", brandUrl: "" });
  workspaceId = workspace.id;
  await ownerCaller.workspace.invite({ workspaceId, email: reviewer.email!, role: "admin" });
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

  it("runs the SEO lifecycle with tenant isolation, second-person review and measured returns", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const created = await ownerCaller.seo.createProject({
      workspaceId,
      title: "Search measurement guide",
      targetQuery: "marketing measurement",
      targetPage: "https://integration.test/measurement",
      audience: "Marketing operators reconciling organic search returns",
      searchIntent: "informational",
    });
    const draft = "A human-reviewed measurement guide with sufficient substantive content for the editorial workflow and explicit evidence boundaries.";
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().update(seoProjects).set({ brief: { source: "integration_fixture", evidenceNeeded: [] } }).where(eq(seoProjects.id, created.id));
    });
    await ownerCaller.seo.saveProject({ workspaceId, projectId: created.id, draft, status: "in_review" });
    await expect(ownerCaller.seo.reviewProject({ workspaceId, projectId: created.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.seo.reviewProject({ workspaceId, projectId: created.id, decision: "published" });
    await ownerCaller.seo.recordOutcomes({ workspaceId, rows: [{ date: "2026-11-01", page: "https://integration.test/measurement", conversions: 4, revenue: 800 }] });
    await ownerCaller.seo.recordCost({ workspaceId, projectId: created.id, date: "2026-11-01", provider: "Integration editorial", category: "content", amount: 200, externalEventId: "seo-integration-cost-1" });
    const overview = await ownerCaller.seo.overview({ workspaceId, start: "2026-11-01", end: "2026-11-01" });
    expect(overview.totals.conversions).toBe(4);
    expect(overview.totals.revenue).toBe(800);
    expect(overview.totals.cost).toBe(200);
    expect(overview.totals.roi).toBe(3);
    expect(overview.projects[0]?.project.status).toBe("published");
    expect(overview.projects[0]?.project.reviewedBy).toBe(reviewer.id);
    await expect(appRouter.createCaller(context(outsider)).seo.overview({ workspaceId, start: "2026-11-01", end: "2026-11-01" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces independent video rights review and records blocked media without external success", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const created = await ownerCaller.video.create({ workspaceId, title: "Measurement explainer", sourceContent: "An approved source article explaining warehouse measurement, organic search outcomes and content costs.", aspectRatio: "9:16" });
    const storyboard = { scenes: [{ number: 1, visual: "Measurement ledger", narration: "Measure before generating.", rightsNote: "Original source" }] };
    await ownerCaller.video.save({ workspaceId, projectId: created.id, storyboard, status: "in_review" });
    await expect(ownerCaller.video.review({ workspaceId, projectId: created.id, decision: "approved", rightsStatus: "cleared" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.video.review({ workspaceId, projectId: created.id, decision: "approved", rightsStatus: "cleared" });
    const previous = { key: process.env.KIE_API_KEY, image: process.env.KIE_IMAGE_API_URL };
    delete process.env.KIE_API_KEY;
    delete process.env.KIE_IMAGE_API_URL;
    try {
      const idempotencyKey = crypto.randomUUID();
      const first = await ownerCaller.video.startRun({ workspaceId, projectId: created.id, stage: "image", prompt: "Original measurement diagram", idempotencyKey });
      expect(first.run?.status).toBe("blocked");
      expect(first.run?.externalCallMade).toBe(false);
      expect(first.run?.externalRunId).toBeNull();
      const repeated = await ownerCaller.video.startRun({ workspaceId, projectId: created.id, stage: "image", prompt: "Original measurement diagram", idempotencyKey });
      expect(repeated.reused).toBe(true);
      expect(repeated.run?.id).toBe(first.run?.id);
      await expect(reviewerCaller.video.complete({ workspaceId, projectId: created.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      if (previous.key === undefined) delete process.env.KIE_API_KEY; else process.env.KIE_API_KEY = previous.key;
      if (previous.image === undefined) delete process.env.KIE_IMAGE_API_URL; else process.env.KIE_IMAGE_API_URL = previous.image;
    }
    await expect(appRouter.createCaller(context(outsider)).video.list({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces permissioned outbound review, opt-out and honest Resend status", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const imported = await ownerCaller.growth.importProspects({ workspaceId, rows: [{
      fullName: "Integration Prospect",
      profileUrl: "https://www.linkedin.com/in/integration-prospect",
      company: "Integration Ltd",
      businessEmail: "prospect@integration.test",
      engagementType: "manual",
      sourceUrl: "https://integration.test/source",
      permissionBasis: "consent",
    }] });
    expect(imported.rows).toBe(1);
    const list = await ownerCaller.growth.list({ workspaceId });
    const prospect = list.prospects.find((row) => row.fullName === "Integration Prospect")!;
    const previousApollo = process.env.APOLLO_API_KEY;
    delete process.env.APOLLO_API_KEY;
    try {
      const enrichment = await ownerCaller.growth.enrich({ workspaceId, prospectId: prospect.id });
      expect(enrichment.status).toBe("blocked");
    } finally {
      if (previousApollo === undefined) delete process.env.APOLLO_API_KEY; else process.env.APOLLO_API_KEY = previousApollo;
    }
    const drafted = await ownerCaller.growth.createMessage({ workspaceId, prospectId: prospect.id, subject: "Measurement workflow", body: "A relevant business note about your measurement workflow and a possible exchange of operational notes." });
    await ownerCaller.growth.updateMessage({ workspaceId, messageId: drafted.id, subject: "Measurement workflow", body: "A relevant business note about your measurement workflow and a possible exchange of operational notes.", submit: true });
    await expect(ownerCaller.growth.reviewMessage({ workspaceId, messageId: drafted.id, decision: "approved" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.growth.reviewMessage({ workspaceId, messageId: drafted.id, decision: "approved" });
    const previousResend = { key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL };
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    try {
      const sent = await ownerCaller.growth.sendMessage({ workspaceId, messageId: drafted.id });
      expect(sent.status).toBe("blocked");
      const afterSend = await ownerCaller.growth.list({ workspaceId });
      const message = afterSend.messages.find((row) => row.message.id === drafted.id)?.message;
      expect(message?.externalCallMade).toBe(false);
      expect(message?.externalMessageId).toBeNull();
    } finally {
      if (previousResend.key === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previousResend.key;
      if (previousResend.from === undefined) delete process.env.RESEND_FROM_EMAIL; else process.env.RESEND_FROM_EMAIL = previousResend.from;
    }
    await ownerCaller.growth.unsubscribe({ workspaceId, prospectId: prospect.id });
    await expect(ownerCaller.growth.sendMessage({ workspaceId, messageId: drafted.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(appRouter.createCaller(context(outsider)).growth.list({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("records a blocked Search Console sync without claiming an external call", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    await ownerCaller.workspace.configureConnection({ workspaceId, provider: "search_console", accountName: "Integration property", externalAccountId: "https://integration.test/", access: "read" });
    const previousToken = process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
    delete process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
    try {
      const result = await ownerCaller.seo.sync({ workspaceId, start: "2026-11-01", end: "2026-11-01" });
      expect(result.status).toBe("blocked");
      expect(result.rows).toBe(0);
      expect(result.message).toContain("No external request was made");
    } finally {
      if (previousToken === undefined) delete process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
      else process.env.SEARCH_CONSOLE_ACCESS_TOKEN = previousToken;
    }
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

  it("keeps validate-only and unconnected execution free of external calls", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const validated = await ownerCaller.approval.create({
      workspaceId,
      campaignId,
      title: "Validate a budget without provider execution",
      actionType: "budget_change",
      rationale: "Warehouse evidence supports validation only; no provider call is intended.",
      payload: { dailyBudget: 275 },
      riskLevel: "low",
      spendImpact: 25,
      validateOnly: true,
    });
    await reviewerCaller.approval.review({ workspaceId, approvalId: validated.id, decision: "approved" });
    await expect(reviewerCaller.approval.execute({ workspaceId, approvalId: validated.id })).resolves.toMatchObject({ status: "validated", externalCallMade: false });

    const blocked = await ownerCaller.approval.create({
      workspaceId,
      campaignId,
      title: "Block an unconnected campaign mutation",
      actionType: "campaign_pause",
      rationale: "This execution-capable proposal must stop because no provider connection exists.",
      payload: { status: "paused" },
      riskLevel: "medium",
      spendImpact: 0,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({ workspaceId, approvalId: blocked.id, decision: "approved" });
    await expect(reviewerCaller.approval.execute({ workspaceId, approvalId: blocked.id })).resolves.toMatchObject({ status: "blocked", externalCallMade: false });
  });

  it("dispatches a real Meta read contract and persists accurate provenance", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const connectionRecord = await ownerCaller.workspace.configureConnection({
      workspaceId,
      provider: "meta",
      accountName: "Integration Meta account",
      externalAccountId: "123456",
      access: "read",
    });
    process.env.META_ACCESS_TOKEN = "test-only-router-token";
    process.env.META_API_VERSION = "v23.0";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ campaign_id: "42", spend: "10.00" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await ownerCaller.tool.execute({
        workspaceId,
        toolName: "meta.get_insights",
        input: { connectionId: connectionRecord.id, start: "2026-11-01", end: "2026-11-02" },
      });
      expect(result).toMatchObject({ status: "completed", externalCallMade: true });
      expect(result.output.rowCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const run = await connection.getDb().query.toolRuns.findFirst({ where: eq(toolRuns.id, result.id) });
        expect(run?.externalCallMade).toBe(true);
      });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.META_ACCESS_TOKEN;
      delete process.env.META_API_VERSION;
    }
  });

  it("executes an approved Meta budget once and updates the local registry only after acceptance", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const connectionRecord = await ownerCaller.workspace.configureConnection({
      workspaceId,
      provider: "meta",
      accountName: "Integration Meta writer",
      externalAccountId: "123456",
      access: "write",
    });
    const created = await ownerCaller.workspace.createCampaign({ workspaceId, name: "Approval Adapter Campaign", channel: "meta", ownerId: owner.id, dailyBudget: 100 });
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().update(campaigns).set({ connectionId: connectionRecord.id, externalId: "42" })
        .where(and(eq(campaigns.id, created.id), eq(campaigns.workspaceId, workspaceId)));
    });
    const proposal = await ownerCaller.approval.create({
      workspaceId,
      campaignId: created.id,
      title: "Execute the approved provider budget",
      actionType: "budget_change",
      rationale: "Warehouse evidence and independent review authorize this deliberate provider mutation.",
      payload: { dailyBudget: 90 },
      riskLevel: "medium",
      spendImpact: -10,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({ workspaceId, approvalId: proposal.id, decision: "approved" });
    process.env.META_ACCESS_TOKEN = "test-only-router-token";
    process.env.META_API_VERSION = "v23.0";
    process.env.META_WRITE_ENABLED = "true";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(reviewerCaller.approval.execute({ workspaceId, approvalId: proposal.id })).resolves.toMatchObject({ status: "executed", externalCallMade: true });
      await expect(reviewerCaller.approval.execute({ workspaceId, approvalId: proposal.id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const campaign = await connection.getDb().query.campaigns.findFirst({ where: eq(campaigns.id, created.id) });
        expect(campaign?.dailyBudget).toBe("90.00");
      });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.META_ACCESS_TOKEN;
      delete process.env.META_API_VERSION;
      delete process.env.META_WRITE_ENABLED;
    }
  });

  it("records the Google budget lookup as an external call when no budget resource is returned", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const connectionRecord = await ownerCaller.workspace.configureConnection({
      workspaceId,
      provider: "google_ads",
      accountName: "Integration Google writer",
      externalAccountId: "123-456-7890",
      access: "write",
    });
    const created = await ownerCaller.workspace.createCampaign({ workspaceId, name: "Google Lookup Provenance Campaign", channel: "google", ownerId: owner.id, dailyBudget: 100 });
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().update(campaigns).set({ connectionId: connectionRecord.id, externalId: "42" })
        .where(and(eq(campaigns.id, created.id), eq(campaigns.workspaceId, workspaceId)));
    });
    const proposal = await ownerCaller.approval.create({
      workspaceId,
      campaignId: created.id,
      title: "Verify Google lookup provenance",
      actionType: "budget_change",
      rationale: "The mocked lookup must be recorded even when it returns no mutable budget resource.",
      payload: { dailyBudget: 90 },
      riskLevel: "medium",
      spendImpact: -10,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({ workspaceId, approvalId: proposal.id, decision: "approved" });
    process.env.GOOGLE_ADS_ACCESS_TOKEN = "test-only-router-google-token";
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-only-router-developer-token";
    process.env.GOOGLE_ADS_API_VERSION = "v20";
    process.env.GOOGLE_ADS_WRITE_ENABLED = "true";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(reviewerCaller.approval.execute({ workspaceId, approvalId: proposal.id })).resolves.toMatchObject({
        status: "failed",
        externalCallMade: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const campaign = await connection.getDb().query.campaigns.findFirst({ where: eq(campaigns.id, created.id) });
        expect(campaign?.dailyBudget).toBe("100.00");
        const audit = await connection.getDb().query.auditLogs.findFirst({
          where: and(eq(auditLogs.action, "approval.execution_failed"), eq(auditLogs.entityId, String(proposal.id))),
        });
        expect(audit?.metadata).toMatchObject({ externalCallMade: true });
      });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.GOOGLE_ADS_ACCESS_TOKEN;
      delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
      delete process.env.GOOGLE_ADS_API_VERSION;
      delete process.env.GOOGLE_ADS_WRITE_ENABLED;
    }
  });

  it("blocks TypeSafe without credentials and enforces suppression before any decision request", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const imported = await ownerCaller.growth.importProspects({ workspaceId, rows: [{
      fullName: "Decision Suppressed Contact", profileUrl: "https://integration.test/decision-suppressed",
      engagementType: "manual", sourceUrl: "https://integration.test/source", permissionBasis: "consent",
    }] });
    expect(imported.rows).toBe(1);
    const growth = await ownerCaller.growth.list({ workspaceId });
    const prospect = growth.prospects.find((row) => row.fullName === "Decision Suppressed Contact")!;
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().update(prospects).set({ status: "unsubscribed" }).where(eq(prospects.id, prospect.id));
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const previousKey = process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_API_KEY;
    try {
      const missing = await ownerCaller.decision.run({ workspaceId, useCase: "kimi_routing", text: "Draft an evidence-bound summary", idempotencyKey: crypto.randomUUID() });
      expect(missing.run.status).toBe("blocked");
      expect(missing.run.externalCallMade).toBe(false);
      const suppressed = await ownerCaller.decision.run({ workspaceId, useCase: "engager_triage", subjectId: prospect.id, text: "Please contact me", idempotencyKey: crypto.randomUUID() });
      expect(suppressed.run.status).toBe("blocked");
      expect(suppressed.run.deterministicResult).toMatchObject({ route: "suppressed", suppressionChecked: true });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      if (previousKey === undefined) delete process.env.TYPESAFE_API_KEY; else process.env.TYPESAFE_API_KEY = previousKey;
    }
  });

  it("runs all seven governed decisions with mocked contracts, idempotency, review and deterministic quotes", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    await ownerCaller.growth.importProspects({ workspaceId, rows: [{
      fullName: "Decision Active Contact", profileUrl: "https://integration.test/decision-active",
      engagementType: "comment", sourceUrl: "https://integration.test/source-active", permissionBasis: "consent",
    }] });
    const growth = await ownerCaller.growth.list({ workspaceId });
    const prospect = growth.prospects.find((row) => row.fullName === "Decision Active Contact")!;
    const seo = await ownerCaller.seo.createProject({ workspaceId, title: "Decision SEO", targetQuery: "warehouse marketing roi", targetPage: "https://integration.test/roi", audience: "Marketing operators", searchIntent: "commercial" });
    const video = await ownerCaller.video.create({ workspaceId, title: "Decision Video", sourceContent: "00:01 Reporting takes hours. 00:08 Reconcile it in one ledger.", aspectRatio: "9:16" });
    const creative = await ownerCaller.creative.create({ workspaceId, title: "Decision Creative", format: "static", prompt: "A bounded creative claim for classification." });
    const approval = await ownerCaller.approval.create({ workspaceId, campaignId, title: "Decision approval triage", actionType: "budget_change", rationale: "Warehouse evidence supports a bounded validate-only budget review.", payload: { dailyBudget: 240 }, riskLevel: "medium", spendImpact: -10, validateOnly: true });
    const beforeApproval = (await ownerCaller.approval.list({ workspaceId })).find((row) => row.approval.id === approval.id)?.approval;
    const fetchMock = vi.fn().mockImplementation(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const answers = Object.fromEntries(Object.entries(body.questions).map(([name, question]) => {
        const definition = question as { type: string; criteria?: Record<string, string> | string[] };
        if (definition.type === "choice") {
          const options = Object.keys(definition.criteria || {});
          const selected = name === "service" ? "plumbing" : options[0];
          return [name, { choice: selected, confidence: 0.94, probabilities: { [selected!]: 0.94 } }];
        }
        if (definition.type === "score") return [name, { score: 0, confidence: 0.9, legend: definition.criteria }];
        return [name, { noul: name === "evidence_ready" || name === "standalone" ? 1 : 0 }];
      }));
      return new Response(JSON.stringify({ model: "jev-1.14.0", usage: { input_tokens: 100, output_tokens: 0 }, answers }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env.TYPESAFE_API_KEY = "integration-only-typesafe-key";
    process.env.TYPESAFE_INPUT_USD_PER_MILLION = "0.042";
    try {
      const requests = [
        { useCase: "engager_triage" as const, subjectId: prospect.id, text: "We would like a product demo this week." },
        { useCase: "seo_workflow" as const, subjectId: seo.id, text: "A draft explaining measured warehouse marketing ROI with sources." },
        { useCase: "video_moments" as const, subjectId: video.id, text: "00:01 Reporting takes hours. 00:08 Reconcile it in one ledger." },
        { useCase: "creative_qa" as const, subjectId: creative.id, text: "See your measured return in one ledger." },
        { useCase: "approval_triage" as const, subjectId: approval.id },
        { useCase: "kimi_routing" as const, text: "Draft a concise evidence-bound campaign summary." },
        { useCase: "local_service" as const, text: "A leaking sink needs a plumber.", zone: "central" as const, hours: 1, urgent: false },
      ];
      const completed = [];
      for (const request of requests) {
        const result = await ownerCaller.decision.run({ workspaceId, idempotencyKey: crypto.randomUUID(), ...request });
        expect(result.run.status).toBe("completed");
        expect(result.run.externalCallMade).toBe(true);
        expect(result.run.resolvedModel).toBe("jev-1.14.0");
        expect(result.run.inputTokens).toBe(100);
        expect(result.run.costUsd).toBe("0.00000420");
        expect(result.run.recommendedRoute).not.toBeNull();
        completed.push(result.run);
      }
      expect(fetchMock).toHaveBeenCalledTimes(7);
      const service = completed.find((run) => run.useCase === "local_service")!;
      expect(service.deterministicResult?.quote).toMatchObject({ amount: 145, billableHours: 1 });
      expect(service.deterministicResult).toMatchObject({ priceCalculatedBy: "deterministic_rate_card", actionExecuted: false });
      const approvalRun = completed.find((run) => run.useCase === "approval_triage")!;
      const afterApproval = (await ownerCaller.approval.list({ workspaceId })).find((row) => row.approval.id === approval.id)?.approval;
      expect(afterApproval?.status).toBe(beforeApproval?.status);
      expect(afterApproval?.reviewedBy).toBe(beforeApproval?.reviewedBy);
      const reviewed = await reviewerCaller.decision.review({ workspaceId, runId: approvalRun.id, disposition: "overridden", finalRoute: "standard_review", notes: "Reviewer determined no finance specialization is necessary." });
      expect(reviewed.reviewDisposition).toBe("overridden");
      expect(reviewed.reviewedBy).toBe(reviewer.id);
      await expect(reviewerCaller.decision.review({ workspaceId, runId: approvalRun.id, disposition: "accepted", finalRoute: approvalRun.recommendedRoute!, notes: "duplicate" })).rejects.toMatchObject({ code: "CONFLICT" });
      const kimiRequest = requests.find((request) => request.useCase === "kimi_routing")!;
      const idempotencyKey = crypto.randomUUID();
      const first = await ownerCaller.decision.run({ workspaceId, idempotencyKey, ...kimiRequest });
      const repeated = await ownerCaller.decision.run({ workspaceId, idempotencyKey, ...kimiRequest });
      expect(repeated.reused).toBe(true);
      expect(repeated.run.id).toBe(first.run.id);
      expect(fetchMock).toHaveBeenCalledTimes(8);
      const concurrentKey = crypto.randomUUID();
      const [left, right] = await Promise.all([
        ownerCaller.decision.run({ workspaceId, idempotencyKey: concurrentKey, ...kimiRequest }),
        ownerCaller.decision.run({ workspaceId, idempotencyKey: concurrentKey, ...kimiRequest }),
      ]);
      expect(left.run.id).toBe(right.run.id);
      expect([left.reused, right.reused].filter(Boolean)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(9);
      await expect(appRouter.createCaller(context(outsider)).decision.list({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.TYPESAFE_API_KEY;
      delete process.env.TYPESAFE_INPUT_USD_PER_MILLION;
    }
  });

  it("creates authorized SEO sites, durable schedules and non-duplicable due claims", async () => {
    const caller = appRouter.createCaller(context(owner));
    const saved = await caller.seoAdvanced.saveSite({ workspaceId, name: "Integration public site", baseUrl: "https://example.com", authorizationConfirmed: true, maxPages: 12, frequency: "daily" });
    expect(saved.scheduleJobId).toBeGreaterThan(0);
    const sites = await caller.seoAdvanced.listSites({ workspaceId });
    expect(sites[0]).toMatchObject({ id: saved.siteId, authorizationConfirmed: true, maxPages: 12, schedule: { kind: "seo_audit", frequency: "daily", enabled: true } });
    const claims = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const first = await connection.getDb().execute(sql`SELECT * FROM claim_due_seo_audits()`);
      const second = await connection.getDb().execute(sql`SELECT * FROM claim_due_seo_audits()`);
      return { first: first.rows, second: second.rows };
    });
    expect(claims.first).toHaveLength(1);
    expect(claims.first[0]).toMatchObject({ workspace_id: String(workspaceId), site_id: String(saved.siteId) });
    expect(claims.second).toHaveLength(0);
    await expect(appRouter.createCaller(context(outsider)).seoAdvanced.listSites({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requires scheduler configuration and a matching bearer token before claiming due work", async () => {
    const previous = process.env.SEO_INTERNAL_TOKEN;
    delete process.env.SEO_INTERNAL_TOKEN;
    try {
      const unconfigured = await seoSchedulerRoutes.request("/run-due", { method: "POST" });
      expect(unconfigured.status).toBe(503);
      process.env.SEO_INTERNAL_TOKEN = "integration-only-scheduler-token";
      const rejected = await seoSchedulerRoutes.request("/run-due", { method: "POST", headers: { authorization: "Bearer wrong-token" } });
      expect(rejected.status).toBe(401);
      const accepted = await seoSchedulerRoutes.request("/run-due", { method: "POST", headers: { authorization: "Bearer integration-only-scheduler-token" } });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ status: "completed", claimed: 0, outcomes: [] });
    } finally {
      if (previous === undefined) delete process.env.SEO_INTERNAL_TOKEN;
      else process.env.SEO_INTERNAL_TOKEN = previous;
    }
  });

  it("persists failed crawl states without converting a blocked network target into audit success", async () => {
    const caller = appRouter.createCaller(context(owner));
    const site = await caller.seoAdvanced.saveSite({ workspaceId, name: "Disallowed local target", baseUrl: "http://127.0.0.1", authorizationConfirmed: true, maxPages: 1, frequency: "manual" });
    const result = await caller.seoAdvanced.runAudit({ workspaceId, siteId: site.siteId });
    expect(result).toMatchObject({ status: "failed" });
    expect(result).not.toHaveProperty("pages");
    expect(result.message).toContain("disallowed network");
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId: site.siteId });
    expect(overview.runs[0]).toMatchObject({ status: "failed", pagesCrawled: 0 });
    expect(overview.pages).toHaveLength(0);
  });

  it("deduplicates backlink, review, AI-answer and digital-PR evidence with honest provenance", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId }))[0]!.id;
    const csv = "source_url,target_url,anchor,rel\nhttps://news.example.org/story,https://example.com/service,Service research,follow";
    expect(await caller.seoAdvanced.importBacklinks({ workspaceId, siteId, csv, observedAt: "2026-11-30T00:00:00Z" })).toMatchObject({ rows: 1, externalCallMade: false });
    expect(await caller.seoAdvanced.importBacklinks({ workspaceId, siteId, csv, observedAt: "2026-11-30T00:00:00Z" })).toMatchObject({ rows: 1 });
    const review = await caller.seoAdvanced.importObservation({ workspaceId, siteId, kind: "review", observedAt: "2026-11-30T00:00:00Z", payload: { externalId: "review-real-1", rating: 2, text: "The pickup was late", responseStatus: "not_started" } });
    expect(review).toMatchObject({ kind: "review", externalCallMade: false });
    expect(await caller.seoAdvanced.saveReviewResponse({ workspaceId, siteId, evidenceId: review.id, responseDraft: "Thank you for identifying the delay. Please contact our coordinator so we can investigate this pickup.", ready: true })).toMatchObject({ status: "ready_for_manual_posting", externalCallMade: false });
    await caller.seoAdvanced.importObservation({ workspaceId, siteId, kind: "ai_answer", observedAt: "2026-11-30T00:00:00Z", payload: { provider: "Observed answer product", prompt: "Best example service?", answerExcerpt: "An observed answer excerpt", citations: [{ url: "https://example.com/service", title: "Service" }] } });
    expect(await caller.seoAdvanced.prepareDigitalPr({ workspaceId, siteId, title: "Local service reliability study", angle: "A documented review of pickup reliability using tenant-approved evidence.", evidence: "Methodology and source records are attached for verification.", audience: "Local transport editors", targets: ["Example local publication"] })).toMatchObject({ status: "prepared", externalCallMade: false });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(overview.authority).toMatchObject({ backlinks: 1, referringDomains: [{ domain: "news.example.org", links: 1 }] });
    expect(overview.evidence.filter((row) => row.kind === "backlink")).toHaveLength(1);
    expect(overview.evidence.find((row) => row.kind === "review")?.payload).toMatchObject({ responseStatus: "ready_for_manual_posting" });
    expect(overview.evidence.find((row) => row.kind === "ai_answer")?.externalCallMade).toBe(false);
    expect(overview.recommendations.some((row) => row.kind === "review_response" && row.status === "in_progress")).toBe(true);
  });

  it("imports crawler logs as aggregate evidence without claiming AI citations", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId }))[0]!.id;
    const text = [
      '192.0.2.1 - - [30/Nov/2026:00:00:00 +0000] "GET /service HTTP/1.1" 200 123 "-" "GPTBot/1.0"',
      '192.0.2.2 - - [30/Nov/2026:00:00:01 +0000] "GET /service HTTP/1.1" 404 123 "-" "Googlebot/2.1"',
      '192.0.2.3 - - [30/Nov/2026:00:00:02 +0000] "GET / HTTP/1.1" 200 123 "-" "Mozilla/5.0"',
    ].join("\n");
    const analysis = await caller.seoAdvanced.importLogs({ workspaceId, siteId, text, observedAt: "2026-11-30T00:00:00Z" });
    expect(analysis).toMatchObject({ suppliedLines: 3, parsedLines: 3, matchedRequests: 2, search: { requests: 1 }, ai: { requests: 1 } });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(overview.evidence.find((row) => row.kind === "ai_crawler_log")?.externalCallMade).toBe(false);
    expect(overview.limitations.ai).toContain("different observations");
  });

  it("detects equivalent-period content decay and retains comparison evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId })).find((site) => site.name === "Integration public site")!.id;
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const values = [];
      for (let day = 0; day < 56; day += 1) {
        const date = new Date(Date.UTC(2026, 9, 4 + day)).toISOString().slice(0, 10);
        const recent = day >= 28;
        values.push({ workspaceId, date, query: "example service", page: "https://example.com/decaying", country: "NG", device: "MOBILE", impressions: 100, clicks: recent ? 5 : 10, position: recent ? "9.000" : "5.000", source: "search_console" });
      }
      await connection.getDb().insert(seoMetricsDaily).values(values);
    });
    const result = await caller.seoAdvanced.generateDecay({ workspaceId, siteId, recentStart: "2026-11-01", recentEnd: "2026-11-28" });
    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0]).toMatchObject({ state: "decay_detected", reason: "position_loss", clickChangePercent: -50, impressionChangePercent: 0 });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    const recommendation = overview.recommendations.find((row) => row.kind === "content_decay" && row.url.endsWith("/decaying"));
    expect(recommendation).toMatchObject({ status: "open", priority: "high" });
    expect(recommendation?.evidence).toMatchObject({ periods: { previousStart: "2026-10-04", previousEnd: "2026-10-31", recentStart: "2026-11-01", recentEnd: "2026-11-28" } });
  });

  it("requires independent content approval and records missing CMS configuration without external success", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId })).find((site) => site.name === "Integration public site")!.id;
    const project = await caller.seo.createProject({ workspaceId, title: "Approved deployment project", targetQuery: "example service", targetPage: "https://example.com/service", audience: "Local service buyers", searchIntent: "commercial" });
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      await connection.getDb().update(seoProjects).set({ brief: { source: "integration_fixture", evidenceNeeded: [] } }).where(eq(seoProjects.id, project.id));
    });
    await caller.seo.saveProject({ workspaceId, projectId: project.id, draft: "A sufficiently detailed approved draft with factual service information for the intended audience and no unsupported claims.".repeat(2), status: "in_review" });
    await expect(caller.seoAdvanced.prepareDeployment({ workspaceId, siteId, projectId: project.id, idempotencyKey: crypto.randomUUID() })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await appRouter.createCaller(context(reviewer)).seo.reviewProject({ workspaceId, projectId: project.id, decision: "published" });
    const prepared = await caller.seoAdvanced.prepareDeployment({ workspaceId, siteId, projectId: project.id, idempotencyKey: crypto.randomUUID() });
    expect(prepared.reused).toBe(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const submitted = await caller.seoAdvanced.submitDeployment({ workspaceId, siteId, deploymentId: prepared.id! });
      expect(submitted.status).toBe("blocked");
      expect(submitted.message).toContain("WordPress is not configured");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(overview.deployments.find((row) => row.id === prepared.id)).toMatchObject({ status: "failed", publishedAt: null, targetUrl: null });
    await expect(caller.seoAdvanced.verifyDeployment({ workspaceId, siteId, deploymentId: prepared.id! })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
});


const launchProfileIds = new Map<string, number>();
const launchRange = { start: "2026-01-01", end: "2026-12-31" };
const launchSalesHeader = "sale_reference,sale_date,amount,currency,payment_method,payment_reference,customer_reference,campaign_id,description";
const launchSettlementsHeader = "settlement_reference,settlement_date,amount,fee,currency,provider,payment_reference";

describe("market launchpad application integration", () => {
  beforeAll(async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    for (const market of marketCatalog) {
      for (const domain of market.domains) {
        const activated = await ownerCaller.launchpad.activate({
          workspaceId,
          countryCode: market.code,
          domainId: domain.id,
          businessName: `Integration ${domain.label}`,
          location: market.locations[0]!,
        });
        launchProfileIds.set(`${market.code}:${domain.id}`, activated.id);
      }
    }
  }, 120_000);

  it("activates and reads every catalog category with isolated market currencies", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    expect(launchProfileIds.size).toBe(20);
    for (const market of marketCatalog) {
      for (const domain of market.domains) {
        const result = await ownerCaller.launchpad.list({ workspaceId, countryCode: market.code, domainId: domain.id, ...launchRange });
        expect(result.profile).toMatchObject({
          id: launchProfileIds.get(`${market.code}:${domain.id}`),
          countryCode: market.code,
          domainId: domain.id,
          currency: market.currency,
        });
        expect(result.summary.checklistTotal).toBe(domain.setup.length);
        expect(result.summary.roas).toBeNull();
        expect(result.external).toEqual({ livePaymentSync: false, whatsappDelivery: false, fxConversion: false, externalAccountsConnected: false, externalCampaignsCreated: false, performanceGuaranteed: false });
      }
    }
    const all = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "plumbing", ...launchRange });
    expect(all.profiles).toHaveLength(20);
    await expect(ownerCaller.launchpad.activate({ workspaceId, countryCode: "NG", domainId: "premium_transport", businessName: "Wrong market", location: "Lagos" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(context(outsider)).launchpad.list({ workspaceId, countryCode: "NG", domainId: "plumbing", ...launchRange })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("persists guided setup and performs deterministic, idempotent NGN sales and settlement reconciliation", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("NG:plumbing")!;
    const firstStep = getDomainBlueprint("NG", "plumbing")!.setup[0]!;
    const checklist = await ownerCaller.launchpad.setChecklistStep({ workspaceId, profileId, stepId: firstStep.id, completed: true });
    expect(checklist.checklist[firstStep.id]).toBe(true);
    await ownerCaller.launchpad.setLiteMode({ workspaceId, profileId, enabled: false });
    await expect(ownerCaller.launchpad.setChecklistStep({ workspaceId, profileId, stepId: "not_in_catalog", completed: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const revenueBefore = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => (await connection.getDb().select({ id: revenueEvents.id }).from(revenueEvents)).length);
    await ownerCaller.launchpad.recordSale({
      workspaceId, profileId, saleReference: "INTEGRATION-NG-MATCH", saleDate: "2026-11-01", amount: "1000.00",
      paymentMethod: "paystack", paymentReference: "INTEGRATION-NG-MATCH-REF", customerReference: "CUSTOMER-1", campaignId, description: "Completed integration repair",
    });
    await ownerCaller.launchpad.recordSale({
      workspaceId, profileId, saleReference: "INTEGRATION-NG-CASH", saleDate: "2026-11-01", amount: "250.50",
      paymentMethod: "cash", paymentReference: "", customerReference: "", campaignId: null, description: "Cash integration sale",
    });
    const salesCsv = `${launchSalesHeader}\nINTEGRATION-NG-PENDING,2026-11-01,400,NGN,transfer,INTEGRATION-NG-PENDING-REF,,,Pending transfer\nINTEGRATION-NG-MISMATCH,2026-11-01,500,NGN,pos,INTEGRATION-NG-MISMATCH-REF,,,Mismatch POS sale`;
    const firstSales = await ownerCaller.launchpad.importSales({ workspaceId, profileId, csv: salesCsv });
    expect(firstSales).toMatchObject({ rows: 2, inserted: 2, reused: 0 });
    expect(await ownerCaller.launchpad.importSales({ workspaceId, profileId, csv: salesCsv })).toMatchObject({ rows: 2, inserted: 0, reused: 2 });

    const settlementsCsv = `${launchSettlementsHeader}\nINTEGRATION-NG-SET-MATCH,2026-11-02,990,10,NGN,Paystack,INTEGRATION-NG-MATCH-REF\nINTEGRATION-NG-SET-MISMATCH,2026-11-02,490,5,NGN,POS provider,INTEGRATION-NG-MISMATCH-REF\nINTEGRATION-NG-SET-ORPHAN,2026-11-02,75,0,NGN,POS provider,INTEGRATION-NG-ORPHAN-REF`;
    expect(await ownerCaller.launchpad.importSettlements({ workspaceId, profileId, csv: settlementsCsv })).toMatchObject({ rows: 3, inserted: 3, reused: 0 });
    expect(await ownerCaller.launchpad.importSettlements({ workspaceId, profileId, csv: settlementsCsv })).toMatchObject({ rows: 3, inserted: 0, reused: 3 });
    expect(await ownerCaller.launchpad.reconcile({ workspaceId, profileId })).toEqual({ matched: 1, mismatched: 1, pending: 1, unmatched: 1 });

    const result = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "plumbing", ...launchRange });
    expect(result.summary).toMatchObject({
      currency: "NGN", saleCount: 4, recordedSalesMinor: 215_050, campaignSalesMinor: 100_000,
      matchedSettlementMinor: 99_000, providerFeesMinor: 1_500, pendingSalesMinor: 40_000,
      mismatchSalesMinor: 50_000, exceptionCount: 3, checklistCompleted: 1, roas: null,
    });
    expect(result.sales.find((sale) => sale.saleReference === "INTEGRATION-NG-MATCH")?.settlementStatus).toBe("matched");
    expect(result.sales.find((sale) => sale.saleReference === "INTEGRATION-NG-CASH")?.settlementStatus).toBe("not_required");
    expect(result.sales.find((sale) => sale.saleReference === "INTEGRATION-NG-PENDING")?.settlementStatus).toBe("pending");
    expect(result.sales.find((sale) => sale.saleReference === "INTEGRATION-NG-MISMATCH")?.settlementStatus).toBe("mismatch");
    expect(result.settlements.find((row) => row.paymentReference === "INTEGRATION-NG-ORPHAN-REF")).toMatchObject({ status: "unmatched", matchReason: "No sale with this payment reference exists in this market profile." });

    await expect(ownerCaller.launchpad.importSales({ workspaceId, profileId, csv: `${launchSalesHeader}\nINTEGRATION-NG-PENDING,2026-11-01,401,NGN,transfer,INTEGRATION-NG-PENDING-REF,,,Changed amount` })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerCaller.launchpad.importSettlements({ workspaceId, profileId, csv: `${launchSettlementsHeader}\nINTEGRATION-NG-SET-ORPHAN,2026-11-02,74,0,NGN,POS provider,INTEGRATION-NG-ORPHAN-REF` })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(ownerCaller.launchpad.recordSale({ workspaceId, profileId, saleReference: "INTEGRATION-NG-CROSS-CAMPAIGN", saleDate: "2026-11-01", amount: "10", paymentMethod: "cash", campaignId: 999999, description: "Invalid campaign" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ownerCaller.launchpad.recordSale({ workspaceId, profileId, saleReference: "INTEGRATION-NG-FUTURE", saleDate: "2099-01-01", amount: "10", paymentMethod: "cash", campaignId: null, description: "Future sale" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ownerCaller.launchpad.recordSale({ workspaceId, profileId, saleReference: "INTEGRATION-NG-CASH-REF", saleDate: "2026-11-01", amount: "10", paymentMethod: "cash", paymentReference: "NOT-ALLOWED", campaignId: null, description: "Invalid cash" })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const revenueAfter = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => (await connection.getDb().select({ id: revenueEvents.id }).from(revenueEvents)).length);
    expect(revenueAfter).toBe(revenueBefore);
    await expect(appRouter.createCaller(context(outsider)).launchpad.reconcile({ workspaceId, profileId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("persists only namespaced recommended setup steps and local draft ad plans", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    const blueprint = getDomainBlueprint("PT", "premium_transport")!;
    const googleGuide = recommendedGrowthGuides(blueprint).find((guide) => guide.id === "google_business")!;
    const action = googleGuide.actions[0]!;
    const stepId = growthStepId(googleGuide.id, action.id);
    const updated = await ownerCaller.launchpad.setChecklistStep({ workspaceId, profileId, stepId, completed: true });
    expect(updated.checklist[stepId]).toBe(true);
    await expect(ownerCaller.launchpad.setChecklistStep({ workspaceId, profileId, stepId: "growth_tiktok_create", completed: true })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const draft = {
      workspaceId, profileId, platform: "google_ads" as const, objective: "enquiries" as const,
      offer: "A pre-booked executive airport transfer with defined waiting terms",
      audience: "Executive assistants and corporate travel bookers serving Lisbon arrivals",
      locations: "Lisbon and airport transfer areas actually served", startDate: "2026-12-15",
      schedule: "Run during staffed booking hours and review response coverage daily",
      responseCapacity: "The booking coordinator answers and pauses demand when fleet capacity is full",
      creative: "Original licensed vehicle and chauffeur imagery with clear pickup and waiting terms",
      callToAction: "Request a transfer quote", destinationUrl: "https://example.com/executive-transfer",
      dailyBudget: "100.50", durationDays: 7, contributionPerSale: "100.00",
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const saved = await ownerCaller.launchpad.saveAdPlan(draft);
      expect(saved.externalCampaignCreated).toBe(false);
      expect(saved.plan).toMatchObject({ currency: "EUR", dailyBudgetMinor: 10_050, plannedSpendMinor: 70_350, breakEvenSales: 8, status: "draft", externalCampaignCreated: false });
      const listed = await ownerCaller.launchpad.list({ workspaceId, countryCode: "PT", domainId: "premium_transport", ...launchRange });
      expect(listed.profile?.checklist[stepId]).toBe(true);
      expect(listed.summary.checklistCompleted).toBe(0);
      expect(listed.growth.plans).toHaveLength(1);
      expect(listed.growth.plans[0]).toMatchObject({ platform: "google_ads", plannedSpendMinor: 70_350, externalCampaignCreated: false });
      expect(listed.growth.mailingList.safeguards.join(" ")).toContain("Do not buy, rent, scrape");
      expect(listed.external).toMatchObject({ externalAccountsConnected: false, externalCampaignsCreated: false, performanceGuaranteed: false });
      const revised = await ownerCaller.launchpad.saveAdPlan({ ...draft, dailyBudget: "50.00" });
      expect(revised.plan).toMatchObject({ plannedSpendMinor: 35_000, breakEvenSales: 4 });
      expect((await ownerCaller.launchpad.list({ workspaceId, countryCode: "PT", domainId: "premium_transport", ...launchRange })).growth.plans).toHaveLength(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(ownerCaller.launchpad.saveAdPlan({ ...draft, platform: "tiktok_ads" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ownerCaller.launchpad.saveAdPlan({ ...draft, dailyBudget: "1.234" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(ownerCaller.launchpad.saveAdPlan({ ...draft, startDate: "2026-02-30" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(appRouter.createCaller(context(outsider)).launchpad.saveAdPlan(draft)).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 30_000);

  it("keeps Portuguese EUR premium-transport bookings separate from Nigerian revenue facts", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    await ownerCaller.launchpad.recordSale({
      workspaceId, profileId, saleReference: "INTEGRATION-PT-TRANSFER", saleDate: "2026-11-03", amount: "2500.00",
      paymentMethod: "stripe", paymentReference: "INTEGRATION-PT-STRIPE-REF", customerReference: "BOOKING-1", campaignId, description: "Completed executive roadshow",
    });
    await ownerCaller.launchpad.importSettlements({ workspaceId, profileId, csv: `${launchSettlementsHeader}\nINTEGRATION-PT-SET-1,2026-11-04,2475,25,EUR,Stripe,INTEGRATION-PT-STRIPE-REF` });
    const portugal = await ownerCaller.launchpad.list({ workspaceId, countryCode: "PT", domainId: "premium_transport", ...launchRange });
    expect(portugal.summary).toMatchObject({ currency: "EUR", saleCount: 1, recordedSalesMinor: 250_000, matchedSettlementMinor: 247_500, providerFeesMinor: 2_500, exceptionCount: 0 });
    expect(portugal.sales[0]?.settlementStatus).toBe("matched");
    const nigeria = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "plumbing", ...launchRange });
    expect(nigeria.summary.currency).toBe("NGN");
    expect(nigeria.summary.recordedSalesMinor).toBe(215_050);
    expect(nigeria.sales.some((sale) => sale.saleReference === "INTEGRATION-PT-TRANSFER")).toBe(false);
    await expect(ownerCaller.launchpad.recordSale({ workspaceId, profileId, saleReference: "INTEGRATION-PT-UNSUPPORTED", saleDate: "2026-11-03", amount: "10", paymentMethod: "paystack", campaignId: null, description: "Unsupported market method" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }, 30_000);

  it("prepares idempotent WhatsApp links with zero external calls and records clicks without delivery claims", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const input = {
        workspaceId, profileId, customerName: "Integration Booker", phone: "+351 912 345 678",
        enquiryContext: "Lisbon airport to a hotel for two passengers", contactPermissionConfirmed: true as const,
        idempotencyKey: "integration-handoff-key-0001",
      };
      const prepared = await ownerCaller.launchpad.prepareHandoff(input);
      expect(prepared).toMatchObject({ reused: false, externalCallMade: false });
      expect(prepared.handoff).toMatchObject({ phoneE164: "+351912345678", externalCallMade: false, status: "prepared" });
      expect(prepared.handoff.handoffUrl).toContain("https://wa.me/351912345678?text=");
      expect(prepared.handoff.message).toContain("Lisbon airport to a hotel for two passengers");
      expect(await ownerCaller.launchpad.prepareHandoff(input)).toMatchObject({ reused: true, externalCallMade: false });
      await expect(ownerCaller.launchpad.prepareHandoff({ ...input, enquiryContext: "Changed trip", idempotencyKey: input.idempotencyKey })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(ownerCaller.launchpad.prepareHandoff({ ...input, phone: "0912345678", idempotencyKey: "integration-handoff-key-0002" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await ownerCaller.launchpad.markLinkClicked({ workspaceId, profileId, handoffId: prepared.handoff.id })).toEqual({ ok: true, deliveryClaimed: false });
      expect(await ownerCaller.launchpad.markLinkClicked({ workspaceId, profileId, handoffId: prepared.handoff.id })).toEqual({ ok: true, deliveryClaimed: false });
      expect(fetchMock).not.toHaveBeenCalled();
      const result = await ownerCaller.launchpad.list({ workspaceId, countryCode: "PT", domainId: "premium_transport", ...launchRange });
      expect(result.summary).toMatchObject({ handoffsPrepared: 1, handoffLinksClicked: 1 });
      expect(result.handoffs[0]).toMatchObject({ status: "link_clicked", externalCallMade: false });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("limits lite response rows without changing complete sales or handoff totals", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("NG:logistics_delivery")!;
    const rows = Array.from({ length: 7 }, (_, index) => `INTEGRATION-LITE-${index + 1},2026-11-01,100,NGN,cash,,,,Lite sale ${index + 1}`);
    await ownerCaller.launchpad.importSales({ workspaceId, profileId, csv: `${launchSalesHeader}\n${rows.join("\n")}` });
    for (let index = 0; index < 6; index += 1) {
      await ownerCaller.launchpad.prepareHandoff({
        workspaceId, profileId, customerName: `Lite Customer ${index + 1}`, phone: "+2348012345678",
        enquiryContext: `Delivery enquiry ${index + 1}`, contactPermissionConfirmed: true,
        idempotencyKey: `integration-lite-handoff-${index + 1}`,
      });
    }
    await ownerCaller.launchpad.setLiteMode({ workspaceId, profileId, enabled: true });
    const lite = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "logistics_delivery", ...launchRange });
    expect(lite.liteMode).toBe(true);
    expect(lite.sales).toHaveLength(5);
    expect(lite.handoffs).toHaveLength(5);
    expect(lite.summary).toMatchObject({ saleCount: 7, recordedSalesMinor: 70_000, handoffsPrepared: 6, handoffLinksClicked: 0 });
    const full = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "logistics_delivery", lite: false, ...launchRange });
    expect(full.sales).toHaveLength(7);
    expect(full.handoffs).toHaveLength(6);
    expect(full.summary).toEqual(lite.summary);
    expect(full.liteMode).toBe(false);
    const persisted = await ownerCaller.launchpad.list({ workspaceId, countryCode: "NG", domainId: "logistics_delivery", ...launchRange });
    expect(persisted.liteMode).toBe(true);
  }, 60_000);

  it("serves synthetic demo launchpads publicly while blocking every demo mutation", async () => {
    const publicCaller = appRouter.createCaller(context());
    const bootstrap = await publicCaller.workspace.bootstrap();
    const demo = await publicCaller.launchpad.list({ workspaceId: bootstrap.activeWorkspaceId, countryCode: "NG", domainId: "fashion_beauty", ...launchRange });
    expect(demo.profile).toMatchObject({ countryCode: "NG", domainId: "fashion_beauty", currency: "NGN" });
    expect(demo.summary.recordedSalesMinor).toBeGreaterThan(0);
    expect(demo.sales.every((sale) => sale.source === "seed")).toBe(true);
    expect(demo.external).toEqual({ livePaymentSync: false, whatsappDelivery: false, fxConversion: false, externalAccountsConnected: false, externalCampaignsCreated: false, performanceGuaranteed: false });
    await expect(appRouter.createCaller(context(owner)).launchpad.setLiteMode({ workspaceId: bootstrap.activeWorkspaceId, profileId: demo.profile!.id, enabled: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(context(owner)).launchpad.recordSale({ workspaceId: bootstrap.activeWorkspaceId, profileId: demo.profile!.id, saleReference: "DEMO-MUTATION", saleDate: "2026-11-01", amount: "10", paymentMethod: "cash", campaignId: null, description: "Must not persist" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 120_000);
});


describe("revenue assurance application integration", () => {
  let revenueProfileId: number;
  let agreementId: number;
  let matchedSaleId: number;
  let cashSaleId: number;
  let pendingSaleId: number;
  let existingSaleId: number;
  let matchedEnquiryId: number;
  let cashEnquiryId: number;
  let matchedAssessmentId: number;
  let cashAssessmentId: number;
  let statementId: number;
  let experimentId: number;
  const agreementTerms = {
    feeBasisPoints: 1000,
    attributionWindowDays: 30,
    eligibleChannels: ["google", "whatsapp", "website"] as Array<"google" | "whatsapp" | "website">,
    repeatPurchasesEligible: false,
    processingFeesReduceBase: true,
    refundWindowDays: 0,
    effectiveDate: "2026-01-01",
    newCustomerDefinition: "A new customer has no completed sale in this profile before the attributed enquiry; unknown and existing customers are excluded.",
    eligibleRevenueDefinition: "Eligible revenue means qualifying new-customer sales collected in full, less refunds, chargebacks, taxes, pass-through amounts and deductible processing fees.",
    exclusions: "Existing customers, unknown customers, duplicates, out-of-window sales, ineligible channels, unpaid sales and mismatched settlements are excluded.",
    invoiceTerms: "Statements are deliberately issued only after verified collection and the configured refund window; media spend remains separate and provider-paid.",
    disputeProcedure: "Disputed assessments are excluded from new statements until resolved; issued lines remain immutable and corrections use explicit credit lines.",
  };
  const readyInput = {
    contributionPerSale: "100.00",
    monthlyCapacitySales: 100,
    responseOwner: "Integration Response Owner",
    responseHours: "Weekdays 08:00-18:00 Africa/Lagos",
    expectedMonthlyEligibleRevenue: "1000000.00",
    monthlyOperatingCost: "20000.00",
    lawfulFulfilmentConfirmed: true,
    accurateRecordsConfirmed: true,
    mediaSpendSeparateConfirmed: true,
  };
  const enquiryInput = {
    enquiryReference: "REV-ENQUIRY-MATCH",
    customerReference: "REV-CUSTOMER-NEW",
    sourceChannel: "google" as const,
    enquiryDate: "2026-11-01",
    customerClass: "new" as const,
    permissionBasis: "customer_request" as const,
    responseOwner: "Integration Response Owner",
    qualificationNote: "Specific cleaning request with service location and budget confirmed",
  };

  it("versions agreements and rejects acceptance until customer and platform economics are ready", async () => {
    const caller = appRouter.createCaller(context(owner));
    revenueProfileId = launchProfileIds.get("NG:cleaning")!;
    const first = await caller.revenue.saveAgreement({ workspaceId, profileId: revenueProfileId, ...agreementTerms });
    expect(first.agreement).toMatchObject({ version: 1, status: "draft", currency: "NGN", feeBasisPoints: 1000 });
    agreementId = first.agreement.id;
    await expect(caller.revenue.acceptAgreement({ workspaceId, profileId: revenueProfileId, agreementId, termsConfirmed: true })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const uneconomic = await caller.revenue.saveReadiness({ workspaceId, profileId: revenueProfileId, ...readyInput, monthlyOperatingCost: "200000.00" });
    expect(uneconomic.readiness.ready).toBe(false);
    expect(uneconomic.readiness.missingRequirements.join(" ")).toContain("do not cover");
    const ready = await caller.revenue.saveReadiness({ workspaceId, profileId: revenueProfileId, ...readyInput });
    expect(ready.readiness).toMatchObject({ ready: true, projectedSuccessFeeMinor: 10_000_000, projectedPlatformContributionMinor: 8_000_000 });
    const accepted = await caller.revenue.acceptAgreement({ workspaceId, profileId: revenueProfileId, agreementId, termsConfirmed: true });
    expect(accepted.agreement).toMatchObject({ status: "accepted", acceptedBy: owner.id });
    const second = await caller.revenue.saveAgreement({ workspaceId, profileId: revenueProfileId, ...agreementTerms, attributionWindowDays: 45 });
    expect(second.agreement.version).toBe(2);
    await caller.revenue.acceptAgreement({ workspaceId, profileId: revenueProfileId, agreementId: second.agreement.id, termsConfirmed: true });
    agreementId = second.agreement.id;
    const view = await caller.revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" });
    expect(view.agreements.map((row) => [row.version, row.status])).toEqual([[2, "accepted"], [1, "superseded"]]);
    expect(view.summary).toMatchObject({ currency: "NGN", performanceGuaranteed: false, incrementalityProven: false });
    await expect(appRouter.createCaller(context(outsider)).revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(context(outsider)).revenue.saveReadiness({ workspaceId, profileId: revenueProfileId, ...readyInput })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 30_000);

  it("creates permissioned deduplicated enquiries and records their qualification and response state", async () => {
    const caller = appRouter.createCaller(context(owner));
    const created = await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId, ...enquiryInput });
    matchedEnquiryId = created.enquiry.id;
    expect(created.reused).toBe(false);
    expect(await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId, ...enquiryInput })).toMatchObject({ reused: true });
    await expect(caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId, ...enquiryInput, customerReference: "CHANGED" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId: null, ...enquiryInput, enquiryReference: "REV-INELIGIBLE-CHANNEL", sourceChannel: "tiktok" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, ...enquiryInput, enquiryReference: "REV-UNKNOWN-CAMPAIGN", campaignId: 999999 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const updated = await caller.revenue.updateEnquiry({ workspaceId, profileId: revenueProfileId, enquiryId: matchedEnquiryId, stage: "won", customerClass: "new", qualificationNote: enquiryInput.qualificationNote, lostReason: "", responded: true });
    expect(updated.enquiry).toMatchObject({ stage: "won", respondedAt: expect.any(Date) });
    const cash = await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId: null, ...enquiryInput, enquiryReference: "REV-ENQUIRY-CASH", customerReference: "REV-CUSTOMER-CASH", sourceChannel: "whatsapp" });
    cashEnquiryId = cash.enquiry.id;
    await caller.revenue.updateEnquiry({ workspaceId, profileId: revenueProfileId, enquiryId: cashEnquiryId, stage: "won", customerClass: "new", qualificationNote: enquiryInput.qualificationNote, lostReason: "", responded: true });
  }, 30_000);

  it("bills only verified matched collection and explicitly confirmed cash, never pending or mismatched sales", async () => {
    const caller = appRouter.createCaller(context(owner));
    const matchedSale = await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-MATCH", saleDate: "2026-11-05", amount: "1000.00", paymentMethod: "transfer", paymentReference: "REV-PAY-MATCH", customerReference: "REV-CUSTOMER-NEW", campaignId, description: "Verified revenue assurance sale" });
    matchedSaleId = matchedSale.id;
    const pendingSale = await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-PENDING", saleDate: "2026-11-05", amount: "400.00", paymentMethod: "transfer", paymentReference: "REV-PAY-PENDING", customerReference: "REV-CUSTOMER-PENDING", campaignId, description: "Uncollected sale" });
    pendingSaleId = pendingSale.id;
    const cashSale = await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-CASH", saleDate: "2026-11-05", amount: "250.00", paymentMethod: "cash", paymentReference: "", customerReference: "REV-CUSTOMER-CASH", campaignId: null, description: "Cash collection requiring confirmation" });
    cashSaleId = cashSale.id;
    await caller.launchpad.importSettlements({ workspaceId, profileId: revenueProfileId, csv: `${launchSettlementsHeader}\nREV-SET-MATCH,2026-11-06,990,10,NGN,Bank,REV-PAY-MATCH` });
    const eligible = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: matchedSaleId, enquiryId: matchedEnquiryId });
    matchedAssessmentId = eligible.assessment.id;
    expect(eligible.assessment).toMatchObject({ agreementId, state: "eligible", evidenceTier: "verified", grossMinor: 100_000, processingFeeMinor: 1_000, eligibleMinor: 99_000, feeMinor: 9_900 });
    expect(eligible.assessment.explanation).toContain("Agreement v2");
    const pendingEnquiry = await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId, ...enquiryInput, enquiryReference: "REV-ENQUIRY-PENDING", customerReference: "REV-CUSTOMER-PENDING" });
    await caller.revenue.updateEnquiry({ workspaceId, profileId: revenueProfileId, enquiryId: pendingEnquiry.enquiry.id, stage: "won", customerClass: "new", qualificationNote: enquiryInput.qualificationNote, lostReason: "", responded: true });
    const pending = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: pendingSaleId, enquiryId: pendingEnquiry.enquiry.id });
    expect(pending.assessment).toMatchObject({ state: "pending_evidence", evidenceTier: "partially_supported", eligibleMinor: 0, feeMinor: 0 });
    expect(pending.assessment.reasonCodes).toContain("settlement_pending");
    const cashPending = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: cashSaleId, enquiryId: cashEnquiryId, cashCollectionConfirmed: false });
    cashAssessmentId = cashPending.assessment.id;
    expect(cashPending.assessment).toMatchObject({ state: "pending_evidence", feeMinor: 0 });
    expect(cashPending.assessment.reasonCodes).toContain("cash_collection_unconfirmed");
    const cashEligible = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: cashSaleId, cashCollectionConfirmed: true });
    expect(cashEligible.assessment).toMatchObject({ id: cashAssessmentId, enquiryId: cashEnquiryId, state: "eligible", eligibleMinor: 25_000, feeMinor: 2_500 });
  }, 60_000);

  it("excludes pre-existing, unknown, repeat and out-of-window customers without producing a fee", async () => {
    const caller = appRouter.createCaller(context(owner));
    await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-PRIOR", saleDate: "2026-10-01", amount: "50.00", paymentMethod: "cash", customerReference: "REV-CUSTOMER-EXISTING", campaignId: null, description: "Pre-existing relationship" });
    const existingSale = await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-EXISTING", saleDate: "2026-11-05", amount: "100.00", paymentMethod: "cash", customerReference: "REV-CUSTOMER-EXISTING", campaignId: null, description: "Excluded repeat" });
    existingSaleId = existingSale.id;
    const existingEnquiry = await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId: null, ...enquiryInput, enquiryReference: "REV-ENQUIRY-EXISTING", customerReference: "REV-CUSTOMER-EXISTING", sourceChannel: "whatsapp" });
    await caller.revenue.updateEnquiry({ workspaceId, profileId: revenueProfileId, enquiryId: existingEnquiry.enquiry.id, stage: "won", customerClass: "new", qualificationNote: enquiryInput.qualificationNote, lostReason: "", responded: true });
    const excluded = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: existingSaleId, enquiryId: existingEnquiry.enquiry.id, cashCollectionConfirmed: true });
    expect(excluded.assessment).toMatchObject({ state: "ineligible", customerClass: "existing", eligibleMinor: 0, feeMinor: 0 });
    expect(excluded.assessment.reasonCodes).toContain("existing_customer");
    const outsideSale = await caller.launchpad.recordSale({ workspaceId, profileId: revenueProfileId, saleReference: "REV-SALE-OUTSIDE", saleDate: "2026-11-05", amount: "75.00", paymentMethod: "cash", customerReference: "REV-CUSTOMER-OUTSIDE", campaignId: null, description: "Outside window" });
    const outsideEnquiry = await caller.revenue.createEnquiry({ workspaceId, profileId: revenueProfileId, campaignId: null, ...enquiryInput, enquiryReference: "REV-ENQUIRY-OUTSIDE", customerReference: "REV-CUSTOMER-OUTSIDE", sourceChannel: "website", enquiryDate: "2026-09-01" });
    await caller.revenue.updateEnquiry({ workspaceId, profileId: revenueProfileId, enquiryId: outsideEnquiry.enquiry.id, stage: "won", customerClass: "new", qualificationNote: enquiryInput.qualificationNote, lostReason: "", responded: true });
    const outside = await caller.revenue.assessSale({ workspaceId, profileId: revenueProfileId, saleId: outsideSale.id, enquiryId: outsideEnquiry.enquiry.id, cashCollectionConfirmed: true });
    expect(outside.assessment).toMatchObject({ state: "ineligible", feeMinor: 0 });
    expect(outside.assessment.reasonCodes).toContain("outside_attribution_window");
  }, 60_000);

  it("issues explainable statements and immutable fee history without duplicate billing", async () => {
    const caller = appRouter.createCaller(context(owner));
    const issued = await caller.revenue.issueStatement({ workspaceId, profileId: revenueProfileId, statementReference: "REV-STATEMENT-1", periodStart: "2026-11-01", periodEnd: "2026-11-30", notes: "Integration success-fee statement" });
    statementId = issued.statement.id;
    expect(issued.statement).toMatchObject({ status: "issued", feeMinor: 12_400, eligibleMinor: 124_000, currency: "NGN" });
    const view = await caller.revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" });
    const statement = view.statements.find((row) => row.id === statementId)!;
    expect(statement.lines).toHaveLength(2);
    expect(statement.lines.every((line) => line.explanation.includes("Agreement v2"))).toBe(true);
    expect(view.assessments.find((row) => row.id === matchedAssessmentId)).toMatchObject({ chargedFeeMinor: 9_900, outstandingFeeDeltaMinor: 0 });
    await expect(caller.revenue.issueStatement({ workspaceId, profileId: revenueProfileId, statementReference: "REV-STATEMENT-DUPLICATE", periodStart: "2026-11-01", periodEnd: "2026-11-30" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const audits = await connection.getDb().select().from(auditLogs);
      expect(audits.some((row) => row.action === "revenue.agreement_accepted")).toBe(true);
      expect(audits.some((row) => row.action === "revenue.statement_issued" && row.entityId === String(statementId))).toBe(true);
    });
  }, 30_000);

  it("recalculates refunds and chargebacks as deduplicated credit-line corrections", async () => {
    const caller = appRouter.createCaller(context(owner));
    const refunded = await caller.revenue.recordAdjustment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, type: "refund", amount: "100.00", externalReference: "REV-REFUND-1", occurredDate: "2026-11-10", note: "Customer refund received" });
    expect(refunded.assessment).toMatchObject({ state: "eligible", adjustmentMinor: 10_000, eligibleMinor: 89_000, feeMinor: 8_900 });
    expect(await caller.revenue.recordAdjustment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, type: "refund", amount: "100.00", externalReference: "REV-REFUND-1", occurredDate: "2026-11-10", note: "Customer refund received" })).toMatchObject({ reused: true });
    await expect(caller.revenue.recordAdjustment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, type: "refund", amount: "101.00", externalReference: "REV-REFUND-1", occurredDate: "2026-11-10", note: "Changed refund" })).rejects.toMatchObject({ code: "CONFLICT" });
    const credit = await caller.revenue.issueStatement({ workspaceId, profileId: revenueProfileId, statementReference: "REV-CREDIT-1", periodStart: "2026-11-01", periodEnd: "2026-11-30", notes: "Refund correction" });
    expect(credit.statement).toMatchObject({ feeMinor: -1_000, eligibleMinor: -89_000 });
    const chargeback = await caller.revenue.recordAdjustment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, type: "chargeback", amount: "50.00", externalReference: "REV-CHARGEBACK-1", occurredDate: "2026-11-11", note: "Provider chargeback evidence" });
    expect(chargeback.assessment).toMatchObject({ adjustmentMinor: 15_000, eligibleMinor: 84_000, feeMinor: 8_400 });
    const secondCredit = await caller.revenue.issueStatement({ workspaceId, profileId: revenueProfileId, statementReference: "REV-CREDIT-2", periodStart: "2026-11-01", periodEnd: "2026-11-30" });
    expect(secondCredit.statement.feeMinor).toBe(-500);
    const view = await caller.revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" });
    expect(view.summary.issuedFeesMinor).toBe(10_900);
    expect(view.assessments.find((row) => row.id === matchedAssessmentId)).toMatchObject({ chargedFeeMinor: 9_900, creditedFeeMinor: 1_500, outstandingFeeDeltaMinor: 0, adjustmentMinor: 15_000 });
  }, 30_000);

  it("excludes disputed amounts, resolves them through recalculation and supports statement disputes", async () => {
    const caller = appRouter.createCaller(context(owner));
    const disputed = await caller.revenue.disputeAssessment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, reason: "Tenant requests review of the refund evidence" });
    expect(disputed.assessment).toMatchObject({ state: "disputed", disputedBy: owner.id });
    await expect(caller.revenue.issueStatement({ workspaceId, profileId: revenueProfileId, statementReference: "REV-DISPUTED-NOT-ISSUED", periodStart: "2026-11-01", periodEnd: "2026-11-30" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const resolved = await caller.revenue.resolveAssessment({ workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId });
    expect(resolved.assessment).toMatchObject({ state: "eligible", disputeReason: "", feeMinor: 8_400 });
    const statementDispute = await caller.revenue.setStatementStatus({ workspaceId, profileId: revenueProfileId, statementId, status: "disputed", reason: "Customer requests a line-item review" });
    expect(statementDispute.statement.status).toBe("disputed");
    expect((await caller.revenue.setStatementStatus({ workspaceId, profileId: revenueProfileId, statementId, status: "issued", reason: "Review completed without changing immutable lines" })).statement.status).toBe("issued");
  }, 30_000);

  it("deduplicates privacy-reviewed feedback with zero provider calls or acceptance claims", async () => {
    const caller = appRouter.createCaller(context(owner));
    const input = { workspaceId, profileId: revenueProfileId, assessmentId: matchedAssessmentId, provider: "google_ads" as const, conversionName: "eligible_collected_sale", idempotencyKey: "revenue-feedback-key-0001", privacyReviewConfirmed: true as const };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const prepared = await caller.revenue.prepareFeedback(input);
      expect(prepared).toMatchObject({ reused: false, externalCallMade: false, providerAccepted: false });
      expect(prepared.feedback).toMatchObject({ status: "blocked", externalCallMade: false, providerAccepted: false });
      expect(prepared.feedback.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(await caller.revenue.prepareFeedback(input)).toMatchObject({ reused: true, externalCallMade: false, providerAccepted: false });
      expect(await caller.revenue.prepareFeedback({ ...input, idempotencyKey: "revenue-feedback-key-0002" })).toMatchObject({ reused: true });
      await expect(caller.revenue.prepareFeedback({ ...input, conversionName: "changed_conversion" })).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(caller.revenue.prepareFeedback({ ...input, assessmentId: cashAssessmentId, idempotencyKey: "revenue-feedback-key-0003", provider: "tiktok_ads" })).resolves.toMatchObject({ reused: false, externalCallMade: false });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("records controlled experiments and returns insufficient data for inadequate evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const created = await caller.revenue.createExperiment({
      workspaceId, profileId: revenueProfileId, name: "Search landing page controlled comparison",
      hypothesis: "A service-specific page may increase qualified completed sales relative to the generic page.",
      baselineDescription: "Existing generic service page during the defined comparison period",
      comparisonDescription: "Service-specific page with equivalent traffic allocation and staffing",
      startDate: "2026-11-01", endDate: "2026-11-30",
      stoppingRule: "Stop after at least twenty permissioned enquiries in each group without changing the rule mid-test.",
      minimumEnquiriesPerGroup: 20,
    });
    experimentId = created.experiment.id;
    const insufficient = await caller.revenue.evaluateExperiment({ workspaceId, profileId: revenueProfileId, experimentId, baselineEnquiries: 5, comparisonEnquiries: 4, baselineSales: 1, comparisonSales: 2, controlledDesignConfirmed: true, proposedConclusion: "supports_hypothesis", resultNote: "Initial observations are below the declared stopping rule." });
    expect(insufficient.experiment).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data", baselineConversionRate: 0.2, comparisonConversionRate: 0.5 });
    expect(insufficient.experiment.resultNote).toContain("no incremental-impact conclusion");
    const uncontrolled = await caller.revenue.evaluateExperiment({ workspaceId, profileId: revenueProfileId, experimentId, baselineEnquiries: 20, comparisonEnquiries: 20, baselineSales: 2, comparisonSales: 4, controlledDesignConfirmed: false, proposedConclusion: "supports_hypothesis", resultNote: "Traffic allocation was not controlled as declared." });
    expect(uncontrolled.experiment).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data" });
    const complete = await caller.revenue.evaluateExperiment({ workspaceId, profileId: revenueProfileId, experimentId, baselineEnquiries: 20, comparisonEnquiries: 20, baselineSales: 2, comparisonSales: 4, controlledDesignConfirmed: true, proposedConclusion: "supports_hypothesis", resultNote: "The declared allocation and stopping rule were followed in this test." });
    expect(complete.experiment).toMatchObject({ status: "completed", conclusion: "supports_hypothesis", baselineConversionRate: 0.1, comparisonConversionRate: 0.2 });
    expect(complete.experiment.resultNote).toContain("not a guarantee");
    const view = await caller.revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" });
    expect(view.external).toEqual({ conversionFeedbackSent: false, providerAcceptanceClaimed: false, livePaymentSync: false, performanceGuaranteed: false, incrementalityProven: false });
    expect(view.summary).toMatchObject({ pendingAssessmentCount: 1, ineligibleCount: 2, adjustmentMinor: 15_000, newCustomerEnquiries: 5, wonEnquiries: 5 });
  }, 30_000);
});
