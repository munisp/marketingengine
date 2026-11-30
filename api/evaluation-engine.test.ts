import { describe, expect, it } from "vitest";
import { correctnessLogLoss, datasetFingerprint, exactReverseOptionOrder, scoreEvaluationCases } from "./evaluation-engine";

describe("Jev evaluation scoring", () => {
  it("calculates calibration, override, paired regression, and confidence drift without fabricating outcomes", () => {
    const scored = scoreEvaluationCases([
      { caseId: 1, decisionRunId: 11, expectedRoute: "schema", observedRoute: "schema", confidence: 0.9, reviewDisposition: "accepted", comparisonDecisionRunId: 12, comparisonRoute: "citations", comparisonConfidence: 0.7, optionOrderChanged: true, modelChanged: false },
      { caseId: 2, decisionRunId: 21, expectedRoute: "human_read", observedRoute: "schema", confidence: 0.8, reviewDisposition: "overridden", comparisonDecisionRunId: 22, comparisonRoute: "human_read", comparisonConfidence: 0.6, optionOrderChanged: true, modelChanged: false },
      { caseId: 3, decisionRunId: 31, expectedRoute: "none", observedRoute: "none", confidence: 0.4, reviewDisposition: "accepted" },
    ]);
    expect(scored.metrics.caseCount).toBe(3);
    expect(scored.metrics.correctCount).toBe(2);
    expect(scored.metrics.accuracy).toBeCloseTo(2 / 3);
    expect(scored.metrics.overrideRate).toBeCloseTo(1 / 3);
    expect(scored.metrics.comparisonCaseCount).toBe(2);
    expect(scored.metrics.comparisonAccuracy).toBe(0.5);
    expect(scored.metrics.accuracyDelta).toBe(0);
    expect(scored.metrics.routeFlipCount).toBe(2);
    expect(scored.metrics.routeFlipRate).toBe(1);
    expect(scored.metrics.meanConfidenceDrift).toBeCloseTo(-0.2);
    expect(scored.metrics.optionOrderChangedCount).toBe(2);
    expect(scored.bins).toHaveLength(10);
    expect(scored.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(3);
    expect(scored.metrics.brierScore).toBeGreaterThanOrEqual(0);
    expect(scored.metrics.expectedCalibrationError).toBeGreaterThanOrEqual(0);
    expect(scored.metrics.logLoss).toBeGreaterThan(0);
  });

  it("bounds log loss for overconfident errors and rejects invalid confidence", () => {
    expect(correctnessLogLoss(1, false)).toBeCloseTo(-Math.log(0.000001));
    expect(() => scoreEvaluationCases([{ caseId: 1, decisionRunId: 1, expectedRoute: "a", observedRoute: "a", confidence: 1.1, reviewDisposition: "accepted" }])).toThrow(/bounded route confidence/);
    expect(() => scoreEvaluationCases([])).toThrow(/at least one/);
  });

  it("accepts only exact reversed option maps and fingerprints dataset versions", () => {
    expect(exactReverseOptionOrder({ route: ["a", "b", "c"], score: [] }, { route: ["c", "b", "a"], score: [] })).toBe(true);
    expect(exactReverseOptionOrder({ route: ["a", "b"] }, { route: ["a", "b"] })).toBe(false);
    expect(exactReverseOptionOrder(null, { route: ["a"] })).toBe(false);
    const input = { datasetId: 4, version: 2, cases: [{ id: 8, caseKey: "a", decisionRunId: 1, comparisonDecisionRunId: null, comparisonType: null, expectedRoute: "a", labeledBy: 2, labeledAt: new Date("2026-11-30T00:00:00Z") }] };
    expect(datasetFingerprint(input)).toMatch(/^[0-9a-f]{64}$/);
    expect(datasetFingerprint({ ...input, version: 3 })).not.toBe(datasetFingerprint(input));
  });
});
