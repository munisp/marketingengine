import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { DraftAdPlan } from "@contracts/growth-catalog";
import {
  campaignDeployments,
  campaigns,
  commercialAgreements,
  connections,
  creatives,
  crmActivities,
  crmLeads,
  crmProviderLinks,
  crmSyncOperations,
  leadForms,
  marketProfiles,
  memberships,
  revenueEnquiries,
  storedFiles,
  touchpoints,
} from "@db/pg-schema";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { pushLeadToHubSpot } from "./crm-synchronization";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { verifyPausedCampaign } from "./providers/campaign-deployment";
import {
  assertSupportedCreativePlan,
  createApprovedCreativeDeployment,
  CreativeDeploymentError,
  verifyApprovedCreativeDeployment,
  type ApprovedCreativeSnapshot,
  type DeploymentResourceEvidence,
} from "./providers/creative-deployment";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";
import { storage } from "./lib/storage";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const leadInput = workspaceInput.extend({
  leadId: z.number().int().positive(),
});
const planHash = (plan: DraftAdPlan) =>
  createHash("sha256").update(JSON.stringify(plan)).digest("hex");

async function requireLead(workspaceId: number, leadId: number) {
  const lead = await getDb().query.crmLeads.findFirst({
    where: and(eq(crmLeads.workspaceId, workspaceId), eq(crmLeads.id, leadId)),
  });
  if (!lead)
    throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
  return lead;
}

async function requireDeployment(workspaceId: number, deploymentId: number) {
  const deployment = await getDb().query.campaignDeployments.findFirst({
    where: and(
      eq(campaignDeployments.workspaceId, workspaceId),
      eq(campaignDeployments.id, deploymentId)
    ),
  });
  if (!deployment)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Campaign deployment not found",
    });
  return deployment;
}

async function requireApprovedCreative(
  workspaceId: number,
  creativeId: number,
): Promise<{ snapshot: ApprovedCreativeSnapshot; hash: string }> {
  const creative = await getDb().query.creatives.findFirst({
    where: and(eq(creatives.workspaceId, workspaceId), eq(creatives.id, creativeId)),
  });
  if (!creative)
    throw new TRPCError({ code: "NOT_FOUND", message: "Creative not found in this workspace" });
  if (
    creative.status !== "approved" ||
    creative.rightsStatus !== "cleared" ||
    !creative.ownerId ||
    !creative.reviewedBy ||
    !creative.reviewedAt ||
    (creative.reviewedBy === creative.ownerId && !creative.selfApproved) ||
    !creative.prompt
  )
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Deployment requires current approved status, cleared rights, approved copy, and a recorded independent creative reviewer. No provider request was made.",
    });
  const file = creative.storageKey
    ? await getDb().query.storedFiles.findFirst({
        where: and(
          eq(storedFiles.workspaceId, workspaceId),
          eq(storedFiles.creativeId, creative.id),
          eq(storedFiles.key, creative.storageKey),
        ),
      })
    : null;
  if (creative.storageKey && !file)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The creative source is not a current workspace-owned stored file. No provider request was made.",
    });
  const snapshot: ApprovedCreativeSnapshot = {
    id: creative.id,
    ownerId: creative.ownerId,
    reviewedBy: creative.reviewedBy,
    reviewedAt: creative.reviewedAt.toISOString(),
    title: creative.title,
    format: creative.format,
    prompt: creative.prompt,
    concept: creative.concept ?? null,
    storageKey: creative.storageKey,
    status: "approved",
    rightsStatus: "cleared",
    source: file ? { contentType: file.contentType, sizeBytes: file.size } : null,
  };
  return {
    snapshot,
    hash: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
  };
}

function resourceEvidence(
  deployment: typeof campaignDeployments.$inferSelect,
): DeploymentResourceEvidence {
  return (deployment.providerResources ?? { chainComplete: false, countryCode: "" }) as unknown as DeploymentResourceEvidence;
}

export const acquisitionRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [
      forms,
      leads,
      activities,
      deployments,
      profiles,
      connectionRows,
      members,
      touchpointRows,
      providerLinks,
      syncOperations,
    ] = await Promise.all([
      db
        .select({
          id: leadForms.id,
          marketProfileId: leadForms.marketProfileId,
          name: leadForms.name,
          allowedOrigins: leadForms.allowedOrigins,
          active: leadForms.active,
          responseSlaMinutes: leadForms.responseSlaMinutes,
          createdAt: leadForms.createdAt,
        })
        .from(leadForms)
        .where(eq(leadForms.workspaceId, input.workspaceId))
        .orderBy(desc(leadForms.createdAt)),
      db
        .select()
        .from(crmLeads)
        .where(eq(crmLeads.workspaceId, input.workspaceId))
        .orderBy(desc(crmLeads.createdAt))
        .limit(200),
      db
        .select()
        .from(crmActivities)
        .where(eq(crmActivities.workspaceId, input.workspaceId))
        .orderBy(desc(crmActivities.createdAt))
        .limit(300),
      db
        .select()
        .from(campaignDeployments)
        .where(eq(campaignDeployments.workspaceId, input.workspaceId))
        .orderBy(desc(campaignDeployments.createdAt))
        .limit(100),
      db
        .select()
        .from(marketProfiles)
        .where(eq(marketProfiles.workspaceId, input.workspaceId)),
      db
        .select()
        .from(connections)
        .where(eq(connections.workspaceId, input.workspaceId)),
      db
        .select({ userId: memberships.userId, role: memberships.role })
        .from(memberships)
        .where(
          and(
            eq(memberships.workspaceId, input.workspaceId),
            isNull(memberships.suspendedAt)
          )
        ),
      db
        .select({
          id: touchpoints.id,
          campaignId: touchpoints.campaignId,
          occurredAt: touchpoints.occurredAt,
          utmSource: touchpoints.utmSource,
          utmMedium: touchpoints.utmMedium,
          utmCampaign: touchpoints.utmCampaign,
        })
        .from(touchpoints)
        .where(eq(touchpoints.workspaceId, input.workspaceId))
        .orderBy(desc(touchpoints.occurredAt))
        .limit(200),
      db
        .select()
        .from(crmProviderLinks)
        .where(eq(crmProviderLinks.workspaceId, input.workspaceId))
        .orderBy(desc(crmProviderLinks.updatedAt))
        .limit(200),
      db
        .select()
        .from(crmSyncOperations)
        .where(eq(crmSyncOperations.workspaceId, input.workspaceId))
        .orderBy(desc(crmSyncOperations.createdAt))
        .limit(100),
    ]);
    const creativeRows = await db
      .select({
        id: creatives.id,
        title: creatives.title,
        format: creatives.format,
        status: creatives.status,
        rightsStatus: creatives.rightsStatus,
        ownerId: creatives.ownerId,
        reviewedBy: creatives.reviewedBy,
        reviewedAt: creatives.reviewedAt,
        selfApproved: creatives.selfApproved,
        storageKey: creatives.storageKey,
      })
      .from(creatives)
      .where(and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.status, "approved")))
      .orderBy(desc(creatives.updatedAt))
      .limit(100);
    return {
      forms,
      leads,
      activities,
      deployments,
      approvedCreatives: creativeRows.filter(creative =>
        creative.rightsStatus === "cleared" &&
        creative.ownerId !== null &&
        creative.reviewedBy !== null &&
        creative.reviewedAt !== null &&
        (creative.reviewedBy !== creative.ownerId || creative.selfApproved)
      ),
      profiles,
      connections: connectionRows.map(row => ({
        id: row.id,
        provider: row.provider,
        accountName: row.accountName,
        status: row.status,
        access: row.access,
        externalAccountId: row.externalAccountId,
      })),
      members,
      touchpoints: touchpointRows,
      providerLinks,
      syncOperations,
      summary: {
        newLeads: leads.filter(lead => lead.stage === "new").length,
        overdue: leads.filter(
          lead =>
            !lead.respondedAt &&
            lead.responseSlaDueAt < new Date() &&
            lead.stage !== "lost"
        ).length,
        qualified: leads.filter(lead =>
          ["qualified", "appointment"].includes(lead.stage)
        ).length,
        won: leads.filter(lead => lead.stage === "won").length,
        consentedTouchpoints: touchpointRows.length,
      },
    };
  }),

  createForm: authedQuery
    .input(
      workspaceInput.extend({
        name: z.string().trim().min(2).max(180),
        marketProfileId: z.number().int().positive().optional(),
        allowedOrigins: z.array(z.string().trim().url().max(255)).min(1).max(5),
        responseSlaMinutes: z.number().int().min(5).max(10_080),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const origins = input.allowedOrigins.map(value => {
        const url = new URL(value);
        if (
          !["https:", "http:"].includes(url.protocol) ||
          (url.protocol === "http:" &&
            !["localhost", "127.0.0.1"].includes(url.hostname))
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Public form origins must be HTTPS, except localhost development origins",
          });
        return url.origin;
      });
      if (new Set(origins).size !== origins.length)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Allowed origins must be unique",
        });
      if (input.marketProfileId) {
        const profile = await getDb().query.marketProfiles.findFirst({
          where: and(
            eq(marketProfiles.workspaceId, input.workspaceId),
            eq(marketProfiles.id, input.marketProfileId)
          ),
        });
        if (!profile)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Market profile not found",
          });
      }
      const token = randomBytes(32).toString("base64url");
      const [form] = await getDb()
        .insert(leadForms)
        .values({
          workspaceId: input.workspaceId,
          marketProfileId: input.marketProfileId ?? null,
          name: input.name,
          tokenHash: createHash("sha256").update(token).digest("hex"),
          allowedOrigins: origins,
          responseSlaMinutes: input.responseSlaMinutes,
          createdBy: ctx.user!.id,
        })
        .returning({ id: leadForms.id });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "acquisition.form_created",
        entityType: "lead_form",
        entityId: form.id,
        metadata: {
          allowedOrigins: origins,
          responseSlaMinutes: input.responseSlaMinutes,
        },
      });
      return {
        id: form.id,
        token,
        message:
          "Copy this form token now. Only its SHA-256 hash is stored; it cannot be recovered later.",
      };
    }),

  toggleForm: authedQuery
    .input(
      workspaceInput.extend({
        formId: z.number().int().positive(),
        active: z.boolean(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const result = await getDb()
        .update(leadForms)
        .set({ active: input.active, updatedAt: new Date() })
        .where(
          and(
            eq(leadForms.workspaceId, input.workspaceId),
            eq(leadForms.id, input.formId)
          )
        );
      if (!result.rowCount)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Lead form not found",
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: input.active
          ? "acquisition.form_enabled"
          : "acquisition.form_disabled",
        entityType: "lead_form",
        entityId: input.formId,
      });
      return {
        ok: true,
        message: input.active
          ? "Public submissions are enabled for allow-listed origins."
          : "Public submissions and tracking are disabled.",
      };
    }),

  requestDeployment: authedQuery
    .input(
      workspaceInput.extend({
        marketProfileId: z.number().int().positive(),
        platform: z.enum(["meta_ads", "google_ads"]),
        connectionId: z.number().int().positive(),
        creativeId: z.number().int().positive(),
        facebookPageId: z.string().trim().regex(/^\d{3,30}$/).optional(),
        accountCurrency: z
          .string()
          .trim()
          .regex(/^[A-Z]{3}$/),
        idempotencyKey: z.string().trim().min(12).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const db = getDb();
      const existing = await db.query.campaignDeployments.findFirst({
        where: and(
          eq(campaignDeployments.workspaceId, input.workspaceId),
          eq(campaignDeployments.idempotencyKey, input.idempotencyKey)
        ),
      });
      if (existing)
        return { id: existing.id, status: existing.status, idempotent: true };
      const profile = await db.query.marketProfiles.findFirst({
        where: and(
          eq(marketProfiles.workspaceId, input.workspaceId),
          eq(marketProfiles.id, input.marketProfileId)
        ),
      });
      const plan = profile?.growthPlans[input.platform];
      if (!profile || !plan)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Save a complete guided advertising draft before requesting deployment",
        });
      if (plan.currency !== input.accountCurrency)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "The confirmed ad-account currency must match the draft currency; no budget conversion is attempted",
        });
      const provider = input.platform === "meta_ads" ? "meta" : "google_ads";
      const connection = await db.query.connections.findFirst({
        where: and(
          eq(connections.workspaceId, input.workspaceId),
          eq(connections.id, input.connectionId),
          eq(connections.provider, provider)
        ),
      });
      if (!connection)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Choose a ${provider} connection`,
        });
      if (connection.status !== "connected" || connection.access !== "write")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Choose a provider connection that passed its connection test and has write access. No provider request was made.",
        });
      const approvedCreative = await requireApprovedCreative(input.workspaceId, input.creativeId);
      assertSupportedCreativePlan(provider, plan, approvedCreative.snapshot);
      if (provider === "meta" && !input.facebookPageId)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Meta deployment requires the numeric Facebook Page ID used for the ad identity. No provider request was made.",
        });
      if (provider === "google_ads" && input.facebookPageId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A Facebook Page ID is not applicable to Google Search deployment",
        });
      const [deployment] = await db
        .insert(campaignDeployments)
        .values({
          workspaceId: input.workspaceId,
          marketProfileId: profile.id,
          connectionId: connection.id,
          creativeId: approvedCreative.snapshot.id,
          requestedBy: ctx.user!.id,
          provider,
          planHash: planHash(plan),
          plan,
          creativeHash: approvedCreative.hash,
          creativeSnapshot: approvedCreative.snapshot,
          providerResources: {
            chainComplete: false,
            countryCode: profile.countryCode,
            ...(input.facebookPageId ? { pageId: input.facebookPageId } : {}),
          },
          attemptCount: 0,
          status: "waiting_review",
          idempotencyKey: input.idempotencyKey,
        })
        .returning();
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "acquisition.campaign_deployment_requested",
        entityType: "campaign_deployment",
        entityId: deployment.id,
        metadata: {
          provider,
          planHash: deployment.planHash,
          creativeId: approvedCreative.snapshot.id,
          creativeHash: approvedCreative.hash,
          independentCreativeReviewer: approvedCreative.snapshot.reviewedBy,
          plannedDailyBudgetMinor: plan.dailyBudgetMinor,
          currency: plan.currency,
          externalCallMade: false,
        },
      });
      return {
        id: deployment.id,
        status: deployment.status,
        idempotent: false,
      };
    }),

  approveDeployment: authedQuery
    .input(workspaceInput.extend({ deploymentId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const db = getDb();
      const deployment = await requireDeployment(
        input.workspaceId,
        input.deploymentId
      );
      if (mustBeSomeoneElse(deployment.requestedBy, ctx.user!))
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "A second workspace member must approve campaign creation",
        });
      if (!deployment.creativeId || !deployment.creativeHash || !deployment.creativeSnapshot)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This legacy campaign-shell request has no approved creative chain. Start a new reviewed deployment; no provider request was made.",
        });
      if (!deployment.marketProfileId)
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A market profile is required" });
      const profile = await db.query.marketProfiles.findFirst({
        where: and(
          eq(marketProfiles.workspaceId, input.workspaceId),
          eq(marketProfiles.id, deployment.marketProfileId),
        ),
      });
      if (!profile)
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The deployment market profile no longer exists" });
      const approvedCreative = await requireApprovedCreative(input.workspaceId, deployment.creativeId);
      if (approvedCreative.hash !== deployment.creativeHash)
        throw new TRPCError({
          code: "CONFLICT",
          message: "The creative or its review evidence changed after deployment was requested. Cancel and request a new review; no provider request was made.",
        });
      const approvedPlan = deployment.plan as unknown as DraftAdPlan;
      assertSupportedCreativePlan(deployment.provider, approvedPlan, approvedCreative.snapshot);
      const configuration = resourceEvidence(deployment);
      if (deployment.provider === "meta" && (!configuration.pageId || configuration.countryCode !== profile.countryCode))
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "The saved Meta Page identity or market country is inconsistent. Start a new reviewed deployment; no provider request was made.",
        });
      const claimed = await db
        .update(campaignDeployments)
        .set({
          status: "executing",
          approvedBy: ctx.user!.id,
          attemptCount: 1,
          approvedAt: new Date(),
          failureReason: null,
        })
        .where(
          and(
            eq(campaignDeployments.workspaceId, input.workspaceId),
            eq(campaignDeployments.id, input.deploymentId),
            eq(campaignDeployments.status, "waiting_review")
          )
        )
        .returning();
      if (!claimed.length)
        throw new TRPCError({
          code: "CONFLICT",
          message: "Only a waiting-review deployment can be approved once",
        });
      let externalCallMade = false;
      try {
        const { connection, credential, secret } = await requireTenantSecret(
          input.workspaceId,
          deployment.connectionId
        );
        const imageSourceUrl = deployment.provider === "meta"
          ? (await storage.getPresignedUrl({ key: approvedCreative.snapshot.storageKey! })).url
          : undefined;
        const created = await createApprovedCreativeDeployment({
          connection,
          credential,
          secret,
          plan: approvedPlan,
          creative: approvedCreative.snapshot,
          countryCode: profile.countryCode,
          pageId: configuration.pageId,
          imageSourceUrl,
          idempotencyKey: deployment.idempotencyKey,
          onExternalCall: () => {
            externalCallMade = true;
          },
        });
        const [campaign] = await db
          .insert(campaigns)
          .values({
            workspaceId: input.workspaceId,
            connectionId: connection.id,
            ownerId: deployment.requestedBy,
            externalId: created.externalCampaignId,
            name: String(deployment.plan.offer ?? "Paused approved-creative campaign").slice(0, 220),
            channel: deployment.provider === "meta" ? "meta" : "google",
            objective: String(deployment.plan.objective ?? "enquiries"),
            status: "paused",
            dailyBudget: String(Number(deployment.plan.dailyBudgetMinor) / 100),
            isBrand: false,
          })
          .returning();
        await db
          .update(campaignDeployments)
          .set({
            status: "accepted",
            externalCampaignId: created.externalCampaignId,
            providerRequestId: created.providerRequestId,
            externalCallMade: true,
            providerResources: created.providerResources,
            verificationEvidence: created.verification,
            completedAt: new Date(),
          })
          .where(eq(campaignDeployments.id, deployment.id));
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: "acquisition.campaign_provider_accepted",
          entityType: "campaign_deployment",
          entityId: deployment.id,
          metadata: {
            provider: deployment.provider,
            externalCampaignId: created.externalCampaignId,
            campaignId: campaign.id,
            creativeId: deployment.creativeId,
            creativeHash: deployment.creativeHash,
            externalAdId: created.providerResources.externalAdId,
            chainComplete: true,
            configuredStatus: "PAUSED",
            externalCallMade: true,
          },
        });
        try {
          const verified = await verifyApprovedCreativeDeployment({
            connection,
            credential,
            secret,
            resources: created.providerResources,
          });
          await db
            .update(campaignDeployments)
            .set({
              status: "verified",
              verificationEvidence: verified,
              verifiedAt: new Date(),
            })
            .where(eq(campaignDeployments.id, deployment.id));
          return {
            id: deployment.id,
            status: "verified" as const,
            externalCampaignId: created.externalCampaignId,
            message:
              "The provider accepted the complete paused campaign/creative/ad chain and a separate read matched its resource identities and paused states. This does not prove delivery, spend, leads, or revenue.",
          };
        } catch (error) {
          const reason = `Creation accepted as ${created.externalCampaignId}; read-back verification failed: ${error instanceof Error ? error.message : "unknown error"}`;
          await db
            .update(campaignDeployments)
            .set({ failureReason: reason })
            .where(eq(campaignDeployments.id, deployment.id));
          return {
            id: deployment.id,
            status: "accepted" as const,
            externalCampaignId: created.externalCampaignId,
            message: reason,
          };
        }
      } catch (error) {
        const reason =
          error instanceof Error
            ? error.message
            : "Provider campaign creation failed";
        const resultStatus = externalCallMade ? ("failed" as const) : ("blocked" as const);
        const partialResources = error instanceof CreativeDeploymentError ? error.resources : undefined;
        await db
          .update(campaignDeployments)
          .set({
            status: resultStatus,
            failureReason: reason,
            externalCallMade,
            ...(partialResources ? { providerResources: partialResources } : {}),
            completedAt: new Date(),
          })
          .where(eq(campaignDeployments.id, deployment.id));
        await recordAudit({
          workspaceId: input.workspaceId,
          actorId: ctx.user!.id,
          action: externalCallMade
            ? "acquisition.campaign_provider_failed"
            : "acquisition.campaign_deployment_blocked",
          entityType: "campaign_deployment",
          entityId: deployment.id,
          metadata: {
            provider: deployment.provider,
            status: resultStatus,
            externalCallMade,
            creativeId: deployment.creativeId,
            partialResources: partialResources ?? null,
          },
        });
        return {
          id: deployment.id,
          status: resultStatus,
          message: `${reason} ${externalCallMade ? "Start a new reviewed deployment rather than repeating an ambiguous write automatically." : "Execution was blocked before request entry; no provider write occurred."}`,
        };
      }
    }),

  verifyDeployment: authedQuery
    .input(workspaceInput.extend({ deploymentId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const deployment = await requireDeployment(
        input.workspaceId,
        input.deploymentId
      );
      if (
        !deployment.externalCampaignId ||
        !["accepted", "verified"].includes(deployment.status)
      )
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "A provider-accepted external campaign ID is required before verification",
        });
      const { connection, credential, secret } = await requireTenantSecret(
        input.workspaceId,
        deployment.connectionId
      );
      const verified = deployment.creativeId
        ? await verifyApprovedCreativeDeployment({
            connection,
            credential,
            secret,
            resources: resourceEvidence(deployment),
          })
        : await verifyPausedCampaign({
            connection,
            credential,
            secret,
            externalCampaignId: deployment.externalCampaignId,
          });
      await getDb()
        .update(campaignDeployments)
        .set({
          status: "verified",
          verificationEvidence: verified,
          verifiedAt: new Date(),
          failureReason: null,
        })
        .where(eq(campaignDeployments.id, deployment.id));
      return {
        status: "verified" as const,
        message:
          deployment.creativeId
            ? "Provider read-back matched the accepted campaign, creative/ad chain, and paused states. Delivery and outcomes remain unclaimed."
            : "Legacy provider read-back matched the external campaign ID. Delivery and outcomes remain unclaimed.",
      };
    }),

  cancelDeployment: authedQuery
    .input(workspaceInput.extend({ deploymentId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const deployment = await requireDeployment(
        input.workspaceId,
        input.deploymentId
      );
      if (deployment.requestedBy !== ctx.user!.id)
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only the requester can cancel this waiting-review deployment",
        });
      await getDb()
        .update(campaignDeployments)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(campaignDeployments.id, deployment.id),
            eq(campaignDeployments.status, "waiting_review")
          )
        );
      return {
        ok: true,
        message:
          "The local request was cancelled. No provider request was made.",
      };
    }),

  assignLead: authedQuery
    .input(
      leadInput.extend({
        assignedTo: z.number().int().positive().nullable(),
        responseSlaMinutes: z.number().int().min(5).max(10_080),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await requireLead(input.workspaceId, input.leadId);
      if (input.assignedTo) {
        const member = await getDb().query.memberships.findFirst({
          where: and(
            eq(memberships.workspaceId, input.workspaceId),
            eq(memberships.userId, input.assignedTo),
            isNull(memberships.suspendedAt)
          ),
        });
        if (!member || member.role === "viewer")
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Assign to an active workspace operator",
          });
      }
      await getDb()
        .update(crmLeads)
        .set({
          assignedTo: input.assignedTo,
          responseSlaDueAt: new Date(
            Date.now() + input.responseSlaMinutes * 60_000
          ),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(crmLeads.workspaceId, input.workspaceId),
            eq(crmLeads.id, input.leadId)
          )
        );
      return { ok: true, message: "Assignment and response deadline updated." };
    }),

  changeLeadStage: authedQuery
    .input(
      leadInput.extend({
        stage: z.enum([
          "new",
          "contacted",
          "qualified",
          "appointment",
          "won",
          "lost",
        ]),
        lostReason: z.string().trim().max(1000).optional(),
        note: z.string().trim().min(2).max(2000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const lead = await requireLead(input.workspaceId, input.leadId);
      if (input.stage === "lost" && !input.lostReason)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "A lost reason is required",
        });
      const respondedAt =
        lead.respondedAt ??
        (["contacted", "qualified", "appointment", "won"].includes(input.stage)
          ? new Date()
          : null);
      await getDb()
        .update(crmLeads)
        .set({
          stage: input.stage,
          lostReason: input.stage === "lost" ? input.lostReason! : "",
          respondedAt,
          updatedAt: new Date(),
        })
        .where(eq(crmLeads.id, lead.id));
      await getDb()
        .insert(crmActivities)
        .values({
          workspaceId: input.workspaceId,
          leadId: lead.id,
          actorId: ctx.user!.id,
          kind: "status",
          body: `${lead.stage} → ${input.stage}: ${input.note}`,
        });
      return {
        ok: true,
        message: "Pipeline stage and activity evidence updated.",
      };
    }),

  recycleLead: authedQuery
    .input(
      leadInput.extend({
        followUpAt: z.string().datetime(),
        responseSlaMinutes: z.number().int().min(5).max(10_080).default(1440),
        note: z.string().trim().min(2).max(2000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const lead = await requireLead(input.workspaceId, input.leadId);
      if (lead.stage !== "lost")
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Only a lost lead can be recycled; active pipeline records retain their current stage",
        });
      const followUpAt = new Date(input.followUpAt);
      if (followUpAt <= new Date())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Recycling requires a future follow-up date",
        });
      const priorReason = lead.lostReason || "No lost reason recorded";
      await getDb()
        .update(crmLeads)
        .set({
          stage: "new",
          lostReason: "",
          respondedAt: null,
          nextFollowUpAt: followUpAt,
          responseSlaDueAt: new Date(
            Date.now() + input.responseSlaMinutes * 60_000
          ),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(crmLeads.workspaceId, input.workspaceId),
            eq(crmLeads.id, lead.id)
          )
        );
      await getDb()
        .insert(crmActivities)
        .values({
          workspaceId: input.workspaceId,
          leadId: lead.id,
          actorId: ctx.user!.id,
          kind: "status",
          body: `Recycled from lost to new. Previous lost reason: ${priorReason}. Follow-up: ${followUpAt.toISOString()}. ${input.note}`,
        });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "acquisition.lead_recycled",
        entityType: "crm_lead",
        entityId: lead.id,
        metadata: {
          followUpAt: followUpAt.toISOString(),
          previousLostReasonPreservedInActivity: true,
          revenueCreated: false,
        },
      });
      return {
        ok: true,
        message:
          "Lead recycled with its lost reason preserved in activity history. No sale, revenue, or provider action was created.",
      };
    }),

  addActivity: authedQuery
    .input(
      leadInput.extend({
        kind: z.enum(["note", "call", "email", "task", "appointment"]),
        body: z.string().trim().min(2).max(4000),
        dueAt: z.string().datetime().optional(),
        markResponded: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await requireLead(input.workspaceId, input.leadId);
      if (["task", "appointment"].includes(input.kind) && !input.dueAt)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tasks and appointments require a due date",
        });
      if (!["task", "appointment"].includes(input.kind) && input.dueAt)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only tasks and appointments can have a due date",
        });
      const dueAt = input.dueAt ? new Date(input.dueAt) : null;
      if (dueAt && dueAt <= new Date())
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tasks and appointments require a future due date",
        });
      const [activity] = await getDb()
        .insert(crmActivities)
        .values({
          workspaceId: input.workspaceId,
          leadId: input.leadId,
          actorId: ctx.user!.id,
          kind: input.kind,
          body: input.body,
          dueAt,
          completedAt: ["task", "appointment"].includes(input.kind)
            ? null
            : new Date(),
        })
        .returning();
      if (input.markResponded || dueAt)
        await getDb()
          .update(crmLeads)
          .set({
            respondedAt: input.markResponded ? new Date() : undefined,
            nextFollowUpAt: dueAt ?? undefined,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(crmLeads.workspaceId, input.workspaceId),
              eq(crmLeads.id, input.leadId)
            )
          );
      return {
        id: activity.id,
        message:
          "Activity saved. Notes and manually recorded calls/emails are not provider delivery evidence.",
      };
    }),

  completeActivity: authedQuery
    .input(workspaceInput.extend({ activityId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await getDb()
        .update(crmActivities)
        .set({ completedAt: new Date() })
        .where(
          and(
            eq(crmActivities.workspaceId, input.workspaceId),
            eq(crmActivities.id, input.activityId)
          )
        );
      return { ok: true, message: "Task marked complete." };
    }),

  syncLeadToHubSpot: authedQuery
    .input(
      leadInput.extend({
        connectionId: z.number().int().positive(),
        privacyReviewConfirmed: z.literal(true),
        idempotencyKey: z.string().trim().min(12).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const result = await pushLeadToHubSpot({
        workspaceId: input.workspaceId,
        leadId: input.leadId,
        connectionId: input.connectionId,
        actorId: ctx.user!.id,
        privacyReviewConfirmed: input.privacyReviewConfirmed,
        idempotencyKey: input.idempotencyKey,
      });
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: `acquisition.hubspot_outbound_${result.status}`,
        entityType: "crm_sync_operation",
        entityId: result.operationId,
        metadata: {
          leadId: input.leadId,
          connectionId: input.connectionId,
          externalCallMade: result.externalCallMade,
          providerAccepted: result.providerAccepted,
          idempotent: result.idempotent,
          marketingPermissionInferred: false,
        },
      });
      return result;
    }),

  linkRevenueEnquiry: authedQuery
    .input(leadInput.extend({ marketProfileId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const lead = await requireLead(input.workspaceId, input.leadId);
      if (lead.revenueEnquiryId)
        return {
          enquiryId: lead.revenueEnquiryId,
          idempotent: true,
          message: "This lead is already linked to one revenue enquiry.",
        };
      const db = getDb();
      const profile = await db.query.marketProfiles.findFirst({
        where: and(
          eq(marketProfiles.workspaceId, input.workspaceId),
          eq(marketProfiles.id, input.marketProfileId)
        ),
      });
      if (!profile)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Market profile not found",
        });
      const agreement = await db.query.commercialAgreements.findFirst({
        where: and(
          eq(commercialAgreements.workspaceId, input.workspaceId),
          eq(commercialAgreements.marketProfileId, profile.id),
          eq(commercialAgreements.status, "accepted")
        ),
      });
      if (!agreement)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Accept a commercial agreement for this market profile before linking a revenue enquiry",
        });
      const stage =
        lead.stage === "appointment"
          ? "opportunity"
          : lead.stage === "contacted"
            ? "new"
            : lead.stage;
      const permissionBasis =
        lead.consentBasis === "explicit_consent"
          ? "consent"
          : lead.consentBasis === "existing_customer"
            ? "customer_request"
            : "legitimate_interest";
      const sourceChannel =
        lead.sourceChannel === "offline" ? "other" : lead.sourceChannel;
      const [enquiry] = await db
        .insert(revenueEnquiries)
        .values({
          workspaceId: input.workspaceId,
          marketProfileId: profile.id,
          agreementId: agreement.id,
          campaignId: lead.campaignId,
          enquiryReference: lead.leadReference,
          customerReference: lead.contactHash.slice(0, 32),
          sourceChannel,
          enquiryDate: lead.createdAt.toISOString().slice(0, 10),
          customerClass: "unknown",
          permissionBasis,
          responseOwner: ctx.user!.name?.slice(0, 160) || "Workspace operator",
          stage,
          qualificationNote: lead.message.slice(0, 2000),
          lostReason: lead.lostReason,
          respondedAt: lead.respondedAt,
          createdBy: ctx.user!.id,
        })
        .returning();
      await db
        .update(crmLeads)
        .set({
          revenueEnquiryId: enquiry.id,
          marketProfileId: profile.id,
          updatedAt: new Date(),
        })
        .where(eq(crmLeads.id, lead.id));
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: "acquisition.lead_linked_to_revenue",
        entityType: "crm_lead",
        entityId: lead.id,
        metadata: {
          enquiryId: enquiry.id,
          agreementId: agreement.id,
          revenueCreated: false,
        },
      });
      return {
        enquiryId: enquiry.id,
        idempotent: false,
        message:
          "The lead is linked to one revenue enquiry. No sale, collection, or attributed revenue was created.",
      };
    }),
});
