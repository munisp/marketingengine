import { createHash, createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { User } from "@db/pg-schema";
import {
  apiTokens,
  auditLogs,
  campaigns,
  campaignDeployments,
  connections,
  connectorRecords,
  creatives,
  crmActivities,
  crmLeads,
  crmProviderLinks,
  crmSyncOperations,
  memberships,
  messagingCampaigns,
  messagingDeliveries,
  marketProfiles,
  oauthGrants,
  offlineSales,
  paymentSettlements,
  performanceDaily,
  prospects,
  publicFormRequests,
  revenueAssessments,
  revenueEvents,
  revenueStatements,
  scheduledJobs,
  seoMetricsDaily,
  seoProjects,
  socialPosts,
  statementCollections,
  statementDeliveries,
  statementPaymentLinks,
  storedFiles,
  syncRuns,
  tenantCredentials,
  toolRuns,
  touchpoints,
  videoProductionRuns,
  videoProjects,
  workspaceInvitations,
  workspaceLifecycleRequests,
  workspaces,
} from "@db/pg-schema";
import { getDomainBlueprint, marketCatalog } from "@contracts/market-catalog";
import {
  growthStepId,
  recommendedGrowthGuides,
} from "@contracts/growth-catalog";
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
let connectivityRoutes: typeof import("./routes/connectivity").connectivityRoutes;
let messagingRoutes: typeof import("./routes/messaging").messagingRoutes;
let socialRoutes: typeof import("./routes/social").socialRoutes;
let dashboards: typeof import("@db/pg-schema").dashboards;

function context(user?: User): TrpcContext {
  return {
    req: new Request("http://application.test/api/trpc"),
    resHeaders: new Headers(),
    user,
  };
}

beforeAll(async () => {
  process.env.PUBLIC_FORM_HASH_KEY = "integration-only-public-form-hashing-key";
  process.env.TENANT_CREDENTIAL_KEY = Buffer.alloc(32, 19).toString("base64");
  process.env.TENANT_CREDENTIAL_KEY_VERSION = "1";
  for (const file of readdirSync("deploy/postgres/migrations").sort()) {
    await client.exec(
      readFileSync(`deploy/postgres/migrations/${file}`, "utf8")
    );
  }
  await client.exec("CREATE ROLE marketing_runtime LOGIN");
  await client.exec(readFileSync("deploy/postgres/runtime-grants.sql", "utf8"));
  server = new PGLiteSocketServer({
    db: client,
    host: "127.0.0.1",
    port: 0,
    maxConnections: 10,
  });
  await server.start();
  process.env.DATABASE_URL = `postgresql://marketing_runtime@${server.getServerConn()}/postgres`;

  connection = await import("./queries/connection");
  identity = await import("./queries/identity");
  ({ appRouter } = await import("./router"));
  ({ ingestionRoutes } = await import("./routes/ingestion"));
  ({ seoSchedulerRoutes } = await import("./routes/seo-scheduler"));
  ({ connectivityRoutes } = await import("./routes/connectivity"));
  ({ messagingRoutes } = await import("./routes/messaging"));
  ({ socialRoutes } = await import("./routes/social"));
  ({ dashboards } = await import("@db/pg-schema"));

  owner = (await connection.withSystemTransaction(null, () =>
    identity.provisionUserRecord(
      {
        unionId: "integration-owner",
        name: "Integration Owner",
        email: "owner@integration.test",
      },
      true
    )
  ))!;
  outsider = (await connection.withSystemTransaction(null, () =>
    identity.provisionUserRecord(
      {
        unionId: "integration-outsider",
        name: "Integration Outsider",
        email: "outsider@integration.test",
      },
      true
    )
  ))!;
  reviewer = (await connection.withSystemTransaction(null, () =>
    identity.provisionUserRecord(
      {
        unionId: "integration-reviewer",
        name: "Integration Reviewer",
        email: "reviewer@integration.test",
      },
      true
    )
  ))!;

  const ownerCaller = appRouter.createCaller(context(owner));
  const workspace = await ownerCaller.workspace.create({
    name: "PostgreSQL Integration",
    brandUrl: "",
  });
  workspaceId = workspace.id;
  const reviewerInvitation = await ownerCaller.workspace.invite({
    workspaceId,
    email: reviewer.email!,
    role: "admin",
  });
  await appRouter
    .createCaller(context(reviewer))
    .workspace.acceptInvitation({ token: reviewerInvitation.token });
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
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const membership = await connection
          .getDb()
          .query.memberships.findFirst({
            where: eq(memberships.userId, owner.id),
          });
        expect(membership?.role).toBe("owner");
        const audits = await connection.getDb().select().from(auditLogs);
        expect(
          audits.some(
            row =>
              row.action === "workspace.created" &&
              row.entityId === String(workspaceId)
          )
        ).toBe(true);
      }
    );
  });

  it("binds tRPC calls to the requested tenant and rejects non-members", async () => {
    const workspace = await appRouter
      .createCaller(context(owner))
      .workspace.get({ workspaceId });
    expect(workspace.id).toBe(workspaceId);
    expect(workspace.role).toBe("owner");
    await expect(
      appRouter.createCaller(context(outsider)).workspace.get({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces invitation, suspension, restoration, removal, recycling, and follow-up lifecycles", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const outsiderCaller = appRouter.createCaller(context(outsider));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const cancelled = await ownerCaller.workspace.invite({
      workspaceId,
      email: outsider.email!,
      role: "marketer",
    });
    await expect(
      reviewerCaller.workspace.acceptInvitation({ token: cancelled.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await ownerCaller.workspace.cancelInvitation({
      workspaceId,
      invitationId: cancelled.id,
    });
    await expect(
      outsiderCaller.workspace.acceptInvitation({ token: cancelled.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const expired = await ownerCaller.workspace.invite({
      workspaceId,
      email: outsider.email!,
      role: "marketer",
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      () =>
        connection
          .getDb()
          .update(workspaceInvitations)
          .set({
            createdAt: new Date(Date.now() - 8 * 86_400_000),
            expiresAt: new Date(Date.now() - 1000),
          })
          .where(eq(workspaceInvitations.id, expired.id))
    );
    await expect(
      outsiderCaller.workspace.acceptInvitation({ token: expired.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const accepted = await ownerCaller.workspace.invite({
      workspaceId,
      email: outsider.email!,
      role: "marketer",
    });
    await expect(
      outsiderCaller.workspace.acceptInvitation({ token: accepted.token })
    ).resolves.toMatchObject({ workspaceId, role: "marketer" });
    await expect(
      outsiderCaller.workspace.acceptInvitation({ token: accepted.token })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const stored = await connection
          .getDb()
          .query.workspaceInvitations.findFirst({
            where: eq(workspaceInvitations.id, accepted.id),
          });
        expect(stored?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
        expect(stored?.tokenHash).not.toBe(accepted.token);
        expect((stored as unknown as { token?: string }).token).toBeUndefined();
      }
    );
    await ownerCaller.workspace.setMemberSuspended({
      workspaceId,
      memberUserId: outsider.id,
      suspended: true,
    });
    await expect(
      outsiderCaller.workspace.get({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const restoration = await ownerCaller.workspace.invite({
      workspaceId,
      email: outsider.email!,
      role: "marketer",
    });
    await outsiderCaller.workspace.acceptInvitation({
      token: restoration.token,
    });
    await expect(
      outsiderCaller.workspace.get({ workspaceId })
    ).resolves.toMatchObject({ id: workspaceId, role: "marketer" });
    await expect(
      ownerCaller.workspace.setMemberSuspended({
        workspaceId,
        memberUserId: owner.id,
        suspended: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      reviewerCaller.workspace.removeMember({
        workspaceId,
        memberUserId: owner.id,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const lead = await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () =>
        (
          await connection
            .getDb()
            .insert(crmLeads)
            .values({
              workspaceId,
              leadReference: "LIFECYCLE-LEAD-1",
              customerName: "Lifecycle Contact",
              email: "lifecycle@example.test",
              contactHash: createHash("sha256")
                .update("lifecycle-contact")
                .digest("hex"),
              sourceChannel: "other",
              consentBasis: "explicit_consent",
              consentNote: "Integration consent evidence",
              responseSlaDueAt: new Date(Date.now() + 3_600_000),
              submissionHash: createHash("sha256")
                .update("lifecycle-submission")
                .digest("hex"),
              assignedTo: outsider.id,
            })
            .returning()
        )[0]!
    );
    await ownerCaller.acquisition.changeLeadStage({
      workspaceId,
      leadId: lead.id,
      stage: "lost",
      lostReason: "Timing was not suitable",
      note: "Customer deferred the purchase.",
    });
    const firstFollowUp = new Date(Date.now() + 86_400_000).toISOString();
    await ownerCaller.acquisition.addActivity({
      workspaceId,
      leadId: lead.id,
      kind: "task",
      body: "Check whether the requirement returns",
      dueAt: firstFollowUp,
      markResponded: false,
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        expect(
          (
            await connection
              .getDb()
              .query.crmLeads.findFirst({ where: eq(crmLeads.id, lead.id) })
          )?.nextFollowUpAt?.toISOString()
        ).toBe(firstFollowUp);
      }
    );
    const recycledFollowUp = new Date(Date.now() + 172_800_000).toISOString();
    await ownerCaller.acquisition.recycleLead({
      workspaceId,
      leadId: lead.id,
      followUpAt: recycledFollowUp,
      responseSlaMinutes: 1440,
      note: "Reopen only after a fresh qualification call.",
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const recycled = await connection
          .getDb()
          .query.crmLeads.findFirst({ where: eq(crmLeads.id, lead.id) });
        expect(recycled).toMatchObject({
          stage: "new",
          lostReason: "",
          respondedAt: null,
        });
        expect(recycled?.nextFollowUpAt?.toISOString()).toBe(recycledFollowUp);
        const activities = await connection
          .getDb()
          .select()
          .from(crmActivities)
          .where(eq(crmActivities.leadId, lead.id));
        expect(
          activities.some(row => row.body.includes("Timing was not suitable"))
        ).toBe(true);
      }
    );
    await ownerCaller.workspace.removeMember({
      workspaceId,
      memberUserId: outsider.id,
    });
    await expect(
      outsiderCaller.workspace.get({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        expect(
          (
            await connection
              .getDb()
              .query.crmLeads.findFirst({ where: eq(crmLeads.id, lead.id) })
          )?.assignedTo
        ).toBeNull();
        const audits = await connection.getDb().select().from(auditLogs);
        expect(
          audits.some(
            row =>
              row.action === "workspace.member_removed" &&
              row.actorId === owner.id
          )
        ).toBe(true);
      }
    );
  }, 60_000);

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
      await connection.withTenantTransaction(
        { workspaceId: nested!.id, userId: owner.id },
        async () => {
          const visible = await connection.getDb().query.workspaces.findFirst({
            where: (table, { eq: equals }) => equals(table.id, nested!.id),
          });
          expect(visible?.name).toBe("Nested onboarding");
        }
      );
      const restoredIdentity = await connection.getDb().query.users.findFirst({
        where: (table, { eq: equals }) => equals(table.id, owner.id),
      });
      expect(restoredIdentity?.unionId).toBe("integration-owner");
    });
  });

  it("authenticates scoped ingestion and updates token usage in the tenant transaction", async () => {
    const response = await ingestionRoutes.request("/metrics", {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        workspaceId,
        campaignId,
        rows: [
          {
            date: "2026-11-01",
            spend: 125.5,
            revenue: 500,
            ltvRevenue: 575,
            impressions: 10000,
            clicks: 400,
            conversions: 20,
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const facts = await connection.getDb().select().from(performanceDaily);
        expect(facts).toHaveLength(1);
        expect(facts[0]?.spend).toBe("125.50");
        const token = await connection.getDb().query.apiTokens.findFirst({
          where: eq(
            apiTokens.tokenHash,
            (await import("./token-auth")).hashToken(rawToken)
          ),
        });
        expect(token?.lastUsedAt).toBeInstanceOf(Date);
      }
    );
  });

  it("discovers a published dashboard then reads only its tenant analytics", async () => {
    const token = "integrationpublishedtoken0000001";
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .insert(dashboards)
          .values({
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
      }
    );
    const result = await appRouter
      .createCaller(context())
      .data.embed({ token });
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
    const draft =
      "A human-reviewed measurement guide with sufficient substantive content for the editorial workflow and explicit evidence boundaries.";
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .update(seoProjects)
          .set({ brief: { source: "integration_fixture", evidenceNeeded: [] } })
          .where(eq(seoProjects.id, created.id));
      }
    );
    await ownerCaller.seo.saveProject({
      workspaceId,
      projectId: created.id,
      draft,
      status: "in_review",
    });
    await expect(
      ownerCaller.seo.reviewProject({
        workspaceId,
        projectId: created.id,
        decision: "approved",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.seo.reviewProject({
      workspaceId,
      projectId: created.id,
      decision: "published",
    });
    await ownerCaller.seo.recordOutcomes({
      workspaceId,
      rows: [
        {
          date: "2026-11-01",
          page: "https://integration.test/measurement",
          conversions: 4,
          revenue: 800,
        },
      ],
    });
    await ownerCaller.seo.recordCost({
      workspaceId,
      projectId: created.id,
      date: "2026-11-01",
      provider: "Integration editorial",
      category: "content",
      amount: 200,
      externalEventId: "seo-integration-cost-1",
    });
    const overview = await ownerCaller.seo.overview({
      workspaceId,
      start: "2026-11-01",
      end: "2026-11-01",
    });
    expect(overview.totals.conversions).toBe(4);
    expect(overview.totals.revenue).toBe(800);
    expect(overview.totals.cost).toBe(200);
    expect(overview.totals.roi).toBe(3);
    expect(overview.projects[0]?.project.status).toBe("published");
    expect(overview.projects[0]?.project.reviewedBy).toBe(reviewer.id);
    await expect(
      appRouter
        .createCaller(context(outsider))
        .seo.overview({ workspaceId, start: "2026-11-01", end: "2026-11-01" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("enforces independent video rights review and records blocked media without external success", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const created = await ownerCaller.video.create({
      workspaceId,
      title: "Measurement explainer",
      sourceContent:
        "An approved source article explaining warehouse measurement, organic search outcomes and content costs.",
      aspectRatio: "9:16",
    });
    const storyboard = {
      scenes: [
        {
          number: 1,
          visual: "Measurement ledger",
          narration: "Measure before generating.",
          rightsNote: "Original source",
        },
      ],
    };
    await ownerCaller.video.save({
      workspaceId,
      projectId: created.id,
      storyboard,
      status: "in_review",
    });
    await expect(
      ownerCaller.video.review({
        workspaceId,
        projectId: created.id,
        decision: "approved",
        rightsStatus: "cleared",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.video.review({
      workspaceId,
      projectId: created.id,
      decision: "approved",
      rightsStatus: "cleared",
    });
    const previous = {
      key: process.env.KIE_API_KEY,
      image: process.env.KIE_IMAGE_API_URL,
    };
    delete process.env.KIE_API_KEY;
    delete process.env.KIE_IMAGE_API_URL;
    try {
      const idempotencyKey = crypto.randomUUID();
      const first = await ownerCaller.video.startRun({
        workspaceId,
        projectId: created.id,
        stage: "image",
        prompt: "Original measurement diagram",
        idempotencyKey,
      });
      expect(first.run?.status).toBe("blocked");
      expect(first.run?.externalCallMade).toBe(false);
      expect(first.run?.externalRunId).toBeNull();
      const repeated = await ownerCaller.video.startRun({
        workspaceId,
        projectId: created.id,
        stage: "image",
        prompt: "Original measurement diagram",
        idempotencyKey,
      });
      expect(repeated.reused).toBe(true);
      expect(repeated.run?.id).toBe(first.run?.id);
      await expect(
        reviewerCaller.video.complete({
          workspaceId,
          projectId: created.id,
          finalRunId: 1,
          captionsConfirmed: true,
          accessibilityConfirmed: true,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      if (previous.key === undefined) delete process.env.KIE_API_KEY;
      else process.env.KIE_API_KEY = previous.key;
      if (previous.image === undefined) delete process.env.KIE_IMAGE_API_URL;
      else process.env.KIE_IMAGE_API_URL = previous.image;
    }
    await expect(
      appRouter.createCaller(context(outsider)).video.list({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requires a specific checksummed final render rather than an unrelated completed video stage", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const created = await ownerCaller.video.create({
      workspaceId,
      title: "Final render evidence",
      sourceContent:
        "An approved two-scene source explaining how final video evidence differs from an unrelated completed asset.",
      aspectRatio: "9:16",
    });
    const storyboard = {
      hook: "Evidence",
      audience: "Operators",
      scenes: [1, 2].map(number => ({
        number,
        durationSeconds: 5,
        visual: `Original scene ${number}`,
        narration: `Narration ${number}`,
        onScreenText: `Scene ${number}`,
        assetPrompt: `Original abstract scene ${number}`,
        rightsNote: "Original source and abstract visuals",
      })),
      callToAction: "Review the evidence",
      accessibility: {
        captions: "Caption every narration",
        audioDescription: "Describe visual evidence",
        contrastAndText: "Check final playback",
      },
      evidenceCaveats: ["No performance claim is made"],
    };
    await ownerCaller.video.save({
      workspaceId,
      projectId: created.id,
      storyboard,
      status: "in_review",
    });
    await reviewerCaller.video.review({
      workspaceId,
      projectId: created.id,
      decision: "approved",
      rightsStatus: "cleared",
    });
    const renderSpec = {
      sceneCoverage: [1, 2],
      captions: {
        language: "en",
        text: "Narration 1\nNarration 2",
        burnedIn: true,
      },
      accessibility: {
        contrastChecked: true,
        textReadable: true,
        audioDescription:
          "Both abstract scenes and on-screen evidence were described.",
      },
      metadata: {
        durationSeconds: 10,
        width: 1080,
        height: 1920,
        frameRate: 30,
      },
    };
    const finalChecksum = createHash("sha256")
      .update("synthetic-final-video-fixture")
      .digest("hex");
    const fixture = await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const db = connection.getDb();
        const files = await db
          .insert(storedFiles)
          .values([
            {
              workspaceId,
              ownerId: owner.id,
              key: `integration-${created.id}-image`,
              fileName: "image.png",
              size: 10,
              contentType: "image/png",
            },
            {
              workspaceId,
              ownerId: owner.id,
              key: `integration-${created.id}-final`,
              fileName: "final.mp4",
              size: 28,
              contentType: "video/mp4",
            },
          ])
          .returning();
        const runs = await db
          .insert(videoProductionRuns)
          .values([
            {
              workspaceId,
              projectId: created.id,
              requestedBy: owner.id,
              stage: "image",
              provider: "kie",
              status: "completed",
              input: { fixture: true },
              output: {
                bytes: 10,
                contentType: "image/png",
                checksumSha256: createHash("sha256")
                  .update("0123456789")
                  .digest("hex"),
                persistedByObjectKey: true,
              },
              externalRunId: "fixture-image-complete",
              externalCallMade: true,
              storageKey: files[0]!.key,
              idempotencyKey: crypto.randomUUID(),
              completedAt: new Date(),
            },
            {
              workspaceId,
              projectId: created.id,
              requestedBy: owner.id,
              stage: "final_render",
              provider: "tesseract",
              status: "completed",
              input: { fixture: true, renderSpec },
              output: {
                bytes: 28,
                contentType: "video/mp4",
                checksumSha256: finalChecksum,
                persistedByObjectKey: true,
              },
              externalRunId: "fixture-final-complete",
              externalCallMade: true,
              storageKey: files[1]!.key,
              idempotencyKey: crypto.randomUUID(),
              completedAt: new Date(),
            },
          ])
          .returning();
        return { unrelatedRunId: runs[0]!.id, finalRunId: runs[1]!.id };
      }
    );
    await expect(
      reviewerCaller.video.complete({
        workspaceId,
        projectId: created.id,
        finalRunId: fixture.unrelatedRunId,
        captionsConfirmed: true,
        accessibilityConfirmed: true,
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await reviewerCaller.video.complete({
      workspaceId,
      projectId: created.id,
      finalRunId: fixture.finalRunId,
      captionsConfirmed: true,
      accessibilityConfirmed: true,
    });
    const listed = await reviewerCaller.video.list({ workspaceId });
    expect(
      listed.projects.find(project => project.id === created.id)
    ).toMatchObject({
      status: "completed",
      finalChecksumSha256: finalChecksum,
      finalContentType: "video/mp4",
      finalSizeBytes: 28,
      finalDurationSeconds: "10.000",
      finalCompletedBy: reviewer.id,
    });
  });

  it("enforces permissioned outbound review, opt-out and honest Resend status", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const imported = await ownerCaller.growth.importProspects({
      workspaceId,
      rows: [
        {
          fullName: "Integration Prospect",
          profileUrl: "https://www.linkedin.com/in/integration-prospect",
          company: "Integration Ltd",
          businessEmail: "prospect@integration.test",
          engagementType: "manual",
          sourceUrl: "https://integration.test/source",
          permissionBasis: "consent",
        },
      ],
    });
    expect(imported.rows).toBe(1);
    const list = await ownerCaller.growth.list({ workspaceId });
    const prospect = list.prospects.find(
      row => row.fullName === "Integration Prospect"
    )!;
    const previousApollo = process.env.APOLLO_API_KEY;
    delete process.env.APOLLO_API_KEY;
    try {
      const enrichment = await ownerCaller.growth.enrich({
        workspaceId,
        prospectId: prospect.id,
      });
      expect(enrichment.status).toBe("blocked");
    } finally {
      if (previousApollo === undefined) delete process.env.APOLLO_API_KEY;
      else process.env.APOLLO_API_KEY = previousApollo;
    }
    const drafted = await ownerCaller.growth.createMessage({
      workspaceId,
      prospectId: prospect.id,
      subject: "Measurement workflow",
      body: "A relevant business note about your measurement workflow and a possible exchange of operational notes.",
    });
    await ownerCaller.growth.updateMessage({
      workspaceId,
      messageId: drafted.id,
      subject: "Measurement workflow",
      body: "A relevant business note about your measurement workflow and a possible exchange of operational notes.",
      submit: true,
    });
    await expect(
      ownerCaller.growth.reviewMessage({
        workspaceId,
        messageId: drafted.id,
        decision: "approved",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await reviewerCaller.growth.reviewMessage({
      workspaceId,
      messageId: drafted.id,
      decision: "approved",
    });
    const previousResend = {
      key: process.env.RESEND_API_KEY,
      from: process.env.RESEND_FROM_EMAIL,
    };
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM_EMAIL;
    try {
      const sent = await ownerCaller.growth.sendMessage({
        workspaceId,
        messageId: drafted.id,
      });
      expect(sent.status).toBe("blocked");
      const afterSend = await ownerCaller.growth.list({ workspaceId });
      const message = afterSend.messages.find(
        row => row.message.id === drafted.id
      )?.message;
      expect(message?.externalCallMade).toBe(false);
      expect(message?.externalMessageId).toBeNull();
    } finally {
      if (previousResend.key === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = previousResend.key;
      if (previousResend.from === undefined)
        delete process.env.RESEND_FROM_EMAIL;
      else process.env.RESEND_FROM_EMAIL = previousResend.from;
    }
    await ownerCaller.growth.unsubscribe({
      workspaceId,
      prospectId: prospect.id,
    });
    await expect(
      ownerCaller.growth.sendMessage({ workspaceId, messageId: drafted.id })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      appRouter.createCaller(context(outsider)).growth.list({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("records a blocked Search Console sync without claiming an external call", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    await ownerCaller.workspace.configureConnection({
      workspaceId,
      provider: "search_console",
      accountName: "Integration property",
      externalAccountId: "https://integration.test/",
      access: "read",
    });
    const previousToken = process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
    delete process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
    try {
      const result = await ownerCaller.seo.sync({
        workspaceId,
        start: "2026-11-01",
        end: "2026-11-01",
      });
      expect(result.status).toBe("blocked");
      expect(result.rows).toBe(0);
      expect(result.message).toContain("No external request was made");
    } finally {
      if (previousToken === undefined)
        delete process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
      else process.env.SEARCH_CONSOLE_ACCESS_TOKEN = previousToken;
    }
  });

  it("bootstraps the complete public demo and serves its PostgreSQL analytics", async () => {
    const publicCaller = appRouter.createCaller(context());
    const bootstrap = await publicCaller.workspace.bootstrap();
    expect(bootstrap.workspaces[0]?.name).toBe("Northstar Demo");
    expect(bootstrap.readOnlyDemo).toBe(true);
    const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const start = new Date(Date.now() - 30 * 86_400_000)
      .toISOString()
      .slice(0, 10);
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
      rationale:
        "Warehouse evidence supports validation only; no provider call is intended.",
      payload: { dailyBudget: 275 },
      riskLevel: "low",
      spendImpact: 25,
      validateOnly: true,
    });
    await reviewerCaller.approval.review({
      workspaceId,
      approvalId: validated.id,
      decision: "approved",
    });
    await expect(
      reviewerCaller.approval.execute({ workspaceId, approvalId: validated.id })
    ).resolves.toMatchObject({ status: "validated", externalCallMade: false });

    const blocked = await ownerCaller.approval.create({
      workspaceId,
      campaignId,
      title: "Block an unconnected campaign mutation",
      actionType: "campaign_pause",
      rationale:
        "This execution-capable proposal must stop because no provider connection exists.",
      payload: { status: "paused" },
      riskLevel: "medium",
      spendImpact: 0,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({
      workspaceId,
      approvalId: blocked.id,
      decision: "approved",
    });
    await expect(
      reviewerCaller.approval.execute({ workspaceId, approvalId: blocked.id })
    ).resolves.toMatchObject({ status: "blocked", externalCallMade: false });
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
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ data: [{ campaign_id: "42", spend: "10.00" }] }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await ownerCaller.tool.execute({
        workspaceId,
        toolName: "meta.get_insights",
        input: {
          connectionId: connectionRecord.id,
          start: "2026-11-01",
          end: "2026-11-02",
        },
      });
      expect(result).toMatchObject({
        status: "completed",
        externalCallMade: true,
      });
      expect(result.output.rowCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId, userId: owner.id },
        async () => {
          const run = await connection
            .getDb()
            .query.toolRuns.findFirst({ where: eq(toolRuns.id, result.id) });
          expect(run?.externalCallMade).toBe(true);
        }
      );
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
    const created = await ownerCaller.workspace.createCampaign({
      workspaceId,
      name: "Approval Adapter Campaign",
      channel: "meta",
      ownerId: owner.id,
      dailyBudget: 100,
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .update(campaigns)
          .set({ connectionId: connectionRecord.id, externalId: "42" })
          .where(
            and(
              eq(campaigns.id, created.id),
              eq(campaigns.workspaceId, workspaceId)
            )
          );
      }
    );
    const proposal = await ownerCaller.approval.create({
      workspaceId,
      campaignId: created.id,
      title: "Execute the approved provider budget",
      actionType: "budget_change",
      rationale:
        "Warehouse evidence and independent review authorize this deliberate provider mutation.",
      payload: { dailyBudget: 90 },
      riskLevel: "medium",
      spendImpact: -10,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({
      workspaceId,
      approvalId: proposal.id,
      decision: "approved",
    });
    process.env.META_ACCESS_TOKEN = "test-only-router-token";
    process.env.META_API_VERSION = "v23.0";
    process.env.META_WRITE_ENABLED = "true";
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ success: true }), { status: 200 })
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        reviewerCaller.approval.execute({
          workspaceId,
          approvalId: proposal.id,
        })
      ).resolves.toMatchObject({ status: "executed", externalCallMade: true });
      await expect(
        reviewerCaller.approval.execute({
          workspaceId,
          approvalId: proposal.id,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId, userId: owner.id },
        async () => {
          const campaign = await connection
            .getDb()
            .query.campaigns.findFirst({ where: eq(campaigns.id, created.id) });
          expect(campaign?.dailyBudget).toBe("90.00");
        }
      );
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
    const created = await ownerCaller.workspace.createCampaign({
      workspaceId,
      name: "Google Lookup Provenance Campaign",
      channel: "google",
      ownerId: owner.id,
      dailyBudget: 100,
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .update(campaigns)
          .set({ connectionId: connectionRecord.id, externalId: "42" })
          .where(
            and(
              eq(campaigns.id, created.id),
              eq(campaigns.workspaceId, workspaceId)
            )
          );
      }
    );
    const proposal = await ownerCaller.approval.create({
      workspaceId,
      campaignId: created.id,
      title: "Verify Google lookup provenance",
      actionType: "budget_change",
      rationale:
        "The mocked lookup must be recorded even when it returns no mutable budget resource.",
      payload: { dailyBudget: 90 },
      riskLevel: "medium",
      spendImpact: -10,
      validateOnly: false,
    });
    await reviewerCaller.approval.review({
      workspaceId,
      approvalId: proposal.id,
      decision: "approved",
    });
    process.env.GOOGLE_ADS_ACCESS_TOKEN = "test-only-router-google-token";
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-only-router-developer-token";
    process.env.GOOGLE_ADS_API_VERSION = "v20";
    process.env.GOOGLE_ADS_WRITE_ENABLED = "true";
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ results: [] }), { status: 200 })
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        reviewerCaller.approval.execute({
          workspaceId,
          approvalId: proposal.id,
        })
      ).resolves.toMatchObject({
        status: "failed",
        externalCallMade: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId, userId: owner.id },
        async () => {
          const campaign = await connection
            .getDb()
            .query.campaigns.findFirst({ where: eq(campaigns.id, created.id) });
          expect(campaign?.dailyBudget).toBe("100.00");
          const audit = await connection.getDb().query.auditLogs.findFirst({
            where: and(
              eq(auditLogs.action, "approval.execution_failed"),
              eq(auditLogs.entityId, String(proposal.id))
            ),
          });
          expect(audit?.metadata).toMatchObject({ externalCallMade: true });
        }
      );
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
    const imported = await ownerCaller.growth.importProspects({
      workspaceId,
      rows: [
        {
          fullName: "Decision Suppressed Contact",
          profileUrl: "https://integration.test/decision-suppressed",
          engagementType: "manual",
          sourceUrl: "https://integration.test/source",
          permissionBasis: "consent",
        },
      ],
    });
    expect(imported.rows).toBe(1);
    const growth = await ownerCaller.growth.list({ workspaceId });
    const prospect = growth.prospects.find(
      row => row.fullName === "Decision Suppressed Contact"
    )!;
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .update(prospects)
          .set({ status: "unsubscribed" })
          .where(eq(prospects.id, prospect.id));
      }
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const previousKey = process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_API_KEY;
    try {
      const missing = await ownerCaller.decision.run({
        workspaceId,
        useCase: "kimi_routing",
        text: "Draft an evidence-bound summary",
        idempotencyKey: crypto.randomUUID(),
      });
      expect(missing.run.status).toBe("blocked");
      expect(missing.run.externalCallMade).toBe(false);
      const suppressed = await ownerCaller.decision.run({
        workspaceId,
        useCase: "engager_triage",
        subjectId: prospect.id,
        text: "Please contact me",
        idempotencyKey: crypto.randomUUID(),
      });
      expect(suppressed.run.status).toBe("blocked");
      expect(suppressed.run.deterministicResult).toMatchObject({
        route: "suppressed",
        suppressionChecked: true,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      if (previousKey === undefined) delete process.env.TYPESAFE_API_KEY;
      else process.env.TYPESAFE_API_KEY = previousKey;
    }
  });

  it("runs all seven governed decisions with mocked contracts, idempotency, review and deterministic quotes", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    await ownerCaller.growth.importProspects({
      workspaceId,
      rows: [
        {
          fullName: "Decision Active Contact",
          profileUrl: "https://integration.test/decision-active",
          engagementType: "comment",
          sourceUrl: "https://integration.test/source-active",
          permissionBasis: "consent",
        },
      ],
    });
    const growth = await ownerCaller.growth.list({ workspaceId });
    const prospect = growth.prospects.find(
      row => row.fullName === "Decision Active Contact"
    )!;
    const seo = await ownerCaller.seo.createProject({
      workspaceId,
      title: "Decision SEO",
      targetQuery: "warehouse marketing roi",
      targetPage: "https://integration.test/roi",
      audience: "Marketing operators",
      searchIntent: "commercial",
    });
    const video = await ownerCaller.video.create({
      workspaceId,
      title: "Decision Video",
      sourceContent:
        "00:01 Reporting takes hours. 00:08 Reconcile it in one ledger.",
      aspectRatio: "9:16",
    });
    const creative = await ownerCaller.creative.create({
      workspaceId,
      title: "Decision Creative",
      format: "static",
      prompt: "A bounded creative claim for classification.",
    });
    const approval = await ownerCaller.approval.create({
      workspaceId,
      campaignId,
      title: "Decision approval triage",
      actionType: "budget_change",
      rationale:
        "Warehouse evidence supports a bounded validate-only budget review.",
      payload: { dailyBudget: 240 },
      riskLevel: "medium",
      spendImpact: -10,
      validateOnly: true,
    });
    const beforeApproval = (
      await ownerCaller.approval.list({ workspaceId })
    ).find(row => row.approval.id === approval.id)?.approval;
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        const answers = Object.fromEntries(
          Object.entries(body.questions).map(([name, question]) => {
            const definition = question as {
              type: string;
              criteria?: Record<string, string> | string[];
            };
            if (definition.type === "choice") {
              const options = Object.keys(definition.criteria || {});
              const selected = name === "service" ? "plumbing" : options[0];
              return [
                name,
                {
                  choice: selected,
                  confidence: 0.94,
                  probabilities: { [selected!]: 0.94 },
                },
              ];
            }
            if (definition.type === "score")
              return [
                name,
                { score: 0, confidence: 0.9, legend: definition.criteria },
              ];
            return [
              name,
              {
                noul:
                  name === "evidence_ready" || name === "standalone" ? 1 : 0,
              },
            ];
          })
        );
        return new Response(
          JSON.stringify({
            model: "jev-1.14.0",
            usage: { input_tokens: 100, output_tokens: 0 },
            answers,
          }),
          { status: 200 }
        );
      });
    vi.stubGlobal("fetch", fetchMock);
    process.env.TYPESAFE_API_KEY = "integration-only-typesafe-key";
    process.env.TYPESAFE_INPUT_USD_PER_MILLION = "0.042";
    try {
      const requests = [
        {
          useCase: "engager_triage" as const,
          subjectId: prospect.id,
          text: "We would like a product demo this week.",
        },
        {
          useCase: "seo_workflow" as const,
          subjectId: seo.id,
          text: "A draft explaining measured warehouse marketing ROI with sources.",
        },
        {
          useCase: "video_moments" as const,
          subjectId: video.id,
          text: "00:01 Reporting takes hours. 00:08 Reconcile it in one ledger.",
        },
        {
          useCase: "creative_qa" as const,
          subjectId: creative.id,
          text: "See your measured return in one ledger.",
        },
        { useCase: "approval_triage" as const, subjectId: approval.id },
        {
          useCase: "kimi_routing" as const,
          text: "Draft a concise evidence-bound campaign summary.",
        },
        {
          useCase: "local_service" as const,
          text: "A leaking sink needs a plumber.",
          zone: "central" as const,
          hours: 1,
          urgent: false,
        },
      ];
      const completed = [];
      for (const request of requests) {
        const result = await ownerCaller.decision.run({
          workspaceId,
          idempotencyKey: crypto.randomUUID(),
          ...request,
        });
        expect(result.run.status).toBe("completed");
        expect(result.run.externalCallMade).toBe(true);
        expect(result.run.resolvedModel).toBe("jev-1.14.0");
        expect(result.run.inputTokens).toBe(100);
        expect(result.run.costUsd).toBe("0.00000420");
        expect(result.run.recommendedRoute).not.toBeNull();
        completed.push(result.run);
      }
      expect(fetchMock).toHaveBeenCalledTimes(7);
      const service = completed.find(run => run.useCase === "local_service")!;
      expect(service.deterministicResult?.quote).toMatchObject({
        amount: 145,
        billableHours: 1,
      });
      expect(service.deterministicResult).toMatchObject({
        priceCalculatedBy: "deterministic_rate_card",
        actionExecuted: false,
      });
      const approvalRun = completed.find(
        run => run.useCase === "approval_triage"
      )!;
      const afterApproval = (
        await ownerCaller.approval.list({ workspaceId })
      ).find(row => row.approval.id === approval.id)?.approval;
      expect(afterApproval?.status).toBe(beforeApproval?.status);
      expect(afterApproval?.reviewedBy).toBe(beforeApproval?.reviewedBy);
      const reviewed = await reviewerCaller.decision.review({
        workspaceId,
        runId: approvalRun.id,
        disposition: "overridden",
        finalRoute: "standard_review",
        notes: "Reviewer determined no finance specialization is necessary.",
      });
      expect(reviewed.reviewDisposition).toBe("overridden");
      expect(reviewed.reviewedBy).toBe(reviewer.id);
      await expect(
        reviewerCaller.decision.review({
          workspaceId,
          runId: approvalRun.id,
          disposition: "accepted",
          finalRoute: approvalRun.recommendedRoute!,
          notes: "duplicate",
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      const kimiRequest = requests.find(
        request => request.useCase === "kimi_routing"
      )!;
      const idempotencyKey = crypto.randomUUID();
      const first = await ownerCaller.decision.run({
        workspaceId,
        idempotencyKey,
        ...kimiRequest,
      });
      const repeated = await ownerCaller.decision.run({
        workspaceId,
        idempotencyKey,
        ...kimiRequest,
      });
      expect(repeated.reused).toBe(true);
      expect(repeated.run.id).toBe(first.run.id);
      expect(fetchMock).toHaveBeenCalledTimes(8);
      const concurrentKey = crypto.randomUUID();
      const [left, right] = await Promise.all([
        ownerCaller.decision.run({
          workspaceId,
          idempotencyKey: concurrentKey,
          ...kimiRequest,
        }),
        ownerCaller.decision.run({
          workspaceId,
          idempotencyKey: concurrentKey,
          ...kimiRequest,
        }),
      ]);
      expect(left.run.id).toBe(right.run.id);
      expect([left.reused, right.reused].filter(Boolean)).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(9);
      await expect(
        appRouter.createCaller(context(outsider)).decision.list({ workspaceId })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      const reversed = await ownerCaller.decision.run({
        workspaceId,
        useCase: "approval_triage",
        subjectId: approval.id,
        idempotencyKey: crypto.randomUUID(),
        evaluationOptionOrder: "reversed",
      });
      expect(reversed.run.status).toBe("completed");
      expect(reversed.run.questionOrderHash).not.toBe(approvalRun.questionOrderHash);
      expect(reversed.run.resolvedModel).toBe(approvalRun.resolvedModel);
      const dataset = await ownerCaller.evaluation.createDataset({
        workspaceId,
        name: "Approval routing regression",
        useCase: "approval_triage",
        description: "Human-reviewed route with an exact reversed-option comparison.",
      });
      await ownerCaller.evaluation.addCase({
        workspaceId,
        datasetId: dataset.id,
        caseKey: "approval-route-order",
        decisionRunId: approvalRun.id,
        comparisonDecisionRunId: reversed.run.id,
        comparisonType: "option_order",
      });
      const generated = await ownerCaller.evaluation.generate({ workspaceId, datasetId: dataset.id });
      expect(generated.reused).toBe(false);
      expect(generated.run.caseCount).toBe(1);
      expect(generated.run.comparisonCaseCount).toBe(1);
      expect(generated.run.routeFlipCount).toBe(1);
      expect(generated.run.optionOrderChangedCount).toBe(1);
      expect(generated.run.overrideCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(10);
      const evaluation = await ownerCaller.evaluation.overview({ workspaceId, evaluationRunId: generated.run.id });
      expect(evaluation.results).toHaveLength(1);
      expect(evaluation.results[0]).toMatchObject({ expectedRoute: "standard_review", reviewDisposition: "overridden" });
      expect(evaluation.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(1);
      await expect(ownerCaller.evaluation.generate({ workspaceId, datasetId: dataset.id })).resolves.toMatchObject({ reused: true });
      await expect(appRouter.createCaller(context(outsider)).evaluation.overview({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.TYPESAFE_API_KEY;
      delete process.env.TYPESAFE_INPUT_USD_PER_MILLION;
    }
  });

  it("creates authorized SEO sites, durable schedules and non-duplicable due claims", async () => {
    const caller = appRouter.createCaller(context(owner));
    const saved = await caller.seoAdvanced.saveSite({
      workspaceId,
      name: "Integration public site",
      baseUrl: "https://example.com",
      authorizationConfirmed: true,
      maxPages: 12,
      frequency: "daily",
    });
    expect(saved.scheduleJobId).toBeGreaterThan(0);
    const sites = await caller.seoAdvanced.listSites({ workspaceId });
    expect(sites[0]).toMatchObject({
      id: saved.siteId,
      authorizationConfirmed: true,
      maxPages: 12,
      schedule: { kind: "seo_audit", frequency: "daily", enabled: true },
    });
    const claims = await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const first = await connection
          .getDb()
          .execute(sql`SELECT * FROM claim_due_seo_audits()`);
        const second = await connection
          .getDb()
          .execute(sql`SELECT * FROM claim_due_seo_audits()`);
        return { first: first.rows, second: second.rows };
      }
    );
    expect(claims.first).toHaveLength(1);
    expect(claims.first[0]).toMatchObject({
      workspace_id: String(workspaceId),
      site_id: String(saved.siteId),
    });
    expect(claims.second).toHaveLength(0);
    await expect(
      appRouter
        .createCaller(context(outsider))
        .seoAdvanced.listSites({ workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("requires scheduler configuration and a matching bearer token before claiming due work", async () => {
    const previous = process.env.SEO_INTERNAL_TOKEN;
    delete process.env.SEO_INTERNAL_TOKEN;
    try {
      const unconfigured = await seoSchedulerRoutes.request("/run-due", {
        method: "POST",
      });
      expect(unconfigured.status).toBe(503);
      process.env.SEO_INTERNAL_TOKEN = "integration-only-scheduler-token";
      const rejected = await seoSchedulerRoutes.request("/run-due", {
        method: "POST",
        headers: { authorization: "Bearer wrong-token" },
      });
      expect(rejected.status).toBe(401);
      const accepted = await seoSchedulerRoutes.request("/run-due", {
        method: "POST",
        headers: { authorization: "Bearer integration-only-scheduler-token" },
      });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({
        status: "completed",
        claimed: 0,
        outcomes: [],
      });
    } finally {
      if (previous === undefined) delete process.env.SEO_INTERNAL_TOKEN;
      else process.env.SEO_INTERNAL_TOKEN = previous;
    }
  });

  it("persists failed crawl states without converting a blocked network target into audit success", async () => {
    const caller = appRouter.createCaller(context(owner));
    const site = await caller.seoAdvanced.saveSite({
      workspaceId,
      name: "Disallowed local target",
      baseUrl: "http://127.0.0.1",
      authorizationConfirmed: true,
      maxPages: 1,
      frequency: "manual",
    });
    const result = await caller.seoAdvanced.runAudit({
      workspaceId,
      siteId: site.siteId,
    });
    expect(result).toMatchObject({ status: "failed" });
    expect(result).not.toHaveProperty("pages");
    expect(result.message).toContain("disallowed network");
    const overview = await caller.seoAdvanced.overview({
      workspaceId,
      siteId: site.siteId,
    });
    expect(overview.runs[0]).toMatchObject({
      status: "failed",
      pagesCrawled: 0,
    });
    expect(overview.pages).toHaveLength(0);
  });

  it("deduplicates backlink, review, AI-answer and digital-PR evidence with honest provenance", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId }))[0]!.id;
    const csv =
      "source_url,target_url,anchor,rel\nhttps://news.example.org/story,https://example.com/service,Service research,follow";
    expect(
      await caller.seoAdvanced.importBacklinks({
        workspaceId,
        siteId,
        csv,
        observedAt: "2026-11-30T00:00:00Z",
      })
    ).toMatchObject({ rows: 1, externalCallMade: false });
    expect(
      await caller.seoAdvanced.importBacklinks({
        workspaceId,
        siteId,
        csv,
        observedAt: "2026-11-30T00:00:00Z",
      })
    ).toMatchObject({ rows: 1 });
    const review = await caller.seoAdvanced.importObservation({
      workspaceId,
      siteId,
      kind: "review",
      observedAt: "2026-11-30T00:00:00Z",
      payload: {
        externalId: "review-real-1",
        rating: 2,
        text: "The pickup was late",
        responseStatus: "not_started",
      },
    });
    expect(review).toMatchObject({ kind: "review", externalCallMade: false });
    expect(
      await caller.seoAdvanced.saveReviewResponse({
        workspaceId,
        siteId,
        evidenceId: review.id,
        responseDraft:
          "Thank you for identifying the delay. Please contact our coordinator so we can investigate this pickup.",
        ready: true,
      })
    ).toMatchObject({
      status: "ready_for_manual_posting",
      externalCallMade: false,
    });
    await caller.seoAdvanced.importObservation({
      workspaceId,
      siteId,
      kind: "ai_answer",
      observedAt: "2026-11-30T00:00:00Z",
      payload: {
        provider: "Observed answer product",
        prompt: "Best example service?",
        answerExcerpt: "An observed answer excerpt",
        citations: [{ url: "https://example.com/service", title: "Service" }],
      },
    });
    expect(
      await caller.seoAdvanced.prepareDigitalPr({
        workspaceId,
        siteId,
        title: "Local service reliability study",
        angle:
          "A documented review of pickup reliability using tenant-approved evidence.",
        evidence:
          "Methodology and source records are attached for verification.",
        audience: "Local transport editors",
        targets: ["Example local publication"],
      })
    ).toMatchObject({ status: "prepared", externalCallMade: false });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(overview.authority).toMatchObject({
      backlinks: 1,
      referringDomains: [{ domain: "news.example.org", links: 1 }],
    });
    expect(
      overview.evidence.filter(row => row.kind === "backlink")
    ).toHaveLength(1);
    expect(
      overview.evidence.find(row => row.kind === "review")?.payload
    ).toMatchObject({ responseStatus: "ready_for_manual_posting" });
    expect(
      overview.evidence.find(row => row.kind === "ai_answer")?.externalCallMade
    ).toBe(false);
    expect(
      overview.recommendations.some(
        row => row.kind === "review_response" && row.status === "in_progress"
      )
    ).toBe(true);
  });

  it("imports crawler logs as aggregate evidence without claiming AI citations", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId }))[0]!.id;
    const text = [
      '192.0.2.1 - - [30/Nov/2026:00:00:00 +0000] "GET /service HTTP/1.1" 200 123 "-" "GPTBot/1.0"',
      '192.0.2.2 - - [30/Nov/2026:00:00:01 +0000] "GET /service HTTP/1.1" 404 123 "-" "Googlebot/2.1"',
      '192.0.2.3 - - [30/Nov/2026:00:00:02 +0000] "GET / HTTP/1.1" 200 123 "-" "Mozilla/5.0"',
    ].join("\n");
    const analysis = await caller.seoAdvanced.importLogs({
      workspaceId,
      siteId,
      text,
      observedAt: "2026-11-30T00:00:00Z",
    });
    expect(analysis).toMatchObject({
      suppliedLines: 3,
      parsedLines: 3,
      matchedRequests: 2,
      search: { requests: 1 },
      ai: { requests: 1 },
    });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(
      overview.evidence.find(row => row.kind === "ai_crawler_log")
        ?.externalCallMade
    ).toBe(false);
    expect(overview.limitations.ai).toContain("different observations");
  });

  it("detects equivalent-period content decay and retains comparison evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId })).find(
      site => site.name === "Integration public site"
    )!.id;
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const values = [];
        for (let day = 0; day < 56; day += 1) {
          const date = new Date(Date.UTC(2026, 9, 4 + day))
            .toISOString()
            .slice(0, 10);
          const recent = day >= 28;
          values.push({
            workspaceId,
            date,
            query: "example service",
            page: "https://example.com/decaying",
            country: "NG",
            device: "MOBILE",
            impressions: 100,
            clicks: recent ? 5 : 10,
            position: recent ? "9.000" : "5.000",
            source: "search_console",
          });
        }
        await connection.getDb().insert(seoMetricsDaily).values(values);
      }
    );
    const result = await caller.seoAdvanced.generateDecay({
      workspaceId,
      siteId,
      recentStart: "2026-11-01",
      recentEnd: "2026-11-28",
    });
    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0]).toMatchObject({
      state: "decay_detected",
      reason: "position_loss",
      clickChangePercent: -50,
      impressionChangePercent: 0,
    });
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    const recommendation = overview.recommendations.find(
      row => row.kind === "content_decay" && row.url.endsWith("/decaying")
    );
    expect(recommendation).toMatchObject({ status: "open", priority: "high" });
    expect(recommendation?.evidence).toMatchObject({
      periods: {
        previousStart: "2026-10-04",
        previousEnd: "2026-10-31",
        recentStart: "2026-11-01",
        recentEnd: "2026-11-28",
      },
    });
  });

  it("requires independent content approval and records missing CMS configuration without external success", async () => {
    const caller = appRouter.createCaller(context(owner));
    const siteId = (await caller.seoAdvanced.listSites({ workspaceId })).find(
      site => site.name === "Integration public site"
    )!.id;
    const project = await caller.seo.createProject({
      workspaceId,
      title: "Approved deployment project",
      targetQuery: "example service",
      targetPage: "https://example.com/service",
      audience: "Local service buyers",
      searchIntent: "commercial",
    });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        await connection
          .getDb()
          .update(seoProjects)
          .set({ brief: { source: "integration_fixture", evidenceNeeded: [] } })
          .where(eq(seoProjects.id, project.id));
      }
    );
    await caller.seo.saveProject({
      workspaceId,
      projectId: project.id,
      draft:
        "A sufficiently detailed approved draft with factual service information for the intended audience and no unsupported claims.".repeat(
          2
        ),
      status: "in_review",
    });
    await expect(
      caller.seoAdvanced.prepareDeployment({
        workspaceId,
        siteId,
        projectId: project.id,
        idempotencyKey: crypto.randomUUID(),
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await appRouter.createCaller(context(reviewer)).seo.reviewProject({
      workspaceId,
      projectId: project.id,
      decision: "published",
    });
    const prepared = await caller.seoAdvanced.prepareDeployment({
      workspaceId,
      siteId,
      projectId: project.id,
      idempotencyKey: crypto.randomUUID(),
    });
    expect(prepared.reused).toBe(false);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const submitted = await caller.seoAdvanced.submitDeployment({
        workspaceId,
        siteId,
        deploymentId: prepared.id!,
      });
      expect(submitted.status).toBe("blocked");
      expect(submitted.message).toContain("WordPress is not configured");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
    const overview = await caller.seoAdvanced.overview({ workspaceId, siteId });
    expect(
      overview.deployments.find(row => row.id === prepared.id)
    ).toMatchObject({ status: "failed", publishedAt: null, targetUrl: null });
    await expect(
      caller.seoAdvanced.verifyDeployment({
        workspaceId,
        siteId,
        deploymentId: prepared.id!,
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });
});

const launchProfileIds = new Map<string, number>();
const launchRange = { start: "2026-01-01", end: "2026-12-31" };
const launchSalesHeader =
  "sale_reference,sale_date,amount,currency,payment_method,payment_reference,customer_reference,campaign_id,description";
const launchSettlementsHeader =
  "settlement_reference,settlement_date,amount,fee,currency,provider,payment_reference";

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
        const result = await ownerCaller.launchpad.list({
          workspaceId,
          countryCode: market.code,
          domainId: domain.id,
          ...launchRange,
        });
        expect(result.profile).toMatchObject({
          id: launchProfileIds.get(`${market.code}:${domain.id}`),
          countryCode: market.code,
          domainId: domain.id,
          currency: market.currency,
        });
        expect(result.summary.checklistTotal).toBe(domain.setup.length);
        expect(result.summary.roas).toBeNull();
        expect(result.external).toEqual({
          livePaymentSync: false,
          whatsappDelivery: false,
          fxConversion: false,
          externalAccountsConnected: false,
          externalCampaignsCreated: false,
          performanceGuaranteed: false,
        });
      }
    }
    const all = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "plumbing",
      ...launchRange,
    });
    expect(all.profiles).toHaveLength(20);
    await expect(
      ownerCaller.launchpad.activate({
        workspaceId,
        countryCode: "NG",
        domainId: "premium_transport",
        businessName: "Wrong market",
        location: "Lagos",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      appRouter.createCaller(context(outsider)).launchpad.list({
        workspaceId,
        countryCode: "NG",
        domainId: "plumbing",
        ...launchRange,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("persists guided setup and performs deterministic, idempotent NGN sales and settlement reconciliation", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("NG:plumbing")!;
    const firstStep = getDomainBlueprint("NG", "plumbing")!.setup[0]!;
    const checklist = await ownerCaller.launchpad.setChecklistStep({
      workspaceId,
      profileId,
      stepId: firstStep.id,
      completed: true,
    });
    expect(checklist.checklist[firstStep.id]).toBe(true);
    await ownerCaller.launchpad.setLiteMode({
      workspaceId,
      profileId,
      enabled: false,
    });
    await expect(
      ownerCaller.launchpad.setChecklistStep({
        workspaceId,
        profileId,
        stepId: "not_in_catalog",
        completed: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const revenueBefore = await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () =>
        (
          await connection
            .getDb()
            .select({ id: revenueEvents.id })
            .from(revenueEvents)
        ).length
    );
    await ownerCaller.launchpad.recordSale({
      workspaceId,
      profileId,
      saleReference: "INTEGRATION-NG-MATCH",
      saleDate: "2026-11-01",
      amount: "1000.00",
      paymentMethod: "paystack",
      paymentReference: "INTEGRATION-NG-MATCH-REF",
      customerReference: "CUSTOMER-1",
      campaignId,
      description: "Completed integration repair",
    });
    await ownerCaller.launchpad.recordSale({
      workspaceId,
      profileId,
      saleReference: "INTEGRATION-NG-CASH",
      saleDate: "2026-11-01",
      amount: "250.50",
      paymentMethod: "cash",
      paymentReference: "",
      customerReference: "",
      campaignId: null,
      description: "Cash integration sale",
    });
    const salesCsv = `${launchSalesHeader}\nINTEGRATION-NG-PENDING,2026-11-01,400,NGN,transfer,INTEGRATION-NG-PENDING-REF,,,Pending transfer\nINTEGRATION-NG-MISMATCH,2026-11-01,500,NGN,pos,INTEGRATION-NG-MISMATCH-REF,,,Mismatch POS sale`;
    const firstSales = await ownerCaller.launchpad.importSales({
      workspaceId,
      profileId,
      csv: salesCsv,
    });
    expect(firstSales).toMatchObject({ rows: 2, inserted: 2, reused: 0 });
    expect(
      await ownerCaller.launchpad.importSales({
        workspaceId,
        profileId,
        csv: salesCsv,
      })
    ).toMatchObject({ rows: 2, inserted: 0, reused: 2 });

    const settlementsCsv = `${launchSettlementsHeader}\nINTEGRATION-NG-SET-MATCH,2026-11-02,990,10,NGN,Paystack,INTEGRATION-NG-MATCH-REF\nINTEGRATION-NG-SET-MISMATCH,2026-11-02,490,5,NGN,POS provider,INTEGRATION-NG-MISMATCH-REF\nINTEGRATION-NG-SET-ORPHAN,2026-11-02,75,0,NGN,POS provider,INTEGRATION-NG-ORPHAN-REF`;
    expect(
      await ownerCaller.launchpad.importSettlements({
        workspaceId,
        profileId,
        csv: settlementsCsv,
      })
    ).toMatchObject({ rows: 3, inserted: 3, reused: 0 });
    expect(
      await ownerCaller.launchpad.importSettlements({
        workspaceId,
        profileId,
        csv: settlementsCsv,
      })
    ).toMatchObject({ rows: 3, inserted: 0, reused: 3 });
    expect(
      await ownerCaller.launchpad.reconcile({ workspaceId, profileId })
    ).toEqual({ matched: 1, mismatched: 1, pending: 1, unmatched: 1 });

    const result = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "plumbing",
      ...launchRange,
    });
    expect(result.summary).toMatchObject({
      currency: "NGN",
      saleCount: 4,
      recordedSalesMinor: 215_050,
      campaignSalesMinor: 100_000,
      matchedSettlementMinor: 99_000,
      providerFeesMinor: 1_500,
      pendingSalesMinor: 40_000,
      mismatchSalesMinor: 50_000,
      exceptionCount: 3,
      checklistCompleted: 1,
      roas: null,
    });
    expect(
      result.sales.find(sale => sale.saleReference === "INTEGRATION-NG-MATCH")
        ?.settlementStatus
    ).toBe("matched");
    expect(
      result.sales.find(sale => sale.saleReference === "INTEGRATION-NG-CASH")
        ?.settlementStatus
    ).toBe("not_required");
    expect(
      result.sales.find(sale => sale.saleReference === "INTEGRATION-NG-PENDING")
        ?.settlementStatus
    ).toBe("pending");
    expect(
      result.sales.find(
        sale => sale.saleReference === "INTEGRATION-NG-MISMATCH"
      )?.settlementStatus
    ).toBe("mismatch");
    expect(
      result.settlements.find(
        row => row.paymentReference === "INTEGRATION-NG-ORPHAN-REF"
      )
    ).toMatchObject({
      status: "unmatched",
      matchReason:
        "No sale with this payment reference exists in this market profile.",
    });

    await expect(
      ownerCaller.launchpad.importSales({
        workspaceId,
        profileId,
        csv: `${launchSalesHeader}\nINTEGRATION-NG-PENDING,2026-11-01,401,NGN,transfer,INTEGRATION-NG-PENDING-REF,,,Changed amount`,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      ownerCaller.launchpad.importSettlements({
        workspaceId,
        profileId,
        csv: `${launchSettlementsHeader}\nINTEGRATION-NG-SET-ORPHAN,2026-11-02,74,0,NGN,POS provider,INTEGRATION-NG-ORPHAN-REF`,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      ownerCaller.launchpad.recordSale({
        workspaceId,
        profileId,
        saleReference: "INTEGRATION-NG-CROSS-CAMPAIGN",
        saleDate: "2026-11-01",
        amount: "10",
        paymentMethod: "cash",
        campaignId: 999999,
        description: "Invalid campaign",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      ownerCaller.launchpad.recordSale({
        workspaceId,
        profileId,
        saleReference: "INTEGRATION-NG-FUTURE",
        saleDate: "2099-01-01",
        amount: "10",
        paymentMethod: "cash",
        campaignId: null,
        description: "Future sale",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      ownerCaller.launchpad.recordSale({
        workspaceId,
        profileId,
        saleReference: "INTEGRATION-NG-CASH-REF",
        saleDate: "2026-11-01",
        amount: "10",
        paymentMethod: "cash",
        paymentReference: "NOT-ALLOWED",
        campaignId: null,
        description: "Invalid cash",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const revenueAfter = await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () =>
        (
          await connection
            .getDb()
            .select({ id: revenueEvents.id })
            .from(revenueEvents)
        ).length
    );
    expect(revenueAfter).toBe(revenueBefore);
    await expect(
      appRouter
        .createCaller(context(outsider))
        .launchpad.reconcile({ workspaceId, profileId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("synchronizes device drafts once and preserves financial conflicts without overwrites", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:tours_experiences")!;
    const draft = {
      workspaceId,
      profileId,
      clientDraftId: "7a6b270a-173c-4b0b-91f2-0ef7ea590001",
      saleReference: "OFFLINE-PT-001",
      saleDate: "2026-11-01",
      amount: "125.00",
      paymentMethod: "cash" as const,
      paymentReference: "",
      customerReference: "BOOKING-OFFLINE-1",
      campaignId: null,
      description: "Completed offline-device draft sale",
    };
    const first = await ownerCaller.launchpad.syncOfflineSale(draft);
    expect(first).toMatchObject({ outcome: "synced", saleId: expect.any(Number) });
    const retry = await ownerCaller.launchpad.syncOfflineSale(draft);
    expect(retry).toMatchObject({ outcome: "synced", saleId: first.saleId, receiptId: first.receiptId });
    const changed = await ownerCaller.launchpad.syncOfflineSale({ ...draft, amount: "126.00" });
    expect(changed).toMatchObject({ outcome: "conflict", saleId: null, receiptId: first.receiptId });
    const conflict = await ownerCaller.launchpad.syncOfflineSale({
      ...draft,
      clientDraftId: "7a6b270a-173c-4b0b-91f2-0ef7ea590002",
      amount: "999.00",
      description: "Conflicting details must not overwrite",
    });
    expect(conflict).toMatchObject({ outcome: "conflict", saleId: null });
    const receipts = await ownerCaller.launchpad.offlineReceipts({ workspaceId, profileId });
    expect(receipts).toHaveLength(2);
    expect(receipts.map(row => row.outcome).sort()).toEqual(["conflict", "synced"]);
    const ledger = await ownerCaller.launchpad.list({ workspaceId, countryCode: "PT", domainId: "tours_experiences", ...launchRange });
    const sales = ledger.sales.filter(row => row.saleReference === draft.saleReference);
    expect(sales).toHaveLength(1);
    expect(sales[0]).toMatchObject({ amountMinor: 12_500, description: draft.description });
    await expect(appRouter.createCaller(context(outsider)).launchpad.syncOfflineSale({
      ...draft, clientDraftId: "7a6b270a-173c-4b0b-91f2-0ef7ea590003", saleReference: "OFFLINE-PT-OUTSIDER",
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("persists only namespaced recommended setup steps and local draft ad plans", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    const blueprint = getDomainBlueprint("PT", "premium_transport")!;
    const googleGuide = recommendedGrowthGuides(blueprint).find(
      guide => guide.id === "google_business"
    )!;
    const action = googleGuide.actions[0]!;
    const stepId = growthStepId(googleGuide.id, action.id);
    const updated = await ownerCaller.launchpad.setChecklistStep({
      workspaceId,
      profileId,
      stepId,
      completed: true,
    });
    expect(updated.checklist[stepId]).toBe(true);
    await expect(
      ownerCaller.launchpad.setChecklistStep({
        workspaceId,
        profileId,
        stepId: "growth_tiktok_create",
        completed: true,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const draft = {
      workspaceId,
      profileId,
      platform: "google_ads" as const,
      objective: "enquiries" as const,
      offer:
        "A pre-booked executive airport transfer with defined waiting terms",
      audience:
        "Executive assistants and corporate travel bookers serving Lisbon arrivals",
      locations: "Lisbon and airport transfer areas actually served",
      startDate: "2026-12-15",
      schedule:
        "Run during staffed booking hours and review response coverage daily",
      responseCapacity:
        "The booking coordinator answers and pauses demand when fleet capacity is full",
      creative:
        "Original licensed vehicle and chauffeur imagery with clear pickup and waiting terms",
      callToAction: "Request a transfer quote",
      destinationUrl: "https://example.com/executive-transfer",
      dailyBudget: "100.50",
      durationDays: 7,
      contributionPerSale: "100.00",
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const saved = await ownerCaller.launchpad.saveAdPlan(draft);
      expect(saved.externalCampaignCreated).toBe(false);
      expect(saved.plan).toMatchObject({
        currency: "EUR",
        dailyBudgetMinor: 10_050,
        plannedSpendMinor: 70_350,
        breakEvenSales: 8,
        status: "draft",
        externalCampaignCreated: false,
      });
      const listed = await ownerCaller.launchpad.list({
        workspaceId,
        countryCode: "PT",
        domainId: "premium_transport",
        ...launchRange,
      });
      expect(listed.profile?.checklist[stepId]).toBe(true);
      expect(listed.summary.checklistCompleted).toBe(0);
      expect(listed.growth.plans).toHaveLength(1);
      expect(listed.growth.plans[0]).toMatchObject({
        platform: "google_ads",
        plannedSpendMinor: 70_350,
        externalCampaignCreated: false,
      });
      expect(listed.growth.mailingList.safeguards.join(" ")).toContain(
        "Do not buy, rent, scrape"
      );
      expect(listed.external).toMatchObject({
        externalAccountsConnected: false,
        externalCampaignsCreated: false,
        performanceGuaranteed: false,
      });
      const revised = await ownerCaller.launchpad.saveAdPlan({
        ...draft,
        dailyBudget: "50.00",
      });
      expect(revised.plan).toMatchObject({
        plannedSpendMinor: 35_000,
        breakEvenSales: 4,
      });
      expect(
        (
          await ownerCaller.launchpad.list({
            workspaceId,
            countryCode: "PT",
            domainId: "premium_transport",
            ...launchRange,
          })
        ).growth.plans
      ).toHaveLength(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(
      ownerCaller.launchpad.saveAdPlan({ ...draft, platform: "tiktok_ads" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      ownerCaller.launchpad.saveAdPlan({ ...draft, dailyBudget: "1.234" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      ownerCaller.launchpad.saveAdPlan({ ...draft, startDate: "2026-02-30" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      appRouter.createCaller(context(outsider)).launchpad.saveAdPlan(draft)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 30_000);

  it("keeps Portuguese EUR premium-transport bookings separate from Nigerian revenue facts", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    await ownerCaller.launchpad.recordSale({
      workspaceId,
      profileId,
      saleReference: "INTEGRATION-PT-TRANSFER",
      saleDate: "2026-11-03",
      amount: "2500.00",
      paymentMethod: "stripe",
      paymentReference: "INTEGRATION-PT-STRIPE-REF",
      customerReference: "BOOKING-1",
      campaignId,
      description: "Completed executive roadshow",
    });
    await ownerCaller.launchpad.importSettlements({
      workspaceId,
      profileId,
      csv: `${launchSettlementsHeader}\nINTEGRATION-PT-SET-1,2026-11-04,2475,25,EUR,Stripe,INTEGRATION-PT-STRIPE-REF`,
    });
    const portugal = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "PT",
      domainId: "premium_transport",
      ...launchRange,
    });
    expect(portugal.summary).toMatchObject({
      currency: "EUR",
      saleCount: 1,
      recordedSalesMinor: 250_000,
      matchedSettlementMinor: 247_500,
      providerFeesMinor: 2_500,
      exceptionCount: 0,
    });
    expect(portugal.sales[0]?.settlementStatus).toBe("matched");
    const nigeria = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "plumbing",
      ...launchRange,
    });
    expect(nigeria.summary.currency).toBe("NGN");
    expect(nigeria.summary.recordedSalesMinor).toBe(215_050);
    expect(
      nigeria.sales.some(
        sale => sale.saleReference === "INTEGRATION-PT-TRANSFER"
      )
    ).toBe(false);
    await expect(
      ownerCaller.launchpad.recordSale({
        workspaceId,
        profileId,
        saleReference: "INTEGRATION-PT-UNSUPPORTED",
        saleDate: "2026-11-03",
        amount: "10",
        paymentMethod: "paystack",
        campaignId: null,
        description: "Unsupported market method",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  }, 30_000);

  it("prepares idempotent WhatsApp links with zero external calls and records clicks without delivery claims", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("PT:premium_transport")!;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const input = {
        workspaceId,
        profileId,
        customerName: "Integration Booker",
        phone: "+351 912 345 678",
        enquiryContext: "Lisbon airport to a hotel for two passengers",
        contactPermissionConfirmed: true as const,
        idempotencyKey: "integration-handoff-key-0001",
      };
      const prepared = await ownerCaller.launchpad.prepareHandoff(input);
      expect(prepared).toMatchObject({
        reused: false,
        externalCallMade: false,
      });
      expect(prepared.handoff).toMatchObject({
        phoneE164: "+351912345678",
        externalCallMade: false,
        status: "prepared",
      });
      expect(prepared.handoff.handoffUrl).toContain(
        "https://wa.me/351912345678?text="
      );
      expect(prepared.handoff.message).toContain(
        "Lisbon airport to a hotel for two passengers"
      );
      expect(await ownerCaller.launchpad.prepareHandoff(input)).toMatchObject({
        reused: true,
        externalCallMade: false,
      });
      await expect(
        ownerCaller.launchpad.prepareHandoff({
          ...input,
          enquiryContext: "Changed trip",
          idempotencyKey: input.idempotencyKey,
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        ownerCaller.launchpad.prepareHandoff({
          ...input,
          phone: "0912345678",
          idempotencyKey: "integration-handoff-key-0002",
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(
        await ownerCaller.launchpad.markLinkClicked({
          workspaceId,
          profileId,
          handoffId: prepared.handoff.id,
        })
      ).toEqual({ ok: true, deliveryClaimed: false });
      expect(
        await ownerCaller.launchpad.markLinkClicked({
          workspaceId,
          profileId,
          handoffId: prepared.handoff.id,
        })
      ).toEqual({ ok: true, deliveryClaimed: false });
      expect(fetchMock).not.toHaveBeenCalled();
      const result = await ownerCaller.launchpad.list({
        workspaceId,
        countryCode: "PT",
        domainId: "premium_transport",
        ...launchRange,
      });
      expect(result.summary).toMatchObject({
        handoffsPrepared: 1,
        handoffLinksClicked: 1,
      });
      expect(result.handoffs[0]).toMatchObject({
        status: "link_clicked",
        externalCallMade: false,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("limits lite response rows without changing complete sales or handoff totals", async () => {
    const ownerCaller = appRouter.createCaller(context(owner));
    const profileId = launchProfileIds.get("NG:logistics_delivery")!;
    const rows = Array.from(
      { length: 7 },
      (_, index) =>
        `INTEGRATION-LITE-${index + 1},2026-11-01,100,NGN,cash,,,,Lite sale ${index + 1}`
    );
    await ownerCaller.launchpad.importSales({
      workspaceId,
      profileId,
      csv: `${launchSalesHeader}\n${rows.join("\n")}`,
    });
    for (let index = 0; index < 6; index += 1) {
      await ownerCaller.launchpad.prepareHandoff({
        workspaceId,
        profileId,
        customerName: `Lite Customer ${index + 1}`,
        phone: "+2348012345678",
        enquiryContext: `Delivery enquiry ${index + 1}`,
        contactPermissionConfirmed: true,
        idempotencyKey: `integration-lite-handoff-${index + 1}`,
      });
    }
    await ownerCaller.launchpad.setLiteMode({
      workspaceId,
      profileId,
      enabled: true,
    });
    const lite = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "logistics_delivery",
      ...launchRange,
    });
    expect(lite.liteMode).toBe(true);
    expect(lite.sales).toHaveLength(5);
    expect(lite.handoffs).toHaveLength(5);
    expect(lite.summary).toMatchObject({
      saleCount: 7,
      recordedSalesMinor: 70_000,
      handoffsPrepared: 6,
      handoffLinksClicked: 0,
    });
    const full = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "logistics_delivery",
      lite: false,
      ...launchRange,
    });
    expect(full.sales).toHaveLength(7);
    expect(full.handoffs).toHaveLength(6);
    expect(full.summary).toEqual(lite.summary);
    expect(full.liteMode).toBe(false);
    const persisted = await ownerCaller.launchpad.list({
      workspaceId,
      countryCode: "NG",
      domainId: "logistics_delivery",
      ...launchRange,
    });
    expect(persisted.liteMode).toBe(true);
  }, 60_000);

  it("serves synthetic demo launchpads publicly while blocking every demo mutation", async () => {
    const publicCaller = appRouter.createCaller(context());
    const bootstrap = await publicCaller.workspace.bootstrap();
    const demo = await publicCaller.launchpad.list({
      workspaceId: bootstrap.activeWorkspaceId,
      countryCode: "NG",
      domainId: "fashion_beauty",
      ...launchRange,
    });
    expect(demo.profile).toMatchObject({
      countryCode: "NG",
      domainId: "fashion_beauty",
      currency: "NGN",
    });
    expect(demo.summary.recordedSalesMinor).toBeGreaterThan(0);
    expect(demo.sales.every(sale => sale.source === "seed")).toBe(true);
    expect(demo.external).toEqual({
      livePaymentSync: false,
      whatsappDelivery: false,
      fxConversion: false,
      externalAccountsConnected: false,
      externalCampaignsCreated: false,
      performanceGuaranteed: false,
    });
    await expect(
      appRouter.createCaller(context(owner)).launchpad.setLiteMode({
        workspaceId: bootstrap.activeWorkspaceId,
        profileId: demo.profile!.id,
        enabled: false,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter.createCaller(context(owner)).launchpad.recordSale({
        workspaceId: bootstrap.activeWorkspaceId,
        profileId: demo.profile!.id,
        saleReference: "DEMO-MUTATION",
        saleDate: "2026-11-01",
        amount: "10",
        paymentMethod: "cash",
        campaignId: null,
        description: "Must not persist",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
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
    eligibleChannels: ["google", "whatsapp", "website"] as Array<
      "google" | "whatsapp" | "website"
    >,
    repeatPurchasesEligible: false,
    processingFeesReduceBase: true,
    refundWindowDays: 0,
    effectiveDate: "2026-01-01",
    newCustomerDefinition:
      "A new customer has no completed sale in this profile before the attributed enquiry; unknown and existing customers are excluded.",
    eligibleRevenueDefinition:
      "Eligible revenue means qualifying new-customer sales collected in full, less refunds, chargebacks, taxes, pass-through amounts and deductible processing fees.",
    exclusions:
      "Existing customers, unknown customers, duplicates, out-of-window sales, ineligible channels, unpaid sales and mismatched settlements are excluded.",
    invoiceTerms:
      "Statements are deliberately issued only after verified collection and the configured refund window; media spend remains separate and provider-paid.",
    disputeProcedure:
      "Disputed assessments are excluded from new statements until resolved; issued lines remain immutable and corrections use explicit credit lines.",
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
    qualificationNote:
      "Specific cleaning request with service location and budget confirmed",
  };

  it("versions agreements and rejects acceptance until customer and platform economics are ready", async () => {
    const caller = appRouter.createCaller(context(owner));
    revenueProfileId = launchProfileIds.get("NG:cleaning")!;
    const first = await caller.revenue.saveAgreement({
      workspaceId,
      profileId: revenueProfileId,
      ...agreementTerms,
    });
    expect(first.agreement).toMatchObject({
      version: 1,
      status: "draft",
      currency: "NGN",
      feeBasisPoints: 1000,
    });
    agreementId = first.agreement.id;
    await expect(
      caller.revenue.acceptAgreement({
        workspaceId,
        profileId: revenueProfileId,
        agreementId,
        termsConfirmed: true,
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const uneconomic = await caller.revenue.saveReadiness({
      workspaceId,
      profileId: revenueProfileId,
      ...readyInput,
      monthlyOperatingCost: "200000.00",
    });
    expect(uneconomic.readiness.ready).toBe(false);
    expect(uneconomic.readiness.missingRequirements.join(" ")).toContain(
      "do not cover"
    );
    const ready = await caller.revenue.saveReadiness({
      workspaceId,
      profileId: revenueProfileId,
      ...readyInput,
    });
    expect(ready.readiness).toMatchObject({
      ready: true,
      projectedSuccessFeeMinor: 10_000_000,
      projectedPlatformContributionMinor: 8_000_000,
    });
    const accepted = await caller.revenue.acceptAgreement({
      workspaceId,
      profileId: revenueProfileId,
      agreementId,
      termsConfirmed: true,
    });
    expect(accepted.agreement).toMatchObject({
      status: "accepted",
      acceptedBy: owner.id,
    });
    const second = await caller.revenue.saveAgreement({
      workspaceId,
      profileId: revenueProfileId,
      ...agreementTerms,
      attributionWindowDays: 45,
    });
    expect(second.agreement.version).toBe(2);
    await caller.revenue.acceptAgreement({
      workspaceId,
      profileId: revenueProfileId,
      agreementId: second.agreement.id,
      termsConfirmed: true,
    });
    agreementId = second.agreement.id;
    const view = await caller.revenue.list({
      workspaceId,
      countryCode: "NG",
      domainId: "cleaning",
    });
    expect(view.agreements.map(row => [row.version, row.status])).toEqual([
      [2, "accepted"],
      [1, "superseded"],
    ]);
    expect(view.summary).toMatchObject({
      currency: "NGN",
      performanceGuaranteed: false,
      incrementalityProven: false,
    });
    await expect(
      appRouter
        .createCaller(context(outsider))
        .revenue.list({ workspaceId, countryCode: "NG", domainId: "cleaning" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      appRouter.createCaller(context(outsider)).revenue.saveReadiness({
        workspaceId,
        profileId: revenueProfileId,
        ...readyInput,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 30_000);

  it("creates permissioned deduplicated enquiries and records their qualification and response state", async () => {
    const caller = appRouter.createCaller(context(owner));
    const created = await caller.revenue.createEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      campaignId,
      ...enquiryInput,
    });
    matchedEnquiryId = created.enquiry.id;
    expect(created.reused).toBe(false);
    expect(
      await caller.revenue.createEnquiry({
        workspaceId,
        profileId: revenueProfileId,
        campaignId,
        ...enquiryInput,
      })
    ).toMatchObject({ reused: true });
    await expect(
      caller.revenue.createEnquiry({
        workspaceId,
        profileId: revenueProfileId,
        campaignId,
        ...enquiryInput,
        customerReference: "CHANGED",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      caller.revenue.createEnquiry({
        workspaceId,
        profileId: revenueProfileId,
        campaignId: null,
        ...enquiryInput,
        enquiryReference: "REV-INELIGIBLE-CHANNEL",
        sourceChannel: "tiktok",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      caller.revenue.createEnquiry({
        workspaceId,
        profileId: revenueProfileId,
        ...enquiryInput,
        enquiryReference: "REV-UNKNOWN-CAMPAIGN",
        campaignId: 999999,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const updated = await caller.revenue.updateEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      enquiryId: matchedEnquiryId,
      stage: "won",
      customerClass: "new",
      qualificationNote: enquiryInput.qualificationNote,
      lostReason: "",
      responded: true,
    });
    expect(updated.enquiry).toMatchObject({
      stage: "won",
      respondedAt: expect.any(Date),
    });
    const cash = await caller.revenue.createEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      campaignId: null,
      ...enquiryInput,
      enquiryReference: "REV-ENQUIRY-CASH",
      customerReference: "REV-CUSTOMER-CASH",
      sourceChannel: "whatsapp",
    });
    cashEnquiryId = cash.enquiry.id;
    await caller.revenue.updateEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      enquiryId: cashEnquiryId,
      stage: "won",
      customerClass: "new",
      qualificationNote: enquiryInput.qualificationNote,
      lostReason: "",
      responded: true,
    });
  }, 30_000);

  it("bills only verified matched collection and explicitly confirmed cash, never pending or mismatched sales", async () => {
    const caller = appRouter.createCaller(context(owner));
    const matchedSale = await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-MATCH",
      saleDate: "2026-11-05",
      amount: "1000.00",
      paymentMethod: "transfer",
      paymentReference: "REV-PAY-MATCH",
      customerReference: "REV-CUSTOMER-NEW",
      campaignId,
      description: "Verified revenue assurance sale",
    });
    matchedSaleId = matchedSale.id;
    const pendingSale = await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-PENDING",
      saleDate: "2026-11-05",
      amount: "400.00",
      paymentMethod: "transfer",
      paymentReference: "REV-PAY-PENDING",
      customerReference: "REV-CUSTOMER-PENDING",
      campaignId,
      description: "Uncollected sale",
    });
    pendingSaleId = pendingSale.id;
    const cashSale = await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-CASH",
      saleDate: "2026-11-05",
      amount: "250.00",
      paymentMethod: "cash",
      paymentReference: "",
      customerReference: "REV-CUSTOMER-CASH",
      campaignId: null,
      description: "Cash collection requiring confirmation",
    });
    cashSaleId = cashSale.id;
    await caller.launchpad.importSettlements({
      workspaceId,
      profileId: revenueProfileId,
      csv: `${launchSettlementsHeader}\nREV-SET-MATCH,2026-11-06,990,10,NGN,Bank,REV-PAY-MATCH`,
    });
    const eligible = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: matchedSaleId,
      enquiryId: matchedEnquiryId,
    });
    matchedAssessmentId = eligible.assessment.id;
    expect(eligible.assessment).toMatchObject({
      agreementId,
      state: "eligible",
      evidenceTier: "verified",
      grossMinor: 100_000,
      processingFeeMinor: 1_000,
      eligibleMinor: 99_000,
      feeMinor: 9_900,
    });
    expect(eligible.assessment.explanation).toContain("Agreement v2");
    const pendingEnquiry = await caller.revenue.createEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      campaignId,
      ...enquiryInput,
      enquiryReference: "REV-ENQUIRY-PENDING",
      customerReference: "REV-CUSTOMER-PENDING",
    });
    await caller.revenue.updateEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      enquiryId: pendingEnquiry.enquiry.id,
      stage: "won",
      customerClass: "new",
      qualificationNote: enquiryInput.qualificationNote,
      lostReason: "",
      responded: true,
    });
    const pending = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: pendingSaleId,
      enquiryId: pendingEnquiry.enquiry.id,
    });
    expect(pending.assessment).toMatchObject({
      state: "pending_evidence",
      evidenceTier: "partially_supported",
      eligibleMinor: 0,
      feeMinor: 0,
    });
    expect(pending.assessment.reasonCodes).toContain("settlement_pending");
    const cashPending = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: cashSaleId,
      enquiryId: cashEnquiryId,
      cashCollectionConfirmed: false,
    });
    cashAssessmentId = cashPending.assessment.id;
    expect(cashPending.assessment).toMatchObject({
      state: "pending_evidence",
      feeMinor: 0,
    });
    expect(cashPending.assessment.reasonCodes).toContain(
      "cash_collection_unconfirmed"
    );
    const cashEligible = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: cashSaleId,
      cashCollectionConfirmed: true,
    });
    expect(cashEligible.assessment).toMatchObject({
      id: cashAssessmentId,
      enquiryId: cashEnquiryId,
      state: "eligible",
      eligibleMinor: 25_000,
      feeMinor: 2_500,
    });
  }, 60_000);

  it("excludes pre-existing, unknown, repeat and out-of-window customers without producing a fee", async () => {
    const caller = appRouter.createCaller(context(owner));
    await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-PRIOR",
      saleDate: "2026-10-01",
      amount: "50.00",
      paymentMethod: "cash",
      customerReference: "REV-CUSTOMER-EXISTING",
      campaignId: null,
      description: "Pre-existing relationship",
    });
    const existingSale = await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-EXISTING",
      saleDate: "2026-11-05",
      amount: "100.00",
      paymentMethod: "cash",
      customerReference: "REV-CUSTOMER-EXISTING",
      campaignId: null,
      description: "Excluded repeat",
    });
    existingSaleId = existingSale.id;
    const existingEnquiry = await caller.revenue.createEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      campaignId: null,
      ...enquiryInput,
      enquiryReference: "REV-ENQUIRY-EXISTING",
      customerReference: "REV-CUSTOMER-EXISTING",
      sourceChannel: "whatsapp",
    });
    await caller.revenue.updateEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      enquiryId: existingEnquiry.enquiry.id,
      stage: "won",
      customerClass: "new",
      qualificationNote: enquiryInput.qualificationNote,
      lostReason: "",
      responded: true,
    });
    const excluded = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: existingSaleId,
      enquiryId: existingEnquiry.enquiry.id,
      cashCollectionConfirmed: true,
    });
    expect(excluded.assessment).toMatchObject({
      state: "ineligible",
      customerClass: "existing",
      eligibleMinor: 0,
      feeMinor: 0,
    });
    expect(excluded.assessment.reasonCodes).toContain("existing_customer");
    const outsideSale = await caller.launchpad.recordSale({
      workspaceId,
      profileId: revenueProfileId,
      saleReference: "REV-SALE-OUTSIDE",
      saleDate: "2026-11-05",
      amount: "75.00",
      paymentMethod: "cash",
      customerReference: "REV-CUSTOMER-OUTSIDE",
      campaignId: null,
      description: "Outside window",
    });
    const outsideEnquiry = await caller.revenue.createEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      campaignId: null,
      ...enquiryInput,
      enquiryReference: "REV-ENQUIRY-OUTSIDE",
      customerReference: "REV-CUSTOMER-OUTSIDE",
      sourceChannel: "website",
      enquiryDate: "2026-09-01",
    });
    await caller.revenue.updateEnquiry({
      workspaceId,
      profileId: revenueProfileId,
      enquiryId: outsideEnquiry.enquiry.id,
      stage: "won",
      customerClass: "new",
      qualificationNote: enquiryInput.qualificationNote,
      lostReason: "",
      responded: true,
    });
    const outside = await caller.revenue.assessSale({
      workspaceId,
      profileId: revenueProfileId,
      saleId: outsideSale.id,
      enquiryId: outsideEnquiry.enquiry.id,
      cashCollectionConfirmed: true,
    });
    expect(outside.assessment).toMatchObject({
      state: "ineligible",
      feeMinor: 0,
    });
    expect(outside.assessment.reasonCodes).toContain(
      "outside_attribution_window"
    );
  }, 60_000);

  it("issues explainable statements and immutable fee history without duplicate billing", async () => {
    const caller = appRouter.createCaller(context(owner));
    const issued = await caller.revenue.issueStatement({
      workspaceId,
      profileId: revenueProfileId,
      statementReference: "REV-STATEMENT-1",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      notes: "Integration success-fee statement",
    });
    statementId = issued.statement.id;
    expect(issued.statement).toMatchObject({
      status: "issued",
      feeMinor: 12_400,
      eligibleMinor: 124_000,
      currency: "NGN",
    });
    const view = await caller.revenue.list({
      workspaceId,
      countryCode: "NG",
      domainId: "cleaning",
    });
    const statement = view.statements.find(row => row.id === statementId)!;
    expect(statement.lines).toHaveLength(2);
    expect(
      statement.lines.every(line => line.explanation.includes("Agreement v2"))
    ).toBe(true);
    expect(
      view.assessments.find(row => row.id === matchedAssessmentId)
    ).toMatchObject({ chargedFeeMinor: 9_900, outstandingFeeDeltaMinor: 0 });
    await expect(
      caller.revenue.issueStatement({
        workspaceId,
        profileId: revenueProfileId,
        statementReference: "REV-STATEMENT-DUPLICATE",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const audits = await connection.getDb().select().from(auditLogs);
        expect(
          audits.some(row => row.action === "revenue.agreement_accepted")
        ).toBe(true);
        expect(
          audits.some(
            row =>
              row.action === "revenue.statement_issued" &&
              row.entityId === String(statementId)
          )
        ).toBe(true);
      }
    );
  }, 30_000);

  it("links tenant-owned downstream outcomes without rewriting them as causal Jev revenue", async () => {
    const caller = appRouter.createCaller(context(owner));
    const evaluation = await caller.evaluation.overview({ workspaceId });
    const result = evaluation.results[0];
    expect(result).toBeDefined();
    await expect(caller.evaluation.linkOutcome({
      workspaceId,
      evaluationResultId: result.id,
      enquiryId: cashEnquiryId,
      revenueAssessmentId: matchedAssessmentId,
      linkageNote: "Mismatched integration records must be rejected before persistence.",
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const linked = await caller.evaluation.linkOutcome({
      workspaceId,
      evaluationResultId: result.id,
      enquiryId: matchedEnquiryId,
      revenueAssessmentId: matchedAssessmentId,
      linkageNote: "Synthetic integration link only; no causal attribution or incrementality is claimed.",
    });
    expect(linked).toMatchObject({
      enquiryId: matchedEnquiryId,
      revenueAssessmentId: matchedAssessmentId,
      assessmentState: "eligible",
      eligibleMinor: 99_000,
      currency: "NGN",
      linkedBy: owner.id,
    });
    await expect(caller.evaluation.linkOutcome({
      workspaceId,
      evaluationResultId: result.id,
      enquiryId: matchedEnquiryId,
      linkageNote: "A duplicate outcome snapshot must not replace the original observation.",
    })).rejects.toThrow();
    const refreshed = await caller.evaluation.overview({ workspaceId });
    expect(refreshed.outcomes).toHaveLength(1);
    expect(refreshed.outcomes[0].linkageNote).toContain("no causal attribution");
    await expect(appRouter.createCaller(context(outsider)).evaluation.linkOutcome({
      workspaceId,
      evaluationResultId: result.id,
      enquiryId: matchedEnquiryId,
      linkageNote: "An outsider cannot attach tenant revenue evidence to a result.",
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("recalculates refunds and chargebacks as deduplicated credit-line corrections", async () => {
    const caller = appRouter.createCaller(context(owner));
    const refunded = await caller.revenue.recordAdjustment({
      workspaceId,
      profileId: revenueProfileId,
      assessmentId: matchedAssessmentId,
      type: "refund",
      amount: "100.00",
      externalReference: "REV-REFUND-1",
      occurredDate: "2026-11-10",
      note: "Customer refund received",
    });
    expect(refunded.assessment).toMatchObject({
      state: "eligible",
      adjustmentMinor: 10_000,
      eligibleMinor: 89_000,
      feeMinor: 8_900,
    });
    expect(
      await caller.revenue.recordAdjustment({
        workspaceId,
        profileId: revenueProfileId,
        assessmentId: matchedAssessmentId,
        type: "refund",
        amount: "100.00",
        externalReference: "REV-REFUND-1",
        occurredDate: "2026-11-10",
        note: "Customer refund received",
      })
    ).toMatchObject({ reused: true });
    await expect(
      caller.revenue.recordAdjustment({
        workspaceId,
        profileId: revenueProfileId,
        assessmentId: matchedAssessmentId,
        type: "refund",
        amount: "101.00",
        externalReference: "REV-REFUND-1",
        occurredDate: "2026-11-10",
        note: "Changed refund",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const credit = await caller.revenue.issueStatement({
      workspaceId,
      profileId: revenueProfileId,
      statementReference: "REV-CREDIT-1",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      notes: "Refund correction",
    });
    expect(credit.statement).toMatchObject({
      feeMinor: -1_000,
      eligibleMinor: -89_000,
    });
    const chargeback = await caller.revenue.recordAdjustment({
      workspaceId,
      profileId: revenueProfileId,
      assessmentId: matchedAssessmentId,
      type: "chargeback",
      amount: "50.00",
      externalReference: "REV-CHARGEBACK-1",
      occurredDate: "2026-11-11",
      note: "Provider chargeback evidence",
    });
    expect(chargeback.assessment).toMatchObject({
      adjustmentMinor: 15_000,
      eligibleMinor: 84_000,
      feeMinor: 8_400,
    });
    const secondCredit = await caller.revenue.issueStatement({
      workspaceId,
      profileId: revenueProfileId,
      statementReference: "REV-CREDIT-2",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
    });
    expect(secondCredit.statement.feeMinor).toBe(-500);
    const view = await caller.revenue.list({
      workspaceId,
      countryCode: "NG",
      domainId: "cleaning",
    });
    expect(view.summary.issuedFeesMinor).toBe(10_900);
    expect(
      view.assessments.find(row => row.id === matchedAssessmentId)
    ).toMatchObject({
      chargedFeeMinor: 9_900,
      creditedFeeMinor: 1_500,
      outstandingFeeDeltaMinor: 0,
      adjustmentMinor: 15_000,
    });
  }, 30_000);

  it("excludes disputed amounts, resolves them through recalculation and supports statement disputes", async () => {
    const caller = appRouter.createCaller(context(owner));
    const disputed = await caller.revenue.disputeAssessment({
      workspaceId,
      profileId: revenueProfileId,
      assessmentId: matchedAssessmentId,
      reason: "Tenant requests review of the refund evidence",
    });
    expect(disputed.assessment).toMatchObject({
      state: "disputed",
      disputedBy: owner.id,
    });
    await expect(
      caller.revenue.issueStatement({
        workspaceId,
        profileId: revenueProfileId,
        statementReference: "REV-DISPUTED-NOT-ISSUED",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const resolved = await caller.revenue.resolveAssessment({
      workspaceId,
      profileId: revenueProfileId,
      assessmentId: matchedAssessmentId,
    });
    expect(resolved.assessment).toMatchObject({
      state: "eligible",
      disputeReason: "",
      feeMinor: 8_400,
    });
    const statementDispute = await caller.revenue.setStatementStatus({
      workspaceId,
      profileId: revenueProfileId,
      statementId,
      status: "disputed",
      reason: "Customer requests a line-item review",
    });
    expect(statementDispute.statement.status).toBe("disputed");
    expect(
      (
        await caller.revenue.setStatementStatus({
          workspaceId,
          profileId: revenueProfileId,
          statementId,
          status: "issued",
          reason: "Review completed without changing immutable lines",
        })
      ).statement.status
    ).toBe("issued");
  }, 30_000);

  it("deduplicates privacy-reviewed feedback with zero provider calls or acceptance claims", async () => {
    const caller = appRouter.createCaller(context(owner));
    const input = {
      workspaceId,
      profileId: revenueProfileId,
      assessmentId: matchedAssessmentId,
      provider: "google_ads" as const,
      conversionName: "eligible_collected_sale",
      idempotencyKey: "revenue-feedback-key-0001",
      privacyReviewConfirmed: true as const,
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const prepared = await caller.revenue.prepareFeedback(input);
      expect(prepared).toMatchObject({
        reused: false,
        externalCallMade: false,
        providerAccepted: false,
      });
      expect(prepared.feedback).toMatchObject({
        status: "blocked",
        externalCallMade: false,
        providerAccepted: false,
      });
      expect(prepared.feedback.payloadHash).toMatch(/^[0-9a-f]{64}$/);
      expect(await caller.revenue.prepareFeedback(input)).toMatchObject({
        reused: true,
        externalCallMade: false,
        providerAccepted: false,
      });
      expect(
        await caller.revenue.prepareFeedback({
          ...input,
          idempotencyKey: "revenue-feedback-key-0002",
        })
      ).toMatchObject({ reused: true });
      await expect(
        caller.revenue.prepareFeedback({
          ...input,
          conversionName: "changed_conversion",
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(
        caller.revenue.prepareFeedback({
          ...input,
          assessmentId: cashAssessmentId,
          idempotencyKey: "revenue-feedback-key-0003",
          provider: "tiktok_ads",
        })
      ).resolves.toMatchObject({ reused: false, externalCallMade: false });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it("derives controlled experiment results from deterministic hashed assignment and exposure evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const created = await caller.revenue.createExperiment({
      workspaceId,
      profileId: revenueProfileId,
      name: "Search landing page controlled comparison",
      hypothesis:
        "A service-specific page may increase qualified completed sales relative to the generic page.",
      baselineDescription:
        "Existing generic service page during the defined comparison period",
      comparisonDescription:
        "Service-specific page with equivalent traffic allocation and staffing",
      startDate: "2026-11-01",
      endDate: "2026-11-30",
      stoppingRule:
        "Stop after at least twenty permissioned enquiries in each group without changing the rule mid-test.",
      minimumEnquiriesPerGroup: 20,
      comparisonBasisPoints: 5000,
    });
    experimentId = created.experiment.id;
    expect(created.experiment.comparisonBasisPoints).toBe(5000);
    const insufficient = await caller.revenue.evaluateExperiment({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      baselineSales: 0,
      comparisonSales: 0,
      controlledDesignConfirmed: true,
      resultNote: "No exposure evidence has been recorded yet.",
    });
    expect(insufficient.experiment).toMatchObject({
      status: "insufficient_data",
      conclusion: "insufficient_data",
      baselineEnquiries: 0,
      comparisonEnquiries: 0,
      baselineConversionRate: null,
      comparisonConversionRate: null,
    });
    expect(insufficient.experiment.diagnostics).toMatchObject({
      minimumSamplesMet: false,
      confidenceInterval: null,
      requestedConclusionIgnored: true,
    });
    expect(insufficient.experiment.resultNote).toContain(
      "no incremental-impact conclusion"
    );

    const counts = { baseline: 0, comparison: 0 };
    let first: { subject: string; eventKey: string; evidenceReference: string; occurredAt: string } | null = null;
    for (let index = 0; counts.baseline < 20 || counts.comparison < 20; index += 1) {
      expect(index).toBeLessThan(200);
      const subject = `integration-subject-${index}`;
      const assigned = await caller.revenue.assignSubject({
        workspaceId,
        profileId: revenueProfileId,
        experimentId,
        subjectReference: subject,
      });
      const repeated = await caller.revenue.assignSubject({
        workspaceId,
        profileId: revenueProfileId,
        experimentId,
        subjectReference: subject,
      });
      expect(repeated.reused).toBe(true);
      expect(repeated.assignment).toMatchObject({
        variant: assigned.assignment.variant,
        subjectHash: assigned.assignment.subjectHash,
        allocationHash: assigned.assignment.allocationHash,
      });
      expect(assigned.assignment.subjectHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(assigned)).not.toContain(subject);
      if (counts[assigned.assignment.variant] >= 20) continue;
      const exposure = {
        workspaceId,
        profileId: revenueProfileId,
        experimentId,
        subjectReference: subject,
        eventKey: `integration-exposure-event-${index}`,
        evidenceReference: `integration-source-evidence-${index}`,
        occurredAt: "2026-11-15T12:00:00.000Z",
      };
      const recorded = await caller.revenue.recordExposure(exposure);
      expect(recorded.reused).toBe(false);
      expect(recorded.exposure.variant).toBe(assigned.assignment.variant);
      expect(recorded.exposure.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(recorded)).not.toContain(exposure.evidenceReference);
      counts[assigned.assignment.variant] += 1;
      if (!first) first = { subject, eventKey: exposure.eventKey, evidenceReference: exposure.evidenceReference, occurredAt: exposure.occurredAt };
    }
    expect(counts).toEqual({ baseline: 20, comparison: 20 });
    expect(first).not.toBeNull();
    const duplicate = await caller.revenue.recordExposure({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      subjectReference: first!.subject,
      eventKey: first!.eventKey,
      evidenceReference: first!.evidenceReference,
      occurredAt: first!.occurredAt,
    });
    expect(duplicate.reused).toBe(true);
    await expect(caller.revenue.recordExposure({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      subjectReference: first!.subject,
      eventKey: first!.eventKey,
      evidenceReference: "changed-source-evidence-for-the-same-event",
      occurredAt: first!.occurredAt,
    })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(caller.revenue.recordExposure({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      subjectReference: "unassigned-integration-subject",
      eventKey: "unassigned-integration-event",
      evidenceReference: "unassigned-source-evidence",
      occurredAt: "2026-11-15T12:00:00.000Z",
    })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });

    const uncontrolled = await caller.revenue.evaluateExperiment({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      baselineSales: 2,
      comparisonSales: 4,
      controlledDesignConfirmed: false,
      resultNote: "Traffic allocation was not controlled as declared.",
    });
    expect(uncontrolled.experiment).toMatchObject({
      status: "insufficient_data",
      conclusion: "insufficient_data",
      baselineEnquiries: 20,
      comparisonEnquiries: 20,
    });
    expect(uncontrolled.experiment.diagnostics).toMatchObject({
      minimumSamplesMet: true,
      controlledDesignConfirmed: false,
      confidenceInterval: null,
    });
    const complete = await caller.revenue.evaluateExperiment({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      baselineSales: 2,
      comparisonSales: 4,
      controlledDesignConfirmed: true,
      resultNote:
        "The declared allocation and stopping rule were followed in this test.",
    });
    expect(complete.experiment).toMatchObject({
      status: "completed",
      conclusion: "inconclusive",
      baselineConversionRate: 0.1,
      comparisonConversionRate: 0.2,
    });
    expect(complete.experiment.diagnostics?.confidenceInterval).toMatchObject({
      level: 0.95,
      method: "Newcombe hybrid score",
    });
    expect(complete.experiment.diagnostics?.confidenceInterval?.lower).toBeLessThan(0);
    expect(complete.experiment.diagnostics?.confidenceInterval?.upper).toBeGreaterThan(0);
    expect(complete.experiment.resultNote).toContain("not a guarantee");
    await expect(caller.revenue.assignSubject({
      workspaceId,
      profileId: revenueProfileId,
      experimentId,
      subjectReference: "subject-after-completion",
    })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const view = await caller.revenue.list({
      workspaceId,
      countryCode: "NG",
      domainId: "cleaning",
    });
    expect(view.experiments.find((row) => row.id === experimentId)).toMatchObject({
      comparisonBasisPoints: 5000,
      assignmentEvidence: {
        baselineExposedSubjects: 20,
        comparisonExposedSubjects: 20,
        totalExposureEvents: 40,
      },
      diagnostics: {
        confidenceInterval: { method: "Newcombe hybrid score" },
      },
    });
    expect(view.external).toEqual({
      conversionFeedbackSent: false,
      providerAcceptanceClaimed: false,
      livePaymentSync: false,
      performanceGuaranteed: false,
      incrementalityProven: false,
    });
    expect(view.summary).toMatchObject({
      pendingAssessmentCount: 1,
      ineligibleCount: 2,
      adjustmentMinor: 15_000,
      newCustomerEnquiries: 5,
      wonEnquiries: 5,
    });
  }, 30_000);

});

describe("public acquisition HTTP integration", () => {
  it("enforces origin, body, abuse, consent, deduplication, quota and tenant persistence boundaries", async () => {
    const caller = appRouter.createCaller(context(owner));
    const { acquisitionRoutes } = await import("./routes/acquisition");
    const allowedOrigin = "https://forms.integration.test";
    const created = await caller.acquisition.createForm({
      workspaceId,
      name: "HTTP acceptance form",
      allowedOrigins: [allowedOrigin],
      responseSlaMinutes: 60,
    });
    const token = created.token;
    const headers = {
      origin: allowedOrigin,
      "content-type": "application/json",
      "x-forwarded-for": "192.0.2.10",
    };

    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "OPTIONS",
          headers: { origin: allowedOrigin, "x-lead-form-token": token },
        })
      ).status
    ).toBe(204);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "OPTIONS",
          headers: {
            origin: "https://attacker.example",
            "x-lead-form-token": token,
          },
        })
      ).status
    ).toBe(403);
    const rejectedOrigin = await acquisitionRoutes.request("/touchpoints", {
      method: "POST",
      headers: { ...headers, origin: "https://attacker.example" },
      body: JSON.stringify({
        token,
        eventId: crypto.randomUUID(),
        anonymousKey: "anonymous_rejected_origin",
        sessionKey: "session_rejected_origin",
        occurredAt: new Date().toISOString(),
        landingPath: "/",
        consentGranted: true,
        clickIds: {},
      }),
    });
    expect([rejectedOrigin.status, await rejectedOrigin.text()]).toEqual([
      403,
      JSON.stringify({ error: "Form token or origin was not accepted" }),
    ]);
    expect(
      (
        await acquisitionRoutes.request("/touchpoints", {
          method: "POST",
          headers,
          body: "{",
        })
      ).status
    ).toBe(400);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: "{",
        })
      ).status
    ).toBe(400);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({ message: "x".repeat(33_000) }),
        })
      ).status
    ).toBe(413);

    const anonymousKey = "anonymous_integration_1";
    const sessionKey = "session_integration_1";
    const eventId = crypto.randomUUID();
    const touchpoint = {
      token,
      eventId,
      anonymousKey,
      sessionKey,
      occurredAt: new Date().toISOString(),
      landingPath: "/book",
      referrerHost: "google.com",
      consentGranted: true as const,
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "integration-search",
      clickIds: { gclid: "integration-gclid-123" },
    };
    expect(
      (
        await acquisitionRoutes.request("/touchpoints", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...touchpoint, consentGranted: false }),
        })
      ).status
    ).toBe(400);
    const savedTouchpoint = await acquisitionRoutes.request("/touchpoints", {
      method: "POST",
      headers,
      body: JSON.stringify(touchpoint),
    });
    expect(savedTouchpoint.status).toBe(201);
    expect(await savedTouchpoint.json()).toMatchObject({ status: "persisted" });
    expect(
      (
        await acquisitionRoutes.request("/touchpoints", {
          method: "POST",
          headers,
          body: JSON.stringify(touchpoint),
        })
      ).status
    ).toBe(429);

    const lead = {
      token,
      submissionId: crypto.randomUUID(),
      formStartedAt: Date.now() - 5000,
      website: "",
      customerName: "Integration Lead",
      email: "lead@integration.test",
      phoneE164: "",
      message: "Please provide a measured service quote.",
      privacyAccepted: true as const,
      anonymousKey,
      sessionKey,
    };
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...lead, website: "spam-bot" }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...lead,
            submissionId: crypto.randomUUID(),
            formStartedAt: Date.now(),
          }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...lead,
            submissionId: crypto.randomUUID(),
            email: "",
            phoneE164: "",
          }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...lead,
            submissionId: crypto.randomUUID(),
            privacyAccepted: false,
          }),
        })
      ).status
    ).toBe(400);
    const savedLead = await acquisitionRoutes.request("/forms/submit", {
      method: "POST",
      headers,
      body: JSON.stringify(lead),
    });
    expect(savedLead.status).toBe(201);
    const leadBody = (await savedLead.json()) as {
      status: string;
      leadReference: string;
    };
    expect(leadBody).toMatchObject({ status: "persisted" });
    const duplicate = await acquisitionRoutes.request("/forms/submit", {
      method: "POST",
      headers,
      body: JSON.stringify(lead),
    });
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({
      status: "duplicate",
      leadReference: leadBody.leadReference,
    });

    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const saved = await connection.getDb().query.crmLeads.findFirst({
          where: eq(crmLeads.leadReference, leadBody.leadReference),
        });
        const source = await connection.getDb().query.touchpoints.findFirst({
          where: eq(touchpoints.anonymousKey, anonymousKey),
        });
        expect(saved).toMatchObject({
          workspaceId,
          sourceChannel: "google",
          touchpointId: source?.id,
          consentBasis: "explicit_consent",
        });
        expect(source).toMatchObject({
          workspaceId,
          utmSource: "google",
          clickIds: { gclid: "integration-gclid-123" },
        });
      }
    );
    await connection.withTenantTransaction(
      { workspaceId: workspaceId + 100_000, userId: null },
      async () => {
        await connection.getDb().execute(sql`SET LOCAL ROLE marketing_runtime`);
        expect(
          await connection
            .getDb()
            .select()
            .from(crmLeads)
            .where(eq(crmLeads.workspaceId, workspaceId))
        ).toHaveLength(0);
        expect(
          await connection
            .getDb()
            .select()
            .from(touchpoints)
            .where(eq(touchpoints.workspaceId, workspaceId))
        ).toHaveLength(0);
      }
    );

    for (let index = 0; index < 9; index += 1) {
      const response = await acquisitionRoutes.request("/forms/submit", {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...lead,
          submissionId: crypto.randomUUID(),
          email: `lead-${index}@integration.test`,
          anonymousKey: undefined,
          sessionKey: undefined,
        }),
      });
      expect(response.status).toBe(201);
    }
    expect(
      (
        await acquisitionRoutes.request("/forms/submit", {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...lead,
            submissionId: crypto.randomUUID(),
            email: "over-quota@integration.test",
          }),
        })
      ).status
    ).toBe(429);
    const independentTouchpoint = await acquisitionRoutes.request(
      "/touchpoints",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...touchpoint,
          eventId: crypto.randomUUID(),
          anonymousKey: "anonymous_after_lead_quota",
          sessionKey: "session_after_lead_quota",
        }),
      }
    );
    expect(independentTouchpoint.status).toBe(201);
    await connection.withTenantTransaction(
      { workspaceId, userId: owner.id },
      async () => {
        const requests = await connection
          .getDb()
          .select()
          .from(publicFormRequests)
          .where(eq(publicFormRequests.workspaceId, workspaceId));
        expect(requests.filter(row => row.requestKind === "lead")).toHaveLength(
          10
        );
        expect(
          requests.filter(row => row.requestKind === "touchpoint").length
        ).toBeGreaterThanOrEqual(2);
      }
    );
  }, 60_000);
});

describe("connectivity and CRM synchronization integration", () => {
  let syncWorkspaceId: number;
  let hubSpotConnectionId: number;

  beforeAll(async () => {
    const caller = appRouter.createCaller(context(owner));
    syncWorkspaceId = (
      await caller.workspace.create({
        name: "CRM Synchronization Integration",
        brandUrl: "",
      })
    ).id;
    hubSpotConnectionId = (
      await caller.connectivity.saveDirectCredential({
        workspaceId: syncWorkspaceId,
        provider: "hubspot",
        accountName: "Synthetic HubSpot",
        credential: "hubspot-synthetic-access-token",
        credentialKind: "access_token",
      })
    ).id;
  }, 60_000);

  it("keeps HubSpot acceptance, idempotency, imports, consent, and local pipeline evidence distinct", async () => {
    const caller = appRouter.createCaller(context(owner));
    const lead = await connection.withTenantTransaction(
      { workspaceId: syncWorkspaceId, userId: owner.id },
      async () =>
        (
          await connection
            .getDb()
            .insert(crmLeads)
            .values({
              workspaceId: syncWorkspaceId,
              leadReference: "HUBSPOT-OUTBOUND-1",
              customerName: "Synthetic Outbound",
              email: "outbound@integration.test",
              contactHash: createHash("sha256")
                .update("hubspot-outbound-contact")
                .digest("hex"),
              sourceChannel: "other",
              consentBasis: "explicit_consent",
              consentNote: "Synthetic integration consent evidence",
              stage: "qualified",
              respondedAt: new Date("2026-11-20T10:00:00Z"),
              responseSlaDueAt: new Date(Date.now() + 3_600_000),
              submissionHash: createHash("sha256")
                .update("hubspot-outbound-submission")
                .digest("hex"),
            })
            .returning()
        )[0]!
    );
    const fetchMock = vi.fn().mockImplementation(async (url: unknown) => {
      const value = String(url);
      if (value.includes("account-info"))
        return new Response(
          JSON.stringify({ portalId: 4567, accountType: "TEST" }),
          { status: 200 }
        );
      if (value.includes("batch/upsert"))
        return new Response(
          JSON.stringify({
            results: [{ id: "7001", updatedAt: "2026-11-21T12:00:00Z" }],
          }),
          { status: 200 }
        );
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "7001",
              properties: {
                email: "outbound@integration.test",
                firstname: "Synthetic Updated",
                lastname: "Contact",
                message: "Changed at provider",
                hs_lastmodifieddate: "2026-11-22T12:00:00Z",
              },
            },
            {
              id: "7002",
              properties: {
                email: "inbound@integration.test",
                firstname: "Synthetic Inbound",
                hs_lastmodifieddate: "2026-11-22T13:00:00Z",
              },
            },
            { id: "invalid", properties: { email: "not-an-email" } },
          ],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(
        await caller.connectivity.testConnection({
          workspaceId: syncWorkspaceId,
          connectionId: hubSpotConnectionId,
        })
      ).toMatchObject({
        status: "connected",
        externalCallMade: true,
        externalAccountId: "4567",
      });
      const outbound = await caller.acquisition.syncLeadToHubSpot({
        workspaceId: syncWorkspaceId,
        leadId: lead.id,
        connectionId: hubSpotConnectionId,
        privacyReviewConfirmed: true,
        idempotencyKey: "hubspot-outbound-key-0001",
      });
      expect(outbound).toMatchObject({
        status: "accepted",
        externalCallMade: true,
        providerAccepted: true,
        externalId: "7001",
        idempotent: false,
      });
      expect(
        await caller.acquisition.syncLeadToHubSpot({
          workspaceId: syncWorkspaceId,
          leadId: lead.id,
          connectionId: hubSpotConnectionId,
          privacyReviewConfirmed: true,
          idempotencyKey: "hubspot-outbound-key-0001",
        })
      ).toMatchObject({ operationId: outbound.operationId, idempotent: true });
      const upsert = fetchMock.mock.calls.find(call =>
        String(call[0]).includes("batch/upsert")
      )!;
      expect(upsert[1]?.headers).toMatchObject({
        authorization: "Bearer hubspot-synthetic-access-token",
      });
      expect(JSON.parse(String(upsert[1]?.body))).toMatchObject({
        inputs: [{ idProperty: "email", id: "outbound@integration.test" }],
      });
      const inbound = await caller.connectivity.syncNow({
        workspaceId: syncWorkspaceId,
        connectionId: hubSpotConnectionId,
        mode: "manual",
        idempotencyKey: "hubspot-inbound-key-0001",
      });
      expect(inbound).toMatchObject({
        status: "completed",
        rowsRead: 3,
        rowsWritten: 2,
        externalCallMade: true,
        idempotent: false,
      });
      expect(
        await caller.connectivity.syncNow({
          workspaceId: syncWorkspaceId,
          connectionId: hubSpotConnectionId,
          mode: "manual",
          idempotencyKey: "hubspot-inbound-key-0001",
        })
      ).toMatchObject({ idempotent: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
    await connection.withTenantTransaction(
      { workspaceId: syncWorkspaceId, userId: owner.id },
      async () => {
        const links = await connection
          .getDb()
          .select()
          .from(crmProviderLinks)
          .where(eq(crmProviderLinks.workspaceId, syncWorkspaceId));
        const operations = await connection
          .getDb()
          .select()
          .from(crmSyncOperations)
          .where(eq(crmSyncOperations.workspaceId, syncWorkspaceId));
        const runs = await connection
          .getDb()
          .select()
          .from(syncRuns)
          .where(eq(syncRuns.workspaceId, syncWorkspaceId));
        const preserved = await connection
          .getDb()
          .query.crmLeads.findFirst({ where: eq(crmLeads.id, lead.id) });
        const imported = await connection
          .getDb()
          .query.crmLeads.findFirst({
            where: eq(crmLeads.leadReference, "hubspot:7002"),
          });
        expect(links).toHaveLength(2);
        expect(operations).toHaveLength(1);
        expect(operations[0]).toMatchObject({
          status: "accepted",
          externalCallMade: true,
          providerAccepted: true,
          externalId: "7001",
        });
        expect(runs[0]).toMatchObject({
          status: "completed",
          externalCallMade: true,
          rowsRead: 3,
          rowsWritten: 2,
        });
        expect(preserved).toMatchObject({
          stage: "qualified",
          customerName: "Synthetic Updated Contact",
        });
        expect(preserved?.respondedAt?.toISOString()).toBe(
          "2026-11-20T10:00:00.000Z"
        );
        expect(imported).toMatchObject({
          stage: "new",
          consentBasis: "legitimate_interest",
        });
        expect(imported?.consentNote).toContain("No marketing permission");
        expect(JSON.stringify(links)).not.toContain(
          "hubspot-synthetic-access-token"
        );
      }
    );
    const overview = await caller.connectivity.overview({
      workspaceId: syncWorkspaceId,
    });
    expect(JSON.stringify(overview)).not.toContain(
      "hubspot-synthetic-access-token"
    );
  }, 60_000);

  it("keeps the request transaction usable after a failed step inside withSavepoint", async () => {
    const rowsOf = (result: unknown) => ((result as { rows?: Record<string, unknown>[] }).rows ?? (result as Record<string, unknown>[]));
    await connection.withSystemTransaction(null, async () => {
      const db = connection.getDb();
      await expect(connection.withSavepoint(() => db.execute(sql`select 1 / 0`))).rejects.toBeTruthy();
      expect(Number(rowsOf(await db.execute(sql`select 42 as answer`))[0]?.answer)).toBe(42);
    });
    // Without the savepoint the same failure aborts the transaction: the next query is refused (the original bug).
    await expect(connection.withSystemTransaction(null, async () => {
      const db = connection.getDb();
      await db.execute(sql`select 1 / 0`).catch(() => undefined);
      await db.execute(sql`select 42 as answer`);
    })).rejects.toBeTruthy();
  }, 60_000);

  it("syncs new Stripe payments incrementally (ending_before the newest id seen), not older ones", async () => {
    const caller = appRouter.createCaller(context(owner));
    const stripeConnectionId = (
      await caller.connectivity.saveDirectCredential({
        workspaceId: syncWorkspaceId,
        provider: "stripe",
        accountName: "Synthetic Stripe pagination",
        credential: "rk_test_synthetic_pagination",
        credentialKind: "api_key",
      })
    ).id;
    // A fake Stripe list, newest first, one row per page, honouring starting_after and ending_before like Stripe.
    const intents: Record<string, unknown>[] = [];
    const add = (n: number) =>
      intents.unshift({ id: `pi_page_${n}`, object: "payment_intent", status: "succeeded", amount: 1000 * n, amount_received: 1000 * n,
        currency: "ngn", created: 1_800_000_000 + n, livemode: false, metadata: {} });
    [1, 2, 3].forEach(add);
    const listUrls: string[] = [];
    const fetchMock = vi.fn().mockImplementation(async (input: unknown) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/v1/account"))
        return new Response(JSON.stringify({ id: "acct_pagination", business_profile: { name: "Synthetic" } }), { status: 200 });
      listUrls.push(`${url.pathname}?${url.searchParams}`);
      const rows = url.pathname.endsWith("/payment_intents") ? intents : [];
      const after = url.searchParams.get("starting_after");
      const before = url.searchParams.get("ending_before");
      let page: Record<string, unknown>[];
      let hasMore: boolean;
      if (before) {
        const newer = rows.slice(0, Math.max(0, rows.findIndex(r => r.id === before)));
        page = newer.slice(-1);
        hasMore = newer.length > 1;
      } else {
        const start = after ? rows.findIndex(r => r.id === after) + 1 : 0;
        page = rows.slice(start, start + 1);
        hasMore = start + 1 < rows.length;
      }
      return new Response(JSON.stringify({ object: "list", data: page, has_more: hasMore }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await caller.connectivity.testConnection({ workspaceId: syncWorkspaceId, connectionId: stripeConnectionId });
      const full = await caller.connectivity.syncNow({
        workspaceId: syncWorkspaceId, connectionId: stripeConnectionId, mode: "backfill", idempotencyKey: "stripe-pagination-full-0001",
      });
      expect(full).toMatchObject({ status: "completed", rowsRead: 3 });
      add(4);
      add(5);
      listUrls.length = 0;
      const incremental = await caller.connectivity.syncNow({
        workspaceId: syncWorkspaceId, connectionId: stripeConnectionId, mode: "incremental", idempotencyKey: "stripe-pagination-incr-0001",
      });
      expect(incremental).toMatchObject({ status: "completed", rowsRead: 2, rowsWritten: 2 });
      expect(listUrls.filter(u => u.includes("payment_intents"))).toEqual([
        "/v1/payment_intents?limit=100&ending_before=pi_page_3",
        "/v1/payment_intents?limit=100&ending_before=pi_page_4",
      ]);
      listUrls.length = 0;
      const nothingNew = await caller.connectivity.syncNow({
        workspaceId: syncWorkspaceId, connectionId: stripeConnectionId, mode: "incremental", idempotencyKey: "stripe-pagination-incr-0002",
      });
      expect(nothingNew).toMatchObject({ status: "completed", rowsRead: 0 });
      expect(listUrls.filter(u => u.includes("payment_intents"))).toEqual(["/v1/payment_intents?limit=100&ending_before=pi_page_5"]);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("normalizes OAuth BIGINT state, rejects replay and expiry, and tracks refresh and revoke request entry", async () => {
    const caller = appRouter.createCaller(context(owner));
    const oauthConnectionId = (
      await caller.workspace.configureConnection({
        workspaceId: syncWorkspaceId,
        provider: "google_ads",
        accountName: "Synthetic Google OAuth",
        access: "write",
      })
    ).id;
    const previous = {
      id: process.env.GOOGLE_OAUTH_CLIENT_ID,
      secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    };
    process.env.GOOGLE_OAUTH_CLIENT_ID = "synthetic-client-id";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "synthetic-client-secret";
    const fetchMock = vi.fn().mockImplementation(async (url: unknown) => {
      if (String(url).includes("/revoke"))
        return new Response("", { status: 200 });
      return new Response(
        JSON.stringify({
          access_token: "synthetic-oauth-access",
          refresh_token: "synthetic-oauth-refresh",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/adwords",
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        caller.connectivity.startOAuth({
          workspaceId: syncWorkspaceId,
          connectionId: hubSpotConnectionId,
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      const started = await caller.connectivity.startOAuth({
        workspaceId: syncWorkspaceId,
        connectionId: oauthConnectionId,
      });
      const authorization = new URL(started.url);
      const state = authorization.searchParams.get("state")!;
      expect(authorization.searchParams.get("code_challenge_method")).toBe(
        "S256"
      );
      const callback = await connectivityRoutes.request(
        `/oauth/callback?state=${encodeURIComponent(state)}&code=synthetic-code`
      );
      expect(callback.status).toBe(302);
      expect(callback.headers.get("location")).toContain("oauth=authorized");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const replay = await connectivityRoutes.request(
        `/oauth/callback?state=${encodeURIComponent(state)}&code=synthetic-code`
      );
      expect(replay.headers.get("location")).toContain("oauth=invalid_state");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId: syncWorkspaceId, userId: owner.id },
        async () => {
          const credential = await connection
            .getDb()
            .query.tenantCredentials.findFirst({
              where: eq(tenantCredentials.connectionId, oauthConnectionId),
            });
          expect(credential?.ciphertext).not.toContain(
            "synthetic-oauth-access"
          );
          expect(credential?.ciphertext).not.toContain(
            "synthetic-oauth-refresh"
          );
        }
      );

      const expiredStart = await caller.connectivity.startOAuth({
        workspaceId: syncWorkspaceId,
        connectionId: oauthConnectionId,
      });
      const expiredState = new URL(expiredStart.url).searchParams.get("state")!;
      const expiredHash = createHash("sha256")
        .update(expiredState)
        .digest("hex");
      await connection.withTenantTransaction(
        { workspaceId: syncWorkspaceId, userId: owner.id },
        () =>
          connection
            .getDb()
            .update(oauthGrants)
            .set({ expiresAt: new Date(Date.now() - 1000) })
            .where(eq(oauthGrants.stateHash, expiredHash))
      );
      const expired = await connectivityRoutes.request(
        `/oauth/callback?state=${encodeURIComponent(expiredState)}&code=expired-code`
      );
      expect(expired.headers.get("location")).toContain("oauth=invalid_state");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      delete process.env.GOOGLE_OAUTH_CLIENT_ID;
      await expect(
        caller.connectivity.refresh({
          workspaceId: syncWorkspaceId,
          connectionId: oauthConnectionId,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId: syncWorkspaceId, userId: owner.id },
        async () => {
          const failure = await connection
            .getDb()
            .query.auditLogs.findFirst({
              where: and(
                eq(auditLogs.workspaceId, syncWorkspaceId),
                eq(auditLogs.action, "connection.token_refresh_failed")
              ),
            });
          expect(failure?.metadata).toMatchObject({ externalCallMade: false });
        }
      );
      process.env.GOOGLE_OAUTH_CLIENT_ID = "synthetic-client-id";
      expect(
        await caller.connectivity.refresh({
          workspaceId: syncWorkspaceId,
          connectionId: oauthConnectionId,
        })
      ).toMatchObject({ status: "connected" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        await caller.connectivity.revoke({
          workspaceId: syncWorkspaceId,
          connectionId: oauthConnectionId,
        })
      ).toMatchObject({ providerRevoked: true, externalCallMade: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await expect(
        caller.connectivity.testConnection({
          workspaceId: syncWorkspaceId,
          connectionId: oauthConnectionId,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await connection.withTenantTransaction(
        { workspaceId: syncWorkspaceId, userId: owner.id },
        async () => {
          const failure = await connection
            .getDb()
            .query.auditLogs.findFirst({
              where: and(
                eq(auditLogs.workspaceId, syncWorkspaceId),
                eq(auditLogs.action, "connection.test_failed")
              ),
            });
          expect(failure?.metadata).toMatchObject({ externalCallMade: false });
          expect(
            (
              await connection
                .getDb()
                .query.connections.findFirst({
                  where: eq(connections.id, oauthConnectionId),
                })
            )?.status
          ).toBe("action_required");
        }
      );
    } finally {
      vi.unstubAllGlobals();
      if (previous.id === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
      else process.env.GOOGLE_OAUTH_CLIENT_ID = previous.id;
      if (previous.secret === undefined)
        delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
      else process.env.GOOGLE_OAUTH_CLIENT_SECRET = previous.secret;
    }
  }, 60_000);
});

describe("revenue closure application integration", () => {
  let closureWorkspaceId: number;
  let closureCampaignId: number;
  let closureProfileId: number;
  let closureEnquiryId: number;
  let stripeConnectionId: number;
  let resendConnectionId: number;
  let closureAssessmentId: number;
  let closureStatementId: number;

  async function connector(
    kind: string,
    externalId: string,
    payload: Record<string, unknown>,
    sourceCreatedAt = new Date("2026-11-20T12:00:00Z")
  ) {
    await connection.withTenantTransaction(
      { workspaceId: closureWorkspaceId, userId: owner.id },
      () =>
        connection
          .getDb()
          .insert(connectorRecords)
          .values({
            workspaceId: closureWorkspaceId,
            connectionId: stripeConnectionId,
            recordKind: kind,
            externalId,
            payloadHash: createHash("sha256")
              .update(JSON.stringify(payload))
              .digest("hex"),
            payload,
            sourceCreatedAt,
          })
    );
  }

  beforeAll(async () => {
    const caller = appRouter.createCaller(context(owner));
    const workspace = await caller.workspace.create({
      name: "Closure Integration",
      brandUrl: "",
    });
    closureWorkspaceId = workspace.id;
    const campaign = await caller.workspace.createCampaign({
      workspaceId: closureWorkspaceId,
      name: "Closure Search",
      channel: "google",
      ownerId: owner.id,
      dailyBudget: 100,
    });
    closureCampaignId = campaign.id;
    const profile = await caller.launchpad.activate({
      workspaceId: closureWorkspaceId,
      countryCode: "NG",
      domainId: "cleaning",
      businessName: "Closure Cleaning",
      location: "Lagos",
    });
    closureProfileId = profile.id;
    const agreement = await caller.revenue.saveAgreement({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      feeBasisPoints: 1000,
      attributionWindowDays: 30,
      eligibleChannels: ["google"],
      repeatPurchasesEligible: false,
      processingFeesReduceBase: true,
      refundWindowDays: 0,
      effectiveDate: "2026-01-01",
      newCustomerDefinition:
        "A new customer has no earlier completed sale in this isolated closure profile before the permissioned enquiry.",
      eligibleRevenueDefinition:
        "Eligible revenue is a fully collected new-customer sale less deductible processing fees and documented adjustments.",
      exclusions:
        "Partial, non-live, mismatched, unlinked, existing-customer and out-of-window sales are excluded from fees.",
      invoiceTerms:
        "Issue an immutable statement only for eligible collected sales and keep provider media spend separate.",
      disputeProcedure:
        "Disputes suspend new billing for the affected assessment and corrections use explicit immutable credit lines.",
    });
    await caller.revenue.saveReadiness({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      contributionPerSale: "1000.00",
      monthlyCapacitySales: 100,
      responseOwner: "Closure Owner",
      responseHours: "Weekdays 08:00-18:00 Africa/Lagos",
      expectedMonthlyEligibleRevenue: "100000.00",
      monthlyOperatingCost: "10000.00",
      lawfulFulfilmentConfirmed: true,
      accurateRecordsConfirmed: true,
      mediaSpendSeparateConfirmed: true,
    });
    await caller.revenue.acceptAgreement({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      agreementId: agreement.agreement.id,
      termsConfirmed: true,
    });
    const enquiry = await caller.revenue.createEnquiry({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      campaignId: closureCampaignId,
      enquiryReference: "CLOSURE-ENQUIRY-1",
      customerReference: "CLOSURE-CUSTOMER-NEW",
      sourceChannel: "google",
      enquiryDate: "2026-11-19",
      customerClass: "new",
      permissionBasis: "customer_request",
      responseOwner: "Closure Owner",
      qualificationNote:
        "Customer requested and confirmed a fully specified cleaning service.",
    });
    closureEnquiryId = enquiry.enquiry.id;
    await caller.revenue.updateEnquiry({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      enquiryId: closureEnquiryId,
      stage: "won",
      customerClass: "new",
      qualificationNote:
        "Customer requested and confirmed a fully specified cleaning service.",
      lostReason: "",
      responded: true,
    });
    stripeConnectionId = (
      await caller.connectivity.saveDirectCredential({
        workspaceId: closureWorkspaceId,
        provider: "stripe",
        accountName: "Closure Stripe",
        credential: "stripe-integration-key",
        credentialKind: "api_key",
      })
    ).id;
    resendConnectionId = (
      await caller.connectivity.saveDirectCredential({
        workspaceId: closureWorkspaceId,
        provider: "resend",
        accountName: "Closure Resend",
        credential: "resend-integration-key",
        credentialKind: "api_key",
        fromEmail: "billing@integration.test",
      })
    ).id;
    await connection.withTenantTransaction(
      { workspaceId: closureWorkspaceId, userId: owner.id },
      () =>
        connection
          .getDb()
          .update(workspaces)
          .set({ currency: "NGN" })
          .where(eq(workspaces.id, closureWorkspaceId))
    );
  }, 60_000);

  it("bridges only complete live Stripe evidence, reassesses idempotently and removes stale executive revenue", async () => {
    const caller = appRouter.createCaller(context(owner));
    const metadata = {
      workspace_id: String(closureWorkspaceId),
      market_profile_id: String(closureProfileId),
      sale_reference: "CLOSURE-STRIPE-SALE-1",
      customer_reference: "CLOSURE-CUSTOMER-NEW",
      enquiry_id: String(closureEnquiryId),
      campaign_id: String(closureCampaignId),
    };
    await connector("stripe_payment_intent", "pi_closure_live", {
      status: "succeeded",
      amount: 200_000,
      amountReceived: 200_000,
      currency: "NGN",
      livemode: true,
      metadata,
    });
    await connector("stripe_charge", "ch_closure_live", {
      status: "succeeded",
      paid: true,
      paymentIntent: "pi_closure_live",
      amount: 200_000,
      amountCaptured: 200_000,
      currency: "NGN",
      livemode: true,
    });
    await connector("stripe_balance_transaction", "txn_closure_live", {
      status: "available",
      amount: 200_000,
      net: 198_000,
      fee: 2_000,
      currency: "NGN",
      type: "charge",
      source: "ch_closure_live",
    });
    await connector("stripe_payment_intent", "pi_closure_partial", {
      status: "succeeded",
      amount: 10_000,
      amountReceived: 5_000,
      currency: "NGN",
      livemode: true,
      metadata: {
        ...metadata,
        sale_reference: "CLOSURE-PARTIAL",
        customer_reference: "CLOSURE-PARTIAL-CUSTOMER",
      },
    });
    await connector("stripe_payment_intent", "pi_closure_test", {
      status: "succeeded",
      amount: 10_000,
      amountReceived: 10_000,
      currency: "NGN",
      livemode: false,
      metadata: { ...metadata, sale_reference: "CLOSURE-NON-LIVE" },
    });
    await connector("stripe_payment_intent", "pi_closure_currency", {
      status: "succeeded",
      amount: 10_000,
      amountReceived: 10_000,
      currency: "USD",
      livemode: true,
      metadata: { ...metadata, sale_reference: "CLOSURE-CURRENCY" },
    });

    const first = await caller.revenueClosure.syncStripeSales({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
    });
    expect(first).toMatchObject({ linked: 1, reused: 0, skipped: 3 });
    expect(first.reasons).toContain(
      "missing_metadata_partial_payment_or_currency_mismatch"
    );
    const repeated = await caller.revenueClosure.syncStripeSales({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
    });
    expect(repeated).toMatchObject({ linked: 1, reused: 1, skipped: 3 });
    await connection.withTenantTransaction(
      { workspaceId: closureWorkspaceId, userId: owner.id },
      async () => {
        const sales = await connection
          .getDb()
          .select()
          .from(offlineSales)
          .where(eq(offlineSales.workspaceId, closureWorkspaceId));
        const settlements = await connection
          .getDb()
          .select()
          .from(paymentSettlements)
          .where(eq(paymentSettlements.workspaceId, closureWorkspaceId));
        expect(sales).toHaveLength(1);
        expect(sales[0]).toMatchObject({
          saleReference: "CLOSURE-STRIPE-SALE-1",
          source: "stripe",
          settlementStatus: "matched",
          amountMinor: 200_000,
        });
        expect(settlements).toHaveLength(1);
        expect(settlements[0]).toMatchObject({
          settlementReference: "txn_closure_live",
          source: "stripe",
          status: "matched",
          amountMinor: 198_000,
          feeMinor: 2_000,
        });
        const assessment = await connection
          .getDb()
          .query.revenueAssessments.findFirst({
            where: eq(revenueAssessments.saleId, sales[0]!.id),
          });
        expect(assessment).toMatchObject({
          enquiryId: closureEnquiryId,
          state: "eligible",
          evidenceTier: "verified",
          grossMinor: 200_000,
          eligibleMinor: 198_000,
          feeMinor: 19_800,
        });
        closureAssessmentId = assessment!.id;
        const events = await connection
          .getDb()
          .select()
          .from(revenueEvents)
          .where(
            eq(
              revenueEvents.externalOrderId,
              `assessment:${closureAssessmentId}`
            )
          );
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          campaignId: closureCampaignId,
          revenue: "1980.00",
          ltvRevenue: "0.00",
          isNewCustomer: true,
          source: "revenue_assurance",
        });
      }
    );
    const removed = await caller.revenue.assessSale({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      saleId: (await connection.withTenantTransaction(
        { workspaceId: closureWorkspaceId, userId: owner.id },
        () =>
          connection.getDb().query.offlineSales.findFirst({
            where: eq(offlineSales.saleReference, "CLOSURE-STRIPE-SALE-1"),
          })
      ))!.id,
      enquiryId: null,
    });
    expect(removed.assessment).toMatchObject({
      id: closureAssessmentId,
      state: "ineligible",
      eligibleMinor: 0,
    });
    await connection.withTenantTransaction(
      { workspaceId: closureWorkspaceId, userId: owner.id },
      async () => {
        expect(
          await connection
            .getDb()
            .select()
            .from(revenueEvents)
            .where(
              eq(
                revenueEvents.externalOrderId,
                `assessment:${closureAssessmentId}`
              )
            )
        ).toHaveLength(0);
      }
    );
    const restored = await caller.revenue.assessSale({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      saleId: removed.assessment.saleId,
      enquiryId: closureEnquiryId,
    });
    expect(restored.assessment).toMatchObject({
      id: closureAssessmentId,
      state: "eligible",
      feeMinor: 19_800,
    });
  }, 60_000);

  it("orchestrates one-attempt checkout and statement delivery, then reconciles partial and full immutable receipts", async () => {
    const caller = appRouter.createCaller(context(owner));
    const issued = await caller.revenue.issueStatement({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
      statementReference: "CLOSURE-STATEMENT-1",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      notes: "Closure integration statement",
    });
    closureStatementId = issued.statement.id;
    expect(issued.statement).toMatchObject({
      status: "issued",
      feeMinor: 19_800,
      eligibleMinor: 198_000,
    });
    const fetchMock = vi.fn().mockImplementation(async (url: unknown) => {
      if (
        String(url).includes("checkout.stripe") ||
        String(url).includes("api.stripe.com")
      )
        return new Response(
          JSON.stringify({
            id: "cs_closure_accepted",
            url: "https://checkout.stripe.com/c/pay/cs_closure_accepted",
          }),
          { status: 200 }
        );
      return new Response(JSON.stringify({ id: "email_closure_accepted" }), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const payment = await caller.revenueClosure.createPaymentLink({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
        statementId: closureStatementId,
        connectionId: stripeConnectionId,
        successUrl: "https://closure.integration.test/success",
        cancelUrl: "https://closure.integration.test/cancel",
        idempotencyKey: "closure-checkout-key-0001",
      });
      expect(payment).toMatchObject({
        status: "accepted",
        externalCallMade: true,
        externalSessionId: "cs_closure_accepted",
      });
      expect(
        (
          await caller.revenueClosure.createPaymentLink({
            workspaceId: closureWorkspaceId,
            profileId: closureProfileId,
            statementId: closureStatementId,
            connectionId: stripeConnectionId,
            successUrl: "https://closure.integration.test/success",
            cancelUrl: "https://closure.integration.test/cancel",
            idempotencyKey: "closure-checkout-key-0001",
          })
        ).id
      ).toBe(payment.id);
      await expect(
        caller.revenueClosure.deliverStatement({
          workspaceId: closureWorkspaceId,
          profileId: closureProfileId,
          statementId: closureStatementId,
          connectionId: resendConnectionId,
          recipient: "owner@closure.test",
          from: "Billing <billing@closure.test>",
          kind: "receipt",
          idempotencyKey: "closure-receipt-early-0001",
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      const invoice = await caller.revenueClosure.deliverStatement({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
        statementId: closureStatementId,
        connectionId: resendConnectionId,
        recipient: "owner@closure.test",
        from: "Billing <billing@closure.test>",
        kind: "invoice",
        idempotencyKey: "closure-invoice-key-0001",
      });
      expect(invoice).toMatchObject({
        status: "accepted",
        externalCallMade: true,
        providerMessageId: "email_closure_accepted",
      });
      expect(
        (
          await caller.revenueClosure.deliverStatement({
            workspaceId: closureWorkspaceId,
            profileId: closureProfileId,
            statementId: closureStatementId,
            connectionId: resendConnectionId,
            recipient: "owner@closure.test",
            from: "Billing <billing@closure.test>",
            kind: "invoice",
            idempotencyKey: "closure-invoice-key-0001",
          })
        ).id
      ).toBe(invoice.id);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const stripeInit = fetchMock.mock.calls.find(call =>
        String(call[0]).includes("api.stripe.com")
      )?.[1];
      expect(stripeInit?.headers).toMatchObject({
        authorization: "Bearer stripe-integration-key",
      });
      const stripeForm = new URLSearchParams(String(stripeInit?.body));
      expect(stripeForm.get("line_items[0][price_data][unit_amount]")).toBe(
        "19800"
      );

      const statementMetadata = {
        statement_id: String(closureStatementId),
        workspace_id: String(closureWorkspaceId),
        statement_reference: "CLOSURE-STATEMENT-1",
      };
      await connector("stripe_payment_intent", "pi_statement_partial", {
        status: "succeeded",
        amount: 5_000,
        amountReceived: 5_000,
        currency: "NGN",
        livemode: true,
        metadata: statementMetadata,
      });
      const partial = await caller.revenueClosure.reconcileStatement({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
        statementId: closureStatementId,
      });
      expect(partial).toMatchObject({
        collectedMinor: 5_000,
        outstandingMinor: 14_800,
        added: 1,
      });
      expect(partial.statement.status).toBe("partially_paid");
      expect(
        (
          await caller.revenueClosure.reconcileStatement({
            workspaceId: closureWorkspaceId,
            profileId: closureProfileId,
            statementId: closureStatementId,
          })
        ).added
      ).toBe(0);
      await connector("stripe_payment_intent", "pi_statement_balance", {
        status: "succeeded",
        amount: 14_800,
        amountReceived: 14_800,
        currency: "NGN",
        livemode: true,
        metadata: statementMetadata,
      });
      await connector("stripe_payment_intent", "pi_statement_wrong", {
        status: "succeeded",
        amount: 99_999,
        amountReceived: 99_999,
        currency: "NGN",
        livemode: true,
        metadata: { ...statementMetadata, statement_id: "999999" },
      });
      const paid = await caller.revenueClosure.reconcileStatement({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
        statementId: closureStatementId,
      });
      expect(paid).toMatchObject({
        collectedMinor: 19_800,
        outstandingMinor: 0,
      });
      expect(paid.statement.status).toBe("paid");
      const receipt = await caller.revenueClosure.deliverStatement({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
        statementId: closureStatementId,
        connectionId: resendConnectionId,
        recipient: "owner@closure.test",
        from: "Billing <billing@closure.test>",
        kind: "receipt",
        idempotencyKey: "closure-receipt-key-0001",
      });
      expect(receipt).toMatchObject({
        status: "accepted",
        kind: "receipt",
        externalCallMade: true,
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      await expect(
        caller.revenueClosure.createPaymentLink({
          workspaceId: closureWorkspaceId,
          profileId: closureProfileId,
          statementId: closureStatementId,
          connectionId: stripeConnectionId,
          successUrl: "https://closure.integration.test/success",
          cancelUrl: "https://closure.integration.test/cancel",
          idempotencyKey: "closure-checkout-paid-0001",
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    } finally {
      vi.unstubAllGlobals();
    }
    await connection.withTenantTransaction(
      { workspaceId: closureWorkspaceId, userId: owner.id },
      async () => {
        expect(
          await connection
            .getDb()
            .select()
            .from(statementCollections)
            .where(eq(statementCollections.workspaceId, closureWorkspaceId))
        ).toHaveLength(2);
        const paymentLinks = await connection
          .getDb()
          .select()
          .from(statementPaymentLinks)
          .where(eq(statementPaymentLinks.workspaceId, closureWorkspaceId));
        expect(paymentLinks).toHaveLength(1);
        expect(paymentLinks[0]).toMatchObject({ status: "completed" });
        expect(
          await connection
            .getDb()
            .select()
            .from(statementDeliveries)
            .where(eq(statementDeliveries.workspaceId, closureWorkspaceId))
        ).toHaveLength(2);
        expect(
          await connection
            .getDb()
            .select()
            .from(revenueStatements)
            .where(eq(revenueStatements.workspaceId, closureWorkspaceId))
        ).toHaveLength(1);
      }
    );
    const overview = await caller.revenueClosure.overview({
      workspaceId: closureWorkspaceId,
      profileId: closureProfileId,
    });
    expect(overview.statements[0]).toMatchObject({
      status: "paid",
      collectedMinor: 19_800,
      outstandingMinor: 0,
    });
    await expect(
      appRouter.createCaller(context(outsider)).revenueClosure.overview({
        workspaceId: closureWorkspaceId,
        profileId: closureProfileId,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  }, 60_000);

  it("validates messaging configuration before entering provider request boundaries", async () => {
    const { sendTenantResendEmail, sendTenantWhatsAppTemplate } =
      await import("./providers/messaging");
    const fetchMock = vi.fn();
    const onExternalCall = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        sendTenantResendEmail({
          secret: { apiKey: "integration-key" },
          fromEmail: "not-an-email",
          to: "customer@integration.test",
          subject: "Requested update",
          text: "Requested update",
          idempotencyKey: "invalid-sender",
          onExternalCall,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        sendTenantResendEmail({
          secret: {},
          fromEmail: "news@integration.test",
          to: "customer@integration.test",
          subject: "Requested update",
          text: "Requested update",
          idempotencyKey: "missing-key",
          onExternalCall,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        sendTenantWhatsAppTemplate({
          secret: { accessToken: "integration-token" },
          phoneNumberId: "invalid",
          to: "+2348011111111",
          templateName: "service_update",
          languageCode: "en_US",
          bodyParameters: [],
          onExternalCall,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        sendTenantWhatsAppTemplate({
          secret: { accessToken: "integration-token" },
          phoneNumberId: "123456789012345",
          to: "invalid",
          templateName: "service_update",
          languageCode: "en_US",
          bodyParameters: [],
          onExternalCall,
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(onExternalCall).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("enforces permissioned Resend sending, one attempt, signed events, replay idempotency, and complaint suppression", async () => {
    const caller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const webhookSecret = `whsec_${Buffer.alloc(32, 23).toString("base64")}`;
    let emailAcceptance = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://api.resend.com/domains")
        return new Response(
          JSON.stringify({ data: [{ name: "integration.test" }] }),
          { status: 200 }
        );
      if (url === "https://api.resend.com/emails") {
        emailAcceptance += 1;
        return new Response(
          JSON.stringify({
            id: `email_integration_accepted_${emailAcceptance}`,
          }),
          { status: 200 }
        );
      }
      return new Response("unexpected", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const connectionId = (
        await caller.connectivity.saveDirectCredential({
          workspaceId,
          provider: "resend",
          accountName: "Permissioned Resend",
          credential: "resend-messaging-integration-key",
          credentialKind: "api_key",
          fromEmail: "news@integration.test",
          inboundEmail: "replies@integration.test",
          webhookSecret,
        })
      ).id;
      await caller.connectivity.testConnection({ workspaceId, connectionId });
      const listId = (
        await caller.messaging.createList({
          workspaceId,
          name: "Permissioned customers",
          description: "Explicitly evidenced subscribers",
        })
      ).id;
      await caller.messaging.importContacts({
        workspaceId,
        listId,
        rows: [
          {
            fullName: "Consented Customer",
            email: "Consented@Integration.test",
            emailConsent: true,
            emailConsentSource: "Signed checkout consent",
            whatsappOptIn: false,
            whatsappOptInSource: "",
          },
          {
            fullName: "Second Consented Customer",
            email: "second-consented@integration.test",
            emailConsent: true,
            emailConsentSource: "Signed checkout consent",
            whatsappOptIn: false,
            whatsappOptInSource: "",
          },
          {
            fullName: "No Consent",
            email: "no-consent@integration.test",
            emailConsent: false,
            emailConsentSource: "",
            whatsappOptIn: false,
            whatsappOptInSource: "",
          },
          {
            fullName: "Suppressed Customer",
            email: "suppressed@integration.test",
            emailConsent: true,
            emailConsentSource: "Signed checkout consent",
            whatsappOptIn: false,
            whatsappOptInSource: "",
          },
        ],
      });
      let overview = await caller.messaging.overview({ workspaceId });
      const suppressed = overview.contacts.find(
        contact => contact.email === "suppressed@integration.test"
      )!;
      await caller.messaging.suppressContact({
        workspaceId,
        contactId: suppressed.id,
        channel: "email",
        reason: "manual",
      });
      const segmentId = (
        await caller.messaging.createSegment({
          workspaceId,
          name: "Email permitted",
          channel: "email",
          listIds: [listId],
        })
      ).id;
      const templateId = (
        await caller.messaging.createTemplate({
          workspaceId,
          channel: "email",
          name: "Customer update",
          subject: "Hello {{first_name}}",
          body: "Hello {{full_name}}, this is your requested update.",
          providerTemplateName: "",
          providerCategory: "marketing",
          providerApproved: false,
          providerStatusEvidence: "",
          bodyParameters: [],
        })
      ).id;
      const campaignId = (
        await caller.messaging.createCampaign({
          workspaceId,
          name: "Permissioned update",
          channel: "email",
          connectionId,
          templateId,
          segmentId,
          throttlePerMinute: 1,
          scheduledFor: new Date(Date.now() + 60 * 60_000).toISOString(),
        })
      ).id;
      await caller.messaging.reviewCampaign({
        workspaceId,
        campaignId,
        decision: "submit",
      });
      await expect(
        caller.messaging.reviewCampaign({
          workspaceId,
          campaignId,
          decision: "approve",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await reviewerCaller.messaging.reviewCampaign({
        workspaceId,
        campaignId,
        decision: "approve",
      });
      overview = await caller.messaging.overview({ workspaceId });
      const queued = overview.deliveries.filter(
        delivery => delivery.campaignId === campaignId
      );
      expect(queued).toHaveLength(2);
      expect(
        queued.every(
          delivery =>
            delivery.status === "queued" &&
            delivery.attemptCount === 0 &&
            !delivery.externalCallMade
        )
      ).toBe(true);
      const scheduled = await caller.messaging.dispatchCampaign({
        workspaceId,
        campaignId,
      });
      expect(scheduled).toMatchObject({ scheduled: true, results: [] });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await connection.withTenantTransaction(
        { workspaceId, userId: owner.id },
        async () => {
          await connection
            .getDb()
            .update(messagingCampaigns)
            .set({ scheduledFor: new Date(Date.now() - 1000) })
            .where(eq(messagingCampaigns.id, campaignId));
          await connection
            .getDb()
            .update(messagingDeliveries)
            .set({ scheduledFor: new Date(Date.now() - 1000) })
            .where(eq(messagingDeliveries.campaignId, campaignId));
        }
      );
      process.env.AUTOMATION_INTERNAL_TOKEN =
        "integration-messaging-scheduler-token";
      expect(
        (await messagingRoutes.request("/internal/run-due", { method: "POST" }))
          .status
      ).toBe(401);
      const scheduledRun = await messagingRoutes.request("/internal/run-due", {
        method: "POST",
        headers: {
          authorization: "Bearer integration-messaging-scheduler-token",
        },
      });
      delete process.env.AUTOMATION_INTERNAL_TOKEN;
      expect(scheduledRun.status).toBe(200);
      expect(await scheduledRun.json()).toMatchObject({
        status: "completed",
        claimed: 1,
        automaticProviderRetries: 0,
        outcomes: [
          { kind: "campaign", id: campaignId, attempts: 1, throttled: false },
        ],
      });
      overview = await caller.messaging.overview({ workspaceId });
      expect(
        overview.deliveries.find(
          delivery =>
            delivery.campaignId === campaignId &&
            delivery.externalMessageId === "email_integration_accepted_1"
        )
      ).toMatchObject({ status: "accepted", attemptCount: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(
        await caller.messaging.dispatchCampaign({ workspaceId, campaignId })
      ).toMatchObject({ throttled: true, results: [] });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await connection.withTenantTransaction(
        { workspaceId, userId: owner.id },
        async () => {
          await connection
            .getDb()
            .update(messagingDeliveries)
            .set({ lastAttemptAt: new Date(Date.now() - 120_000) })
            .where(
              and(
                eq(messagingDeliveries.campaignId, campaignId),
                eq(
                  messagingDeliveries.externalMessageId,
                  "email_integration_accepted_1"
                )
              )
            );
        }
      );
      const secondDispatch = await caller.messaging.dispatchCampaign({
        workspaceId,
        campaignId,
      });
      expect(secondDispatch.results[0]).toMatchObject({
        status: "accepted",
        externalMessageId: "email_integration_accepted_2",
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        await caller.messaging.dispatchCampaign({ workspaceId, campaignId })
      ).toMatchObject({ completed: true, results: [] });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const sendEvent = async (
        type: string,
        eventId: string,
        valid = true,
        createdAt = "2026-11-30T00:00:00.000Z"
      ) => {
        const raw = JSON.stringify({
          type,
          created_at: createdAt,
          data: {
            email_id: "email_integration_accepted_1",
            to: ["consented@integration.test"],
            subject: "Hello Consented",
          },
        });
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac(
          "sha256",
          Buffer.from(webhookSecret.slice(6), "base64")
        )
          .update(`${eventId}.${timestamp}.${raw}`)
          .digest("base64");
        return messagingRoutes.request("/resend", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "svix-id": eventId,
            "svix-timestamp": timestamp,
            "svix-signature": valid ? `v1,${signature}` : "v1,aW52YWxpZA==",
          },
          body: raw,
        });
      };
      expect(
        (await sendEvent("email.delivered", "evt_resend_invalid", false)).status
      ).toBe(401);
      const delivered = await sendEvent(
        "email.delivered",
        "evt_resend_delivered"
      );
      expect(delivered.status).toBe(200);
      expect(await delivered.json()).toMatchObject({ status: "persisted" });
      expect(
        await (
          await sendEvent("email.delivered", "evt_resend_delivered")
        ).json()
      ).toMatchObject({ status: "duplicate" });
      expect(
        (
          await sendEvent(
            "email.sent",
            "evt_resend_stale_sent",
            true,
            "2026-11-29T23:59:00.000Z"
          )
        ).status
      ).toBe(200);
      overview = await caller.messaging.overview({ workspaceId });
      const firstDelivery = overview.deliveries.find(
        row => row.externalMessageId === "email_integration_accepted_1"
      )!;
      expect(firstDelivery).toMatchObject({
        status: "delivered",
        lastEventAt: new Date("2026-11-30T00:00:00.000Z"),
      });
      expect(
        (await sendEvent("email.complained", "evt_resend_complained")).status
      ).toBe(200);
      overview = await caller.messaging.overview({ workspaceId });
      const delivery = overview.deliveries.find(
        row => row.externalMessageId === "email_integration_accepted_1"
      )!;
      expect(delivery).toMatchObject({
        status: "complained",
        providerAccepted: true,
        attemptCount: 1,
        externalCallMade: true,
      });
      expect(
        overview.events.filter(event => event.deliveryId === delivery.id)
      ).toHaveLength(3);
      expect(
        overview.suppressions.some(
          row =>
            row.contactId === delivery.contactId &&
            row.reason === "complaint" &&
            row.active
        )
      ).toBe(true);
      await expect(
        appRouter
          .createCaller(context(outsider))
          .messaging.overview({ workspaceId })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("keeps WhatsApp acceptance, signed status, explicit replies, opt-out, and sequence consent separate", async () => {
    const caller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const appSecret = "whatsapp-integration-app-secret";
    const phoneNumberId = "123456789012345";
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes(`/${phoneNumberId}?`))
        return new Response(
          JSON.stringify({
            id: phoneNumberId,
            display_phone_number: "+2348000000000",
          }),
          { status: 200 }
        );
      if (url.endsWith(`/${phoneNumberId}/messages`))
        return new Response(
          JSON.stringify({ messages: [{ id: "wamid.integration.accepted" }] }),
          { status: 200 }
        );
      return new Response("unexpected", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const connectionId = (
        await caller.connectivity.saveDirectCredential({
          workspaceId,
          provider: "whatsapp",
          accountName: "Permissioned WhatsApp",
          externalAccountId: phoneNumberId,
          credential: "whatsapp-integration-access-token",
          credentialKind: "access_token",
          appSecret,
          verifyToken: "whatsapp-integration-verify-token",
        })
      ).id;
      await caller.connectivity.testConnection({ workspaceId, connectionId });
      const listId = (
        await caller.messaging.createList({
          workspaceId,
          name: "WhatsApp opt-ins",
          description: "Explicit opt-in evidence",
        })
      ).id;
      await caller.messaging.importContacts({
        workspaceId,
        listId,
        rows: [
          {
            fullName: "WhatsApp Customer",
            phoneE164: "+2348011111111",
            emailConsent: false,
            emailConsentSource: "",
            whatsappOptIn: true,
            whatsappOptInSource: "Signed service-request opt-in",
          },
          {
            fullName: "No WhatsApp Opt In",
            phoneE164: "+2348022222222",
            emailConsent: false,
            emailConsentSource: "",
            whatsappOptIn: false,
            whatsappOptInSource: "",
          },
        ],
      });
      const segmentId = (
        await caller.messaging.createSegment({
          workspaceId,
          name: "WhatsApp permitted",
          channel: "whatsapp",
          listIds: [listId],
        })
      ).id;
      const templateId = (
        await caller.messaging.createTemplate({
          workspaceId,
          channel: "whatsapp",
          name: "Service notification",
          subject: "",
          body: "Hello {{first_name}}, your requested service update is ready.",
          providerTemplateName: "service_update_en",
          languageCode: "en_US",
          providerCategory: "utility",
          providerApproved: true,
          providerStatusEvidence:
            "Human inspected the approved template in Meta Business Manager",
          bodyParameters: ["WhatsApp Customer"],
        })
      ).id;
      const campaignId = (
        await caller.messaging.createCampaign({
          workspaceId,
          name: "WhatsApp service update",
          channel: "whatsapp",
          connectionId,
          templateId,
          segmentId,
          throttlePerMinute: 10,
        })
      ).id;
      await caller.messaging.reviewCampaign({
        workspaceId,
        campaignId,
        decision: "submit",
      });
      await reviewerCaller.messaging.reviewCampaign({
        workspaceId,
        campaignId,
        decision: "approve",
      });
      const dispatched = await caller.messaging.dispatchCampaign({
        workspaceId,
        campaignId,
      });
      expect(dispatched.results[0]).toMatchObject({
        status: "accepted",
        externalMessageId: "wamid.integration.accepted",
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const sendEvent = async (raw: string, valid = true) =>
        messagingRoutes.request("/whatsapp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": valid
              ? `sha256=${createHmac("sha256", appSecret).update(raw).digest("hex")}`
              : "sha256=0000000000000000000000000000000000000000000000000000000000000000",
          },
          body: raw,
        });
      const statusPayload = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  statuses: [
                    {
                      id: "wamid.integration.accepted",
                      status: "delivered",
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      recipient_id: "2348011111111",
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect((await sendEvent(statusPayload, false)).status).toBe(401);
      expect((await sendEvent(statusPayload)).status).toBe(200);
      expect(await (await sendEvent(statusPayload)).json()).toMatchObject({
        outcomes: [{ status: "duplicate" }],
      });
      const staleStatusPayload = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  statuses: [
                    {
                      id: "wamid.integration.accepted",
                      status: "sent",
                      timestamp: String(Math.floor(Date.now() / 1000) - 60),
                      recipient_id: "2348011111111",
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect((await sendEvent(staleStatusPayload)).status).toBe(200);
      let overview = await caller.messaging.overview({ workspaceId });
      expect(
        overview.deliveries.find(row => row.campaignId === campaignId)
      ).toMatchObject({ status: "delivered" });
      const replyPayload = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  messages: [
                    {
                      id: "wamid.inbound.reply",
                      from: "2348011111111",
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: "Thank you" },
                      context: { id: "wamid.integration.accepted" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect(await (await sendEvent(replyPayload)).json()).toMatchObject({
        outcomes: [
          {
            status: "persisted",
            replyCorrelation: "explicit_context",
            marketingPermissionInferred: false,
          },
        ],
      });
      overview = await caller.messaging.overview({ workspaceId });
      const contact = overview.contacts.find(
        row => row.phoneE164 === "+2348011111111"
      )!;
      const delivery = overview.deliveries.find(
        row => row.campaignId === campaignId
      )!;
      expect(delivery).toMatchObject({
        status: "replied",
        providerAccepted: true,
        attemptCount: 1,
      });

      const sequenceId = (
        await caller.messaging.createSequence({
          workspaceId,
          name: "WhatsApp follow-up",
          channel: "whatsapp",
          connectionId,
          throttlePerMinute: 10,
        })
      ).id;
      await caller.messaging.addSequenceStep({
        workspaceId,
        sequenceId,
        templateId,
        position: 1,
        delayMinutes: 0,
      });
      await caller.messaging.reviewSequence({
        workspaceId,
        sequenceId,
        decision: "submit",
      });
      await reviewerCaller.messaging.reviewSequence({
        workspaceId,
        sequenceId,
        decision: "approve",
      });
      const optOutPayload = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  messages: [
                    {
                      id: "wamid.inbound.stop",
                      from: "2348011111111",
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: "STOP" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect((await sendEvent(optOutPayload)).status).toBe(200);
      await expect(
        caller.messaging.enrollSequence({
          workspaceId,
          sequenceId,
          contactId: contact.id,
          idempotencyKey: crypto.randomUUID(),
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      overview = await caller.messaging.overview({ workspaceId });
      expect(
        overview.suppressions.some(
          row =>
            row.contactId === contact.id &&
            row.channel === "whatsapp" &&
            row.reason === "unsubscribe" &&
            row.active
        )
      ).toBe(true);
      expect(
        overview.events.filter(event => event.provider === "whatsapp")
      ).toHaveLength(4);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("deploys only unchanged independently approved creative chains and preserves partial provider evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const plan = {
      platform: "google_ads" as const,
      objective: "website_visits" as const,
      offer: "Book an airport transfer",
      audience: "Travellers arriving in Lisbon",
      locations: "Lisbon",
      dailyBudgetMinor: 5000,
      currency: "EUR",
      startDate: "2026-12-01",
      schedule: "Weekdays",
      responseCapacity: "Replies within one hour",
      creative: "Approved landing copy",
      callToAction: "Request your quote",
      durationDays: 14,
      contributionPerSaleMinor: 2000,
      destinationUrl: "https://example.com/book",
      status: "draft" as const,
      externalCampaignCreated: false as const,
      updatedAt: "2026-11-30T00:00:00.000Z",
    };
    let providerRound = 1;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/campaignBudgets:mutate"))
        return new Response(JSON.stringify({ results: [{ resourceName: `customers/1234567890/campaignBudgets/${providerRound === 1 ? 77 : 177}` }] }), { status: 200 });
      if (url.includes("/campaigns:mutate"))
        return new Response(JSON.stringify({ results: [{ resourceName: `customers/1234567890/campaigns/${providerRound === 1 ? 88 : 188}` }] }), { status: 200 });
      if (url.includes("/adGroups:mutate")) {
        if (providerRound === 2) return new Response(JSON.stringify({ error: "rejected" }), { status: 400 });
        return new Response(JSON.stringify({ results: [{ resourceName: "customers/1234567890/adGroups/99" }] }), { status: 200 });
      }
      if (url.includes("/adGroupAds:mutate"))
        return new Response(JSON.stringify({ results: [{ resourceName: "customers/1234567890/adGroupAds/99~55" }] }), { status: 200 });
      if (url.includes("/googleAds:search"))
        return new Response(JSON.stringify({ results: [{
          campaign: { id: "88", name: "Campaign", status: "PAUSED", resourceName: "customers/1234567890/campaigns/88" },
          adGroup: { id: "99", name: "Ad group", status: "PAUSED", resourceName: "customers/1234567890/adGroups/99" },
          adGroupAd: { status: "PAUSED", resourceName: "customers/1234567890/adGroupAds/99~55", ad: { id: "55", finalUrls: ["https://example.com/book"] } },
        }] }), { status: 200 });
      return new Response("unexpected", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "integration-developer-token";
    process.env.GOOGLE_ADS_API_VERSION = "v22";
    try {
      const createdCreative = await caller.creative.create({
        workspaceId,
        title: "Lisbon airport transfers",
        format: "landing_page",
        prompt: "Pre-book a private transfer with a professional local driver.",
      });
      const review = {
        workspaceId,
        creativeId: createdCreative.id,
        status: "approved" as const,
        rightsStatus: "cleared" as const,
        clarityScore: 90,
        evidenceScore: 90,
        distinctivenessScore: 85,
        brandScore: 90,
        landingMatchScore: 95,
        reviewNotes: "Independent reviewer confirmed copy, destination, and rights.",
      };
      await expect(caller.creative.review(review)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await reviewerCaller.creative.review(review);

      const fixture = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const db = connection.getDb();
        const [profile] = await db.insert(marketProfiles).values({
          workspaceId,
          countryCode: "PT",
          domainId: "integration_transport",
          currency: "EUR",
          businessName: "Integration Transport",
          location: "Lisbon",
          growthPlans: { google_ads: plan },
        }).returning();
        const [providerConnection] = await db.insert(connections).values({
          workspaceId,
          provider: "google_ads",
          accountName: "Integration Google Ads",
          externalAccountId: "customers/123-456-7890",
          status: "connected",
          access: "write",
          lastSyncAt: new Date(),
        }).returning();
        const { sealSecret } = await import("./credential-vault");
        const sealed = sealSecret({ accessToken: "integration-google-token" }, workspaceId, providerConnection.id);
        await db.insert(tenantCredentials).values({
          workspaceId,
          connectionId: providerConnection.id,
          ...sealed,
          scopes: ["adwords"],
          lastTestedAt: new Date(),
        });
        const [untestedConnection] = await db.insert(connections).values({
          workspaceId,
          provider: "google_ads",
          accountName: "Untested Google Ads",
          externalAccountId: "1234567890",
          status: "not_connected",
          access: "read",
        }).returning();
        return { profileId: profile.id, connectionId: providerConnection.id, untestedConnectionId: untestedConnection.id };
      });

      await expect(caller.acquisition.requestDeployment({
        workspaceId,
        marketProfileId: fixture.profileId,
        platform: "google_ads",
        connectionId: fixture.untestedConnectionId,
        creativeId: createdCreative.id,
        accountCurrency: "EUR",
        idempotencyKey: "creative-untested-connection",
      })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).not.toHaveBeenCalled();

      const request = {
        workspaceId,
        marketProfileId: fixture.profileId,
        platform: "google_ads" as const,
        connectionId: fixture.connectionId,
        creativeId: createdCreative.id,
        accountCurrency: "EUR",
      };
      const first = await caller.acquisition.requestDeployment({ ...request, idempotencyKey: "creative-complete-chain" });
      expect(await caller.acquisition.requestDeployment({ ...request, idempotencyKey: "creative-complete-chain" })).toMatchObject({ id: first.id, idempotent: true });
      await expect(caller.acquisition.approveDeployment({ workspaceId, deploymentId: first.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await reviewerCaller.acquisition.approveDeployment({ workspaceId, deploymentId: first.id })).toMatchObject({ status: "verified", externalCampaignId: "88" });
      expect(fetchMock).toHaveBeenCalledTimes(5);

      await connection.withTenantTransaction({ workspaceId, userId: reviewer.id }, async () => {
        const stored = await connection.getDb().query.campaignDeployments.findFirst({
          where: and(eq(campaignDeployments.workspaceId, workspaceId), eq(campaignDeployments.id, first.id)),
        });
        expect(stored).toMatchObject({ status: "verified", attemptCount: 1, externalCallMade: true, creativeId: createdCreative.id });
        expect(stored?.creativeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(stored?.creativeSnapshot).toMatchObject({ reviewedBy: reviewer.id, ownerId: owner.id, rightsStatus: "cleared" });
        expect(stored?.providerResources).toMatchObject({ chainComplete: true, externalCampaignId: "88", externalAdGroupId: "99", externalAdId: "55" });
        expect(stored?.verificationEvidence).toMatchObject({ liveDeliveryVerified: false });
      });

      const changed = await caller.acquisition.requestDeployment({ ...request, idempotencyKey: "creative-changed-before-approval" });
      await reviewerCaller.creative.review({ ...review, reviewNotes: "A fresh independent review changes the immutable review timestamp." });
      await expect(reviewerCaller.acquisition.approveDeployment({ workspaceId, deploymentId: changed.id })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(fetchMock).toHaveBeenCalledTimes(5);

      providerRound = 2;
      const partial = await caller.acquisition.requestDeployment({ ...request, idempotencyKey: "creative-partial-chain" });
      expect(await reviewerCaller.acquisition.approveDeployment({ workspaceId, deploymentId: partial.id })).toMatchObject({ status: "failed" });
      expect(fetchMock).toHaveBeenCalledTimes(8);
      await expect(reviewerCaller.acquisition.approveDeployment({ workspaceId, deploymentId: partial.id })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(fetchMock).toHaveBeenCalledTimes(8);
      await connection.withTenantTransaction({ workspaceId, userId: reviewer.id }, async () => {
        const stored = await connection.getDb().query.campaignDeployments.findFirst({
          where: and(eq(campaignDeployments.workspaceId, workspaceId), eq(campaignDeployments.id, partial.id)),
        });
        expect(stored).toMatchObject({ status: "failed", attemptCount: 1, externalCallMade: true, externalCampaignId: null });
        expect(stored?.providerResources).toMatchObject({
          chainComplete: false,
          budgetResourceName: "customers/1234567890/campaignBudgets/177",
          externalCampaignId: "188",
        });
        expect(stored?.providerResources).not.toHaveProperty("externalAdId");
      });

      const blockedConnectionId = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const [row] = await connection.getDb().insert(connections).values({
          workspaceId,
          provider: "google_ads",
          accountName: "Missing Google credential",
          externalAccountId: "1234567890",
          status: "connected",
          access: "write",
        }).returning();
        return row.id;
      });
      const blocked = await caller.acquisition.requestDeployment({
        ...request,
        connectionId: blockedConnectionId,
        idempotencyKey: "creative-blocked-before-request",
      });
      expect(await reviewerCaller.acquisition.approveDeployment({ workspaceId, deploymentId: blocked.id })).toMatchObject({ status: "blocked" });
      expect(fetchMock).toHaveBeenCalledTimes(8);
      await expect(appRouter.createCaller(context(outsider)).acquisition.overview({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(context(outsider)).acquisition.approveDeployment({ workspaceId, deploymentId: first.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
      delete process.env.GOOGLE_ADS_API_VERSION;
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("enforces independent, single-attempt Facebook Page publishing, verification, bounded inbox sync, and tenant isolation", async () => {
    const caller = appRouter.createCaller(context(owner));
    const reviewerCaller = appRouter.createCaller(context(reviewer));
    const externalPostId = "123456789_100";
    const bodies = new Map<string, string>();
    let publishCount = 0;
    let allowReadback = false;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://graph.facebook.com/v25.0/123456789?fields=id,name") {
        return new Response(JSON.stringify({ id: "123456789", name: "Integration Page" }), { status: 200 });
      }
      if (url === "https://graph.facebook.com/v25.0/123456789/feed") {
        publishCount += 1;
        const form = new URLSearchParams(String(init?.body ?? ""));
        const body = form.get("message") ?? "";
        if (body === "Provider failure") return new Response(JSON.stringify({ error: { message: "rejected" } }), { status: 400 });
        const id = publishCount === 1 ? externalPostId : `123456789_${100 + publishCount}`;
        bodies.set(id, body);
        return new Response(JSON.stringify({ id }), { status: 200 });
      }
      if (url.includes("?fields=id%2Cmessage%2Ccreated_time%2Cpermalink_url")) {
        const id = url.split("/v25.0/")[1].split("?")[0];
        if (!allowReadback) return new Response(JSON.stringify({ error: { message: "temporary" } }), { status: 503 });
        return new Response(JSON.stringify({ id, message: bodies.get(id), created_time: "2026-11-30T10:00:00.000Z" }), { status: 200 });
      }
      if (url.includes(`/v25.0/${externalPostId}/comments?`)) {
        expect(url).toContain("limit=100");
        expect(url).toContain("filter=stream");
        return new Response(JSON.stringify({
          data: [{ id: "comment_1", message: "Please share availability", created_time: "2026-11-30T10:05:00.000Z", from: { name: "Page Visitor" } }],
          paging: { next: "https://graph.facebook.com/next-page-not-followed" },
        }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(caller.connectivity.saveDirectCredential({
        workspaceId,
        provider: "meta_page",
        accountName: "Invalid Page",
        externalAccountId: "not-a-page",
        credential: "integration-page-token",
        credentialKind: "access_token",
      })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(fetchMock).not.toHaveBeenCalled();

      const connectionId = (await caller.connectivity.saveDirectCredential({
        workspaceId,
        provider: "meta_page",
        accountName: "Integration Page",
        externalAccountId: "123456789",
        credential: "integration-page-token",
        credentialKind: "access_token",
      })).id;
      await caller.connectivity.testConnection({ workspaceId, connectionId });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const futurePostId = (await caller.social.create({
        workspaceId,
        connectionId,
        body: "Future scheduled Page update",
        linkUrl: "https://example.com/availability",
        scheduledFor: new Date(Date.now() + 60 * 60_000).toISOString(),
        idempotencyKey: "social-future-integration",
      })).id;
      await expect(caller.social.approve({ workspaceId, postId: futurePostId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await reviewerCaller.social.approve({ workspaceId, postId: futurePostId });
      expect(await caller.social.dispatch({ workspaceId, postId: futurePostId })).toMatchObject({ status: "approved", idempotent: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const acceptedPostId = (await caller.social.create({
        workspaceId,
        connectionId,
        body: "Accepted before separate verification",
        idempotencyKey: "social-accepted-integration",
      })).id;
      await reviewerCaller.social.approve({ workspaceId, postId: acceptedPostId });
      expect(await caller.social.dispatch({ workspaceId, postId: acceptedPostId })).toMatchObject({ status: "accepted", externalPostId, idempotent: false });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(await caller.social.dispatch({ workspaceId, postId: acceptedPostId })).toMatchObject({ status: "accepted", idempotent: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);

      allowReadback = true;
      expect(await caller.social.verify({ workspaceId, postId: acceptedPostId })).toMatchObject({ status: "verified" });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(await caller.social.dispatch({ workspaceId, postId: acceptedPostId })).toMatchObject({ status: "verified", idempotent: true });
      expect(fetchMock).toHaveBeenCalledTimes(4);

      const firstSync = await caller.social.syncInbox({ workspaceId, postId: acceptedPostId });
      const secondSync = await caller.social.syncInbox({ workspaceId, postId: acceptedPostId });
      expect(firstSync).toMatchObject({ returned: 1, upserted: 1, truncated: true });
      expect(secondSync).toMatchObject({ returned: 1, upserted: 1, truncated: true });
      expect(fetchMock).toHaveBeenCalledTimes(6);
      let social = await caller.social.overview({ workspaceId });
      expect(social.inbox.filter(item => item.socialPostId === acceptedPostId)).toHaveLength(1);
      expect(social.inbox[0]).toMatchObject({ externalCommentId: "comment_1", message: "Please share availability" });

      const failedPostId = (await caller.social.create({
        workspaceId,
        connectionId,
        body: "Provider failure",
        idempotencyKey: "social-failed-integration",
      })).id;
      await reviewerCaller.social.approve({ workspaceId, postId: failedPostId });
      expect(await caller.social.dispatch({ workspaceId, postId: failedPostId })).toMatchObject({ status: "failed", idempotent: false });
      expect(fetchMock).toHaveBeenCalledTimes(7);
      await expect(caller.social.dispatch({ workspaceId, postId: failedPostId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(fetchMock).toHaveBeenCalledTimes(7);

      const { publishMetaPagePost } = await import("./providers/social");
      await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
        const page = await connection.getDb().query.connections.findFirst({ where: and(eq(connections.workspaceId, workspaceId), eq(connections.id, connectionId)) });
        expect(page).toBeDefined();
        await expect(publishMetaPagePost({
          connection: { ...page!, externalAccountId: "invalid" },
          secret: { accessToken: "integration-page-token" },
          body: "No request",
          onExternalCall: () => { throw new Error("Validation must precede request entry"); },
        })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
        await expect(publishMetaPagePost({
          connection: page!,
          secret: {},
          body: "No request",
          onExternalCall: () => { throw new Error("Validation must precede request entry"); },
        })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      });
      expect(fetchMock).toHaveBeenCalledTimes(7);

      await connection.withTenantTransaction({ workspaceId, userId: owner.id }, () =>
        connection.getDb().update(socialPosts).set({ scheduledFor: new Date(Date.now() - 1000) }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, futurePostId)))
      );
      process.env.AUTOMATION_INTERNAL_TOKEN = "integration-social-scheduler-token";
      expect((await socialRoutes.request("/internal/run-due", { method: "POST" })).status).toBe(401);
      const scheduled = await socialRoutes.request("/internal/run-due", {
        method: "POST",
        headers: { authorization: "Bearer integration-social-scheduler-token" },
      });
      delete process.env.AUTOMATION_INTERNAL_TOKEN;
      expect(scheduled.status).toBe(200);
      expect(await scheduled.json()).toMatchObject({
        status: "completed",
        claimed: 1,
        automaticProviderRetries: 0,
        outcomes: [{ id: futurePostId, status: "verified", idempotent: false }],
      });
      expect(fetchMock).toHaveBeenCalledTimes(9);
      social = await caller.social.overview({ workspaceId });
      expect(social.posts.find(post => post.id === futurePostId)).toMatchObject({ status: "verified", attemptCount: 1, externalCallMade: true });
      await expect(appRouter.createCaller(context(outsider)).social.overview({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(appRouter.createCaller(context(outsider)).social.dispatch({ workspaceId, postId: acceptedPostId })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(fetchMock).toHaveBeenCalledTimes(9);
    } finally {
      delete process.env.AUTOMATION_INTERNAL_TOKEN;
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("generates immutable object-backed reports with freshness, preferences, and separate notification evidence", async () => {
    const caller = appRouter.createCaller(context(owner));
    const preference = await caller.reporting.savePreferences({
      workspaceId,
      reportReadyInApp: true,
      reportReadyEmail: false,
      freshnessInApp: true,
      deliveryFailureInApp: true,
    });
    expect(preference.preference).toMatchObject({ userId: owner.id, reportReadyEmail: false });
    const jobId = (await caller.connectivity.createJob({
      workspaceId,
      name: "Integration object-backed evidence",
      kind: "performance_report",
      frequency: "weekly",
      lookbackDays: 30,
      freshnessHours: 1,
    })).id;
    const objects = new Map<string, Uint8Array>();
    let uploads = 0;
    let metadataReads = 0;
    let contentReads = 0;
    const storageDouble = {
      uploadFile: async (input: { fileContent: Uint8Array | Buffer; fileName: string; contentType?: string }) => {
        uploads += 1;
        const bytes = new Uint8Array(input.fileContent);
        objects.set(input.fileName, bytes);
        return { key: input.fileName, fileName: input.fileName.split("/").at(-1)!, size: bytes.length, contentType: input.contentType ?? "text/markdown", reviewStatus: "active" as const };
      },
      headFile: async ({ fileKey }: { fileKey: string }) => {
        metadataReads += 1;
        const bytes = objects.get(fileKey);
        if (!bytes) throw new Error("Missing test-double object");
        return { key: fileKey, fileName: fileKey.split("/").at(-1)!, size: bytes.length, contentType: "text/markdown", reviewStatus: "active" as const };
      },
      readFile: async ({ fileKey }: { fileKey: string }) => {
        contentReads += 1;
        const bytes = objects.get(fileKey);
        if (!bytes) throw new Error("Missing test-double object");
        return bytes;
      },
    };
    const { generatePerformanceReport } = await import("./reporting-engine");
    const { executeAutomationRun } = await import("./connectivity-engine");
    const { automationRuns, reportRuns, reportDeliveries, notifications, scheduledJobs } = await import("@db/pg-schema");
    const generated = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const db = connection.getDb();
      const job = await db.query.scheduledJobs.findFirst({ where: and(eq(scheduledJobs.workspaceId, workspaceId), eq(scheduledJobs.id, jobId)) });
      expect(job?.kind).toBe("performance_report");
      const oldEvidence = new Date(Date.now() - 3 * 86_400_000);
      const profile = await db.query.marketProfiles.findFirst({ where: eq(marketProfiles.workspaceId, workspaceId) });
      expect(profile).toBeDefined();
      await db.insert(offlineSales).values({
        workspaceId,
        marketProfileId: profile!.id,
        saleReference: "stale-report-evidence",
        saleDate: new Date().toISOString().slice(0, 10),
        amountMinor: 100,
        currency: "CAD",
        paymentMethod: "cash",
        settlementStatus: "not_required",
        source: "manual",
        createdAt: oldEvidence,
        updatedAt: oldEvidence,
      });
      const [run] = await db.insert(automationRuns).values({ workspaceId, jobId, kind: "performance_report", idempotencyKey: "report-integration-ready" }).returning();
      await executeAutomationRun(run.id, workspaceId, owner.id, storageDouble);
      const automation = await db.query.automationRuns.findFirst({ where: eq(automationRuns.id, run.id) });
      const report = await db.query.reportRuns.findFirst({ where: eq(reportRuns.automationRunId, run.id) });
      expect(automation).toMatchObject({ status: "completed", externalCallMade: true, output: { reportStatus: "ready", freshnessStatus: "stale", storageCallMade: true } });
      expect(report).toBeDefined();
      return report!;
    });
    expect(generated).toMatchObject({ status: "ready", storageCallMade: true, storageVerified: true, freshnessStatus: "stale" });
    expect(uploads).toBe(1);
    expect(metadataReads).toBe(1);
    expect(contentReads).toBe(1);
    const stored = [...objects.values()][0];
    const text = Buffer.from(stored).toString("utf8");
    expect(text).toContain("Platform-attributed revenue is not proof of incrementality");
    expect(text).toContain("Freshness: stale");
    expect(text).not.toContain("crm@example.com");

    const overview = await caller.reporting.overview({ workspaceId });
    const ready = overview.runs.find(row => row.id === generated.id)!;
    expect(ready).toMatchObject({ status: "ready", storageVerified: true, freshnessStatus: "stale", sizeBytes: stored.length });
    expect(ready.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(overview.deliveries.filter(row => row.reportRunId === ready.id)).toEqual([
      expect.objectContaining({ channel: "in_app", status: "recorded", externalCallMade: false }),
    ]);
    await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const db = connection.getDb();
      expect(await db.query.reportRuns.findFirst({ where: eq(reportRuns.id, ready.id) })).toMatchObject({ status: "ready", storageVerified: true });
      expect((await db.select().from(reportDeliveries).where(eq(reportDeliveries.reportRunId, ready.id)))).toHaveLength(1);
      expect((await db.select().from(notifications).where(eq(notifications.category, "data_freshness"))).length).toBeGreaterThan(0);
    });
    await expect(appRouter.createCaller(context(outsider)).reporting.overview({ workspaceId })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appRouter.createCaller(context(outsider)).reporting.download({ workspaceId, reportRunId: ready.id })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const failed = await connection.withTenantTransaction({ workspaceId, userId: owner.id }, async () => {
      const db = connection.getDb();
      const job = await db.query.scheduledJobs.findFirst({ where: eq(scheduledJobs.id, jobId) });
      const [run] = await db.insert(automationRuns).values({ workspaceId, jobId, kind: "performance_report", idempotencyKey: "report-integration-corrupt-readback" }).returning();
      const corrupt = {
        ...storageDouble,
        readFile: async ({ fileKey }: { fileKey: string }) => {
          const bytes = new Uint8Array(objects.get(fileKey)!);
          bytes[0] = bytes[0] ^ 1;
          return bytes;
        },
      };
      return generatePerformanceReport(run, job!, owner.id, corrupt);
    });
    expect(failed).toMatchObject({ status: "failed", storageCallMade: true, externalCallMade: true });
    await expect(caller.reporting.download({ workspaceId, reportRunId: failed.reportRunId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const afterFailure = await caller.reporting.overview({ workspaceId });
    expect(afterFailure.runs.find(row => row.id === failed.reportRunId)).toMatchObject({ status: "failed", storageVerified: false, errorCode: "REPORT_GENERATION_FAILED" });
  }, 60_000);
});

describe("single-user onboarding integration", () => {
  it("gives a new user an empty workspace of their own, with demo figures only in the public demo", async () => {
    const singleUser = (await connection.withSystemTransaction(null, () =>
      identity.provisionUserRecord({
        unionId: "integration-single-user-onboarding",
        name: "Single User Onboarding",
        email: "single-user@integration.test",
      }, true)
    ))!;
    const bootstrap = await appRouter.createCaller(context(singleUser)).workspace.bootstrap();
    expect(bootstrap.readOnlyDemo).toBe(false);
    const ownedId = bootstrap.activeWorkspaceId;
    await connection.withTenantTransaction({ workspaceId: ownedId, userId: singleUser.id }, async () => {
      const db = connection.getDb();
      // Demo figures under a client's own name were mistaken for real results (black-box test 2026-12-04).
      expect(await db.select().from(performanceDaily).where(eq(performanceDaily.workspaceId, ownedId))).toHaveLength(0);
      expect(await db.select().from(creatives).where(eq(creatives.workspaceId, ownedId))).toHaveLength(0);
      expect(await db.select().from(seoProjects).where(eq(seoProjects.workspaceId, ownedId))).toHaveLength(0);
      expect(await db.select().from(videoProjects).where(eq(videoProjects.workspaceId, ownedId))).toHaveLength(0);
      const [owned] = await db.select().from(workspaces).where(eq(workspaces.id, ownedId));
      expect(owned?.currency).toBe("NGN");
    });
  });
});


describe("audited workspace lifecycle integration", () => {
  it("records unavailable export storage as blocked without a stored file", async () => {
    const exportOwner = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
      unionId: "lifecycle-export-owner", name: "Lifecycle Export Owner", email: "lifecycle-export-owner@integration.test",
    }, true)))!;
    const caller = appRouter.createCaller(context(exportOwner));
    const { id: exportWorkspaceId } = await caller.workspace.create({ name: "Lifecycle Export Integration", brandUrl: "" });
    const { Storage, StorageError } = await import("./lib/storage");
    vi.stubEnv("KIMI_AGENTGW_BASE_URL", "http://storage.invalid");
    vi.stubEnv("KIMI_AGENTGW_API_KEY", "integration-only-storage-key");
    vi.stubEnv("KIMI_STORAGE_RESOURCE_ID", "integration-only-storage-resource");
    const upload = vi.spyOn(Storage.prototype, "uploadFile").mockRejectedValue(new StorageError(
      "STORAGE_NOT_PROVISIONED",
      "Synthetic unavailable-storage fixture",
      false,
    ));
    try {
      const result = await caller.lifecycle.createExport({
        workspaceId: exportWorkspaceId,
        reason: "Verify unavailable object storage never produces a completed export",
      });
      expect(result).toMatchObject({ status: "blocked", errorCode: "STORAGE_NOT_PROVISIONED" });
      expect(upload).toHaveBeenCalledOnce();
      await connection.withSystemTransaction(null, async () => {
        const db = connection.getDb();
        expect(await db.query.workspaceLifecycleRequests.findFirst({
          where: and(eq(workspaceLifecycleRequests.workspaceId, exportWorkspaceId), eq(workspaceLifecycleRequests.id, result.requestId)),
        })).toMatchObject({
          status: "blocked",
          objectKey: null,
          result: expect.objectContaining({ storageUploaded: false, errorCode: "STORAGE_NOT_PROVISIONED", truncated: false }),
        });
        expect(await db.query.storedFiles.findFirst({ where: eq(storedFiles.workspaceId, exportWorkspaceId) })).toBeUndefined();
      });
    } finally {
      upload.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("redacts exports, requires independent shutdown and purge approvals, and retains audit evidence", async () => {
    const lifecycleOwner = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
      unionId: "lifecycle-owner", name: "Lifecycle Owner", email: "lifecycle-owner@integration.test",
    }, true)))!;
    const lifecycleReviewer = (await connection.withSystemTransaction(null, () => identity.provisionUserRecord({
      unionId: "lifecycle-reviewer", name: "Lifecycle Reviewer", email: "lifecycle-reviewer@integration.test",
    }, true)))!;
    const ownerCaller = appRouter.createCaller(context(lifecycleOwner));
    const reviewerCaller = appRouter.createCaller(context(lifecycleReviewer));
    const { id: lifecycleWorkspaceId } = await ownerCaller.workspace.create({ name: "Lifecycle Integration", brandUrl: "" });
    const invitation = await ownerCaller.workspace.invite({ workspaceId: lifecycleWorkspaceId, email: lifecycleReviewer.email!, role: "admin" });
    await reviewerCaller.workspace.acceptInvitation({ token: invitation.token });
    await ownerCaller.workspace.createCampaign({ workspaceId: lifecycleWorkspaceId, name: "Eligible purge campaign", channel: "google", ownerId: lifecycleOwner.id, dailyBudget: 0 });
    const connectionId = await connection.withTenantTransaction({ workspaceId: lifecycleWorkspaceId, userId: lifecycleOwner.id }, async () => {
      const db = connection.getDb();
      const [provider] = await db.insert(connections).values({ workspaceId: lifecycleWorkspaceId, provider: "resend", accountName: "Synthetic credential fixture", status: "connected" }).returning();
      await db.insert(tenantCredentials).values({ workspaceId: lifecycleWorkspaceId, connectionId: provider.id, ciphertext: "synthetic-ciphertext-never-export", keyVersion: 1 });
      await db.insert(apiTokens).values({ workspaceId: lifecycleWorkspaceId, userId: lifecycleOwner.id, name: "Lifecycle token", prefix: "lifecycle", tokenHash: createHash("sha256").update("lifecycle-token").digest("hex"), scopes: ["analytics:read"] });
      await db.insert(scheduledJobs).values({ workspaceId: lifecycleWorkspaceId, createdBy: lifecycleOwner.id, name: "Lifecycle schedule", kind: "performance_snapshot", frequency: "daily", nextRunAt: new Date() });
      return provider.id;
    });
    const exported = await connection.withTenantTransaction({ workspaceId: lifecycleWorkspaceId, userId: lifecycleOwner.id }, async () => {
      const { buildWorkspaceExport } = await import("./lifecycle-router");
      return buildWorkspaceExport(lifecycleWorkspaceId);
    });
    const document = JSON.parse(exported.bytes.toString("utf8")) as { tables: Record<string, Array<Record<string, unknown>>>; redactions: Record<string, string[]>; boundaries: Record<string, unknown> };
    expect(exported.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(document.tables.campaigns).toHaveLength(1);
    expect(document.tables.tenant_credentials?.[0]?.ciphertext).toBeUndefined();
    expect(document.redactions.tenant_credentials).toContain("ciphertext");
    expect(document.boundaries).toMatchObject({ credentialsExcluded: true, truncation: false, externalProviderDataReadBack: false });

    const offboard = await ownerCaller.lifecycle.requestOffboard({ workspaceId: lifecycleWorkspaceId, confirmationName: "Lifecycle Integration", retentionDays: 30, legalHold: false, reason: "Close this disposable integration workspace safely" });
    await expect(ownerCaller.lifecycle.approve({ workspaceId: lifecycleWorkspaceId, requestId: offboard.requestId, confirmationName: "Lifecycle Integration" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(ownerCaller.workspace.createCampaign({ workspaceId: lifecycleWorkspaceId, name: "Blocked after closure", channel: "google", ownerId: lifecycleOwner.id, dailyBudget: 0 })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const closed = await reviewerCaller.lifecycle.approve({ workspaceId: lifecycleWorkspaceId, requestId: offboard.requestId, confirmationName: "Lifecycle Integration" });
    expect(closed).toMatchObject({ status: "offboarded", credentialsDeleted: true, schedulesDisabled: true });
    await expect(ownerCaller.lifecycle.requestPurge({ workspaceId: lifecycleWorkspaceId, confirmationName: "Lifecycle Integration", reason: "Purge must wait for the retention deadline" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await connection.withTenantTransaction({ workspaceId: lifecycleWorkspaceId, userId: lifecycleReviewer.id }, async () => {
      const db = connection.getDb();
      expect(await db.query.tenantCredentials.findFirst({ where: eq(tenantCredentials.workspaceId, lifecycleWorkspaceId) })).toBeUndefined();
      expect(await db.query.connections.findFirst({ where: eq(connections.id, connectionId) })).toMatchObject({ status: "not_connected" });
      expect(await db.query.scheduledJobs.findFirst({ where: eq(scheduledJobs.workspaceId, lifecycleWorkspaceId) })).toMatchObject({ enabled: false });
      expect(await db.query.apiTokens.findFirst({ where: eq(apiTokens.workspaceId, lifecycleWorkspaceId) })).toMatchObject({ revokedAt: expect.any(Date) });
    });
    await connection.withSystemTransaction(null, () => connection.getDb().update(workspaces).set({ purgeAfter: new Date(Date.now() - 1000) }).where(eq(workspaces.id, lifecycleWorkspaceId)));
    const purge = await ownerCaller.lifecycle.requestPurge({ workspaceId: lifecycleWorkspaceId, confirmationName: "Lifecycle Integration", reason: "Retention elapsed; delete eligible integration records" });
    await reviewerCaller.lifecycle.approve({ workspaceId: lifecycleWorkspaceId, requestId: purge.requestId, confirmationName: "Lifecycle Integration" });
    const purged = await reviewerCaller.lifecycle.executePurge({ workspaceId: lifecycleWorkspaceId, requestId: purge.requestId, confirmationName: "Lifecycle Integration" });
    expect(purged).toMatchObject({ status: "completed", eligibleDeletionComplete: true, deletedObjectCount: 0, auditRetained: true, workspaceTombstoneRetained: true });
    await connection.withSystemTransaction(null, async () => {
      const db = connection.getDb();
      expect(await db.query.workspaces.findFirst({ where: eq(workspaces.id, lifecycleWorkspaceId) })).toMatchObject({ lifecycleStatus: "retention_hold" });
      expect(await db.query.campaigns.findFirst({ where: eq(campaigns.workspaceId, lifecycleWorkspaceId) })).toMatchObject({ name: "Eligible purge campaign" });
      expect(await db.query.apiTokens.findFirst({ where: eq(apiTokens.workspaceId, lifecycleWorkspaceId) })).toBeUndefined();
      expect(await db.query.workspaceLifecycleRequests.findFirst({ where: eq(workspaceLifecycleRequests.id, purge.requestId) })).toMatchObject({ status: "completed" });
      expect((await db.select().from(auditLogs).where(eq(auditLogs.workspaceId, lifecycleWorkspaceId))).length).toBeGreaterThan(0);
    });
  }, 60_000);
});
