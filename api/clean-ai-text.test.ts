import { describe, expect, it } from "vitest";
import { cleanAiString, cleanAiText } from "./lib/clean-ai-text";

describe("cleaning AI text", () => {
  it("turns LaTeX arrows into real arrows", () => {
    expect(cleanAiString("Pending $\\rightarrow$ Confirmed $\\rightarrow$ Paid")).toBe("Pending → Confirmed → Paid");
    expect(cleanAiString("1. Customer orders in chat $\\rightarrow$ 2. Payment link sent")).toBe("1. Customer orders in chat → 2. Payment link sent");
    expect(cleanAiString("orders \\rightarrow payments")).toBe("orders → payments");
  });
  it("repairs arrows that JSON decoding turned into control characters", () => {
    expect(cleanAiString("orders in chat $\rightarrow$ payment".replace("\\r", "\r"))).toBe("orders in chat → payment");
    expect(cleanAiString("3 $\times$ 2".replace("\\t", "\t"))).toBe("3 × 2");
    expect(cleanAiString("line one\nline two\tindented")).toBe("line one\nline two\tindented");
  });
  it("keeps money and ordinary dollar signs", () => {
    expect(cleanAiString("Costs $5 a month, or $50 a year")).toBe("Costs $5 a month, or $50 a year");
  });
  it("cleans every string in a nested AI result", () => {
    const out = cleanAiText({ concepts: [{ visual: "A $\\to$ B", score: 90 }], tags: ["x $\\times$ 2"] });
    expect(out).toEqual({ concepts: [{ visual: "A → B", score: 90 }], tags: ["x × 2"] });
  });
});
