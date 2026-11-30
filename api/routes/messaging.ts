import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  messagingCampaigns,
  messagingContacts,
  messagingDeliveries,
  messagingEvents,
  messagingSequences,
  messagingSuppressions,
  type MessagingDelivery,
} from "@db/pg-schema";
import { requireTenantSecret } from "../providers/tenant";
import { dispatchCampaign, dispatchSequence, normalizedEmail, normalizedPhone, suppressionHash } from "../messaging-engine";
import { getDb, withSystemTransaction, withTenantTransaction } from "../queries/connection";

export const messagingRoutes = new Hono();
const limit = bodyLimit({ maxSize: 256 * 1024, onError: c => c.body(null, 413) });
const payloadDigest = (value: string) => createHash("sha256").update(value).digest("hex");

type TenantClaim = { workspace_id: number | string; delivery_id?: number | string | null; connection_id?: number | string | null };
function positiveId(value: number | string | null | undefined): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
async function resolve(functionName: string, provider: string, externalId: string): Promise<TenantClaim | null> {
  if (!externalId || externalId.length > 320) return null;
  return withSystemTransaction(null, async () => {
    const query = functionName === "resolve_messaging_delivery"
      ? sql`SELECT * FROM resolve_messaging_delivery(${provider}, ${externalId})`
      : functionName === "resolve_messaging_connection"
        ? sql`SELECT * FROM resolve_messaging_connection(${provider}, ${externalId})`
        : sql`SELECT * FROM resolve_messaging_inbox(${provider}, ${externalId})`;
    const result = await getDb().execute(query);
    return (result.rows as unknown as TenantClaim[])[0] ?? null;
  });
}
function equal(actual: Buffer, expected: Buffer): boolean {
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function verifyHmac(secret: string, rawBody: string, header: string | undefined): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const supplied = Buffer.from(header.slice(7), "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return supplied.length === 32 && equal(supplied, expected);
}
function verifySvix(rawBody: string, id: string, timestamp: string, signatures: string, secret: string): boolean {
  if (!id || id.length > 255 || !/^[0-9]{8,20}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp) * 1000) > 5 * 60_000) return false;
  const encoded = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let key = Buffer.from(secret);
  if (secret.startsWith("whsec_")) {
    try {
      const decoded = Buffer.from(encoded, "base64");
      if (decoded.length >= 16) key = decoded;
    } catch { return false; }
  }
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();
  return signatures.split(" ").slice(0, 20).some(token => {
    const [version, value] = token.split(",", 2);
    if (version !== "v1" || !value) return false;
    try { return equal(Buffer.from(value, "base64"), expected); } catch { return false; }
  });
}

const resendBody = z.object({
  type: z.string().max(60),
  created_at: z.string().datetime().optional(),
  data: z.object({
    email_id: z.string().max(255).optional(),
    message_id: z.string().max(255).optional(),
    from: z.string().max(500).optional(),
    to: z.array(z.string().max(500)).max(20).optional(),
    subject: z.string().max(1000).optional(),
    broadcast_id: z.string().max(255).optional(),
  }).passthrough(),
}).passthrough();

function resendAddress(value: string | undefined): string {
  if (!value) return "";
  const match = value.match(/<([^>]+)>/)?.[1] ?? value;
  try { return z.string().email().parse(normalizedEmail(match)); } catch { return ""; }
}

async function suppress(input: {
  workspaceId: number;
  contactId: number | null;
  channel: "email" | "whatsapp";
  address: string;
  reason: "unsubscribe" | "bounce" | "complaint" | "provider_suppression";
  eventId: string;
}) {
  const db = getDb();
  const address = input.channel === "email" ? normalizedEmail(input.address) : normalizedPhone(input.address);
  if (!address) return;
  await db.insert(messagingSuppressions).values({
    workspaceId: input.workspaceId,
    contactId: input.contactId,
    channel: input.channel,
    address,
    addressHash: suppressionHash(address),
    reason: input.reason,
    sourceEventId: input.eventId,
    active: true,
  }).onConflictDoUpdate({
    target: [messagingSuppressions.workspaceId, messagingSuppressions.channel, messagingSuppressions.addressHash],
    set: { active: true, removedAt: null, reason: input.reason, sourceEventId: input.eventId },
  });
  if (input.contactId) {
    await db.update(messagingContacts).set({ status: input.reason === "unsubscribe" ? "unsubscribed" : "suppressed" }).where(and(eq(messagingContacts.workspaceId, input.workspaceId), eq(messagingContacts.id, input.contactId)));
    await db.update(messagingDeliveries).set({ status: "suppressed", completedAt: new Date(), error: `Suppressed by signed ${input.reason} event` }).where(and(eq(messagingDeliveries.workspaceId, input.workspaceId), eq(messagingDeliveries.contactId, input.contactId), eq(messagingDeliveries.provider, input.channel === "email" ? "resend" : "whatsapp"), eq(messagingDeliveries.status, "queued")));
  }
}

async function insertEvent(input: {
  workspaceId: number;
  deliveryId: number | null;
  contactId: number | null;
  provider: "resend" | "whatsapp";
  externalEventId: string;
  externalMessageId: string;
  eventType: string;
  payloadHash: string;
  details: Record<string, unknown>;
  occurredAt: Date;
}): Promise<boolean> {
  const inserted = await getDb().insert(messagingEvents).values({
    ...input,
    signatureVerified: true,
  }).onConflictDoNothing({ target: [messagingEvents.provider, messagingEvents.externalEventId] }).returning({ id: messagingEvents.id });
  if (inserted.length) return true;
  const existing = await getDb().query.messagingEvents.findFirst({ where: and(eq(messagingEvents.workspaceId, input.workspaceId), eq(messagingEvents.provider, input.provider), eq(messagingEvents.externalEventId, input.externalEventId)) });
  if (!existing || existing.payloadHash !== input.payloadHash) throw new Error("Signed event idempotency conflict");
  return false;
}

const deliveryStateRank: Record<string, number> = {
  queued: 0,
  sending: 0,
  accepted: 0,
  sent: 10,
  failed: 15,
  delivered: 20,
  bounced: 25,
  opened: 30,
  clicked: 40,
  complained: 50,
  replied: 60,
};

async function advanceDelivery(
  delivery: MessagingDelivery,
  nextStatus: string,
  occurredAt: Date,
  error?: string,
): Promise<boolean> {
  if (delivery.lastEventAt && occurredAt < delivery.lastEventAt) return false;
  if ((deliveryStateRank[nextStatus] ?? 0) < (deliveryStateRank[delivery.status] ?? 0)) return false;
  const unchangedVersion = delivery.lastEventAt
    ? eq(messagingDeliveries.lastEventAt, delivery.lastEventAt)
    : isNull(messagingDeliveries.lastEventAt);
  const updated = await getDb().update(messagingDeliveries).set({
    status: nextStatus,
    lastEventAt: occurredAt,
    ...(["failed", "bounced", "complained"].includes(nextStatus) ? { completedAt: occurredAt } : {}),
    ...(error ? { error } : {}),
  }).where(and(
    eq(messagingDeliveries.workspaceId, delivery.workspaceId),
    eq(messagingDeliveries.id, delivery.id),
    eq(messagingDeliveries.status, delivery.status),
    unchangedVersion,
  )).returning({ id: messagingDeliveries.id });
  return updated.length === 1;
}

messagingRoutes.post("/internal/run-due", bodyLimit({ maxSize: 1024, onError: c => c.body(null, 413) }), async c => {
  const token = process.env.AUTOMATION_INTERNAL_TOKEN?.trim();
  if (!token) return c.json({ status: "blocked", message: "AUTOMATION_INTERNAL_TOKEN is not configured" }, 503);
  const authorization = c.req.header("authorization") ?? "";
  const supplied = Buffer.from(authorization.startsWith("Bearer ") ? authorization.slice(7) : "");
  if (!equal(supplied, Buffer.from(token))) return c.json({ status: "unauthorized" }, 401);

  const work = await withSystemTransaction(null, async () => {
    const db = getDb();
    const campaigns = await db.select({ workspaceId: messagingCampaigns.workspaceId, id: messagingCampaigns.id }).from(messagingCampaigns).where(and(
      inArray(messagingCampaigns.status, ["approved", "scheduled", "dispatching"]),
      sql`${messagingCampaigns.approvedBy} IS NOT NULL`,
      sql`EXISTS (
        SELECT 1 FROM messaging_deliveries md
        WHERE md.workspace_id = ${messagingCampaigns.workspaceId}
          AND md.campaign_id = ${messagingCampaigns.id}
          AND md.status = 'queued' AND md.scheduled_for <= now()
      )`,
    )).orderBy(messagingCampaigns.id).limit(50);
    const sequences = await db.select({ workspaceId: messagingSequences.workspaceId, id: messagingSequences.id }).from(messagingSequences).where(and(
      eq(messagingSequences.status, "active"),
      sql`${messagingSequences.approvedBy} IS NOT NULL`,
      sql`EXISTS (
        SELECT 1 FROM messaging_deliveries md
        JOIN messaging_sequence_steps ms ON ms.workspace_id = md.workspace_id AND ms.id = md.sequence_step_id
        WHERE md.workspace_id = ${messagingSequences.workspaceId}
          AND ms.sequence_id = ${messagingSequences.id}
          AND md.status = 'queued' AND md.scheduled_for <= now()
      )`,
    )).orderBy(messagingSequences.id).limit(50);
    return { campaigns, sequences };
  });
  const outcomes: Array<Record<string, unknown>> = [];
  for (const campaign of work.campaigns) {
    try {
      const result = await withTenantTransaction({ workspaceId: campaign.workspaceId, userId: null }, () => dispatchCampaign(campaign.workspaceId, campaign.id));
      outcomes.push({ kind: "campaign", workspaceId: campaign.workspaceId, id: campaign.id, status: "completed", attempts: result.results.length, throttled: result.throttled });
    } catch (error) {
      outcomes.push({ kind: "campaign", workspaceId: campaign.workspaceId, id: campaign.id, status: "failed", message: error instanceof Error ? error.message.slice(0, 500) : "Dispatch failed" });
    }
  }
  for (const sequence of work.sequences) {
    try {
      const result = await withTenantTransaction({ workspaceId: sequence.workspaceId, userId: null }, () => dispatchSequence(sequence.workspaceId, sequence.id));
      outcomes.push({ kind: "sequence", workspaceId: sequence.workspaceId, id: sequence.id, status: "completed", attempts: result.results.length, throttled: result.throttled });
    } catch (error) {
      outcomes.push({ kind: "sequence", workspaceId: sequence.workspaceId, id: sequence.id, status: "failed", message: error instanceof Error ? error.message.slice(0, 500) : "Dispatch failed" });
    }
  }
  return c.json({ status: "completed", claimed: work.campaigns.length + work.sequences.length, automaticProviderRetries: 0, outcomes });
});

messagingRoutes.post("/resend", limit, async c => {
  let rawBody: string;
  try { rawBody = await c.req.text(); } catch { return c.json({ error: "Invalid body" }, 400); }
  let parsedJson: unknown;
  try { parsedJson = JSON.parse(rawBody); } catch { return c.json({ error: "Invalid JSON" }, 400); }
  const parsed = resendBody.safeParse(parsedJson);
  if (!parsed.success) return c.json({ error: "Invalid Resend event" }, 400);
  const body = parsed.data;
  const svixId = c.req.header("svix-id") ?? "";
  const timestamp = c.req.header("svix-timestamp") ?? "";
  const signatures = c.req.header("svix-signature") ?? "";
  const inbound = body.type === "email.received";
  const recipient = resendAddress(body.data.to?.[0]);
  const claim = inbound
    ? await resolve("resolve_messaging_inbox", "resend", recipient)
    : await resolve("resolve_messaging_delivery", "resend", body.data.email_id ?? "");
  const workspaceId = positiveId(claim?.workspace_id);
  if (!claim || !workspaceId) return c.json({ status: "ignored", reason: "No matching tenant delivery or inbound address" }, 202);

  const secret = await withTenantTransaction({ workspaceId, userId: null }, async () => {
    const deliveryId = positiveId(claim.delivery_id);
    const connectionId = positiveId(claim.connection_id);
    const resolvedConnectionId = connectionId ?? (deliveryId
      ? (await getDb().query.messagingDeliveries.findFirst({ where: and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.id, deliveryId)) }))?.connectionId
      : null);
    if (!resolvedConnectionId) return null;
    return (await requireTenantSecret(workspaceId, resolvedConnectionId)).secret.webhookSecret ?? null;
  });
  const signingSecret = process.env.RESEND_WEBHOOK_SIGNING_SECRET?.trim() || secret;
  if (!signingSecret) return c.json({ status: "blocked", reason: "Resend webhook signing is not configured" }, 503);
  if (!verifySvix(rawBody, svixId, timestamp, signatures, signingSecret)) return c.json({ error: "Invalid or expired Resend signature" }, 401);

  try {
    const result = await withTenantTransaction({ workspaceId, userId: null }, async () => {
      const db = getDb();
      const deliveryId = positiveId(claim.delivery_id);
      const delivery = deliveryId ? await db.query.messagingDeliveries.findFirst({ where: and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.id, deliveryId)) }) : null;
      if (!inbound && (!delivery || delivery.externalMessageId !== body.data.email_id || delivery.provider !== "resend")) throw new Error("Delivery claim mismatch");
      const sender = resendAddress(body.data.from);
      const inboundContact = inbound && sender ? await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, workspaceId), eq(messagingContacts.email, sender)) }) : null;
      const occurredAt = body.created_at ? new Date(body.created_at) : new Date();
      const externalMessageId = body.data.email_id ?? body.data.message_id ?? svixId;
      const fresh = await insertEvent({
        workspaceId,
        deliveryId: delivery?.id ?? null,
        contactId: delivery?.contactId ?? inboundContact?.id ?? null,
        provider: "resend",
        externalEventId: svixId,
        externalMessageId,
        eventType: body.type,
        payloadHash: payloadDigest(rawBody),
        details: {
          from: sender || null,
          to: (body.data.to ?? []).map(resendAddress).filter(Boolean).slice(0, 20),
          subject: body.data.subject?.slice(0, 1000) ?? null,
          broadcastId: body.data.broadcast_id ?? null,
          inboundCorrelation: inbound ? "not_inferred" : "provider_email_id",
          marketingPermissionInferred: false,
        },
        occurredAt,
      });
      if (!fresh) return { status: "duplicate" };
      if (delivery) {
        const state = ({
          "email.sent": "sent",
          "email.delivered": "delivered",
          "email.opened": "opened",
          "email.clicked": "clicked",
          "email.bounced": "bounced",
          "email.complained": "complained",
          "email.failed": "failed",
        } as Record<string, string>)[body.type];
        if (state) {
          await advanceDelivery(delivery, state, occurredAt, ["failed", "bounced", "complained"].includes(state) ? `Signed provider event: ${body.type}` : undefined);
        } else if (body.type === "email.delivery_delayed" && (!delivery.lastEventAt || occurredAt >= delivery.lastEventAt)) {
          await db.update(messagingDeliveries).set({ error: "Provider reported delayed delivery; final delivery is not established" }).where(and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.id, delivery.id)));
        }
        if (["email.bounced", "email.complained", "email.suppressed"].includes(body.type)) {
          const contact = await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, workspaceId), eq(messagingContacts.id, delivery.contactId)) });
          await suppress({
            workspaceId,
            contactId: delivery.contactId,
            channel: "email",
            address: contact?.email ?? recipient,
            reason: body.type === "email.bounced" ? "bounce" : body.type === "email.complained" ? "complaint" : "provider_suppression",
            eventId: svixId,
          });
        }
      }
      return { status: "persisted", eventType: body.type, inbound, providerAcceptanceOnly: false };
    });
    return c.json(result, 200);
  } catch {
    return c.json({ error: "The signed event could not be persisted idempotently" }, 409);
  }
});

messagingRoutes.get("/whatsapp", async c => {
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  const supplied = c.req.query("hub.verify_token") ?? "";
  const challenge = c.req.query("hub.challenge") ?? "";
  if (!expected) return c.json({ error: "WhatsApp webhook verification is not configured" }, 503);
  if (c.req.query("hub.mode") !== "subscribe" || !challenge || challenge.length > 4096 || !equal(Buffer.from(supplied), Buffer.from(expected))) return c.body(null, 403);
  return c.text(challenge, 200);
});

type WhatsAppItem = {
  phoneNumberId: string;
  eventId: string;
  externalMessageId: string;
  eventType: string;
  occurredAt: Date;
  details: Record<string, unknown>;
  replyToExternalId: string | null;
  optOut: boolean;
};
const whatsappBody = z.object({ entry: z.array(z.object({ changes: z.array(z.object({ value: z.record(z.string(), z.unknown()) })).max(100) })).max(20) }).passthrough();
function whatsappItems(body: z.infer<typeof whatsappBody>): WhatsAppItem[] {
  const items: WhatsAppItem[] = [];
  for (const entry of body.entry) for (const change of entry.changes) {
    const value = change.value;
    const metadata = value.metadata as { phone_number_id?: unknown } | undefined;
    const phoneNumberId = typeof metadata?.phone_number_id === "string" ? metadata.phone_number_id : "";
    if (!/^[0-9]{5,30}$/.test(phoneNumberId)) continue;
    const statuses = Array.isArray(value.statuses) ? value.statuses.slice(0, 100) : [];
    for (const raw of statuses) {
      if (typeof raw !== "object" || raw === null) continue;
      const status = raw as Record<string, unknown>;
      if (typeof status.id !== "string" || typeof status.status !== "string" || !["sent", "delivered", "read", "failed"].includes(status.status)) continue;
      const seconds = Number(status.timestamp);
      items.push({
        phoneNumberId,
        eventId: `${status.id}:${status.status}`.slice(0, 320),
        externalMessageId: status.id.slice(0, 255),
        eventType: `whatsapp.status.${status.status}`,
        occurredAt: Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(),
        details: { recipientId: typeof status.recipient_id === "string" ? status.recipient_id : null, errors: Array.isArray(status.errors) ? status.errors.slice(0, 5) : [], conversationPricingIsSpend: false },
        replyToExternalId: null,
        optOut: false,
      });
    }
    const messages = Array.isArray(value.messages) ? value.messages.slice(0, 100) : [];
    for (const raw of messages) {
      if (typeof raw !== "object" || raw === null) continue;
      const message = raw as Record<string, unknown>;
      if (typeof message.id !== "string" || typeof message.from !== "string") continue;
      const text = typeof message.text === "object" && message.text !== null && typeof (message.text as Record<string, unknown>).body === "string" ? String((message.text as Record<string, unknown>).body).slice(0, 4000) : "";
      const context = message.context as { id?: unknown } | undefined;
      const replyToExternalId = typeof context?.id === "string" ? context.id.slice(0, 255) : null;
      const seconds = Number(message.timestamp);
      items.push({
        phoneNumberId,
        eventId: `${message.id}:received`.slice(0, 320),
        externalMessageId: message.id.slice(0, 255),
        eventType: "whatsapp.message.received",
        occurredAt: Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(),
        details: { from: normalizedPhone(message.from.startsWith("+") ? message.from : `+${message.from}`), messageType: typeof message.type === "string" ? message.type.slice(0, 40) : "unknown", text: text || null, replyToExternalId, marketingPermissionInferred: false },
        replyToExternalId,
        optOut: ["stop", "unsubscribe", "cancel", "end", "quit"].includes(text.trim().toLowerCase()),
      });
    }
  }
  return items.slice(0, 500);
}

messagingRoutes.post("/whatsapp", limit, async c => {
  let rawBody: string;
  try { rawBody = await c.req.text(); } catch { return c.json({ error: "Invalid body" }, 400); }
  let json: unknown;
  try { json = JSON.parse(rawBody); } catch { return c.json({ error: "Invalid JSON" }, 400); }
  const parsed = whatsappBody.safeParse(json);
  if (!parsed.success) return c.json({ error: "Invalid WhatsApp event" }, 400);
  const items = whatsappItems(parsed.data);
  if (!items.length) return c.json({ status: "ignored", reason: "No supported status or inbound message" }, 202);
  const outcomes: Array<Record<string, unknown>> = [];
  for (const item of items) {
    const claim = await resolve("resolve_messaging_connection", "whatsapp", item.phoneNumberId);
    const workspaceId = positiveId(claim?.workspace_id);
    const connectionId = positiveId(claim?.connection_id);
    if (!workspaceId || !connectionId) { outcomes.push({ eventId: item.eventId, status: "ignored" }); continue; }
    const tenantSecret = await withTenantTransaction({ workspaceId, userId: null }, async () => (await requireTenantSecret(workspaceId, connectionId)).secret.appSecret ?? null);
    const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() || tenantSecret;
    if (!appSecret) return c.json({ status: "blocked", reason: "WhatsApp app-secret verification is not configured" }, 503);
    if (!verifyHmac(appSecret, rawBody, c.req.header("x-hub-signature-256"))) return c.json({ error: "Invalid WhatsApp signature" }, 401);
    try {
      const outcome = await withTenantTransaction({ workspaceId, userId: null }, async () => {
        const db = getDb();
        const statusItem = item.eventType.startsWith("whatsapp.status.");
        const delivery = statusItem
          ? await db.query.messagingDeliveries.findFirst({ where: and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.provider, "whatsapp"), eq(messagingDeliveries.externalMessageId, item.externalMessageId)) })
          : item.replyToExternalId
            ? await db.query.messagingDeliveries.findFirst({ where: and(eq(messagingDeliveries.workspaceId, workspaceId), eq(messagingDeliveries.provider, "whatsapp"), eq(messagingDeliveries.externalMessageId, item.replyToExternalId)) })
            : null;
        if (statusItem && (!delivery || delivery.connectionId !== connectionId)) throw new Error("Delivery claim mismatch");
        const from = typeof item.details.from === "string" ? item.details.from : "";
        const inboundContact = !statusItem && from ? await db.query.messagingContacts.findFirst({ where: and(eq(messagingContacts.workspaceId, workspaceId), eq(messagingContacts.phoneE164, from)) }) : null;
        const fresh = await insertEvent({
          workspaceId,
          deliveryId: delivery?.id ?? null,
          contactId: delivery?.contactId ?? inboundContact?.id ?? null,
          provider: "whatsapp",
          externalEventId: item.eventId,
          externalMessageId: item.externalMessageId,
          eventType: item.eventType,
          payloadHash: payloadDigest(rawBody),
          details: { ...item.details, inboundCorrelation: statusItem ? "provider_message_id" : delivery ? "explicit_reply_context" : "not_inferred" },
          occurredAt: item.occurredAt,
        });
        if (!fresh) return { eventId: item.eventId, status: "duplicate" };
        if (statusItem && delivery) {
          const state = item.eventType.slice("whatsapp.status.".length);
          await advanceDelivery(delivery, state, item.occurredAt, state === "failed" ? "Signed WhatsApp provider status: failed" : undefined);
        } else if (delivery) {
          await advanceDelivery(delivery, "replied", item.occurredAt);
        }
        if (item.optOut && inboundContact) {
          await suppress({ workspaceId, contactId: inboundContact.id, channel: "whatsapp", address: from, reason: "unsubscribe", eventId: item.eventId });
        }
        return { eventId: item.eventId, status: "persisted", replyCorrelation: delivery && !statusItem ? "explicit_context" : null, marketingPermissionInferred: false };
      });
      outcomes.push(outcome);
    } catch {
      return c.json({ error: "The signed WhatsApp event could not be persisted idempotently" }, 409);
    }
  }
  return c.json({ status: "completed", outcomes }, 200);
});
