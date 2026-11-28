import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGoogleSearchTerms, fetchMetaInsights, mutateGoogleCampaign, mutateMetaCampaign } from "./providers/ads";

const environment = { ...process.env };
afterEach(() => { process.env = { ...environment }; vi.unstubAllGlobals(); });

function configureMeta() {
  process.env.META_ACCESS_TOKEN = "test-only-meta-token";
  process.env.META_API_VERSION = "v23.0";
}

function configureGoogle() {
  process.env.GOOGLE_ADS_ACCESS_TOKEN = "test-only-google-token";
  process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "test-only-developer-token";
  process.env.GOOGLE_ADS_API_VERSION = "v20";
}

describe("advertising provider contracts", () => {
  it("reads finalized daily Meta insights with one credentialed request", async () => {
    configureMeta();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ campaign_id: "42", spend: "12.50" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchMetaInsights({ accountId: "act_123", campaignId: "42", start: "2026-11-01", end: "2026-11-02" });
    expect(result.data).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/v23.0/42/insights?");
    expect(String(url)).toContain("time_increment=1");
    expect(String(url)).not.toContain("test-only-meta-token");
    expect(init.headers.authorization).toBe("Bearer test-only-meta-token");
  });

  it("uses the Google Ads search stream contract with tenant-selected campaign filters", async () => {
    configureGoogle();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [], requestId: "request-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchGoogleSearchTerms({ customerId: "123-456-7890", campaignId: "42", start: "2026-11-01", end: "2026-11-02" })).resolves.toMatchObject({ requestId: "request-1" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain("/v20/customers/1234567890/googleAds:search");
    expect(init.headers["developer-token"]).toBe("test-only-developer-token");
    const body = JSON.parse(String(init.body));
    expect(body.query).toContain("FROM search_term_view");
    expect(body.query).toContain("campaign.id = 42");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks Meta writes without explicit enablement and makes no request", async () => {
    configureMeta();
    delete process.env.META_WRITE_ENABLED;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(mutateMetaCampaign({ actionType: "campaign_pause", externalCampaignId: "42" })).rejects.toThrow("META_WRITE_ENABLED=true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("converts an approved Meta budget to minor units without retrying", async () => {
    configureMeta();
    process.env.META_WRITE_ENABLED = "true";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(mutateMetaCampaign({ actionType: "budget_change", externalCampaignId: "42", dailyBudget: 125.55 })).resolves.toEqual({ success: true });
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({ daily_budget: 12555 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("looks up the Google campaign budget before one explicit budget mutation", async () => {
    configureGoogle();
    process.env.GOOGLE_ADS_WRITE_ENABLED = "true";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ campaign: { campaignBudget: "customers/1234567890/campaignBudgets/99" } }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ resourceName: "customers/1234567890/campaignBudgets/99" }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await mutateGoogleCampaign({ customerId: "1234567890", actionType: "budget_change", externalCampaignId: "42", dailyBudget: 80.25 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(String(url)).toContain("/campaignBudgets:mutate");
    expect(JSON.parse(String(init.body))).toMatchObject({
      validateOnly: false,
      partialFailure: false,
      operations: [{ update: { amountMicros: "80250000" }, updateMask: "amount_micros" }],
    });
  });

  it("does not repeat a rejected side-effecting request", async () => {
    configureMeta();
    process.env.META_WRITE_ENABLED = "true";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { message: "denied" } }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(mutateMetaCampaign({ actionType: "campaign_resume", externalCampaignId: "42" })).rejects.toThrow("HTTP 403");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
