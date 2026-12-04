import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentRuns, campaigns, creatives, swipeItems, users } from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const score = z.number().int().min(0).max(100);

export const creativeRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const creativeRows = await db.select({ creative: creatives, campaignName: campaigns.name, ownerName: users.name })
      .from(creatives)
      .leftJoin(campaigns, eq(campaigns.id, creatives.campaignId))
      .leftJoin(users, eq(users.id, creatives.ownerId))
      .where(eq(creatives.workspaceId, input.workspaceId))
      .orderBy(desc(creatives.updatedAt));
    const swipeRows = await db.select({ item: swipeItems, creatorName: users.name })
      .from(swipeItems)
      .innerJoin(users, eq(users.id, swipeItems.createdBy))
      .where(eq(swipeItems.workspaceId, input.workspaceId))
      .orderBy(desc(swipeItems.createdAt));
    const runRows = await db.select({ run: agentRuns, creatorName: users.name })
      .from(agentRuns)
      .innerJoin(users, eq(users.id, agentRuns.createdBy))
      .where(eq(agentRuns.workspaceId, input.workspaceId))
      .orderBy(desc(agentRuns.createdAt))
      .limit(50);
    return { creatives: creativeRows, swipe: swipeRows, runs: runRows };
  }),

  create: authedQuery.input(workspaceInput.extend({
    title: z.string().trim().min(3).max(220),
    format: z.enum(["static", "ugc", "video", "email", "landing_page"]),
    campaignId: z.number().int().positive().optional(),
    prompt: z.string().trim().min(10).max(10_000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (input.campaignId) {
      const campaign = await getDb().query.campaigns.findFirst({
        where: and(eq(campaigns.id, input.campaignId), eq(campaigns.workspaceId, input.workspaceId)),
      });
      if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found in this workspace" });
    }
    const [{ id }] = await getDb().insert(creatives).values({
      workspaceId: input.workspaceId,
      campaignId: input.campaignId,
      ownerId: ctx.user.id,
      title: input.title,
      format: input.format,
      prompt: input.prompt,
      status: "draft",
      concept: { origin: "human_brief", mediaGenerated: false },
      rightsStatus: "unknown",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "creative.created", entityType: "creative", entityId: id });
    return { id };
  }),

  review: authedQuery.input(workspaceInput.extend({
    creativeId: z.number().int().positive(),
    status: z.enum(["draft", "in_review", "approved", "published", "archived"]),
    rightsStatus: z.enum(["unknown", "cleared", "restricted"]),
    clarityScore: score,
    evidenceScore: score,
    distinctivenessScore: score,
    brandScore: score,
    landingMatchScore: score,
    reviewNotes: z.string().trim().min(4).max(5000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (["approved", "published"].includes(input.status) && input.rightsStatus !== "cleared") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Rights must be cleared before approval or publication" });
    }
    const creative = await getDb().query.creatives.findFirst({
      where: and(eq(creatives.id, input.creativeId), eq(creatives.workspaceId, input.workspaceId)),
    });
    if (!creative) throw new TRPCError({ code: "NOT_FOUND", message: "Creative not found" });
    if (["approved", "published"].includes(input.status) && mustBeSomeoneElse(creative.ownerId, ctx.user)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "A second workspace member must independently approve the creative and its cleared rights",
      });
    }
    const result = await getDb().update(creatives).set({
      status: input.status,
      rightsStatus: input.rightsStatus,
      reviewedBy: ctx.user.id,
      reviewedAt: new Date(),
      clarityScore: input.clarityScore,
      evidenceScore: input.evidenceScore,
      distinctivenessScore: input.distinctivenessScore,
      brandScore: input.brandScore,
      landingMatchScore: input.landingMatchScore,
      reviewNotes: input.reviewNotes,
    }).where(and(eq(creatives.id, input.creativeId), eq(creatives.workspaceId, input.workspaceId)));
    if (result.rowCount === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Creative not found" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "creative.reviewed", entityType: "creative", entityId: input.creativeId, metadata: { status: input.status, rightsStatus: input.rightsStatus } });
    return { ok: true };
  }),

  addSwipe: authedQuery.input(workspaceInput.extend({
    title: z.string().trim().min(3).max(220),
    platform: z.string().trim().min(2).max(80),
    sourceUrl: z.string().url().max(1000),
    tags: z.array(z.string().trim().min(1).max(40)).max(12),
    notes: z.string().trim().max(3000).optional(),
    performanceNote: z.string().trim().max(2000).optional(),
    rightsNote: z.string().trim().min(4).max(2000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(swipeItems).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user.id,
      title: input.title,
      platform: input.platform,
      sourceUrl: input.sourceUrl,
      tags: input.tags,
      notes: input.notes || null,
      performanceNote: input.performanceNote || "No performance claim recorded.",
      rightsNote: input.rightsNote,
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "swipe.created", entityType: "swipe_item", entityId: id });
    return { id };
  }),

  toggleSwipe: authedQuery.input(workspaceInput.extend({
    itemId: z.number().int().positive(),
    favorite: z.boolean(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const result = await getDb().update(swipeItems).set({ isFavorite: input.favorite })
      .where(and(eq(swipeItems.id, input.itemId), eq(swipeItems.workspaceId, input.workspaceId)));
    if (result.rowCount === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Swipe item not found" });
    return { ok: true };
  }),
});
