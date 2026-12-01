import { and, desc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { campaigns, connections, dashboards, toolRuns } from "@db/pg-schema";
import { toolCatalog, warehouseSchema } from "@contracts/catalog";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getAnalytics } from "./analytics";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { fetchGoogleSearchTerms, fetchMetaInsights } from "./providers/ads";
import { ProviderConfigurationError, ProviderRequestError } from "./providers/http";

const providerReadInput = z.object({
  connectionId: z.number().int().positive(),
  campaignId: z.number().int().positive().optional(),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const dedicatedWorkflows: Record<string, string> = {
  "kimi.performance_analysis": "agent.run with kind=performance_analysis",
  "kimi.static_concepts": "agent.run with kind=static_concepts",
  "kimi.creative_director": "agent.run with kind=creative_director",
  "csv.import_metrics": "data.importCsv",
  "storage.put_asset": "storage.upload",
  "storage.get_asset": "storage.url",
  "runtime.schedule": "data.createJob",
  "meta.update_budget": "/approvals — create, independently review, then execute a budget proposal",
  "google_ads.mutate": "/approvals — create, independently review, then execute a campaign proposal",
  "kie.generate_image": "/video — approved storyboard and image production run",
  "kie.generate_avatar": "/video — approved storyboard and avatar production run",
  "elevenlabs.text_to_speech": "/video — approved storyboard and voice production run",
  "fal.transcribe": "/video — source-asset transcription run",
  "tesseract.motion_edit": "/video — source-asset motion-edit run",
  "apollo.enrich_people": "/growth — permissioned engager enrichment",
  "resend.send_email": "/growth — independently approved outbound message",
  "firecrawl.scrape_brand": "/seo — content-project research",
};

export const toolRouter = createRouter({
  catalog: publicQuery.query(() => ({ tools: toolCatalog })),

  runs: publicQuery.input(z.object({ workspaceId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(toolRuns)
      .where(eq(toolRuns.workspaceId, input.workspaceId))
      .orderBy(desc(toolRuns.createdAt))
      .limit(100);
  }),

  execute: authedQuery.input(z.object({
    workspaceId: z.number().int().positive(),
    toolName: z.string().min(3).max(140),
    input: z.record(z.string(), z.unknown()).default({}),
    idempotencyKey: z.string().trim().min(8).max(255).regex(/^[A-Za-z0-9_.:-]+$/).optional(),
    estimate: z.object({
      amount: z.number().nonnegative().max(1_000_000_000),
      currency: z.string().regex(/^[A-Z]{3}$/),
      basis: z.string().trim().min(10).max(1000),
      source: z.string().trim().min(3).max(500),
    }).optional(),
  })).mutation(async ({ ctx, input }) => {
    const definition = toolCatalog.find((tool) => tool.name === input.toolName);
    if (!definition) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown tool" });
    if (definition.writes) await assertWorkspaceWrite(ctx, input.workspaceId);
    else await assertWorkspaceRead(ctx, input.workspaceId);
    const requestHash = createHash("sha256").update(JSON.stringify({ toolName: input.toolName, input: input.input, estimate: input.estimate ?? null })).digest("hex");
    if (input.idempotencyKey) {
      const existing = await getDb().query.toolRuns.findFirst({ where: and(eq(toolRuns.workspaceId, input.workspaceId), eq(toolRuns.idempotencyKey, input.idempotencyKey)) });
      if (existing) {
        if (existing.requestHash !== requestHash || existing.toolName !== input.toolName)
          throw new TRPCError({ code: "CONFLICT", message: "This idempotency key was already used for different tool input" });
        return { id: existing.id, status: existing.status, output: existing.output ?? {}, externalCallMade: existing.externalCallMade, externalRunId: existing.externalRunId, idempotent: true, cost: { semantics: existing.costSemantics, currency: existing.costCurrency } };
      }
    }

    let status: "completed" | "blocked" | "failed" = "completed";
    let output: Record<string, unknown>;
    let externalCallMade = false;
    let externalRunId: string | null = null;

    if (input.toolName === "meta.get_insights" || input.toolName === "google_ads.search_terms") {
      const parsed = providerReadInput.safeParse(input.input);
      if (!parsed.success || parsed.data.start > parsed.data.end) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Provider reads require connectionId, a chronological start/end date range, and an optional campaignId" });
      }
      const read = parsed.data;
      const connection = await getDb().query.connections.findFirst({
        where: and(eq(connections.id, read.connectionId), eq(connections.workspaceId, input.workspaceId)),
      });
      const expectedProvider = input.toolName === "meta.get_insights" ? "meta" : "google_ads";
      if (!connection || connection.provider !== expectedProvider || !connection.externalAccountId) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Select a ${definition.provider} connection with an external account ID in this workspace` });
      }
      let campaignExternalId: string | undefined;
      if (read.campaignId) {
        const campaign = await getDb().query.campaigns.findFirst({
          where: and(eq(campaigns.id, read.campaignId), eq(campaigns.workspaceId, input.workspaceId)),
        });
        if (!campaign || campaign.connectionId !== connection.id || !campaign.externalId) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The campaign must belong to the selected connection and have an external campaign ID" });
        }
        campaignExternalId = campaign.externalId;
      }
      try {
        if (input.toolName === "meta.get_insights") {
          const result = await fetchMetaInsights({
            accountId: connection.externalAccountId,
            campaignId: campaignExternalId,
            start: read.start,
            end: read.end,
          });
          externalCallMade = true;
          output = {
            data: result.data ?? [],
            rowCount: result.data?.length ?? 0,
            message: "Meta Ads insights returned by the provider. No local performance rows were changed.",
            externalCallMade,
          };
        } else {
          const result = await fetchGoogleSearchTerms({
            customerId: connection.externalAccountId,
            campaignId: campaignExternalId,
            start: read.start,
            end: read.end,
          });
          externalCallMade = true;
          externalRunId = result.requestId ?? null;
          output = {
            data: result.results ?? [],
            rowCount: result.results?.length ?? 0,
            providerRequestId: externalRunId,
            message: "Google Ads search terms returned by the provider. No local performance rows were changed.",
            externalCallMade,
          };
        }
      } catch (error) {
        externalCallMade = error instanceof ProviderRequestError;
        status = error instanceof ProviderConfigurationError ? "blocked" : "failed";
        output = {
          reason: error instanceof ProviderConfigurationError ? "provider_not_configured" : "provider_request_failed",
          message: error instanceof Error ? error.message : "The provider read failed without a successful response.",
          externalCallMade,
        };
      }
    } else if (definition.availability === "credentials_required") {
      status = "blocked";
      const destination = dedicatedWorkflows[input.toolName];
      output = destination
        ? {
            reason: input.toolName === "meta.update_budget" || input.toolName === "google_ads.mutate" ? "approval_required" : "dedicated_workflow_required",
            message: `Use ${destination}. No external call was made by this generic runner.`,
            externalCallMade: false,
          }
        : {
            reason: "provider_adapter_unavailable",
            message: `No ${definition.provider} adapter is available for this tool. No external request was made.`,
            externalCallMade: false,
          };
    } else if (input.toolName === "warehouse.explore_schema") {
      output = { tables: warehouseSchema, arbitrarySql: false };
    } else if (input.toolName === "warehouse.query") {
      const end = addUtcDays(toDateString(new Date()), -1);
      const start = addUtcDays(end, -29);
      const campaignId = typeof input.input.campaignId === "number" ? input.input.campaignId : undefined;
      output = { analytics: await getAnalytics({ workspaceId: input.workspaceId, start, end, campaignId }) };
    } else if (input.toolName === "warehouse.publish_query") {
      const title = typeof input.input.title === "string" ? input.input.title.trim() : "";
      if (title.length < 2 || title.length > 180) throw new TRPCError({ code: "BAD_REQUEST", message: "input.title must contain 2–180 characters" });
      const [{ id }] = await getDb().insert(dashboards).values({
        workspaceId: input.workspaceId,
        ownerId: ctx.user.id,
        title,
        description: "Saved structured warehouse query. No arbitrary SQL was executed.",
        config: { range: 30, query: input.input, charts: ["area", "columns"] },
      }).returning();
      output = { dashboardId: id, published: false, message: "Structured query saved as a workspace dashboard. Use Publish dashboard to create an embed token." };
    } else {
      status = "blocked";
      output = {
        reason: "dedicated_workflow_required",
        message: `Use ${dedicatedWorkflows[input.toolName] ?? "the dedicated product workflow"}. No external call was made by this generic runner.`,
        externalCallMade: false,
      };
    }

    const [{ id }] = await getDb().insert(toolRuns).values({
      workspaceId: input.workspaceId,
      userId: ctx.user.id,
      provider: definition.provider,
      toolName: input.toolName,
      status,
      input: input.input,
      output,
      externalRunId,
      externalCallMade,
      cost: null,
      costSemantics: input.estimate ? "estimated" : "unpriced",
      estimatedCost: input.estimate ? String(input.estimate.amount) : null,
      providerReportedCost: null,
      platformCharge: null,
      costCurrency: input.estimate?.currency,
      pricingEvidence: input.estimate ? { basis: input.estimate.basis, source: input.estimate.source, providerReported: false } : {},
      evidence: { requestHash, providerAcceptance: status === "completed" && externalCallMade, arbitrarySql: false },
      requestHash,
      idempotencyKey: input.idempotencyKey ?? null,
      completedAt: new Date(),
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `tool.${status}`, entityType: "tool_run", entityId: id, metadata: { toolName: input.toolName, externalCallMade } });
    return { id, status, output, externalCallMade, externalRunId, idempotent: false, cost: { semantics: input.estimate ? "estimated" : "unpriced", estimated: input.estimate ?? null, providerReported: null, platformCharge: null } };
  }),
});
