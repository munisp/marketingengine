export const seoEvidenceKinds = [
  "lab_vitals",
  "field_vitals",
  "rendered_comparison",
  "server_log",
  "serp_snapshot",
  "backlink",
  "digital_pr",
  "local_grid",
  "review",
  "gbp_performance",
  "ai_answer",
  "ai_crawler_log",
  "indexing_inspection",
] as const;

export type SeoEvidenceKind = (typeof seoEvidenceKinds)[number];
export type SeoEvidenceSource = "local" | "csv" | "pagespeed" | "serpapi" | "google_business_profile" | "renderer" | "search_console";
export type SeoRunStatus = "running" | "completed" | "failed";
export type SeoIssueSeverity = "critical" | "warning" | "info";
export type SeoRecommendationStatus = "open" | "in_progress" | "completed" | "dismissed" | "insufficient_data";

export type SeoIssue = {
  code: string;
  severity: SeoIssueSeverity;
  url: string;
  message: string;
  evidence?: Record<string, unknown>;
};

export type StructuredDataResult = {
  valid: boolean;
  documentTypes: string[];
  issues: SeoIssue[];
  limitation: string;
};

export type DecayMetric = {
  date: string;
  page: string;
  impressions: number;
  clicks: number;
  position: number;
};

export type DecayAssessment = {
  page: string;
  state: "decay_detected" | "stable" | "insufficient_data";
  reason: "click_loss" | "demand_loss" | "snippet_loss" | "position_loss" | "no_material_decline" | "insufficient_history";
  recent: { impressions: number; clicks: number; ctr: number | null; averagePosition: number | null };
  previous: { impressions: number; clicks: number; ctr: number | null; averagePosition: number | null };
  clickChangePercent: number | null;
  impressionChangePercent: number | null;
  positionChange: number | null;
};

export const seoCapabilityGuide = [
  { area: "Technical", detail: "Authorized, bounded crawling checks status, redirects, robots directives, canonicals, links, hreflang, sitemaps and structured data. It is not a guarantee of search-engine crawling or indexing." },
  { area: "Performance", detail: "PageSpeed supplies lab evidence and any returned CrUX field evidence. Missing field data stays unavailable; lab Lighthouse scores are not real-user Core Web Vitals." },
  { area: "Research", detail: "Search Console queries and observed SERP results support keyword clusters and competitor comparisons. Volume, difficulty and authority are never inferred." },
  { area: "Authority", detail: "Imported backlink observations are deduplicated by source and target. Digital-PR suggestions are outreach preparation, not proof that coverage or links were earned." },
  { area: "Publishing", detail: "Independent approval precedes a configured CMS request. Deployment acceptance, live-page verification and Search Console indexing evidence are separate states." },
  { area: "Local & AI", detail: "Map-grid, review, Business Profile, AI-answer and AI-crawler observations require dated source evidence. No observation means no claimed visibility." },
  { area: "Refresh", detail: "Equivalent-period Search Console comparisons identify possible decay. Low-history pages return insufficient data and every refresh remains a recommendation." },
] as const;

function periodAggregate(rows: DecayMetric[]) {
  const impressions = rows.reduce((sum, row) => sum + row.impressions, 0);
  const clicks = rows.reduce((sum, row) => sum + row.clicks, 0);
  const positionWeight = rows.reduce((sum, row) => sum + row.position * row.impressions, 0);
  return {
    impressions,
    clicks,
    ctr: impressions > 0 ? clicks / impressions : null,
    averagePosition: impressions > 0 ? positionWeight / impressions : null,
  };
}

function percentChange(current: number, previous: number): number | null {
  return previous > 0 ? (current - previous) / previous * 100 : null;
}

/** Compares equal-length, non-overlapping periods; this is diagnostic evidence, not causal attribution. */
export function assessContentDecay(input: {
  rows: DecayMetric[];
  recentStart: string;
  recentEnd: string;
  previousStart: string;
  previousEnd: string;
  minimumPreviousImpressions?: number;
  declineThresholdPercent?: number;
}): DecayAssessment[] {
  const recentDays = calendarDays(input.recentStart, input.recentEnd);
  const previousDays = calendarDays(input.previousStart, input.previousEnd);
  if (recentDays !== previousDays || recentDays < 7 || recentDays > 93) throw new Error("Decay periods must be equal, non-overlapping periods of 7 to 93 days");
  if (input.previousEnd >= input.recentStart) throw new Error("Decay periods must not overlap");
  const minimum = input.minimumPreviousImpressions ?? 100;
  const threshold = Math.abs(input.declineThresholdPercent ?? 20);
  const pages = new Set(input.rows.map((row) => row.page));
  return [...pages].sort().map((page) => {
    const pageRows = input.rows.filter((row) => row.page === page);
    const recent = periodAggregate(pageRows.filter((row) => row.date >= input.recentStart && row.date <= input.recentEnd));
    const previous = periodAggregate(pageRows.filter((row) => row.date >= input.previousStart && row.date <= input.previousEnd));
    const clickChangePercent = percentChange(recent.clicks, previous.clicks);
    const impressionChangePercent = percentChange(recent.impressions, previous.impressions);
    const positionChange = recent.averagePosition !== null && previous.averagePosition !== null
      ? recent.averagePosition - previous.averagePosition
      : null;
    const base = { page, recent, previous, clickChangePercent, impressionChangePercent, positionChange };
    if (previous.impressions < minimum || recent.impressions === 0 || previous.averagePosition === null || recent.averagePosition === null) {
      return { ...base, state: "insufficient_data", reason: "insufficient_history" };
    }
    const clickLoss = clickChangePercent !== null && clickChangePercent <= -threshold;
    const demandLoss = impressionChangePercent !== null && impressionChangePercent <= -threshold;
    const snippetLoss = previous.ctr !== null && recent.ctr !== null && previous.ctr > 0 && (recent.ctr - previous.ctr) / previous.ctr * 100 <= -threshold;
    const positionLoss = positionChange !== null && positionChange >= 2;
    if (demandLoss) return { ...base, state: "decay_detected", reason: "demand_loss" };
    if (positionLoss) return { ...base, state: "decay_detected", reason: "position_loss" };
    if (snippetLoss) return { ...base, state: "decay_detected", reason: "snippet_loss" };
    if (clickLoss) return { ...base, state: "decay_detected", reason: "click_loss" };
    return { ...base, state: "stable", reason: "no_material_decline" };
  });
}

function calendarDays(start: string, end: string): number {
  const first = Date.parse(`${start}T00:00:00Z`);
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(first) || !Number.isFinite(last) || first > last) throw new Error("Invalid comparison dates");
  return Math.round((last - first) / 86_400_000) + 1;
}

export function normalizeKeyword(value: string): string {
  return value.toLocaleLowerCase("en").normalize("NFKC").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

/** Transparent lexical grouping for research triage, not a search-volume or intent model. */
export function clusterKeywords(keywords: string[]): Array<{ cluster: string; keywords: string[] }> {
  const normalized = [...new Set(keywords.map(normalizeKeyword).filter(Boolean))];
  const ignored = new Set(["the", "a", "an", "for", "and", "or", "in", "near", "me", "to", "of"]);
  const tokenFrequency = new Map<string, number>();
  for (const keyword of normalized) {
    for (const token of new Set(keyword.split(" ").filter((token) => !ignored.has(token)))) {
      tokenFrequency.set(token, (tokenFrequency.get(token) ?? 0) + 1);
    }
  }
  const groups = new Map<string, Set<string>>();
  for (const keyword of normalized) {
    const tokens = keyword.split(" ").filter((token) => !ignored.has(token));
    const cluster = tokens.reduce((best, token) =>
      !best || (tokenFrequency.get(token) ?? 0) > (tokenFrequency.get(best) ?? 0) ? token : best,
    tokens.find((token) => token.length >= 4) ?? tokens[0] ?? keyword);
    groups.set(cluster, new Set([...(groups.get(cluster) ?? []), keyword]));
  }
  return [...groups.entries()].map(([cluster, values]) => ({ cluster, keywords: [...values].sort() }))
    .sort((a, b) => b.keywords.length - a.keywords.length || a.cluster.localeCompare(b.cluster));
}

function nodeTypes(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(nodeTypes);
  const record = value as Record<string, unknown>;
  const own = typeof record["@type"] === "string" ? [record["@type"]] : Array.isArray(record["@type"]) ? record["@type"].filter((type): type is string => typeof type === "string") : [];
  return [...own, ...nodeTypes(record["@graph"])];
}

/** Deterministic syntax and required-field checks for common types; not the full Schema.org or Google rich-result validator. */
export function validateStructuredData(documents: unknown[], url: string): StructuredDataResult {
  const issues: SeoIssue[] = [];
  const types = documents.flatMap(nodeTypes);
  if (documents.length === 0) issues.push({ code: "structured_data_missing", severity: "info", url, message: "No JSON-LD blocks were found. Other structured-data syntaxes were not evaluated." });
  documents.forEach((document, index) => {
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      issues.push({ code: "structured_data_not_object", severity: "warning", url, message: `JSON-LD block ${index + 1} is not an object or @graph container.` });
      return;
    }
    const record = document as Record<string, unknown>;
    if (!record["@context"]) issues.push({ code: "structured_data_context", severity: "warning", url, message: `JSON-LD block ${index + 1} has no @context.` });
    const nodes = Array.isArray(record["@graph"]) ? record["@graph"] : [record];
    for (const node of nodes) {
      if (!node || typeof node !== "object" || Array.isArray(node)) continue;
      const item = node as Record<string, unknown>;
      const nodeType = nodeTypes(item)[0];
      const required = nodeType === "Article" || nodeType === "NewsArticle" || nodeType === "BlogPosting"
        ? ["headline"]
        : nodeType === "LocalBusiness" ? ["name", "address"]
          : nodeType === "Product" ? ["name"]
            : nodeType === "BreadcrumbList" ? ["itemListElement"] : [];
      for (const field of required) {
        if (!item[field]) issues.push({ code: "structured_data_required_field", severity: "warning", url, message: `${nodeType} is missing ${field}.`, evidence: { field, type: nodeType } });
      }
    }
  });
  return {
    valid: !issues.some((issue) => issue.severity !== "info"),
    documentTypes: [...new Set(types)].sort(),
    issues,
    limitation: "Checks JSON-LD syntax, @context and selected common required fields only; this is not the full Schema.org or Google rich-result validator. Validate rich-result eligibility with the current search-engine tooling.",
  };
}

export function decayTitle(assessment: Pick<DecayAssessment, "reason">): string {
  const labels = {
    demand_loss: "Investigate demand and impression loss",
    position_loss: "Review ranking loss and competing results",
    snippet_loss: "Refresh search snippet and search-intent fit",
    click_loss: "Review content freshness and click loss",
    insufficient_history: "Collect more equivalent-period evidence",
    no_material_decline: "No refresh indicated",
  } as const;
  return labels[assessment.reason];
}
