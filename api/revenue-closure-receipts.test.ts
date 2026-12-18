import { describe, expect, it } from "vitest";
import { acceptsReceipt } from "./revenue-closure";

describe("which Stripe receipts count as revenue", () => {
  it("live receipts always count", () => {
    expect(acceptsReceipt({ livemode: true }, {} as NodeJS.ProcessEnv)).toBe(true);
  });
  it("Integration Hub receipts count only when the dev switch is on", () => {
    expect(acceptsReceipt({ livemode: false, simulated: true }, {} as NodeJS.ProcessEnv)).toBe(false);
    expect(acceptsReceipt({ livemode: false, simulated: true }, { MARKETING_ACCEPT_SIMULATED_RECEIPTS: "true" } as NodeJS.ProcessEnv)).toBe(true);
  });
  it("Stripe test mode never counts", () => {
    expect(acceptsReceipt({ livemode: false }, { MARKETING_ACCEPT_SIMULATED_RECEIPTS: "true" } as NodeJS.ProcessEnv)).toBe(false);
  });
});
