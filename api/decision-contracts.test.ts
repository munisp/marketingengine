import { describe, expect, it } from "vitest";
import { deterministicQuote } from "@contracts/decisions";

describe("deterministic local-service quotes", () => {
  it("uses code-owned minimum hours, zones, urgency and half-hour rounding", () => {
    expect(deterministicQuote("plumbing", "central", 1, false)).toMatchObject({ amount: 145, billableHours: 1 });
    expect(deterministicQuote("cleaning", "central", 1, false)).toMatchObject({ amount: 109, billableHours: 2 });
    expect(deterministicQuote("electrical", "suburban", 1.1, true)).toMatchObject({ amount: 319.55, billableHours: 1.5 });
    expect(deterministicQuote("moving", "remote", 20, false)).toMatchObject({ amount: 1200, billableHours: 12 });
  });
});
