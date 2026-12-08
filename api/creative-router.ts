import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentRuns, campaigns, creatives, storedFiles, swipeItems, users } from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { mustBeSomeoneElse } from "./lib/super-admin";
import { storage } from "./lib/storage";
import { ProviderConfigurationError } from "./providers/http";
import { generateFlyer, localMediaEnabled } from "./providers/local-media";

const colour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Use a colour like #1F3A2D");

/** Turns a media-service failure into an error the person can act on. */
export function mediaFailure(error: unknown): never {
  if (error instanceof ProviderConfigurationError)
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Pictures are not switched on for this site yet (the picture service is not configured)." });
  throw new TRPCError({ code: "BAD_GATEWAY", message: error instanceof Error ? error.message : "The picture service failed. Try again." });
}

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

  makeFlyer: authedQuery.input(workspaceInput.extend({
    creativeId: z.number().int().positive(),
    aspectRatio: z.enum(["1:1", "4:5", "9:16"]),
    brandName: z.string().trim().min(1).max(60),
    headline: z.string().trim().min(3).max(140),
    body: z.string().trim().max(400).default(""),
    callToAction: z.string().trim().min(2).max(40),
    link: z.string().trim().min(3).max(200),
    primaryColor: colour,
    accentColor: colour,
    picturePrompt: z.string().trim().min(10).max(1500),
    logoKey: z.string().min(1).max(512).optional(),
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (!localMediaEnabled()) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Flyers are made on our own servers; this site uses external media providers." });
    const db = getDb();
    const creative = await db.query.creatives.findFirst({ where: and(eq(creatives.id, input.creativeId), eq(creatives.workspaceId, input.workspaceId)) });
    if (!creative) throw new TRPCError({ code: "NOT_FOUND", message: "Creative not found in this workspace" });
    let logo: Uint8Array | undefined;
    if (input.logoKey) {
      const file = await db.query.storedFiles.findFirst({ where: and(eq(storedFiles.workspaceId, input.workspaceId), eq(storedFiles.key, input.logoKey)) });
      if (!file || !/^image\/(png|jpeg|webp)$/.test(file.contentType)) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a PNG, JPEG or WebP logo from this workspace's files" });
      logo = await storage.readFile({ fileKey: file.key });
    }
    let flyer: { bytes: Uint8Array; contentType: string };
    try {
      flyer = await generateFlyer({ ...input, logo });
    } catch (error) {
      mediaFailure(error);
    }
    const ratio = input.aspectRatio.replace(":", "x");
    const saved = await storage.uploadFile({
      fileContent: flyer.bytes,
      fileName: `workspaces/${input.workspaceId}/creative/${creative.id}/flyer-${ratio}-${crypto.randomUUID()}.png`,
      contentType: flyer.contentType,
    });
    const [{ id }] = await db.insert(storedFiles).values({
      workspaceId: input.workspaceId,
      ownerId: ctx.user.id,
      creativeId: creative.id,
      key: saved.key,
      fileName: `flyer-${creative.id}-${ratio}.png`,
      size: saved.size,
      contentType: saved.contentType,
    }).returning({ id: storedFiles.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "creative.flyer_made", entityType: "stored_file", entityId: id, metadata: { creativeId: creative.id, aspectRatio: input.aspectRatio, logo: Boolean(logo) } });
    return { id, key: saved.key, size: saved.size, fileName: `flyer-${creative.id}-${ratio}.png` };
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
