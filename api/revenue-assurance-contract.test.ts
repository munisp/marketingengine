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

  it("returns insufficient data without a controlled design or enough observations", () => {
    const base = { minimumEnquiriesPerGroup: 20, baselineEnquiries: 20, comparisonEnquiries: 20, baselineSales: 2, comparisonSales: 4, proposedConclusion: "supports_hypothesis" as const };
    expect(evaluateExperiment({ ...base, controlledDesignConfirmed: false })).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data", baselineConversionRate: 0.1, comparisonConversionRate: 0.2 });
    expect(evaluateExperiment({ ...base, comparisonEnquiries: 19, comparisonSales: 4, controlledDesignConfirmed: true })).toMatchObject({ status: "insufficient_data", conclusion: "insufficient_data" });
    expect(evaluateExperiment({ ...base, controlledDesignConfirmed: true })).toMatchObject({ status: "completed", conclusion: "supports_hypothesis" });
  });

  it("explains the exact rule version and rejects causal overstatement", () => {
    const explanation = feeExplanation({ agreementVersion: 3, grossMinor: 10000, deductibleProcessingMinor: 500, adjustmentMinor: 1000, eligibleMinor: 8500, feeBasisPoints: 750, feeMinor: 638, currency: "EUR" });
    expect(explanation).toContain("Agreement v3");
    expect(explanation).toContain("rounded half up");
    expect(explanation).toContain("not proof of incrementality");
  });
});
