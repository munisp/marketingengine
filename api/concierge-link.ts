// Concierge Engine link: website-form leads go on to the operator's Concierge CRM (Leads page), tagged with the
// channel and campaign they came from. The Concierge address is the platform setting CONCIERGE_BASE_URL (never tenant
// input); a workspace stores only its Concierge API key, sealed. A workspace administrator switches the link on and
// confirms once that these leads may be shared with their own Concierge workspace. Sending never blocks or undoes the
// form submission: the lead is saved first, then sent; the outcome is recorded on the lead and can be retried.
import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { conciergeLinks, crmLeads, touchpoints } from "@db/pg-schema";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { openText, sealText } from "./credential-vault";
import { authedQuery, createRouter } from "./middleware";
import { getDb, withTenantTransaction } from "./queries/connection";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const SEND_TIMEOUT_MS = 8_000;

export function conciergeBaseUrl(): string | null {
  const raw = process.env.CONCIERGE_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol)) return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

const sealContext = (workspaceId: number) => `concierge-link:${workspaceId}`;
const keyHint = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`;

type SendResult = { status: "sent"; conciergeLeadId: string } | { status: "failed"; error: string } | { status: "not_linked" };

/** Calls Concierge. Exported for tests; `fetchImpl` lets them stand in for the network. */
export async function postLeadToConcierge(
  base: string,
  apiKey: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(`${base}/v1/leads`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      redirect: "error",
    });
    const text = await res.text();
    let parsed: { lead?: { id?: string }; id?: string; error?: { message?: string } } = {};
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    if (res.ok) {
      const id = parsed.lead?.id ?? parsed.id;
      return id ? { ok: true, id: String(id).slice(0, 80) } : { ok: false, error: "Concierge accepted the lead but returned no lead id" };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, error: "Concierge refused the API key (it may be revoked, or lack the write scope)" };
    return { ok: false, error: `Concierge answered ${res.status}: ${(parsed.error?.message ?? text).slice(0, 200)}` };
  } catch (err) {
    const msg = err instanceof Error && err.name === "TimeoutError" ? "Concierge did not answer within 8 seconds" : "Concierge could not be reached";
    return { ok: false, error: msg };
  }
}

/** The body Concierge's POST /v1/leads expects, built from a Marketing Engine lead. */
export function conciergeLeadBody(lead: {
  leadReference: string; customerName: string; email: string | null; phoneE164: string | null; message: string;
  sourceChannel: string; workspaceId: number;
}, campaign: string | null) {
  return {
    kind: "person",
    name: lead.customerName,
    ...(lead.email ? { email: lead.email } : {}),
    ...(lead.phoneE164 ? { phone: lead.phoneE164 } : {}),
    notes: lead.message.slice(0, 2000),
    source: "api",
    channel: lead.sourceChannel,
    ...(campaign ? { campaign: campaign.slice(0, 180) } : {}),
    list_source: `marketing-engine:${lead.workspaceId}`,
    // The person filled in the form themselves. Accepting a privacy notice is not marketing consent.
    contact_basis: "self_reported",
    consent_marketing: false,
    // Retrying the same lead can never create a second Concierge lead.
    idempotency_key: `marketing-engine:${lead.leadReference}`,
  };
}

/** Sends one lead to Concierge if the workspace has an active link. Never throws. */
export async function sendLeadToConcierge(workspaceId: number, leadId: number, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const base = conciergeBaseUrl();
  try {
    const prepared = await withTenantTransaction({ workspaceId, userId: null }, async () => {
      const db = getDb();
      const link = await db.query.conciergeLinks.findFirst({ where: and(eq(conciergeLinks.workspaceId, workspaceId), eq(conciergeLinks.active, true)) });
      const lead = await db.query.crmLeads.findFirst({ where: and(eq(crmLeads.workspaceId, workspaceId), eq(crmLeads.id, leadId)) });
      if (!link || !lead || !base) return null;
      if (lead.conciergeStatus === "sent") return { already: lead.conciergeLeadId ?? "" } as const;
      const touch = lead.touchpointId
        ? await db.query.touchpoints.findFirst({ where: and(eq(touchpoints.workspaceId, workspaceId), eq(touchpoints.id, lead.touchpointId)) })
        : null;
      return { key: openText(link.apiKeyCiphertext, sealContext(workspaceId), link.keyVersion), body: conciergeLeadBody(lead, touch?.utmCampaign ?? null) };
    });
    if (!prepared) return { status: "not_linked" };
    if ("already" in prepared) return { status: "sent", conciergeLeadId: prepared.already ?? "" };
    const outcome = await postLeadToConcierge(base!, prepared.key, prepared.body, fetchImpl);
    await withTenantTransaction({ workspaceId, userId: null }, async () => {
      const db = getDb();
      const [row] = await db.select({ attempts: crmLeads.conciergeAttempts }).from(crmLeads).where(and(eq(crmLeads.workspaceId, workspaceId), eq(crmLeads.id, leadId)));
      await db.update(crmLeads).set(outcome.ok
        ? { conciergeStatus: "sent", conciergeLeadId: outcome.id, conciergeError: null, conciergeSentAt: new Date(), conciergeAttempts: (row?.attempts ?? 0) + 1, updatedAt: new Date() }
        : { conciergeStatus: "failed", conciergeError: outcome.error.slice(0, 300), conciergeAttempts: (row?.attempts ?? 0) + 1, updatedAt: new Date() })
        .where(and(eq(crmLeads.workspaceId, workspaceId), eq(crmLeads.id, leadId)));
    });
    return outcome.ok ? { status: "sent", conciergeLeadId: outcome.id } : { status: "failed", error: outcome.error };
  } catch (err) {
    console.error("concierge link: send failed", err instanceof Error ? err.message : err);
    return { status: "failed", error: "The lead could not be sent to Concierge" };
  }
}

export const conciergeLinkRouter = createRouter({
  get: authedQuery.input(workspaceInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const link = await getDb().query.conciergeLinks.findFirst({ where: eq(conciergeLinks.workspaceId, input.workspaceId) });
    return {
      available: conciergeBaseUrl() !== null,
      conciergeAddress: conciergeBaseUrl(),
      linked: !!link?.active,
      keyHint: link?.keyHint ?? null,
      updatedAt: link?.updatedAt ?? null,
    };
  }),

  save: authedQuery
    .input(workspaceInput.extend({
      apiKey: z.string().trim().regex(/^cek_[A-Za-z0-9_-]{16,200}$/, "Paste a Concierge API key (it starts with cek_)"),
      privacyConfirmed: z.literal(true, { message: "Confirm that these leads may be shared with your own Concierge workspace" }),
    }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspaceAdmin(ctx, input.workspaceId);
      const base = conciergeBaseUrl();
      if (!base) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Concierge is not set up on this platform" });
      // Check the key before keeping it: Concierge must accept it for reading leads (write implies read).
      const check = await fetch(`${base}/v1/leads?limit=1`, { headers: { authorization: `Bearer ${input.apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(SEND_TIMEOUT_MS), redirect: "error" }).catch(() => null);
      if (!check) throw new TRPCError({ code: "BAD_GATEWAY", message: "Concierge could not be reached; the key was not saved" });
      if (!check.ok) throw new TRPCError({ code: "BAD_REQUEST", message: check.status === 401 || check.status === 403 ? "Concierge did not accept this API key" : `Concierge answered ${check.status}; the key was not saved` });
      const sealed = sealText(input.apiKey, sealContext(input.workspaceId));
      const db = getDb();
      const existing = await db.query.conciergeLinks.findFirst({ where: eq(conciergeLinks.workspaceId, input.workspaceId) });
      const values = { apiKeyCiphertext: sealed.ciphertext, keyVersion: sealed.keyVersion, keyHint: keyHint(input.apiKey), active: true, updatedAt: new Date() };
      if (existing) await db.update(conciergeLinks).set(values).where(eq(conciergeLinks.id, existing.id));
      else await db.insert(conciergeLinks).values({ ...values, workspaceId: input.workspaceId, createdBy: ctx.user!.id });
      await recordAudit({
        workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "concierge_link.saved", entityType: "concierge_link", entityId: input.workspaceId,
        metadata: { keyHint: values.keyHint, privacyConfirmed: true, conciergeAddress: base },
      });
      return { linked: true, keyHint: values.keyHint, message: "New form leads will now be sent to Concierge." };
    }),

  remove: authedQuery.input(workspaceInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    await getDb().delete(conciergeLinks).where(eq(conciergeLinks.workspaceId, input.workspaceId));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "concierge_link.removed", entityType: "concierge_link", entityId: input.workspaceId });
    return { linked: false, message: "Leads are no longer sent to Concierge. The saved key was deleted." };
  }),

  /** Sends (or re-sends) one lead. Safe to repeat: Concierge de-duplicates on the lead reference. */
  send: authedQuery.input(workspaceInput.extend({ leadId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const lead = await getDb().query.crmLeads.findFirst({ where: and(eq(crmLeads.workspaceId, input.workspaceId), eq(crmLeads.id, input.leadId)) });
    if (!lead) throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
    // Runs inside this request's transaction (the sends' own transactions become savepoints), so it is awaited here.
    const result = await sendLeadToConcierge(input.workspaceId, input.leadId);
    await recordAudit({
      workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "concierge_link.lead_sent", entityType: "crm_lead", entityId: input.leadId, metadata: { status: result.status },
    });
    if (result.status === "not_linked") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Connect Concierge first (Leads → Send leads to Concierge)" });
    return result.status === "sent"
      ? { status: "sent" as const, conciergeLeadId: result.conciergeLeadId, message: "The lead is in Concierge." }
      : { status: "failed" as const, error: result.error, message: result.error };
  }),
});
