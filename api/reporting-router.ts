import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { notificationPreferences, reportDeliveries, reportRuns } from "@db/pg-schema";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { storage, StorageError } from "./lib/storage";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const preferenceInput = workspaceInput.extend({
  reportReadyInApp: z.boolean(),
  reportReadyEmail: z.boolean(),
  freshnessInApp: z.boolean(),
  deliveryFailureInApp: z.boolean(),
});

function storageFailure(error: unknown): never {
  if (error instanceof StorageError) {
    const code = error.code === "STORAGE_OBJECT_NOT_FOUND" ? "NOT_FOUND"
      : ["STORAGE_NOT_PROVISIONED", "STORAGE_QUOTA_EXCEEDED", "STORAGE_RESOURCE_FROZEN"].includes(error.code) ? "PRECONDITION_FAILED"
        : "BAD_REQUEST";
    throw new TRPCError({ code, message: `${error.code}: ${error.message}` });
  }
  throw error;
}

export const reportingRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [runs, deliveries, preference] = await Promise.all([
      db.select({
        id: reportRuns.id,
        jobId: reportRuns.jobId,
        automationRunId: reportRuns.automationRunId,
        reportType: reportRuns.reportType,
        status: reportRuns.status,
        periodStart: reportRuns.periodStart,
        periodEnd: reportRuns.periodEnd,
        freshnessStatus: reportRuns.freshnessStatus,
        freshnessCutoffAt: reportRuns.freshnessCutoffAt,
        sourceSummary: reportRuns.sourceSummary,
        fileName: reportRuns.fileName,
        sha256: reportRuns.sha256,
        sizeBytes: reportRuns.sizeBytes,
        contentType: reportRuns.contentType,
        storageCallMade: reportRuns.storageCallMade,
        storageVerified: reportRuns.storageVerified,
        errorCode: reportRuns.errorCode,
        errorMessage: reportRuns.errorMessage,
        createdAt: reportRuns.createdAt,
        completedAt: reportRuns.completedAt,
      }).from(reportRuns).where(eq(reportRuns.workspaceId, input.workspaceId)).orderBy(desc(reportRuns.createdAt)).limit(100),
      db.select().from(reportDeliveries).where(eq(reportDeliveries.workspaceId, input.workspaceId)).orderBy(desc(reportDeliveries.createdAt)).limit(300),
      ctx.user ? db.query.notificationPreferences.findFirst({ where: and(eq(notificationPreferences.workspaceId, input.workspaceId), eq(notificationPreferences.userId, ctx.user.id)) }) : Promise.resolve(undefined),
    ]);
    return { runs, deliveries, preference: preference ?? null };
  }),

  savePreferences: authedQuery.input(preferenceInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const values = {
      workspaceId: input.workspaceId,
      userId: ctx.user.id,
      reportReadyInApp: input.reportReadyInApp,
      reportReadyEmail: input.reportReadyEmail,
      freshnessInApp: input.freshnessInApp,
      deliveryFailureInApp: input.deliveryFailureInApp,
      updatedAt: new Date(),
    };
    const [preference] = await getDb().insert(notificationPreferences).values(values).onConflictDoUpdate({
      target: [notificationPreferences.workspaceId, notificationPreferences.userId],
      set: {
        reportReadyInApp: values.reportReadyInApp,
        reportReadyEmail: values.reportReadyEmail,
        freshnessInApp: values.freshnessInApp,
        deliveryFailureInApp: values.deliveryFailureInApp,
        updatedAt: values.updatedAt,
      },
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "reporting.preferences_saved", entityType: "notification_preference", entityId: preference.id, metadata: { reportReadyEmail: input.reportReadyEmail, deliveryClaimed: false } });
    return { preference, message: "Notification preferences saved. Email delivery still requires a tested Resend connection and provider acceptance." };
  }),

  download: authedQuery.input(workspaceInput.extend({ reportRunId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const report = await getDb().query.reportRuns.findFirst({ where: and(eq(reportRuns.workspaceId, input.workspaceId), eq(reportRuns.id, input.reportRunId)) });
    if (!report) throw new TRPCError({ code: "NOT_FOUND", message: "Report not found in this workspace" });
    if (report.status !== "ready" || !report.storageVerified || !report.objectKey) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only storage-verified ready reports can be downloaded" });
    }
    try {
      const result = await storage.getPresignedUrl({ key: report.objectKey, download: true });
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "reporting.download_url_minted", entityType: "report_run", entityId: report.id, metadata: { persistentUrlStored: false } });
      return { ...result, fileName: report.fileName, sha256: report.sha256, sizeBytes: report.sizeBytes };
    } catch (error) {
      storageFailure(error);
    }
  }),
});
