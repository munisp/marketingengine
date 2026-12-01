import { createHash } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { generateText } from "ai";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  enrichmentGrids,
  enrichmentValues,
  intelligenceObservations,
  prospects,
  scheduledJobs,
  toolRuns,
} from "@db/pg-schema";
import { createKimiGateway, listModels } from "./ai-client";
import { measureBrandVisibility, sanitizedBusinessValue } from "./intelligence-engine";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { enrichApolloPerson } from "./providers/growth";
import { requestProviderJson } from "./providers/http";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const jsonRecord = z.record(z.string(), z.unknown()).refine(value => JSON.stringify(value).length <= 200_000, "Evidence must not exceed 200 KB");
const observationKind = z.enum(["competitor_ad", "ai_visibility", "competitive_seo"]);
const gridColumn = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_.-]{0,79}$/),
  label: z.string().trim().min(1).max(120),
  source: z.enum(["manual", "apollo"]),
  prompt: z.string().trim().max(1000).optional(),
}).refine(column => !/phone|personal.?email|home.?address|password|token|secret/i.test(column.key), "Sensitive personal or credential columns are not allowed");

function valueAtPath(value: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value);
}

export const intelligenceRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [observations, grids, values, prospectRows, jobs] = await Promise.all([
      db.select().from(intelligenceObservations).where(eq(intelligenceObservations.workspaceId, input.workspaceId)).orderBy(desc(intelligenceObservations.observedAt), desc(intelligenceObservations.id)).limit(200),
      db.select().from(enrichmentGrids).where(eq(enrichmentGrids.workspaceId, input.workspaceId)).orderBy(desc(enrichmentGrids.createdAt)).limit(50),
      db.select().from(enrichmentValues).where(eq(enrichmentValues.workspaceId, input.workspaceId)).orderBy(desc(enrichmentValues.updatedAt)).limit(2000),
      db.select({ id: prospects.id, fullName: prospects.fullName, company: prospects.company, profileUrl: prospects.profileUrl, status: prospects.status, permissionBasis: prospects.permissionBasis }).from(prospects).where(eq(prospects.workspaceId, input.workspaceId)).orderBy(desc(prospects.updatedAt)).limit(200),
      db.select().from(scheduledJobs).where(and(eq(scheduledJobs.workspaceId, input.workspaceId), eq(scheduledJobs.kind, "intelligence_observation"))).orderBy(desc(scheduledJobs.createdAt)),
    ]);
    return { observations, grids, values, prospects: prospectRows, observationJobs: jobs };
  }),

  recordObservation: authedQuery.input(workspaceInput.extend({
    kind: observationKind,
    subject: z.string().trim().min(1).max(500),
    source: z.string().trim().min(2).max(80),
    sourceReference: z.string().trim().min(1).max(500),
    observedAt: z.string().datetime(),
    query: z.string().trim().max(4000).optional(),
    metrics: jsonRecord.default({}),
    evidence: jsonRecord.default({}),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const evidence = sanitizedBusinessValue(input.evidence) as Record<string, unknown>;
    const metrics = sanitizedBusinessValue(input.metrics) as Record<string, unknown>;
    const [inserted] = await getDb().insert(intelligenceObservations).values({
      workspaceId: input.workspaceId,
      kind: input.kind,
      subject: input.subject,
      source: input.source,
      sourceReference: input.sourceReference,
      observedAt: new Date(input.observedAt),
      query: input.query ?? null,
      metrics,
      evidence,
      evidenceHash: createHash("sha256").update(JSON.stringify({ metrics, evidence })).digest("hex"),
      externalCallMade: false,
      importedBy: ctx.user.id,
    }).onConflictDoNothing().returning();
    const id = inserted?.id ?? null;
    return { id, imported: id !== null, externalCallMade: false, note: id !== null ? "Dated observation stored as import evidence, not live-provider acceptance." : "This source observation was already stored; its immutable evidence was not changed." };
  }),

  scheduleObservation: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    kind: observationKind,
    frequency: z.enum(["daily", "weekly"]),
    subject: z.string().trim().min(1).max(500),
    query: z.string().trim().min(3).max(4000),
    connectionId: z.number().int().positive().optional(),
    brandDomain: z.string().trim().max(255).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(scheduledJobs).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user.id,
      name: input.name,
      kind: "intelligence_observation",
      frequency: input.frequency,
      nextRunAt: new Date(Date.now() + (input.frequency === "daily" ? 86_400_000 : 604_800_000)),
      config: { kind: input.kind, subject: input.subject, query: input.query, connectionId: input.connectionId, brandDomain: input.brandDomain },
    }).returning();
    return { id, status: "scheduled", note: input.kind === "ai_visibility" ? "The scheduled runner uses the configured Kimi model once per run and never auto-retries a billed inference." : input.kind === "competitor_ad" ? "The scheduled runner requires the selected tenant-owned Meta connection and never auto-retries provider calls." : "Competitive SEO scheduling records blocked/action-required evidence until a supported live SEO provider is configured; manual dated imports remain available." };
  }),

  measureAiVisibility: authedQuery.input(workspaceInput.extend({
    brand: z.string().trim().min(1).max(500),
    prompt: z.string().trim().min(3).max(4000),
    brandDomain: z.string().trim().max(255).optional(),
    idempotencyKey: z.string().trim().min(8).max(180).regex(/^[A-Za-z0-9_.:-]+$/),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const sourceReference = `kimi:${input.idempotencyKey}`;
    const existing = await getDb().query.intelligenceObservations.findFirst({ where: and(eq(intelligenceObservations.workspaceId, input.workspaceId), eq(intelligenceObservations.kind, "ai_visibility"), eq(intelligenceObservations.sourceReference, sourceReference)) });
    if (existing) return { observation: existing, idempotent: true };
    let externalCallMade = false;
    try {
      const { defaultModelId } = await listModels();
      externalCallMade = true;
      const result = await generateText({
        model: createKimiGateway()(defaultModelId),
        prompt: input.prompt,
        maxOutputTokens: 1200,
        providerOptions: { "kimi-gw": { max_completion_tokens: 1200 } },
      });
      const metrics = measureBrandVisibility(input.brand, result.text, input.brandDomain);
      const [observation] = await getDb().insert(intelligenceObservations).values({
        workspaceId: input.workspaceId,
        kind: "ai_visibility",
        subject: input.brand,
        source: "kimi",
        sourceReference,
        observedAt: new Date(),
        query: input.prompt,
        metrics: metrics as unknown as Record<string, unknown>,
        evidence: { responseExcerpt: result.text.slice(0, 20_000), model: defaultModelId, usage: result.usage },
        evidenceHash: createHash("sha256").update(result.text).digest("hex"),
        externalCallMade: true,
        importedBy: ctx.user.id,
      }).returning();
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Kimi", toolName: "intelligence.ai_visibility", status: "completed", input: { idempotencyKey: input.idempotencyKey, brand: input.brand }, output: { observationId: observation.id, metrics }, externalCallMade: true, cost: null, costSemantics: "unpriced", evidence: { usage: result.usage, providerCostReported: false }, completedAt: new Date() });
      return { observation, idempotent: false };
    } catch (error) {
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Kimi", toolName: "intelligence.ai_visibility", status: "failed", input: { idempotencyKey: input.idempotencyKey, brand: input.brand }, output: { message: error instanceof Error ? error.message.slice(0, 1000) : "Model request failed", automaticRetry: false }, externalCallMade, cost: null, costSemantics: "unpriced", completedAt: new Date() });
      throw new TRPCError({ code: "BAD_GATEWAY", message: `${error instanceof Error ? error.message : "The model request failed"} No automatic retry was made.` });
    }
  }),

  fetchCompetitorAds: authedQuery.input(workspaceInput.extend({
    connectionId: z.number().int().positive(),
    searchTerms: z.string().trim().min(2).max(300),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const { connection, secret } = await requireTenantSecret(input.workspaceId, input.connectionId);
    if (connection.provider !== "meta" || !secret.accessToken) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Select a Meta connection with an access token authorized for the Ad Library API" });
    const version = process.env.META_API_VERSION?.trim() || "v25.0";
    let externalCallMade = false;
    try {
      const query = new URLSearchParams({
        search_terms: input.searchTerms,
        ad_reached_countries: "['ALL']",
        ad_active_status: "ALL",
        fields: "id,page_name,ad_creative_body,ad_delivery_start_time,ad_snapshot_url,publisher_platforms",
        limit: "100",
      });
      const result = await requestProviderJson<{ data?: Array<Record<string, unknown>> }>({
        provider: "meta_ad_library",
        onExternalCall: () => { externalCallMade = true; },
        url: `https://graph.facebook.com/${version}/ads_archive?${query}`,
        headers: { authorization: `Bearer ${secret.accessToken}` },
        maxBytes: 5_000_000,
      });
      let imported = 0;
      for (const ad of (result.data ?? []).slice(0, 100)) {
        if (typeof ad.id !== "string") continue;
        const evidence = sanitizedBusinessValue(ad) as Record<string, unknown>;
        const inserted = await getDb().insert(intelligenceObservations).values({
          workspaceId: input.workspaceId,
          kind: "competitor_ad",
          subject: typeof ad.page_name === "string" ? ad.page_name.slice(0, 500) : input.searchTerms,
          source: "meta_ad_library",
          sourceReference: ad.id,
          observedAt: typeof ad.ad_delivery_start_time === "string" && !Number.isNaN(Date.parse(ad.ad_delivery_start_time)) ? new Date(ad.ad_delivery_start_time) : new Date(),
          query: input.searchTerms,
          metrics: { publisherPlatforms: ad.publisher_platforms ?? [] },
          evidence,
          evidenceHash: createHash("sha256").update(JSON.stringify(evidence)).digest("hex"),
          externalCallMade: true,
          importedBy: ctx.user.id,
        }).onConflictDoNothing().returning();
        if (inserted.length) imported += 1;
      }
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Meta", toolName: "intelligence.competitor_ads", status: "completed", input: { connectionId: input.connectionId, searchTerms: input.searchTerms }, output: { returned: result.data?.length ?? 0, imported }, externalCallMade: true, cost: null, costSemantics: "unpriced", completedAt: new Date() });
      return { returned: result.data?.length ?? 0, imported, externalCallMade: true };
    } catch (error) {
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Meta", toolName: "intelligence.competitor_ads", status: "failed", input: { connectionId: input.connectionId, searchTerms: input.searchTerms }, output: { message: error instanceof Error ? error.message.slice(0, 1000) : "Ad Library request failed", automaticRetry: false }, externalCallMade, cost: null, costSemantics: "unpriced", completedAt: new Date() });
      throw error;
    }
  }),

  createGrid: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    columns: z.array(gridColumn).min(1).max(30),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (new Set(input.columns.map(column => column.key)).size !== input.columns.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Column keys must be unique" });
    const [grid] = await getDb().insert(enrichmentGrids).values({ workspaceId: input.workspaceId, name: input.name, columns: input.columns, createdBy: ctx.user.id }).returning();
    return grid;
  }),

  setCell: authedQuery.input(workspaceInput.extend({
    gridId: z.number().int().positive(), prospectId: z.number().int().positive(), columnKey: z.string().max(80), value: z.unknown(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const [grid, prospect] = await Promise.all([
      db.query.enrichmentGrids.findFirst({ where: and(eq(enrichmentGrids.workspaceId, input.workspaceId), eq(enrichmentGrids.id, input.gridId)) }),
      db.query.prospects.findFirst({ where: and(eq(prospects.workspaceId, input.workspaceId), eq(prospects.id, input.prospectId)) }),
    ]);
    if (!grid || !prospect || !grid.columns.some(column => column.key === input.columnKey)) throw new TRPCError({ code: "NOT_FOUND", message: "Grid coordinate not found in this workspace" });
    const status = ["unsubscribed", "archived"].includes(prospect.status) ? "suppressed" : "completed";
    const [cell] = await db.insert(enrichmentValues).values({ workspaceId: input.workspaceId, gridId: input.gridId, prospectId: input.prospectId, columnKey: input.columnKey, value: sanitizedBusinessValue(input.value), status, evidence: { source: "manual", personalContactRevelation: false }, updatedBy: ctx.user.id }).onConflictDoUpdate({ target: [enrichmentValues.workspaceId, enrichmentValues.gridId, enrichmentValues.prospectId, enrichmentValues.columnKey], set: { value: sanitizedBusinessValue(input.value), status, evidence: { source: "manual", personalContactRevelation: false }, updatedBy: ctx.user.id, updatedAt: new Date() } }).returning();
    return cell;
  }),

  enrichColumn: authedQuery.input(workspaceInput.extend({
    gridId: z.number().int().positive(), columnKey: z.string().max(80), prospectIds: z.array(z.number().int().positive()).min(1).max(25),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const grid = await db.query.enrichmentGrids.findFirst({ where: and(eq(enrichmentGrids.workspaceId, input.workspaceId), eq(enrichmentGrids.id, input.gridId)) });
    const column = grid?.columns.find(item => item.key === input.columnKey);
    if (!grid || !column || column.source !== "apollo") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Select an Apollo-backed grid column" });
    const rows = await db.select().from(prospects).where(and(eq(prospects.workspaceId, input.workspaceId), inArray(prospects.id, input.prospectIds)));
    const results: Array<{ prospectId: number; status: string }> = [];
    for (const prospect of rows) {
      if (["unsubscribed", "archived"].includes(prospect.status)) {
        await db.insert(enrichmentValues).values({ workspaceId: input.workspaceId, gridId: grid.id, prospectId: prospect.id, columnKey: column.key, status: "suppressed", evidence: { reason: "prospect_not_enrichable" }, updatedBy: ctx.user.id }).onConflictDoUpdate({ target: [enrichmentValues.workspaceId, enrichmentValues.gridId, enrichmentValues.prospectId, enrichmentValues.columnKey], set: { status: "suppressed", updatedAt: new Date() } });
        results.push({ prospectId: prospect.id, status: "suppressed" });
        continue;
      }
      let externalCallMade = false;
      try {
        const result = await enrichApolloPerson({ fullName: prospect.fullName, profileUrl: prospect.profileUrl, company: prospect.company });
        externalCallMade = true;
        const person = sanitizedBusinessValue(result.person) as Record<string, unknown>;
        const value = sanitizedBusinessValue(valueAtPath(person, column.key) ?? null);
        await db.insert(enrichmentValues).values({ workspaceId: input.workspaceId, gridId: grid.id, prospectId: prospect.id, columnKey: column.key, value, status: "completed", evidence: { provider: "apollo", externalRunId: result.externalRunId, personalContactRevelation: false, externalCallMade: true }, updatedBy: ctx.user.id }).onConflictDoUpdate({ target: [enrichmentValues.workspaceId, enrichmentValues.gridId, enrichmentValues.prospectId, enrichmentValues.columnKey], set: { value, status: "completed", evidence: { provider: "apollo", externalRunId: result.externalRunId, personalContactRevelation: false, externalCallMade: true }, updatedBy: ctx.user.id, updatedAt: new Date() } });
        await db.insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Apollo", toolName: "enrichment.grid_column", status: "completed", input: { gridId: grid.id, prospectId: prospect.id, columnKey: column.key }, output: { externalRunId: result.externalRunId }, externalCallMade: true, cost: null, costSemantics: "unpriced", completedAt: new Date() });
        results.push({ prospectId: prospect.id, status: "completed" });
      } catch (error) {
        await db.insert(enrichmentValues).values({ workspaceId: input.workspaceId, gridId: grid.id, prospectId: prospect.id, columnKey: column.key, status: "failed", evidence: { message: error instanceof Error ? error.message.slice(0, 1000) : "Enrichment failed", externalCallMade, automaticRetry: false }, updatedBy: ctx.user.id }).onConflictDoUpdate({ target: [enrichmentValues.workspaceId, enrichmentValues.gridId, enrichmentValues.prospectId, enrichmentValues.columnKey], set: { status: "failed", evidence: { message: error instanceof Error ? error.message.slice(0, 1000) : "Enrichment failed", externalCallMade, automaticRetry: false }, updatedAt: new Date() } });
        results.push({ prospectId: prospect.id, status: "failed" });
      }
    }
    return { results, selected: rows.length, automaticRetries: 0 };
  }),
});
