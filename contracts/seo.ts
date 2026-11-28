export type SeoMetricAggregate = {
  impressions: number;
  clicks: number;
  positionWeight: number;
  conversions: number;
  revenue: number;
  cost: number;
};

export function emptySeoAggregate(): SeoMetricAggregate {
  return { impressions: 0, clicks: 0, positionWeight: 0, conversions: 0, revenue: 0, cost: 0 };
}

export function safeRatio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

/**
 * Transparent prioritization heuristic, not a traffic or revenue forecast.
 * It rewards existing impressions, striking-distance positions and below-benchmark CTR.
 */
export function seoOpportunityScore(input: { impressions: number; clicks: number; averagePosition: number | null }): number {
  if (input.impressions <= 0 || input.averagePosition === null) return 0;
  const position = input.averagePosition;
  const expectedCtr = position <= 3 ? 0.08 : position <= 10 ? 0.04 : position <= 20 ? 0.02 : 0.01;
  const ctr = input.clicks / input.impressions;
  const demand = Math.min(35, Math.log10(input.impressions + 1) * 7);
  const strikingDistance = position >= 4 && position <= 20 ? 25 : position > 20 && position <= 40 ? 10 : 0;
  const snippetGap = Math.min(40, Math.max(0, expectedCtr - ctr) * 500);
  return Math.round(Math.min(100, demand + strikingDistance + snippetGap));
}

export function weightedPosition(aggregate: Pick<SeoMetricAggregate, "positionWeight" | "impressions">): number | null {
  return aggregate.impressions > 0 ? aggregate.positionWeight / aggregate.impressions : null;
}

export function aggregateSeoMetrics<T extends {
  impressions: number;
  clicks: number;
  position: string | number;
  conversions: string | number;
  revenue: string | number;
}>(rows: T[]): SeoMetricAggregate {
  return rows.reduce((total, row) => {
    const impressions = Number(row.impressions);
    total.impressions += impressions;
    total.clicks += Number(row.clicks);
    total.positionWeight += Number(row.position) * impressions;
    total.conversions += Number(row.conversions);
    total.revenue += Number(row.revenue);
    return total;
  }, emptySeoAggregate());
}
