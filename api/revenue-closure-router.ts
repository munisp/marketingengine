import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { connections, revenueStatements } from "@db/pg-schema";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { requireMarketProfile } from "./launchpad-ingestion";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { deliverConversionFeedback, reconcileConversionFeedback } from "./conversion-delivery";
import { createStatementPaymentLink, deliverStatement, reconcileStatementCollections, statementClosureOverview, synchronizeStripeRevenue } from "./revenue-closure";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const profileInput = workspaceInput.extend({ profileId: z.number().int().positive() });
const statementInput = profileInput.extend({ statementId: z.number().int().positive() });
const idempotencyKey = z.string().trim().min(16).max(255);
const httpsUrl = z.string().url().max(2000).refine((value) => new URL(value).protocol === "https:", "HTTPS is required");

export const revenueClosureRouter = createRouter({
  overview: publicQuery.input(profileInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    const result = await statementClosureOverview(input.workspaceId, input.profileId);
    const availableConnections = await getDb().select({ id: connections.id, provider: connections.provider, accountName: connections.accountName, status: connections.status }).from(connections).where(and(eq(connections.workspaceId, input.workspaceId), eq(connections.status, "connected")));
    return { ...result, availableConnections };
  }),

  syncStripeSales: authedQuery.input(profileInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    return synchronizeStripeRevenue(profile, ctx.user!.id);
  }),

  reconcileStatement: authedQuery.input(statementInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return reconcileStatementCollections(input.workspaceId, input.statementId, ctx.user!.id);
  }),

  createPaymentLink: authedQuery.input(statementInput.extend({
    connectionId: z.number().int().positive(), successUrl: httpsUrl, cancelUrl: httpsUrl, idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return createStatementPaymentLink({ ...input, actorId: ctx.user!.id });
  }),

  deliverStatement: authedQuery.input(statementInput.extend({
    connectionId: z.number().int().positive(), recipient: z.string().trim().email().max(320),
    from: z.string().trim().min(3).max(320), kind: z.enum(["invoice", "dunning", "receipt"]), idempotencyKey,
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return deliverStatement({ ...input, actorId: ctx.user!.id });
  }),

  sendFeedback: authedQuery.input(profileInput.extend({
    feedbackId: z.number().int().positive(), connectionId: z.number().int().positive(),
    gclid: z.string().trim().max(180).optional(), conversionActionId: z.string().trim().max(40).optional(), pixelId: z.string().trim().max(40).optional(),
    privacyReviewConfirmed: z.literal(true),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return deliverConversionFeedback({ ...input, actorId: ctx.user!.id });
  }),

  reconcileFeedback: authedQuery.input(profileInput.extend({
    feedbackId: z.number().int().positive(), providerReference: z.string().trim().min(2).max(255), note: z.string().trim().min(10).max(2000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return reconcileConversionFeedback(input.workspaceId, input.feedbackId, input.providerReference, input.note, ctx.user!.id);
  }),

  setDueDate: authedQuery.input(statementInput.extend({ dueAt: z.string().datetime() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    const statement = await getDb().query.revenueStatements.findFirst({ where: and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.id, input.statementId), eq(revenueStatements.marketProfileId, input.profileId)) });
    if (!statement || statement.status === "void") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a non-void statement can receive a due date" });
    const dueAt = new Date(input.dueAt);
    if (dueAt < statement.issuedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Due date cannot precede statement issuance" });
    const updated = (await getDb().update(revenueStatements).set({ dueAt }).where(and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.id, statement.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.statement_due_date_set", entityType: "revenue_statement", entityId: statement.id, metadata: { dueAt: dueAt.toISOString() } });
    return { statement: updated };
  }),
});
