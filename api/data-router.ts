import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { costEvents, dashboards, ledgerTransfers, scheduledJobs, syncRuns, workspaces } from "@db/pg-schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { costRowSchema } from "@contracts/costs";
import { connectorCatalog, warehouseSchema } from "@contracts/catalog";
import { cronForFrequency, nextRunForFrequency } from "@contracts/runtime";
import { parsePerformanceCsv } from "@contracts/csv";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getAnalytics } from "./analytics";
import { ingestMetricRows } from "./ingestion";
import { ingestCostRows } from "./cost-ingestion";
import { getDb, withTenantTransaction } from "./queries/connection";
import { findPublishedDashboardRecord } from "./queries/identity";
import { recordAudit } from "./audit";

const dateRange = {
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
};
const analyticsInput = z.object({
  workspaceId: z.number().int().positive(),
  ...dateRange,
  campaignId: z.number().int().positive().optional(),
  ownerId: z.number().int().positive().optional(),
  channel: z.enum(["meta", "google", "tiktok", "linkedin", "email", "organic"]).optional(),
});
const workspaceInput = z.object({ workspaceId: z.number().int().positive() });

export const dataRouter = createRouter({
  overview: publicQuery.input(analyticsInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getAnalytics(input);
  }),

  query: publicQuery.input(analyticsInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getAnalytics(input);
  }),

  schema: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return { tables: warehouseSchema, access: "read_only", execution: "Structured queries only; arbitrary SQL is never executed against the operational database." };
  }),

  sourceCatalog: publicQuery.query(() => ({ sources: connectorCatalog })),

  importCsv: authedQuery.input(workspaceInput.extend({
    campaignId: z.number().int().positive(),
    csv: z.string().min(10).max(5_000_000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    let rows;
    try {
      rows = parsePerformanceCsv(input.csv);
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid CSV" });
    }
    return ingestMetricRows({ workspaceId: input.workspaceId, campaignId: input.campaignId, actorId: ctx.user!.id, source: "csv", rows });
  }),

  importCosts: authedQuery.input(workspaceInput.extend({
    campaignId: z.number().int().positive(),
    rows: z.array(costRowSchema).min(1).max(5000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return ingestCostRows({ workspaceId: input.workspaceId, campaignId: input.campaignId, actorId: ctx.user.id, source: "api", rows: input.rows });
  }),

  costs: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(costEvents).where(eq(costEvents.workspaceId, input.workspaceId)).orderBy(desc(costEvents.date)).limit(100);
  }),

  ledger: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(ledgerTransfers).where(eq(ledgerTransfers.workspaceId, input.workspaceId)).orderBy(desc(ledgerTransfers.createdAt)).limit(100);
  }),

  syncRuns: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(syncRuns).where(eq(syncRuns.workspaceId, input.workspaceId)).orderBy(desc(syncRuns.startedAt)).limit(30);
  }),

  dashboards: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(dashboards).where(eq(dashboards.workspaceId, input.workspaceId)).orderBy(desc(dashboards.updatedAt));
  }),

  createDashboard: authedQuery.input(workspaceInput.extend({
    title: z.string().trim().min(2).max(180),
    description: z.string().max(2000).optional(),
    config: z.record(z.string(), z.unknown()).default({ range: 30, charts: ["area", "columns", "horizontal_bars"] }),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(dashboards).values({
      workspaceId: input.workspaceId,
      ownerId: ctx.user!.id,
      title: input.title,
      description: input.description || null,
      config: input.config,
      visibility: "workspace",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "dashboard.created", entityType: "dashboard", entityId: id });
    return { id };
  }),

  publishDashboard: authedQuery.input(workspaceInput.extend({ dashboardId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const token = crypto.randomUUID().replaceAll("-", "");
    const result = await getDb().update(dashboards).set({ visibility: "published", publishToken: token })
      .where(and(eq(dashboards.id, input.dashboardId), eq(dashboards.workspaceId, input.workspaceId)));
    if (result.rowCount === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Dashboard not found" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "dashboard.published", entityType: "dashboard", entityId: input.dashboardId });
    return { token, path: `/embed/${token}` };
  }),

  unpublishDashboard: authedQuery.input(workspaceInput.extend({ dashboardId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await getDb().update(dashboards).set({ visibility: "workspace", publishToken: null })
      .where(and(eq(dashboards.id, input.dashboardId), eq(dashboards.workspaceId, input.workspaceId)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "dashboard.unpublished", entityType: "dashboard", entityId: input.dashboardId });
    return { ok: true };
  }),

  embed: publicQuery.input(z.object({ token: z.string().length(32) })).query(async ({ input }) => {
    const published = await findPublishedDashboardRecord(input.token);
    if (!published) throw new TRPCError({ code: "NOT_FOUND", message: "Published dashboard not found" });
    return withTenantTransaction({ workspaceId: published.workspaceId, userId: null }, async () => {
      const dashboard = await getDb().query.dashboards.findFirst({ where: and(eq(dashboards.id, published.id), eq(dashboards.visibility, "published")) });
      const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, published.workspaceId) });
      if (!dashboard || !workspace) throw new TRPCError({ code: "NOT_FOUND", message: "Published dashboard not found" });
      const configuredDays = typeof dashboard.config.range === "number" ? Math.min(90, Math.max(7, dashboard.config.range)) : 30;
      const end = addUtcDays(toDateString(new Date()), -1);
      const start = addUtcDays(end, -(configuredDays - 1));
      const analytics = await getAnalytics({ workspaceId: workspace.id, start, end });
      return { dashboard, workspace: { name: workspace.name, currency: workspace.currency }, analytics };
    });
  }),

  jobs: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(scheduledJobs).where(eq(scheduledJobs.workspaceId, input.workspaceId)).orderBy(desc(scheduledJobs.createdAt));
  }),

  createJob: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    kind: z.enum(["performance_snapshot", "warehouse_sync", "creative_review"]),
    frequency: z.enum(["hourly", "daily", "weekly"]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(scheduledJobs).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user!.id,
      name: input.name,
      kind: input.kind,
      frequency: input.frequency,
      nextRunAt: nextRunForFrequency(input.frequency),
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "runtime.job_created", entityType: "scheduled_job", entityId: id, metadata: { cron: cronForFrequency(input.frequency) } });
    return { id };
  }),

  toggleJob: authedQuery.input(workspaceInput.extend({ jobId: z.number().int().positive(), enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await getDb().update(scheduledJobs).set({ enabled: input.enabled, nextRunAt: nextRunForFrequency((await getDb().query.scheduledJobs.findFirst({ where: and(eq(scheduledJobs.id, input.jobId), eq(scheduledJobs.workspaceId, input.workspaceId)) }))?.frequency ?? "daily") })
      .where(and(eq(scheduledJobs.id, input.jobId), eq(scheduledJobs.workspaceId, input.workspaceId)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: input.enabled ? "runtime.job_enabled" : "runtime.job_paused", entityType: "scheduled_job", entityId: input.jobId });
    return { ok: true };
  }),
});
