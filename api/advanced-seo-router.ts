import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { connections, scheduledJobs, seoCrawlPages, seoCrawlRuns, seoDeployments, seoEvidence, seoIssues, seoMetricsDaily, seoProjects, seoRecommendations, seoSites } from "@db/pg-schema";
import { clusterKeywords, seoCapabilityGuide } from "@contracts/advanced-seo";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { ProviderConfigurationError } from "./providers/http";
import { fetchGbpPerformance, fetchLocalMapSnapshot, fetchPageSpeedEvidence, fetchRenderedHtml, fetchSerpSnapshot, publishWordPressPage } from "./providers/advanced-seo";
import { inspectSearchConsoleUrl } from "./providers/search-console";
import { analyzeCrawlerLogs, compareRenderedHtml, fetchPublicResource } from "./seo/technical";
import { evidenceReference, findSeoSite, recordAdvancedSeoTool, refreshDecayRecommendations, runSeoAudit, storeSeoEvidence } from "./seo/service";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const siteInput = workspaceInput.extend({ siteId: z.number().int().positive() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Use a real ISO calendar date");
const httpUrl = z.string().url().max(2000).refine((value) => ["http:", "https:"].includes(new URL(value).protocol), "Use HTTP or HTTPS");
const observedAt = z.string().datetime({ offset: true });
const countryCode = z.string().regex(/^[A-Z]{2}$/);

function providerMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The provider operation failed";
}

function safeExternalUrl(value: string): string {
  const parsed = new URL(value);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("Evidence URLs must be public-style HTTP(S) URLs without embedded credentials");
  parsed.hash = "";
  return parsed.toString();
}

function csvRows(text: string): string[][] {
  if (text.length > 2_000_000) throw new Error("CSV imports are limited to 2 MB");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) { row.push(cell.trim()); cell = ""; }
    else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell.trim()); cell = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += character;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quoted field");
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const reviewSchema = z.object({
  externalId: z.string().trim().min(1).max(255),
  authorName: z.string().trim().max(160).optional(),
  rating: z.number().int().min(1).max(5),
  text: z.string().max(5000).default(""),
  reviewUrl: httpUrl.optional(),
  responseDraft: z.string().max(3000).optional(),
  responseStatus: z.enum(["not_started", "draft", "ready_for_manual_posting"]).default("not_started"),
});
const aiAnswerSchema = z.object({
  provider: z.string().trim().min(2).max(120),
  prompt: z.string().trim().min(3).max(3000),
  answerExcerpt: z.string().max(12_000).default(""),
  answerUrl: httpUrl.optional(),
  citations: z.array(z.object({ url: httpUrl, title: z.string().max(500).default("") })).max(50).default([]),
});
const localGridSchema = z.object({
  query: z.string().trim().min(2).max(500),
  gridPoint: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }),
  results: z.array(z.object({ observedPosition: z.number().int().positive().max(100), title: z.string().max(500), placeId: z.string().max(255).nullable().default(null) })).max(100),
});
const gbpSchema = z.object({ metric: z.string().min(2).max(120), timeSeries: z.array(z.record(z.string(), z.unknown())).max(500), locationName: z.string().regex(/^locations\/[A-Za-z0-9_-]+$/) });

export const advancedSeoRouter = createRouter({
  overview: publicQuery.input(siteInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const db = getDb();
    const [runs, pages, issues, evidence, deployments, recommendations, projects, metrics] = await Promise.all([
      db.select().from(seoCrawlRuns).where(and(eq(seoCrawlRuns.workspaceId, input.workspaceId), eq(seoCrawlRuns.siteId, input.siteId))).orderBy(desc(seoCrawlRuns.startedAt)).limit(25),
      db.select().from(seoCrawlPages).where(and(eq(seoCrawlPages.workspaceId, input.workspaceId), eq(seoCrawlPages.siteId, input.siteId))).orderBy(desc(seoCrawlPages.id)).limit(500),
      db.select().from(seoIssues).where(and(eq(seoIssues.workspaceId, input.workspaceId), eq(seoIssues.siteId, input.siteId))).orderBy(desc(seoIssues.lastSeenAt)).limit(500),
      db.select().from(seoEvidence).where(and(eq(seoEvidence.workspaceId, input.workspaceId), eq(seoEvidence.siteId, input.siteId))).orderBy(desc(seoEvidence.observedAt)).limit(1000),
      db.select().from(seoDeployments).where(and(eq(seoDeployments.workspaceId, input.workspaceId), eq(seoDeployments.siteId, input.siteId))).orderBy(desc(seoDeployments.createdAt)).limit(100),
      db.select().from(seoRecommendations).where(and(eq(seoRecommendations.workspaceId, input.workspaceId), eq(seoRecommendations.siteId, input.siteId))).orderBy(desc(seoRecommendations.updatedAt)).limit(500),
      db.select().from(seoProjects).where(eq(seoProjects.workspaceId, input.workspaceId)).orderBy(desc(seoProjects.updatedAt)).limit(100),
      db.select().from(seoMetricsDaily).where(eq(seoMetricsDaily.workspaceId, input.workspaceId)).orderBy(desc(seoMetricsDaily.date)).limit(20_000),
    ]);
    const latestRun = runs[0]?.id;
    const latestPages = pages.filter((page) => page.runId === latestRun);
    const serpQueries = evidence.filter((row) => row.kind === "serp_snapshot").flatMap((row) => {
      const payload = row.payload as { relatedSearches?: unknown };
      return Array.isArray(payload.relatedSearches) ? payload.relatedSearches.filter((value): value is string => typeof value === "string") : [];
    });
    const keywords = clusterKeywords([...metrics.map((row) => row.query).filter(Boolean), ...serpQueries].slice(0, 3000));
    const backlinks = evidence.filter((row) => row.kind === "backlink");
    const referringDomains = new Map<string, number>();
    for (const row of backlinks) {
      const payload = row.payload as { referringDomain?: unknown };
      if (typeof payload.referringDomain === "string") referringDomains.set(payload.referringDomain, (referringDomains.get(payload.referringDomain) ?? 0) + 1);
    }
    return {
      runs, pages: latestPages, issues, evidence, deployments, recommendations, projects, keywords,
      authority: { backlinks: backlinks.length, referringDomains: [...referringDomains.entries()].map(([domain, links]) => ({ domain, links })).sort((a, b) => b.links - a.links) },
      capabilityGuide: seoCapabilityGuide,
      limitations: {
        rankings: "Only observed provider/imported snapshots are shown; there is no universal rank or inferred keyword volume.",
        indexing: "Crawling, CMS acceptance, live-page verification and search-engine indexing are separate states.",
        ai: "AI crawler requests and answer citations are different observations; neither proves model training or future visibility.",
      },
    };
  }),

  saveSite: authedQuery.input(workspaceInput.extend({
    siteId: z.number().int().positive().optional(),
    name: z.string().trim().min(2).max(180),
    baseUrl: httpUrl,
    authorizationConfirmed: z.literal(true),
    maxPages: z.number().int().min(1).max(50).default(20),
    frequency: z.enum(["manual", "hourly", "daily", "weekly"]).default("manual"),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const parsed = new URL(input.baseUrl);
    parsed.hash = "";
    const baseUrl = parsed.toString();
    let site = input.siteId ? await findSeoSite(input.workspaceId, input.siteId) : null;
    if (site) {
      await getDb().update(seoSites).set({ name: input.name, baseUrl, maxPages: input.maxPages, authorizationConfirmed: true }).where(eq(seoSites.id, site.id));
    } else {
      [site] = await getDb().insert(seoSites).values({ workspaceId: input.workspaceId, name: input.name, baseUrl, authorizationConfirmed: true, maxPages: input.maxPages, createdBy: ctx.user.id }).returning();
    }
    let jobId = site.scheduleJobId;
    if (input.frequency === "manual") {
      if (jobId) await getDb().update(scheduledJobs).set({ enabled: false }).where(and(eq(scheduledJobs.id, jobId), eq(scheduledJobs.workspaceId, input.workspaceId)));
    } else if (jobId) {
      await getDb().update(scheduledJobs).set({ enabled: true, frequency: input.frequency, nextRunAt: new Date(), config: { siteId: site.id } }).where(and(eq(scheduledJobs.id, jobId), eq(scheduledJobs.workspaceId, input.workspaceId)));
    } else {
      const [job] = await getDb().insert(scheduledJobs).values({ workspaceId: input.workspaceId, createdBy: ctx.user.id, name: `${input.name} technical SEO audit`, kind: "seo_audit", frequency: input.frequency, nextRunAt: new Date(), config: { siteId: site.id }, enabled: true }).returning();
      jobId = job.id;
      await getDb().update(seoSites).set({ scheduleJobId: jobId }).where(eq(seoSites.id, site.id));
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.site_saved", entityType: "seo_site", entityId: site.id, metadata: { baseUrl, frequency: input.frequency, maxPages: input.maxPages } });
    return { siteId: site.id, scheduleJobId: jobId, frequency: input.frequency };
  }),

  listSites: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const sites = await getDb().select().from(seoSites).where(eq(seoSites.workspaceId, input.workspaceId)).orderBy(seoSites.name);
    const jobs = await getDb().select().from(scheduledJobs).where(and(eq(scheduledJobs.workspaceId, input.workspaceId), eq(scheduledJobs.kind, "seo_audit")));
    return sites.map((site) => ({ ...site, schedule: jobs.find((job) => job.id === site.scheduleJobId) ?? null }));
  }),

  runAudit: authedQuery.input(siteInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    return runSeoAudit({ workspaceId: input.workspaceId, siteId: input.siteId, actorId: ctx.user.id, trigger: "manual" });
  }),

  runPageSpeed: authedQuery.input(siteInput.extend({ url: httpUrl, strategy: z.enum(["mobile", "desktop"]).default("mobile") })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const site = await findSeoSite(input.workspaceId, input.siteId);
    if (new URL(input.url).origin !== new URL(site.baseUrl).origin) throw new TRPCError({ code: "FORBIDDEN", message: "PageSpeed audits are limited to the authorized site origin" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await fetchPageSpeedEvidence(input.url, input.strategy);
      const observed = result.lab.fetchTime ? new Date(result.lab.fetchTime) : new Date();
      const reference = evidenceReference(`lab-vitals-${input.strategy}`, { url: input.url, fetchTime: result.lab.fetchTime, score: result.lab.performanceScore });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "lab_vitals", source: "pagespeed", sourceReference: reference, observedAt: observed, externalCallMade: true, payload: { url: input.url, ...result.lab, limitation: result.limitation }, importedBy: ctx.user.id });
      if (result.field) await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "field_vitals", source: "pagespeed", sourceReference: `${reference}-field`, observedAt: observed, externalCallMade: true, payload: { url: input.url, ...result.field }, importedBy: ctx.user.id });
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "PageSpeed Insights", toolName: "seo.pagespeed", status: "completed", toolInput: { siteId: input.siteId, url: input.url, strategy: input.strategy }, output: { performanceScore: result.lab.performanceScore, fieldAvailable: result.field !== null }, externalCallMade });
      return { status: "completed" as const, ...result };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "PageSpeed Insights", toolName: "seo.pagespeed", status, toolInput: { siteId: input.siteId, url: input.url }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  renderPage: authedQuery.input(siteInput.extend({ url: httpUrl })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const site = await findSeoSite(input.workspaceId, input.siteId);
    if (new URL(input.url).origin !== new URL(site.baseUrl).origin) throw new TRPCError({ code: "FORBIDDEN", message: "Rendering analysis is limited to the authorized site origin" });
    let externalCallMade = false;
    try {
      const raw = await fetchPublicResource({ url: input.url, maxBytes: 1_000_000 });
      externalCallMade = true;
      const rendered = await fetchRenderedHtml(input.url);
      if (!rendered.html || rendered.html.length > 4_000_000) throw new Error("The renderer returned no usable bounded HTML");
      const comparison = compareRenderedHtml(raw.body, rendered.html, input.url);
      const reference = evidenceReference("rendered-comparison", { url: input.url, raw: comparison.rawSha256, rendered: comparison.renderedSha256 });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "rendered_comparison", source: "renderer", sourceReference: reference, observedAt: new Date(), externalCallMade: true, payload: { url: input.url, finalUrl: rendered.finalUrl ?? raw.finalUrl, ...comparison }, importedBy: ctx.user.id });
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Configured HTML renderer", toolName: "seo.render_compare", status: "completed", toolInput: { siteId: input.siteId, url: input.url }, output: { rawSha256: comparison.rawSha256, renderedSha256: comparison.renderedSha256, issueCount: comparison.issues.length }, externalCallMade });
      return { status: "completed" as const, comparison };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Configured HTML renderer", toolName: "seo.render_compare", status, toolInput: { siteId: input.siteId, url: input.url }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  importLogs: authedQuery.input(siteInput.extend({ text: z.string().min(1).max(5_000_000), observedAt })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const analysis = analyzeCrawlerLogs(input.text.split(/\r?\n/).filter(Boolean));
    const reference = evidenceReference("server-log", analysis);
    await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "server_log", source: "csv", sourceReference: reference, observedAt: new Date(input.observedAt), externalCallMade: false, payload: analysis, importedBy: ctx.user.id });
    if (analysis.ai.requests > 0) await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "ai_crawler_log", source: "csv", sourceReference: reference, observedAt: new Date(input.observedAt), externalCallMade: false, payload: analysis.ai, importedBy: ctx.user.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.server_logs_imported", entityType: "seo_site", entityId: input.siteId, metadata: { parsedLines: analysis.parsedLines, searchRequests: analysis.search.requests, aiRequests: analysis.ai.requests } });
    return analysis;
  }),

  researchSerp: authedQuery.input(siteInput.extend({ query: z.string().trim().min(2).max(500), location: z.string().trim().min(2).max(180), countryCode, device: z.enum(["desktop", "mobile"]).default("desktop") })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await fetchSerpSnapshot(input);
      const reference = evidenceReference("serp", { query: input.query, location: input.location, country: input.countryCode, device: input.device, metadata: result.searchMetadata });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "serp_snapshot", source: "serpapi", sourceReference: reference, observedAt: new Date(), externalCallMade: true, payload: result, importedBy: ctx.user.id });
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "SerpAPI", toolName: "seo.serp_snapshot", status: "completed", toolInput: { siteId: input.siteId, query: input.query, location: input.location, device: input.device }, output: { organicResults: result.organicResults.length, relatedSearches: result.relatedSearches.length }, externalCallMade });
      return { status: "completed" as const, result };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "SerpAPI", toolName: "seo.serp_snapshot", status, toolInput: { siteId: input.siteId, query: input.query }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  observeLocalGrid: authedQuery.input(siteInput.extend({ query: z.string().trim().min(2).max(500), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), zoom: z.number().min(1).max(21).default(14) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await fetchLocalMapSnapshot(input);
      const reference = evidenceReference("local-grid", { query: input.query, point: result.gridPoint, metadata: result.searchMetadata });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "local_grid", source: "serpapi", sourceReference: reference, observedAt: new Date(), externalCallMade: true, payload: result, importedBy: ctx.user.id });
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "SerpAPI Google Maps", toolName: "seo.local_grid", status: "completed", toolInput: { siteId: input.siteId, query: input.query, gridPoint: result.gridPoint }, output: { results: result.results.length }, externalCallMade });
      return { status: "completed" as const, result };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "SerpAPI Google Maps", toolName: "seo.local_grid", status, toolInput: { siteId: input.siteId, query: input.query }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  importBacklinks: authedQuery.input(siteInput.extend({ csv: z.string().min(1).max(2_000_000), observedAt })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const rows = csvRows(input.csv);
    if (rows.length < 2 || rows.length > 1001) throw new TRPCError({ code: "BAD_REQUEST", message: "Provide a header and 1 to 1,000 backlink rows" });
    const headers = rows[0]!.map((header) => header.toLowerCase().trim());
    const required = ["source_url", "target_url", "anchor"];
    if (required.some((name) => !headers.includes(name))) throw new TRPCError({ code: "BAD_REQUEST", message: "Required columns: source_url,target_url,anchor; optional: rel,observed_at" });
    let imported = 0;
    for (const cells of rows.slice(1)) {
      const get = (name: string) => cells[headers.indexOf(name)]?.trim() ?? "";
      try {
        const sourceUrl = safeExternalUrl(get("source_url"));
        const targetUrl = safeExternalUrl(get("target_url"));
        const anchor = get("anchor").slice(0, 500);
        const rel = get("rel").toLowerCase().slice(0, 100) || "not_recorded";
        const payload = { sourceUrl, targetUrl, anchor, rel, referringDomain: new URL(sourceUrl).hostname.toLowerCase(), firstObservedAt: get("observed_at") || input.observedAt };
        await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "backlink", source: "csv", sourceReference: evidenceReference("backlink", payload), observedAt: new Date(get("observed_at") || input.observedAt), externalCallMade: false, payload, importedBy: ctx.user.id });
        imported += 1;
      } catch (error) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Backlink row ${imported + 2} is invalid: ${providerMessage(error)}` });
      }
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.backlinks_imported", entityType: "seo_site", entityId: input.siteId, metadata: { rows: imported } });
    return { rows: imported, externalCallMade: false, message: "Imported observations are not independently verified live links and do not establish search-engine credit." };
  }),

  importObservation: authedQuery.input(siteInput.extend({ kind: z.enum(["review", "ai_answer", "local_grid", "gbp_performance"]), observedAt, payload: z.unknown() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const payload = input.kind === "review" ? reviewSchema.parse(input.payload)
      : input.kind === "ai_answer" ? aiAnswerSchema.parse(input.payload)
        : input.kind === "local_grid" ? localGridSchema.parse(input.payload) : gbpSchema.parse(input.payload);
    let normalized: Record<string, unknown> | unknown[];
    if (input.kind === "ai_answer") {
      const answer = payload as z.infer<typeof aiAnswerSchema>;
      normalized = { ...answer, citations: answer.citations.map((citation) => ({ ...citation, url: safeExternalUrl(citation.url) })) };
    } else normalized = payload;
    const reference = input.kind === "review" ? `review-${(payload as z.infer<typeof reviewSchema>).externalId}` : evidenceReference(input.kind, normalized);
    const row = await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: input.kind, source: input.kind === "gbp_performance" ? "google_business_profile" : "csv", sourceReference: reference, observedAt: new Date(input.observedAt), externalCallMade: false, payload: normalized, importedBy: ctx.user.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.observation_imported", entityType: "seo_evidence", entityId: row.id, metadata: { kind: input.kind, externalCallMade: false } });
    return { id: row.id, kind: input.kind, externalCallMade: false };
  }),

  saveReviewResponse: authedQuery.input(siteInput.extend({ evidenceId: z.number().int().positive(), responseDraft: z.string().trim().min(10).max(3000), ready: z.boolean().default(false) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const evidence = await getDb().query.seoEvidence.findFirst({ where: and(eq(seoEvidence.id, input.evidenceId), eq(seoEvidence.workspaceId, input.workspaceId), eq(seoEvidence.siteId, input.siteId), eq(seoEvidence.kind, "review")) });
    if (!evidence) throw new TRPCError({ code: "NOT_FOUND", message: "Imported review not found" });
    const previous = evidence.payload as z.infer<typeof reviewSchema>;
    const payload = { ...previous, responseDraft: input.responseDraft, responseStatus: input.ready ? "ready_for_manual_posting" as const : "draft" as const };
    await getDb().update(seoEvidence).set({ payload }).where(eq(seoEvidence.id, evidence.id));
    await getDb().insert(seoRecommendations).values({
      workspaceId: input.workspaceId, siteId: input.siteId, kind: "review_response", priority: previous.rating <= 3 ? "high" : "medium",
      title: `Review response: ${previous.externalId}`.slice(0, 240),
      rationale: input.ready ? "A person marked this response ready for manual posting. No review-provider publication was requested." : "A response draft is saved for human editing. No review-provider publication was requested.",
      status: input.ready ? "in_progress" : "open",
      evidence: { evidenceId: evidence.id, responseStatus: payload.responseStatus }, createdBy: ctx.user.id,
    }).onConflictDoUpdate({ target: [seoRecommendations.workspaceId, seoRecommendations.siteId, seoRecommendations.kind, seoRecommendations.url, seoRecommendations.title], set: { rationale: input.ready ? "Response ready for manual posting; no provider call made." : "Response draft saved; no provider call made.", status: input.ready ? "in_progress" : "open", evidence: { evidenceId: evidence.id, responseStatus: payload.responseStatus }, updatedAt: new Date() } });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.review_response_saved", entityType: "seo_evidence", entityId: evidence.id, metadata: { responseStatus: payload.responseStatus, externalCallMade: false } });
    return { status: payload.responseStatus, externalCallMade: false };
  }),

  prepareDigitalPr: authedQuery.input(siteInput.extend({ title: z.string().trim().min(3).max(240), angle: z.string().trim().min(10).max(2000), evidence: z.string().trim().min(10).max(3000), audience: z.string().trim().min(3).max(500), targets: z.array(z.string().trim().min(2).max(240)).min(1).max(30) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const payload = { title: input.title, angle: input.angle, supportingEvidence: input.evidence, audience: input.audience, targetPublications: input.targets, status: "prepared", externalCallMade: false, limitation: "No outreach was sent and no placement or backlink is promised." };
    const row = await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "digital_pr", source: "local", sourceReference: evidenceReference("digital-pr", payload), observedAt: new Date(), externalCallMade: false, payload, importedBy: ctx.user.id });
    await getDb().insert(seoRecommendations).values({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "digital_pr", priority: "medium", title: input.title, rationale: `Prepare a factual pitch for ${input.audience}. Verify every supporting claim and personalize outreach to the ${input.targets.length} named targets.`, evidence: { evidenceId: row.id, targets: input.targets }, dueDate: addUtcDays(toDateString(new Date()), 14), createdBy: ctx.user.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.digital_pr_prepared", entityType: "seo_evidence", entityId: row.id, metadata: { targets: input.targets.length, externalCallMade: false } });
    return { id: row.id, status: "prepared" as const, externalCallMade: false };
  }),

  prepareDeployment: authedQuery.input(siteInput.extend({ projectId: z.number().int().positive(), idempotencyKey: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const project = await getDb().query.seoProjects.findFirst({ where: and(eq(seoProjects.id, input.projectId), eq(seoProjects.workspaceId, input.workspaceId)) });
    if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "SEO project not found" });
    if (project.status !== "published" || !project.reviewedBy || (project.reviewedBy === project.createdBy && !project.selfApproved) || !project.draft) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A draft approved by a second workspace administrator is required before CMS deployment" });
    const [deployment] = await getDb().insert(seoDeployments).values({
      workspaceId: input.workspaceId, siteId: input.siteId, projectId: project.id, provider: "wordpress", status: "draft", idempotencyKey: input.idempotencyKey,
      requestedBy: ctx.user.id, reviewedBy: project.reviewedBy,
      requestPayload: { title: project.title, html: project.draft, approvedProjectStatus: project.status },
    }).onConflictDoNothing().returning();
    if (!deployment) {
      const existing = await getDb().query.seoDeployments.findFirst({ where: and(eq(seoDeployments.workspaceId, input.workspaceId), eq(seoDeployments.idempotencyKey, input.idempotencyKey)) });
      return { id: existing?.id, reused: true };
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.cms_deployment_prepared", entityType: "seo_deployment", entityId: deployment.id, metadata: { projectId: project.id, reviewedBy: project.reviewedBy } });
    return { id: deployment.id, reused: false };
  }),

  submitDeployment: authedQuery.input(siteInput.extend({ deploymentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const site = await findSeoSite(input.workspaceId, input.siteId);
    const deployment = await getDb().query.seoDeployments.findFirst({ where: and(eq(seoDeployments.id, input.deploymentId), eq(seoDeployments.workspaceId, input.workspaceId), eq(seoDeployments.siteId, input.siteId)) });
    if (!deployment || !["draft", "failed"].includes(deployment.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a prepared or deliberately retried failed deployment can be submitted" });
    if (!deployment.reviewedBy || (deployment.reviewedBy === deployment.requestedBy && !deployment.selfApproved)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Independent administrator approval is missing" });
    const request = deployment.requestPayload as { title?: unknown; html?: unknown };
    if (typeof request.title !== "string" || typeof request.html !== "string") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Deployment content is incomplete" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await publishWordPressPage({ siteUrl: site.baseUrl, title: request.title, html: request.html });
      await getDb().update(seoDeployments).set({ status: "published", externalId: result.externalId, targetUrl: result.link, providerResponse: result.response, submittedAt: new Date(), publishedAt: new Date(), error: "" }).where(eq(seoDeployments.id, deployment.id));
      await getDb().update(seoProjects).set({ publishedAt: new Date(), inspection: { cms: { provider: "wordpress", externalId: result.externalId, link: result.link, acceptedAt: new Date().toISOString(), indexingClaimed: false } } }).where(eq(seoProjects.id, deployment.projectId));
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "WordPress", toolName: "seo.wordpress_publish", status: "completed", toolInput: { deploymentId: deployment.id }, output: result.response, externalCallMade });
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.cms_deployment_accepted", entityType: "seo_deployment", entityId: deployment.id, metadata: { externalId: result.externalId, targetUrl: result.link } });
      return { status: "published" as const, targetUrl: result.link, message: "WordPress accepted the page. Live-page verification and search-engine indexing have not yet been established." };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const message = providerMessage(error);
      await getDb().update(seoDeployments).set({ status: "failed", submittedAt: new Date(), error: message }).where(eq(seoDeployments.id, deployment.id));
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "WordPress", toolName: "seo.wordpress_publish", status: error instanceof ProviderConfigurationError ? "blocked" : "failed", toolInput: { deploymentId: deployment.id }, output: { message }, externalCallMade });
      return { status: error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const, message };
    }
  }),

  verifyDeployment: authedQuery.input(siteInput.extend({ deploymentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const deployment = await getDb().query.seoDeployments.findFirst({ where: and(eq(seoDeployments.id, input.deploymentId), eq(seoDeployments.workspaceId, input.workspaceId), eq(seoDeployments.siteId, input.siteId)) });
    if (!deployment?.targetUrl || !["published", "verified"].includes(deployment.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A CMS-accepted target URL is required before verification" });
    const request = deployment.requestPayload as { title?: unknown; html?: unknown };
    try {
      const result = await fetchPublicResource({ url: deployment.targetUrl, maxBytes: 2_000_000 });
      if (!result.response.ok) throw new Error(`The deployed URL returned HTTP ${result.response.status}`);
      const title = typeof request.title === "string" ? request.title : "";
      const draftText = typeof request.html === "string" ? request.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
      const liveText = result.body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      const titleFound = title.length > 0 && liveText.toLowerCase().includes(title.toLowerCase());
      const probe = draftText.split(/(?<=[.!?])\s+/).find((sentence) => sentence.length >= 40)?.slice(0, 160) ?? draftText.slice(0, 80);
      const contentFound = probe.length >= 20 && liveText.toLowerCase().includes(probe.toLowerCase());
      if (!titleFound || !contentFound) throw new Error("The live page did not contain the approved title and a substantive approved-content probe; it remains unverified");
      const verification = { ...(deployment.verification ?? {}), livePage: { status: "verified", finalUrl: result.finalUrl, httpStatus: result.response.status, titleFound, contentFound, checkedAt: new Date().toISOString(), redirectChain: result.redirectChain }, indexing: "not_established" };
      await getDb().update(seoDeployments).set({ status: "verified", verification, verifiedAt: new Date(), error: "" }).where(eq(seoDeployments.id, deployment.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.live_deployment_verified", entityType: "seo_deployment", entityId: deployment.id, metadata: { targetUrl: deployment.targetUrl, titleFound, contentFound, indexingClaimed: false } });
      return { status: "verified" as const, verification, message: "The live page matched the approved content. This does not prove crawling or indexing by a search engine." };
    } catch (error) {
      const message = providerMessage(error);
      await getDb().update(seoDeployments).set({ error: message }).where(eq(seoDeployments.id, deployment.id));
      return { status: "failed" as const, message };
    }
  }),

  inspectDeployment: authedQuery.input(siteInput.extend({ deploymentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const deployment = await getDb().query.seoDeployments.findFirst({ where: and(eq(seoDeployments.id, input.deploymentId), eq(seoDeployments.workspaceId, input.workspaceId), eq(seoDeployments.siteId, input.siteId)) });
    if (!deployment?.targetUrl) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A CMS target URL is required before URL Inspection" });
    const connection = await getDb().query.connections.findFirst({ where: and(eq(connections.workspaceId, input.workspaceId), eq(connections.provider, "search_console")) });
    if (!connection?.externalAccountId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Configure the verified Search Console property first" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const inspection = await inspectSearchConsoleUrl({ siteUrl: connection.externalAccountId, inspectionUrl: deployment.targetUrl });
      const reference = evidenceReference("indexing-inspection", { deploymentId: deployment.id, inspection });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "indexing_inspection", source: "search_console", sourceReference: reference, observedAt: new Date(), externalCallMade: true, payload: { targetUrl: deployment.targetUrl, response: inspection, limitation: "URL Inspection reports Google's observed state for the inspected property. It is not an indexing request or a guarantee of future indexing." }, importedBy: ctx.user.id });
      await getDb().update(seoDeployments).set({ verification: { ...(deployment.verification ?? {}), searchConsoleInspection: inspection, inspectedAt: new Date().toISOString(), indexingRequestMade: false } }).where(eq(seoDeployments.id, deployment.id));
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Search Console URL Inspection", toolName: "seo.deployment_inspect", status: "completed", toolInput: { deploymentId: deployment.id, targetUrl: deployment.targetUrl }, output: { inspection }, externalCallMade });
      return { status: "completed" as const, inspection };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Search Console URL Inspection", toolName: "seo.deployment_inspect", status, toolInput: { deploymentId: deployment.id }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  syncGbp: authedQuery.input(siteInput.extend({ metric: z.enum(["WEBSITE_CLICKS", "CALL_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_MAPS"]), start: isoDate, end: isoDate })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    if (input.start > input.end || Date.parse(`${input.end}T00:00:00Z`) - Date.parse(`${input.start}T00:00:00Z`) > 92 * 86_400_000) throw new TRPCError({ code: "BAD_REQUEST", message: "Business Profile ranges must be chronological and no longer than 93 days" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await fetchGbpPerformance(input);
      const reference = evidenceReference("gbp-performance", { metric: input.metric, start: input.start, end: input.end, result });
      await storeSeoEvidence({ workspaceId: input.workspaceId, siteId: input.siteId, kind: "gbp_performance", source: "google_business_profile", sourceReference: reference, observedAt: new Date(), externalCallMade: true, payload: { metric: input.metric, start: input.start, end: input.end, response: result, limitation: "Provider-returned location performance only; not attributed revenue or universal local visibility." }, importedBy: ctx.user.id });
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Google Business Profile Performance", toolName: "seo.gbp_performance", status: "completed", toolInput: { siteId: input.siteId, metric: input.metric, start: input.start, end: input.end }, output: { persisted: true }, externalCallMade });
      return { status: "completed" as const, result };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = providerMessage(error);
      await recordAdvancedSeoTool({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Google Business Profile Performance", toolName: "seo.gbp_performance", status, toolInput: { siteId: input.siteId, metric: input.metric }, output: { message }, externalCallMade });
      return { status, message };
    }
  }),

  generateDecay: authedQuery.input(siteInput.extend({ recentStart: isoDate.optional(), recentEnd: isoDate.optional() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSeoSite(input.workspaceId, input.siteId);
    const result = await refreshDecayRecommendations(input.workspaceId, input.siteId, ctx.user.id, input.recentStart && input.recentEnd ? { recentStart: input.recentStart, recentEnd: input.recentEnd } : undefined);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.content_decay_assessed", entityType: "seo_site", entityId: input.siteId, metadata: { recommendations: result.recommendations, periods: result.periods } });
    return result;
  }),

  updateRecommendation: authedQuery.input(siteInput.extend({ recommendationId: z.number().int().positive(), status: z.enum(["open", "in_progress", "completed", "dismissed", "insufficient_data"]) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const result = await getDb().update(seoRecommendations).set({ status: input.status }).where(and(eq(seoRecommendations.id, input.recommendationId), eq(seoRecommendations.workspaceId, input.workspaceId), eq(seoRecommendations.siteId, input.siteId)));
    if (!result.rowCount) throw new TRPCError({ code: "NOT_FOUND", message: "Recommendation not found" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.recommendation_updated", entityType: "seo_recommendation", entityId: input.recommendationId, metadata: { status: input.status } });
    return { ok: true };
  }),

  updateIssue: authedQuery.input(siteInput.extend({ issueId: z.number().int().positive(), status: z.enum(["open", "resolved", "dismissed"]) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const result = await getDb().update(seoIssues).set({ status: input.status }).where(and(eq(seoIssues.id, input.issueId), eq(seoIssues.workspaceId, input.workspaceId), eq(seoIssues.siteId, input.siteId)));
    if (!result.rowCount) throw new TRPCError({ code: "NOT_FOUND", message: "SEO issue not found" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "seo.issue_updated", entityType: "seo_issue", entityId: input.issueId, metadata: { status: input.status } });
    return { ok: true };
  }),
});
