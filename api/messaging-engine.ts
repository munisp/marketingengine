import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  messagingCampaigns,
  messagingContacts,
  messagingDeliveries,
  messagingListMembers,
  messagingSegments,
  messagingSequenceSteps,
  messagingSequences,
  messagingSuppressions,
  messagingTemplates,
  workspaces,
  type MessagingContact,
  type MessagingDelivery,
  type MessagingTemplate,
} from "@db/pg-schema";
import { getDb } from "./queries/connection";
import { requireTenantSecret } from "./providers/tenant";
import { sendTenantResendEmail, sendTenantWhatsAppTemplate } from "./providers/messaging";
import { ProviderConfigurationError } from "./providers/http";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function requireActiveWorkspace(workspaceId: number) {
  const workspace = await getDb().query.workspaces.findFirst({ where: eq(workspaces.id, workspaceId) });
  if (!workspace || workspace.lifecycleStatus !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Workspace lifecycle state blocks provider dispatch" });
  }
}

export function normalizedEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizedPhone(value: string): string {
  return value.trim().replace(/[\s()-]/g, "");
}

export function suppressionHash(value: string): string {
  return hash(value.trim().toLowerCase());
}

export function hasChannelPermission(contact: MessagingContact, channel: "email" | "whatsapp"): boolean {
  if (contact.status === "archived") return false;
  return channel === "email"
    ? Boolean(contact.email && contact.emailConsentAt)
    : Boolean(contact.phoneE164 && contact.whatsappOptInAt);
}

async function requireTemplate(workspaceId: number, templateId: number, channel: "email" | "whatsapp") {
  const template = await getDb().query.messagingTemplates.findFirst({
    where: and(eq(messagingTemplates.workspaceId, workspaceId), eq(messagingTemplates.id, templateId)),
  });
  if (!template || template.channel !== channel || template.status !== "active") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Select an active template for the campaign channel" });
  }
  if (channel === "whatsapp" && (template.providerStatus !== "approved" || !template.providerStatusEvidence || !template.providerTemplateName)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "WhatsApp sends require the exact provider-approved template and human-recorded approval evidence. Local drafting is not provider approval.",
    });
  }
  return template;
}

async function requireConnectionChannel(workspaceId: number, connectionId: number, channel: "email" | "whatsapp") {
  const expected = channel === "email" ? "resend" : "whatsapp";
  const { connection } = await requireTenantSecret(workspaceId, connectionId);
  if (connection.provider !== expected) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${channel} campaigns require a tenant-owned ${expected} connection` });
  }
  if (connection.status !== "connected") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Test the tenant-owned connection successfully before preparing sends" });
  }
  return connection;
}

export async function assertCampaignReferences(input: {
  workspaceId: number;
  connectionId: number;
  templateId: number;
  segmentId: number;
  channel: "email" | "whatsapp";
}) {
  await requireConnectionChannel(input.workspaceId, input.connectionId, input.channel);
  await requireTemplate(input.workspaceId, input.templateId, input.channel);
  const segment = await getDb().query.messagingSegments.findFirst({
    where: and(eq(messagingSegments.workspaceId, input.workspaceId), eq(messagingSegments.id, input.segmentId)),
  });
  if (!segment || segment.channel !== input.channel) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Select a segment for the same messaging channel" });
  }
  return segment;
}

export async function prepareCampaign(workspaceId: number, campaignId: number, actorId: number) {
  const db = getDb();
  const campaign = await db.query.messagingCampaigns.findFirst({
    where: and(eq(messagingCampaigns.workspaceId, workspaceId), eq(messagingCampaigns.id, campaignId)),
  });
  if (!campaign || !campaign.approvedBy) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Independent campaign approval is required before recipient preparation" });
  }
  const existing = await db.select({ id: messagingDeliveries.id }).from(messagingDeliveries)
    .where(and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.campaignId, campaignId))).limit(1);
  if (existing.length) return { prepared: 0, skipped: 0, reused: true };
  const segment = await assertCampaignReferences(campaign);
  const listIds = (segment.definition.listIds ?? []).filter(Number.isSafeInteger);
  let listedContactIds: Set<number> | null = null;
  if (listIds.length) {
    const memberships = await db.select({ contactId: messagingListMembers.contactId }).from(messagingListMembers)
      .where(and(eq(messagingListMembers.workspaceId, workspaceId), inArray(messagingListMembers.listId, listIds)));
    listedContactIds = new Set(memberships.map(row => row.contactId));
  }
  const [contacts, suppressions] = await Promise.all([
    db.select().from(messagingContacts).where(eq(messagingContacts.workspaceId, workspaceId)).limit(5001),
    db.select().from(messagingSuppressions).where(and(eq(messagingSuppressions.workspaceId, workspaceId), eq(messagingSuppressions.channel, campaign.channel), eq(messagingSuppressions.active, true))),
  ]);
  if (contacts.length > 5000) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Split this audience into segments of at most 5,000 contacts" });
  const suppressed = new Set(suppressions.map(row => row.addressHash));
  let prepared = 0;
  let skipped = 0;
  const scheduledFor = campaign.scheduledFor ?? new Date();
  for (const contact of contacts) {
    const address = campaign.channel === "email" ? contact.email : contact.phoneE164;
    const eligible = (!listedContactIds || listedContactIds.has(contact.id))
      && hasChannelPermission(contact, campaign.channel)
      && address
      && !suppressed.has(suppressionHash(address));
    if (!eligible) { skipped += 1; continue; }
    const payloadHash = hash(JSON.stringify({ campaignId, contactId: contact.id, templateId: campaign.templateId, address }));
    const inserted = await db.insert(messagingDeliveries).values({
      workspaceId,
      campaignId,
      contactId: contact.id,
      connectionId: campaign.connectionId,
      templateId: campaign.templateId,
      requestedBy: actorId,
      provider: campaign.channel === "email" ? "resend" : "whatsapp",
      status: "queued",
      scheduledFor,
      idempotencyKey: `campaign:${campaignId}:contact:${contact.id}`,
      payloadHash,
    }).onConflictDoNothing().returning({ id: messagingDeliveries.id });
    if (inserted.length) prepared += 1;
    else skipped += 1;
  }
  await db.update(messagingCampaigns).set({ preparedAt: new Date() }).where(eq(messagingCampaigns.id, campaignId));
  return { prepared, skipped, reused: false };
}

function rendered(template: MessagingTemplate, contact: MessagingContact) {
  const firstName = contact.fullName.trim().split(/\s+/)[0] ?? contact.fullName;
  const replace = (value: string) => value
    .replaceAll("{{full_name}}", contact.fullName)
    .replaceAll("{{first_name}}", firstName);
  return { subject: replace(template.subject), body: replace(template.body) };
}

async function activeSuppression(workspaceId: number, channel: "email" | "whatsapp", address: string) {
  return getDb().query.messagingSuppressions.findFirst({
    where: and(
      eq(messagingSuppressions.workspaceId, workspaceId),
      eq(messagingSuppressions.channel, channel),
      eq(messagingSuppressions.addressHash, suppressionHash(address)),
      eq(messagingSuppressions.active, true),
    ),
  });
}

async function executeDelivery(delivery: MessagingDelivery) {
  await requireActiveWorkspace(delivery.workspaceId);
  const db = getDb();
  const [contact, template] = await Promise.all([
    db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, delivery.workspaceId), eq(messagingContacts.id, delivery.contactId)) }),
    db.query.messagingTemplates.findFirst({ where: and(eq(messagingTemplates.workspaceId, delivery.workspaceId), eq(messagingTemplates.id, delivery.templateId)) }),
  ]);
  if (!contact || !template) throw new TRPCError({ code: "NOT_FOUND", message: "Delivery contact or template is unavailable" });
  const channel = delivery.provider === "resend" ? "email" : "whatsapp";
  const address = channel === "email" ? contact.email : contact.phoneE164;
  if (!address || !hasChannelPermission(contact, channel)) {
    await db.update(messagingDeliveries).set({ status: "blocked", error: "Current channel consent is missing or the contact is no longer sendable", completedAt: new Date() }).where(eq(messagingDeliveries.id, delivery.id));
    return { id: delivery.id, status: "blocked" as const, externalCallMade: false };
  }
  if (await activeSuppression(delivery.workspaceId, channel, address)) {
    await db.update(messagingDeliveries).set({ status: "suppressed", error: "An active suppression blocks this recipient", completedAt: new Date() }).where(eq(messagingDeliveries.id, delivery.id));
    return { id: delivery.id, status: "suppressed" as const, externalCallMade: false };
  }
  const claimed = await db.update(messagingDeliveries).set({
    status: "sending",
    attemptCount: 1,
    lastAttemptAt: new Date(),
    error: "",
  }).where(and(
    eq(messagingDeliveries.workspaceId, delivery.workspaceId),
    eq(messagingDeliveries.id, delivery.id),
    eq(messagingDeliveries.status, "queued"),
    eq(messagingDeliveries.attemptCount, 0),
    lte(messagingDeliveries.scheduledFor, new Date()),
  )).returning();
  if (!claimed.length) return { id: delivery.id, status: "skipped" as const, externalCallMade: false };

  let externalCallMade = false;
  try {
    const { connection, secret } = await requireTenantSecret(delivery.workspaceId, delivery.connectionId);
    if (connection.status !== "connected") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The provider connection is not currently connected" });
    }
    const content = rendered(template, contact);
    const result = delivery.provider === "resend"
      ? await sendTenantResendEmail({
          secret,
          fromEmail: typeof connection.config?.fromEmail === "string" ? connection.config.fromEmail : "",
          to: contact.email!,
          subject: content.subject,
          text: `${content.body}\n\nTo opt out, reply ‘unsubscribe’.`,
          idempotencyKey: delivery.idempotencyKey,
          onExternalCall: () => { externalCallMade = true; },
        })
      : await sendTenantWhatsAppTemplate({
          secret,
          phoneNumberId: connection.externalAccountId ?? "",
          to: contact.phoneE164!,
          templateName: template.providerTemplateName,
          languageCode: template.languageCode,
          bodyParameters: template.providerConfig.bodyParameters ?? [],
          onExternalCall: () => { externalCallMade = true; },
        });
    await db.update(messagingDeliveries).set({
      status: "accepted",
      externalMessageId: result.externalMessageId,
      externalCallMade: true,
      providerAccepted: true,
      completedAt: new Date(),
      error: "",
    }).where(eq(messagingDeliveries.id, delivery.id));
    return { id: delivery.id, status: "accepted" as const, externalCallMade: true, externalMessageId: result.externalMessageId };
  } catch (error) {
    const blocked = error instanceof ProviderConfigurationError
      || (error instanceof TRPCError && error.code === "PRECONDITION_FAILED");
    const message = error instanceof Error ? error.message : "Provider send failed";
    await db.update(messagingDeliveries).set({
      status: blocked ? "blocked" : "failed",
      externalCallMade,
      providerAccepted: false,
      error: message,
      completedAt: new Date(),
    }).where(eq(messagingDeliveries.id, delivery.id));
    return { id: delivery.id, status: blocked ? "blocked" as const : "failed" as const, externalCallMade, message };
  }
}

async function recentAttempts(workspaceId: number, field: "campaign" | "sequence", id: number) {
  const db = getDb();
  if (field === "campaign") {
    return db.select({ id: messagingDeliveries.id }).from(messagingDeliveries).where(and(
      eq(messagingDeliveries.workspaceId, workspaceId),
      eq(messagingDeliveries.campaignId, id),
      gt(messagingDeliveries.lastAttemptAt, new Date(Date.now() - 60_000)),
    )).limit(121);
  }
  const steps = await db.select({ id: messagingSequenceSteps.id }).from(messagingSequenceSteps)
    .where(and(eq(messagingSequenceSteps.workspaceId, workspaceId), eq(messagingSequenceSteps.sequenceId, id)));
  if (!steps.length) return [];
  return db.select({ id: messagingDeliveries.id }).from(messagingDeliveries).where(and(
    eq(messagingDeliveries.workspaceId, workspaceId),
    inArray(messagingDeliveries.sequenceStepId, steps.map(step => step.id)),
    gt(messagingDeliveries.lastAttemptAt, new Date(Date.now() - 60_000)),
  )).limit(121);
}

export async function dispatchCampaign(workspaceId: number, campaignId: number) {
  const db = getDb();
  const campaign = await db.query.messagingCampaigns.findFirst({
    where: and(eq(messagingCampaigns.workspaceId, workspaceId), eq(messagingCampaigns.id, campaignId)),
  });
  if (!campaign || !campaign.approvedBy || !["approved", "scheduled", "dispatching", "completed"].includes(campaign.status)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an independently approved campaign can dispatch" });
  }
  if (campaign.status === "completed") {
    return { results: [], throttled: false, scheduled: false, completed: true, message: "The campaign is already complete; no provider request was made." };
  }
  if (campaign.scheduledFor && campaign.scheduledFor > new Date()) {
    return { results: [], throttled: false, scheduled: true, message: "The campaign is scheduled; no provider request was made." };
  }
  const attempts = await recentAttempts(workspaceId, "campaign", campaignId);
  const allowance = Math.min(25, Math.max(0, campaign.throttlePerMinute - attempts.length));
  if (!allowance) return { results: [], throttled: true, scheduled: false, message: "The one-minute campaign throttle has been reached; no provider request was made." };
  const due = await db.select().from(messagingDeliveries).where(and(
    eq(messagingDeliveries.workspaceId, workspaceId),
    eq(messagingDeliveries.campaignId, campaignId),
    eq(messagingDeliveries.status, "queued"),
    lte(messagingDeliveries.scheduledFor, new Date()),
  )).orderBy(asc(messagingDeliveries.id)).limit(allowance);
  await db.update(messagingCampaigns).set({ status: "dispatching" }).where(eq(messagingCampaigns.id, campaignId));
  const results = [];
  for (const delivery of due) {
    const result = await executeDelivery(delivery);
    results.push(result);
    if (result.status === "blocked") break;
  }
  const remaining = await db.select({ id: messagingDeliveries.id }).from(messagingDeliveries).where(and(
    eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.campaignId, campaignId), eq(messagingDeliveries.status, "queued"),
  )).limit(1);
  if (!remaining.length) {
    await db.update(messagingCampaigns).set({ status: "completed", completedAt: new Date() }).where(eq(messagingCampaigns.id, campaignId));
  }
  return {
    results,
    throttled: false,
    scheduled: false,
    message: "Dispatch attempt finished. Accepted means provider acceptance only; signed webhooks must establish delivery or later engagement.",
  };
}

export async function enrollSequence(input: {
  workspaceId: number;
  sequenceId: number;
  contactId: number;
  actorId: number;
  idempotencyKey: string;
}) {
  const db = getDb();
  const [sequence, contact] = await Promise.all([
    db.query.messagingSequences.findFirst({ where: and(eq(messagingSequences.workspaceId, input.workspaceId), eq(messagingSequences.id, input.sequenceId)) }),
    db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, input.workspaceId), eq(messagingContacts.id, input.contactId)) }),
  ]);
  if (!sequence || sequence.status !== "active" || !sequence.approvedBy) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an independently approved active sequence can enroll contacts" });
  }
  if (!contact || !hasChannelPermission(contact, sequence.channel)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Current channel-specific consent is required before sequence enrollment" });
  }
  const address = sequence.channel === "email" ? contact.email : contact.phoneE164;
  if (address && await activeSuppression(input.workspaceId, sequence.channel, address)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "An active suppression prevents sequence enrollment" });
  }
  const steps = await db.select().from(messagingSequenceSteps)
    .where(and(eq(messagingSequenceSteps.workspaceId, input.workspaceId), eq(messagingSequenceSteps.sequenceId, input.sequenceId)))
    .orderBy(asc(messagingSequenceSteps.position));
  if (!steps.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Add at least one sequence step before enrollment" });
  for (const step of steps) await requireTemplate(input.workspaceId, step.templateId, sequence.channel);
  let elapsed = 0;
  const deliveryIds: number[] = [];
  for (const step of steps) {
    elapsed += step.delayMinutes;
    const template = await db.query.messagingTemplates.findFirst({ where: eq(messagingTemplates.id, step.templateId) });
    const payloadHash = hash(JSON.stringify({ sequenceId: sequence.id, stepId: step.id, contactId: contact.id, body: template?.body }));
    const rows = await db.insert(messagingDeliveries).values({
      workspaceId: input.workspaceId,
      sequenceStepId: step.id,
      contactId: contact.id,
      connectionId: sequence.connectionId,
      templateId: step.templateId,
      requestedBy: input.actorId,
      provider: sequence.channel === "email" ? "resend" : "whatsapp",
      status: "queued",
      scheduledFor: new Date(Date.now() + elapsed * 60_000),
      idempotencyKey: `sequence-enrollment:${input.idempotencyKey}:step:${step.id}`,
      payloadHash,
    }).onConflictDoNothing().returning({ id: messagingDeliveries.id });
    if (rows[0]) deliveryIds.push(rows[0].id);
  }
  return { deliveryIds, reused: deliveryIds.length === 0, message: "Sequence deliveries were scheduled locally. No provider request or marketing consent inference occurred." };
}

export async function dispatchSequence(workspaceId: number, sequenceId: number) {
  const db = getDb();
  const sequence = await db.query.messagingSequences.findFirst({
    where: and(eq(messagingSequences.workspaceId, workspaceId), eq(messagingSequences.id, sequenceId)),
  });
  if (!sequence || sequence.status !== "active" || !sequence.approvedBy) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an active independently approved sequence can dispatch" });
  }
  const attempts = await recentAttempts(workspaceId, "sequence", sequenceId);
  const allowance = Math.min(25, Math.max(0, sequence.throttlePerMinute - attempts.length));
  if (!allowance) return { results: [], throttled: true, message: "The one-minute sequence throttle has been reached; no provider request was made." };
  const steps = await db.select({ id: messagingSequenceSteps.id }).from(messagingSequenceSteps)
    .where(and(eq(messagingSequenceSteps.workspaceId, workspaceId), eq(messagingSequenceSteps.sequenceId, sequenceId)));
  if (!steps.length) return { results: [], throttled: false, message: "No sequence steps exist." };
  const due = await db.select().from(messagingDeliveries).where(and(
    eq(messagingDeliveries.workspaceId, workspaceId),
    inArray(messagingDeliveries.sequenceStepId, steps.map(step => step.id)),
    eq(messagingDeliveries.status, "queued"),
    lte(messagingDeliveries.scheduledFor, new Date()),
  )).orderBy(asc(messagingDeliveries.scheduledFor), asc(messagingDeliveries.id)).limit(allowance);
  const results = [];
  for (const delivery of due) {
    const result = await executeDelivery(delivery);
    results.push(result);
    if (result.status === "blocked") break;
  }
  return { results, throttled: false, message: "Sequence dispatch attempted each due delivery at most once. Provider acceptance is not delivery." };
}
