import { describe, expect, it } from "vitest";
import { scoresOutOf100 } from "./lib/review-scores";

describe("scoresOutOf100", () => {
  it("converts a 1-5 answer", () => {
    expect(scoresOutOf100({ clarity: 4, evidence: 5, brandFit: 3 })).toEqual({ clarity: 80, evidence: 100, brandFit: 60 });
  });
  it("converts a 1-10 answer", () => {
    expect(scoresOutOf100({ clarity: 8, evidence: 6.5 })).toEqual({ clarity: 80, evidence: 65 });
  });
  it("keeps scores already out of 100", () => {
    expect(scoresOutOf100({ clarity: 82, evidence: 4 })).toEqual({ clarity: 82, evidence: 4 });
  });
  it("keeps all-zero scores at zero and clamps", () => {
    expect(scoresOutOf100({ a: 0, b: 0 })).toEqual({ a: 0, b: 0 });
    expect(scoresOutOf100({ a: 120, b: 50 })).toEqual({ a: 100, b: 50 });
  });
});
