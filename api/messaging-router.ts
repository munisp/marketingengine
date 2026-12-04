import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  connections,
  messagingCampaigns,
  messagingContacts,
  messagingDeliveries,
  messagingEvents,
  messagingListMembers,
  messagingLists,
  messagingSegments,
  messagingSequenceSteps,
  messagingSequences,
  messagingSuppressions,
  messagingTemplates,
} from "@db/pg-schema";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import {
  assertCampaignReferences,
  dispatchCampaign,
  dispatchSequence,
  enrollSequence,
  normalizedEmail,
  normalizedPhone,
  prepareCampaign,
  suppressionHash,
} from "./messaging-engine";
import { getDb } from "./queries/connection";
import { mustBeSomeoneElse } from "./lib/super-admin";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const channel = z.enum(["email", "whatsapp"]);
const email = z.string().trim().email().max(320);
const phone = z.string().trim().max(30).refine(value => /^\+[1-9][0-9]{7,14}$/.test(normalizedPhone(value)), "Use an E.164 phone number such as +2348012345678");
const contactRow = z.object({
  fullName: z.string().trim().min(2).max(240),
  email: email.optional(),
  phoneE164: phone.optional(),
  emailConsent: z.boolean().default(false),
  emailConsentSource: z.string().trim().max(2000).default(""),
  whatsappOptIn: z.boolean().default(false),
  whatsappOptInSource: z.string().trim().max(2000).default(""),
}).superRefine((row, context) => {
  if (!row.email && !row.phoneE164) context.addIssue({ code: "custom", message: "An email address or E.164 phone number is required" });
  if (row.emailConsent && (!row.email || !row.emailConsentSource)) context.addIssue({ code: "custom", message: "Email consent requires an email address and its source evidence" });
  if (row.whatsappOptIn && (!row.phoneE164 || !row.whatsappOptInSource)) context.addIssue({ code: "custom", message: "WhatsApp opt-in requires a phone number and its source evidence" });
});

async function findCampaign(workspaceId: number, campaignId: number) {
  const campaign = await getDb().query.messagingCampaigns.findFirst({ where: and(eq(messagingCampaigns.workspaceId, workspaceId), eq(messagingCampaigns.id, campaignId)) });
  if (!campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Messaging campaign not found" });
  return campaign;
}

async function findSequence(workspaceId: number, sequenceId: number) {
  const sequence = await getDb().query.messagingSequences.findFirst({ where: and(eq(messagingSequences.workspaceId, workspaceId), eq(messagingSequences.id, sequenceId)) });
  if (!sequence) throw new TRPCError({ code: "NOT_FOUND", message: "Messaging sequence not found" });
  return sequence;
}

export const messagingRouter = createRouter({
  overview: publicQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [contacts, lists, memberships, segments, templates, campaigns, sequences, steps, deliveries, events, suppressions, providerConnections] = await Promise.all([
      db.select().from(messagingContacts).where(eq(messagingContacts.workspaceId, input.workspaceId)).orderBy(desc(messagingContacts.updatedAt)).limit(2000),
      db.select().from(messagingLists).where(eq(messagingLists.workspaceId, input.workspaceId)).orderBy(asc(messagingLists.name)),
      db.select().from(messagingListMembers).where(eq(messagingListMembers.workspaceId, input.workspaceId)).limit(5000),
      db.select().from(messagingSegments).where(eq(messagingSegments.workspaceId, input.workspaceId)).orderBy(asc(messagingSegments.name)),
      db.select().from(messagingTemplates).where(eq(messagingTemplates.workspaceId, input.workspaceId)).orderBy(desc(messagingTemplates.updatedAt)),
      db.select().from(messagingCampaigns).where(eq(messagingCampaigns.workspaceId, input.workspaceId)).orderBy(desc(messagingCampaigns.updatedAt)).limit(200),
      db.select().from(messagingSequences).where(eq(messagingSequences.workspaceId, input.workspaceId)).orderBy(desc(messagingSequences.updatedAt)).limit(100),
      db.select().from(messagingSequenceSteps).where(eq(messagingSequenceSteps.workspaceId, input.workspaceId)).orderBy(asc(messagingSequenceSteps.position)).limit(500),
      db.select().from(messagingDeliveries).where(eq(messagingDeliveries.workspaceId, input.workspaceId)).orderBy(desc(messagingDeliveries.createdAt)).limit(2000),
      db.select().from(messagingEvents).where(eq(messagingEvents.workspaceId, input.workspaceId)).orderBy(desc(messagingEvents.occurredAt)).limit(1000),
      db.select().from(messagingSuppressions).where(eq(messagingSuppressions.workspaceId, input.workspaceId)).orderBy(desc(messagingSuppressions.createdAt)).limit(1000),
      db.select({ id: connections.id, provider: connections.provider, accountName: connections.accountName, status: connections.status, externalAccountId: connections.externalAccountId, fromEmail: connections.config })
        .from(connections).where(and(eq(connections.workspaceId, input.workspaceId), inArray(connections.provider, ["resend", "whatsapp"]))).orderBy(asc(connections.provider)),
    ]);
    return {
      contacts, lists, memberships, segments, templates, campaigns, sequences, steps, deliveries, events, suppressions,
      connections: providerConnections.map(connection => ({
        id: connection.id,
        provider: connection.provider,
        accountName: connection.accountName,
        status: connection.status,
        externalAccountId: connection.externalAccountId,
        fromEmail: typeof connection.fromEmail?.fromEmail === "string" ? connection.fromEmail.fromEmail : null,
      })),
      safeguards: {
        automaticProviderRetries: 0,
        maximumAttemptsPerDelivery: 1,
        maximumCampaignRecipients: 5000,
        dispatchBatchLimit: 25,
        acceptanceIsDelivery: false,
        inboundReplyIsMarketingConsent: false,
      },
    };
  }),

  createList: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    description: z.string().trim().max(2000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(messagingLists).values({ workspaceId: input.workspaceId, name: input.name, description: input.description, createdBy: ctx.user.id }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.list_created", entityType: "messaging_list", entityId: id });
    return { id };
  }),

  importContacts: authedQuery.input(workspaceInput.extend({
    listId: z.number().int().positive().optional(),
    rows: z.array(contactRow).min(1).max(1000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    if (input.listId) {
      const list = await db.query.messagingLists.findFirst({ where: and(eq(messagingLists.workspaceId, input.workspaceId), eq(messagingLists.id, input.listId)) });
      if (!list) throw new TRPCError({ code: "NOT_FOUND", message: "Mailing list not found" });
    }
    let inserted = 0;
    let updated = 0;
    for (const row of input.rows) {
      const normalized = {
        ...row,
        email: row.email ? normalizedEmail(row.email) : undefined,
        phoneE164: row.phoneE164 ? normalizedPhone(row.phoneE164) : undefined,
      };
      const existing = normalized.email
        ? await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, input.workspaceId), eq(messagingContacts.email, normalized.email)) })
        : normalized.phoneE164
          ? await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, input.workspaceId), eq(messagingContacts.phoneE164, normalized.phoneE164)) })
          : undefined;
      const values = {
        workspaceId: input.workspaceId,
        fullName: normalized.fullName,
        email: normalized.email ?? null,
        phoneE164: normalized.phoneE164 ?? null,
        emailConsentAt: normalized.emailConsent ? new Date() : null,
        emailConsentSource: normalized.emailConsent ? normalized.emailConsentSource : "",
        whatsappOptInAt: normalized.whatsappOptIn ? new Date() : null,
        whatsappOptInSource: normalized.whatsappOptIn ? normalized.whatsappOptInSource : "",
        createdBy: ctx.user.id,
        status: "active",
      };
      let contactId: number;
      if (existing) {
        await db.update(messagingContacts).set({
          fullName: normalized.fullName,
          phoneE164: normalized.phoneE164 ?? existing.phoneE164,
          emailConsentAt: normalized.emailConsent ? new Date() : existing.emailConsentAt,
          emailConsentSource: normalized.emailConsent ? normalized.emailConsentSource : existing.emailConsentSource,
          whatsappOptInAt: normalized.whatsappOptIn ? new Date() : existing.whatsappOptInAt,
          whatsappOptInSource: normalized.whatsappOptIn ? normalized.whatsappOptInSource : existing.whatsappOptInSource,
        }).where(eq(messagingContacts.id, existing.id));
        contactId = existing.id;
        updated += 1;
      } else {
        const [contact] = await db.insert(messagingContacts).values(values).returning();
        contactId = contact.id;
        inserted += 1;
      }
      if (input.listId) {
        await db.insert(messagingListMembers).values({ workspaceId: input.workspaceId, listId: input.listId, contactId, addedBy: ctx.user.id }).onConflictDoNothing();
      }
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.contacts_imported", entityType: "messaging_import", entityId: input.workspaceId, metadata: { inserted, updated, listId: input.listId, consentInference: false } });
    return { inserted, updated, message: "Contacts were stored locally. Only explicitly supplied channel consent was recorded." };
  }),

  createSegment: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    channel,
    listIds: z.array(z.number().int().positive()).max(20).default([]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (input.listIds.length) {
      const lists = await getDb().select({ id: messagingLists.id }).from(messagingLists).where(and(eq(messagingLists.workspaceId, input.workspaceId), inArray(messagingLists.id, input.listIds)));
      if (lists.length !== new Set(input.listIds).size) throw new TRPCError({ code: "NOT_FOUND", message: "One or more segment lists are unavailable" });
    }
    const [{ id }] = await getDb().insert(messagingSegments).values({ workspaceId: input.workspaceId, name: input.name, channel: input.channel, definition: { listIds: input.listIds }, createdBy: ctx.user.id }).returning();
    return { id };
  }),

  createTemplate: authedQuery.input(workspaceInput.extend({
    channel,
    name: z.string().trim().min(2).max(180),
    subject: z.string().trim().max(300).default(""),
    body: z.string().trim().min(2).max(30_000),
    providerTemplateName: z.string().trim().max(255).default(""),
    languageCode: z.string().trim().regex(/^[a-z]{2,3}_[A-Z]{2}$/).default("en_US"),
    providerCategory: z.enum(["marketing", "utility", "authentication"]).default("marketing"),
    providerApproved: z.boolean().default(false),
    providerStatusEvidence: z.string().trim().max(3000).default(""),
    bodyParameters: z.array(z.string().trim().min(1).max(1024)).max(10).default([]),
  }).superRefine((value, context) => {
    if (value.channel === "email" && !value.subject) context.addIssue({ code: "custom", message: "Email templates require a subject" });
    if (value.channel === "whatsapp" && !value.providerTemplateName) context.addIssue({ code: "custom", message: "Enter the exact WhatsApp provider template name" });
    if (value.channel === "whatsapp" && value.providerApproved && !value.providerStatusEvidence) context.addIssue({ code: "custom", message: "Record where the provider approval was inspected" });
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [{ id }] = await getDb().insert(messagingTemplates).values({
      workspaceId: input.workspaceId,
      channel: input.channel,
      name: input.name,
      subject: input.subject,
      body: input.body,
      providerTemplateName: input.providerTemplateName,
      languageCode: input.languageCode,
      providerCategory: input.providerCategory,
      providerStatus: input.channel === "email" ? "not_applicable" : input.providerApproved ? "approved" : "unverified",
      providerStatusEvidence: input.providerStatusEvidence,
      providerConfig: { bodyParameters: input.bodyParameters },
      status: "active",
      createdBy: ctx.user.id,
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.template_created", entityType: "messaging_template", entityId: id, metadata: { channel: input.channel, providerApproval: input.channel === "whatsapp" ? input.providerApproved ? "human_reconciled" : "unverified" : "not_applicable" } });
    return { id };
  }),

  createCampaign: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    channel,
    connectionId: z.number().int().positive(),
    templateId: z.number().int().positive(),
    segmentId: z.number().int().positive(),
    scheduledFor: z.string().datetime().optional(),
    throttlePerMinute: z.number().int().min(1).max(120).default(20),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const scheduledFor = input.scheduledFor ? new Date(input.scheduledFor) : null;
    if (scheduledFor && scheduledFor <= new Date()) throw new TRPCError({ code: "BAD_REQUEST", message: "Campaign schedules must be in the future" });
    await assertCampaignReferences(input);
    const [{ id }] = await getDb().insert(messagingCampaigns).values({
      workspaceId: input.workspaceId,
      name: input.name,
      channel: input.channel,
      connectionId: input.connectionId,
      templateId: input.templateId,
      segmentId: input.segmentId,
      scheduledFor,
      throttlePerMinute: input.throttlePerMinute,
      createdBy: ctx.user.id,
      status: "draft",
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.campaign_created", entityType: "messaging_campaign", entityId: id, metadata: { providerRequest: false } });
    return { id };
  }),

  reviewCampaign: authedQuery.input(workspaceInput.extend({
    campaignId: z.number().int().positive(),
    decision: z.enum(["submit", "approve", "reject"]),
  })).mutation(async ({ ctx, input }) => {
    const campaign = await findCampaign(input.workspaceId, input.campaignId);
    if (input.decision === "submit") {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      if (!["draft", "rejected"].includes(campaign.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a draft or rejected campaign can be submitted" });
      await getDb().update(messagingCampaigns).set({ status: "waiting_review", approvedBy: null, approvedAt: null }).where(eq(messagingCampaigns.id, campaign.id));
    } else {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (campaign.status !== "waiting_review") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a waiting campaign can be reviewed" });
      if (mustBeSomeoneElse(campaign.createdBy, ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace administrator must review the campaign" });
      if (input.decision === "approve") {
        await assertCampaignReferences(campaign);
        await getDb().update(messagingCampaigns).set({ status: campaign.scheduledFor && campaign.scheduledFor > new Date() ? "scheduled" : "approved", approvedBy: ctx.user.id, approvedAt: new Date(), failureReason: "" }).where(eq(messagingCampaigns.id, campaign.id));
        await prepareCampaign(input.workspaceId, campaign.id, campaign.createdBy);
      } else {
        await getDb().update(messagingCampaigns).set({ status: "rejected" }).where(eq(messagingCampaigns.id, campaign.id));
      }
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `messaging.campaign_${input.decision}`, entityType: "messaging_campaign", entityId: campaign.id, metadata: { secondPersonReview: input.decision !== "submit", providerRequest: false } });
    return { ok: true };
  }),

  dispatchCampaign: authedQuery.input(workspaceInput.extend({ campaignId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findCampaign(input.workspaceId, input.campaignId);
    const result = await dispatchCampaign(input.workspaceId, input.campaignId);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.campaign_dispatched", entityType: "messaging_campaign", entityId: input.campaignId, metadata: { attempts: result.results.length, accepted: result.results.filter(row => row.status === "accepted").length, throttled: result.throttled, automaticRetries: 0 } });
    return result;
  }),

  cancelCampaign: authedQuery.input(workspaceInput.extend({ campaignId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findCampaign(input.workspaceId, input.campaignId);
    await getDb().update(messagingDeliveries).set({ status: "cancelled", completedAt: new Date(), error: "Cancelled before provider submission" }).where(and(eq(messagingDeliveries.workspaceId, input.workspaceId), eq(messagingDeliveries.campaignId, input.campaignId), eq(messagingDeliveries.status, "queued")));
    await getDb().update(messagingCampaigns).set({ status: "cancelled" }).where(eq(messagingCampaigns.id, input.campaignId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.campaign_cancelled", entityType: "messaging_campaign", entityId: input.campaignId });
    return { ok: true };
  }),

  createSequence: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(2).max(180),
    channel,
    connectionId: z.number().int().positive(),
    throttlePerMinute: z.number().int().min(1).max(120).default(10),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const expected = input.channel === "email" ? "resend" : "whatsapp";
    const connection = await getDb().query.connections.findFirst({ where: and(eq(connections.workspaceId, input.workspaceId), eq(connections.id, input.connectionId)) });
    if (!connection || connection.provider !== expected || connection.status !== "connected") throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Select a connected tenant-owned ${expected} connection` });
    const [{ id }] = await getDb().insert(messagingSequences).values({ workspaceId: input.workspaceId, name: input.name, channel: input.channel, connectionId: input.connectionId, throttlePerMinute: input.throttlePerMinute, createdBy: ctx.user.id, status: "draft" }).returning();
    return { id };
  }),

  addSequenceStep: authedQuery.input(workspaceInput.extend({
    sequenceId: z.number().int().positive(),
    templateId: z.number().int().positive(),
    position: z.number().int().min(1).max(20),
    delayMinutes: z.number().int().min(0).max(525600),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const sequence = await findSequence(input.workspaceId, input.sequenceId);
    if (!["draft", "rejected"].includes(sequence.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Approved sequences cannot be edited" });
    const template = await getDb().query.messagingTemplates.findFirst({ where: and(eq(messagingTemplates.workspaceId, input.workspaceId), eq(messagingTemplates.id, input.templateId)) });
    if (!template || template.channel !== sequence.channel || template.status !== "active") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Select an active template for the sequence channel" });
    const [{ id }] = await getDb().insert(messagingSequenceSteps).values({ workspaceId: input.workspaceId, sequenceId: input.sequenceId, templateId: input.templateId, position: input.position, delayMinutes: input.delayMinutes }).returning();
    return { id };
  }),

  reviewSequence: authedQuery.input(workspaceInput.extend({
    sequenceId: z.number().int().positive(),
    decision: z.enum(["submit", "approve", "reject"]),
  })).mutation(async ({ ctx, input }) => {
    const sequence = await findSequence(input.workspaceId, input.sequenceId);
    if (input.decision === "submit") {
      await assertWorkspaceWrite(ctx, input.workspaceId);
      const steps = await getDb().select({ id: messagingSequenceSteps.id }).from(messagingSequenceSteps).where(and(eq(messagingSequenceSteps.workspaceId, input.workspaceId), eq(messagingSequenceSteps.sequenceId, sequence.id))).limit(1);
      if (!steps.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Add a sequence step before review" });
      await getDb().update(messagingSequences).set({ status: "waiting_review", approvedBy: null, approvedAt: null }).where(eq(messagingSequences.id, sequence.id));
    } else {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      if (mustBeSomeoneElse(sequence.createdBy, ctx.user)) throw new TRPCError({ code: "FORBIDDEN", message: "A second workspace administrator must review the sequence" });
      if (sequence.status !== "waiting_review") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a waiting sequence can be reviewed" });
      await getDb().update(messagingSequences).set({ status: input.decision === "approve" ? "active" : "rejected", approvedBy: input.decision === "approve" ? ctx.user.id : null, approvedAt: input.decision === "approve" ? new Date() : null }).where(eq(messagingSequences.id, sequence.id));
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `messaging.sequence_${input.decision}`, entityType: "messaging_sequence", entityId: sequence.id, metadata: { secondPersonReview: input.decision !== "submit" } });
    return { ok: true };
  }),

  enrollSequence: authedQuery.input(workspaceInput.extend({
    sequenceId: z.number().int().positive(),
    contactId: z.number().int().positive(),
    idempotencyKey: z.string().uuid(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const result = await enrollSequence({ ...input, actorId: ctx.user.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.sequence_enrolled", entityType: "messaging_sequence", entityId: input.sequenceId, metadata: { contactId: input.contactId, deliveries: result.deliveryIds.length, reused: result.reused, providerRequest: false } });
    return result;
  }),

  dispatchSequence: authedQuery.input(workspaceInput.extend({ sequenceId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    await findSequence(input.workspaceId, input.sequenceId);
    const result = await dispatchSequence(input.workspaceId, input.sequenceId);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.sequence_dispatched", entityType: "messaging_sequence", entityId: input.sequenceId, metadata: { attempts: result.results.length, accepted: result.results.filter(row => row.status === "accepted").length, throttled: result.throttled, automaticRetries: 0 } });
    return result;
  }),

  suppressContact: authedQuery.input(workspaceInput.extend({
    contactId: z.number().int().positive(),
    channel,
    reason: z.enum(["unsubscribe", "manual"]),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const contact = await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, input.workspaceId), eq(messagingContacts.id, input.contactId)) });
    const address = input.channel === "email" ? contact?.email : contact?.phoneE164;
    if (!contact || !address) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The contact has no address for this channel" });
    await db.insert(messagingSuppressions).values({ workspaceId: input.workspaceId, contactId: contact.id, channel: input.channel, address, addressHash: suppressionHash(address), reason: input.reason, createdBy: ctx.user.id, active: true }).onConflictDoUpdate({
      target: [messagingSuppressions.workspaceId, messagingSuppressions.channel, messagingSuppressions.addressHash],
      set: { active: true, removedAt: null, reason: input.reason, createdBy: ctx.user.id, createdAt: new Date() },
    });
    await db.update(messagingContacts).set({ status: input.reason === "unsubscribe" ? "unsubscribed" : "suppressed" }).where(eq(messagingContacts.id, contact.id));
    await db.update(messagingDeliveries).set({ status: "suppressed", completedAt: new Date(), error: "Contact suppressed before provider submission" }).where(and(eq(messagingDeliveries.workspaceId, input.workspaceId), eq(messagingDeliveries.contactId, contact.id), eq(messagingDeliveries.provider, input.channel === "email" ? "resend" : "whatsapp"), eq(messagingDeliveries.status, "queued")));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "messaging.contact_suppressed", entityType: "messaging_contact", entityId: contact.id, metadata: { channel: input.channel, reason: input.reason } });
    return { ok: true };
  }),
});
