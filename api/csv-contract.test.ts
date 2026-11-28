import { describe, expect, it } from "vitest";
import { parseCsv, parsePerformanceCsv } from "../contracts/csv";

describe("validated performance CSV", () => {
  it("parses quoted cells, escaped quotes and CRLF", () => {
    expect(parseCsv('date,note\r\n2026-11-01,"growth, ""warehouse"""\r\n')).toEqual([
      ["date", "note"],
      ["2026-11-01", 'growth, "warehouse"'],
    ]);
  });

  it("defaults LTV to same-day revenue and accepts optional LTV", () => {
    const header = "date,spend,impressions,clicks,conversions,revenue";
    expect(parsePerformanceCsv(`${header}\n2026-11-01,10,100,5,1,40`)[0]?.ltvRevenue).toBe(40);
    expect(parsePerformanceCsv(`${header},ltvRevenue\n2026-11-01,10,100,5,1,40,60`)[0]?.ltvRevenue).toBe(60);
  });

  it.each([
    ["missing column", "date,spend\n2026-11-01,10", "Missing required column"],
    ["rollover date", "date,spend,impressions,clicks,conversions,revenue\n2026-02-29,10,100,5,1,40", "valid YYYY-MM-DD"],
    ["fractional impressions", "date,spend,impressions,clicks,conversions,revenue\n2026-11-01,10,100.5,5,1,40", "integer"],
    ["negative spend", "date,spend,impressions,clicks,conversions,revenue\n2026-11-01,-10,100,5,1,40", "non-negative"],
  ])("rejects %s", (_name, csv, message) => {
    expect(() => parsePerformanceCsv(csv)).toThrow(message);
  });

  it("rejects unterminated quotes", () => {
    expect(() => parseCsv('date,spend\n2026-11-01,"10')).toThrow("unterminated");
  });
});
