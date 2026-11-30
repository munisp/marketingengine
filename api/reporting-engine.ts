import { createHash } from "node:crypto";
import { and, count, eq, gte, lte, max, sum } from "drizzle-orm";
import {
  connections,
  notificationPreferences,
  notifications,
  offlineSales,
  performanceDaily,
  reportDeliveries,
  reportRuns,
  revenueAssessments,
  revenueEnquiries,
  users,
  workspaces,
  type AutomationRun,
  type ReportRuns,
  type ScheduledJob,
} from "@db/pg-schema";
import { recordAudit } from "./audit";
import type { TenantSecret } from "./credential-vault";
import { sendTenantResendEmail } from "./providers/messaging";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";
import { StorageError, storage } from "./lib/storage";

export const MAX_REPORT_SOURCE_ROWS = 100_000;
export const DEFAULT_REPORT_LOOKBACK_DAYS = 30;
export const DEFAULT_REPORT_FRESHNESS_HOURS = 48;

export type ReportStorage = Pick<typeof storage, "uploadFile" | "headFile" | "readFile">;
export type ReportSourceSummary = {
  workspaceCurrency: string;
  performance: {
    rows: number;
    spend: string;
    platformRevenue: string;
    impressions: number;
    clicks: number;
    conversions: string;
    latestSourceAt: string | null;
    truncated: boolean;
  };
  enquiries: { rows: number; latestSourceAt: string | null; truncated: boolean };
  offlineSales: Array<{ currency: string; rows: number; amountMinor: number; latestSourceAt: string | null }>;
  assessments: Array<{ currency: string; rows: number; eligibleMinor: number; feeMinor: number; latestSourceAt: string | null }>;
};

export class ReportConfigurationError extends Error {}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number, label: string) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new ReportConfigurationError(`${label} must be an integer between ${minimum} and ${maximum}`);
  }
  return value;
}

function safeMinor(value: unknown) {
  const parsed = Number(value ?? 0);
  if (!Number.isSafeInteger(parsed)) throw new Error("Report source contains an unsafe minor-unit total");
  return parsed;
}

function iso(value: unknown) {
  if (value === null || value === undefined) return null;
  const parsed = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(parsed.getTime())) throw new Error("Report source contains an invalid evidence timestamp");
  return parsed.toISOString();
}

function truncated(rows: number) {
  if (rows > MAX_REPORT_SOURCE_ROWS) {
    throw new ReportConfigurationError(`The selected period contains more than ${MAX_REPORT_SOURCE_ROWS.toLocaleString("en-US")} source rows; choose a shorter period`);
  }
  return false;
}

async function sourceSummary(workspaceId: number, periodStart: Date, periodEnd: Date): Promise<ReportSourceSummary> {
  const db = getDb();
  const start = periodStart.toISOString().slice(0, 10);
  const end = periodEnd.toISOString().slice(0, 10);
  const [workspace] = await db.select({ currency: workspaces.currency }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!workspace) throw new ReportConfigurationError("Workspace not found");
  const [performance] = await db.select({
    rows: count(),
    spend: sum(performanceDaily.spend),
    platformRevenue: sum(performanceDaily.platformRevenue),
    impressions: sum(performanceDaily.impressions),
    clicks: sum(performanceDaily.clicks),
    conversions: sum(performanceDaily.conversions),
    latest: max(performanceDaily.updatedAt),
  }).from(performanceDaily).where(and(
    eq(performanceDaily.workspaceId, workspaceId),
    gte(performanceDaily.date, start),
    lte(performanceDaily.date, end),
  ));
  const [enquiries] = await db.select({ rows: count(), latest: max(revenueEnquiries.updatedAt) })
    .from(revenueEnquiries).where(and(
      eq(revenueEnquiries.workspaceId, workspaceId),
      gte(revenueEnquiries.enquiryDate, start),
      lte(revenueEnquiries.enquiryDate, end),
    ));
  const sales = await db.select({
    currency: offlineSales.currency,
    rows: count(),
    amountMinor: sum(offlineSales.amountMinor),
    latest: max(offlineSales.updatedAt),
  }).from(offlineSales).where(and(
    eq(offlineSales.workspaceId, workspaceId),
    gte(offlineSales.saleDate, start),
    lte(offlineSales.saleDate, end),
  )).groupBy(offlineSales.currency).orderBy(offlineSales.currency).limit(20);
  const assessments = await db.select({
    currency: revenueAssessments.currency,
    rows: count(),
    eligibleMinor: sum(revenueAssessments.eligibleMinor),
    feeMinor: sum(revenueAssessments.feeMinor),
    latest: max(revenueAssessments.updatedAt),
  }).from(revenueAssessments).where(and(
    eq(revenueAssessments.workspaceId, workspaceId),
    gte(revenueAssessments.createdAt, periodStart),
    lte(revenueAssessments.createdAt, periodEnd),
  )).groupBy(revenueAssessments.currency).orderBy(revenueAssessments.currency).limit(20);
  const performanceRows = Number(performance?.rows ?? 0);
  const enquiryRows = Number(enquiries?.rows ?? 0);
  return {
    workspaceCurrency: workspace.currency,
    performance: {
      rows: performanceRows,
      spend: performance?.spend ?? "0",
      platformRevenue: performance?.platformRevenue ?? "0",
      impressions: safeMinor(performance?.impressions),
      clicks: safeMinor(performance?.clicks),
      conversions: performance?.conversions ?? "0",
      latestSourceAt: iso(performance?.latest),
      truncated: truncated(performanceRows),
    },
    enquiries: { rows: enquiryRows, latestSourceAt: iso(enquiries?.latest), truncated: truncated(enquiryRows) },
    offlineSales: sales.map(row => ({ currency: row.currency, rows: Number(row.rows), amountMinor: safeMinor(row.amountMinor), latestSourceAt: iso(row.latest) })),
    assessments: assessments.map(row => ({ currency: row.currency, rows: Number(row.rows), eligibleMinor: safeMinor(row.eligibleMinor), feeMinor: safeMinor(row.feeMinor), latestSourceAt: iso(row.latest) })),
  };
}

function allEvidenceTimes(summary: ReportSourceSummary) {
  return [
    summary.performance.latestSourceAt,
    summary.enquiries.latestSourceAt,
    ...summary.offlineSales.map(row => row.latestSourceAt),
    ...summary.assessments.map(row => row.latestSourceAt),
  ].filter((value): value is string => value !== null);
}

function money(value: string, currency: string) {
  return `${value} ${currency}`;
}

function minor(value: number, currency: string) {
  return `${(value / 100).toFixed(2)} ${currency}`;
}

export function renderPerformanceReport(input: {
  workspaceName: string;
  jobName: string;
  periodStart: Date;
  periodEnd: Date;
  generatedAt: Date;
  freshnessStatus: "no_source_data" | "current" | "stale";
  freshnessCutoffAt: Date;
  summary: ReportSourceSummary;
}) {
  const { summary } = input;
  const lines = [
    `# ${input.workspaceName} — performance and revenue evidence`,
    "",
    `Schedule: ${input.jobName}`,
    `Observation period: ${input.periodStart.toISOString()} through ${input.periodEnd.toISOString()}`,
    `Generated: ${input.generatedAt.toISOString()}`,
    `Freshness: ${input.freshnessStatus}; evidence older than ${input.freshnessCutoffAt.toISOString()} is stale.`,
    "",
    "> This is a bounded snapshot of persisted tenant records. Platform-attributed revenue is not proof of incrementality. Eligible revenue and fees follow the workspace's versioned agreement and evidence rules; they are not a guarantee of future performance.",
    "",
    "## Campaign performance records",
    "",
    `- Rows: ${summary.performance.rows}`,
    `- Recorded spend: ${money(summary.performance.spend, summary.workspaceCurrency)}`,
    `- Platform-attributed revenue: ${money(summary.performance.platformRevenue, summary.workspaceCurrency)}`,
    `- Impressions: ${summary.performance.impressions}; clicks: ${summary.performance.clicks}; recorded conversions: ${summary.performance.conversions}`,
    `- Latest persisted source update: ${summary.performance.latestSourceAt ?? "No rows in this period"}`,
    "",
    "## CRM enquiries",
    "",
    `- Rows: ${summary.enquiries.rows}`,
    `- Latest persisted source update: ${summary.enquiries.latestSourceAt ?? "No rows in this period"}`,
    "",
    "## Offline sales imports",
    "",
  ];
  if (!summary.offlineSales.length) lines.push("No offline sales rows in this period.");
  for (const row of summary.offlineSales) {
    lines.push(`- ${row.currency}: ${row.rows} rows; recorded gross ${minor(row.amountMinor, row.currency)}; latest update ${row.latestSourceAt ?? "not recorded"}.`);
  }
  lines.push("", "## Revenue assurance assessments", "");
  if (!summary.assessments.length) lines.push("No revenue assessments were created in this period.");
  for (const row of summary.assessments) {
    lines.push(`- ${row.currency}: ${row.rows} assessments; eligible collected revenue ${minor(row.eligibleMinor, row.currency)}; contracted success fees ${minor(row.feeMinor, row.currency)}; latest update ${row.latestSourceAt ?? "not recorded"}.`);
  }
  lines.push("", "## Interpretation boundaries", "", "- Zero rows means no matching persisted evidence, not zero real-world business activity.", "- Imported, drafted, queued, accepted, or provider-attributed records retain their original evidence limitations.", "- A stale result requests source reconciliation; it does not invent replacement metrics.", "");
  return lines.join("\n");
}

function storageCallMadeFor(error: unknown, requestEntered: boolean) {
  if (error instanceof StorageError && ["STORAGE_NOT_PROVISIONED", "STORAGE_INVALID_INPUT", "STORAGE_FILE_TOO_LARGE"].includes(error.code)) return false;
  return requestEntered;
}

async function defaultPreferences(workspaceId: number, userId: number) {
  const existing = await getDb().query.notificationPreferences.findFirst({
    where: and(eq(notificationPreferences.workspaceId, workspaceId), eq(notificationPreferences.userId, userId)),
  });
  return existing ?? {
    reportReadyInApp: true,
    reportReadyEmail: false,
    freshnessInApp: true,
    deliveryFailureInApp: true,
  };
}

async function transitionDelivery(id: number, workspaceId: number, values: Partial<typeof reportDeliveries.$inferInsert>) {
  await getDb().update(reportDeliveries).set(values).where(and(eq(reportDeliveries.id, id), eq(reportDeliveries.workspaceId, workspaceId), eq(reportDeliveries.status, "pending")));
}

async function notifyDeliveryFailure(run: ReportRuns, userId: number, enabled: boolean, detail: string) {
  if (!enabled) return;
  await getDb().insert(notifications).values({
    workspaceId: run.workspaceId,
    recipientUserId: userId,
    severity: "warning",
    category: "report_delivery",
    title: "Report email was not accepted",
    body: `${run.fileName ?? "Performance report"} remains available in Operations. ${detail} Provider acceptance, if absent, must not be inferred.`,
  });
}

async function deliverReport(run: ReportRuns, recipientUserId: number) {
  const db = getDb();
  const preference = await defaultPreferences(run.workspaceId, recipientUserId);
  if (preference.reportReadyInApp) {
    const [delivery] = await db.insert(reportDeliveries).values({
      workspaceId: run.workspaceId,
      reportRunId: run.id,
      recipientUserId,
      channel: "in_app",
      provider: "local",
      status: "pending",
      detail: "Creating the workspace notification",
    }).onConflictDoNothing().returning();
    if (delivery) {
      const [notification] = await db.insert(notifications).values({
        workspaceId: run.workspaceId,
        recipientUserId,
        severity: "info",
        category: "report_ready",
        title: "Performance report ready",
        body: `${run.fileName} is ready for an authenticated download from Operations. This confirms object generation, not business outcomes or email delivery.`,
      }).returning();
      await transitionDelivery(delivery.id, run.workspaceId, {
        status: "recorded",
        notificationId: notification.id,
        detail: "Workspace notification persisted; no external delivery was attempted",
        completedAt: new Date(),
      });
    }
  }
  if (!preference.reportReadyEmail) return;
  const [delivery] = await db.insert(reportDeliveries).values({
    workspaceId: run.workspaceId,
    reportRunId: run.id,
    recipientUserId,
    channel: "email",
    provider: "resend",
    status: "pending",
    detail: "Preparing the single permitted email request",
  }).onConflictDoNothing().returning();
  if (!delivery) return;
  const [recipient] = await db.select({ email: users.email }).from(users).where(eq(users.id, recipientUserId)).limit(1);
  const connection = await db.query.connections.findFirst({ where: and(eq(connections.workspaceId, run.workspaceId), eq(connections.provider, "resend")) });
  let secret: TenantSecret;
  let fromEmail = "";
  try {
    if (!recipient?.email) throw new Error("The schedule owner has no account email address");
    if (!connection || connection.status !== "connected" || connection.access !== "write") throw new Error("A tested Resend connection with write access is required");
    const tenantCredential = await requireTenantSecret(run.workspaceId, connection.id);
    secret = tenantCredential.secret;
    fromEmail = typeof tenantCredential.connection.config?.fromEmail === "string" ? tenantCredential.connection.config.fromEmail : "";
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Email delivery is not configured";
    await transitionDelivery(delivery.id, run.workspaceId, { status: "blocked", detail, completedAt: new Date() });
    await notifyDeliveryFailure(run, recipientUserId, preference.deliveryFailureInApp, detail);
    return;
  }
  let externalCallMade = false;
  try {
    const result = await sendTenantResendEmail({
      secret,
      fromEmail,
      to: recipient.email!,
      subject: `${run.fileName ?? "Performance report"} is ready`,
      text: `Your report ${run.fileName} was generated and storage-verified. Sign in to Operations to request a short-lived download. This message confirms report availability only; provider acceptance is not email delivery.`,
      idempotencyKey: `report-${run.id}-user-${recipientUserId}`,
      onExternalCall: () => { externalCallMade = true; },
    });
    await transitionDelivery(delivery.id, run.workspaceId, {
      status: "accepted",
      externalCallMade: true,
      externalId: result.externalMessageId,
      detail: "Resend accepted the request; delivery, opening, and clicking are not confirmed",
      completedAt: new Date(),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Resend request failed";
    await transitionDelivery(delivery.id, run.workspaceId, {
      status: "failed",
      externalCallMade,
      detail: `${detail}. No automatic retry was attempted.`,
      completedAt: new Date(),
    });
    await notifyDeliveryFailure(run, recipientUserId, preference.deliveryFailureInApp, detail);
  }
}

export async function generatePerformanceReport(
  run: AutomationRun,
  job: ScheduledJob,
  actorId: number | null,
  storageBackend: ReportStorage = storage,
) {
  const db = getDb();
  const generatedAt = new Date();
  const lookbackDays = boundedInteger(job.config?.lookbackDays, DEFAULT_REPORT_LOOKBACK_DAYS, 1, 90, "Report lookbackDays");
  const freshnessHours = boundedInteger(job.config?.freshnessHours, DEFAULT_REPORT_FRESHNESS_HOURS, 1, 720, "Report freshnessHours");
  const periodEnd = generatedAt;
  const periodStart = new Date(generatedAt.getTime() - lookbackDays * 86_400_000);
  const freshnessCutoffAt = new Date(generatedAt.getTime() - freshnessHours * 3_600_000);
  const [workspace] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, run.workspaceId)).limit(1);
  if (!workspace) throw new ReportConfigurationError("Workspace not found");
  const summary = await sourceSummary(run.workspaceId, periodStart, periodEnd);
  const evidenceTimes = allEvidenceTimes(summary);
  const freshnessStatus = evidenceTimes.length === 0
    ? "no_source_data" as const
    : evidenceTimes.some(value => new Date(value) < freshnessCutoffAt) ? "stale" as const : "current" as const;
  const recipientUserId = actorId ?? job.createdBy;
  const [report] = await db.insert(reportRuns).values({
    workspaceId: run.workspaceId,
    jobId: job.id,
    automationRunId: run.id,
    periodStart,
    periodEnd,
    freshnessStatus,
    freshnessCutoffAt,
    sourceSummary: summary as unknown as Record<string, unknown>,
    generatedBy: actorId,
  }).returning();
  let storageCallMade = false;
  try {
    const fileName = `performance-revenue-${generatedAt.toISOString().replace(/[:.]/g, "-")}.md`;
    const content = renderPerformanceReport({ workspaceName: workspace.name, jobName: job.name, periodStart, periodEnd, generatedAt, freshnessStatus, freshnessCutoffAt, summary });
    const bytes = Buffer.from(content, "utf8");
    if (bytes.length > 2 * 1024 * 1024) throw new Error("Bounded report content exceeded 2 MB");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    storageCallMade = true;
    const saved = await storageBackend.uploadFile({ fileContent: bytes, fileName: `workspaces/${run.workspaceId}/reports/${run.id}/${fileName}`, contentType: "text/markdown" });
    const [metadata, storedBytes] = await Promise.all([storageBackend.headFile({ fileKey: saved.key }), storageBackend.readFile({ fileKey: saved.key })]);
    const storedBuffer = Buffer.from(storedBytes);
    if (metadata.size !== bytes.length || saved.size !== bytes.length || storedBuffer.length !== bytes.length || createHash("sha256").update(storedBuffer).digest("hex") !== sha256) {
      throw new Error("Object read-back did not match the generated report checksum and size");
    }
    const [ready] = await db.update(reportRuns).set({
      status: "ready",
      objectKey: saved.key,
      fileName,
      sha256,
      sizeBytes: bytes.length,
      contentType: "text/markdown",
      storageCallMade: true,
      storageVerified: true,
      completedAt: new Date(),
    }).where(and(eq(reportRuns.id, report.id), eq(reportRuns.workspaceId, run.workspaceId), eq(reportRuns.status, "generating"))).returning();
    if (!ready) throw new Error("Report output was already completed");
    let notificationMessage = "Notification acceptance is recorded separately.";
    try {
      await deliverReport(ready, recipientUserId);
      if (freshnessStatus === "stale") {
        const preference = await defaultPreferences(run.workspaceId, recipientUserId);
        if (preference.freshnessInApp) {
          await db.insert(notifications).values({
            workspaceId: run.workspaceId,
            recipientUserId,
            severity: "warning",
            category: "data_freshness",
            title: "Report contains stale source evidence",
            body: `${fileName} includes source updates older than ${freshnessCutoffAt.toISOString()}. Reconcile the named sources before using the snapshot for decisions.`,
          });
        }
      }
    } catch (error) {
      notificationMessage = `The verified report remains ready, but notification processing was incomplete: ${error instanceof Error ? error.message : "unknown notification error"}`;
    }
    await recordAudit({ workspaceId: run.workspaceId, actorId, action: "reporting.generated", entityType: "report_run", entityId: ready.id, metadata: { sizeBytes: bytes.length, sha256, storageVerified: true, freshnessStatus } });
    return { reportRunId: ready.id, status: "ready" as const, storageCallMade: true, externalCallMade: true, freshnessStatus, bytes: bytes.length, message: `Report generated and independently read back from object storage. ${notificationMessage}` };
  } catch (error) {
    const code = error instanceof StorageError ? error.code : "REPORT_GENERATION_FAILED";
    const message = error instanceof Error ? error.message : "Report generation failed";
    const made = storageCallMadeFor(error, storageCallMade);
    await db.update(reportRuns).set({
      status: "failed",
      storageCallMade: made,
      storageVerified: false,
      errorCode: code,
      errorMessage: `${message}. The report is not available for download.`,
      completedAt: new Date(),
    }).where(and(eq(reportRuns.id, report.id), eq(reportRuns.workspaceId, run.workspaceId), eq(reportRuns.status, "generating")));
    await recordAudit({ workspaceId: run.workspaceId, actorId, action: "reporting.failed", entityType: "report_run", entityId: report.id, metadata: { code, storageCallMade: made } });
    return { reportRunId: report.id, status: "failed" as const, storageCallMade: made, externalCallMade: made, freshnessStatus, message: `${message}. No report is marked ready.` };
  }
}

