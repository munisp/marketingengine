import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { conversionFeedback, crmLeads, offlineSales, revenueAssessments, touchpoints } from "@db/pg-schema";
import { recordAudit } from "./audit";
import { sendMetaConversion, uploadGoogleConversion } from "./providers/conversion-feedback";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";

export async function deliverConversionFeedback(input: {
  workspaceId: number; feedbackId: number; connectionId: number; actorId: number;
  gclid?: string; conversionActionId?: string; pixelId?: string;
}) {
  const db = getDb();
  const feedback = await db.query.conversionFeedback.findFirst({ where: and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.id, input.feedbackId)) });
  if (!feedback) throw new TRPCError({ code: "NOT_FOUND", message: "Conversion feedback not found" });
  const claimed = await db.update(conversionFeedback).set({ status: "sending", blockedReason: "", attemptedAt: new Date() }).where(and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.id, feedback.id), inArray(conversionFeedback.status, ["prepared", "blocked", "failed"]))).returning();
  if (!claimed.length) throw new TRPCError({ code: "CONFLICT", message: "This feedback is already accepted or currently executing; no automatic retry was started" });
  let externalCallMade = false;
  try {
    const assessment = await db.query.revenueAssessments.findFirst({ where: and(eq(revenueAssessments.workspaceId, input.workspaceId), eq(revenueAssessments.id, feedback.assessmentId), eq(revenueAssessments.state, "eligible"), eq(revenueAssessments.evidenceTier, "verified")) });
    if (!assessment) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a currently eligible verified assessment can be sent" });
    const sale = await db.query.offlineSales.findFirst({ where: and(eq(offlineSales.workspaceId, input.workspaceId), eq(offlineSales.id, assessment.saleId)) });
    if (!sale) throw new TRPCError({ code: "NOT_FOUND", message: "Assessment sale evidence not found" });
    const lead = assessment.enquiryId ? await db.query.crmLeads.findFirst({ where: and(eq(crmLeads.workspaceId, input.workspaceId), eq(crmLeads.revenueEnquiryId, assessment.enquiryId)) }) : null;
    const touchpoint = lead?.touchpointId ? await db.query.touchpoints.findFirst({ where: and(eq(touchpoints.workspaceId, input.workspaceId), eq(touchpoints.id, lead.touchpointId)) }) : null;
    const bundle = await requireTenantSecret(input.workspaceId, input.connectionId);
    const secret = bundle.secret;
    const occurredAt = new Date(`${sale.saleDate}T12:00:00.000Z`);
    let delivered: { providerReference: string; evidence: Record<string, unknown> };
    if (feedback.provider === "google_ads") {
      if (bundle.connection.provider !== "google_ads") throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a Google Ads connection" });
      const sourceClick = touchpoint?.clickIds.gclid;
      const gclid = input.gclid ?? (typeof sourceClick === "string" ? sourceClick : undefined);
      if (!gclid || !input.conversionActionId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A source-preserved gclid and conversion-action ID are required" });
      delivered = await uploadGoogleConversion({ connection: bundle.connection, secret, gclid, conversionActionId: input.conversionActionId, eligibleMinor: assessment.eligibleMinor, currency: assessment.currency, orderId: sale.saleReference, occurredAt, onExternalCall: () => { externalCallMade = true; } });
    } else if (feedback.provider === "meta_ads") {
      if (bundle.connection.provider !== "meta") throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a Meta connection" });
      if (!lead?.email || !input.pixelId) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A CRM-linked email and Meta pixel ID are required; raw email is hashed only in memory" });
      const emailHash = createHash("sha256").update(lead.email.trim().toLowerCase()).digest("hex");
      const sourceClick = touchpoint?.clickIds.fbclid;
      delivered = await sendMetaConversion({ connection: bundle.connection, secret, pixelId: input.pixelId, eventId: feedback.idempotencyKey, eligibleMinor: assessment.eligibleMinor, currency: assessment.currency, occurredAt, emailHash, fbclid: typeof sourceClick === "string" ? sourceClick : undefined, onExternalCall: () => { externalCallMade = true; } });
    } else {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: `${feedback.provider} delivery is not implemented; no provider request was made` });
    }
    const updated = (await db.update(conversionFeedback).set({ status: "accepted", externalCallMade: true, providerAccepted: true, providerReference: delivered.providerReference, responseEvidence: delivered.evidence, blockedReason: "", attemptedAt: new Date() }).where(and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.id, feedback.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "revenue.conversion_feedback_accepted", entityType: "conversion_feedback", entityId: feedback.id, metadata: { provider: feedback.provider, providerReference: delivered.providerReference, externalCallMade: true, attributionVerified: false } });
    return { feedback: updated, message: "The provider returned acceptance evidence. This does not verify attribution, incrementality, or ad-platform reporting inclusion." };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Conversion delivery failed";
    const updated = (await db.update(conversionFeedback).set({ status: "failed", externalCallMade, providerAccepted: false, blockedReason: reason.slice(0, 2000), attemptedAt: new Date() }).where(and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.id, feedback.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "revenue.conversion_feedback_failed", entityType: "conversion_feedback", entityId: feedback.id, metadata: { provider: feedback.provider, externalCallMade, providerAccepted: false } });
    return { feedback: updated, message: reason };
  }
}

export async function reconcileConversionFeedback(workspaceId: number, feedbackId: number, providerReference: string, note: string, actorId: number) {
  const db = getDb();
  const feedback = await db.query.conversionFeedback.findFirst({ where: and(eq(conversionFeedback.workspaceId, workspaceId), eq(conversionFeedback.id, feedbackId)) });
  if (!feedback || feedback.status !== "accepted" || feedback.providerReference !== providerReference) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Accepted feedback and its exact provider reference are required" });
  const updated = (await db.update(conversionFeedback).set({ reconciledAt: new Date(), reconciliationNote: note }).where(and(eq(conversionFeedback.workspaceId, workspaceId), eq(conversionFeedback.id, feedback.id))).returning())[0];
  await recordAudit({ workspaceId, actorId, action: "revenue.conversion_feedback_reconciled", entityType: "conversion_feedback", entityId: feedback.id, metadata: { providerReference, method: "human_review_of_provider_evidence", incrementalityProven: false } });
  return { feedback: updated, message: "Human provider-evidence reconciliation recorded. This is not an automated read-back or proof of incrementality." };
}
