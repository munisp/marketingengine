import { providerEnv, requestProviderJson } from "./http";
import { assertPublicHttpUrl } from "../seo/technical";

export async function fetchPageSpeedEvidence(url: string, strategy: "mobile" | "desktop") {
  await assertPublicHttpUrl(url);
  const key = process.env.PAGESPEED_API_KEY?.trim();
  const endpoint = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  endpoint.searchParams.set("url", url);
  endpoint.searchParams.set("strategy", strategy);
  endpoint.searchParams.set("category", "performance");
  if (key) endpoint.searchParams.set("key", key);
  const result = await requestProviderJson<Record<string, unknown>>({ provider: "PageSpeed Insights", url: endpoint.toString(), timeoutMs: 90_000, maxBytes: 12_000_000 });
  const lighthouse = result.lighthouseResult as Record<string, unknown> | undefined;
  const audits = lighthouse?.audits as Record<string, Record<string, unknown>> | undefined;
  const categories = lighthouse?.categories as Record<string, { score?: number }> | undefined;
  const metric = (name: string) => {
    const audit = audits?.[name];
    return { value: typeof audit?.numericValue === "number" ? audit.numericValue : null, display: typeof audit?.displayValue === "string" ? audit.displayValue : null, score: typeof audit?.score === "number" ? audit.score : null };
  };
  const field = (result.loadingExperience ?? {}) as { overall_category?: string; metrics?: Record<string, { percentile?: number; category?: string }> };
  const fieldMetrics = Object.fromEntries(Object.entries(field.metrics ?? {}).map(([name, value]) => [name, { p75: value.percentile ?? null, category: value.category ?? null }]));
  return {
    lab: {
      strategy,
      performanceScore: typeof categories?.performance?.score === "number" ? categories.performance.score : null,
      largestContentfulPaint: metric("largest-contentful-paint"),
      cumulativeLayoutShift: metric("cumulative-layout-shift"),
      totalBlockingTime: metric("total-blocking-time"),
      speedIndex: metric("speed-index"),
      fetchTime: typeof lighthouse?.fetchTime === "string" ? lighthouse.fetchTime : null,
      finalUrl: typeof lighthouse?.finalUrl === "string" ? lighthouse.finalUrl : url,
    },
    field: field.metrics && Object.keys(field.metrics).length ? { overallCategory: field.overall_category ?? null, metrics: fieldMetrics, note: "CrUX field observations returned with this PageSpeed response; inspect origin/page coverage and collection period in the source response." } : null,
    limitation: "Lighthouse Total Blocking Time is a lab diagnostic, not the field INP metric. Missing CrUX data remains unavailable and is not replaced with lab data.",
  };
}

export async function fetchRenderedHtml(url: string) {
  await assertPublicHttpUrl(url);
  const config = providerEnv("Configured HTML renderer", ["SEO_RENDERER_URL"]);
  const token = process.env.SEO_RENDERER_TOKEN?.trim();
  return requestProviderJson<{ html: string; finalUrl?: string }>({
    provider: "Configured HTML renderer",
    url: config.SEO_RENDERER_URL,
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
    body: { url, waitMs: 1500 },
    timeoutMs: 45_000,
    maxBytes: 4_000_000,
  });
}

export async function fetchSerpSnapshot(input: { query: string; location: string; countryCode: string; device: "desktop" | "mobile" }) {
  const key = providerEnv("SerpAPI", ["SERPAPI_API_KEY"]).SERPAPI_API_KEY;
  const endpoint = new URL("https://serpapi.com/search.json");
  endpoint.searchParams.set("engine", "google");
  endpoint.searchParams.set("q", input.query);
  endpoint.searchParams.set("location", input.location);
  endpoint.searchParams.set("gl", input.countryCode.toLowerCase());
  endpoint.searchParams.set("hl", "en");
  endpoint.searchParams.set("device", input.device);
  endpoint.searchParams.set("api_key", key);
  const response = await requestProviderJson<Record<string, unknown>>({ provider: "SerpAPI", url: endpoint.toString(), timeoutMs: 45_000 });
  const organic = Array.isArray(response.organic_results) ? response.organic_results : [];
  const related = Array.isArray(response.related_searches) ? response.related_searches : [];
  return {
    query: input.query,
    location: input.location,
    countryCode: input.countryCode,
    device: input.device,
    organicResults: organic.slice(0, 20).map((item: Record<string, unknown>) => ({ position: typeof item.position === "number" ? item.position : null, title: typeof item.title === "string" ? item.title : "", link: typeof item.link === "string" ? item.link : "", displayedLink: typeof item.displayed_link === "string" ? item.displayed_link : "" })),
    relatedSearches: related.slice(0, 30).map((item: Record<string, unknown>) => typeof item.query === "string" ? item.query : "").filter(Boolean),
    searchMetadata: response.search_metadata ?? null,
    limitation: "A location/device-specific observed snapshot, not a universal rank, keyword-volume estimate or guarantee of future visibility.",
  };
}

export async function fetchLocalMapSnapshot(input: { query: string; latitude: number; longitude: number; zoom?: number }) {
  const key = providerEnv("SerpAPI", ["SERPAPI_API_KEY"]).SERPAPI_API_KEY;
  const endpoint = new URL("https://serpapi.com/search.json");
  endpoint.searchParams.set("engine", "google_maps");
  endpoint.searchParams.set("q", input.query);
  endpoint.searchParams.set("ll", `@${input.latitude},${input.longitude},${input.zoom ?? 14}z`);
  endpoint.searchParams.set("type", "search");
  endpoint.searchParams.set("api_key", key);
  const response = await requestProviderJson<Record<string, unknown>>({ provider: "SerpAPI Google Maps", url: endpoint.toString(), timeoutMs: 45_000 });
  const results = Array.isArray(response.local_results) ? response.local_results : [];
  return {
    query: input.query,
    gridPoint: { latitude: input.latitude, longitude: input.longitude },
    results: results.slice(0, 20).map((item: Record<string, unknown>, index: number) => ({ observedPosition: typeof item.position === "number" ? item.position : index + 1, title: typeof item.title === "string" ? item.title : "", placeId: typeof item.place_id === "string" ? item.place_id : null, rating: typeof item.rating === "number" ? item.rating : null, reviews: typeof item.reviews === "number" ? item.reviews : null })),
    searchMetadata: response.search_metadata ?? null,
    limitation: "An observed map result at one coordinate and time. It is not a market-wide average or a promised local rank.",
  };
}

export async function publishWordPressPage(input: { siteUrl: string; title: string; html: string }) {
  const config = providerEnv("WordPress", ["WORDPRESS_BASE_URL", "WORDPRESS_USERNAME", "WORDPRESS_APPLICATION_PASSWORD"]);
  const cms = new URL(config.WORDPRESS_BASE_URL);
  const site = new URL(input.siteUrl);
  if (cms.origin !== site.origin) throw new Error("WORDPRESS_BASE_URL must use the same origin as the authorized SEO site");
  const response = await requestProviderJson<Record<string, unknown>>({
    provider: "WordPress",
    url: `${config.WORDPRESS_BASE_URL.replace(/\/$/, "")}/wp-json/wp/v2/pages`,
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${config.WORDPRESS_USERNAME}:${config.WORDPRESS_APPLICATION_PASSWORD}`).toString("base64")}` },
    body: { title: input.title, content: input.html, status: "publish" },
    timeoutMs: 45_000,
  });
  const externalId = typeof response.id === "number" || typeof response.id === "string" ? String(response.id) : null;
  const link = typeof response.link === "string" ? response.link : null;
  if (!externalId || !link) throw new Error("WordPress returned a response without both a page id and public link; no publication acceptance is inferred");
  return { externalId, link, response: { id: externalId, link, status: response.status ?? null, modified: response.modified ?? null } };
}

export async function fetchGbpPerformance(input: { metric: "WEBSITE_CLICKS" | "CALL_CLICKS" | "BUSINESS_DIRECTION_REQUESTS" | "BUSINESS_IMPRESSIONS_DESKTOP_MAPS" | "BUSINESS_IMPRESSIONS_MOBILE_MAPS"; start: string; end: string }) {
  const config = providerEnv("Google Business Profile", ["GBP_ACCESS_TOKEN", "GBP_LOCATION_NAME"]);
  if (!/^locations\/[A-Za-z0-9_-]+$/.test(config.GBP_LOCATION_NAME)) throw new Error("GBP_LOCATION_NAME must be a locations/{id} resource");
  const endpoint = new URL(`https://businessprofileperformance.googleapis.com/v1/${config.GBP_LOCATION_NAME}:getDailyMetricsTimeSeries`);
  endpoint.searchParams.set("dailyMetric", input.metric);
  endpoint.searchParams.set("dailyRange.start_date.year", input.start.slice(0, 4));
  endpoint.searchParams.set("dailyRange.start_date.month", String(Number(input.start.slice(5, 7))));
  endpoint.searchParams.set("dailyRange.start_date.day", String(Number(input.start.slice(8, 10))));
  endpoint.searchParams.set("dailyRange.end_date.year", input.end.slice(0, 4));
  endpoint.searchParams.set("dailyRange.end_date.month", String(Number(input.end.slice(5, 7))));
  endpoint.searchParams.set("dailyRange.end_date.day", String(Number(input.end.slice(8, 10))));
  return requestProviderJson<Record<string, unknown>>({ provider: "Google Business Profile Performance", url: endpoint.toString(), headers: { authorization: `Bearer ${config.GBP_ACCESS_TOKEN}` }, timeoutMs: 45_000 });
}
