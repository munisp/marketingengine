import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { approvals, campaigns, connections, memberships, users } from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { mutateGoogleCampaign, mutateMetaCampaign, type AdMutation } from "./providers/ads";
import { ProviderConfigurationError, ProviderRequestError } from "./providers/http";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });

export const approvalRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const rows = await getDb().select({ approval: approvals, campaignName: campaigns.name, isBrand: campaigns.isBrand })
      .from(approvals).leftJoin(campaigns, eq(campaigns.id, approvals.campaignId))
      .where(eq(approvals.workspaceId, input.workspaceId)).orderBy(desc(approvals.createdAt)).limit(100);
    const people = await getDb().select({ id: users.id, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.workspaceId, input.workspaceId));
    const names = new Map(people.map((person) => [person.id, person.name]));
    return rows.map((row) => ({
      ...row,
      requesterName: names.get(row.approval.requestedBy) ?? "Unknown",
      reviewerName: row.approval.reviewedBy ? names.get(row.approval.reviewedBy) ?? "Unknown" : null,
    }));
  }),

  create: authedQuery.input(workspaceInput.extend({
    campaignId: z.number().int().positive(),
    agentRunId: z.number().int().positive().optional(),
    title: z.string().trim().min(4).max(240),
    actionType: z.enum(["budget_change", "campaign_pause", "campaign_resume", "keyword_add", "negative_keyword", "publish_creative"]),
    rationale: z.string().trim().min(10).max(5000),
    payload: z.record(z.string(), z.unknown()),
    riskLevel: z.enum(["low", "medium", "high"]).default("medium"),
    currentValue: z.string().max(255).optional(),
    proposedValue: z.string().max(255).optional(),
    spendImpact: z.number().min(-100_000_000).max(100_000_000).default(0),
    validateOnly: z.boolean().default(true),
  })).mutation(async ({ ctx, input }) => {
    const { workspace } = await assertWorkspaceWrite(ctx, input.workspaceId);
    const campaign = await getDb().query.campaigns.findFirst({ where: and(eq(campaigns.id, input.campaignId), eq(campaigns.workspaceId, input.workspaceId)) });
    if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found in this workspace" });
    if (campaign.isBrand) throw new TRPCError({ code: "FORBIDDEN", message: "Brand campaigns are read-only. No mutation proposal can be created." });
    if (input.actionType === "budget_change") {
      const proposed = Number(input.payload.dailyBudget);
      if (!Number.isFinite(proposed) || proposed <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "payload.dailyBudget must be a positive number" });
      const siblings = await getDb().select().from(campaigns).where(eq(campaigns.workspaceId, input.workspaceId));
      const currentCombined = siblings.reduce((sum, item) => sum + Number(item.dailyBudget), 0);
      const newCombined = currentCombined - Number(campaign.dailyBudget) + proposed;
      const cap = Number(workspace.monthlySpendCap);
      if (cap > 0 && newCombined > currentCombined && newCombined * 30 > cap) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: `The proposed combined daily budget exceeds the workspace monthly spend cap of ${workspace.currency} ${cap.toFixed(2)}` });
      }
    }
    const [{ id }] = await getDb().insert(approvals).values({
      workspaceId: input.workspaceId,
      campaignId: input.campaignId,
      agentRunId: input.agentRunId,
      requestedBy: ctx.user!.id,
      title: input.title,
      actionType: input.actionType,
      rationale: input.rationale,
      payload: input.payload,
      riskLevel: input.riskLevel,
      currentValue: input.currentValue,
      proposedValue: input.proposedValue,
      spendImpact: input.spendImpact.toFixed(2),
      validateOnly: input.validateOnly,
      status: "pending",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "approval.requested", entityType: "approval", entityId: id, metadata: { actionType: input.actionType, validateOnly: input.validateOnly } });
    return { id, validateOnly: input.validateOnly };
  }),

  review: authedQuery.input(workspaceInput.extend({
    approvalId: z.number().int().positive(),
    decision: z.enum(["approved", "rejected"]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const approval = await getDb().query.approvals.findFirst({ where: and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)) });
    if (!approval) throw new TRPCError({ code: "NOT_FOUND", message: "Approval not found" });
    if (approval.status !== "pending") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only pending proposals can be reviewed" });
    if (mustBeSomeoneElse(approval.requestedBy, ctx.user!)) throw new TRPCError({ code: "FORBIDDEN", message: "A second person must review your proposal" });
    const executionLog = input.decision === "approved"
      ? "Payload independently reviewed. Execution remains a separate deliberate action subject to provider configuration, write enablement and final guardrail checks."
      : "Proposal rejected. No platform call was made.";
    await getDb().update(approvals).set({
      status: input.decision,
      reviewedBy: ctx.user!.id,
      reviewedAt: new Date(),
      executionLog,
    }).where(and(eq(approvals.id, input.approvalId), eq(approvals.status, "pending")));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: `approval.${input.decision}`, entityType: "approval", entityId: input.approvalId, metadata: { platformMutation: false } });
    return { ok: true, status: input.decision, executionLog };
  }),

  execute: authedQuery.input(workspaceInput.extend({ approvalId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const { workspace } = await assertWorkspaceAdmin(ctx, input.workspaceId);
    const approval = await getDb().query.approvals.findFirst({ where: and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)) });
    if (!approval || approval.status !== "approved") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an approved proposal can enter execution" });

    // Claim the approved row before any external request so a second executor cannot repeat a side effect.
    const [claimed] = await getDb().update(approvals).set({ status: "executing", executionLog: "Execution claimed; final guardrails are being checked." })
      .where(and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId), eq(approvals.status, "approved"))).returning();
    if (!claimed) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This proposal has already entered execution" });

    const finish = async (status: "blocked" | "failed" | "validated" | "executed", message: string, externalCallMade: boolean, providerResponse?: Record<string, unknown>) => {
      await getDb().update(approvals).set({
        status,
        executionLog: message,
        executedAt: status === "executed" ? new Date() : null,
      }).where(and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)));
      await recordAudit({
        workspaceId: input.workspaceId,
        actorId: ctx.user!.id,
        action: `approval.execution_${status}`,
        entityType: "approval",
        entityId: input.approvalId,
        metadata: { externalCallMade, providerResponse: providerResponse ?? null },
      });
      return { status, message, externalCallMade };
    };

    const campaign = approval.campaignId ? await getDb().query.campaigns.findFirst({
      where: and(eq(campaigns.id, approval.campaignId), eq(campaigns.workspaceId, input.workspaceId)),
    }) : null;
    if (!campaign) return finish("blocked", "Execution blocked: the campaign no longer exists. No platform request was made.", false);
    if (campaign.isBrand) return finish("blocked", "Execution blocked: brand campaigns are read-only. No platform request was made.", false);
    if (!["budget_change", "campaign_pause", "campaign_resume"].includes(approval.actionType)) {
      return finish("blocked", `Execution blocked: ${approval.actionType} has no generic ad-platform writer. No platform request was made.`, false);
    }
    if (approval.validateOnly) {
      return finish("validated", "Proposal validated locally and independently reviewed. validateOnly=true prevented every provider mutation and external call.", false);
    }
    if (!campaign.externalId || !campaign.connectionId) {
      return finish("blocked", "Execution blocked: the campaign has no external ID and provider connection. No platform request was made.", false);
    }
    const connection = await getDb().query.connections.findFirst({
      where: and(eq(connections.id, campaign.connectionId), eq(connections.workspaceId, input.workspaceId)),
    });
    if (!connection || !connection.externalAccountId || connection.access !== "write") {
      return finish("blocked", "Execution blocked: a workspace connection with an external account and explicit write access is required. No platform request was made.", false);
    }

    const provider = campaign.channel === "meta" ? "meta" : campaign.channel === "google" ? "google_ads" : null;
    if (!provider || connection.provider !== provider) {
      return finish("blocked", "Execution blocked: the campaign channel and provider connection do not match a supported Meta or Google Ads writer. No platform request was made.", false);
    }
    const mutation: AdMutation = {
      actionType: approval.actionType as AdMutation["actionType"],
      externalCampaignId: campaign.externalId,
      dailyBudget: approval.actionType === "budget_change" ? Number(approval.payload.dailyBudget) : undefined,
    };
    if (approval.actionType === "budget_change") {
      if (!Number.isFinite(mutation.dailyBudget) || Number(mutation.dailyBudget) <= 0) {
        return finish("blocked", "Execution blocked: the approved daily budget is invalid. No platform request was made.", false);
      }
      const siblings = await getDb().select().from(campaigns).where(eq(campaigns.workspaceId, input.workspaceId));
      const currentCombined = siblings.reduce((sum, item) => sum + Number(item.dailyBudget), 0);
      const newCombined = currentCombined - Number(campaign.dailyBudget) + Number(mutation.dailyBudget);
      const cap = Number(workspace.monthlySpendCap);
      if (cap > 0 && newCombined > currentCombined && newCombined * 30 > cap) {
        return finish("blocked", `Execution blocked: the current combined daily budget exceeds the workspace monthly spend cap of ${workspace.currency} ${cap.toFixed(2)}. No platform request was made.`, false);
      }
    }

    try {
      const response = provider === "meta"
        ? await mutateMetaCampaign(mutation)
        : await mutateGoogleCampaign({ ...mutation, customerId: connection.externalAccountId });
      if (approval.actionType === "budget_change") {
        await getDb().update(campaigns).set({ dailyBudget: Number(mutation.dailyBudget).toFixed(2), updatedAt: new Date() })
          .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workspaceId, input.workspaceId)));
      } else {
        await getDb().update(campaigns).set({ status: approval.actionType === "campaign_pause" ? "paused" : "active", updatedAt: new Date() })
          .where(and(eq(campaigns.id, campaign.id), eq(campaigns.workspaceId, input.workspaceId)));
      }
      return finish("executed", `${provider === "meta" ? "Meta Ads" : "Google Ads"} accepted the approved mutation. The local campaign registry was updated after the provider response.`, true, response);
    } catch (error) {
      const externalCallMade = error instanceof ProviderRequestError;
      const status = error instanceof ProviderConfigurationError ? "blocked" : "failed";
      const message = error instanceof Error ? error.message : "Provider execution failed. No success was recorded.";
      return finish(status, message, externalCallMade);
    }
  }),
});
