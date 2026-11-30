import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, TenantCredential } from "@db/pg-schema";
import type { DraftAdPlan } from "@contracts/growth-catalog";
import {
  assertSupportedCreativePlan,
  createApprovedCreativeDeployment,
  CreativeDeploymentError,
  verifyApprovedCreativeDeployment,
  type ApprovedCreativeSnapshot,
} from "./providers/creative-deployment";

const plan: DraftAdPlan = {
  platform: "google_ads",
  objective: "website_visits",
  offer: "Book an airport transfer",
  audience: "Travellers arriving in Lisbon",
  locations: "Lisbon",
  dailyBudgetMinor: 5000,
  currency: "EUR",
  startDate: "2026-12-01",
  schedule: "Weekdays",
  responseCapacity: "Replies within one hour",
  creative: "Approved landing copy",
  callToAction: "Request your quote",
  durationDays: 14,
  contributionPerSaleMinor: 2000,
  destinationUrl: "https://example.com/book",
  status: "draft",
  externalCampaignCreated: false,
  updatedAt: "2026-11-30T00:00:00.000Z",
};
const credential = { id: 1, workspaceId: 9, connectionId: 2, keyVersion: 1, ciphertext: "sealed" } as TenantCredential;
const googleCreative: ApprovedCreativeSnapshot = {
  id: 7,
  ownerId: 70,
  reviewedBy: 71,
  reviewedAt: "2026-11-30T00:00:00.000Z",
  title: "Lisbon airport transfers",
  format: "landing_page",
  prompt: "Pre-book a private transfer with a professional local driver.",
  concept: { origin: "human_brief" },
  storageKey: null,
  status: "approved",
  rightsStatus: "cleared",
  source: null,
};
const metaCreative: ApprovedCreativeSnapshot = {
  ...googleCreative,
  title: "Arrive comfortably",
  format: "static",
  prompt: "Pre-book your private Lisbon airport transfer with a professional driver.",
  storageKey: "workspaces/9/creative.webp",
  source: { contentType: "image/webp", sizeBytes: 12000 },
};

function connection(provider: string, externalAccountId: string): Connection {
  return { id: 2, workspaceId: 9, provider, externalAccountId } as Connection;
}
function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function input(provider: "meta" | "google_ads") {
  return {
    connection: connection(provider, provider === "meta" ? "act_123456789" : "customers/123-456-7890"),
    credential,
    secret: { accessToken: "token" },
    plan: { ...plan, platform: provider === "meta" ? "meta_ads" as const : "google_ads" as const },
    creative: provider === "meta" ? metaCreative : googleCreative,
    countryCode: "PT",
    pageId: provider === "meta" ? "998877" : undefined,
    imageSourceUrl: provider === "meta" ? "https://objects.example.test/temporary-image" : undefined,
    idempotencyKey: "one-reviewed-attempt",
  };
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

describe("approved creative provider deployment contracts", () => {
  it("creates and separately verifies the complete paused Meta image/campaign/ad set/creative/ad chain", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ images: { first: { hash: "a".repeat(40) } } }))
      .mockResolvedValueOnce(response({ id: "11" }))
      .mockResolvedValueOnce(response({ id: "22" }))
      .mockResolvedValueOnce(response({ id: "33" }))
      .mockResolvedValueOnce(response({ id: "44" }))
      .mockResolvedValueOnce(response({
        id: "44",
        status: "PAUSED",
        effective_status: "PAUSED",
        campaign: { id: "11", name: "Campaign", status: "PAUSED", effective_status: "PAUSED" },
        adset: { id: "22", name: "Ad set", status: "PAUSED", targeting: { geo_locations: { countries: ["PT"] } } },
        creative: { id: "33", image_hash: "a".repeat(40) },
      }));
    vi.stubGlobal("fetch", fetchMock);
    let externalCalls = 0;
    const created = await createApprovedCreativeDeployment({
      ...input("meta"),
      onExternalCall: () => { externalCalls += 1; },
    });
    expect(created.providerResources).toMatchObject({
      chainComplete: true,
      imageHash: "a".repeat(40),
      externalCampaignId: "11",
      externalAdSetId: "22",
      externalCreativeId: "33",
      externalAdId: "44",
      targetingApplied: "country",
    });
    expect(created.verification.liveDeliveryVerified).toBe(false);
    expect(externalCalls).toBe(5);
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([
      expect.stringContaining("/adimages"),
      expect.stringContaining("/campaigns"),
      expect.stringContaining("/adsets"),
      expect.stringContaining("/adcreatives"),
      expect.stringContaining("/ads"),
    ]);
    const adSetBody = JSON.parse(String(fetchMock.mock.calls[2]![1].body)) as Record<string, unknown>;
    expect(adSetBody).toMatchObject({ campaign_id: "11", status: "PAUSED", targeting: { geo_locations: { countries: ["PT"] } } });
    const creativeBody = JSON.parse(String(fetchMock.mock.calls[3]![1].body)) as { object_story_spec: { page_id: string; link_data: { image_hash: string } } };
    expect(creativeBody.object_story_spec.page_id).toBe("998877");
    expect(creativeBody.object_story_spec.link_data.image_hash).toBe("a".repeat(40));

    const verified = await verifyApprovedCreativeDeployment({
      connection: input("meta").connection,
      credential,
      secret: { accessToken: "token" },
      resources: created.providerResources,
    });
    expect(verified).toMatchObject({ externalAdId: "44", imageHashMatches: true, liveDeliveryVerified: false });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("retains Meta partial evidence and never repeats a failed ad set write", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ images: { first: { hash: "b".repeat(40) } } }))
      .mockResolvedValueOnce(response({ id: "11" }))
      .mockResolvedValueOnce(response({ error: "rejected" }, 400));
    vi.stubGlobal("fetch", fetchMock);
    let externalCalls = 0;
    const failure = await createApprovedCreativeDeployment({
      ...input("meta"),
      onExternalCall: () => { externalCalls += 1; },
    }).catch(error => error);
    expect(failure).toBeInstanceOf(CreativeDeploymentError);
    expect(failure.resources).toMatchObject({ chainComplete: false, imageHash: "b".repeat(40), externalCampaignId: "11" });
    expect(failure.resources.externalAdSetId).toBeUndefined();
    expect(externalCalls).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("blocks unsupported formats and missing Page identity before request entry", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(() => assertSupportedCreativePlan("google_ads", plan, metaCreative)).toThrow("paused Search text ads");
    await expect(createApprovedCreativeDeployment({
      ...input("meta"),
      pageId: undefined,
      onExternalCall: () => { throw new Error("request boundary must not be crossed"); },
    })).rejects.toThrow("numeric Facebook Page ID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates and separately verifies a paused Google Search responsive ad chain", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaignBudgets/77" }] }))
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaigns/88" }] }))
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/adGroups/99" }] }))
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/adGroupAds/99~55" }] }))
      .mockResolvedValueOnce(response({ results: [{
        campaign: { id: "88", name: "Campaign", status: "PAUSED", resourceName: "customers/1234567890/campaigns/88" },
        adGroup: { id: "99", name: "Ad group", status: "PAUSED", resourceName: "customers/1234567890/adGroups/99" },
        adGroupAd: { status: "PAUSED", resourceName: "customers/1234567890/adGroupAds/99~55", ad: { id: "55", finalUrls: ["https://example.com/book"] } },
      }] }));
    vi.stubGlobal("fetch", fetchMock);
    let externalCalls = 0;
    const created = await createApprovedCreativeDeployment({
      ...input("google_ads"),
      onExternalCall: () => { externalCalls += 1; },
    });
    expect(created.providerResources).toMatchObject({
      chainComplete: true,
      externalCampaignId: "88",
      externalAdGroupId: "99",
      externalAdId: "55",
      adGroupAdResourceName: "customers/1234567890/adGroupAds/99~55",
    });
    expect(created.verification).toMatchObject({ liveDeliveryVerified: false, keywordsCreated: false, bidsCreated: false });
    expect(externalCalls).toBe(4);
    const adBody = JSON.parse(String(fetchMock.mock.calls[3]![1].body)) as {
      operations: Array<{ create: { status: string; ad: { responsiveSearchAd: { headlines: unknown[]; descriptions: unknown[] } } } }>;
    };
    expect(adBody.operations[0]!.create.status).toBe("PAUSED");
    expect(adBody.operations[0]!.create.ad.responsiveSearchAd.headlines).toHaveLength(3);
    expect(adBody.operations[0]!.create.ad.responsiveSearchAd.descriptions).toHaveLength(2);

    const verified = await verifyApprovedCreativeDeployment({
      connection: input("google_ads").connection,
      credential,
      secret: { accessToken: "token" },
      resources: created.providerResources,
    });
    expect(verified).toMatchObject({ externalAdId: "55", liveDeliveryVerified: false });
    const query = JSON.parse(String(fetchMock.mock.calls[4]![1].body)) as { query: string };
    expect(query.query).toContain("campaign.id = 88");
    expect(query.query).toContain("ad_group.id = 99");
    expect(query.query).toContain("ad_group_ad.ad.id = 55");
  });

  it("preserves Google budget/campaign evidence when ad group creation fails", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaignBudgets/77" }] }))
      .mockResolvedValueOnce(response({ results: [{ resourceName: "customers/1234567890/campaigns/88" }] }))
      .mockResolvedValueOnce(response({ error: "rejected" }, 400));
    vi.stubGlobal("fetch", fetchMock);
    const failure = await createApprovedCreativeDeployment({
      ...input("google_ads"),
      onExternalCall: () => undefined,
    }).catch(error => error);
    expect(failure).toBeInstanceOf(CreativeDeploymentError);
    expect(failure.resources).toMatchObject({
      chainComplete: false,
      budgetResourceName: "customers/1234567890/campaignBudgets/77",
      externalCampaignId: "88",
    });
    expect(failure.resources.externalAdId).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("rejects read-back identity or paused-state mismatches without converting them to verification", async () => {
    const createdResources = {
      chainComplete: true,
      countryCode: "PT",
      externalCampaignId: "88",
      campaignResourceName: "customers/1234567890/campaigns/88",
      externalAdGroupId: "99",
      adGroupResourceName: "customers/1234567890/adGroups/99",
      externalAdId: "55",
      adGroupAdResourceName: "customers/1234567890/adGroupAds/99~55",
    };
    const fetchMock = vi.fn().mockResolvedValue(response({ results: [{
      campaign: { id: "88", status: "ENABLED", resourceName: "customers/1234567890/campaigns/88" },
      adGroup: { id: "99", status: "PAUSED", resourceName: "customers/1234567890/adGroups/99" },
      adGroupAd: { status: "PAUSED", resourceName: "customers/1234567890/adGroupAds/99~55", ad: { id: "55" } },
    }] }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(verifyApprovedCreativeDeployment({
      connection: input("google_ads").connection,
      credential,
      secret: { accessToken: "token" },
      resources: createdResources,
    })).rejects.toThrow("did not match");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
