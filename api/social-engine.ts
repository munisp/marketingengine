import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { creatives, postizChannels, socialInboxItems, socialPosts, storedFiles, workspaces } from "@db/pg-schema";
import { isPostizMediaType, POSTIZ_MAX_MEDIA_BYTES } from "@contracts/postiz";
import { recordAudit } from "./audit";
import {
  publishMetaPagePost,
  readMetaPageComments,
  verifyMetaPagePost,
} from "./providers/social";
import { requireConnection, requireTenantSecret } from "./providers/tenant";
import { schedulePostizPost, uploadPostizMedia, type PostizMedia } from "./providers/postiz";
import { reconcilePostizPost } from "./postiz-engine";
import { storage } from "./lib/storage";
import { getDb } from "./queries/connection";

async function requireActiveSocialWorkspace(workspaceId: number) {
  const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace || workspace.lifecycleStatus !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace lifecycle state blocks social provider calls" });
  }
}

export function socialContentHash(
  body: string,
  linkUrl?: string | null,
  providerDetails?: { postizChannelId?: number | null; creativeId?: number | null; settings?: Record<string, unknown> },
) {
  return createHash("sha256")
    .update(JSON.stringify({
      body: body.trim(),
      linkUrl: linkUrl || null,
      postizChannelId: providerDetails?.postizChannelId ?? null,
      creativeId: providerDetails?.creativeId ?? null,
      settings: providerDetails?.settings ?? null,
    }))
    .digest("hex");
}

async function approvedPostizMedia(workspaceId: number, creativeId: number | null): Promise<{
  creative: typeof creatives.$inferSelect | null;
  file: typeof storedFiles.$inferSelect | null;
}> {
  if (!creativeId) return { creative: null, file: null };
  const creative = await getDb().query.creatives.findFirst({ where: and(eq(creatives.workspaceId, workspaceId), eq(creatives.id, creativeId)) });
  if (!creative || creative.status !== "approved" || creative.rightsStatus !== "cleared" || !creative.storageKey) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Postiz media requires an independently approved, rights-cleared creative with a workspace-owned object" });
  }
  const file = await getDb().query.storedFiles.findFirst({ where: and(eq(storedFiles.workspaceId, workspaceId), eq(storedFiles.key, creative.storageKey)) });
  if (!file || file.creativeId !== creative.id || file.size <= 0 || file.size > POSTIZ_MAX_MEDIA_BYTES || !isPostizMediaType(file.contentType)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The approved media must be a workspace-owned JPEG, PNG, GIF, WebP, AVIF, BMP, TIFF, or MP4 object no larger than 25 MiB" });
  }
  return { creative, file };
}

async function requireSocialPost(workspaceId: number, postId: number) {
  const post = await getDb().query.socialPosts.findFirst({
    where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)),
  });
  if (!post) throw new TRPCError({ code: "NOT_FOUND", message: "Social post not found in this workspace" });
  return post;
}

export async function verifySocialPost(workspaceId: number, postId: number, actorId: number | null) {
  await requireActiveSocialWorkspace(workspaceId);
  const post = await requireSocialPost(workspaceId, postId);
  if (post.postizChannelId) return reconcilePostizPost(workspaceId, postId, actorId);
  if (!post.externalPostId || !["accepted", "verified"].includes(post.status)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "A provider-accepted external post ID is required before read-back verification",
    });
  }
  const { connection, secret } = await requireTenantSecret(workspaceId, post.connectionId);
  const verification = await verifyMetaPagePost({
    connection,
    secret,
    externalPostId: post.externalPostId,
    expectedBody: post.body,
  });
  await getDb().update(socialPosts).set({
    status: "verified",
    providerEvidence: { ...(post.providerEvidence ?? {}), verification: { ...verification, externalCallMade: true } },
    verifiedAt: new Date(),
    updatedAt: new Date(),
    error: null,
  }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
  await recordAudit({
    workspaceId,
    actorId,
    action: "social.post_verified",
    entityType: "social_post",
    entityId: post.id,
    metadata: { externalPostId: post.externalPostId, deliveryOrRevenueClaimed: false },
  });
  return {
    status: "verified" as const,
    message: "Meta read-back matched the external post ID. This is not engagement, lead, or revenue evidence.",
  };
}

export async function dispatchSocialPost(workspaceId: number, postId: number, actorId: number | null) {
  await requireActiveSocialWorkspace(workspaceId);
  const existing = await requireSocialPost(workspaceId, postId);
  if (["accepted", "verified", "scheduled", "published"].includes(existing.status)) {
    return {
      id: existing.id,
      status: existing.status,
      externalPostId: existing.externalPostId,
      idempotent: true,
      message: "This post already has a provider submission; no new publish or schedule request was made.",
    };
  }
  if (existing.status !== "approved" || !existing.approvedBy || (existing.approvedBy === existing.createdBy && !existing.selfApproved)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Only an independently approved, unpublished post can be dispatched once",
    });
  }
  const selectedConnection = await requireConnection(workspaceId, existing.connectionId);
  const isPostiz = selectedConnection.provider === "postiz";
  if (!isPostiz && existing.scheduledFor && existing.scheduledFor > new Date()) {
    return {
      id: existing.id,
      status: existing.status,
      externalPostId: null,
      idempotent: true,
      message: "The post is scheduled for a future time; no provider request was made.",
    };
  }
  if (isPostiz && (!existing.scheduledFor || existing.scheduledFor <= new Date() || !existing.postizChannelId || !existing.providerSettings)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Postiz requires a discovered channel, provider settings, and a future UTC schedule before its single submission" });
  }
  const claimed = await getDb().update(socialPosts).set({
    status: "publishing",
    attemptCount: 1,
    lastAttemptAt: new Date(),
    externalCallMade: false,
    error: null,
    updatedAt: new Date(),
  }).where(and(
    eq(socialPosts.workspaceId, workspaceId),
    eq(socialPosts.id, postId),
    eq(socialPosts.status, "approved"),
    eq(socialPosts.attemptCount, 0),
  )).returning();
  if (!claimed.length) {
    throw new TRPCError({ code: "CONFLICT", message: "This social post was already claimed or changed" });
  }
  let externalCallMade = false;
  try {
    const { connection, secret } = await requireTenantSecret(workspaceId, existing.connectionId);
    if (isPostiz) {
      const channel = await getDb().query.postizChannels.findFirst({ where: and(
        eq(postizChannels.workspaceId, workspaceId),
        eq(postizChannels.id, existing.postizChannelId!),
        eq(postizChannels.connectionId, connection.id),
      ) });
      if (!channel || channel.disabled) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The discovered Postiz channel is missing or disabled. Synchronize channels before a new deliberate draft." });
      }
      const { file } = await approvedPostizMedia(workspaceId, existing.creativeId);
      const media: PostizMedia[] = [];
      if (file) {
        const bytes = await storage.readFile({ fileKey: file.key });
        if (bytes.byteLength !== file.size || bytes.byteLength > POSTIZ_MAX_MEDIA_BYTES) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Stored media size changed or exceeds the Postiz upload limit" });
        }
        media.push(await uploadPostizMedia({
          connection,
          secret,
          bytes,
          fileName: file.fileName,
          contentType: file.contentType,
          onExternalCall: () => { externalCallMade = true; },
        }));
      }
      const scheduled = await schedulePostizPost({
        connection,
        secret,
        integrationId: channel.externalIntegrationId,
        identifier: channel.identifier,
        body: existing.body,
        scheduledFor: existing.scheduledFor!,
        settings: existing.providerSettings!,
        media,
        onExternalCall: () => { externalCallMade = true; },
      });
      if (scheduled.responseState?.toUpperCase() === "DRAFT") {
        const reason = "Postiz returned unexpected DRAFT state after the schedule submission";
        await getDb().update(socialPosts).set({
          status: "failed",
          externalPostId: scheduled.externalPostId,
          externalCallMade: true,
          providerEvidence: { scheduleResponse: scheduled.evidence },
          publishedAt: null,
          verifiedAt: null,
          error: reason,
          updatedAt: new Date(),
        }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
        await recordAudit({
          workspaceId,
          actorId,
          action: "social.post_failed",
          entityType: "social_post",
          entityId: postId,
          metadata: { provider: "postiz", externalPostId: scheduled.externalPostId, responseState: "DRAFT", externalCallMade: true, published: false, automaticRetry: false },
        });
        return {
          id: postId,
          status: "failed" as const,
          externalPostId: scheduled.externalPostId,
          idempotent: false,
          message: `${reason}. No publication was inferred and no automatic retry or second submission was made.`,
        };
      }
      await getDb().update(socialPosts).set({
        status: "scheduled",
        externalPostId: scheduled.externalPostId,
        externalCallMade: true,
        providerEvidence: { acceptance: scheduled.evidence },
        publishedAt: null,
        verifiedAt: null,
        error: null,
        updatedAt: new Date(),
      }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
      await recordAudit({
        workspaceId,
        actorId,
        action: "social.post_scheduled_provider_accepted",
        entityType: "social_post",
        entityId: postId,
        metadata: { provider: "postiz", externalPostId: scheduled.externalPostId, externalCallMade: true, published: false, automaticRetry: false },
      });
      return {
        id: postId,
        status: "scheduled" as const,
        externalPostId: scheduled.externalPostId,
        idempotent: false,
        message: "Postiz accepted one scheduled submission. This is not publication evidence; reconcile the provider state after the scheduled time. No automatic retry was made.",
      };
    }
    const accepted = await publishMetaPagePost({
      connection,
      secret,
      body: existing.body,
      linkUrl: existing.linkUrl,
      onExternalCall: () => { externalCallMade = true; },
    });
    await getDb().update(socialPosts).set({
      status: "accepted",
      externalPostId: accepted.externalPostId,
      externalCallMade: true,
      providerEvidence: { acceptance: accepted.acceptance },
      publishedAt: new Date(),
      updatedAt: new Date(),
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
    await recordAudit({
      workspaceId,
      actorId,
      action: "social.post_provider_accepted",
      entityType: "social_post",
      entityId: postId,
      metadata: { externalPostId: accepted.externalPostId, externalCallMade: true, activeDelivery: false },
    });
    try {
      const verified = await verifySocialPost(workspaceId, postId, actorId);
      return { id: postId, externalPostId: accepted.externalPostId, idempotent: false, ...verified };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Provider read-back failed";
      await getDb().update(socialPosts).set({
        providerEvidence: { acceptance: accepted.acceptance, verificationError: reason },
        updatedAt: new Date(),
      }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
      return {
        id: postId,
        status: "accepted" as const,
        externalPostId: accepted.externalPostId,
        idempotent: false,
        message: `Meta accepted the post as ${accepted.externalPostId}, but separate read-back did not complete: ${reason}`,
      };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Social publishing failed";
    const status = externalCallMade ? "failed" : "blocked";
    await getDb().update(socialPosts).set({
      status,
      externalCallMade,
      error: reason,
      updatedAt: new Date(),
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
    await recordAudit({
      workspaceId,
      actorId,
      action: `social.post_${status}`,
      entityType: "social_post",
      entityId: postId,
      metadata: { externalCallMade, automaticRetry: false },
    });
    return {
      id: postId,
      status,
      externalPostId: null,
      idempotent: false,
      message: `${reason} No automatic retry was made; review and create a new deliberate post request.`,
    };
  }
}

export async function synchronizeSocialInbox(workspaceId: number, postId: number, actorId: number | null) {
  await requireActiveSocialWorkspace(workspaceId);
  const post = await requireSocialPost(workspaceId, postId);
  if (!post.externalPostId || !["accepted", "verified"].includes(post.status)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Synchronize comments only for a provider-accepted post with an external ID",
    });
  }
  const { connection, secret } = await requireTenantSecret(workspaceId, post.connectionId);
  let externalCallMade = false;
  const result = await readMetaPageComments({
    connection,
    secret,
    externalPostId: post.externalPostId,
    onExternalCall: () => { externalCallMade = true; },
  });
  let written = 0;
  const now = new Date();
  for (const comment of result.comments) {
    if (!comment.id || !comment.message?.trim()) continue;
    const normalized = {
      id: comment.id,
      message: comment.message.trim(),
      createdTime: comment.created_time ?? null,
      authorName: comment.from?.name?.trim().slice(0, 240) || null,
    };
    const payloadHash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
    const changed = await getDb().insert(socialInboxItems).values({
      workspaceId,
      socialPostId: post.id,
      connectionId: post.connectionId,
      externalCommentId: normalized.id,
      authorName: normalized.authorName,
      message: normalized.message,
      payloadHash,
      providerCreatedAt: normalized.createdTime ? new Date(normalized.createdTime) : null,
      lastSyncedAt: now,
    }).onConflictDoUpdate({
      target: [socialInboxItems.workspaceId, socialInboxItems.connectionId, socialInboxItems.externalCommentId],
      set: {
        message: normalized.message,
        authorName: normalized.authorName,
        providerCreatedAt: normalized.createdTime ? new Date(normalized.createdTime) : null,
        payloadHash,
        lastSyncedAt: now,
      },
    }).returning({ id: socialInboxItems.id });
    written += changed.length;
  }
  await getDb().update(socialPosts).set({
    lastInboxSyncAt: now,
    inboxSyncEvidence: {
      provider: "meta_page",
      externalPostId: post.externalPostId,
      externalCallMade,
      returned: result.comments.length,
      upserted: written,
      truncated: result.truncated,
      observedAt: now.toISOString(),
      marketingPermissionInferred: false,
      leadsOrRevenueCreated: false,
    },
    updatedAt: now,
  }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
  await recordAudit({
    workspaceId,
    actorId,
    action: "social.inbox_synchronized",
    entityType: "social_post",
    entityId: post.id,
    metadata: { externalCallMade, returned: result.comments.length, upserted: written, truncated: result.truncated },
  });
  return {
    status: "completed" as const,
    returned: result.comments.length,
    upserted: written,
    truncated: result.truncated,
    message: "Provider comments were synchronized. They do not create marketing consent, leads, sales, or revenue.",
  };
}
