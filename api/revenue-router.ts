import { createHash, createHmac } from "node:crypto";
import { and, count, countDistinct, desc, eq, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  campaigns,
  commercialAgreements,
  conversionFeedback,
  marketProfiles,
  offlineSales,
  revenueAdjustments,
  revenueAssessments,
  revenueEnquiries,
  revenueExperimentAssignments,
  revenueExperimentExposures,
  revenueExperiments,
  revenueReadiness,
  revenueStatementLines,
  revenueStatements,
} from "@db/pg-schema";
import { amountToMinor } from "@contracts/launchpad";
import {
  adjustmentTypes,
  conversionProviders,
  customerClasses,
  enquiryStages,
  evaluateExperiment,
  revenueChannels,
  type ExperimentAssignmentEvidence,
  type ExperimentDiagnostics,
  type RevenueWorkspaceView,
} from "@contracts/revenue-assurance";
import { getMarketBlueprint } from "@contracts/market-catalog";
import { toDateString } from "@contracts/analytics";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { recordAudit } from "./audit";
import { requireMarketProfile } from "./launchpad-ingestion";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import {
  acceptedAgreement,
  assessmentFeeHistory,
  latestAgreement,
  readinessView,
  recalculateSaleAssessment,
  requireReadyProfile,
  statementEligible,
} from "./revenue-engine";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const profileInput = workspaceInput.extend({ profileId: z.number().int().positive() });
const selectorInput = workspaceInput.extend({
  countryCode: z.string().regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase()),
  domainId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(64),
});
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const agreementFields = {
  feeBasisPoints: z.number().int().min(1).max(5000),
  attributionWindowDays: z.number().int().min(1).max(365),
  eligibleChannels: z.array(z.enum(revenueChannels)).min(1).max(revenueChannels.length),
  repeatPurchasesEligible: z.boolean(),
  processingFeesReduceBase: z.boolean(),
  refundWindowDays: z.number().int().min(0).max(365),
  effectiveDate: calendarDate,
  newCustomerDefinition: z.string().trim().min(20).max(4000),
  eligibleRevenueDefinition: z.string().trim().min(20).max(4000),
  exclusions: z.string().trim().min(20).max(4000),
  invoiceTerms: z.string().trim().min(20).max(4000),
  disputeProcedure: z.string().trim().min(20).max(4000),
};

function validDate(value: string, field = "Date") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`)) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `${field} must be a valid YYYY-MM-DD calendar date` });
  }
  return value;
}

function money(value: string, field: string, allowZero = false) {
  try {
    return amountToMinor(value, field, allowZero);
  } catch (error) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : `Invalid ${field}` });
  }
}

async function requireAssessment(workspaceId: number, profileId: number, assessmentId: number) {
  const assessment = await getDb().query.revenueAssessments.findFirst({
    where: and(eq(revenueAssessments.workspaceId, workspaceId), eq(revenueAssessments.marketProfileId, profileId), eq(revenueAssessments.id, assessmentId)),
  });
  if (!assessment) throw new TRPCError({ code: "NOT_FOUND", message: "Revenue assessment not found in this market profile" });
  return assessment;
}

async function requireStatement(workspaceId: number, profileId: number, statementId: number) {
  const statement = await getDb().query.revenueStatements.findFirst({
    where: and(eq(revenueStatements.workspaceId, workspaceId), eq(revenueStatements.marketProfileId, profileId), eq(revenueStatements.id, statementId)),
  });
  if (!statement) throw new TRPCError({ code: "NOT_FOUND", message: "Statement not found in this market profile" });
  return statement;
}

async function requireExperiment(workspaceId: number, profileId: number, experimentId: number) {
  const experiment = await getDb().query.revenueExperiments.findFirst({
    where: and(
      eq(revenueExperiments.workspaceId, workspaceId),
      eq(revenueExperiments.marketProfileId, profileId),
      eq(revenueExperiments.id, experimentId),
    ),
  });
  if (!experiment) throw new TRPCError({ code: "NOT_FOUND", message: "Experiment not found in this market profile" });
  return experiment;
}

function emptyAssignmentEvidence(): ExperimentAssignmentEvidence {
  return {
    totalAssignments: 0,
    baselineAssignments: 0,
    comparisonAssignments: 0,
    baselineExposedSubjects: 0,
    comparisonExposedSubjects: 0,
    totalExposureEvents: 0,
  };
}

async function getAssignmentEvidence(workspaceId: number, experimentIds: number[]) {
  const evidence = new Map<number, ExperimentAssignmentEvidence>();
  for (const experimentId of experimentIds) evidence.set(experimentId, emptyAssignmentEvidence());
  if (experimentIds.length === 0) return evidence;
  const db = getDb();
  const [assignmentRows, exposureRows] = await Promise.all([
    db.select({
      experimentId: revenueExperimentAssignments.experimentId,
      variant: revenueExperimentAssignments.variant,
      assignments: count(),
    }).from(revenueExperimentAssignments)
      .where(and(eq(revenueExperimentAssignments.workspaceId, workspaceId), inArray(revenueExperimentAssignments.experimentId, experimentIds)))
      .groupBy(revenueExperimentAssignments.experimentId, revenueExperimentAssignments.variant),
    db.select({
      experimentId: revenueExperimentExposures.experimentId,
      variant: revenueExperimentAssignments.variant,
      exposedSubjects: countDistinct(revenueExperimentAssignments.subjectHash),
      exposureEvents: count(),
    }).from(revenueExperimentExposures)
      .innerJoin(revenueExperimentAssignments, and(
        eq(revenueExperimentAssignments.workspaceId, revenueExperimentExposures.workspaceId),
        eq(revenueExperimentAssignments.experimentId, revenueExperimentExposures.experimentId),
        eq(revenueExperimentAssignments.id, revenueExperimentExposures.assignmentId),
      ))
      .where(and(eq(revenueExperimentExposures.workspaceId, workspaceId), inArray(revenueExperimentExposures.experimentId, experimentIds)))
      .groupBy(revenueExperimentExposures.experimentId, revenueExperimentAssignments.variant),
  ]);
  for (const row of assignmentRows) {
    const target = evidence.get(row.experimentId)!;
    target.totalAssignments += row.assignments;
    if (row.variant === "baseline") target.baselineAssignments = row.assignments;
    else target.comparisonAssignments = row.assignments;
  }
  for (const row of exposureRows) {
    const target = evidence.get(row.experimentId)!;
    target.totalExposureEvents += row.exposureEvents;
    if (row.variant === "baseline") target.baselineExposedSubjects = row.exposedSubjects;
    else target.comparisonExposedSubjects = row.exposedSubjects;
  }
  return evidence;
}

function experimentValueHash(purpose: "subject" | "event" | "evidence", workspaceId: number, experimentId: number, value: string) {
  const secret = process.env.PUBLIC_FORM_HASH_KEY?.trim() || process.env.APP_SECRET?.trim();
  if (!secret) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Experiment hashing is not configured; set PUBLIC_FORM_HASH_KEY or APP_SECRET before recording assignments" });
  return createHmac("sha256", secret).update(`marketing-experiment:${purpose}:v1\n${workspaceId}\n${experimentId}\n${value}`).digest("hex");
}

function allocationFor(experiment: { id: number; workspaceId: number; comparisonBasisPoints: number }) {
  const allocationHash = createHash("sha256").update(JSON.stringify({
    workspaceId: experiment.workspaceId,
    experimentId: experiment.id,
    comparisonBasisPoints: experiment.comparisonBasisPoints,
  })).digest("hex");
  return { allocationHash, comparisonBasisPoints: experiment.comparisonBasisPoints };
}

function assignedVariant(subjectHash: string, allocationHash: string, comparisonBasisPoints: number): "baseline" | "comparison" {
  const digest = createHash("sha256").update(`${allocationHash}:${subjectHash}`).digest();
  const bucket = Math.floor((digest.readUInt32BE(0) / 0x1_0000_0000) * 10_000);
  return bucket < comparisonBasisPoints ? "comparison" : "baseline";
}

function assertExperimentAcceptsEvidence(status: string) {
  if (status !== "running" && status !== "insufficient_data") {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A completed experiment is locked; create a new experiment for another comparison" });
  }
}

async function reopenInsufficientExperiment(workspaceId: number, experimentId: number, status: string) {
  if (status !== "insufficient_data") return;
  await getDb().update(revenueExperiments).set({
    status: "running",
    conclusion: "not_evaluated",
    resultNote: "",
    diagnostics: null,
    updatedAt: new Date(),
  }).where(and(eq(revenueExperiments.workspaceId, workspaceId), eq(revenueExperiments.id, experimentId)));
}

export const revenueRouter = createRouter({
  list: publicQuery.input(selectorInput).query(async ({ ctx, input }): Promise<RevenueWorkspaceView> => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const market = getMarketBlueprint(input.countryCode);
    if (!market || !market.domains.some((domain) => domain.id === input.domainId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a supported country and business category" });
    const db = getDb();
    const [profiles, campaignRows] = await Promise.all([
      db.select().from(marketProfiles).where(eq(marketProfiles.workspaceId, input.workspaceId)).orderBy(marketProfiles.countryCode, marketProfiles.domainId),
      db.select({ id: campaigns.id, name: campaigns.name, channel: campaigns.channel }).from(campaigns).where(eq(campaigns.workspaceId, input.workspaceId)).orderBy(campaigns.name).limit(100),
    ]);
    const profile = profiles.find((row) => row.countryCode === input.countryCode && row.domainId === input.domainId) ?? null;
    const emptySummary = (currency: string) => ({
      currency, eligibleRevenueMinor: 0, currentSuccessFeesMinor: 0, issuedFeesMinor: 0,
      pendingAssessmentCount: 0, disputedCount: 0, ineligibleCount: 0, adjustmentMinor: 0,
      newCustomerEnquiries: 0, wonEnquiries: 0, performanceGuaranteed: false as const, incrementalityProven: false as const,
    });
    const external = { conversionFeedbackSent: false as const, providerAcceptanceClaimed: false as const, livePaymentSync: false as const, performanceGuaranteed: false as const, incrementalityProven: false as const };
    if (!profile) {
      return { profile: null, profiles, campaigns: campaignRows, sales: [], readiness: null, agreements: [], enquiries: [], assessments: [], statements: [], feedback: [], experiments: [], summary: emptySummary(market.currency), external };
    }
    const [agreementRows, readinessRow, enquiryRows, assessmentRows, adjustmentRows, statementRows, lineRows, feedbackRows, experimentRows, saleRows] = await Promise.all([
      db.select().from(commercialAgreements).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id))).orderBy(desc(commercialAgreements.version)),
      db.query.revenueReadiness.findFirst({ where: and(eq(revenueReadiness.workspaceId, input.workspaceId), eq(revenueReadiness.marketProfileId, profile.id)) }),
      db.select().from(revenueEnquiries).where(and(eq(revenueEnquiries.workspaceId, input.workspaceId), eq(revenueEnquiries.marketProfileId, profile.id))).orderBy(desc(revenueEnquiries.enquiryDate), desc(revenueEnquiries.id)).limit(200),
      db.select().from(revenueAssessments).where(and(eq(revenueAssessments.workspaceId, input.workspaceId), eq(revenueAssessments.marketProfileId, profile.id))).orderBy(desc(revenueAssessments.updatedAt)).limit(200),
      db.select().from(revenueAdjustments).where(and(eq(revenueAdjustments.workspaceId, input.workspaceId), eq(revenueAdjustments.marketProfileId, profile.id))).orderBy(desc(revenueAdjustments.createdAt)).limit(500),
      db.select().from(revenueStatements).where(and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.marketProfileId, profile.id))).orderBy(desc(revenueStatements.issuedAt)).limit(100),
      db.select().from(revenueStatementLines).where(eq(revenueStatementLines.workspaceId, input.workspaceId)),
      db.select().from(conversionFeedback).where(and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.marketProfileId, profile.id))).orderBy(desc(conversionFeedback.createdAt)).limit(200),
      db.select().from(revenueExperiments).where(and(eq(revenueExperiments.workspaceId, input.workspaceId), eq(revenueExperiments.marketProfileId, profile.id))).orderBy(desc(revenueExperiments.createdAt)).limit(100),
      db.select().from(offlineSales).where(and(eq(offlineSales.workspaceId, input.workspaceId), eq(offlineSales.marketProfileId, profile.id))).orderBy(desc(offlineSales.saleDate), desc(offlineSales.id)).limit(200),
    ]);
    const agreementById = new Map(agreementRows.map((row) => [row.id, row]));
    const enquiryById = new Map(enquiryRows.map((row) => [row.id, row]));
    const saleById = new Map(saleRows.map((row) => [row.id, row]));
    const history = await assessmentFeeHistory(input.workspaceId);
    const assessments = assessmentRows.map((assessment) => {
      const chargedFeeMinor = history.get(assessment.id)?.charged ?? 0;
      const creditedFeeMinor = history.get(assessment.id)?.credited ?? 0;
      return {
        ...assessment,
        agreementVersion: agreementById.get(assessment.agreementId)?.version ?? 0,
        enquiryReference: enquiryById.get(assessment.enquiryId ?? 0)?.enquiryReference ?? null,
        saleReference: saleById.get(assessment.saleId)?.saleReference ?? String(assessment.saleId),
        adjustments: adjustmentRows.filter((row) => row.assessmentId === assessment.id),
        chargedFeeMinor,
        creditedFeeMinor,
        outstandingFeeDeltaMinor: assessment.feeMinor - chargedFeeMinor + creditedFeeMinor,
      };
    });
    const statements = statementRows.map((statement) => ({
      ...statement,
      lines: lineRows.filter((line) => line.statementId === statement.id).map((line) => ({
        id: line.id,
        assessmentId: line.assessmentId,
        saleReference: line.saleReference,
        agreementVersion: line.agreementVersion,
        direction: line.direction,
        grossMinor: line.grossMinor,
        adjustmentMinor: line.adjustmentMinor,
        eligibleMinor: line.eligibleMinor,
        feeMinor: line.feeMinor,
        explanation: line.explanation,
      })),
    }));
    const readinessAgreement = agreementRows.find((row) => row.status === "accepted") ?? agreementRows.find((row) => row.status === "draft") ?? null;
    const experimentEvidence = await getAssignmentEvidence(input.workspaceId, experimentRows.map((row) => row.id));
    return {
      profile,
      profiles,
      campaigns: campaignRows,
      sales: saleRows,
      readiness: readinessView(readinessRow ?? null, readinessAgreement),
      agreements: agreementRows,
      enquiries: enquiryRows,
      assessments,
      statements,
      feedback: feedbackRows,
      experiments: experimentRows.map((experiment) => ({
        ...experiment,
        diagnostics: experiment.diagnostics as ExperimentDiagnostics | null,
        assignmentEvidence: experimentEvidence.get(experiment.id) ?? emptyAssignmentEvidence(),
        baselineConversionRate: experiment.baselineEnquiries > 0 ? experiment.baselineSales / experiment.baselineEnquiries : null,
        comparisonConversionRate: experiment.comparisonEnquiries > 0 ? experiment.comparisonSales / experiment.comparisonEnquiries : null,
      })),
      summary: {
        ...emptySummary(profile.currency),
        eligibleRevenueMinor: assessmentRows.filter((row) => row.state === "eligible").reduce((total, row) => total + row.eligibleMinor, 0),
        currentSuccessFeesMinor: assessmentRows.filter((row) => row.state === "eligible").reduce((total, row) => total + row.feeMinor, 0),
        issuedFeesMinor: statementRows.filter((row) => row.status !== "void").reduce((total, row) => total + row.feeMinor, 0),
        pendingAssessmentCount: assessmentRows.filter((row) => row.state === "pending_evidence").length,
        disputedCount: assessmentRows.filter((row) => row.state === "disputed").length + statementRows.filter((row) => row.status === "disputed").length,
        ineligibleCount: assessmentRows.filter((row) => row.state === "ineligible").length,
        adjustmentMinor: adjustmentRows.reduce((total, row) => total + row.amountMinor, 0),
        newCustomerEnquiries: enquiryRows.filter((row) => row.customerClass === "new").length,
        wonEnquiries: enquiryRows.filter((row) => row.stage === "won").length,
      },
      external: {
        ...external,
        conversionFeedbackSent: feedbackRows.some((row) => row.status === "accepted"),
        providerAcceptanceClaimed: feedbackRows.some((row) => row.providerAccepted),
        livePaymentSync: saleRows.some((row) => row.source === "stripe"),
      },
    };
  }),

  saveAgreement: authedQuery.input(profileInput.extend(agreementFields)).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    validDate(input.effectiveDate, "Effective date");
    if (new Set(input.eligibleChannels).size !== input.eligibleChannels.length) throw new TRPCError({ code: "BAD_REQUEST", message: "Eligible channels must not contain duplicates" });
    const db = getDb();
    const existingDraft = await db.query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id), eq(commercialAgreements.status, "draft")) });
    const values = {
      feeBasisPoints: input.feeBasisPoints,
      attributionWindowDays: input.attributionWindowDays,
      eligibleChannels: input.eligibleChannels,
      repeatPurchasesEligible: input.repeatPurchasesEligible,
      processingFeesReduceBase: input.processingFeesReduceBase,
      refundWindowDays: input.refundWindowDays,
      effectiveDate: input.effectiveDate,
      newCustomerDefinition: input.newCustomerDefinition,
      eligibleRevenueDefinition: input.eligibleRevenueDefinition,
      exclusions: input.exclusions,
      invoiceTerms: input.invoiceTerms,
      disputeProcedure: input.disputeProcedure,
      updatedAt: new Date(),
    };
    let agreement;
    if (existingDraft) {
      agreement = (await db.update(commercialAgreements).set(values).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.id, existingDraft.id))).returning())[0];
    } else {
      const latest = await latestAgreement(input.workspaceId, profile.id);
      agreement = (await db.insert(commercialAgreements).values({
        ...values,
        workspaceId: input.workspaceId,
        marketProfileId: profile.id,
        version: (latest?.version ?? 0) + 1,
        currency: profile.currency,
        createdBy: ctx.user!.id,
      }).returning())[0];
    }
    if (!agreement) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The agreement draft could not be saved" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.agreement_draft_saved", entityType: "commercial_agreement", entityId: agreement.id, metadata: { version: agreement.version, feeBasisPoints: agreement.feeBasisPoints, attributionWindowDays: agreement.attributionWindowDays } });
    return { agreement };
  }),

  acceptAgreement: authedQuery.input(profileInput.extend({ agreementId: z.number().int().positive(), termsConfirmed: z.literal(true) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const db = getDb();
    const draft = await db.query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id), eq(commercialAgreements.id, input.agreementId), eq(commercialAgreements.status, "draft")) });
    if (!draft) throw new TRPCError({ code: "NOT_FOUND", message: "Agreement draft not found" });
    await requireReadyProfile(input.workspaceId, profile.id, draft);
    const current = await db.query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id), eq(commercialAgreements.status, "accepted")) });
    if (current) {
      await db.update(commercialAgreements).set({ status: "superseded", updatedAt: new Date() }).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.id, current.id)));
    }
    const accepted = (await db.update(commercialAgreements).set({ status: "accepted", acceptedBy: ctx.user!.id, acceptedAt: new Date(), updatedAt: new Date() }).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.id, draft.id))).returning())[0];
    if (!accepted) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The agreement could not be accepted" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.agreement_accepted", entityType: "commercial_agreement", entityId: accepted.id, metadata: { version: accepted.version, supersededAgreementId: current?.id ?? null, feeBasisPoints: accepted.feeBasisPoints } });
    return { agreement: accepted };
  }),

  terminateAgreement: authedQuery.input(profileInput.extend({ agreementId: z.number().int().positive(), reason: z.string().trim().min(10).max(1000) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const agreement = await getDb().query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id), eq(commercialAgreements.id, input.agreementId), eq(commercialAgreements.status, "accepted")) });
    if (!agreement) throw new TRPCError({ code: "NOT_FOUND", message: "Accepted agreement not found" });
    await getDb().update(commercialAgreements).set({ status: "terminated", updatedAt: new Date() }).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.id, agreement.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.agreement_terminated", entityType: "commercial_agreement", entityId: agreement.id, metadata: { reason: input.reason } });
    return { ok: true };
  }),

  saveReadiness: authedQuery.input(profileInput.extend({
    contributionPerSale: z.string().trim().max(40),
    monthlyCapacitySales: z.number().int().min(1).max(1_000_000),
    responseOwner: z.string().trim().min(2).max(160),
    responseHours: z.string().trim().min(2).max(240),
    expectedMonthlyEligibleRevenue: z.string().trim().max(40),
    monthlyOperatingCost: z.string().trim().max(40),
    lawfulFulfilmentConfirmed: z.boolean(),
    accurateRecordsConfirmed: z.boolean(),
    mediaSpendSeparateConfirmed: z.boolean(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const values = {
      contributionPerSaleMinor: money(input.contributionPerSale, "contribution per sale"),
      monthlyCapacitySales: input.monthlyCapacitySales,
      responseOwner: input.responseOwner,
      responseHours: input.responseHours,
      expectedMonthlyEligibleRevenueMinor: money(input.expectedMonthlyEligibleRevenue, "expected monthly eligible revenue", true),
      monthlyOperatingCostMinor: money(input.monthlyOperatingCost, "monthly operating cost", true),
      lawfulFulfilmentConfirmed: input.lawfulFulfilmentConfirmed,
      accurateRecordsConfirmed: input.accurateRecordsConfirmed,
      mediaSpendSeparateConfirmed: input.mediaSpendSeparateConfirmed,
      updatedAt: new Date(),
    };
    const saved = (await getDb().insert(revenueReadiness).values({ ...values, workspaceId: input.workspaceId, marketProfileId: profile.id, currency: profile.currency }).onConflictDoUpdate({
      target: [revenueReadiness.workspaceId, revenueReadiness.marketProfileId],
      set: values,
    }).returning())[0];
    if (!saved) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Readiness could not be saved" });
    const agreement = await getDb().query.commercialAgreements.findFirst({ where: and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id), eq(commercialAgreements.status, "accepted")) })
      ?? await latestAgreement(input.workspaceId, profile.id);
    const view = readinessView(saved, agreement)!;
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.readiness_saved", entityType: "revenue_readiness", entityId: saved.id, metadata: { ready: view.ready, missingRequirements: view.missingRequirements, projectedPlatformContributionMinor: view.projectedPlatformContributionMinor } });
    return { readiness: view };
  }),

  createEnquiry: authedQuery.input(profileInput.extend({
    enquiryReference: z.string().trim().min(1).max(120),
    customerReference: z.string().trim().min(1).max(120),
    sourceChannel: z.enum(revenueChannels),
    enquiryDate: calendarDate,
    customerClass: z.enum(customerClasses),
    permissionBasis: z.enum(["consent", "customer_request", "event_signup", "referral_permission", "legitimate_interest"]),
    campaignId: z.number().int().positive().nullable().default(null),
    responseOwner: z.string().trim().min(2).max(160),
    qualificationNote: z.string().trim().max(2000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const agreement = await acceptedAgreement(input.workspaceId, profile.id);
    await requireReadyProfile(input.workspaceId, profile.id, agreement);
    validDate(input.enquiryDate, "Enquiry date");
    if (input.enquiryDate > toDateString(new Date())) throw new TRPCError({ code: "BAD_REQUEST", message: "Future-dated enquiries are not accepted" });
    if (input.customerReference === "not_recorded") throw new TRPCError({ code: "BAD_REQUEST", message: "Use a stable permissioned customer reference, not not_recorded" });
    if (!agreement.eligibleChannels.includes(input.sourceChannel)) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.sourceChannel} is not eligible under agreement v${agreement.version}` });
    if (input.campaignId !== null) {
      const campaign = await getDb().query.campaigns.findFirst({ where: and(eq(campaigns.workspaceId, input.workspaceId), eq(campaigns.id, input.campaignId)) });
      if (!campaign) throw new TRPCError({ code: "BAD_REQUEST", message: "Campaign does not belong to this workspace" });
    }
    const db = getDb();
    const values = {
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      agreementId: agreement.id,
      campaignId: input.campaignId,
      enquiryReference: input.enquiryReference,
      customerReference: input.customerReference,
      sourceChannel: input.sourceChannel,
      enquiryDate: input.enquiryDate,
      customerClass: input.customerClass,
      permissionBasis: input.permissionBasis,
      responseOwner: input.responseOwner,
      qualificationNote: input.qualificationNote,
      createdBy: ctx.user!.id,
    };
    const inserted = await db.insert(revenueEnquiries).values(values).onConflictDoNothing({ target: [revenueEnquiries.workspaceId, revenueEnquiries.marketProfileId, revenueEnquiries.enquiryReference] }).returning();
    const persistedEnquiry = inserted[0] ?? await db.query.revenueEnquiries.findFirst({ where: and(eq(revenueEnquiries.workspaceId, input.workspaceId), eq(revenueEnquiries.marketProfileId, profile.id), eq(revenueEnquiries.enquiryReference, input.enquiryReference)) });
    if (!persistedEnquiry) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The enquiry could not be persisted" });
    if (!inserted[0] && (persistedEnquiry.customerReference !== input.customerReference || persistedEnquiry.enquiryDate !== input.enquiryDate || persistedEnquiry.sourceChannel !== input.sourceChannel || persistedEnquiry.agreementId !== agreement.id)) {
      throw new TRPCError({ code: "CONFLICT", message: "This enquiry reference already exists with different details" });
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.enquiry_recorded", entityType: "revenue_enquiry", entityId: persistedEnquiry.id, metadata: { reference: persistedEnquiry.enquiryReference, customerClass: persistedEnquiry.customerClass, sourceChannel: persistedEnquiry.sourceChannel, reused: !inserted[0] } });
    return { enquiry: persistedEnquiry, reused: !inserted[0] };
  }),

  updateEnquiry: authedQuery.input(profileInput.extend({
    enquiryId: z.number().int().positive(),
    stage: z.enum(enquiryStages),
    customerClass: z.enum(customerClasses),
    qualificationNote: z.string().trim().max(2000),
    lostReason: z.string().trim().max(1000).default(""),
    responded: z.boolean(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const enquiry = await getDb().query.revenueEnquiries.findFirst({ where: and(eq(revenueEnquiries.workspaceId, input.workspaceId), eq(revenueEnquiries.marketProfileId, profile.id), eq(revenueEnquiries.id, input.enquiryId)) });
    if (!enquiry) throw new TRPCError({ code: "NOT_FOUND", message: "Enquiry not found" });
    if (input.stage === "lost" && !input.lostReason) throw new TRPCError({ code: "BAD_REQUEST", message: "Record a lost-sale reason" });
    if (input.stage === "won" && input.qualificationNote.trim().length < 5) throw new TRPCError({ code: "BAD_REQUEST", message: "Record qualification evidence before marking an enquiry won" });
    const updated = (await getDb().update(revenueEnquiries).set({
      stage: input.stage,
      customerClass: input.customerClass,
      qualificationNote: input.qualificationNote,
      lostReason: input.lostReason,
      respondedAt: input.responded ? enquiry.respondedAt ?? new Date() : null,
      updatedAt: new Date(),
    }).where(and(eq(revenueEnquiries.workspaceId, input.workspaceId), eq(revenueEnquiries.id, enquiry.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.enquiry_updated", entityType: "revenue_enquiry", entityId: enquiry.id, metadata: { previousStage: enquiry.stage, stage: input.stage, customerClass: input.customerClass } });
    return { enquiry: updated };
  }),

  assessSale: authedQuery.input(profileInput.extend({
    saleId: z.number().int().positive(),
    enquiryId: z.number().int().positive().nullable().optional(),
    cashCollectionConfirmed: z.boolean().optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const assessment = await recalculateSaleAssessment({ profile, saleId: input.saleId, actorId: ctx.user!.id, enquiryId: input.enquiryId, cashCollectionConfirmed: input.cashCollectionConfirmed, clearDispute: true });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.sale_assessed", entityType: "revenue_assessment", entityId: assessment.id, metadata: { saleId: input.saleId, state: assessment.state, evidenceTier: assessment.evidenceTier, eligibleMinor: assessment.eligibleMinor, feeMinor: assessment.feeMinor, reasonCodes: assessment.reasonCodes } });
    return { assessment };
  }),

  recalculate: authedQuery.input(profileInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const sales = await getDb().select().from(offlineSales).where(and(eq(offlineSales.workspaceId, input.workspaceId), eq(offlineSales.marketProfileId, profile.id)));
    const states: Record<string, number> = {};
    for (const sale of sales) {
      const assessment = await recalculateSaleAssessment({ profile, saleId: sale.id, actorId: ctx.user!.id });
      states[assessment.state] = (states[assessment.state] ?? 0) + 1;
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.assessments_recalculated", entityType: "market_profile", entityId: profile.id, metadata: { sales: sales.length, states } });
    return { sales: sales.length, states };
  }),

  recordAdjustment: authedQuery.input(profileInput.extend({
    assessmentId: z.number().int().positive(),
    type: z.enum(adjustmentTypes),
    amount: z.string().trim().max(40),
    externalReference: z.string().trim().min(1).max(160),
    occurredDate: calendarDate,
    note: z.string().trim().max(1000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const assessment = await requireAssessment(input.workspaceId, profile.id, input.assessmentId);
    validDate(input.occurredDate, "Adjustment date");
    if (input.occurredDate > toDateString(new Date())) throw new TRPCError({ code: "BAD_REQUEST", message: "Future-dated adjustments are not accepted" });
    const amountMinor = money(input.amount, "adjustment amount");
    const db = getDb();
    const inserted = await db.insert(revenueAdjustments).values({
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      assessmentId: assessment.id,
      type: input.type,
      amountMinor,
      externalReference: input.externalReference,
      occurredDate: input.occurredDate,
      note: input.note,
      createdBy: ctx.user!.id,
    }).onConflictDoNothing({ target: [revenueAdjustments.workspaceId, revenueAdjustments.assessmentId, revenueAdjustments.type, revenueAdjustments.externalReference] }).returning();
    if (!inserted[0]) {
      const existing = await db.query.revenueAdjustments.findFirst({ where: and(eq(revenueAdjustments.workspaceId, input.workspaceId), eq(revenueAdjustments.assessmentId, assessment.id), eq(revenueAdjustments.type, input.type), eq(revenueAdjustments.externalReference, input.externalReference)) });
      if (!existing || existing.amountMinor !== amountMinor || existing.occurredDate !== input.occurredDate || existing.note !== input.note) throw new TRPCError({ code: "CONFLICT", message: "This adjustment reference already exists with different details" });
    }
    const updated = await recalculateSaleAssessment({ profile, saleId: assessment.saleId, actorId: ctx.user!.id });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.adjustment_recorded", entityType: "revenue_assessment", entityId: assessment.id, metadata: { type: input.type, externalReference: input.externalReference, amountMinor, reused: !inserted[0], previousFeeMinor: assessment.feeMinor, currentFeeMinor: updated.feeMinor, previousState: assessment.state, currentState: updated.state } });
    return { assessment: updated, reused: !inserted[0] };
  }),

  disputeAssessment: authedQuery.input(profileInput.extend({ assessmentId: z.number().int().positive(), reason: z.string().trim().min(10).max(2000) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const assessment = await requireAssessment(input.workspaceId, profile.id, input.assessmentId);
    const updated = (await getDb().update(revenueAssessments).set({ state: "disputed", disputeReason: input.reason, disputedBy: ctx.user!.id, disputedAt: new Date(), updatedAt: new Date() }).where(and(eq(revenueAssessments.workspaceId, input.workspaceId), eq(revenueAssessments.id, assessment.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.assessment_disputed", entityType: "revenue_assessment", entityId: assessment.id, metadata: { reason: input.reason, previousState: assessment.state } });
    return { assessment: updated };
  }),

  resolveAssessment: authedQuery.input(profileInput.extend({ assessmentId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const assessment = await requireAssessment(input.workspaceId, profile.id, input.assessmentId);
    if (assessment.state !== "disputed") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only a disputed assessment needs resolution" });
    const updated = await recalculateSaleAssessment({ profile, saleId: assessment.saleId, actorId: ctx.user!.id, clearDispute: true });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.assessment_resolved", entityType: "revenue_assessment", entityId: assessment.id, metadata: { previousDisputeReason: assessment.disputeReason, state: updated.state, feeMinor: updated.feeMinor } });
    return { assessment: updated };
  }),

  issueStatement: authedQuery.input(profileInput.extend({
    statementReference: z.string().trim().min(1).max(120),
    periodStart: calendarDate,
    periodEnd: calendarDate,
    notes: z.string().trim().max(2000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    validDate(input.periodStart, "Period start");
    validDate(input.periodEnd, "Period end");
    if (input.periodStart > input.periodEnd) throw new TRPCError({ code: "BAD_REQUEST", message: "Statement period start must not be after its end" });
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const db = getDb();
    const [assessmentRows, agreementRows, saleRows] = await Promise.all([
      db.select().from(revenueAssessments).where(and(eq(revenueAssessments.workspaceId, input.workspaceId), eq(revenueAssessments.marketProfileId, profile.id))),
      db.select().from(commercialAgreements).where(and(eq(commercialAgreements.workspaceId, input.workspaceId), eq(commercialAgreements.marketProfileId, profile.id))),
      db.select().from(offlineSales).where(and(eq(offlineSales.workspaceId, input.workspaceId), eq(offlineSales.marketProfileId, profile.id))),
    ]);
    const agreements = new Map(agreementRows.map((row) => [row.id, row]));
    const sales = new Map(saleRows.map((row) => [row.id, row]));
    const history = await assessmentFeeHistory(input.workspaceId);
    const candidates = [];
    for (const assessment of assessmentRows) {
      const agreement = agreements.get(assessment.agreementId);
      const sale = sales.get(assessment.saleId);
      if (!agreement || !sale || sale.saleDate < input.periodStart || sale.saleDate > input.periodEnd || !await statementEligible(assessment, agreement)) continue;
      const previous = history.get(assessment.id) ?? { charged: 0, credited: 0 };
      const delta = assessment.feeMinor - previous.charged + previous.credited;
      if (delta === 0) continue;
      candidates.push({ assessment, agreement, sale, delta });
    }
    if (candidates.length === 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "No unbilled eligible fees or corrections are ready. Collection must be verified and the agreement's refund window must have elapsed." });
    const eligibleMinor = candidates.reduce((total, row) => total + (row.delta > 0 ? row.assessment.eligibleMinor : -row.assessment.eligibleMinor), 0);
    const feeMinor = candidates.reduce((total, row) => total + row.delta, 0);
    const statement = (await db.insert(revenueStatements).values({
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      statementReference: input.statementReference,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      currency: profile.currency,
      status: "issued",
      eligibleMinor,
      feeMinor,
      notes: input.notes,
      createdBy: ctx.user!.id,
      dueAt: new Date(`${input.periodEnd}T23:59:59.999Z`),
    }).returning())[0];
    if (!statement) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Statement could not be issued" });
    for (const { assessment, agreement, sale, delta } of candidates) {
      const direction = delta > 0 ? "charge" as const : "credit" as const;
      const explanation = `${direction === "credit" ? "Credit correction. " : ""}${assessment.explanation} Previously charged ${history.get(assessment.id)?.charged ?? 0} and credited ${history.get(assessment.id)?.credited ?? 0} minor units; this line ${direction === "charge" ? "adds" : "reverses"} ${Math.abs(delta)} minor units.`;
      await db.insert(revenueStatementLines).values({
        workspaceId: input.workspaceId,
        statementId: statement.id,
        assessmentId: assessment.id,
        agreementVersion: agreement.version,
        saleReference: sale.saleReference,
        direction,
        grossMinor: assessment.grossMinor,
        adjustmentMinor: assessment.adjustmentMinor,
        eligibleMinor: assessment.eligibleMinor,
        feeMinor: Math.abs(delta),
        explanation,
      });
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.statement_issued", entityType: "revenue_statement", entityId: statement.id, metadata: { reference: statement.statementReference, periodStart: input.periodStart, periodEnd: input.periodEnd, lineCount: candidates.length, eligibleMinor, feeMinor, currency: profile.currency } });
    return { statement };
  }),

  setStatementStatus: authedQuery.input(profileInput.extend({
    statementId: z.number().int().positive(),
    status: z.enum(["issued", "disputed", "void"]),
    reason: z.string().trim().max(2000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const statement = await requireStatement(input.workspaceId, profile.id, input.statementId);
    if (statement.status === "void") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A void statement cannot change state" });
    if (input.status === "disputed" && input.reason.length < 10) throw new TRPCError({ code: "BAD_REQUEST", message: "Explain the statement dispute in at least 10 characters" });
    const notes = input.reason ? `${statement.notes}${statement.notes ? "\n" : ""}${input.status}: ${input.reason}` : statement.notes;
    const updated = (await getDb().update(revenueStatements).set({ status: input.status, notes }).where(and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.id, statement.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.statement_status_changed", entityType: "revenue_statement", entityId: statement.id, metadata: { previousStatus: statement.status, status: input.status, reason: input.reason } });
    return { statement: updated };
  }),

  prepareFeedback: authedQuery.input(profileInput.extend({
    assessmentId: z.number().int().positive(),
    provider: z.enum(conversionProviders),
    conversionName: z.string().trim().min(1).max(120),
    idempotencyKey: z.string().trim().min(16).max(255),
    privacyReviewConfirmed: z.literal(true),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const assessment = await requireAssessment(input.workspaceId, profile.id, input.assessmentId);
    if (assessment.state !== "eligible" || assessment.evidenceTier !== "verified") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only verified eligible assessments can prepare provider conversion feedback" });
    const payloadHash = createHash("sha256").update(JSON.stringify({ assessmentId: assessment.id, provider: input.provider, conversionName: input.conversionName, eligibleMinor: assessment.eligibleMinor, currency: assessment.currency })).digest("hex");
    const db = getDb();
    const keyed = await db.query.conversionFeedback.findFirst({ where: and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.idempotencyKey, input.idempotencyKey)) });
    if (keyed && (keyed.assessmentId !== assessment.id || keyed.provider !== input.provider || keyed.conversionName !== input.conversionName || keyed.payloadHash !== payloadHash)) throw new TRPCError({ code: "CONFLICT", message: "This feedback idempotency key belongs to a different payload" });
    const duplicate = await db.query.conversionFeedback.findFirst({ where: and(eq(conversionFeedback.workspaceId, input.workspaceId), eq(conversionFeedback.provider, input.provider), eq(conversionFeedback.assessmentId, assessment.id), eq(conversionFeedback.conversionName, input.conversionName)) });
    if (keyed || duplicate) { const existing = keyed ?? duplicate!; return { feedback: existing, reused: true, externalCallMade: existing.externalCallMade, providerAccepted: existing.providerAccepted }; }
    const blockedReason = "Privacy-reviewed feedback is prepared locally. Deliberate Google Ads or Meta delivery requires a tenant-owned connection and source-linked evidence; no external request or provider acceptance has occurred at preparation.";
    const feedback = (await db.insert(conversionFeedback).values({
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      assessmentId: assessment.id,
      provider: input.provider,
      conversionName: input.conversionName,
      idempotencyKey: input.idempotencyKey,
      payloadHash,
      status: "blocked",
      externalCallMade: false,
      providerAccepted: false,
      blockedReason,
      createdBy: ctx.user!.id,
    }).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.conversion_feedback_prepared", entityType: "conversion_feedback", entityId: feedback.id, metadata: { provider: input.provider, assessmentId: assessment.id, payloadHash, status: "blocked", externalCallMade: false, providerAccepted: false } });
    return { feedback, reused: false, externalCallMade: false as const, providerAccepted: false as const };
  }),

  createExperiment: authedQuery.input(profileInput.extend({
    name: z.string().trim().min(2).max(200),
    hypothesis: z.string().trim().min(10).max(2000),
    baselineDescription: z.string().trim().min(5).max(2000),
    comparisonDescription: z.string().trim().min(5).max(2000),
    startDate: calendarDate,
    endDate: calendarDate,
    stoppingRule: z.string().trim().min(10).max(2000),
    minimumEnquiriesPerGroup: z.number().int().min(1).max(1_000_000),
    comparisonBasisPoints: z.number().int().min(1000).max(9000).default(5000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    validDate(input.startDate, "Experiment start");
    validDate(input.endDate, "Experiment end");
    if (input.startDate > input.endDate) throw new TRPCError({ code: "BAD_REQUEST", message: "Experiment start must not be after its end" });
    const experiment = (await getDb().insert(revenueExperiments).values({
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      name: input.name,
      hypothesis: input.hypothesis,
      baselineDescription: input.baselineDescription,
      comparisonDescription: input.comparisonDescription,
      startDate: input.startDate,
      endDate: input.endDate,
      stoppingRule: input.stoppingRule,
      minimumEnquiriesPerGroup: input.minimumEnquiriesPerGroup,
      comparisonBasisPoints: input.comparisonBasisPoints,
      status: "running",
      conclusion: "not_evaluated",
      createdBy: ctx.user!.id,
    }).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.experiment_created", entityType: "revenue_experiment", entityId: experiment.id, metadata: { name: experiment.name, minimumEnquiriesPerGroup: experiment.minimumEnquiriesPerGroup, comparisonBasisPoints: experiment.comparisonBasisPoints, causalImpactProven: false } });
    return { experiment };
  }),

  assignSubject: authedQuery.input(profileInput.extend({
    experimentId: z.number().int().positive(),
    subjectReference: z.string().trim().min(1).max(200),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const experiment = await requireExperiment(input.workspaceId, profile.id, input.experimentId);
    assertExperimentAcceptsEvidence(experiment.status);
    const subjectHash = experimentValueHash("subject", input.workspaceId, experiment.id, input.subjectReference);
    const allocation = allocationFor(experiment);
    const expectedVariant = assignedVariant(subjectHash, allocation.allocationHash, allocation.comparisonBasisPoints);
    const db = getDb();
    let assignment = await db.query.revenueExperimentAssignments.findFirst({
      where: and(
        eq(revenueExperimentAssignments.workspaceId, input.workspaceId),
        eq(revenueExperimentAssignments.experimentId, experiment.id),
        eq(revenueExperimentAssignments.subjectHash, subjectHash),
      ),
    });
    let reused = Boolean(assignment);
    if (!assignment) {
      const inserted = await db.insert(revenueExperimentAssignments).values({
        workspaceId: input.workspaceId,
        experimentId: experiment.id,
        subjectHash,
        variant: expectedVariant,
        allocationHash: allocation.allocationHash,
        comparisonBasisPoints: allocation.comparisonBasisPoints,
        assignedBy: ctx.user!.id,
      }).onConflictDoNothing({
        target: [revenueExperimentAssignments.workspaceId, revenueExperimentAssignments.experimentId, revenueExperimentAssignments.subjectHash],
      }).returning();
      assignment = inserted[0] ?? await db.query.revenueExperimentAssignments.findFirst({
        where: and(
          eq(revenueExperimentAssignments.workspaceId, input.workspaceId),
          eq(revenueExperimentAssignments.experimentId, experiment.id),
          eq(revenueExperimentAssignments.subjectHash, subjectHash),
        ),
      });
      reused = !inserted[0];
    }
    if (!assignment) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The deterministic assignment could not be read back" });
    if (assignment.variant !== expectedVariant || assignment.allocationHash !== allocation.allocationHash || assignment.comparisonBasisPoints !== allocation.comparisonBasisPoints) {
      throw new TRPCError({ code: "CONFLICT", message: "The stored assignment does not match the experiment's immutable allocation" });
    }
    if (!reused) {
      await reopenInsufficientExperiment(input.workspaceId, experiment.id, experiment.status);
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.experiment_subject_assigned", entityType: "revenue_experiment_assignment", entityId: assignment.id, metadata: { experimentId: experiment.id, subjectHash, variant: assignment.variant, comparisonBasisPoints: assignment.comparisonBasisPoints, rawSubjectStored: false } });
    }
    return { assignment, reused };
  }),

  recordExposure: authedQuery.input(profileInput.extend({
    experimentId: z.number().int().positive(),
    subjectReference: z.string().trim().min(1).max(200),
    eventKey: z.string().trim().min(8).max(200),
    evidenceReference: z.string().trim().min(8).max(2000),
    occurredAt: z.string().datetime({ offset: true }),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const experiment = await requireExperiment(input.workspaceId, profile.id, input.experimentId);
    assertExperimentAcceptsEvidence(experiment.status);
    const occurredAt = new Date(input.occurredAt);
    const start = Date.parse(`${experiment.startDate}T00:00:00.000Z`);
    const endExclusive = Date.parse(`${experiment.endDate}T00:00:00.000Z`) + 86_400_000;
    if (occurredAt.getTime() < start || occurredAt.getTime() >= endExclusive) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Exposure time must fall within the experiment's declared calendar dates" });
    }
    if (occurredAt.getTime() > Date.now() + 300_000) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Exposure time cannot be more than five minutes in the future" });
    }
    const subjectHash = experimentValueHash("subject", input.workspaceId, experiment.id, input.subjectReference);
    const eventKeyHash = experimentValueHash("event", input.workspaceId, experiment.id, input.eventKey);
    const db = getDb();
    const assignment = await db.query.revenueExperimentAssignments.findFirst({
      where: and(
        eq(revenueExperimentAssignments.workspaceId, input.workspaceId),
        eq(revenueExperimentAssignments.experimentId, experiment.id),
        eq(revenueExperimentAssignments.subjectHash, subjectHash),
      ),
    });
    if (!assignment) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Assign the pseudonymous subject before recording an exposure" });
    const evidenceHash = experimentValueHash("evidence", input.workspaceId, experiment.id, JSON.stringify({
      assignmentId: assignment.id,
      eventKeyHash,
      occurredAt: occurredAt.toISOString(),
      evidenceReference: input.evidenceReference,
    }));
    const eventWhere = and(
      eq(revenueExperimentExposures.workspaceId, input.workspaceId),
      eq(revenueExperimentExposures.experimentId, experiment.id),
      eq(revenueExperimentExposures.eventKeyHash, eventKeyHash),
    );
    let exposure = await db.query.revenueExperimentExposures.findFirst({ where: eventWhere });
    let reused = Boolean(exposure);
    if (!exposure) {
      const inserted = await db.insert(revenueExperimentExposures).values({
        workspaceId: input.workspaceId,
        experimentId: experiment.id,
        assignmentId: assignment.id,
        eventKeyHash,
        evidenceHash,
        occurredAt,
        recordedBy: ctx.user!.id,
      }).onConflictDoNothing({
        target: [revenueExperimentExposures.workspaceId, revenueExperimentExposures.experimentId, revenueExperimentExposures.eventKeyHash],
      }).returning();
      exposure = inserted[0] ?? await db.query.revenueExperimentExposures.findFirst({ where: eventWhere });
      reused = !inserted[0];
    }
    if (!exposure) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The exposure evidence could not be read back" });
    if (exposure.assignmentId !== assignment.id || exposure.evidenceHash !== evidenceHash || exposure.occurredAt.getTime() !== occurredAt.getTime()) {
      throw new TRPCError({ code: "CONFLICT", message: "This exposure event key already exists with different subject, time or evidence details" });
    }
    if (!reused) {
      await db.update(revenueExperimentAssignments).set({
        exposureCount: assignment.exposureCount + 1,
        firstExposedAt: !assignment.firstExposedAt || occurredAt < assignment.firstExposedAt ? occurredAt : assignment.firstExposedAt,
        lastExposedAt: !assignment.lastExposedAt || occurredAt > assignment.lastExposedAt ? occurredAt : assignment.lastExposedAt,
      }).where(and(eq(revenueExperimentAssignments.workspaceId, input.workspaceId), eq(revenueExperimentAssignments.id, assignment.id)));
      await reopenInsufficientExperiment(input.workspaceId, experiment.id, experiment.status);
      await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.experiment_exposure_recorded", entityType: "revenue_experiment_exposure", entityId: exposure.id, metadata: { experimentId: experiment.id, assignmentId: assignment.id, variant: assignment.variant, eventKeyHash, evidenceHash, occurredAt: occurredAt.toISOString(), rawIdentifiersStored: false } });
    }
    return { exposure: { ...exposure, variant: assignment.variant }, reused };
  }),

  evaluateExperiment: authedQuery.input(profileInput.extend({
    experimentId: z.number().int().positive(),
    baselineSales: z.number().int().min(0).max(1_000_000),
    comparisonSales: z.number().int().min(0).max(1_000_000),
    controlledDesignConfirmed: z.boolean(),
    resultNote: z.string().trim().min(10).max(1500),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const experiment = await requireExperiment(input.workspaceId, profile.id, input.experimentId);
    const evidence = (await getAssignmentEvidence(input.workspaceId, [experiment.id])).get(experiment.id)!;
    const baselineEnquiries = evidence.baselineExposedSubjects;
    const comparisonEnquiries = evidence.comparisonExposedSubjects;
    if (input.baselineSales > baselineEnquiries || input.comparisonSales > comparisonEnquiries) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Sales counts cannot exceed the uniquely exposed subjects in each group" });
    }
    const result = evaluateExperiment({
      baselineEnquiries,
      comparisonEnquiries,
      baselineSales: input.baselineSales,
      comparisonSales: input.comparisonSales,
      controlledDesignConfirmed: input.controlledDesignConfirmed,
      minimumEnquiriesPerGroup: experiment.minimumEnquiriesPerGroup,
    });
    const resultNote = result.status === "insufficient_data" ? `${input.resultNote} Insufficient controlled observations: no incremental-impact conclusion is supported.` : `${input.resultNote} This result is specific to the recorded design and period and is not a guarantee of future uplift.`;
    const updated = (await getDb().update(revenueExperiments).set({
      baselineEnquiries,
      comparisonEnquiries,
      baselineSales: input.baselineSales,
      comparisonSales: input.comparisonSales,
      controlledDesignConfirmed: input.controlledDesignConfirmed,
      status: result.status,
      conclusion: result.conclusion,
      resultNote,
      diagnostics: result.diagnostics,
      updatedAt: new Date(),
    }).where(and(eq(revenueExperiments.workspaceId, input.workspaceId), eq(revenueExperiments.id, experiment.id))).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "revenue.experiment_evaluated", entityType: "revenue_experiment", entityId: experiment.id, metadata: { status: result.status, conclusion: result.conclusion, baselineEnquiries, comparisonEnquiries, baselineSales: input.baselineSales, comparisonSales: input.comparisonSales, comparisonBasisPoints: experiment.comparisonBasisPoints, diagnostics: result.diagnostics, causalImpactProven: false } });
    return { experiment: { ...updated, diagnostics: result.diagnostics, assignmentEvidence: evidence, baselineConversionRate: result.baselineConversionRate, comparisonConversionRate: result.comparisonConversionRate } };
  }),

});

