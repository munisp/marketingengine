import { and, desc, eq, gte, lt, or } from "drizzle-orm";
import { z } from "zod";
import {
  apiTokens,
  connections,
  intelligenceObservations,
  postizChannels,
  socialMetricObservations,
  socialPosts,
  syncRuns,
  workspaceMemories,
} from "@db/pg-schema";
import {
  connectorCapabilities,
  warehouseSchema,
} from "@contracts/catalog";
import { PUBLIC_API_VERSION, type PublicApiSection } from "@contracts/runtime-catalog";
import { getAnalytics } from "./analytics";
import { getDb, withTenantTransaction } from "./queries/connection";

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");

export async function readPublicV1(input: {
  workspaceId: number;
  section: PublicApiSection;
  kind?: "competitor_ad" | "ai_visibility" | "competitive_seo";
  start?: string;
  end?: string;
  limit?: number;
  userId?: number;
}) {
  const db = getDb();
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
  if (input.section === "capabilities") {
    return { connectors: connectorCapabilities, warehouse: warehouseSchema, arbitrarySql: false, externalAcceptance: "not_inferred_from_api_reads" };
  }
  if (input.section === "connections") {
    return db.select({
      id: connections.id,
      provider: connections.provider,
      accountName: connections.accountName,
      externalAccountId: connections.externalAccountId,
      status: connections.status,
      access: connections.access,
      lastSyncAt: connections.lastSyncAt,
    }).from(connections).where(eq(connections.workspaceId, input.workspaceId)).orderBy(connections.provider, connections.id).limit(limit);
  }
  if (input.section === "syncs") {
    return db.select().from(syncRuns).where(eq(syncRuns.workspaceId, input.workspaceId)).orderBy(desc(syncRuns.startedAt), desc(syncRuns.id)).limit(limit);
  }
  if (input.section === "observations") {
    const conditions = [eq(intelligenceObservations.workspaceId, input.workspaceId)];
    if (input.kind) conditions.push(eq(intelligenceObservations.kind, input.kind));
    const start = input.start ? calendarDate.parse(input.start) : undefined;
    const end = input.end ? calendarDate.parse(input.end) : undefined;
    if (start && end && start > end) throw new Error("start must not be after end");
    if (start) conditions.push(gte(intelligenceObservations.observedAt, new Date(`${start}T00:00:00.000Z`)));
    if (end) conditions.push(lt(intelligenceObservations.observedAt, new Date(Date.parse(`${end}T00:00:00.000Z`) + 86_400_000)));
    return db.select().from(intelligenceObservations).where(and(...conditions)).orderBy(desc(intelligenceObservations.observedAt), desc(intelligenceObservations.id)).limit(limit);
  }
  if (input.section === "postiz_channels") {
    return db.select({
      id: postizChannels.id,
      connectionId: postizChannels.connectionId,
      externalIntegrationId: postizChannels.externalIntegrationId,
      identifier: postizChannels.identifier,
      displayName: postizChannels.displayName,
      profile: postizChannels.profile,
      disabled: postizChannels.disabled,
      rules: postizChannels.rules,
      maxLength: postizChannels.maxLength,
      lastSyncedAt: postizChannels.lastSyncedAt,
      createdAt: postizChannels.createdAt,
      updatedAt: postizChannels.updatedAt,
    }).from(postizChannels).where(eq(postizChannels.workspaceId, input.workspaceId)).orderBy(postizChannels.displayName, postizChannels.id).limit(limit);
  }
  if (input.section === "social_posts") {
    return db.select({
      id: socialPosts.id,
      connectionId: socialPosts.connectionId,
      postizChannelId: socialPosts.postizChannelId,
      creativeId: socialPosts.creativeId,
      body: socialPosts.body,
      linkUrl: socialPosts.linkUrl,
      status: socialPosts.status,
      scheduledFor: socialPosts.scheduledFor,
      externalPostId: socialPosts.externalPostId,
      externalCallMade: socialPosts.externalCallMade,
      attemptCount: socialPosts.attemptCount,
      publicationUrl: socialPosts.publicationUrl,
      publishedAt: socialPosts.publishedAt,
      verifiedAt: socialPosts.verifiedAt,
      lastReconciledAt: socialPosts.lastReconciledAt,
      error: socialPosts.error,
      createdAt: socialPosts.createdAt,
    }).from(socialPosts).where(eq(socialPosts.workspaceId, input.workspaceId)).orderBy(desc(socialPosts.createdAt), desc(socialPosts.id)).limit(limit);
  }
  if (input.section === "social_metrics") {
    return db.select().from(socialMetricObservations).where(eq(socialMetricObservations.workspaceId, input.workspaceId)).orderBy(desc(socialMetricObservations.metricDate), desc(socialMetricObservations.id)).limit(limit);
  }
  if (input.section === "memory") {
    const visibility = input.userId
      ? or(eq(workspaceMemories.visibility, "workspace"), and(eq(workspaceMemories.visibility, "private"), eq(workspaceMemories.createdBy, input.userId)))
      : eq(workspaceMemories.visibility, "workspace");
    return db.select().from(workspaceMemories).where(and(eq(workspaceMemories.workspaceId, input.workspaceId), visibility)).orderBy(desc(workspaceMemories.updatedAt), desc(workspaceMemories.id)).limit(limit);
  }
  const end = calendarDate.parse(input.end ?? new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  const start = calendarDate.parse(input.start ?? new Date(Date.parse(`${end}T00:00:00.000Z`) - 29 * 86_400_000).toISOString().slice(0, 10));
  if (start > end) throw new Error("start must not be after end");
  return getAnalytics({ workspaceId: input.workspaceId, start, end });
}

export async function withPublicApiTransaction<T>(input: {
  workspaceId: number;
  userId: number;
  tokenId: number;
  section: PublicApiSection;
  kind?: "competitor_ad" | "ai_visibility" | "competitive_seo";
  start?: string;
  end?: string;
  limit?: number;
}, read: (data: unknown) => T): Promise<T> {
  return withTenantTransaction({ workspaceId: input.workspaceId, userId: input.userId }, async () => {
    const data = await readPublicV1(input);
    await getDb().update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, input.tokenId));
    return read({
      apiVersion: PUBLIC_API_VERSION,
      workspaceId: input.workspaceId,
      section: input.section,
      kind: input.kind,
      start: input.start,
      end: input.end,
      limit: input.limit,
      data,
    });
  });
}

export async function answerWorkspaceQuestion(workspaceId: number, question: string, userId?: number) {
  const normalized = question.trim();
  const memoryMatch = /^(?:remember|recall|memory)\s+([a-z0-9_.:-]{1,120})$/i.exec(normalized);
  if (memoryMatch) {
    const visibility = userId
      ? or(eq(workspaceMemories.visibility, "workspace"), and(eq(workspaceMemories.visibility, "private"), eq(workspaceMemories.createdBy, userId)))
      : eq(workspaceMemories.visibility, "workspace");
    const memory = await getDb().query.workspaceMemories.findFirst({ where: and(eq(workspaceMemories.workspaceId, workspaceId), eq(workspaceMemories.memoryKey, memoryMatch[1]), visibility) });
    return {
      response: memory ? memory.content : `No workspace memory is stored for ${memoryMatch[1]}.`,
      evidence: { type: "workspace_memory", key: memoryMatch[1], found: Boolean(memory) },
    };
  }
  if (/sync|connection|fresh/i.test(normalized)) {
    const data = await readPublicV1({ workspaceId, section: "syncs", limit: 5 });
    return { response: JSON.stringify({ latestSyncEvidence: data }), evidence: { type: "sync_runs", count: Array.isArray(data) ? data.length : 0 } };
  }
  if (/advert|competitor|visibility|seo/i.test(normalized)) {
    const data = await readPublicV1({ workspaceId, section: "observations", limit: 10 });
    return { response: JSON.stringify({ datedObservations: data, note: "Observations are evidence snapshots, not live provider guarantees." }), evidence: { type: "intelligence_observations", count: Array.isArray(data) ? data.length : 0 } };
  }
  const analytics = await readPublicV1({ workspaceId, section: "analytics" });
  return { response: JSON.stringify({ analytics, note: "Read-only response. Attribution is not incrementality and imported records are not live provider acceptance." }), evidence: { type: "analytics", period: "last_30_complete_utc_days" } };
}
