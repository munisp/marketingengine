import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { approvals, campaigns, memberships, users } from "@db/schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });

export const approvalRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const [rows, people] = await Promise.all([
      getDb().select({ approval: approvals, campaignName: campaigns.name, isBrand: campaigns.isBrand })
        .from(approvals).leftJoin(campaigns, eq(campaigns.id, approvals.campaignId))
        .where(eq(approvals.workspaceId, input.workspaceId)).orderBy(desc(approvals.createdAt)).limit(100),
      getDb().select({ id: users.id, name: users.name })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, input.workspaceId)),
    ]);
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
      validateOnly: true,
      status: "pending",
    }).$returningId();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "approval.requested", entityType: "approval", entityId: id, metadata: { actionType: input.actionType, validateOnly: true } });
    return { id, validateOnly: true };
  }),

  review: authedQuery.input(workspaceInput.extend({
    approvalId: z.number().int().positive(),
    decision: z.enum(["approved", "rejected"]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const approval = await getDb().query.approvals.findFirst({ where: and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)) });
    if (!approval) throw new TRPCError({ code: "NOT_FOUND", message: "Approval not found" });
    if (approval.status !== "pending") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only pending proposals can be reviewed" });
    if (approval.requestedBy === ctx.user!.id) throw new TRPCError({ code: "FORBIDDEN", message: "A second person must review your proposal" });
    const executionLog = input.decision === "approved"
      ? "Payload reviewed and validated. No ad-platform mutation was executed; a configured provider adapter and explicit write enablement are still required."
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
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const approval = await getDb().query.approvals.findFirst({ where: and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)) });
    if (!approval || approval.status !== "approved") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an approved proposal can enter execution" });
    const message = "Execution blocked: this open-source deployment has no live provider adapter configured. No platform mutation or spend change was made.";
    await getDb().update(approvals).set({ status: "blocked", executionLog: message })
      .where(and(eq(approvals.id, input.approvalId), eq(approvals.workspaceId, input.workspaceId)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "approval.execution_blocked", entityType: "approval", entityId: input.approvalId, metadata: { reason: "provider_adapter_not_configured" } });
    return { status: "blocked", message };
  }),
});
