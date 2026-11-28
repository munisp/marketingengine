import { afterEach, describe, expect, it, vi } from "vitest";
import { aggregateSeoMetrics, safeRatio, seoOpportunityScore, weightedPosition } from "@contracts/seo";
import { fetchSearchConsoleMetrics, inspectSearchConsoleUrl } from "./providers/search-console";
import { enrichApolloPerson, sendResendEmail } from "./providers/growth";
import { ProviderConfigurationError } from "./providers/http";

const environment = { ...process.env };

afterEach(() => {
  process.env = { ...environment };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SEO measurement contracts", () => {
  it("weights position by impressions and keeps zero denominators unavailable", () => {
    const aggregate = aggregateSeoMetrics([
      { impressions: 100, clicks: 5, position: "4", conversions: "2", revenue: "100" },
      { impressions: 300, clicks: 3, position: 12, conversions: 1, revenue: 50 },
    ]);
    expect(weightedPosition(aggregate)).toBe(10);
    expect(aggregate.clicks).toBe(8);
    expect(aggregate.revenue).toBe(150);
    expect(safeRatio(10, 0)).toBeNull();
    expect(weightedPosition({ impressions: 0, positionWeight: 0 })).toBeNull();
  });

  it("scores striking-distance demand without presenting a forecast", () => {
    const opportunity = seoOpportunityScore({ impressions: 10_000, clicks: 10, averagePosition: 9 });
    const topResult = seoOpportunityScore({ impressions: 10_000, clicks: 10, averagePosition: 1 });
    expect(opportunity).toBeGreaterThan(topResult);
    expect(opportunity).toBeLessThanOrEqual(100);
    expect(seoOpportunityScore({ impressions: 0, clicks: 0, averagePosition: null })).toBe(0);
  });
});

describe("credential-configured growth providers", () => {
  it("does not call Search Console when its server credential is absent", async () => {
    delete process.env.SEARCH_CONSOLE_ACCESS_TOKEN;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchSearchConsoleMetrics({ siteUrl: "https://example.com/", start: "2026-11-01", end: "2026-11-01" })).rejects.toBeInstanceOf(ProviderConfigurationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests finalized dimensional Search Console facts and URL Inspection separately", async () => {
    process.env.SEARCH_CONSOLE_ACCESS_TOKEN = "test-only-token";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ rows: [{ keys: ["2026-11-01", "marketing analytics", "https://example.com/guide", "usa", "DESKTOP"], clicks: 4, impressions: 100, position: 8.2 }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ inspectionResult: { indexStatusResult: { verdict: "PASS" } } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchSearchConsoleMetrics({ siteUrl: "https://example.com/", start: "2026-11-01", end: "2026-11-01" });
    expect(result.rows[0]).toMatchObject({ query: "marketing analytics", country: "usa", clicks: 4, impressions: 100 });
    const analyticsBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(analyticsBody).toMatchObject({ dataState: "final", rowLimit: 25_000, dimensions: ["date", "query", "page", "country", "device"] });
    await inspectSearchConsoleUrl({ siteUrl: "https://example.com/", inspectionUrl: "https://example.com/guide" });
    const inspectionBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(inspectionBody).toMatchObject({ inspectionUrl: "https://example.com/guide", siteUrl: "https://example.com/" });
  });

  it("keeps Apollo personal contact revelation disabled", async () => {
    process.env.APOLLO_API_KEY = "test-only-apollo";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ person: { id: "person-1", email: "business@example.com" } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await enrichApolloPerson({ fullName: "Ada Lovelace", profileUrl: "https://www.linkedin.com/in/example", company: "Example" });
    expect(result.externalRunId).toBe("person-1");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("reveal_personal_emails=false");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("reveal_phone_number=false");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({ reveal_personal_emails: false, reveal_phone_number: false });
  });

  it("sends one deliberate Resend request with the supplied idempotency key", async () => {
    process.env.RESEND_API_KEY = "test-only-resend";
    process.env.RESEND_FROM_EMAIL = "Marketing <outbound@example.com>";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "message-1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(sendResendEmail({ to: "business@example.com", subject: "Hello", text: "A permissioned business message", idempotencyKey: "outbound-1" })).resolves.toEqual({ externalMessageId: "message-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ "Idempotency-Key": "outbound-1" });
  });
});
