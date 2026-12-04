import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  connections,
  creatives,
  postizChannels,
  postizWebhookEvents,
  postizWebhookTokens,
  socialInboxItems,
  socialMetricObservations,
  socialPosts,
} from "@db/pg-schema";
import { normalizePostizSettings } from "@contracts/postiz";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import {
  createPostizWebhookToken,
  reconcilePostizPost,
  reconcilePostizWebhookEvent,
  revokePostizWebhookToken,
  startPostizChannelConnect,
  synchronizePostizAnalytics,
  synchronizePostizChannels,
} from "./postiz-engine";
import { enabledPostizConnectProviders, postizConnectIds } from "./providers/postiz";
import {
  dispatchSocialPost,
  socialContentHash,
  synchronizeSocialInbox,
  verifySocialPost,
} from "./social-engine";
import { getDb } from "./queries/connection";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const postInput = workspaceInput.extend({ postId: z.number().int().positive() });
const connectionInput = workspaceInput.extend({ connectionId: z.number().int().positive() });

function httpsLink(value?: string) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Use a public HTTPS link without embedded credentials" });
  }
  return url.toString();
}

async function requirePost(workspaceId: number, postId: number) {
  const post = await getDb().query.socialPosts.findFirst({
    where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)),
  });
  if (!post) throw new TRPCError({ code: "NOT_FOUND", message: "Social post not found" });
  return post;
}

export const socialRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [posts, inbox, pageConnections, postizConnections, channels, metrics, webhookTokens, webhookReceipts, approvedCreatives] = await Promise.all([
      db.select().from(socialPosts).where(eq(socialPosts.workspaceId, input.workspaceId)).orderBy(desc(socialPosts.createdAt)).limit(250),
      db.select().from(socialInboxItems).where(eq(socialInboxItems.workspaceId, input.workspaceId)).orderBy(desc(socialInboxItems.firstSeenAt)).limit(250),
      db.select({ id: connections.id, accountName: connections.accountName, externalAccountId: connections.externalAccountId, status: connections.status })
        .from(connections)
        .where(and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "meta_page")))
        .orderBy(connections.accountName),
      db.select({ id: connections.id, accountName: connections.accountName, status: connections.status, lastSyncAt: connections.lastSyncAt })
        .from(connections)
        .where(and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "postiz")))
        .orderBy(connections.accountName),
      db.select().from(postizChannels).where(eq(postizChannels.workspaceId, input.workspaceId)).orderBy(postizChannels.displayName).limit(100),
      db.select().from(socialMetricObservations).where(eq(socialMetricObservations.workspaceId, input.workspaceId)).orderBy(desc(socialMetricObservations.metricDate), desc(socialMetricObservations.id)).limit(500),
      db.select({ id: postizWebhookTokens.id, connectionId: postizWebhookTokens.connectionId, tokenPrefix: postizWebhookTokens.tokenPrefix, lastReceivedAt: postizWebhookTokens.lastReceivedAt, revokedAt: postizWebhookTokens.revokedAt, createdAt: postizWebhookTokens.createdAt })
        .from(postizWebhookTokens).where(eq(postizWebhookTokens.workspaceId, input.workspaceId)).orderBy(desc(postizWebhookTokens.createdAt)).limit(50),
      db.select({ id: postizWebhookEvents.id, connectionId: postizWebhookEvents.connectionId, externalPostId: postizWebhookEvents.externalPostId, payloadHash: postizWebhookEvents.payloadHash, status: postizWebhookEvents.status, error: postizWebhookEvents.error, receivedAt: postizWebhookEvents.receivedAt, processedAt: postizWebhookEvents.processedAt })
        .from(postizWebhookEvents).where(eq(postizWebhookEvents.workspaceId, input.workspaceId)).orderBy(desc(postizWebhookEvents.receivedAt)).limit(100),
      db.select({ id: creatives.id, title: creatives.title, status: creatives.status, rightsStatus: creatives.rightsStatus, storageKey: creatives.storageKey })
        .from(creatives)
        .where(and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.status, "approved"), eq(creatives.rightsStatus, "cleared")))
        .orderBy(desc(creatives.updatedAt))
        .limit(100),
    ]);
    return {
      posts,
      inbox,
      connections: pageConnections,
      postizConnections,
      channels,
      metrics,
      webhookTokens,
      webhookReceipts,
      creatives: approvedCreatives,
      summary: {
        scheduled: posts.filter(post => (post.status === "approved" && post.scheduledFor && post.scheduledFor > new Date()) || post.status === "scheduled").length,
        awaitingReview: posts.filter(post => post.status === "waiting_review").length,
        providerAccepted: posts.filter(post => ["accepted", "scheduled"].includes(post.status)).length,
        verified: posts.filter(post => ["verified", "published"].includes(post.status)).length,
        comments: inbox.length,
      },
      limits: { dispatchBatch: 25, commentPageSize: 100, channelDiscovery: 50, metricRead: 500, automaticProviderRetries: 0 },
    };
  }),

  create: authedQuery.input(workspaceInput.extend({
    connectionId: z.number().int().positive(),
    postizChannelId: z.number().int().positive().optional(),
    creativeId: z.number().int().positive().optional(),
    body: z.string().trim().min(2).max(10_000),
    linkUrl: z.string().trim().url().max(2048).optional(),
    scheduledFor: z.string().datetime().optional(),
    providerSettings: z.record(z.string(), z.unknown()).optional(),
    idempotencyKey: z.string().trim().min(12).max(255),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const linkUrl = httpsLink(input.linkUrl);
    let providerSettings: Record<string, unknown> | null = null;
    try {
      providerSettings = input.postizChannelId ? normalizePostizSettings(input.providerSettings) : null;
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid Postiz settings" });
    }
    const contentHash = socialContentHash(input.body, linkUrl, {
      postizChannelId: input.postizChannelId ?? null,
      creativeId: input.creativeId ?? null,
      settings: providerSettings ?? undefined,
    });
    const existing = await db.query.socialPosts.findFirst({
      where: and(eq(socialPosts.workspaceId, input.workspaceId), eq(socialPosts.idempotencyKey, input.idempotencyKey)),
    });
    if (existing) {
      if (existing.contentHash !== contentHash || existing.connectionId !== input.connectionId) {
        throw new TRPCError({ code: "CONFLICT", message: "This idempotency key was used for different social content" });
      }
      return { id: existing.id, status: existing.status, idempotent: true };
    }
    const connection = await db.query.connections.findFirst({
      where: and(eq(connections.workspaceId, input.workspaceId), eq(connections.id, input.connectionId)),
    });
    if (!connection || !["meta_page", "postiz"].includes(connection.provider) || connection.status !== "connected" || connection.access !== "write") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Choose a tested Facebook Page or Postiz connection with governed write access" });
    }
    const isPostiz = connection.provider === "postiz";
    if (!isPostiz && (!connection.externalAccountId || input.postizChannelId)) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Direct Facebook publishing requires a numeric Page ID and no Postiz channel" });
    }
    if (isPostiz && linkUrl) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "For Postiz, include the destination link in the post text so channel-specific length rules apply to the exact submitted content" });
    }
    let channel: typeof postizChannels.$inferSelect | null = null;
    if (isPostiz) {
      if (!input.postizChannelId || !providerSettings || !input.scheduledFor) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Postiz requires a discovered channel, channel settings, and a future UTC schedule" });
      }
      channel = await db.query.postizChannels.findFirst({ where: and(
        eq(postizChannels.workspaceId, input.workspaceId),
        eq(postizChannels.id, input.postizChannelId),
        eq(postizChannels.connectionId, connection.id),
      ) }) ?? null;
      if (!channel || channel.disabled) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The Postiz channel is missing or disabled; synchronize channels before drafting" });
      }
      if (channel.maxLength && input.body.length > channel.maxLength) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `This channel allows at most ${channel.maxLength} characters` });
      }
    }
    if (input.creativeId) {
      const creative = await db.query.creatives.findFirst({
        where: and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.id, input.creativeId)),
      });
      if (!creative || creative.status !== "approved" || creative.rightsStatus !== "cleared") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only independently approved, rights-cleared creative can be linked" });
      }
      if (isPostiz && !creative.storageKey) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Postiz creative attachment requires a workspace-owned media object; leave creative empty for a text-only attempt" });
      }
    }
    const scheduledFor = input.scheduledFor ? new Date(input.scheduledFor) : null;
    if (scheduledFor && scheduledFor <= new Date()) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Scheduled publication requires a future UTC time" });
    }
    const [post] = await db.insert(socialPosts).values({
      workspaceId: input.workspaceId,
      connectionId: connection.id,
      creativeId: input.creativeId ?? null,
      postizChannelId: channel?.id ?? null,
      createdBy: ctx.user!.id,
      body: input.body,
      linkUrl,
      contentHash,
      idempotencyKey: input.idempotencyKey,
      scheduledFor,
      providerSettings,
      status: "waiting_review",
    }).returning();
    await recordAudit({
      workspaceId: input.workspaceId,
      actorId: ctx.user!.id,
      action: "social.post_review_requested",
      entityType: "social_post",
      entityId: post.id,
      metadata: { provider: connection.provider, postizChannelId: channel?.id ?? null, contentHash, scheduledFor: scheduledFor?.toISOString() ?? null, externalCallMade: false },
    });
    return { id: post.id, status: post.status, idempotent: false };
  }),

  approve: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const post = await requirePost(input.workspaceId, input.postId);
    if (mustBeSomeoneElse(post.createdBy, ctx.user!)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace member must approve social publication" });
    }
    if (post.scheduledFor && post.scheduledFor <= new Date()) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The scheduled time has passed; create a revised draft instead" });
    }
    const approved = await getDb().update(socialPosts).set({
      status: "approved",
      approvedBy: ctx.user!.id,
      approvedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(
      eq(socialPosts.workspaceId, input.workspaceId),
      eq(socialPosts.id, post.id),
      eq(socialPosts.status, "waiting_review"),
      eq(socialPosts.attemptCount, 0),
    )).returning({ id: socialPosts.id });
    if (!approved.length) throw new TRPCError({ code: "CONFLICT", message: "Only a waiting-review post can be approved once" });
    await recordAudit({
      workspaceId: input.workspaceId,
      actorId: ctx.user!.id,
      action: "social.post_approved",
      entityType: "social_post",
      entityId: post.id,
      metadata: { contentHash: post.contentHash, externalCallMade: false },
    });
    return { ok: true, status: "approved" as const, message: "Independent approval saved. No provider request was made." };
  }),

  dispatch: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return dispatchSocialPost(input.workspaceId, input.postId, ctx.user!.id);
  }),

  verify: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return verifySocialPost(input.workspaceId, input.postId, ctx.user!.id);
  }),

  syncInbox: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return synchronizeSocialInbox(input.workspaceId, input.postId, ctx.user!.id);
  }),

  syncPostizChannels: authedQuery.input(connectionInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return synchronizePostizChannels(input.workspaceId, input.connectionId, ctx.user!.id);
  }),

  connectablePlatforms: authedQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return enabledPostizConnectProviders().map(item => ({ id: item.id, label: item.label }));
  }),

  startChannelConnect: authedQuery.input(connectionInput.extend({ provider: z.enum(postizConnectIds) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    return startPostizChannelConnect(input.workspaceId, input.connectionId, input.provider, ctx.user!.id);
  }),

  createPostizWebhook: authedQuery.input(connectionInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    return createPostizWebhookToken(input.workspaceId, input.connectionId, ctx.user!.id);
  }),

  revokePostizWebhook: authedQuery.input(workspaceInput.extend({ tokenId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    return revokePostizWebhookToken(input.workspaceId, input.tokenId, ctx.user!.id);
  }),

  reconcilePostizReceipt: authedQuery.input(workspaceInput.extend({ eventId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return reconcilePostizWebhookEvent(input.workspaceId, input.eventId, ctx.user!.id);
  }),

  reconcilePostizPost: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return reconcilePostizPost(input.workspaceId, input.postId, ctx.user!.id);
  }),

  syncPostizAnalytics: authedQuery.input(workspaceInput.extend({
    channelId: z.number().int().positive(),
    postId: z.number().int().positive().optional(),
    days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return synchronizePostizAnalytics({ ...input, actorId: ctx.user!.id });
  }),

  cancel: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const post = await requirePost(input.workspaceId, input.postId);
    if (post.createdBy !== ctx.user!.id) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Only the creator can cancel an unpublished social request" });
    }
    const cancelled = await getDb().update(socialPosts).set({ status: "cancelled", updatedAt: new Date() }).where(and(
      eq(socialPosts.workspaceId, input.workspaceId),
      eq(socialPosts.id, post.id),
      eq(socialPosts.attemptCount, 0),
    )).returning({ id: socialPosts.id });
    if (!cancelled.length || !["waiting_review", "approved"].includes(post.status)) {
      throw new TRPCError({ code: "CONFLICT", message: "Only an unattempted waiting-review or approved post can be cancelled. Postiz submissions are not remotely deleted here." });
    }
    await recordAudit({
      workspaceId: input.workspaceId,
      actorId: ctx.user!.id,
      action: "social.post_cancelled",
      entityType: "social_post",
      entityId: post.id,
      metadata: { externalCallMade: false },
    });
    return { ok: true, message: "Local publication request cancelled. No provider request was made." };
  }),
});
