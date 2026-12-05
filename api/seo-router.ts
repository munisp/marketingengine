import { generateObject } from "ai";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentRuns, connections, seoCostEvents, seoMetricsDaily, seoProjects, syncRuns, toolRuns } from "@db/pg-schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { aggregateSeoMetrics, safeRatio, seoOpportunityScore, weightedPosition } from "@contracts/seo";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { kimiGw } from "./ai-provider";
import { listModels } from "./ai-client";
import { publicAiError } from "./ai-errors";
import { fetchSearchConsoleMetrics, inspectSearchConsoleUrl } from "./providers/search-console";
import { scrapeFirecrawlPage } from "./providers/growth";
import { ProviderConfigurationError } from "./providers/http";
import { mustBeSomeoneElse } from "./lib/super-admin";
import { cleanAiText } from "./lib/clean-ai-text";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a real ISO calendar date");
const rangeInput = workspaceInput.extend({ start: isoDate.optional(), end: isoDate.optional() });
const projectInput = workspaceInput.extend({
  title: z.string().trim().min(3).max(240),
  targetQuery: z.string().trim().min(2).max(1000),
  targetPage: z.string().url().max(2000),
  audience: z.string().trim().min(5).max(3000),
  searchIntent: z.enum(["informational", "commercial", "transactional", "navigational"]).default("informational"),
});

const contentSchema = z.object({
  searchIntent: z.enum(["informational", "commercial", "transactional", "navigational"]),
  audience: z.string(),
  primaryQuery: z.string(),
  secondaryQueries: z.array(z.string()).max(12),
  titleOptions: z.array(z.string()).min(2).max(5),
  metaDescription: z.string().max(400),
  outline: z.array(z.object({ heading: z.string(), points: z.array(z.string()).min(1).max(6) })).min(3).max(10),
  evidenceNeeded: z.array(z.string()).max(8),
  internalLinkSuggestions: z.array(z.object({ anchor: z.string(), targetUrl: z.string(), rationale: z.string() })).max(8),
  draft: z.string().min(100),
  caveats: z.array(z.string()).max(6),
});

function range(start?: string, end?: string) {
  const resolvedEnd = end ?? addUtcDays(toDateString(new Date()), -2);
  const resolvedStart = start ?? addUtcDays(resolvedEnd, -29);
  if (resolvedStart > resolvedEnd || (Date.parse(`${resolvedEnd}T00:00:00Z`) - Date.parse(`${resolvedStart}T00:00:00Z`)) / 86_400_000 > 92) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "SEO ranges must be chronological and no longer than 93 days" });
  }
  return { start: resolvedStart, end: resolvedEnd };
}

function summarize(rows: Array<typeof seoMetricsDaily.$inferSelect>, cost = 0) {
  const aggregate = aggregateSeoMetrics(rows);
  aggregate.cost = cost;
  const averagePosition = weightedPosition(aggregate);
  return {
    impressions: aggregate.impressions,
    clicks: aggregate.clicks,
    ctr: safeRatio(aggregate.clicks, aggregate.impressions),
    averagePosition,
    conversions: aggregate.conversions,
    revenue: aggregate.revenue,
    cost,
    netContribution: aggregate.revenue - cost,
    roi: safeRatio(aggregate.revenue - cost, cost),
  };
}

async function findProject(workspaceId: number, projectId: number) {
  const project = await getDb().query.seoProjects.findFirst({
    where: and(eq(seoProjects.id, projectId), eq(seoProjects.workspaceId, workspaceId)),
  });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "SEO project not found in this workspace" });
  return project;
}

async function recordSeoTool(input: {
  workspaceId: number;
  userId: number;
  provider: string;
  toolName: string;
  status: "completed" | "failed" | "blocked";
  toolInput: Record<string, unknown>;
  output: Record<string, unknown>;
  externalCallMade: boolean;
}) {
  await getDb().insert(toolRuns).values({
    workspaceId: input.workspaceId,
    userId: input.userId,
    provider: input.provider,
    toolName: input.toolName,
    status: input.status,
    input: input.toolInput,
    output: input.output,
    externalCallMade: input.externalCallMade,
    completedAt: new Date(),
  });
}

export const seoRouter = createRouter({
  overview: publicQuery.input(rangeInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const period = range(input.start, input.end);
    const db = getDb();
    const rows = await db.select().from(seoMetricsDaily)
      .where(and(eq(seoMetricsDaily.workspaceId, input.workspaceId), gte(seoMetricsDaily.date, period.start), lte(seoMetricsDaily.date, period.end)))
      .orderBy(seoMetricsDaily.date)
      .limit(60_000);
    const projects = await db.select().from(seoProjects).where(eq(seoProjects.workspaceId, input.workspaceId)).orderBy(desc(seoProjects.updatedAt));
    const costs = await db.select().from(seoCostEvents)
      .where(and(eq(seoCostEvents.workspaceId, input.workspaceId), gte(seoCostEvents.date, period.start), lte(seoCostEvents.date, period.end)));
    const costTotal = costs.reduce((sum, row) => sum + Number(row.amount), 0);
    const groups = new Map<string, typeof rows>();
    const pages = new Map<string, typeof rows>();
    const series = new Map<string, typeof rows>();
    for (const row of rows) {
      const queryKey = `${row.query}\u0000${row.page}`;
      groups.set(queryKey, [...(groups.get(queryKey) ?? []), row]);
      pages.set(row.page, [...(pages.get(row.page) ?? []), row]);
      series.set(row.date, [...(series.get(row.date) ?? []), row]);
    }
    const opportunities = [...groups.entries()].map(([key, metricRows]) => {
      const [query, page] = key.split("\u0000");
      const summary = summarize(metricRows);
      return { query, page, ...summary, opportunityScore: seoOpportunityScore(summary) };
    }).sort((a, b) => b.opportunityScore - a.opportunityScore || b.impressions - a.impressions).slice(0, 250);
    const pageRows = [...pages.entries()].map(([page, metricRows]) => ({ page, ...summarize(metricRows) }))
      .sort((a, b) => b.clicks - a.clicks).slice(0, 100);
    const projectRows = projects.map((project) => {
      const metricRows = rows.filter((row) => row.page === project.targetPage);
      const projectCost = costs.filter((row) => row.projectId === project.id).reduce((sum, row) => sum + Number(row.amount), 0);
      return { project, performance: summarize(metricRows, projectCost) };
    });
    return {
      range: period,
      totals: summarize(rows, costTotal),
      opportunities,
      pages: pageRows,
      projects: projectRows,
      series: [...series.entries()].map(([date, metricRows]) => ({ date, ...summarize(metricRows) })),
      costs,
      measurement: {
        conversionsAndRevenueSource: "warehouse",
        positionMethod: "impression_weighted_average",
        opportunityMethod: "transparent_heuristic_not_a_forecast",
      },
    };
  }),

  sync: authedQuery.input(rangeInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const period = range(input.start, input.end);
    const connection = await getDb().query.connections.findFirst({
      where: and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "search_console")),
    });
    if (!connection) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Register a Search Console property in Data & sources before synchronizing" });
    const siteUrl = connection.externalAccountId;
    if (!siteUrl) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The Search Console connection needs its exact verified property URL or sc-domain identifier" });
    const [{ id: syncRunId }] = await getDb().insert(syncRuns).values({
      workspaceId: input.workspaceId,
      connectionId: connection.id,
      status: "running",
      message: "Search Console synchronization started",
    }).returning();
    try {
      const result = await fetchSearchConsoleMetrics({ siteUrl, start: period.start, end: period.end });
      const values = result.rows.map((row) => ({
        workspaceId: input.workspaceId,
        connectionId: connection.id,
        ...row,
        position: row.position.toFixed(3),
        source: "search_console",
      }));
      for (let index = 0; index < values.length; index += 200) {
        await getDb().insert(seoMetricsDaily).values(values.slice(index, index + 200)).onConflictDoUpdate({
          target: [seoMetricsDaily.workspaceId, seoMetricsDaily.date, seoMetricsDaily.query, seoMetricsDaily.page, seoMetricsDaily.country, seoMetricsDaily.device, seoMetricsDaily.source],
          set: {
            connectionId: connection.id,
            impressions: sql`excluded.impressions`,
            clicks: sql`excluded.clicks`,
            position: sql`excluded.position`,
            updatedAt: new Date(),
          },
        });
      }
      const message = `${result.rows.length} Search Console rows synchronized.${result.truncated ? " Google's 50,000-row daily detail ceiling was reached; use bulk export for exhaustive coverage." : ""}`;
      await getDb().update(syncRuns).set({ status: "completed", rowsRead: result.rows.length, rowsWritten: result.rows.length, message, completedAt: new Date() }).where(eq(syncRuns.id, syncRunId));
      await getDb().update(connections).set({ status: "connected", lastSyncAt: new Date(), config: { adapter: "search_console_v1", credentialStatus: "server_side" } }).where(eq(connections.id, connection.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.search_console_synchronized", entityType: "sync_run", entityId: syncRunId, metadata: { rows: result.rows.length, truncated: result.truncated } });
      return { status: "completed" as const, rows: result.rows.length, truncated: result.truncated, message };
    } catch (error) {
      const blocked = error instanceof ProviderConfigurationError;
      const message = error instanceof Error ? error.message : "Search Console synchronization failed";
      await getDb().update(syncRuns).set({ status: blocked ? "blocked" : "failed", message, completedAt: new Date() }).where(eq(syncRuns.id, syncRunId));
      return { status: blocked ? "blocked" as const : "failed" as const, rows: 0, truncated: false, message };
    }
  }),

  createProject: authedQuery.input(projectInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(seoProjects).values({
      workspaceId: input.workspaceId,
      ownerId: ctx.user.id,
      createdBy: ctx.user.id,
      title: input.title,
      targetQuery: input.targetQuery,
      targetPage: input.targetPage,
      audience: input.audience,
      searchIntent: input.searchIntent,
      status: "draft",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.project_created", entityType: "seo_project", entityId: id });
    return { id };
  }),

  saveProject: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    title: z.string().trim().min(3).max(240).optional(),
    targetQuery: z.string().trim().min(2).max(1000).optional(),
    targetPage: z.string().url().max(2000).optional(),
    audience: z.string().trim().min(5).max(3000).optional(),
    searchIntent: z.enum(["informational", "commercial", "transactional", "navigational"]).optional(),
    draft: z.string().trim().min(100).max(100_000).optional(),
    status: z.enum(["draft", "in_review", "archived"]).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findProject(input.workspaceId, input.projectId);
    if (input.status === "in_review") {
      const project = await findProject(input.workspaceId, input.projectId);
      if (!project.brief || !(input.draft ?? project.draft)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A brief and draft are required before review" });
    }
    await getDb().update(seoProjects).set({
      title: input.title,
      targetQuery: input.targetQuery,
      targetPage: input.targetPage,
      audience: input.audience,
      searchIntent: input.searchIntent,
      draft: input.draft,
      status: input.status,
      reviewedBy: input.status === "draft" ? null : undefined,
    }).where(and(eq(seoProjects.id, input.projectId), eq(seoProjects.workspaceId, input.workspaceId)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.project_saved", entityType: "seo_project", entityId: input.projectId, metadata: { status: input.status } });
    return { ok: true };
  }),

  generateContent: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    idempotencyKey: z.string().uuid(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    const db = getDb();
    const existing = await db.query.agentRuns.findFirst({
      where: and(eq(agentRuns.workspaceId, input.workspaceId), eq(agentRuns.idempotencyKey, input.idempotencyKey)),
    });
    if (existing) return { id: existing.id, status: existing.status, output: existing.output, modelId: existing.modelId, reused: true };
    const [{ id: runId }] = await db.insert(agentRuns).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user.id,
      kind: "ai_seo_content",
      status: "running",
      input: { projectId: input.projectId, targetQuery: project.targetQuery, targetPage: project.targetPage },
      idempotencyKey: input.idempotencyKey,
    }).returning();
    try {
      const period = range();
      const evidenceRows = await db.select().from(seoMetricsDaily)
        .where(and(eq(seoMetricsDaily.workspaceId, input.workspaceId), gte(seoMetricsDaily.date, period.start), lte(seoMetricsDaily.date, period.end)))
        .limit(10_000);
      const relevant = evidenceRows.filter((row) => row.page === project.targetPage || (project.targetQuery && row.query.toLowerCase() === project.targetQuery.toLowerCase())).slice(0, 100);
      const { defaultModelId } = await listModels();
      const result = await generateObject({
        model: kimiGw(defaultModelId),
        schema: contentSchema,
        system: "You are an evidence-bound SEO editor. Use only supplied Search Console, page-research and project evidence. Build a useful original brief and draft for the stated audience. Do not invent rankings, customer results, product claims, quotations, links or indexing status. Mark unsupported claims as evidence needed. The draft requires human review and is not publication-ready automatically.",
        prompt: JSON.stringify({ project: { title: project.title, targetQuery: project.targetQuery, targetPage: project.targetPage, audience: project.audience, searchIntent: project.searchIntent, inspection: project.inspection }, searchConsoleEvidence: relevant, period }),
      });
      const content = cleanAiText(result.object);
      const output = { ...content, evidenceTables: ["seo_metrics_daily", "user_supplied_project", "optional_page_research"], usage: result.usage };
      await db.update(seoProjects).set({
        brief: output,
        draft: content.draft,
        searchIntent: content.searchIntent,
        audience: content.audience,
        status: "in_review",
      }).where(and(eq(seoProjects.id, input.projectId), eq(seoProjects.workspaceId, input.workspaceId)));
      await db.update(agentRuns).set({ status: "completed", output, modelId: defaultModelId, completedAt: new Date() }).where(eq(agentRuns.id, runId));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.ai_content_completed", entityType: "agent_run", entityId: runId, metadata: { projectId: input.projectId, modelId: defaultModelId } });
      return { id: runId, status: "completed" as const, output, modelId: defaultModelId, reused: false };
    } catch (error) {
      const publicError = publicAiError(error);
      await db.update(agentRuns).set({ status: "failed", error: publicError.message, completedAt: new Date() }).where(eq(agentRuns.id, runId));
      throw publicError;
    }
  }),

  reviewProject: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    decision: z.enum(["approved", "published", "draft"]),
  })).mutation(async ({ ctx, input }) => {
    const project = await findProject(input.workspaceId, input.projectId);
    if (input.decision === "draft") {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      await getDb().update(seoProjects).set({ status: "draft", reviewedBy: null }).where(eq(seoProjects.id, project.id));
    } else {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (mustBeSomeoneElse(project.createdBy, ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace administrator must review SEO publication" });
      if (!project.brief || !project.draft) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A brief and draft are required before approval" });
      await getDb().update(seoProjects).set({
        status: input.decision,
        reviewedBy: ctx.user.id,
        publishedAt: input.decision === "published" ? new Date() : null,
      }).where(and(eq(seoProjects.id, project.id), eq(seoProjects.workspaceId, input.workspaceId)));
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `seo.project_${input.decision}`, entityType: "seo_project", entityId: project.id, metadata: { secondPersonReview: input.decision !== "draft" } });
    return { ok: true, status: input.decision };
  }),

  recordOutcomes: authedQuery.input(workspaceInput.extend({
    rows: z.array(z.object({
      date: isoDate,
      page: z.string().url().max(2000),
      conversions: z.number().nonnegative().max(1_000_000_000),
      revenue: z.number().nonnegative().max(1_000_000_000),
    })).min(1).max(5000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    for (let index = 0; index < input.rows.length; index += 250) {
      await getDb().insert(seoMetricsDaily).values(input.rows.slice(index, index + 250).map((row) => ({
        workspaceId: input.workspaceId,
        date: row.date,
        query: "",
        page: row.page,
        country: "ALL",
        device: "ALL",
        conversions: row.conversions.toFixed(2),
        revenue: row.revenue.toFixed(2),
        position: "0",
        source: "warehouse",
      }))).onConflictDoUpdate({
        target: [seoMetricsDaily.workspaceId, seoMetricsDaily.date, seoMetricsDaily.query, seoMetricsDaily.page, seoMetricsDaily.country, seoMetricsDaily.device, seoMetricsDaily.source],
        set: { conversions: sql`excluded.conversions`, revenue: sql`excluded.revenue`, updatedAt: new Date() },
      });
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.outcomes_imported", entityType: "seo_metrics", entityId: input.workspaceId, metadata: { rows: input.rows.length, source: "warehouse" } });
    return { ok: true, rows: input.rows.length };
  }),

  recordCost: authedQuery.input(workspaceInput.extend({
    projectId: z.number().int().positive(),
    date: isoDate,
    provider: z.string().trim().min(2).max(120),
    category: z.enum(["content", "ai_tool", "research", "distribution", "creator"]),
    amount: z.number().nonnegative().max(100_000_000),
    externalEventId: z.string().trim().min(3).max(255),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findProject(input.workspaceId, input.projectId);
    await getDb().insert(seoCostEvents).values({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      date: input.date,
      provider: input.provider,
      category: input.category,
      amount: input.amount.toFixed(2),
      externalEventId: input.externalEventId,
    }).onConflictDoUpdate({
      target: [seoCostEvents.workspaceId, seoCostEvents.externalEventId],
      set: { date: input.date, provider: input.provider, category: input.category, amount: input.amount.toFixed(2) },
    });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.cost_recorded", entityType: "seo_project", entityId: input.projectId, metadata: { amount: input.amount, category: input.category } });
    return { ok: true };
  }),

  inspectProject: authedQuery.input(workspaceInput.extend({ projectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    const connection = await getDb().query.connections.findFirst({ where: and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "search_console")) });
    if (!connection?.externalAccountId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure the verified Search Console property first" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const inspection = await inspectSearchConsoleUrl({ siteUrl: connection.externalAccountId, inspectionUrl: project.targetPage });
      await getDb().update(seoProjects).set({ inspection: { ...(project.inspection ?? {}), searchConsole: inspection, inspectedAt: new Date().toISOString() } }).where(eq(seoProjects.id, project.id));
      await recordSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Search Console", toolName: "search_console.inspect_url", status: "completed", toolInput: { projectId: project.id, page: project.targetPage }, output: { inspection }, externalCallMade });
      return { status: "completed" as const, inspection };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = error instanceof Error ? error.message : "URL inspection failed";
      await recordSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Search Console", toolName: "search_console.inspect_url", status, toolInput: { projectId: project.id, page: project.targetPage }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  researchProject: authedQuery.input(workspaceInput.extend({ projectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const project = await findProject(input.workspaceId, input.projectId);
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const research = await scrapeFirecrawlPage(project.targetPage);
      await getDb().update(seoProjects).set({ inspection: { ...(project.inspection ?? {}), firecrawl: research, researchedAt: new Date().toISOString() } }).where(eq(seoProjects.id, project.id));
      await recordSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Firecrawl", toolName: "firecrawl.scrape_brand", status: "completed", toolInput: { projectId: project.id, page: project.targetPage }, output: { characters: research.markdown.length, metadata: research.metadata }, externalCallMade });
      return { status: "completed" as const, research };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = error instanceof Error ? error.message : "Page research failed";
      await recordSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Firecrawl", toolName: "firecrawl.scrape_brand", status, toolInput: { projectId: project.id, page: project.targetPage }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),
});
