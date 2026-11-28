import { describe, expect, it } from "vitest";
import {
  addUtcDays,
  attributeRevenue,
  inclusiveDays,
  percentChange,
  previousPeriod,
  summarize,
  validateDateRange,
} from "../contracts/analytics";

const fact = {
  date: "2026-11-01",
  spend: 200,
  revenue: 650,
  ltvRevenue: 900,
  impressions: 10_000,
  clicks: 500,
  conversions: 25,
  newCustomers: 18,
  operatingCost: 50,
};

describe("measurement contract", () => {
  it("computes media and all-in returns from separate fact categories", () => {
    const result = summarize([fact]);
    expect(result.roas).toBe(3.25);
    expect(result.ltvRoas).toBe(4.5);
    expect(result.roi).toBe(2.25);
    expect(result.contribution).toBe(450);
    expect(result.netContribution).toBe(400);
    expect(result.trueRoi).toBe(1.6);
    expect(result.cpa).toBe(8);
    expect(result.ctr).toBe(0.05);
    expect(result.cvr).toBe(0.05);
  });

  it("never turns a zero denominator into a measured ratio", () => {
    const result = summarize([{ ...fact, spend: 0, impressions: 0, clicks: 0, conversions: 0, operatingCost: 0 }]);
    expect(result.roas).toBeNull();
    expect(result.roi).toBeNull();
    expect(result.trueRoi).toBeNull();
    expect(result.cpa).toBeNull();
    expect(result.ctr).toBeNull();
    expect(result.cvr).toBeNull();
  });

  it("aggregates operating cost instead of hiding it in media spend", () => {
    const result = summarize([fact, { ...fact, spend: 100, revenue: 100, operatingCost: 25 }]);
    expect(result.spend).toBe(300);
    expect(result.operatingCost).toBe(75);
    expect(result.netContribution).toBe(375);
  });
});

describe("UTC period boundaries", () => {
  it("uses an immediately preceding inclusive comparison period", () => {
    expect(previousPeriod("2026-11-01", "2026-11-30")).toEqual({ start: "2026-10-02", end: "2026-10-31" });
    expect(inclusiveDays("2024-02-28", "2024-03-01")).toBe(3);
    expect(addUtcDays("2024-02-28", 1)).toBe("2024-02-29");
  });

  it("rejects rollover dates, reversed ranges and excessive ranges", () => {
    expect(() => validateDateRange("2026-02-29", "2026-03-01")).toThrow("Invalid calendar date");
    expect(() => validateDateRange("2026-11-02", "2026-11-01")).toThrow("start date");
    expect(() => validateDateRange("2025-01-01", "2026-12-31")).toThrow("366");
  });

  it("handles signed previous-period changes without dividing by zero", () => {
    expect(percentChange(110, 100)).toBe(0.1);
    expect(percentChange(90, 100)).toBe(-0.1);
    expect(percentChange(100, 0)).toBeNull();
  });
});

describe("warehouse attribution", () => {
  const points = [
    { campaignId: 2, occurredAt: "2026-11-02T10:00:00Z" },
    { campaignId: 1, occurredAt: "2026-11-01T10:00:00Z" },
    { campaignId: 3, occurredAt: "2026-11-03T10:00:00Z" },
  ];

  it("attributes first and last click by timestamp, not input order", () => {
    expect(attributeRevenue(points, 300, "first_click")).toEqual([{ campaignId: 1, revenue: 300, weight: 1 }]);
    expect(attributeRevenue(points, 300, "last_click")).toEqual([{ campaignId: 3, revenue: 300, weight: 1 }]);
  });

  it("conserves revenue under linear attribution", () => {
    const attributed = attributeRevenue(points, 300, "linear");
    expect(attributed.reduce((sum, row) => sum + row.revenue, 0)).toBeCloseTo(300);
    expect(attributed.every((row) => row.weight === 1 / 3)).toBe(true);
    expect(attributeRevenue([], 300, "linear")).toEqual([]);
  });
});
