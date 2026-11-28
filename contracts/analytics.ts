export type AnalyticsRow = {
  date: string;
  spend: number;
  revenue: number;
  ltvRevenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
  newCustomers: number;
  operatingCost: number;
};

export type Metrics = {
  spend: number;
  revenue: number;
  ltvRevenue: number;
  impressions: number;
  clicks: number;
  conversions: number;
  newCustomers: number;
  roas: number | null;
  ltvRoas: number | null;
  roi: number | null;
  cpa: number | null;
  ctr: number | null;
  cvr: number | null;
  operatingCost: number;
  contribution: number;
  netContribution: number;
  trueRoi: number | null;
};

export const emptyMetrics = (): Metrics => ({
  spend: 0,
  revenue: 0,
  ltvRevenue: 0,
  impressions: 0,
  clicks: 0,
  conversions: 0,
  newCustomers: 0,
  roas: null,
  ltvRoas: null,
  roi: null,
  cpa: null,
  ctr: null,
  cvr: null,
  operatingCost: 0,
  contribution: 0,
  netContribution: 0,
  trueRoi: null,
});

const ratio = (numerator: number, denominator: number) =>
  denominator > 0 ? numerator / denominator : null;

export function summarize(rows: AnalyticsRow[]): Metrics {
  const base = rows.reduce(
    (total, row) => ({
      spend: total.spend + row.spend,
      revenue: total.revenue + row.revenue,
      ltvRevenue: total.ltvRevenue + row.ltvRevenue,
      impressions: total.impressions + row.impressions,
      clicks: total.clicks + row.clicks,
      conversions: total.conversions + row.conversions,
      newCustomers: total.newCustomers + row.newCustomers,
      operatingCost: total.operatingCost + row.operatingCost,
    }),
    {
      spend: 0,
      revenue: 0,
      ltvRevenue: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      newCustomers: 0,
      operatingCost: 0,
    },
  );
  return {
    ...base,
    roas: ratio(base.revenue, base.spend),
    ltvRoas: ratio(base.ltvRevenue, base.spend),
    roi: ratio(base.revenue - base.spend, base.spend),
    cpa: ratio(base.spend, base.conversions),
    ctr: ratio(base.clicks, base.impressions),
    cvr: ratio(base.conversions, base.clicks),
    contribution: base.revenue - base.spend,
    netContribution: base.revenue - base.spend - base.operatingCost,
    trueRoi: ratio(base.revenue - base.spend - base.operatingCost, base.spend + base.operatingCost),
  };
}

export function toUtcDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function toDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function addUtcDays(value: string, days: number): string {
  const date = toUtcDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toDateString(date);
}

export function inclusiveDays(start: string, end: string): number {
  return Math.round((toUtcDate(end).getTime() - toUtcDate(start).getTime()) / 86_400_000) + 1;
}

export function previousPeriod(start: string, end: string) {
  const days = inclusiveDays(start, end);
  const previousEnd = addUtcDays(start, -1);
  return { start: addUtcDays(previousEnd, -(days - 1)), end: previousEnd };
}

export function percentChange(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return (current - previous) / Math.abs(previous);
}

export function validateDateRange(start: string, end: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    throw new Error("Dates must use YYYY-MM-DD");
  }
  if (
    Number.isNaN(toUtcDate(start).getTime()) ||
    Number.isNaN(toUtcDate(end).getTime()) ||
    toDateString(toUtcDate(start)) !== start ||
    toDateString(toUtcDate(end)) !== end
  ) {
    throw new Error("Invalid calendar date");
  }
  const days = inclusiveDays(start, end);
  if (days < 1) throw new Error("The start date must be on or before the end date");
  if (days > 366) throw new Error("Date ranges are limited to 366 days");
}

export type AttributionModel = "last_click" | "first_click" | "linear";
export type Touchpoint = { campaignId: number; occurredAt: string };

export function attributeRevenue(
  touchpoints: Touchpoint[],
  revenue: number,
  model: AttributionModel,
): Array<{ campaignId: number; revenue: number; weight: number }> {
  if (touchpoints.length === 0) return [];
  const ordered = [...touchpoints].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  if (model === "last_click") {
    return [{ campaignId: ordered.at(-1)!.campaignId, revenue, weight: 1 }];
  }
  if (model === "first_click") {
    return [{ campaignId: ordered[0]!.campaignId, revenue, weight: 1 }];
  }
  const weight = 1 / ordered.length;
  return ordered.map((point) => ({
    campaignId: point.campaignId,
    revenue: revenue * weight,
    weight,
  }));
}
