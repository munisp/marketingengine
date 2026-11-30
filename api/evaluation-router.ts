import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  decisionRuns,
  evaluationCases,
  evaluationDatasets,
  evaluationOutcomes,
  evaluationResults,
  evaluationRuns,
  revenueAssessments,
  revenueEnquiries,
} from "@db/pg-schema";
import { decisionRoutes, decisionUseCases } from "@contracts/decisions";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { assertWorkspaceAdmin, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import { datasetFingerprint, exactReverseOptionOrder, scoreEvaluationCases } from "./evaluation-engine";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const datasetInput = workspaceInput.extend({ datasetId: z.number().int().positive() });
const fixed = (value: number, places = 9) => value.toFixed(places);

function notFound(subject: string): never {
  throw new TRPCError({ code: "NOT_FOUND", message: `${subject} not found in this workspace` });
}

async function getDataset(workspaceId: number, datasetId: number) {
  const dataset = await getDb().query.evaluationDatasets.findFirst({
    where: and(eq(evaluationDatasets.workspaceId, workspaceId), eq(evaluationDatasets.id, datasetId)),
  });
  if (!dataset) notFound("Evaluation dataset");
  return dataset;
}

async function getDecision(workspaceId: number, runId: number) {
  const run = await getDb().query.decisionRuns.findFirst({
    where: and(eq(decisionRuns.workspaceId, workspaceId), eq(decisionRuns.id, runId)),
  });
  if (!run) notFound("Decision run");
  return run;
}

export const evaluationRouter = createRouter({
  overview: publicQuery.input(workspaceInput.extend({
    evaluationRunId: z.number().int().positive().optional(),
  })).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    const db = getDb();
    const [datasets, runs, reviewedDecisions, enquiries, assessments] = await Promise.all([
      db.select().from(evaluationDatasets).where(eq(evaluationDatasets.workspaceId, input.workspaceId)).orderBy(desc(evaluationDatasets.updatedAt)).limit(100),
      db.select().from(evaluationRuns).where(eq(evaluationRuns.workspaceId, input.workspaceId)).orderBy(desc(evaluationRuns.createdAt)).limit(100),
      db.select({
        id: decisionRuns.id,
        useCase: decisionRuns.useCase,
        subjectType: decisionRuns.subjectType,
        subjectId: decisionRuns.subjectId,
        recommendedRoute: decisionRuns.recommendedRoute,
        finalRoute: decisionRuns.finalRoute,
        reviewDisposition: decisionRuns.reviewDisposition,
        resolvedModel: decisionRuns.resolvedModel,
        stateHash: decisionRuns.stateHash,
        questionSetVersion: decisionRuns.questionSetVersion,
        questionOrderHash: decisionRuns.questionOrderHash,
        minConfidence: decisionRuns.minConfidence,
        createdAt: decisionRuns.createdAt,
      }).from(decisionRuns).where(and(
        eq(decisionRuns.workspaceId, input.workspaceId),
        eq(decisionRuns.status, "completed"),
        eq(decisionRuns.externalCallMade, true),
        inArray(decisionRuns.reviewDisposition, ["accepted", "overridden"]),
      )).orderBy(desc(decisionRuns.createdAt)).limit(200),
      db.select({
        id: revenueEnquiries.id,
        reference: revenueEnquiries.enquiryReference,
        stage: revenueEnquiries.stage,
        updatedAt: revenueEnquiries.updatedAt,
      }).from(revenueEnquiries).where(eq(revenueEnquiries.workspaceId, input.workspaceId)).orderBy(desc(revenueEnquiries.updatedAt)).limit(100),
      db.select({
        id: revenueAssessments.id,
        enquiryId: revenueAssessments.enquiryId,
        state: revenueAssessments.state,
        evidenceTier: revenueAssessments.evidenceTier,
        eligibleMinor: revenueAssessments.eligibleMinor,
        currency: revenueAssessments.currency,
        updatedAt: revenueAssessments.updatedAt,
      }).from(revenueAssessments).where(eq(revenueAssessments.workspaceId, input.workspaceId)).orderBy(desc(revenueAssessments.updatedAt)).limit(100),
    ]);
    const selectedRun = runs.find(run => run.id === input.evaluationRunId) || runs[0] || null;
    const results = selectedRun ? await db.select().from(evaluationResults).where(and(
      eq(evaluationResults.workspaceId, input.workspaceId),
      eq(evaluationResults.evaluationRunId, selectedRun.id),
    )).orderBy(evaluationResults.id) : [];
    const cases = selectedRun ? await db.select().from(evaluationCases).where(and(
      eq(evaluationCases.workspaceId, input.workspaceId),
      eq(evaluationCases.datasetId, selectedRun.datasetId),
    )) : [];
    const outcomes = results.length ? await db.select().from(evaluationOutcomes).where(and(
      eq(evaluationOutcomes.workspaceId, input.workspaceId),
      inArray(evaluationOutcomes.evaluationResultId, results.map(result => result.id)),
    )) : [];
    const bins = results.length ? scoreEvaluationCases(results.map(result => ({
      caseId: result.caseId,
      decisionRunId: result.decisionRunId,
      expectedRoute: result.expectedRoute,
      observedRoute: result.observedRoute,
      confidence: Number(result.confidence),
      reviewDisposition: result.reviewDisposition,
      comparisonDecisionRunId: result.comparisonDecisionRunId || undefined,
      comparisonRoute: result.comparisonRoute || undefined,
      comparisonConfidence: result.comparisonConfidence === null ? undefined : Number(result.comparisonConfidence),
      modelChanged: result.modelChanged || undefined,
      optionOrderChanged: result.optionOrderChanged || undefined,
    }))).bins : [];
    return { datasets, runs, selectedRun, results, cases, outcomes, bins, reviewedDecisions, enquiries, assessments };
  }),

  createDataset: authedQuery.input(workspaceInput.extend({
    name: z.string().trim().min(3).max(160),
    useCase: z.enum(decisionUseCases),
    description: z.string().trim().max(2000).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const [dataset] = await getDb().insert(evaluationDatasets).values({
      workspaceId: input.workspaceId,
      name: input.name,
      useCase: input.useCase,
      description: input.description,
      createdBy: ctx.user.id,
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "evaluation.dataset_created", entityType: "evaluation_dataset", entityId: dataset.id, metadata: { useCase: input.useCase, version: 1, providerCallMade: false } });
    return dataset;
  }),

  addCase: authedQuery.input(datasetInput.extend({
    caseKey: z.string().trim().min(2).max(120).regex(/^[a-zA-Z0-9._-]+$/),
    decisionRunId: z.number().int().positive(),
    comparisonDecisionRunId: z.number().int().positive().optional(),
    comparisonType: z.enum(["model", "option_order"]).optional(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const dataset = await getDataset(input.workspaceId, input.datasetId);
    if (dataset.status !== "active") throw new TRPCError({ code: "CONFLICT", message: "Archived datasets cannot receive new cases." });
    if (Boolean(input.comparisonDecisionRunId) !== Boolean(input.comparisonType)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Select both a comparison run and its comparison type." });
    }
    const baseline = await getDecision(input.workspaceId, input.decisionRunId);
    if (baseline.useCase !== dataset.useCase || baseline.status !== "completed" || !baseline.externalCallMade) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "A benchmark case requires a completed provider decision for the dataset use case." });
    }
    if (baseline.reviewDisposition === "pending" || !baseline.finalRoute || !baseline.reviewedAt || baseline.confidence === null || !baseline.recommendedRoute) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Complete a human accepted or overridden review before using this run as a benchmark label." });
    }
    if (!(decisionRoutes[dataset.useCase] as readonly string[]).includes(baseline.finalRoute)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The reviewed final route is invalid for this dataset." });
    }
    let comparison: typeof decisionRuns.$inferSelect | null = null;
    if (input.comparisonDecisionRunId && input.comparisonType) {
      comparison = await getDecision(input.workspaceId, input.comparisonDecisionRunId);
      if (comparison.id === baseline.id || comparison.status !== "completed" || !comparison.externalCallMade
        || comparison.useCase !== baseline.useCase || comparison.stateHash !== baseline.stateHash
        || comparison.questionSetVersion !== baseline.questionSetVersion
        || comparison.minConfidence !== baseline.minConfidence
        || comparison.confidence === null || !comparison.recommendedRoute) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A comparison must be a distinct completed decision with identical state, use case, question-set version, and confidence threshold." });
      }
      if (input.comparisonType === "model") {
        if (!baseline.resolvedModel || !comparison.resolvedModel || baseline.resolvedModel === comparison.resolvedModel) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Model regression requires two different resolved model versions." });
        }
        if (!baseline.questionOrderHash || baseline.questionOrderHash !== comparison.questionOrderHash) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Model regression requires matching recorded option order. Historical runs without option-order evidence cannot be paired." });
        }
      } else {
        if (!baseline.resolvedModel || baseline.resolvedModel !== comparison.resolvedModel) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Option-order regression requires the same resolved model version." });
        }
        if (!exactReverseOptionOrder(baseline.questionOrder, comparison.questionOrder)) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Option-order regression requires an exact recorded reversal of every choice list. Historical or custom orderings cannot be paired." });
        }
      }
    }
    const [evaluationCase] = await db.insert(evaluationCases).values({
      workspaceId: input.workspaceId,
      datasetId: dataset.id,
      caseKey: input.caseKey,
      decisionRunId: baseline.id,
      comparisonDecisionRunId: comparison?.id,
      comparisonType: input.comparisonType,
      expectedRoute: baseline.finalRoute,
      reviewDisposition: baseline.reviewDisposition as "accepted" | "overridden",
      labeledBy: baseline.reviewedBy,
      labeledAt: baseline.reviewedAt,
    }).returning();
    const [versioned] = await db.update(evaluationDatasets).set({ version: sql`${evaluationDatasets.version} + 1`, updatedAt: new Date() })
      .where(and(eq(evaluationDatasets.workspaceId, input.workspaceId), eq(evaluationDatasets.id, dataset.id))).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "evaluation.case_added", entityType: "evaluation_case", entityId: evaluationCase.id, metadata: { datasetId: dataset.id, datasetVersion: versioned.version, decisionRunId: baseline.id, comparisonDecisionRunId: comparison?.id || null, comparisonType: input.comparisonType || null, providerCallMade: false, actionExecuted: false } });
    return evaluationCase;
  }),

  generate: authedQuery.input(datasetInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    const dataset = await getDataset(input.workspaceId, input.datasetId);
    const existing = await db.query.evaluationRuns.findFirst({ where: and(
      eq(evaluationRuns.workspaceId, input.workspaceId),
      eq(evaluationRuns.datasetId, dataset.id),
      eq(evaluationRuns.datasetVersion, dataset.version),
    ) });
    if (existing) return { run: existing, reused: true };
    const cases = await db.select().from(evaluationCases).where(and(
      eq(evaluationCases.workspaceId, input.workspaceId),
      eq(evaluationCases.datasetId, dataset.id),
    )).orderBy(evaluationCases.id).limit(500);
    if (!cases.length) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Add at least one human-reviewed decision before generating an evaluation." });
    const decisionIds = cases.flatMap(item => [item.decisionRunId, ...(item.comparisonDecisionRunId ? [item.comparisonDecisionRunId] : [])]);
    const decisions = await db.select().from(decisionRuns).where(and(
      eq(decisionRuns.workspaceId, input.workspaceId),
      inArray(decisionRuns.id, decisionIds),
    ));
    const byId = new Map(decisions.map(decision => [decision.id, decision]));
    const scoredInput = cases.map(item => {
      const baseline = byId.get(item.decisionRunId);
      const comparison = item.comparisonDecisionRunId ? byId.get(item.comparisonDecisionRunId) : null;
      if (!baseline || !baseline.recommendedRoute || baseline.confidence === null
        || (item.comparisonDecisionRunId && (!comparison || !comparison.recommendedRoute || comparison.confidence === null))) {
        throw new TRPCError({ code: "CONFLICT", message: "A referenced decision no longer has complete scoring evidence." });
      }
      return {
        caseId: item.id,
        decisionRunId: baseline.id,
        expectedRoute: item.expectedRoute,
        observedRoute: baseline.recommendedRoute,
        confidence: Number(baseline.confidence),
        reviewDisposition: item.reviewDisposition,
        comparisonDecisionRunId: comparison?.id,
        comparisonRoute: comparison?.recommendedRoute || undefined,
        comparisonConfidence: comparison?.confidence === null || comparison?.confidence === undefined ? undefined : Number(comparison.confidence),
        modelChanged: comparison ? baseline.resolvedModel !== comparison.resolvedModel : undefined,
        optionOrderChanged: comparison ? baseline.questionOrderHash !== comparison.questionOrderHash : undefined,
      };
    });
    const scored = scoreEvaluationCases(scoredInput);
    const metrics = scored.metrics;
    const [run] = await db.insert(evaluationRuns).values({
      workspaceId: input.workspaceId,
      datasetId: dataset.id,
      datasetVersion: dataset.version,
      datasetFingerprint: datasetFingerprint({ datasetId: dataset.id, version: dataset.version, cases }),
      caseCount: metrics.caseCount,
      correctCount: metrics.correctCount,
      accuracy: fixed(metrics.accuracy, 7),
      brierScore: fixed(metrics.brierScore),
      expectedCalibrationError: fixed(metrics.expectedCalibrationError),
      logLoss: fixed(metrics.logLoss, 12),
      reviewedCount: metrics.reviewedCount,
      overrideCount: metrics.overrideCount,
      overrideRate: fixed(metrics.overrideRate, 7),
      comparisonCaseCount: metrics.comparisonCaseCount,
      comparisonCorrectCount: metrics.comparisonCorrectCount,
      comparisonAccuracy: metrics.comparisonAccuracy === null ? null : fixed(metrics.comparisonAccuracy, 7),
      accuracyDelta: metrics.accuracyDelta === null ? null : fixed(metrics.accuracyDelta, 7),
      routeFlipCount: metrics.routeFlipCount,
      routeFlipRate: metrics.routeFlipRate === null ? null : fixed(metrics.routeFlipRate, 7),
      meanConfidenceDrift: metrics.meanConfidenceDrift === null ? null : fixed(metrics.meanConfidenceDrift),
      modelChangedCount: metrics.modelChangedCount,
      optionOrderChangedCount: metrics.optionOrderChangedCount,
      createdBy: ctx.user.id,
    }).returning();
    await db.insert(evaluationResults).values(scored.results.map(result => ({
      workspaceId: input.workspaceId,
      evaluationRunId: run.id,
      caseId: result.caseId,
      decisionRunId: result.decisionRunId,
      expectedRoute: result.expectedRoute,
      observedRoute: result.observedRoute,
      confidence: fixed(result.confidence, 4),
      correct: result.correct,
      brierScore: fixed(result.brierScore),
      logLoss: fixed(result.logLoss, 12),
      calibrationBin: result.calibrationBin,
      reviewDisposition: result.reviewDisposition,
      comparisonDecisionRunId: result.comparisonDecisionRunId,
      comparisonRoute: result.comparisonRoute,
      comparisonConfidence: result.comparisonConfidence === undefined ? null : fixed(result.comparisonConfidence, 4),
      comparisonCorrect: result.comparisonCorrect,
      routeFlipped: result.routeFlipped,
      modelChanged: result.modelChanged,
      optionOrderChanged: result.optionOrderChanged,
    })));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "evaluation.run_generated", entityType: "evaluation_run", entityId: run.id, metadata: { datasetId: dataset.id, datasetVersion: dataset.version, caseCount: metrics.caseCount, comparisonCaseCount: metrics.comparisonCaseCount, providerCallMade: false, actionExecuted: false, incrementalityProven: false } });
    return { run, reused: false };
  }),

  linkOutcome: authedQuery.input(workspaceInput.extend({
    evaluationResultId: z.number().int().positive(),
    enquiryId: z.number().int().positive().optional(),
    revenueAssessmentId: z.number().int().positive().optional(),
    linkageNote: z.string().trim().min(10).max(2000),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    if (!input.enquiryId && !input.revenueAssessmentId) throw new TRPCError({ code: "BAD_REQUEST", message: "Select an enquiry, a revenue assessment, or both." });
    const db = getDb();
    const result = await db.query.evaluationResults.findFirst({ where: and(eq(evaluationResults.workspaceId, input.workspaceId), eq(evaluationResults.id, input.evaluationResultId)) });
    if (!result) notFound("Evaluation result");
    const enquiry = input.enquiryId ? await db.query.revenueEnquiries.findFirst({ where: and(eq(revenueEnquiries.workspaceId, input.workspaceId), eq(revenueEnquiries.id, input.enquiryId)) }) : null;
    if (input.enquiryId && !enquiry) notFound("Revenue enquiry");
    const assessment = input.revenueAssessmentId ? await db.query.revenueAssessments.findFirst({ where: and(eq(revenueAssessments.workspaceId, input.workspaceId), eq(revenueAssessments.id, input.revenueAssessmentId)) }) : null;
    if (input.revenueAssessmentId && !assessment) notFound("Revenue assessment");
    if (enquiry && assessment && assessment.enquiryId !== enquiry.id) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The selected assessment belongs to a different enquiry." });
    }
    const sourceUpdatedAt = new Date(Math.max(enquiry?.updatedAt.getTime() || 0, assessment?.updatedAt.getTime() || 0));
    const [outcome] = await db.insert(evaluationOutcomes).values({
      workspaceId: input.workspaceId,
      evaluationResultId: result.id,
      enquiryId: enquiry?.id,
      revenueAssessmentId: assessment?.id,
      enquiryStage: enquiry?.stage || null,
      assessmentState: assessment?.state,
      evidenceTier: assessment?.evidenceTier,
      eligibleMinor: assessment?.eligibleMinor,
      currency: assessment?.currency,
      linkageNote: input.linkageNote,
      sourceUpdatedAt,
      linkedBy: ctx.user.id,
    }).returning();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "evaluation.outcome_linked", entityType: "evaluation_outcome", entityId: outcome.id, metadata: { evaluationResultId: result.id, enquiryId: enquiry?.id || null, revenueAssessmentId: assessment?.id || null, manualLink: true, incrementalityProven: false } });
    return outcome;
  }),

  archiveDataset: authedQuery.input(datasetInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceAdmin(ctx, input.workspaceId);
    const [dataset] = await getDb().update(evaluationDatasets).set({ status: "archived", updatedAt: new Date() })
      .where(and(eq(evaluationDatasets.workspaceId, input.workspaceId), eq(evaluationDatasets.id, input.datasetId))).returning();
    if (!dataset) notFound("Evaluation dataset");
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: "evaluation.dataset_archived", entityType: "evaluation_dataset", entityId: dataset.id, metadata: { version: dataset.version } });
    return dataset;
  }),
});
