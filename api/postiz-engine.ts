import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  connections,
  postizChannels,
  postizWebhookEvents,
  postizWebhookTokens,
  socialMetricObservations,
  socialPosts,
  workspaces,
  type PostizChannel,
  type SocialPost,
} from "@db/pg-schema";
import { recordAudit } from "./audit";
import {
  createPostizConnectLink,
  enabledPostizConnectProviders,
  type PostizConnectProvider,
  listPostizIntegrations,
  listPostizPosts,
  readPostizAnalytics,
  readPostizSettings,
  type PostizAnalyticsSeries,
} from "./providers/postiz";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

const sha256 = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

async function requireActiveWorkspace(workspaceId: number) {
  const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace || workspace.lifecycleStatus !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace lifecycle state blocks Postiz administration and provider calls" });
  }
}

async function requirePostizConnection(workspaceId: number, connectionId: number) {
  const result = await requireTenantSecret(workspaceId, connectionId);
  if (result.connection.provider !== "postiz" || result.connection.status !== "connected" || result.connection.access !== "write") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Choose a Postiz connection that passed its provider test and has governed write access" });
  }
  return result;
}

async function requireChannel(workspaceId: number, channelId: number) {
  const channel = await getDb().query.postizChannels.findFirst({
    where: and(eq(postizChannels.workspaceId, workspaceId), eq(postizChannels.id, channelId)),
  });
  if (!channel) throw new TRPCError({ code: "NOT_FOUND", message: "Postiz channel not found in this workspace" });
  return channel;
}

// A one-time sign-in link that connects the client's own social account to this workspace's Postiz
// organization. The link is created with the workspace's own Postiz key, so the account can only land there.
export async function startPostizChannelConnect(workspaceId: number, connectionId: number, provider: PostizConnectProvider, actorId: number) {
  await requireActiveWorkspace(workspaceId);
  if (!enabledPostizConnectProviders().some(item => item.id === provider)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This platform is not switched on for connecting yet. Ask the 54link team to configure it." });
  }
  const { connection, secret } = await requirePostizConnection(workspaceId, connectionId);
  let externalCallMade = false;
  const url = await createPostizConnectLink({ connection, secret, provider, onExternalCall: () => { externalCallMade = true; } });
  await recordAudit({
    workspaceId,
    actorId,
    action: "postiz.channel_connect_started",
    entityType: "connection",
    entityId: connectionId,
    metadata: { provider, externalCallMade, linkHost: new URL(url).host, linkStored: false },
  });
  return { url, expiresInSeconds: 3600 };
}

export async function synchronizePostizChannels(workspaceId: number, connectionId: number, actorId: number) {
  await requireActiveWorkspace(workspaceId);
  const { connection, secret } = await requirePostizConnection(workspaceId, connectionId);
  let externalCallMade = false;
  const onExternalCall = () => { externalCallMade = true; };
  const integrations = await listPostizIntegrations({ connection, secret, onExternalCall });
  const now = new Date();
  let settingsRead = 0;
  for (const integration of integrations.slice(0, 50)) {
    const discovery = await readPostizSettings({ connection, secret, integrationId: integration.id, onExternalCall });
    settingsRead += 1;
    const normalized = { integration, discovery };
    await getDb().insert(postizChannels).values({
      workspaceId,
      connectionId,
      externalIntegrationId: integration.id,
      identifier: integration.identifier,
      displayName: integration.name,
      profile: integration.profile,
      disabled: integration.disabled,
      settings: discovery.settings,
      rules: discovery.rules,
      maxLength: discovery.maxLength,
      payloadHash: sha256(normalized),
      lastSyncedAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [postizChannels.workspaceId, postizChannels.connectionId, postizChannels.externalIntegrationId],
      set: {
        identifier: integration.identifier,
        displayName: integration.name,
        profile: integration.profile,
        disabled: integration.disabled,
        settings: discovery.settings,
        rules: discovery.rules,
        maxLength: discovery.maxLength,
        payloadHash: sha256(normalized),
        lastSyncedAt: now,
        updatedAt: now,
      },
    });
  }
  const existing = await getDb().select().from(postizChannels).where(and(
    eq(postizChannels.workspaceId, workspaceId),
    eq(postizChannels.connectionId, connectionId),
  ));
  const returned = new Set(integrations.map(item => item.id));
  for (const channel of existing.filter(item => !returned.has(item.externalIntegrationId) && !item.disabled)) {
    await getDb().update(postizChannels).set({ disabled: true, updatedAt: now }).where(and(
      eq(postizChannels.workspaceId, workspaceId), eq(postizChannels.id, channel.id),
    ));
  }
  await getDb().update(connections).set({ lastSyncAt: now }).where(and(
    eq(connections.workspaceId, workspaceId), eq(connections.id, connectionId),
  ));
  await recordAudit({
    workspaceId,
    actorId,
    action: "postiz.channels_synchronized",
    entityType: "connection",
    entityId: connectionId,
    metadata: { externalCallMade, integrations: integrations.length, settingsRead, cappedAt: 50, providerAcceptance: "observed_for_this_sync_only" },
  });
  return {
    status: "completed" as const,
    externalCallMade,
    integrations: integrations.length,
    settingsRead,
    message: "Postiz channels and provider schemas were discovered. Channel availability and analytics support still vary by connected account.",
  };
}

export async function createPostizWebhookToken(workspaceId: number, connectionId: number, actorId: number) {
  await requireActiveWorkspace(workspaceId);
  await requirePostizConnection(workspaceId, connectionId);
  const token = randomBytes(48).toString("base64url");
  const tokenHash = sha256(token);
  const now = new Date();
  await getDb().update(postizWebhookTokens).set({ revokedAt: now }).where(and(
    eq(postizWebhookTokens.workspaceId, workspaceId),
    eq(postizWebhookTokens.connectionId, connectionId),
    isNull(postizWebhookTokens.revokedAt),
  ));
  const [saved] = await getDb().insert(postizWebhookTokens).values({
    workspaceId,
    connectionId,
    tokenHash,
    tokenPrefix: token.slice(0, 12),
    createdBy: actorId,
  }).returning({ id: postizWebhookTokens.id });
  await recordAudit({
    workspaceId,
    actorId,
    action: "postiz.webhook_token_created",
    entityType: "connection",
    entityId: connectionId,
    metadata: { tokenId: saved.id, tokenStoredAs: "sha256", previousActiveTokensRevoked: true, plaintextReturnedOnce: true },
  });
  return {
    id: saved.id,
    callbackPath: `/api/social/postiz/webhooks/${token}`,
    message: "Copy this callback URL now. Only its hash is stored; creating a new token revoked earlier tokens for this connection.",
  };
}

export async function revokePostizWebhookToken(workspaceId: number, tokenId: number, actorId: number) {
  await requireActiveWorkspace(workspaceId);
  const updated = await getDb().update(postizWebhookTokens).set({ revokedAt: new Date() }).where(and(
    eq(postizWebhookTokens.workspaceId, workspaceId),
    eq(postizWebhookTokens.id, tokenId),
    isNull(postizWebhookTokens.revokedAt),
  )).returning({ id: postizWebhookTokens.id, connectionId: postizWebhookTokens.connectionId });
  if (!updated.length) throw new TRPCError({ code: "NOT_FOUND", message: "Active Postiz webhook token not found" });
  await recordAudit({
    workspaceId,
    actorId,
    action: "postiz.webhook_token_revoked",
    entityType: "postiz_webhook_token",
    entityId: tokenId,
    metadata: { connectionId: updated[0].connectionId, externalCallMade: false },
  });
  return { status: "revoked" as const, message: "The webhook token was revoked. Existing receipts remain tenant-scoped evidence; no provider post was changed." };
}

async function requireLocalPost(workspaceId: number, postId: number) {
  const post = await getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)) });
  if (!post) throw new TRPCError({ code: "NOT_FOUND", message: "Social post not found" });
  return post;
}

function httpsPublicationUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.toString().slice(0, 2048) : null;
  } catch {
    return null;
  }
}

export async function reconcilePostizPost(workspaceId: number, postId: number, actorId: number | null) {
  await requireActiveWorkspace(workspaceId);
  const post = await requireLocalPost(workspaceId, postId);
  if (!post.postizChannelId || !post.externalPostId || !["scheduled", "published", "failed"].includes(post.status)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A Postiz-scheduled external post ID is required before reconciliation" });
  }
  const channel = await requireChannel(workspaceId, post.postizChannelId);
  const { connection, secret } = await requirePostizConnection(workspaceId, post.connectionId);
  const scheduled = post.scheduledFor ?? post.createdAt;
  const start = new Date(scheduled.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const end = new Date(Math.max(Date.now(), scheduled.getTime()) + 2 * 86_400_000).toISOString().slice(0, 10);
  const providerPosts = await listPostizPosts({ connection, secret, startDate: start, endDate: end });
  const providerPost = providerPosts.find(item => item.id === post.externalPostId && (!item.integrationId || item.integrationId === channel.externalIntegrationId));
  const now = new Date();
  if (!providerPost) {
    await getDb().update(socialPosts).set({
      providerEvidence: { ...(post.providerEvidence ?? {}), lastReconciliation: { externalCallMade: true, matched: false, observedAt: now.toISOString(), authoritativePublication: false } },
      lastReconciledAt: now,
      updatedAt: now,
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
    return { status: post.status, matched: false, published: false, message: "Postiz did not return this post in the bounded read window. No publication evidence was inferred and no new submission was made." };
  }
  const state = providerPost.state.toUpperCase();
  const publishTime = providerPost.publishDate ? new Date(providerPost.publishDate) : null;
  if (state === "PUBLISHED" && publishTime && !Number.isNaN(publishTime.getTime())) {
    await getDb().update(socialPosts).set({
      status: "published",
      publishedAt: publishTime,
      verifiedAt: now,
      lastReconciledAt: now,
      publicationUrl: httpsPublicationUrl(providerPost.releaseURL),
      providerEvidence: { ...(post.providerEvidence ?? {}), reconciliation: { provider: "postiz", externalPostId: providerPost.id, integrationId: providerPost.integrationId, state, publishDate: providerPost.publishDate, releaseURL: httpsPublicationUrl(providerPost.releaseURL), externalCallMade: true, observedAt: now.toISOString() } },
      error: null,
      updatedAt: now,
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
    await recordAudit({ workspaceId, actorId, action: "social.post_published_reconciled", entityType: "social_post", entityId: post.id, metadata: { externalPostId: post.externalPostId, externalCallMade: true, engagementOrRevenueClaimed: false } });
    return { status: "published" as const, matched: true, published: true, message: "Postiz API reconciliation confirmed the provider publication state and date. Engagement and revenue remain separate evidence." };
  }
  if (post.status === "published") {
    await getDb().update(socialPosts).set({
      lastReconciledAt: now,
      providerEvidence: { ...(post.providerEvidence ?? {}), lastReconciliation: { provider: "postiz", state, publishDate: providerPost.publishDate, error: providerPost.error, externalCallMade: true, observedAt: now.toISOString(), published: false, preservedPublication: true } },
      updatedAt: now,
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
    return { status: "published" as const, matched: true, published: false, message: `Postiz returned ${state} after publication had already been verified. The existing publication evidence and timestamps were preserved; review the inconsistent provider state without a new submission.` };
  }
  if (["ERROR", "FAILED", "DRAFT"].includes(state)) {
    const reason = providerPost.error ?? `Postiz returned unexpected ${state} state`;
    await getDb().update(socialPosts).set({
      status: "failed",
      lastReconciledAt: now,
      providerEvidence: { ...(post.providerEvidence ?? {}), reconciliation: { provider: "postiz", state, error: reason, externalCallMade: true, observedAt: now.toISOString() } },
      error: reason,
      updatedAt: now,
    }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
    return { status: "failed" as const, matched: true, published: false, message: `${reason} No automatic retry or second submission was made.` };
  }
  await getDb().update(socialPosts).set({
    status: "scheduled",
    lastReconciledAt: now,
    publicationUrl: httpsPublicationUrl(providerPost.releaseURL),
    providerEvidence: { ...(post.providerEvidence ?? {}), lastReconciliation: { provider: "postiz", state, publishDate: providerPost.publishDate, externalCallMade: true, observedAt: now.toISOString(), published: false } },
    updatedAt: now,
  }).where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, post.id)));
  return { status: "scheduled" as const, matched: true, published: false, message: `Postiz returned ${state}; the local post remains scheduled, not published.` };
}

export function postizWebhookExternalPostId(payload: Record<string, unknown>): string | null {
  const candidates = [payload.postId, payload.id, payload.post, payload.data];
  for (const candidate of candidates) {
    if (typeof candidate === "string" || typeof candidate === "number") return String(candidate).slice(0, 255);
    if (typeof candidate === "object" && candidate !== null) {
      const record = candidate as Record<string, unknown>;
      const value = record.postId ?? record.id;
      if (typeof value === "string" || typeof value === "number") return String(value).slice(0, 255);
    }
  }
  return null;
}

export async function reconcilePostizWebhookEvent(workspaceId: number, eventId: number, actorId: number | null) {
  const event = await getDb().query.postizWebhookEvents.findFirst({ where: and(eq(postizWebhookEvents.workspaceId, workspaceId), eq(postizWebhookEvents.id, eventId)) });
  if (!event) throw new TRPCError({ code: "NOT_FOUND", message: "Postiz webhook receipt not found" });
  const externalPostId = event.externalPostId ?? postizWebhookExternalPostId(event.payload);
  const finish = async (status: "reconciled" | "ignored" | "failed", error?: string) => {
    await getDb().update(postizWebhookEvents).set({ status, error: error?.slice(0, 1000) ?? null, processedAt: new Date() }).where(and(eq(postizWebhookEvents.workspaceId, workspaceId), eq(postizWebhookEvents.id, event.id)));
  };
  if (!externalPostId) {
    await finish("ignored", "Receipt contained no mappable external post ID");
    return { status: "ignored" as const, message: "Receipt persisted without publication evidence because it had no mappable post ID." };
  }
  const post = await getDb().query.socialPosts.findFirst({ where: and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.connectionId, event.connectionId), eq(socialPosts.externalPostId, externalPostId)) });
  if (!post) {
    await finish("ignored", "No local post matched this connection and external post ID");
    return { status: "ignored" as const, message: "Receipt persisted but did not match a local Postiz post. No publication evidence was created." };
  }
  try {
    const result = await reconcilePostizPost(workspaceId, post.id, actorId);
    const receiptStatus = result.status === "failed" ? "failed" : result.published ? "reconciled" : "ignored";
    await finish(receiptStatus, result.published ? undefined : result.message);
    return { ...result, eventId: event.id };
  } catch (error) {
    await finish("failed", error instanceof Error ? error.message : "Postiz reconciliation failed");
    throw error;
  }
}

async function storeAnalytics(input: {
  workspaceId: number;
  connectionId: number;
  channel: PostizChannel;
  post?: SocialPost;
  scope: "channel" | "post";
  externalId: string;
  days: 7 | 30 | 90;
  series: PostizAnalyticsSeries[];
}) {
  const now = new Date();
  let observations = 0;
  for (const series of input.series) {
    for (const point of series.points) {
      const normalized = { provider: "postiz", scope: input.scope, externalId: input.externalId, label: series.label, aggregation: series.aggregation, ratio: series.ratio, notDaily: series.notDaily, ...point };
      await getDb().insert(socialMetricObservations).values({
        workspaceId: input.workspaceId,
        connectionId: input.connectionId,
        channelId: input.channel.id,
        socialPostId: input.post?.id ?? null,
        scopeType: input.scope,
        scopeId: input.externalId,
        metricDate: point.date,
        metricKey: series.label,
        metricValue: String(point.value),
        aggregation: series.aggregation,
        ratio: series.ratio,
        notDaily: series.notDaily,
        payloadHash: sha256(normalized),
        observedAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: [socialMetricObservations.workspaceId, socialMetricObservations.connectionId, socialMetricObservations.scopeType, socialMetricObservations.scopeId, socialMetricObservations.metricDate, socialMetricObservations.metricKey],
        set: { metricValue: String(point.value), aggregation: series.aggregation, ratio: series.ratio, notDaily: series.notDaily, payloadHash: sha256(normalized), observedAt: now, updatedAt: now },
      });
      observations += 1;
    }
  }
  return { observations, observedAt: now };
}

export async function synchronizePostizAnalytics(input: {
  workspaceId: number;
  channelId: number;
  postId?: number;
  days: 7 | 30 | 90;
  actorId: number;
}) {
  await requireActiveWorkspace(input.workspaceId);
  const channel = await requireChannel(input.workspaceId, input.channelId);
  const { connection, secret } = await requirePostizConnection(input.workspaceId, channel.connectionId);
  let post: SocialPost | undefined;
  let externalId = channel.externalIntegrationId;
  let scope: "channel" | "post" = "channel";
  if (input.postId) {
    post = await requireLocalPost(input.workspaceId, input.postId);
    if (post.postizChannelId !== channel.id || post.status !== "published" || !post.externalPostId) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Post analytics require an API-reconciled published post on the selected channel" });
    }
    externalId = post.externalPostId;
    scope = "post";
  }
  const series = await readPostizAnalytics({ connection, secret, scope, externalId, days: input.days });
  const stored = await storeAnalytics({ workspaceId: input.workspaceId, connectionId: channel.connectionId, channel, post, scope, externalId, days: input.days, series });
  await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "postiz.analytics_synchronized", entityType: scope === "post" ? "social_post" : "postiz_channel", entityId: post?.id ?? channel.id, metadata: { externalCallMade: true, days: input.days, series: series.length, observations: stored.observations, revenueFactsCreated: false } });
  return { status: "completed" as const, series: series.length, observations: stored.observations, observedAt: stored.observedAt, message: "Dated Postiz-labelled observations were staged separately. They are not spend, conversions, customers, revenue, or incrementality evidence." };
}

export async function listPostizWebhookReceipts(workspaceId: number, connectionId?: number) {
  return getDb().select({
    id: postizWebhookEvents.id,
    connectionId: postizWebhookEvents.connectionId,
    externalPostId: postizWebhookEvents.externalPostId,
    payloadHash: postizWebhookEvents.payloadHash,
    status: postizWebhookEvents.status,
    error: postizWebhookEvents.error,
    receivedAt: postizWebhookEvents.receivedAt,
    processedAt: postizWebhookEvents.processedAt,
  }).from(postizWebhookEvents).where(and(
    eq(postizWebhookEvents.workspaceId, workspaceId),
    ...(connectionId ? [eq(postizWebhookEvents.connectionId, connectionId)] : []),
  )).orderBy(desc(postizWebhookEvents.receivedAt), desc(postizWebhookEvents.id)).limit(100);
}
