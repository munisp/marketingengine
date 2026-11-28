import { describe, expect, it } from "vitest";
import { summarize } from "@contracts/analytics";
import { addWorkspaceCosts, combine } from "./analytics";

const campaignFact = {
  date: "2026-11-10",
  campaignId: 7,
  ownerId: 42,
  channel: "search",
  spend: 100,
  revenue: 300,
  ltvRevenue: 360,
  impressions: 1_000,
  clicks: 100,
  conversions: 10,
  newCustomers: 4,
  operatingCost: 20,
};

describe("workspace-level operating costs", () => {
  it("changes workspace net contribution and all-in ROI", () => {
    const current = combine([campaignFact], "2026-11-01", "2026-11-30");
    addWorkspaceCosts(current.byDate, [
      { date: "2026-11-10", amount: "30.00" },
    ], "2026-11-01", "2026-11-30");

    const totals = summarize([...current.byDate.values()]);
    expect(totals.operatingCost).toBe(50);
    expect(totals.netContribution).toBe(150);
    expect(totals.trueRoi).toBe(1);
  });

  it("does not allocate shared costs to a campaign, owner, or channel", () => {
    const current = combine([campaignFact], "2026-11-01", "2026-11-30");
    addWorkspaceCosts(current.byDate, [
      { date: "2026-11-10", amount: "30.00" },
    ], "2026-11-01", "2026-11-30");

    expect(summarize([...current.byCampaign.values()]).operatingCost).toBe(20);
    expect(summarize([...current.byOwner.values()]).operatingCost).toBe(20);
    expect(summarize([...current.byChannel.values()]).operatingCost).toBe(20);
    expect(summarize([...current.byCampaign.values()]).netContribution).toBe(180);
  });

  it("applies shared costs to the matching current and previous periods only", () => {
    const current = combine([], "2026-11-08", "2026-11-14");
    const previous = combine([], "2026-11-01", "2026-11-07");
    const rows = [
      { date: "2026-11-03", amount: "10.00" },
      { date: "2026-11-10", amount: "30.00" },
      { date: "2026-10-31", amount: "999.00" },
    ];

    addWorkspaceCosts(current.byDate, rows, "2026-11-08", "2026-11-14");
    addWorkspaceCosts(previous.byDate, rows, "2026-11-01", "2026-11-07");

    expect(summarize([...current.byDate.values()]).operatingCost).toBe(30);
    expect(summarize([...previous.byDate.values()]).operatingCost).toBe(10);
    expect([...current.byDate.keys()]).toEqual(["2026-11-10"]);
    expect([...previous.byDate.keys()]).toEqual(["2026-11-03"]);
  });
});
