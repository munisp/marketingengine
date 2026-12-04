import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { outboundMessages, prospects, toolRuns } from "@db/pg-schema";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { enrichApolloPerson, sendResendEmail } from "./providers/growth";
import { ProviderConfigurationError } from "./providers/http";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const prospectInput = z.object({
  fullName: z.string().trim().min(2).max(240),
  headline: z.string().trim().max(3000).optional(),
  profileUrl: z.string().url().max(1000),
  company: z.string().trim().max(240).optional(),
  businessEmail: z.string().email().max(320).optional().or(z.literal("")),
  engagementType: z.enum(["reaction", "comment", "share", "manual", "import"]),
  sourceUrl: z.string().url().max(1000),
  permissionBasis: z.enum(["first_party_business", "consent", "legitimate_interest"]),
});

async function findProspect(workspaceId: number, prospectId: number) {
  const prospect = await getDb().query.prospects.findFirst({ where: and(eq(prospects.id, prospectId), eq(prospects.workspaceId, workspaceId)) });
  if (!prospect) throw new TRPCError({ code: "NOT_FOUND", message: "Prospect not found in this workspace" });
  return prospect;
}

async function findMessage(workspaceId: number, messageId: number) {
  const message = await getDb().query.outboundMessages.findFirst({ where: and(eq(outboundMessages.id, messageId), eq(outboundMessages.workspaceId, workspaceId)) });
  if (!message) throw new TRPCError({ code: "NOT_FOUND", message: "Outbound message not found in this workspace" });
  return message;
}

function sanitizedEnrichment(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/phone|personal.?email/i.test(key)));
}

export const growthRouter = createRouter({
  list: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const prospectRows = await db.select().from(prospects).where(eq(prospects.workspaceId, input.workspaceId)).orderBy(desc(prospects.updatedAt)).limit(2000);
    const messageRows = await db.select({ message: outboundMessages, prospectName: prospects.fullName, prospectEmail: prospects.businessEmail })
      .from(outboundMessages).innerJoin(prospects, and(eq(prospects.id, outboundMessages.prospectId), eq(prospects.workspaceId, outboundMessages.workspaceId)))
      .where(eq(outboundMessages.workspaceId, input.workspaceId)).orderBy(desc(outboundMessages.createdAt)).limit(1000);
    return { prospects: prospectRows, messages: messageRows };
  }),

  importProspects: authedQuery.input(workspaceInput.extend({ rows: z.array(prospectInput).min(1).max(1000) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    for (let index = 0; index < input.rows.length; index += 100) {
      await db.insert(prospects).values(input.rows.slice(index, index + 100).map((row) => ({
        workspaceId: input.workspaceId,
        ownerId: ctx.user.id,
        fullName: row.fullName,
        headline: row.headline || null,
        profileUrl: row.profileUrl,
        company: row.company || null,
        businessEmail: row.businessEmail || null,
        engagementType: row.engagementType,
        sourceUrl: row.sourceUrl,
        permissionBasis: row.permissionBasis,
        status: "researched",
      }))).onConflictDoUpdate({
        target: [prospects.workspaceId, prospects.profileUrl],
        set: { fullName: sql`excluded.full_name`, headline: sql`excluded.headline`, company: sql`excluded.company`, businessEmail: sql`excluded.business_email`, engagementType: sql`excluded.engagement_type`, sourceUrl: sql`excluded.source_url`, permissionBasis: sql`excluded.permission_basis`, updatedAt: new Date() },
      });
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "growth.prospects_imported", entityType: "prospect_import", entityId: input.workspaceId, metadata: { rows: input.rows.length, method: "manual_or_csv", scraping: false } });
    return { ok: true, rows: input.rows.length };
  }),

  enrich: authedQuery.input(workspaceInput.extend({ prospectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const prospect = await findProspect(input.workspaceId, input.prospectId);
    if (["unsubscribed", "archived"].includes(prospect.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Archived or unsubscribed contacts cannot be enriched for outreach" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await enrichApolloPerson({ fullName: prospect.fullName, profileUrl: prospect.profileUrl, company: prospect.company });
      const person = sanitizedEnrichment(result.person);
      const email = typeof person.email === "string" && z.string().email().safeParse(person.email).success ? person.email : prospect.businessEmail;
      await getDb().update(prospects).set({ provider: "apollo", enrichment: person, businessEmail: email, enrichedAt: new Date(), status: "enriched" }).where(eq(prospects.id, prospect.id));
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Apollo", toolName: "apollo.enrich_person", status: "completed", input: { prospectId: prospect.id }, output: { externalRunId: result.externalRunId, personalContactRevelation: false }, externalCallMade: true, completedAt: new Date() });
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "growth.prospect_enriched", entityType: "prospect", entityId: prospect.id, metadata: { provider: "apollo", personalContactRevelation: false } });
      return { status: "completed" as const, enrichment: person };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const message = error instanceof Error ? error.message : "Apollo enrichment failed";
      await getDb().insert(toolRuns).values({ workspaceId: input.workspaceId, userId: ctx.user.id, provider: "Apollo", toolName: "apollo.enrich_person", status, input: { prospectId: prospect.id }, output: { message }, externalCallMade, completedAt: new Date() });
      return { status, message };
    }
  }),

  unsubscribe: authedQuery.input(workspaceInput.extend({ prospectId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const prospect = await findProspect(input.workspaceId, input.prospectId);
    await getDb().update(prospects).set({ status: "unsubscribed" }).where(eq(prospects.id, prospect.id));
    await getDb().update(outboundMessages).set({ status: "rejected", error: "Contact opted out before sending" }).where(and(eq(outboundMessages.workspaceId, input.workspaceId), eq(outboundMessages.prospectId, prospect.id), inArray(outboundMessages.status, ["draft", "pending", "approved"])));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "growth.contact_unsubscribed", entityType: "prospect", entityId: prospect.id });
    return { ok: true };
  }),

  createMessage: authedQuery.input(workspaceInput.extend({
    prospectId: z.number().int().positive(),
    subject: z.string().trim().min(3).max(300),
    body: z.string().trim().min(20).max(30_000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const prospect = await findProspect(input.workspaceId, input.prospectId);
    if (!prospect.businessEmail) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A permissioned business email is required before drafting outbound" });
    if (["unsubscribed", "archived"].includes(prospect.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This contact cannot receive outbound" });
    const footer = /\b(unsubscribe|opt[ -]?out)\b/i.test(input.body) ? "" : "\n\nIf you no longer wish to receive these business messages, reply ‘unsubscribe’.";
    const [{ id }] = await getDb().insert(outboundMessages).values({ workspaceId: input.workspaceId, prospectId: prospect.id, requestedBy: ctx.user.id, subject: input.subject, body: `${input.body}${footer}`, status: "draft", provider: "resend" }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "growth.outbound_drafted", entityType: "outbound_message", entityId: id });
    return { id };
  }),

  updateMessage: authedQuery.input(workspaceInput.extend({
    messageId: z.number().int().positive(),
    subject: z.string().trim().min(3).max(300),
    body: z.string().trim().min(20).max(30_000),
    submit: z.boolean().default(false),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const message = await findMessage(input.workspaceId, input.messageId);
    if (!["draft", "pending", "rejected"].includes(message.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Approved or executed messages cannot be edited" });
    const prospect = await findProspect(input.workspaceId, message.prospectId);
    if (["unsubscribed", "archived"].includes(prospect.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This contact cannot receive outbound" });
    const footer = /\b(unsubscribe|opt[ -]?out)\b/i.test(input.body) ? "" : "\n\nIf you no longer wish to receive these business messages, reply ‘unsubscribe’.";
    await getDb().update(outboundMessages).set({ subject: input.subject, body: `${input.body}${footer}`, status: input.submit ? "pending" : "draft", reviewedBy: null, reviewedAt: null, error: null }).where(eq(outboundMessages.id, message.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: input.submit ? "growth.outbound_submitted" : "growth.outbound_updated", entityType: "outbound_message", entityId: message.id });
    return { ok: true, status: input.submit ? "pending" : "draft" };
  }),

  reviewMessage: authedQuery.input(workspaceInput.extend({ messageId: z.number().int().positive(), decision: z.enum(["approved", "rejected"]) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const message = await findMessage(input.workspaceId, input.messageId);
    if (mustBeSomeoneElse(message.requestedBy, ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace administrator must review outbound" });
    if (message.status !== "pending") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a pending outbound draft can be reviewed" });
    const prospect = await findProspect(input.workspaceId, message.prospectId);
    if (["unsubscribed", "archived"].includes(prospect.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This contact cannot receive outbound" });
    await getDb().update(outboundMessages).set({ status: input.decision, reviewedBy: ctx.user.id, reviewedAt: new Date(), error: null }).where(eq(outboundMessages.id, message.id));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `growth.outbound_${input.decision}`, entityType: "outbound_message", entityId: message.id, metadata: { secondPersonReview: true } });
    return { ok: true, status: input.decision };
  }),

  sendMessage: authedQuery.input(workspaceInput.extend({ messageId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const message = await findMessage(input.workspaceId, input.messageId);
    if (message.status === "sent") return { status: "sent" as const, externalMessageId: message.externalMessageId, reused: true };
    if (!["approved", "blocked", "failed"].includes(message.status) || !message.reviewedBy) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Independent approval is required before sending" });
    const prospect = await findProspect(input.workspaceId, message.prospectId);
    if (!prospect.businessEmail || ["unsubscribed", "archived"].includes(prospect.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The recipient is unavailable or has opted out" });
    let externalCallMade = false;
    try {
      externalCallMade = true;
      const result = await sendResendEmail({ to: prospect.businessEmail, subject: message.subject, text: message.body, idempotencyKey: `outbound-message-${message.id}` });
      await getDb().update(outboundMessages).set({ status: "sent", externalMessageId: result.externalMessageId, externalCallMade, sentAt: new Date(), error: null }).where(eq(outboundMessages.id, message.id));
      await getDb().update(prospects).set({ status: "contacted" }).where(eq(prospects.id, prospect.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "growth.outbound_sent", entityType: "outbound_message", entityId: message.id, metadata: { provider: "resend", externalMessageId: result.externalMessageId, idempotencyKey: `outbound-message-${message.id}` } });
      return { status: "sent" as const, externalMessageId: result.externalMessageId, reused: false };
    } catch (error) {
      if (error instanceof ProviderConfigurationError) externalCallMade = false;
      const status = error instanceof ProviderConfigurationError ? "blocked" as const : "failed" as const;
      const errorMessage = error instanceof Error ? error.message : "Resend send failed";
      await getDb().update(outboundMessages).set({ status, externalCallMade, error: errorMessage }).where(eq(outboundMessages.id, message.id));
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `growth.outbound_${status}`, entityType: "outbound_message", entityId: message.id, metadata: { externalCallMade } });
      return { status, message: errorMessage, reused: false };
    }
  }),
});
