import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  calculateFeeAmounts,
  evaluateExperiment,
  feeExplanation,
  successFeeMinor,
  withinAttributionWindow,
} from "@contracts/revenue-assurance";

 describe("revenue assurance contracts", () => {
  it("calculates integer-minor-unit eligible revenue and half-up success fees", () => {
    expect(calculateFeeAmounts({ grossMinor: 100_000, processingFeeMinor: 1_500, processingFeesReduceBase: false, adjustmentMinor: 20_000, feeBasisPoints: 1000 }))
      .toEqual({ deductibleProcessingMinor: 0, eligibleMinor: 80_000, feeMinor: 8_000 });
    expect(calculateFeeAmounts({ grossMinor: 100_000, processingFeeMinor: 1_500, processingFeesReduceBase: true, adjustmentMinor: 20_000, feeBasisPoints: 1000 }))
      .toEqual({ deductibleProcessingMinor: 1_500, eligibleMinor: 78_500, feeMinor: 7_850 });
    expect(successFeeMinor(101, 1000)).toBe(10);
    expect(successFeeMinor(105, 1000)).toBe(11);
    expect(successFeeMinor(0, 1000)).toBe(0);
  });

  it("rejects unsupported money, rates and over-adjustment", () => {
    expect(() => calculateFeeAmounts({ grossMinor: 100, processingFeeMinor: 20, processingFeesReduceBase: true, adjustmentMinor: 90, feeBasisPoints: 1000 })).toThrow("cannot exceed");
    expect(() => successFeeMinor(-1, 1000)).toThrow("non-negative");
    expect(() => successFeeMinor(100, 0)).toThrow("between 1 and 5000");
    expect(() => successFeeMinor(100, 5001)).toThrow("between 1 and 5000");
  });

  it("applies inclusive attribution windows and calendar-safe dates", () => {
    expect(addCalendarDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(withinAttributionWindow("2026-11-01", "2026-11-15", 14)).toBe(true);
    expect(withinAttributionWindow("2026-11-01", "2026-11-16", 14)).toBe(false);
    expect(withinAttributionWindow("2026-11-02", "2026-11-01", 14)).toBe(false);
  });

  it("derives conclusions from controlled observations and Newcombe uncertainty", () => {
    const base = { minimumEnquiriesPerGroup: 20, baselineEnquiries: 20, comparisonEnquiries: 20, baselineSales: 2, comparisonSales: 4 };
    const uncontrolled = evaluateExperiment({ ...base, controlledDesignConfirmed: false });
    expect(uncontrolled).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data", baselineConversionRate: 0.1, comparisonConversionRate: 0.2 });
    expect(uncontrolled.diagnostics).toMatchObject({ minimumSamplesMet: true, controlledDesignConfirmed: false, confidenceInterval: null, requestedConclusionIgnored: true });
    expect(evaluateExperiment({ ...base, comparisonEnquiries: 19, comparisonSales: 4, controlledDesignConfirmed: true })).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data" });
    const small = evaluateExperiment({ ...base, controlledDesignConfirmed: true });
    expect(small).toMatchObject({ status: "completed", conclusion: "inconclusive" });
    expect(small.diagnostics.confidenceInterval?.lower).toBeLessThan(0);
    expect(small.diagnostics.confidenceInterval?.upper).toBeGreaterThan(0);
    const positive = evaluateExperiment({ ...base, baselineEnquiries: 100, comparisonEnquiries: 100, baselineSales: 5, comparisonSales: 25, controlledDesignConfirmed: true });
    expect(positive).toMatchObject({ status: "completed", conclusion: "supports_hypothesis" });
    expect(positive.diagnostics.confidenceInterval?.lower).toBeGreaterThan(0);
    expect(positive.diagnostics.confidenceInterval?.method).toBe("Newcombe hybrid score");
    const negative = evaluateExperiment({ ...base, baselineEnquiries: 100, comparisonEnquiries: 100, baselineSales: 25, comparisonSales: 5, controlledDesignConfirmed: true });
    expect(negative).toMatchObject({ status: "completed", conclusion: "does_not_support_hypothesis" });
    expect(negative.diagnostics.confidenceInterval?.upper).toBeLessThan(0);
  });

  it("explains the exact rule version and rejects causal overstatement", () => {
    const explanation = feeExplanation({ agreementVersion: 3, grossMinor: 10000, deductibleProcessingMinor: 500, adjustmentMinor: 1000, eligibleMinor: 8500, feeBasisPoints: 750, feeMinor: 638, currency: "EUR" });
    expect(explanation).toContain("Agreement v3");
    expect(explanation).toContain("rounded half up");
    expect(explanation).toContain("not proof of incrementality");
  });
});
