import type { scheduledJobs, seoCrawlPages, seoCrawlRuns, seoDeployments, seoEvidence, seoIssues, seoProjects, seoRecommendations, seoSites } from "@db/pg-schema";
import type { seoCapabilityGuide } from "@contracts/advanced-seo";

export type AdvancedSeoSite = typeof seoSites.$inferSelect & { schedule: typeof scheduledJobs.$inferSelect | null };
export type SeoEvidenceRow = typeof seoEvidence.$inferSelect;
export type SeoRecommendationRow = typeof seoRecommendations.$inferSelect;
export type SeoDeploymentRow = typeof seoDeployments.$inferSelect;

export type AdvancedSeoData = {
  runs: Array<typeof seoCrawlRuns.$inferSelect>;
  pages: Array<typeof seoCrawlPages.$inferSelect>;
  issues: Array<typeof seoIssues.$inferSelect>;
  evidence: SeoEvidenceRow[];
  deployments: SeoDeploymentRow[];
  recommendations: SeoRecommendationRow[];
  projects: Array<typeof seoProjects.$inferSelect>;
  keywords: Array<{ cluster: string; keywords: string[] }>;
  authority: { backlinks: number; referringDomains: Array<{ domain: string; links: number }> };
  capabilityGuide: typeof seoCapabilityGuide;
  limitations: { rankings: string; indexing: string; ai: string };
};

export type WorkspaceProps = {
  siteId: number;
  siteUrl: string;
  data: AdvancedSeoData;
  canWrite: boolean;
  isAdmin: boolean;
  onChanged: () => Promise<void>;
  report: (message: string) => void;
};

export function isoNow(): string {
  return new Date().toISOString();
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function text(value: unknown, fallback = "Not recorded"): string {
  return typeof value === "string" && value ? value : fallback;
}

export function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
