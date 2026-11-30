import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { connections, creatives, socialInboxItems, socialPosts } from "@db/pg-schema";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import {
  dispatchSocialPost,
  socialContentHash,
  synchronizeSocialInbox,
  verifySocialPost,
} from "./social-engine";
import { getDb } from "./queries/connection";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const postInput = workspaceInput.extend({ postId: z.number().int().positive() });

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
    const [posts, inbox, pageConnections, approvedCreatives] = await Promise.all([
      db.select().from(socialPosts).where(eq(socialPosts.workspaceId, input.workspaceId)).orderBy(desc(socialPosts.createdAt)).limit(250),
      db.select().from(socialInboxItems).where(eq(socialInboxItems.workspaceId, input.workspaceId)).orderBy(desc(socialInboxItems.firstSeenAt)).limit(250),
      db.select({ id: connections.id, accountName: connections.accountName, externalAccountId: connections.externalAccountId, status: connections.status })
        .from(connections)
        .where(and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "meta_page")))
        .orderBy(connections.accountName),
      db.select({ id: creatives.id, title: creatives.title, status: creatives.status, rightsStatus: creatives.rightsStatus })
        .from(creatives)
        .where(and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.status, "approved"), eq(creatives.rightsStatus, "cleared")))
        .orderBy(desc(creatives.updatedAt))
        .limit(100),
    ]);
    return {
      posts,
      inbox,
      connections: pageConnections,
      creatives: approvedCreatives,
      summary: {
        scheduled: posts.filter(post => post.status === "approved" && post.scheduledFor && post.scheduledFor > new Date()).length,
        awaitingReview: posts.filter(post => post.status === "waiting_review").length,
        providerAccepted: posts.filter(post => ["accepted", "verified"].includes(post.status)).length,
        verified: posts.filter(post => post.status === "verified").length,
        comments: inbox.length,
      },
      limits: { dispatchBatch: 25, commentPageSize: 100, automaticProviderRetries: 0 },
    };
  }),

  create: authedQuery.input(workspaceInput.extend({
    connectionId: z.number().int().positive(),
    creativeId: z.number().int().positive().optional(),
    body: z.string().trim().min(2).max(10_000),
    linkUrl: z.string().trim().url().max(2048).optional(),
    scheduledFor: z.string().datetime().optional(),
    idempotencyKey: z.string().trim().min(12).max(255),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const linkUrl = httpsLink(input.linkUrl);
    const contentHash = socialContentHash(input.body, linkUrl);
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
      where: and(
        eq(connections.workspaceId, input.workspaceId),
        eq(connections.id, input.connectionId),
        eq(connections.provider, "meta_page")
      ),
    });
    if (!connection || connection.status !== "connected" || connection.access !== "write" || !connection.externalAccountId) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Choose a Facebook Page whose numeric Page ID and encrypted Page token passed the connection test",
      });
    }
    if (input.creativeId) {
      const creative = await db.query.creatives.findFirst({
        where: and(eq(creatives.workspaceId, input.workspaceId), eq(creatives.id, input.creativeId)),
      });
      if (!creative || creative.status !== "approved" || creative.rightsStatus !== "cleared") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only independently approved, rights-cleared creative can be linked" });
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
      createdBy: ctx.user!.id,
      body: input.body,
      linkUrl,
      contentHash,
      idempotencyKey: input.idempotencyKey,
      scheduledFor,
      status: "waiting_review",
    }).returning();
    await recordAudit({
      workspaceId: input.workspaceId,
      actorId: ctx.user!.id,
      action: "social.post_review_requested",
      entityType: "social_post",
      entityId: post.id,
      metadata: { contentHash, scheduledFor: scheduledFor?.toISOString() ?? null, externalCallMade: false },
    });
    return { id: post.id, status: post.status, idempotent: false };
  }),

  approve: authedQuery.input(postInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const post = await requirePost(input.workspaceId, input.postId);
    if (post.createdBy === ctx.user!.id) {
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
      throw new TRPCError({ code: "CONFLICT", message: "Only an unattempted waiting-review or approved post can be cancelled" });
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
