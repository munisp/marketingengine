import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import * as pgSchema from "@db/pg-schema";
import {
  apiTokens,
  connections,
  creatives,
  decisionPolicies,
  memberships,
  messagingCampaigns,
  messagingDeliveries,
  messagingSequences,
  oauthGrants,
  scheduledJobs,
  socialPosts,
  storedFiles,
  swipeItems,
  tenantCredentials,
  videoProductionRuns,
  videoProjects,
  workspaceLifecycleRequests,
  workspaces,
} from "@db/pg-schema";
import { assertWorkspaceRead } from "./access";
import type { TrpcContext } from "./context";
import { recordAudit } from "./audit";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { StorageError, storage } from "./lib/storage";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const reason = z.string().trim().min(10).max(2000);
const retentionDays = z.number().int().min(30).max(3650);
const MAX_ROWS_PER_TABLE = 10_000;
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const sensitiveColumn = /secret|token|ciphertext|credential|signature|authorization|cookie|password|privatekey|^config$|^stateHash$/i;

async function assertLifecycleAdmin(ctx: TrpcContext, workspaceId: number) {
  const access = await assertWorkspaceRead(ctx, workspaceId);
  if (access.readOnlyDemo) throw new TRPCError({ code: "FORBIDDEN", message: "The public demo cannot be exported or offboarded" });
  if (!access.membership || !["owner", "admin"].includes(access.membership.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Owner or admin access is required for workspace lifecycle operations" });
  }
  return access;
}

async function lifecycleRequest(workspaceId: number, requestId: number) {
  const request = await getDb().query.workspaceLifecycleRequests.findFirst({ where: and(
    eq(workspaceLifecycleRequests.workspaceId, workspaceId),
    eq(workspaceLifecycleRequests.id, requestId),
  ) });
  if (!request) throw new TRPCError({ code: "NOT_FOUND", message: "Lifecycle request not found in this workspace" });
  return request;
}

function redactRow(row: Record<string, unknown>, redacted: string[]) {
  return Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
    if (sensitiveColumn.test(key)) {
      redacted.push(key);
      return [];
    }
    return [[key, value]];
  }));
}

export async function buildWorkspaceExport(workspaceId: number) {
  const db = getDb();
  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
  const tables: Record<string, unknown[]> = {};
  const redactions: Record<string, string[]> = {};
  const tableSchemas = (Object.values(pgSchema) as unknown[]).filter((value): value is PgTable => (
    is(value, PgTable) && "workspaceId" in value
  ));
  for (const table of tableSchemas) {
    const tableName = getTableName(table);
    const result = await db.execute(sql`SELECT * FROM ${sql.raw(`"${tableName}"`)} WHERE workspace_id = ${workspaceId} LIMIT ${MAX_ROWS_PER_TABLE + 1}`);
    const rows = (result as unknown as { rows: Array<Record<string, unknown>> }).rows;
    if (rows.length > MAX_ROWS_PER_TABLE) {
      throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: `Export stopped: ${tableName} exceeds ${MAX_ROWS_PER_TABLE} rows. Use a bounded production export job rather than a truncated download.` });
    }
    const redacted: string[] = [];
    tables[tableName] = rows.map(row => redactRow(row, redacted));
    if (redacted.length) redactions[tableName] = [...new Set(redacted)].sort();
  }
  const document = {
    format: "marketing-engine.workspace-export.v1",
    generatedAt: new Date().toISOString(),
    workspace,
    tables,
    redactions,
    boundaries: {
      credentialsExcluded: true,
      persistentSignedUrlsIncluded: false,
      externalProviderDataReadBack: false,
      truncation: false,
      maxRowsPerTable: MAX_ROWS_PER_TABLE,
    },
  };
  const bytes = Buffer.from(JSON.stringify(document, null, 2), "utf8");
  if (bytes.length > MAX_EXPORT_BYTES) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "Export exceeds the 50 MB synchronous limit. Use a bounded production export job; no partial file was created." });
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), tableCount: Object.keys(tables).length };
}

function storageCode(error: unknown) {
  return error instanceof StorageError ? error.code : "STORAGE_UPLOAD_FAILED";
}

export const lifecycleRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    const access = await assertWorkspaceRead(ctx, input.workspaceId);
    const requests = await getDb().select().from(workspaceLifecycleRequests)
      .where(eq(workspaceLifecycleRequests.workspaceId, input.workspaceId))
      .orderBy(desc(workspaceLifecycleRequests.createdAt), desc(workspaceLifecycleRequests.id)).limit(50);
    return { workspace: access.workspace, requests, canAdminister: Boolean(access.membership && ["owner", "admin"].includes(access.membership.role) && !access.readOnlyDemo) };
  }),

  updateRetention: authedQuery.input(workspaceInput.extend({
    retentionDays,
    legalHold: z.boolean(),
    reason,
  })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    if (access.workspace.lifecycleStatus === "purged") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A purged workspace tombstone cannot change retention policy" });
    await getDb().update(workspaces).set({ retentionDays: input.retentionDays, legalHold: input.legalHold, updatedAt: new Date() }).where(eq(workspaces.id, input.workspaceId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.retention_updated", entityType: "workspace", entityId: input.workspaceId, metadata: { retentionDays: input.retentionDays, legalHold: input.legalHold, reason: input.reason } });
    return { ok: true, retentionDays: input.retentionDays, legalHold: input.legalHold };
  }),

  createExport: authedQuery.input(workspaceInput.extend({ reason })).mutation(async ({ ctx, input }) => {
    await assertLifecycleAdmin(ctx, input.workspaceId);
    const db = getDb();
    const [request] = await db.insert(workspaceLifecycleRequests).values({ workspaceId: input.workspaceId, action: "export", status: "pending", reason: input.reason, requestedBy: ctx.user!.id }).returning();
    try {
      const generated = await buildWorkspaceExport(input.workspaceId);
      const saved = await storage.uploadFile({
        fileContent: generated.bytes,
        fileName: `workspaces/${input.workspaceId}/exports/workspace-${request.id}.json`,
        contentType: "application/json",
      });
      await db.insert(storedFiles).values({ workspaceId: input.workspaceId, ownerId: ctx.user!.id, key: saved.key, fileName: `workspace-${request.id}-export.json`, size: saved.size, contentType: saved.contentType });
      await db.update(workspaceLifecycleRequests).set({
        status: "completed", objectKey: saved.key, sha256: generated.sha256, sizeBytes: saved.size,
        result: { storageUploaded: true, tableCount: generated.tableCount, credentialsExcluded: true, truncated: false },
        completedAt: new Date(),
      }).where(eq(workspaceLifecycleRequests.id, request.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.export_completed", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { objectKey: saved.key, sha256: generated.sha256, sizeBytes: saved.size, storageCallMade: true, persistentUrlStored: false } });
      return { requestId: request.id, status: "completed" as const, objectKey: saved.key, sha256: generated.sha256, sizeBytes: saved.size };
    } catch (error) {
      const code = storageCode(error);
      const message = error instanceof Error ? error.message.slice(0, 500) : "Export did not complete";
      await db.update(workspaceLifecycleRequests).set({ status: "blocked", result: { storageUploaded: false, errorCode: code, error: message, truncated: false } }).where(eq(workspaceLifecycleRequests.id, request.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.export_blocked", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { errorCode: code, storageUploaded: false } });
      return { requestId: request.id, status: "blocked" as const, errorCode: code, message };
    }
  }),

  exportUrl: authedQuery.input(workspaceInput.extend({ requestId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertLifecycleAdmin(ctx, input.workspaceId);
    const request = await lifecycleRequest(input.workspaceId, input.requestId);
    if (request.action !== "export" || request.status !== "completed" || !request.objectKey) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A completed stored export is required before minting a download URL" });
    }
    try {
      const result = await storage.getPresignedUrl({ key: request.objectKey, download: true });
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.export_url_issued", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { objectKey: request.objectKey, persistentUrlStored: false } });
      return result;
    } catch (error) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${storageCode(error)}: export download is unavailable` });
    }
  }),

  requestOffboard: authedQuery.input(workspaceInput.extend({
    confirmationName: z.string().trim().max(160), retentionDays, legalHold: z.boolean(), reason,
  })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    if (access.workspace.lifecycleStatus !== "active") throw new TRPCError({ code: "CONFLICT", message: "Workspace offboarding has already started" });
    if (input.confirmationName !== access.workspace.name) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the exact workspace name to confirm offboarding" });
    const [request] = await getDb().insert(workspaceLifecycleRequests).values({ workspaceId: input.workspaceId, action: "offboard", status: "pending", reason: input.reason, retentionDays: input.retentionDays, requestedBy: ctx.user!.id, result: { legalHold: input.legalHold } }).returning();
    await getDb().update(workspaces).set({ lifecycleStatus: "closure_pending", retentionDays: input.retentionDays, legalHold: input.legalHold, updatedAt: new Date() }).where(eq(workspaces.id, input.workspaceId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.offboard_requested", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { retentionDays: input.retentionDays, legalHold: input.legalHold, secondPersonApprovalRequired: true } });
    return { requestId: request.id, status: "pending" as const, writesBlocked: true };
  }),

  cancelOffboard: authedQuery.input(workspaceInput.extend({ requestId: z.number().int().positive(), reason })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    const request = await lifecycleRequest(input.workspaceId, input.requestId);
    if (request.action !== "offboard" || request.status !== "pending" || access.workspace.lifecycleStatus !== "closure_pending") throw new TRPCError({ code: "CONFLICT", message: "Only a pending offboarding request can be cancelled" });
    await getDb().update(workspaceLifecycleRequests).set({ status: "cancelled", result: { ...request.result, cancellationReason: input.reason } }).where(eq(workspaceLifecycleRequests.id, request.id));
    await getDb().update(workspaces).set({ lifecycleStatus: "active", updatedAt: new Date() }).where(eq(workspaces.id, input.workspaceId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.offboard_cancelled", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { reason: input.reason } });
    return { ok: true, lifecycleStatus: "active" as const };
  }),

  approve: authedQuery.input(workspaceInput.extend({ requestId: z.number().int().positive(), confirmationName: z.string().trim().max(160) })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    const request = await lifecycleRequest(input.workspaceId, input.requestId);
    if (input.confirmationName !== access.workspace.name) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the exact workspace name to confirm approval" });
    if (request.action === "export" || request.status !== "pending") throw new TRPCError({ code: "CONFLICT", message: "Only a pending offboard or purge request can be approved" });
    if (request.requestedBy === ctx.user!.id) throw new TRPCError({ code: "FORBIDDEN", message: "A different owner or admin must approve this lifecycle request" });
    const db = getDb();
    const now = new Date();
    if (request.action === "offboard") {
      if (access.workspace.lifecycleStatus !== "closure_pending") throw new TRPCError({ code: "CONFLICT", message: "Workspace is not awaiting offboarding approval" });
      const days = request.retentionDays ?? access.workspace.retentionDays;
      const purgeAfter = new Date(now.getTime() + days * 86_400_000);
      await db.update(workspaceLifecycleRequests).set({ status: "completed", approvedBy: ctx.user!.id, approvedAt: now, completedAt: now }).where(eq(workspaceLifecycleRequests.id, request.id));
      await db.update(workspaces).set({ lifecycleStatus: "offboarded", offboardedAt: now, purgeAfter, updatedAt: now }).where(eq(workspaces.id, input.workspaceId));
      await db.update(connections).set({ status: "not_connected", config: null }).where(eq(connections.workspaceId, input.workspaceId));
      await db.delete(tenantCredentials).where(eq(tenantCredentials.workspaceId, input.workspaceId));
      await db.delete(oauthGrants).where(eq(oauthGrants.workspaceId, input.workspaceId));
      await db.update(apiTokens).set({ revokedAt: now }).where(and(eq(apiTokens.workspaceId, input.workspaceId), isNull(apiTokens.revokedAt)));
      await db.update(scheduledJobs).set({ enabled: false }).where(eq(scheduledJobs.workspaceId, input.workspaceId));
      await db.update(decisionPolicies).set({ enabled: false, updatedAt: now }).where(eq(decisionPolicies.workspaceId, input.workspaceId));
      await db.update(messagingCampaigns).set({ status: "cancelled", completedAt: now, failureReason: "Workspace offboarded before provider submission", updatedAt: now }).where(and(eq(messagingCampaigns.workspaceId, input.workspaceId), inArray(messagingCampaigns.status, ["draft", "waiting_review", "approved", "scheduled"])));
      await db.update(messagingSequences).set({ status: "archived", updatedAt: now }).where(and(eq(messagingSequences.workspaceId, input.workspaceId), inArray(messagingSequences.status, ["draft", "waiting_review", "active"])));
      await db.update(messagingDeliveries).set({ status: "cancelled", completedAt: now, error: "Workspace offboarded before provider submission" }).where(and(eq(messagingDeliveries.workspaceId, input.workspaceId), eq(messagingDeliveries.status, "queued"), eq(messagingDeliveries.externalCallMade, false)));
      await db.update(socialPosts).set({ status: "cancelled", error: "Workspace offboarded before provider submission", updatedAt: now }).where(and(eq(socialPosts.workspaceId, input.workspaceId), inArray(socialPosts.status, ["waiting_review", "approved"]), eq(socialPosts.externalCallMade, false)));
      await db.update(memberships).set({ suspendedAt: now, suspendedBy: ctx.user!.id }).where(and(eq(memberships.workspaceId, input.workspaceId), inArray(memberships.role, ["marketer", "analyst", "viewer"]), isNull(memberships.suspendedAt)));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.offboard_completed", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { approvedBy: ctx.user!.id, purgeAfter: purgeAfter.toISOString(), credentialsDeleted: true, schedulesDisabled: true, writesBlocked: true } });
      return { status: "offboarded" as const, purgeAfter, credentialsDeleted: true, schedulesDisabled: true };
    }
    if (!["offboarded", "retention_hold"].includes(access.workspace.lifecycleStatus) || access.workspace.legalHold || !access.workspace.purgeAfter || access.workspace.purgeAfter > now) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The workspace must be offboarded, outside legal hold, and past its retention date before purge approval" });
    }
    await db.update(workspaceLifecycleRequests).set({ approvedBy: ctx.user!.id, approvedAt: now, result: { ...request.result, secondPersonApproved: true } }).where(eq(workspaceLifecycleRequests.id, request.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.purge_approved", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { approvedBy: ctx.user!.id, executed: false } });
    return { status: "approved" as const, executed: false };
  }),

  requestPurge: authedQuery.input(workspaceInput.extend({ confirmationName: z.string().trim().max(160), reason })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    const now = new Date();
    if (input.confirmationName !== access.workspace.name) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the exact workspace name to confirm purge" });
    if (!["offboarded", "retention_hold"].includes(access.workspace.lifecycleStatus)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Complete offboarding before requesting eligible-record purge" });
    if (access.workspace.legalHold || !access.workspace.purgeAfter || access.workspace.purgeAfter > now) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Retention date or legal hold currently blocks purge" });
    const existing = await getDb().query.workspaceLifecycleRequests.findFirst({ where: and(eq(workspaceLifecycleRequests.workspaceId, input.workspaceId), eq(workspaceLifecycleRequests.action, "purge"), eq(workspaceLifecycleRequests.status, "pending")) });
    if (existing) return { requestId: existing.id, status: "pending" as const, reused: true };
    const [request] = await getDb().insert(workspaceLifecycleRequests).values({ workspaceId: input.workspaceId, action: "purge", status: "pending", reason: input.reason, requestedBy: ctx.user!.id }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.purge_requested", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { secondPersonApprovalRequired: true } });
    return { requestId: request.id, status: "pending" as const, reused: false };
  }),

  executePurge: authedQuery.input(workspaceInput.extend({ requestId: z.number().int().positive(), confirmationName: z.string().trim().max(160) })).mutation(async ({ ctx, input }) => {
    const access = await assertLifecycleAdmin(ctx, input.workspaceId);
    const request = await lifecycleRequest(input.workspaceId, input.requestId);
    if (input.confirmationName !== access.workspace.name) throw new TRPCError({ code: "BAD_REQUEST", message: "Type the exact workspace name to execute purge" });
    if (request.action !== "purge" || request.status !== "pending" || !request.approvedBy) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A second-person-approved pending purge request is required" });
    const db = getDb();
    const [files, creativeObjects, swipeObjects, videoObjects, finalVideoObjects] = await Promise.all([
      db.select({ key: storedFiles.key }).from(storedFiles).where(eq(storedFiles.workspaceId, input.workspaceId)),
      db.select({ key: creatives.storageKey }).from(creatives).where(eq(creatives.workspaceId, input.workspaceId)),
      db.select({ key: swipeItems.storageKey }).from(swipeItems).where(eq(swipeItems.workspaceId, input.workspaceId)),
      db.select({ key: videoProductionRuns.storageKey }).from(videoProductionRuns).where(eq(videoProductionRuns.workspaceId, input.workspaceId)),
      db.select({ key: videoProjects.finalStorageKey }).from(videoProjects).where(eq(videoProjects.workspaceId, input.workspaceId)),
    ]);
    const objectKeys = [...new Set([...files, ...creativeObjects, ...swipeObjects, ...videoObjects, ...finalVideoObjects]
      .map(row => row.key).filter((key): key is string => Boolean(key)))];
    const deletedObjectKeys: string[] = [];
    try {
      for (let index = 0; index < objectKeys.length; index += 100) {
        const result = await storage.deleteFiles({ fileKeys: objectKeys.slice(index, index + 100) });
        if (result.failed.length) throw new Error("One or more stored objects could not be deleted; database purge was not executed");
        deletedObjectKeys.push(...result.deleted);
      }
    } catch (error) {
      const code = storageCode(error);
      await db.update(workspaceLifecycleRequests).set({ status: "blocked", result: { ...request.result, objectDeletionCompleted: false, errorCode: code } }).where(eq(workspaceLifecycleRequests.id, request.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "workspace.purge_blocked", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { errorCode: code, databasePurgeExecuted: false } });
      return { status: "blocked" as const, errorCode: code, databasePurgeExecuted: false };
    }
    await db.update(memberships).set({ suspendedAt: new Date(), suspendedBy: ctx.user!.id }).where(and(eq(memberships.workspaceId, input.workspaceId), isNull(memberships.suspendedAt)));
    const raw = await db.execute(sql`SELECT purge_workspace_eligible(${input.workspaceId}) AS result`);
    const result = (raw as unknown as { rows: Array<{ result: Record<string, unknown> }> }).rows[0]!.result;
    const complete = result.eligibleDeletionComplete === true;
    await db.update(workspaceLifecycleRequests).set({ status: complete ? "completed" : "blocked", result: { ...request.result, ...result, objectDeletionCompleted: true, deletedObjectKeys: deletedObjectKeys.length }, completedAt: complete ? new Date() : null }).where(eq(workspaceLifecycleRequests.id, request.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: complete ? "workspace.purge_completed" : "workspace.purge_blocked", entityType: "workspace_lifecycle_request", entityId: request.id, metadata: { ...result, deletedObjectCount: deletedObjectKeys.length, physicalEvidenceBypassed: false } });
    return { status: complete ? "completed" as const : "blocked" as const, ...result, deletedObjectCount: deletedObjectKeys.length };
  }),
});
