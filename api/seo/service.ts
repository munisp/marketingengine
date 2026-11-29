import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { seoCrawlPages, seoCrawlRuns, seoEvidence, seoIssues, seoMetricsDaily, seoRecommendations, seoSites, toolRuns } from "@db/pg-schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { assessContentDecay, decayTitle, type SeoEvidenceKind, type SeoEvidenceSource, type SeoIssue } from "@contracts/advanced-seo";
import { getDb } from "../queries/connection";
import { recordAudit } from "../audit";
import { crawlAuthorizedSite } from "./technical";

export async function findSeoSite(workspaceId: number, siteId: number) {
  const site = await getDb().query.seoSites.findFirst({ where: and(eq(seoSites.id, siteId), eq(seoSites.workspaceId, workspaceId)) });
  if (!site) throw new TRPCError({ code: "NOT_FOUND", message: "SEO site not found in this workspace" });
  return site;
}

export async function recordAdvancedSeoTool(input: {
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

function pagePayload(page: Awaited<ReturnType<typeof crawlAuthorizedSite>>["pages"][number]): Record<string, unknown> {
  return {
    links: page.links.slice(0, 500),
    headings: page.headings.slice(0, 100),
    hreflang: page.hreflang,
    imageCount: page.images.length,
    structuredData: page.structuredData,
    generatedJsonLd: page.generatedJsonLd,
    redirectChain: page.redirectChain,
    textCharacters: page.contentText.length,
  };
}

async function persistIssues(input: { workspaceId: number; siteId: number; runId: number; issues: SeoIssue[] }) {
  const db = getDb();
  const unique = new Map<string, SeoIssue>();
  for (const issue of input.issues) unique.set(`${issue.url}\0${issue.code}`, issue);
  for (const issue of unique.values()) {
    await db.insert(seoIssues).values({
      workspaceId: input.workspaceId,
      siteId: input.siteId,
      runId: input.runId,
      url: issue.url,
      code: issue.code,
      severity: issue.severity,
      message: issue.message,
      evidence: issue.evidence ?? {},
      status: "open",
    }).onConflictDoUpdate({
      target: [seoIssues.workspaceId, seoIssues.siteId, seoIssues.url, seoIssues.code],
      set: { runId: input.runId, severity: issue.severity, message: issue.message, evidence: issue.evidence ?? {}, status: "open", lastSeenAt: new Date() },
    });
  }
  await db.update(seoIssues).set({ status: "resolved", lastSeenAt: new Date() })
    .where(and(eq(seoIssues.workspaceId, input.workspaceId), eq(seoIssues.siteId, input.siteId), eq(seoIssues.status, "open"), sql`${seoIssues.runId} <> ${input.runId}`));
}

export async function refreshDecayRecommendations(workspaceId: number, siteId: number, actorId: number | null, dates?: { recentStart: string; recentEnd: string }) {
  const recentEnd = dates?.recentEnd ?? addUtcDays(toDateString(new Date()), -2);
  const recentStart = dates?.recentStart ?? addUtcDays(recentEnd, -27);
  const previousEnd = addUtcDays(recentStart, -1);
  const previousStart = addUtcDays(previousEnd, -27);
  const metrics = await getDb().select().from(seoMetricsDaily)
    .where(and(eq(seoMetricsDaily.workspaceId, workspaceId), sql`${seoMetricsDaily.date} >= ${previousStart}`, sql`${seoMetricsDaily.date} <= ${recentEnd}`))
    .limit(60_000);
  const site = await findSeoSite(workspaceId, siteId);
  const siteOrigin = new URL(site.baseUrl).origin;
  const relevant = metrics.filter((row) => {
    try { return new URL(row.page).origin === siteOrigin; } catch { return false; }
  }).map((row) => ({ date: row.date, page: row.page, impressions: row.impressions, clicks: row.clicks, position: Number(row.position) }));
  const assessments = assessContentDecay({ rows: relevant, recentStart, recentEnd, previousStart, previousEnd });
  const actionable = assessments.filter((assessment) => assessment.state !== "stable");
  for (const assessment of actionable) {
    const decay = assessment.state === "decay_detected";
    const title = decayTitle(assessment);
    const rationale = decay
      ? `The equivalent ${recentStart}–${recentEnd} and ${previousStart}–${previousEnd} windows show ${assessment.reason.replaceAll("_", " ")}. Clicks changed ${assessment.clickChangePercent?.toFixed(1) ?? "n/a"}%, impressions changed ${assessment.impressionChangePercent?.toFixed(1) ?? "n/a"}%, and impression-weighted position changed ${assessment.positionChange?.toFixed(2) ?? "n/a"}. This is not causal attribution.`
      : `There is not enough equivalent-period evidence for a refresh recommendation. At least 100 previous impressions and observations in both windows are required.`;
    await getDb().insert(seoRecommendations).values({
      workspaceId: workspaceId,
      siteId,
      url: assessment.page,
      kind: "content_decay",
      status: decay ? "open" : "insufficient_data",
      priority: decay ? "high" : "low",
      title,
      rationale,
      evidence: { ...assessment, periods: { recentStart, recentEnd, previousStart, previousEnd }, method: "equivalent_period_search_console_comparison" },
      dueDate: decay ? addUtcDays(toDateString(new Date()), 7) : null,
      createdBy: actorId,
    }).onConflictDoUpdate({
      target: [seoRecommendations.workspaceId, seoRecommendations.siteId, seoRecommendations.kind, seoRecommendations.url, seoRecommendations.title],
      set: { status: decay ? "open" : "insufficient_data", priority: decay ? "high" : "low", rationale, evidence: { ...assessment, periods: { recentStart, recentEnd, previousStart, previousEnd }, method: "equivalent_period_search_console_comparison" }, updatedAt: new Date() },
    });
  }
  return { assessments, recommendations: actionable.length, periods: { recentStart, recentEnd, previousStart, previousEnd } };
}

export async function runSeoAudit(input: { workspaceId: number; siteId: number; actorId: number | null; trigger: "manual" | "scheduled" | "deployment" }) {
  const site = await findSeoSite(input.workspaceId, input.siteId);
  const [run] = await getDb().insert(seoCrawlRuns).values({
    workspaceId: input.workspaceId,
    siteId: site.id,
    triggerType: input.trigger,
    status: "running",
    maxPages: site.maxPages,
    createdBy: input.actorId,
  }).returning();
  try {
    const result = await crawlAuthorizedSite(site.baseUrl, { maxPages: site.maxPages });
    for (const page of result.pages) {
      await getDb().insert(seoCrawlPages).values({
        workspaceId: input.workspaceId,
        siteId: site.id,
        runId: run.id,
        url: page.url,
        finalUrl: page.finalUrl,
        depth: page.depth,
        httpStatus: page.httpStatus,
        responseMs: page.responseMs,
        bytesRead: page.bytesRead,
        title: page.title,
        metaDescription: page.metaDescription,
        canonical: page.canonical,
        robots: page.robots,
        language: page.language,
        rawSha256: page.rawSha256,
        payload: pagePayload(page),
      }).onConflictDoUpdate({ target: [seoCrawlPages.runId, seoCrawlPages.url], set: { payload: pagePayload(page), httpStatus: page.httpStatus } });
    }
    await persistIssues({ workspaceId: input.workspaceId, siteId: site.id, runId: run.id, issues: result.issues });
    await getDb().update(seoCrawlRuns).set({ status: "completed", pagesCrawled: result.pages.length, bytesRead: result.bytesRead, completedAt: new Date() }).where(eq(seoCrawlRuns.id, run.id));
    const decay = await refreshDecayRecommendations(input.workspaceId, site.id, input.actorId);
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId ?? site.createdBy, action: "seo.technical_audit_completed", entityType: "seo_crawl_run", entityId: run.id, metadata: { pages: result.pages.length, issues: result.issues.length, bytes: result.bytesRead, truncated: result.truncated, trigger: input.trigger } });
    return { runId: run.id, status: "completed" as const, pages: result.pages.length, issues: result.issues.length, bytesRead: result.bytesRead, truncated: result.truncated, decayRecommendations: decay.recommendations };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Technical audit failed";
    await getDb().update(seoCrawlRuns).set({ status: "failed", error: message, completedAt: new Date() }).where(eq(seoCrawlRuns.id, run.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId ?? site.createdBy, action: "seo.technical_audit_failed", entityType: "seo_crawl_run", entityId: run.id, metadata: { message, trigger: input.trigger } });
    return { runId: run.id, status: "failed" as const, message };
  }
}

export function evidenceReference(kind: string, payload: unknown): string {
  return `${kind}-${createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 32)}`;
}

export async function storeSeoEvidence(input: {
  workspaceId: number;
  siteId: number;
  kind: SeoEvidenceKind;
  source: SeoEvidenceSource;
  sourceReference: string;
  observedAt: Date;
  externalCallMade: boolean;
  payload: Record<string, unknown> | unknown[];
  importedBy: number | null;
}) {
  const [row] = await getDb().insert(seoEvidence).values(input).onConflictDoUpdate({
    target: [seoEvidence.workspaceId, seoEvidence.siteId, seoEvidence.kind, seoEvidence.source, seoEvidence.sourceReference],
    set: { observedAt: input.observedAt, externalCallMade: input.externalCallMade, payload: input.payload, importedBy: input.importedBy },
  }).returning();
  return row;
}
