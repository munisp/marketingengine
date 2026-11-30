import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { socialInboxItems, socialPosts, workspaces } from "@db/pg-schema";
import { recordAudit } from "./audit";
import {
  publishMetaPagePost,
  readMetaPageComments,
  verifyMetaPagePost,
} from "./providers/social";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

async function requireActiveSocialWorkspace(workspaceId: number) {
  const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace || workspace.lifecycleStatus !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace lifecycle state blocks social provider calls" });
  }
}

export function socialContentHash(body: string, linkUrl?: string | null) {
  return createHash("sha256")
    .update(JSON.stringify({ body: body.trim(), linkUrl: linkUrl || null }))
    .digest("hex");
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
  if (["accepted", "verified"].includes(existing.status)) {
    return {
      id: existing.id,
      status: existing.status,
      externalPostId: existing.externalPostId,
      idempotent: true,
      message: "This post was already accepted by the provider; no new publish request was made.",
    };
  }
  if (existing.status !== "approved" || !existing.approvedBy || existing.approvedBy === existing.createdBy) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Only an independently approved, unpublished post can be dispatched once",
    });
  }
  if (existing.scheduledFor && existing.scheduledFor > new Date()) {
    return {
      id: existing.id,
      status: existing.status,
      externalPostId: null,
      idempotent: true,
      message: "The post is scheduled for a future time; no provider request was made.",
    };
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
