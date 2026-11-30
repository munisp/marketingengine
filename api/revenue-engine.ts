import { and, desc, eq, ne } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  campaigns,
  commercialAgreements,
  offlineSales,
  paymentSettlements,
  revenueEvents,
  revenueAdjustments,
  revenueAssessments,
  revenueEnquiries,
  revenueReadiness,
  revenueStatementLines,
  type CommercialAgreement,
  type MarketProfile,
  type RevenueAssessment,
  workspaces,
} from "@db/pg-schema";
import {
  addCalendarDays,
  calculateFeeAmounts,
  feeExplanation,
  withinAttributionWindow,
  type RevenueReadinessView,
} from "@contracts/revenue-assurance";
import { toDateString } from "@contracts/analytics";
import { getDb } from "./queries/connection";

export async function acceptedAgreement(workspaceId: number, profileId: number): Promise<CommercialAgreement> {
  const agreement = await getDb().query.commercialAgreements.findFirst({
    where: and(
      eq(commercialAgreements.workspaceId, workspaceId),
      eq(commercialAgreements.marketProfileId, profileId),
      eq(commercialAgreements.status, "accepted"),
    ),
  });
  if (!agreement) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Accept a commercial agreement before recording attributable enquiries or assessing sales" });
  return agreement;
}

export function readinessView(
  readiness: typeof revenueReadiness.$inferSelect | null,
  agreement: CommercialAgreement | null,
): RevenueReadinessView | null {
  if (!readiness) return null;
  const missingRequirements: string[] = [];
  if (!agreement) missingRequirements.push("Save a draft commercial agreement to calculate platform unit economics");
  if (readiness.expectedMonthlyEligibleRevenueMinor <= 0) missingRequirements.push("Enter expected monthly eligible collected revenue using a tenant-approved assumption");
  if (!readiness.lawfulFulfilmentConfirmed) missingRequirements.push("Confirm lawful operations and fulfilment capacity");
  if (!readiness.accurateRecordsConfirmed) missingRequirements.push("Commit to accurate sale, refund and customer records");
  if (!readiness.mediaSpendSeparateConfirmed) missingRequirements.push("Acknowledge that advertising spend is separate and paid directly to providers");
  const projectedSuccessFeeMinor = agreement
    ? Math.floor((readiness.expectedMonthlyEligibleRevenueMinor * agreement.feeBasisPoints + 5000) / 10000)
    : null;
  const projectedPlatformContributionMinor = projectedSuccessFeeMinor === null ? null : projectedSuccessFeeMinor - readiness.monthlyOperatingCostMinor;
  if (projectedPlatformContributionMinor !== null && projectedPlatformContributionMinor < 0) {
    missingRequirements.push("Expected success fees do not cover the entered monthly platform service cost; revise scope or economics before acceptance");
  }
  return {
    id: readiness.id,
    marketProfileId: readiness.marketProfileId,
    contributionPerSaleMinor: readiness.contributionPerSaleMinor,
    monthlyCapacitySales: readiness.monthlyCapacitySales,
    responseOwner: readiness.responseOwner,
    responseHours: readiness.responseHours,
    expectedMonthlyEligibleRevenueMinor: readiness.expectedMonthlyEligibleRevenueMinor,
    monthlyOperatingCostMinor: readiness.monthlyOperatingCostMinor,
    lawfulFulfilmentConfirmed: readiness.lawfulFulfilmentConfirmed,
    accurateRecordsConfirmed: readiness.accurateRecordsConfirmed,
    mediaSpendSeparateConfirmed: readiness.mediaSpendSeparateConfirmed,
    currency: readiness.currency,
    ready: missingRequirements.length === 0,
    missingRequirements,
    projectedSuccessFeeMinor,
    projectedPlatformContributionMinor,
    updatedAt: readiness.updatedAt,
  };
}

export async function requireReadyProfile(workspaceId: number, profileId: number, agreement?: CommercialAgreement) {
  const selectedAgreement = agreement ?? await acceptedAgreement(workspaceId, profileId);
  const readiness = await getDb().query.revenueReadiness.findFirst({
    where: and(eq(revenueReadiness.workspaceId, workspaceId), eq(revenueReadiness.marketProfileId, profileId)),
  });
  const view = readinessView(readiness ?? null, selectedAgreement);
  if (!view?.ready) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `Revenue readiness is incomplete: ${view?.missingRequirements.join("; ") || "complete the readiness checklist"}` });
  }
  return view;
}

function assessmentInputError(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

export async function recalculateSaleAssessment(input: {
  profile: MarketProfile;
  saleId: number;
  actorId: number;
  enquiryId?: number | null;
  cashCollectionConfirmed?: boolean;
  clearDispute?: boolean;
}): Promise<RevenueAssessment> {
  const db = getDb();
  const { profile, actorId } = input;
  const sale = await db.query.offlineSales.findFirst({
    where: and(eq(offlineSales.workspaceId, profile.workspaceId), eq(offlineSales.marketProfileId, profile.id), eq(offlineSales.id, input.saleId)),
  });
  if (!sale) throw new TRPCError({ code: "NOT_FOUND", message: "Sale not found in this market profile" });
  const existing = await db.query.revenueAssessments.findFirst({
    where: and(eq(revenueAssessments.workspaceId, profile.workspaceId), eq(revenueAssessments.saleId, sale.id)),
  });
  const agreement = existing
    ? await db.query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, profile.workspaceId), eq(commercialAgreements.id, existing.agreementId)) })
    : await acceptedAgreement(profile.workspaceId, profile.id);
  if (!agreement || agreement.marketProfileId !== profile.id) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The assessment's agreement version is unavailable" });
  const enquiryId = input.enquiryId === undefined ? existing?.enquiryId ?? null : input.enquiryId;
  const enquiry = enquiryId === null ? null : await db.query.revenueEnquiries.findFirst({
    where: and(eq(revenueEnquiries.workspaceId, profile.workspaceId), eq(revenueEnquiries.marketProfileId, profile.id), eq(revenueEnquiries.id, enquiryId)),
  });
  if (enquiryId !== null && !enquiry) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an enquiry from this market profile" });
  if (enquiry && enquiry.agreementId !== agreement.id) throw new TRPCError({ code: "BAD_REQUEST", message: "The enquiry belongs to a different agreement version" });

  const settlement = sale.paymentMethod === "cash" ? null : await db.query.paymentSettlements.findFirst({
    where: and(eq(paymentSettlements.workspaceId, profile.workspaceId), eq(paymentSettlements.marketProfileId, profile.id), eq(paymentSettlements.saleId, sale.id)),
  });
  const adjustments = existing ? await db.select().from(revenueAdjustments).where(and(
    eq(revenueAdjustments.workspaceId, profile.workspaceId),
    eq(revenueAdjustments.assessmentId, existing.id),
  )) : [];
  const adjustmentMinor = adjustments.reduce((total, row) => total + row.amountMinor, 0);
  const processingFeeMinor = settlement?.feeMinor ?? 0;
  const cashCollectionConfirmed = sale.paymentMethod === "cash"
    ? input.cashCollectionConfirmed ?? existing?.cashCollectionConfirmed ?? false
    : false;

  const reasons = new Set<string>();
  let customerClass = enquiry?.customerClass ?? "unknown";
  if (!enquiry) reasons.add("enquiry_required");
  if (enquiry && sale.customerReference !== enquiry.customerReference) reasons.add("customer_reference_mismatch");
  if (enquiry && sale.campaignId !== null && enquiry.campaignId !== null && sale.campaignId !== enquiry.campaignId) reasons.add("campaign_mismatch");
  if (enquiry && !agreement.eligibleChannels.includes(enquiry.sourceChannel)) reasons.add("channel_ineligible");
  if (enquiry && (enquiry.enquiryDate < agreement.effectiveDate || !withinAttributionWindow(enquiry.enquiryDate, sale.saleDate, agreement.attributionWindowDays))) reasons.add("outside_attribution_window");
  if (enquiry && enquiry.stage !== "won") reasons.add("enquiry_not_won");
  if (!enquiry || enquiry.customerClass === "unknown") reasons.add("new_customer_unproven");
  if (enquiry?.customerClass === "existing") reasons.add("existing_customer");

  let priorSales: typeof offlineSales.$inferSelect[] = [];
  if (enquiry && sale.customerReference !== "not_recorded") {
    priorSales = await db.select().from(offlineSales).where(and(
      eq(offlineSales.workspaceId, profile.workspaceId),
      eq(offlineSales.marketProfileId, profile.id),
      eq(offlineSales.customerReference, sale.customerReference),
      ne(offlineSales.id, sale.id),
    ));
  }
  if (enquiry) {
    const preExisting = priorSales.some((row) => row.saleDate < enquiry.enquiryDate);
    const repeatPurchase = priorSales.some((row) => row.saleDate >= enquiry.enquiryDate && row.saleDate <= sale.saleDate);
    if (preExisting) {
      customerClass = "existing";
      reasons.add("existing_customer");
    }
    if (repeatPurchase && !agreement.repeatPurchasesEligible) reasons.add("repeat_purchase_ineligible");
  }

  let collectionComplete = false;
  if (sale.paymentMethod === "cash") {
    if (sale.settlementStatus !== "not_required") reasons.add("cash_sale_state_invalid");
    if (!cashCollectionConfirmed) reasons.add("cash_collection_unconfirmed");
    collectionComplete = sale.settlementStatus === "not_required" && cashCollectionConfirmed;
  } else {
    if (sale.settlementStatus === "pending" || !settlement) reasons.add("settlement_pending");
    if (sale.settlementStatus === "mismatch" || settlement?.status === "mismatch") reasons.add("settlement_mismatch");
    if (settlement && settlement.status === "matched" && sale.settlementStatus === "matched" && settlement.amountMinor + settlement.feeMinor === sale.amountMinor && settlement.currency === sale.currency) {
      collectionComplete = true;
    } else if (settlement && sale.settlementStatus !== "mismatch") {
      reasons.add("settlement_not_verified");
    }
  }
  if (!collectionComplete && sale.paymentMethod !== "cash" && sale.settlementStatus === "matched" && !settlement) reasons.add("settlement_required");

  const hardIneligible = new Set([
    "enquiry_required", "customer_reference_mismatch", "campaign_mismatch", "channel_ineligible",
    "outside_attribution_window", "new_customer_unproven", "existing_customer", "repeat_purchase_ineligible",
  ]);
  const hasHardIneligible = [...reasons].some((reason) => hardIneligible.has(reason));
  const baseEligible = reasons.size === 0 && collectionComplete;
  let eligibleMinor = 0;
  let feeMinor = 0;
  let deductibleProcessingMinor = 0;
  if (baseEligible) {
    try {
      ({ eligibleMinor, feeMinor, deductibleProcessingMinor } = calculateFeeAmounts({
        grossMinor: sale.amountMinor,
        processingFeeMinor,
        processingFeesReduceBase: agreement.processingFeesReduceBase,
        adjustmentMinor,
        feeBasisPoints: agreement.feeBasisPoints,
      }));
    } catch (error) {
      assessmentInputError(error instanceof Error ? error.message : "Invalid fee calculation");
    }
  }
  const preserveDispute = existing?.state === "disputed" && !input.clearDispute;
  const state = preserveDispute ? "disputed" as const : baseEligible ? "eligible" as const : hasHardIneligible ? "ineligible" as const : "pending_evidence" as const;
  const evidenceTier = baseEligible ? "verified" as const : hasHardIneligible ? "insufficient" as const : "partially_supported" as const;
  const explanation = baseEligible
    ? feeExplanation({ agreementVersion: agreement.version, grossMinor: sale.amountMinor, deductibleProcessingMinor, adjustmentMinor, eligibleMinor, feeBasisPoints: agreement.feeBasisPoints, feeMinor, currency: sale.currency })
    : `Not billable: ${[...reasons].join(", ") || "collection evidence incomplete"}. No success fee is calculated until every contractual and collection requirement passes.`;
  const values = {
    workspaceId: profile.workspaceId,
    marketProfileId: profile.id,
    agreementId: agreement.id,
    enquiryId: enquiry?.id ?? null,
    saleId: sale.id,
    settlementId: settlement?.id ?? null,
    cashCollectionConfirmed,
    state,
    evidenceTier,
    customerClass,
    grossMinor: sale.amountMinor,
    processingFeeMinor,
    adjustmentMinor,
    eligibleMinor,
    feeMinor,
    currency: sale.currency,
    reasonCodes: [...reasons],
    explanation,
    disputeReason: preserveDispute ? existing?.disputeReason ?? "" : "",
    disputedBy: preserveDispute ? existing?.disputedBy ?? null : null,
    disputedAt: preserveDispute ? existing?.disputedAt ?? null : null,
    assessedBy: actorId,
    assessedAt: new Date(),
    updatedAt: new Date(),
  };
  const saved = existing
    ? (await db.update(revenueAssessments).set(values).where(and(eq(revenueAssessments.workspaceId, profile.workspaceId), eq(revenueAssessments.id, existing.id))).returning())[0]
    : (await db.insert(revenueAssessments).values(values).returning())[0];
  if (!saved) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The revenue assessment could not be saved" });
  await bridgeAssessmentToExecutive(saved, sale, enquiry ?? null, profile);
  return saved;
}

async function bridgeAssessmentToExecutive(
  assessment: RevenueAssessment,
  sale: typeof offlineSales.$inferSelect,
  enquiry: typeof revenueEnquiries.$inferSelect | null,
  profile: MarketProfile,
) {
  const db = getDb();
  const externalOrderId = `assessment:${assessment.id}`;
  await db.delete(revenueEvents).where(and(eq(revenueEvents.workspaceId, profile.workspaceId), eq(revenueEvents.externalOrderId, externalOrderId)));
  if (assessment.state !== "eligible" || !enquiry) return;
  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, profile.workspaceId) });
  const campaignId = sale.campaignId ?? enquiry.campaignId;
  if (!workspace || workspace.currency !== sale.currency || campaignId === null) return;
  const campaign = await db.query.campaigns.findFirst({ where: and(eq(campaigns.workspaceId, profile.workspaceId), eq(campaigns.id, campaignId)) });
  if (!campaign) return;
  await db.insert(revenueEvents).values({
    workspaceId: profile.workspaceId,
    campaignId,
    ownerId: campaign.ownerId,
    externalOrderId,
    customerKey: enquiry.customerReference,
    date: sale.saleDate,
    revenue: (assessment.eligibleMinor / 100).toFixed(2),
    ltvRevenue: "0",
    isNewCustomer: assessment.customerClass === "new",
    attributionModel: workspace.attributionModel,
    attributionWeight: "1",
    source: "revenue_assurance",
  }).onConflictDoUpdate({
    target: [revenueEvents.workspaceId, revenueEvents.externalOrderId, revenueEvents.campaignId, revenueEvents.attributionModel],
    set: { revenue: (assessment.eligibleMinor / 100).toFixed(2), ltvRevenue: "0", isNewCustomer: assessment.customerClass === "new", date: sale.saleDate, ownerId: campaign.ownerId, source: "revenue_assurance" },
  });
}

export async function statementEligible(assessment: RevenueAssessment, agreement: CommercialAgreement): Promise<boolean> {
  if (assessment.state !== "eligible" || assessment.evidenceTier !== "verified") return false;
  const sale = await getDb().query.offlineSales.findFirst({ where: and(eq(offlineSales.workspaceId, assessment.workspaceId), eq(offlineSales.id, assessment.saleId)) });
  if (!sale) return false;
  return addCalendarDays(sale.saleDate, agreement.refundWindowDays) <= toDateString(new Date());
}

export async function assessmentFeeHistory(workspaceId: number) {
  const lines = await getDb().select().from(revenueStatementLines).where(eq(revenueStatementLines.workspaceId, workspaceId));
  const byAssessment = new Map<number, { charged: number; credited: number }>();
  for (const line of lines) {
    const current = byAssessment.get(line.assessmentId) ?? { charged: 0, credited: 0 };
    if (line.direction === "charge") current.charged += line.feeMinor;
    else current.credited += line.feeMinor;
    byAssessment.set(line.assessmentId, current);
  }
  return byAssessment;
}

export async function latestAgreement(workspaceId: number, profileId: number): Promise<CommercialAgreement | null> {
  const rows = await getDb().select().from(commercialAgreements).where(and(
    eq(commercialAgreements.workspaceId, workspaceId), eq(commercialAgreements.marketProfileId, profileId),
  )).orderBy(desc(commercialAgreements.version)).limit(1);
  return rows[0] ?? null;
}
