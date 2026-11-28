import { providerEnv, requestProviderJson } from "./http";

export type SearchConsoleMetricRow = {
  date: string;
  query: string;
  page: string;
  country: string;
  device: string;
  impressions: number;
  clicks: number;
  position: number;
};

type SearchAnalyticsResponse = {
  rows?: Array<{
    keys?: string[];
    clicks?: number;
    impressions?: number;
    position?: number;
  }>;
};

function credentials() {
  return providerEnv("Search Console", ["SEARCH_CONSOLE_ACCESS_TOKEN"]).SEARCH_CONSOLE_ACCESS_TOKEN;
}

export async function fetchSearchConsoleMetrics(input: {
  siteUrl: string;
  start: string;
  end: string;
}): Promise<{ rows: SearchConsoleMetricRow[]; truncated: boolean }> {
  const token = credentials();
  const encodedSite = encodeURIComponent(input.siteUrl);
  const rows: SearchConsoleMetricRow[] = [];
  let truncated = false;
  const dates = eachDate(input.start, input.end);
  for (const date of dates) {
    for (let startRow = 0; startRow < 50_000; startRow += 25_000) {
      const result = await requestProviderJson<SearchAnalyticsResponse>({
        provider: "Search Console",
        url: `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodedSite}/searchAnalytics/query`,
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: {
          startDate: date,
          endDate: date,
          dimensions: ["date", "query", "page", "country", "device"],
          type: "web",
          rowLimit: 25_000,
          startRow,
          dataState: "final",
        },
        timeoutMs: 60_000,
      });
      const pageRows = result.rows ?? [];
      for (const row of pageRows) {
        const keys = row.keys ?? [];
        if (keys.length !== 5 || !keys[1] || !keys[2]) continue;
        rows.push({
          date: keys[0]!,
          query: keys[1]!,
          page: keys[2]!,
          country: keys[3] || "ALL",
          device: keys[4] || "ALL",
          impressions: nonnegativeInteger(row.impressions),
          clicks: nonnegativeInteger(row.clicks),
          position: nonnegativeNumber(row.position),
        });
      }
      if (pageRows.length < 25_000) break;
      if (startRow === 25_000) truncated = true;
    }
  }
  return { rows, truncated };
}

export async function inspectSearchConsoleUrl(input: { siteUrl: string; inspectionUrl: string }) {
  const token = credentials();
  return requestProviderJson<Record<string, unknown>>({
    provider: "Search Console URL Inspection",
    url: "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: { inspectionUrl: input.inspectionUrl, siteUrl: input.siteUrl, languageCode: "en-US" },
  });
}

function eachDate(start: string, end: string): string[] {
  const first = Date.parse(`${start}T00:00:00Z`);
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) throw new Error("Invalid Search Console date range");
  const dates: string[] = [];
  for (let time = first; time <= last; time += 86_400_000) dates.push(new Date(time).toISOString().slice(0, 10));
  return dates;
}

function nonnegativeInteger(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function nonnegativeNumber(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}
