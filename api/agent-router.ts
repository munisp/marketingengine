import { generateObject } from "ai";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { agentRuns } from "@db/schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { createRouter, authedQuery } from "./middleware";
import { assertWorkspaceWrite } from "./access";
import { getAnalytics } from "./analytics";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { kimiGw } from "./ai-provider";
import {
  AiInvalidRequest,
  AiMisconfigured,
  AiTransient,
  AiUnavailable,
  ContentRejected,
  classifyAiError,
  listModels,
} from "./ai-client";

const analysisSchema = z.object({
  title: z.string(),
  summary: z.string(),
  findings: z.array(z.object({
    observation: z.string(),
    evidence: z.string(),
    recommendation: z.string(),
    confidence: z.enum(["low", "medium", "high"]),
  })).min(1).max(6),
  caveats: z.array(z.string()).max(5),
});

const conceptsSchema = z.object({
  title: z.string(),
  concepts: z.array(z.object({
    hook: z.string(),
    angle: z.string(),
    headline: z.string(),
    visualDirection: z.string(),
    evidence: z.string(),
    callToAction: z.string(),
  })).length(5),
  reviewChecklist: z.array(z.string()).min(3).max(6),
});

const reviewSchema = z.object({
  title: z.string(),
  scores: z.object({
    clarity: z.number().min(0).max(100),
    evidence: z.number().min(0).max(100),
    distinctiveness: z.number().min(0).max(100),
    brandFit: z.number().min(0).max(100),
    landingPageMatch: z.number().min(0).max(100),
  }),
  reviewNotes: z.string(),
  revisionPriorities: z.array(z.string()).min(1).max(5),
  rightsChecks: z.array(z.string()).min(1).max(5),
});

function publicAiError(error: unknown): TRPCError {
  const classified = classifyAiError(error);
  if (classified instanceof AiUnavailable) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "Kimi AI is unavailable because the site owner's AI quota or entitlement is exhausted. The rest of the workspace remains available." });
  }
  if (classified instanceof AiMisconfigured) {
    return new TRPCError({ code: "PRECONDITION_FAILED", message: "Kimi AI is not provisioned for this deployment. Publish or reopen the site once, then retry. No fallback model was used." });
  }
  if (classified instanceof ContentRejected) {
    return new TRPCError({ code: "BAD_REQUEST", message: "Kimi could not process this brief. Revise the supplied content and try again." });
  }
  if (classified instanceof AiTransient) {
    return new TRPCError({ code: "TIMEOUT", message: "Kimi is temporarily unavailable. Retry deliberately when ready; the request was not automatically repeated." });
  }
  if (classified instanceof AiInvalidRequest) {
    return new TRPCError({ code: "BAD_REQUEST", message: "The AI request was invalid. No provider retry was attempted." });
  }
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Kimi analysis failed. No alternate model or fabricated result was used." });
}

export const agentRouter = createRouter({
  models: authedQuery.query(async () => {
    try {
      return await listModels();
    } catch (error) {
      throw publicAiError(error);
    }
  }),

  run: authedQuery.input(z.object({
    workspaceId: z.number().int().positive(),
    kind: z.enum(["performance_analysis", "static_concepts", "creative_director"]),
    brief: z.string().trim().min(10).max(12_000),
    campaignId: z.number().int().positive().optional(),
    idempotencyKey: z.string().uuid().optional(),
  })).mutation(async ({ ctx, input }) => {
    const { workspace } = await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
    const existing = await db.query.agentRuns.findFirst({ where: eq(agentRuns.idempotencyKey, idempotencyKey) });
    if (existing) {
      if (existing.workspaceId !== input.workspaceId) throw new TRPCError({ code: "FORBIDDEN" });
      return { id: existing.id, status: existing.status, output: existing.output, modelId: existing.modelId, reused: true };
    }
    const [{ id }] = await db.insert(agentRuns).values({
      workspaceId: input.workspaceId,
      createdBy: ctx.user.id,
      kind: input.kind,
      status: "running",
      input: { brief: input.brief, campaignId: input.campaignId },
      idempotencyKey,
    }).$returningId();

    try {
      const { defaultModelId } = await listModels();
      let output: Record<string, unknown>;
      let usage: unknown;
      if (input.kind === "performance_analysis") {
        const end = addUtcDays(toDateString(new Date()), -1);
        const start = addUtcDays(end, -29);
        const analytics = await getAnalytics({ workspaceId: input.workspaceId, start, end, campaignId: input.campaignId });
        const evidence = {
          range: analytics.range,
          totals: analytics.totals,
          previousTotals: analytics.previousTotals,
          campaigns: analytics.campaigns.map((row) => ({ name: row.campaign.name, channel: row.campaign.channel, spend: row.spend, revenue: row.revenue, operatingCost: row.operatingCost, netContribution: row.netContribution, trueRoi: row.trueRoi })),
          owners: analytics.owners.map((row) => ({ name: row.owner.name, spend: row.spend, revenue: row.revenue, netContribution: row.netContribution, trueRoi: row.trueRoi })),
          geography: analytics.geography,
          factCounts: { performance: analytics.performanceRows, revenue: analytics.revenueRows, costs: analytics.costRows },
          sampleData: analytics.hasSampleData,
        };
        const result = await generateObject({
          model: kimiGw(defaultModelId),
          schema: analysisSchema,
          system: "You are a warehouse-first marketing performance analyst. Use only the supplied JSON evidence. Distinguish delivery facts, warehouse-attributed revenue and operating costs. Never invent conversion lift or causal claims. If sampleData is true, state that findings concern synthetic demonstration facts. Recommend validate-only next steps, not unapproved platform writes.",
          prompt: `Workspace question: ${input.brief}\n\nEvidence from performance_daily, revenue_events, cost_events and geo_metrics:\n${JSON.stringify(evidence)}`,
        });
        output = result.object;
        usage = result.usage;
      } else if (input.kind === "static_concepts") {
        const result = await generateObject({
          model: kimiGw(defaultModelId),
          schema: conceptsSchema,
          system: "You are a direct-response creative strategist. Produce exactly five meaningfully differentiated static-ad concepts from the supplied evidence. Do not invent customer results, product capabilities, media assets or rights. Each concept must identify what evidence supports it and what still requires human verification.",
          prompt: `Brand URL supplied by workspace: ${workspace.brandUrl ?? "not supplied"}\n\nCreative brief:\n${input.brief}`,
        });
        output = result.object;
        usage = result.usage;
      } else {
        const result = await generateObject({
          model: kimiGw(defaultModelId),
          schema: reviewSchema,
          system: "You are a rigorous creative director. Score only the supplied concept. Check clarity, evidence, distinctiveness, brand fit, landing-page match and rights. Do not claim to have watched or inspected media that was not supplied. Scores are review guidance, not predicted performance.",
          prompt: input.brief,
        });
        output = result.object;
        usage = result.usage;
      }
      const completedOutput = { ...output, evidenceTables: input.kind === "performance_analysis" ? ["performance_daily", "revenue_events", "cost_events", "geo_metrics"] : ["user_supplied_brief"], usage };
      await db.update(agentRuns).set({ status: "completed", output: completedOutput, modelId: defaultModelId, completedAt: new Date() })
        .where(eq(agentRuns.id, id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `agent.${input.kind}_completed`, entityType: "agent_run", entityId: id, metadata: { modelId: defaultModelId, mediaGenerated: false } });
      return { id, status: "completed", output: completedOutput, modelId: defaultModelId, reused: false };
    } catch (error) {
      const publicError = publicAiError(error);
      await db.update(agentRuns).set({ status: "failed", error: publicError.message, completedAt: new Date() }).where(eq(agentRuns.id, id));
      throw publicError;
    }
  }),
});
