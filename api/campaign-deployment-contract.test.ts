import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, TenantCredential } from "@db/pg-schema";
import type { DraftAdPlan } from "@contracts/growth-catalog";
import { createPausedCampaign, verifyPausedCampaign } from "./providers/campaign-deployment";

const plan: DraftAdPlan = {
  platform: "meta_ads",
  objective: "enquiries",
  offer: "Airport transfer enquiry",
  audience: "Travellers arriving in Lisbon",
  locations: "Lisbon",
  dailyBudgetMinor: 5000,
  currency: "EUR",
  startDate: "2026-12-01",
  schedule: "Weekdays",
  responseCapacity: "Respond within one hour",
  creative: "Approved vehicle and driver creative",
  callToAction: "Request a quote",
  durationDays: 14,
  contributionPerSaleMinor: 2000,
  destinationUrl: "https://example.com/book",
  status: "draft",
  externalCampaignCreated: false,
  updatedAt: "2026-11-30T00:00:00.000Z",
};
const credential = { id: 1, workspaceId: 9, connectionId: 2, keyVersion: 1, ciphertext: "sealed" } as TenantCredential;
function connection(provider: string, externalAccountId: string): Connection {
  return { id: 2, workspaceId: 9, provider, externalAccountId } as Connection;
}
function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "developer-token";
  process.env.GOOGLE_ADS_API_VERSION = "v22";
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  delete process.env.GOOGLE_ADS_API_VERSION;
});

describe("paused campaign provider contracts", () => {
  it("creates and separately reads back a paused Meta lead campaign", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ id: "123456" }))
      .mockResolvedValueOnce(response({ id: "123456", name: "Approved campaign", status: "PAUSED", effective_status: "PAUSED" }));
    vi.stubGlobal("fetch", fetchMock);
    let calls = 0;
    const created = await createPausedCampaign({ connection: connection("meta", "act_123456789"), credential, secret: { accessToken: "token" }, plan, idempotencyKey: "one-attempt", onExternalCall: () => { calls += 1; } });
    expect(created.externalCampaignId).toBe("123456");
    expect(created.verification.liveDeliveryVerified).toBe(false);
    expect(calls).toBe(1);
    const request = fetchMock.mock.calls[0]!;
    expect(request[0]).toContain("/act_123456789/campaigns");
    const body = JSON.parse(String(request[1].body)) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "PAUSED", objective: "OUTCOME_LEADS", daily_budget: 5000 });
    const verified = await verifyPausedCampaign({ connection: connection("meta", "123456789"), credential, secret: { accessToken: "token" }, externalCampaignId: created.externalCampaignId });
    expect(verified).toMatchObject({ id: "123456", configuredStatus: "PAUSED", liveDeliveryVerified: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses Google major-unit micros and verifies the exact numeric campaign ID", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaignBudgets/77" }] }))
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaigns/88" }] }))
      .mockResolvedValueOnce(response({ results: [{ campaign: { id: "88", resourceName: "customers/1234567890/campaigns/88", status: "PAUSED" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    const input = { connection: connection("google_ads", "customers/123-456-7890"), credential, secret: { accessToken: "token" }, plan, idempotencyKey: "one-attempt" };
    const created = await createPausedCampaign(input);
    expect(created.externalCampaignId).toBe("88");
    const budgetBody = JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as { operations: Array<{ create: { amountMicros: number } }> };
    expect(budgetBody.operations[0]!.create.amountMicros).toBe(50_000_000);
    const campaignBody = JSON.parse(String(fetchMock.mock.calls[1]![1].body)) as { operations: Array<{ create: { status: string; campaignBudget: string } }> };
    expect(campaignBody.operations[0]!.create.status).toBe("PAUSED");
    expect(campaignBody.operations[0]!.create.campaignBudget).toBe("customers/1234567890/campaignBudgets/77");
    await verifyPausedCampaign({ ...input, externalCampaignId: "88" });
    const verificationBody = JSON.parse(String(fetchMock.mock.calls[2]![1].body)) as { query: string };
    expect(verificationBody.query).toContain("campaign.id = 88");
  });

  it("rejects non-numeric Google IDs before an external request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(verifyPausedCampaign({ connection: connection("google_ads", "1234567890"), credential, secret: { accessToken: "token" }, externalCampaignId: "88 OR 1=1" })).rejects.toThrow("numeric external campaign ID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discloses a partially created Google budget and never retries the failed campaign write", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaignBudgets/77" }] }))
      .mockResolvedValueOnce(response({ error: "rejected" }, 400));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createPausedCampaign({ connection: connection("google_ads", "1234567890"), credential, secret: { accessToken: "token" }, plan, idempotencyKey: "one-attempt" })).rejects.toThrow("budget customers/1234567890/campaignBudgets/77 was created");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not mark request entry when credentials are missing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    let called = false;
    await expect(createPausedCampaign({ connection: connection("meta", "123456789"), credential, secret: {}, plan, idempotencyKey: "one-attempt", onExternalCall: () => { called = true; } })).rejects.toThrow("access token");
    expect(called).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
