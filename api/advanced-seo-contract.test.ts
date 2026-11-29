import { describe, expect, it, vi } from "vitest";
import { assessContentDecay, clusterKeywords, validateStructuredData } from "@contracts/advanced-seo";
import { analyzeCrawlerLogs, analyzeHtmlPage, assertPublicHttpUrl, compareRenderedHtml } from "./seo/technical";
import { fetchPageSpeedEvidence, publishWordPressPage } from "./providers/advanced-seo";

function decayRows(input: { previousClicks?: number; recentClicks?: number; previousImpressions?: number; recentImpressions?: number; previousPosition?: number; recentPosition?: number } = {}) {
  return Array.from({ length: 56 }, (_, day) => {
    const recent = day >= 28;
    return {
      date: new Date(Date.UTC(2026, 9, 4 + day)).toISOString().slice(0, 10),
      page: "https://example.com/guide",
      impressions: recent ? input.recentImpressions ?? 100 : input.previousImpressions ?? 100,
      clicks: recent ? input.recentClicks ?? 5 : input.previousClicks ?? 10,
      position: recent ? input.recentPosition ?? 5 : input.previousPosition ?? 5,
    };
  });
}

const periods = { recentStart: "2026-11-01", recentEnd: "2026-11-28", previousStart: "2026-10-04", previousEnd: "2026-10-31" };

describe("advanced SEO deterministic contracts", () => {
  it("distinguishes snippet loss from click loss without claiming causality", () => {
    const [result] = assessContentDecay({ rows: decayRows(), ...periods });
    expect(result).toMatchObject({ state: "decay_detected", reason: "snippet_loss", clickChangePercent: -50, impressionChangePercent: 0, positionChange: 0 });
  });

  it("prioritizes demand and position diagnoses over generic click loss", () => {
    expect(assessContentDecay({ rows: decayRows({ recentImpressions: 50 }), ...periods })[0]).toMatchObject({ reason: "demand_loss" });
    expect(assessContentDecay({ rows: decayRows({ recentPosition: 9 }), ...periods })[0]).toMatchObject({ reason: "position_loss" });
    expect(assessContentDecay({ rows: decayRows({ previousClicks: 10, recentClicks: 8, previousImpressions: 50, recentImpressions: 100 }), ...periods })[0]).toMatchObject({ reason: "snippet_loss" });
  });

  it("returns insufficient data for low history and stable pages create no recommendation", () => {
    expect(assessContentDecay({ rows: decayRows({ previousImpressions: 2 }), ...periods })[0]?.state).toBe("insufficient_data");
    expect(assessContentDecay({ rows: decayRows({ recentClicks: 10 }), ...periods })[0]).toMatchObject({ state: "stable", reason: "no_material_decline" });
    expect(() => assessContentDecay({ rows: [], ...periods, previousStart: "2026-10-05", previousEnd: "2026-11-01" })).toThrow("must not overlap");
  });

  it("groups normalized keywords without inventing volume or intent", () => {
    expect(clusterKeywords(["Lagos Chauffeur", "chauffeur in Lagos", "airport transfer", "The chauffeur!!"])).toEqual([
      { cluster: "chauffeur", keywords: ["chauffeur in lagos", "lagos chauffeur", "the chauffeur"] },
      { cluster: "airport", keywords: ["airport transfer"] },
    ]);
  });

  it("validates JSON-LD syntax boundaries and common required fields with a stated limitation", () => {
    const valid = validateStructuredData([{ "@context": "https://schema.org", "@type": "Article", headline: "A factual guide" }], "https://example.com/guide");
    expect(valid).toMatchObject({ valid: true, documentTypes: ["Article"] });
    expect(valid.limitation).toContain("not the full Schema.org");
    const invalid = validateStructuredData([{ "@type": "LocalBusiness", name: "Example" }], "https://example.com");
    expect(invalid.valid).toBe(false);
    expect(invalid.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["structured_data_context", "structured_data_required_field"]));
  });

  it("extracts real page elements and generates only observed WebPage markup", () => {
    const page = analyzeHtmlPage("https://example.com", "https://example.com", 0, 200, 20, `<!doctype html><html lang="en"><head><title>Example service</title><meta name="description" content="A factual service description"><link rel="canonical" href="https://example.com/"><script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"Example service"}</script></head><body><h1>Example service</h1><a href="/guide">Guide</a><img src="hero.jpg" alt=""></body></html>`, []);
    expect(page).toMatchObject({ title: "Example service", language: "en", canonical: "https://example.com/", generatedJsonLd: { "@type": "WebPage", name: "Example service", inLanguage: "en" } });
    expect(page.links).toContain("https://example.com/guide");
    expect(page.structuredData.valid).toBe(true);
    expect(page.issues.map((issue) => issue.code)).toContain("image_alt_missing");
  });

  it("compares rendered content and identifies headings absent from raw HTML", () => {
    const comparison = compareRenderedHtml("<html><body><p>Shared core content</p></body></html>", "<html><body><h1>Rendered primary heading</h1><p>Shared core content with substantially more useful detail for visitors and search engines</p></body></html>", "https://example.com");
    expect(comparison.renderedOnlyHeadings).toEqual(["Rendered primary heading"]);
    expect(comparison.issues.map((issue) => issue.code)).toContain("rendered_headings_missing_from_raw");
    expect(comparison.rawSha256).not.toBe(comparison.renderedSha256);
  });

  it("parses crawler access logs without conflating crawler hits and citations", () => {
    const result = analyzeCrawlerLogs([
      '192.0.2.1 - - [30/Nov/2026:00:00:00 +0000] "GET /guide HTTP/1.1" 200 123 "-" "GPTBot/1.0"',
      '192.0.2.2 - - [30/Nov/2026:00:00:01 +0000] "GET /missing HTTP/1.1" 404 123 "-" "Googlebot/2.1"',
      "not a valid access log",
    ]);
    expect(result).toMatchObject({ suppliedLines: 3, parsedLines: 2, matchedRequests: 2, search: { requests: 1, byStatus: { 404: 1 } }, ai: { requests: 1, byCrawler: { GPTBot: 1 } } });
    expect(result.limitation).toContain("do not establish");
  });

  it("rejects private and local crawler targets before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(assertPublicHttpUrl("http://127.0.0.1/admin")).rejects.toThrow("disallowed network");
      await expect(assertPublicHttpUrl("http://localhost/admin")).rejects.toThrow("Local network");
      await expect(assertPublicHttpUrl("file:///etc/passwd")).rejects.toThrow("Only HTTP");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("advanced SEO provider evidence", () => {
  it("keeps missing CrUX field data unavailable in a mocked PageSpeed response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ lighthouseResult: { fetchTime: "2026-11-30T00:00:00Z", finalUrl: "https://93.184.216.34/", categories: { performance: { score: 0.75 } }, audits: { "largest-contentful-paint": { numericValue: 1800, displayValue: "1.8 s", score: 0.9 } } }, loadingExperience: { metrics: {} } }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await fetchPageSpeedEvidence("https://93.184.216.34", "mobile");
      expect(result.lab.performanceScore).toBe(0.75);
      expect(result.field).toBeNull();
      expect(result.limitation).toContain("not the field INP");
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });

  it("makes no WordPress request when server-side configuration is absent", async () => {
    const names = ["WORDPRESS_BASE_URL", "WORDPRESS_USERNAME", "WORDPRESS_APPLICATION_PASSWORD"];
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    names.forEach((name) => delete process.env[name]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(publishWordPressPage({ siteUrl: "https://example.com", title: "Approved", html: "Reviewed content" })).rejects.toThrow("WordPress is not configured");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      for (const name of names) if (previous[name] !== undefined) process.env[name] = previous[name];
    }
  });
});
