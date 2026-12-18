import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { crmLeads, touchpoints } from "@db/pg-schema";
import { getDb, withSystemTransaction, withTenantTransaction } from "../queries/connection";
import { sendLeadToConcierge } from "../concierge-link";

export const acquisitionRoutes = new Hono();
const limit = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.body(null, 413) });
const uuid = z.string().uuid();
const identity = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);
const short = (length: number) => z.string().trim().max(length);
const clickIds = z.object({ gclid: short(180).optional(), gbraid: short(180).optional(), wbraid: short(180).optional(), fbclid: short(180).optional(), ttclid: short(180).optional(), li_fat_id: short(180).optional() }).strict();
const touchpointBody = z.object({
  token: z.string().min(20).max(128), eventId: uuid, anonymousKey: identity, sessionKey: identity, occurredAt: z.string().datetime(),
  landingPath: z.string().startsWith("/").max(1000), referrerHost: z.string().max(255).optional(), consentGranted: z.literal(true),
  utmSource: short(120).optional(), utmMedium: short(120).optional(), utmCampaign: short(180).optional(), utmContent: short(180).optional(), utmTerm: short(180).optional(), clickIds: clickIds.default({}),
});
const leadBody = z.object({
  token: z.string().min(20).max(128), submissionId: uuid, formStartedAt: z.number().int().nonnegative(), website: z.string().max(0),
  customerName: z.string().trim().min(2).max(160), email: z.string().trim().email().max(320).optional().or(z.literal("")), phoneE164: z.string().regex(/^\+[1-9][0-9]{6,14}$/).optional().or(z.literal("")),
  message: z.string().trim().max(4000), privacyAccepted: z.literal(true), anonymousKey: identity.optional(), sessionKey: identity.optional(),
});

function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
async function requestJson(c: Context): Promise<unknown | null> {
  try { return await c.req.json(); } catch { return null; }
}
function origin(value: string | undefined): string | null {
  if (!value) return null;
  try { return new URL(value).origin; } catch { return null; }
}
function requestIpHash(c: { req: { header: (name: string) => string | undefined } }): string {
  const secret = process.env.PUBLIC_FORM_HASH_KEY?.trim() || process.env.APP_SECRET?.trim();
  if (!secret) throw new Error("PUBLIC_FORM_HASH_KEY or APP_SECRET is required for public form abuse controls");
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim().slice(0, 100) || "unknown";
  return createHmac("sha256", secret).update(ip).digest("hex");
}
function cors(c: { header: (name: string, value: string) => void }, allowedOrigin: string) {
  c.header("Access-Control-Allow-Origin", allowedOrigin);
  c.header("Vary", "Origin");
  c.header("Access-Control-Allow-Headers", "content-type,x-lead-form-token");
  c.header("Access-Control-Allow-Methods", "POST,OPTIONS");
  c.header("Cache-Control", "no-store");
}
type FormClaim = { workspace_id: number; lead_form_id: number; market_profile_id: number | null; response_sla_minutes: number; accepted: boolean };
type TouchClaim = { workspace_id: number; lead_form_id: number; accepted: boolean };
type RawFormClaim = { [K in keyof FormClaim]: FormClaim[K] extends number | null ? number | string | null : FormClaim[K] extends number ? number | string : FormClaim[K] };
type RawTouchClaim = { [K in keyof TouchClaim]: TouchClaim[K] extends number ? number | string : TouchClaim[K] };
function positiveInteger(value: number | string | null): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error("The public-form function returned an invalid tenant identifier");
  return parsed;
}
function formClaim(raw: RawFormClaim | null): FormClaim | null {
  return raw ? { workspace_id: positiveInteger(raw.workspace_id), lead_form_id: positiveInteger(raw.lead_form_id), market_profile_id: raw.market_profile_id === null ? null : positiveInteger(raw.market_profile_id), response_sla_minutes: positiveInteger(raw.response_sla_minutes), accepted: raw.accepted === true } : null;
}
function touchClaim(raw: RawTouchClaim | null): TouchClaim | null {
  return raw ? { workspace_id: positiveInteger(raw.workspace_id), lead_form_id: positiveInteger(raw.lead_form_id), accepted: raw.accepted === true } : null;
}

acquisitionRoutes.options("/forms/submit", async (c) => {
  const allowedOrigin = origin(c.req.header("origin"));
  const token = c.req.header("x-lead-form-token") ?? "";
  if (!allowedOrigin) return c.body(null, 403);
  const found = await withSystemTransaction(null, async () => (await getDb().execute(sql`SELECT * FROM find_active_lead_form(${hash(token)}, ${allowedOrigin})`)).rows);
  if (!found.length) return c.body(null, 403);
  cors(c, allowedOrigin);
  return c.body(null, 204);
});

acquisitionRoutes.options("/touchpoints", async (c) => {
  const allowedOrigin = origin(c.req.header("origin"));
  const token = c.req.header("x-lead-form-token") ?? "";
  if (!allowedOrigin) return c.body(null, 403);
  const found = await withSystemTransaction(null, async () => (await getDb().execute(sql`SELECT * FROM find_active_lead_form(${hash(token)}, ${allowedOrigin})`)).rows);
  if (!found.length) return c.body(null, 403);
  cors(c, allowedOrigin);
  return c.body(null, 204);
});

acquisitionRoutes.post("/touchpoints", limit, async (c) => {
  const allowedOrigin = origin(c.req.header("origin"));
  if (!allowedOrigin) return c.json({ error: "An allow-listed HTTPS origin is required" }, 403);
  const parsed = touchpointBody.safeParse(await requestJson(c));
  if (!parsed.success) { cors(c, allowedOrigin); return c.json({ error: "Invalid touchpoint" }, 400); }
  const input = parsed.data;
  const occurred = new Date(input.occurredAt);
  if (occurred.getTime() < Date.now() - 30 * 86_400_000 || occurred.getTime() > Date.now() + 300_000) { cors(c, allowedOrigin); return c.json({ error: "Touchpoint time is outside the accepted window" }, 400); }
  const claim = await withSystemTransaction(null, async () => touchClaim(((await getDb().execute(sql`SELECT * FROM claim_public_touchpoint(${hash(input.token)}, ${allowedOrigin}, ${requestIpHash(c)}, ${hash(`${input.eventId}:touchpoint`)})`)).rows as unknown as RawTouchClaim[])[0] ?? null));
  cors(c, allowedOrigin);
  if (!claim) return c.json({ error: "Form token or origin was not accepted" }, 403);
  if (!claim.accepted) return c.json({ error: "Duplicate event or rate limit reached; no automatic retry is required" }, 429);
  const saved = await withTenantTransaction({ workspaceId: claim.workspace_id, userId: null }, async () => {
    const [row] = await getDb().insert(touchpoints).values({ workspaceId: claim.workspace_id, leadFormId: claim.lead_form_id, anonymousKey: input.anonymousKey, sessionKey: input.sessionKey, occurredAt: occurred, landingPath: input.landingPath, referrerHost: input.referrerHost || null, utmSource: input.utmSource || null, utmMedium: input.utmMedium || null, utmCampaign: input.utmCampaign || null, utmContent: input.utmContent || null, utmTerm: input.utmTerm || null, clickIds: input.clickIds, consentBasis: "explicit_consent" }).returning({ id: touchpoints.id });
    return row;
  });
  return c.json({ status: "persisted", touchpointId: saved.id }, 201);
});

acquisitionRoutes.post("/forms/submit", limit, async (c) => {
  const allowedOrigin = origin(c.req.header("origin"));
  if (!allowedOrigin) return c.json({ error: "An allow-listed HTTPS origin is required" }, 403);
  const parsed = leadBody.safeParse(await requestJson(c));
  if (!parsed.success) { cors(c, allowedOrigin); return c.json({ error: "Check the required contact and privacy fields" }, 400); }
  const input = parsed.data;
  const elapsed = Date.now() - input.formStartedAt;
  if (input.website || elapsed < 2000 || elapsed > 86_400_000 || (!input.email && !input.phoneE164)) { cors(c, allowedOrigin); return c.json({ error: "Submission was not accepted" }, 400); }
  const submissionHash = hash(`${hash(input.token)}:${input.submissionId}`);
  const claim = await withSystemTransaction(null, async () => formClaim(((await getDb().execute(sql`SELECT * FROM claim_public_form_request(${hash(input.token)}, ${allowedOrigin}, ${requestIpHash(c)}, ${submissionHash})`)).rows as unknown as RawFormClaim[])[0] ?? null));
  cors(c, allowedOrigin);
  if (!claim) return c.json({ error: "Form token or origin was not accepted" }, 403);
  if (!claim.accepted) {
    const duplicate = await withTenantTransaction({ workspaceId: claim.workspace_id, userId: null }, () => getDb().query.crmLeads.findFirst({ where: and(eq(crmLeads.workspaceId, claim.workspace_id), eq(crmLeads.submissionHash, submissionHash)) }));
    if (duplicate) return c.json({ status: "duplicate", leadReference: duplicate.leadReference }, 200);
    return c.json({ error: "Submission rate limit reached. Try again later; no lead was saved by this request." }, 429);
  }
  const result = await withTenantTransaction({ workspaceId: claim.workspace_id, userId: null }, async () => {
    const db = getDb();
    const touchpoint = input.anonymousKey && input.sessionKey ? await db.query.touchpoints.findFirst({ where: and(eq(touchpoints.workspaceId, claim.workspace_id), eq(touchpoints.leadFormId, claim.lead_form_id), eq(touchpoints.anonymousKey, input.anonymousKey), eq(touchpoints.sessionKey, input.sessionKey)), orderBy: desc(touchpoints.occurredAt) }) : null;
    const source = touchpoint?.utmSource?.toLowerCase() ?? "other";
    const sourceChannel = source.includes("google") ? "google" : source.includes("facebook") || source.includes("meta") || source.includes("instagram") ? "meta" : source.includes("tiktok") ? "tiktok" : source.includes("linkedin") ? "linkedin" : source.includes("email") ? "email" : touchpoint ? "organic" : "other";
    const leadReference = `lead_${randomBytes(12).toString("base64url")}`;
    const contact = (input.email?.toLowerCase() || input.phoneE164)!;
    const contactHash = createHmac("sha256", process.env.PUBLIC_FORM_HASH_KEY?.trim() || process.env.APP_SECRET!).update(`${claim.workspace_id}:${contact}`).digest("hex");
    const [lead] = await db.insert(crmLeads).values({ workspaceId: claim.workspace_id, leadFormId: claim.lead_form_id, marketProfileId: claim.market_profile_id, campaignId: touchpoint?.campaignId ?? null, touchpointId: touchpoint?.id ?? null, leadReference, customerName: input.customerName, email: input.email?.toLowerCase() || null, phoneE164: input.phoneE164 || null, contactHash, message: input.message, sourceChannel, consentBasis: "explicit_consent", consentNote: `Privacy notice accepted through public form at ${new Date().toISOString()} from ${allowedOrigin}`, responseSlaDueAt: new Date(Date.now() + claim.response_sla_minutes * 60_000), submissionHash }).returning({ id: crmLeads.id, leadReference: crmLeads.leadReference });
    return lead;
  });
  // The lead is committed. If the workspace sends leads to Concierge, do that now without making the visitor wait;
  // the outcome is recorded on the lead (and can be retried from the Leads page).
  void sendLeadToConcierge(claim.workspace_id, result.id);
  return c.json({ status: "persisted", leadReference: result.leadReference }, 201);
});
