import { createHash } from "node:crypto";

export type ScoredEvaluationCase = {
  caseId: number;
  decisionRunId: number;
  expectedRoute: string;
  observedRoute: string;
  confidence: number;
  reviewDisposition: "accepted" | "overridden";
  comparisonDecisionRunId?: number;
  comparisonRoute?: string;
  comparisonConfidence?: number;
  modelChanged?: boolean;
  optionOrderChanged?: boolean;
};

const probabilityFloor = 0.000001;

export function correctnessLogLoss(confidence: number, correct: boolean) {
  const probability = Math.min(1 - probabilityFloor, Math.max(probabilityFloor, correct ? confidence : 1 - confidence));
  return -Math.log(probability);
}

export function scoreEvaluationCases(cases: ScoredEvaluationCase[]) {
  if (!cases.length) throw new Error("An evaluation requires at least one reviewed case.");
  const results = cases.map(item => {
    if (!Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
      throw new Error("Every evaluated decision must have bounded route confidence.");
    }
    const correct = item.observedRoute === item.expectedRoute;
    const brierScore = (item.confidence - Number(correct)) ** 2;
    const compared = item.comparisonDecisionRunId !== undefined;
    if (compared && (
      !item.comparisonRoute
      || item.comparisonConfidence === undefined
      || !Number.isFinite(item.comparisonConfidence)
      || item.comparisonConfidence < 0
      || item.comparisonConfidence > 1
    )) throw new Error("Every comparison must have a route and bounded confidence.");
    return {
      ...item,
      correct,
      brierScore,
      logLoss: correctnessLogLoss(item.confidence, correct),
      calibrationBin: Math.min(9, Math.floor(item.confidence * 10)),
      comparisonCorrect: compared ? item.comparisonRoute === item.expectedRoute : undefined,
      routeFlipped: compared ? item.comparisonRoute !== item.observedRoute : undefined,
    };
  });
  const bins = Array.from({ length: 10 }, (_, bin) => {
    const rows = results.filter(result => result.calibrationBin === bin);
    return {
      bin,
      lower: bin / 10,
      upper: (bin + 1) / 10,
      count: rows.length,
      meanConfidence: rows.length ? rows.reduce((sum, row) => sum + row.confidence, 0) / rows.length : null,
      observedAccuracy: rows.length ? rows.filter(row => row.correct).length / rows.length : null,
    };
  });
  const compared = results.filter(row => row.comparisonDecisionRunId !== undefined);
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const accuracy = results.filter(row => row.correct).length / results.length;
  const comparisonAccuracy = compared.length ? compared.filter(row => row.comparisonCorrect).length / compared.length : null;
  const pairedBaselineAccuracy = compared.length ? compared.filter(row => row.correct).length / compared.length : null;
  return {
    results,
    bins,
    metrics: {
      caseCount: results.length,
      correctCount: results.filter(row => row.correct).length,
      accuracy,
      brierScore: average(results.map(row => row.brierScore)),
      expectedCalibrationError: bins.reduce((sum, bin) => sum + (bin.count / results.length) * Math.abs((bin.meanConfidence || 0) - (bin.observedAccuracy || 0)), 0),
      logLoss: average(results.map(row => row.logLoss)),
      reviewedCount: results.length,
      overrideCount: results.filter(row => row.reviewDisposition === "overridden").length,
      overrideRate: results.filter(row => row.reviewDisposition === "overridden").length / results.length,
      comparisonCaseCount: compared.length,
      comparisonCorrectCount: compared.length ? compared.filter(row => row.comparisonCorrect).length : null,
      comparisonAccuracy,
      accuracyDelta: comparisonAccuracy === null || pairedBaselineAccuracy === null ? null : comparisonAccuracy - pairedBaselineAccuracy,
      routeFlipCount: compared.filter(row => row.routeFlipped).length,
      routeFlipRate: compared.length ? compared.filter(row => row.routeFlipped).length / compared.length : null,
      meanConfidenceDrift: compared.length ? average(compared.map(row => row.comparisonConfidence! - row.confidence)) : null,
      modelChangedCount: compared.filter(row => row.modelChanged).length,
      optionOrderChangedCount: compared.filter(row => row.optionOrderChanged).length,
    },
  };
}

export function datasetFingerprint(input: {
  datasetId: number;
  version: number;
  cases: Array<{
    id: number;
    caseKey: string;
    decisionRunId: number;
    comparisonDecisionRunId: number | null;
    comparisonType: string | null;
    expectedRoute: string;
    labeledBy: number | null;
    labeledAt: Date;
  }>;
}) {
  return createHash("sha256").update(JSON.stringify({
    datasetId: input.datasetId,
    version: input.version,
    cases: input.cases.map(item => ({
      ...item,
      labeledAt: item.labeledAt.toISOString(),
    })).sort((left, right) => left.id - right.id),
  })).digest("hex");
}

export function exactReverseOptionOrder(
  baseline: Record<string, string[]> | null,
  comparison: Record<string, string[]> | null,
) {
  if (!baseline || !comparison) return false;
  const leftKeys = Object.keys(baseline).sort();
  const rightKeys = Object.keys(comparison).sort();
  if (JSON.stringify(leftKeys) !== JSON.stringify(rightKeys)) return false;
  return leftKeys.every(key => {
    const left = baseline[key];
    const right = comparison[key];
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => value === right[right.length - 1 - index]);
  });
}
