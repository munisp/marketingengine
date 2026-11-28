import { and, between, eq, inArray, isNull, or } from "drizzle-orm";
import {
  campaigns,
  costEvents,
  geoMetrics,
  memberships,
  performanceDaily,
  revenueEvents,
  users,
} from "@db/pg-schema";
import {
  inclusiveDays,
  previousPeriod,
  summarize,
  validateDateRange,
  type AnalyticsRow,
  type Metrics,
} from "@contracts/analytics";
import { getDb } from "./queries/connection";

export type AnalyticsFilter = {
  workspaceId: number;
  start: string;
  end: string;
  campaignId?: number;
  ownerId?: number;
  channel?: string;
};

type Fact = AnalyticsRow & {
  campaignId: number;
  ownerId: number | null;
  channel: string;
};

const emptyFact = (date: string, campaignId: number, ownerId: number | null, channel: string): Fact => ({
  date,
  campaignId,
  ownerId,
  channel,
  spend: 0,
  revenue: 0,
  ltvRevenue: 0,
  impressions: 0,
  clicks: 0,
  conversions: 0,
  newCustomers: 0,
  operatingCost: 0,
});

export function combine(facts: Fact[], start: string, end: string) {
  const byDate = new Map<string, AnalyticsRow>();
  const byCampaign = new Map<number, Fact>();
  const byOwner = new Map<number | null, Fact>();
  const byChannel = new Map<string, Fact>();
  for (const fact of facts) {
    if (fact.date < start || fact.date > end) continue;
    const date = byDate.get(fact.date) ?? emptyFact(fact.date, 0, null, "all");
    const campaign = byCampaign.get(fact.campaignId) ?? emptyFact(fact.date, fact.campaignId, fact.ownerId, fact.channel);
    const owner = byOwner.get(fact.ownerId) ?? emptyFact(fact.date, 0, fact.ownerId, "all");
    const channel = byChannel.get(fact.channel) ?? emptyFact(fact.date, 0, null, fact.channel);
    for (const target of [date, campaign, owner, channel]) {
      target.spend += fact.spend;
      target.revenue += fact.revenue;
      target.ltvRevenue += fact.ltvRevenue;
      target.impressions += fact.impressions;
      target.clicks += fact.clicks;
      target.conversions += fact.conversions;
      target.newCustomers += fact.newCustomers;
      target.operatingCost += fact.operatingCost;
    }
    byDate.set(fact.date, date);
    byCampaign.set(fact.campaignId, campaign);
    byOwner.set(fact.ownerId, owner);
    byChannel.set(fact.channel, channel);
  }
  return { byDate, byCampaign, byOwner, byChannel };
}

export function addWorkspaceCosts(
  byDate: Map<string, AnalyticsRow>,
  rows: Array<{ date: string; amount: string }>,
  start: string,
  end: string,
) {
  for (const row of rows) {
    if (row.date < start || row.date > end) continue;
    const date = byDate.get(row.date) ?? emptyFact(row.date, 0, null, "all");
    date.operatingCost += Number(row.amount);
    byDate.set(row.date, date);
  }
}

export async function getAnalytics(filter: AnalyticsFilter) {
  validateDateRange(filter.start, filter.end);
  const db = getDb();
  const previous = previousPeriod(filter.start, filter.end);
  const campaignRows = await db
    .select()
    .from(campaigns)
    .where(and(
      eq(campaigns.workspaceId, filter.workspaceId),
      filter.campaignId ? eq(campaigns.id, filter.campaignId) : undefined,
      filter.ownerId ? eq(campaigns.ownerId, filter.ownerId) : undefined,
      filter.channel ? eq(campaigns.channel, filter.channel as typeof campaigns.channel._.data) : undefined,
    ));
  const campaignIds = campaignRows.map((campaign) => campaign.id);
  // Shared costs belong to workspace totals only. A campaign/owner/channel filter
  // excludes them rather than arbitrarily allocating them to that slice.
  const includeWorkspaceCosts = !filter.campaignId && !filter.ownerId && !filter.channel;

  const sharedWhere = [
    between(performanceDaily.date, previous.start, filter.end),
    inArray(performanceDaily.campaignId, campaignIds),
  ];
  // A request uses one node-postgres connection; queueing these reads with
  // Promise.all is deprecated and will no longer be supported by pg.
  const performanceRows = await db.select().from(performanceDaily).where(and(
    eq(performanceDaily.workspaceId, filter.workspaceId),
    ...sharedWhere,
  ));
  const revenueRows = await db.select().from(revenueEvents).where(and(
    eq(revenueEvents.workspaceId, filter.workspaceId),
    between(revenueEvents.date, previous.start, filter.end),
    inArray(revenueEvents.campaignId, campaignIds),
    filter.ownerId ? eq(revenueEvents.ownerId, filter.ownerId) : undefined,
  ));
  const costRows = await db.select().from(costEvents).where(and(
    eq(costEvents.workspaceId, filter.workspaceId),
    between(costEvents.date, previous.start, filter.end),
    includeWorkspaceCosts
      ? or(inArray(costEvents.campaignId, campaignIds), isNull(costEvents.campaignId))
      : inArray(costEvents.campaignId, campaignIds),
    filter.ownerId ? eq(costEvents.ownerId, filter.ownerId) : undefined,
  ));
  const geographyRows = await db.select().from(geoMetrics).where(and(
    eq(geoMetrics.workspaceId, filter.workspaceId),
    between(geoMetrics.date, filter.start, filter.end),
    inArray(geoMetrics.campaignId, campaignIds),
    filter.ownerId ? eq(geoMetrics.ownerId, filter.ownerId) : undefined,
  ));
  const ownerRows = await db.select({ id: users.id, name: users.name, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.workspaceId, filter.workspaceId));

  const campaignById = new Map(campaignRows.map((campaign) => [campaign.id, campaign]));
  const factMap = new Map<string, Fact>();
  const keyFor = (date: string, campaignId: number, ownerId: number | null) => `${date}:${campaignId}:${ownerId ?? 0}`;
  const getFact = (date: string, campaignId: number, ownerId: number | null) => {
    const key = keyFor(date, campaignId, ownerId);
    const channel = campaignById.get(campaignId)?.channel ?? "unknown";
    const fact = factMap.get(key) ?? emptyFact(date, campaignId, ownerId, channel);
    factMap.set(key, fact);
    return fact;
  };

  for (const row of performanceRows) {
    const fact = getFact(row.date, row.campaignId, row.ownerId);
    fact.spend += Number(row.spend);
    fact.impressions += row.impressions;
    fact.clicks += row.clicks;
    fact.conversions += Number(row.conversions);
  }
  for (const row of revenueRows) {
    const fact = getFact(row.date, row.campaignId, row.ownerId);
    fact.revenue += Number(row.revenue) * Number(row.attributionWeight);
    fact.ltvRevenue += Number(row.ltvRevenue) * Number(row.attributionWeight);
    fact.newCustomers += row.isNewCustomer ? 1 : 0;
  }
  for (const row of costRows) {
    if (row.campaignId === null) continue;
    const fact = getFact(row.date, row.campaignId, row.ownerId);
    fact.operatingCost += Number(row.amount);
  }

  const facts = [...factMap.values()];
  const current = combine(facts, filter.start, filter.end);
  const prior = combine(facts, previous.start, previous.end);
  if (includeWorkspaceCosts) {
    const workspaceCosts = costRows.filter((row) => row.campaignId === null);
    addWorkspaceCosts(current.byDate, workspaceCosts, filter.start, filter.end);
    addWorkspaceCosts(prior.byDate, workspaceCosts, previous.start, previous.end);
  }
  const ownerById = new Map(ownerRows.map((owner) => [owner.id, owner]));
  const totals = summarize([...current.byDate.values()]);
  const previousTotals = summarize([...prior.byDate.values()]);
  const series = [...current.byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((row) => ({ ...row, ...summarize([row]) }));
  const campaignMetrics = [...current.byCampaign.values()].map((row) => ({
    campaign: campaignById.get(row.campaignId)!,
    ...summarize([row]),
  })).sort((a, b) => b.revenue - a.revenue);
  const ownerMetrics = [...current.byOwner.values()].map((row) => ({
    owner: row.ownerId ? ownerById.get(row.ownerId) ?? { id: row.ownerId, name: "Unknown user", email: null, role: "viewer" } : { id: 0, name: "Unassigned", email: null, role: "viewer" },
    ...summarize([row]),
  })).sort((a, b) => b.revenue - a.revenue);
  const channelMetrics = [...current.byChannel.values()].map((row) => ({
    channel: row.channel,
    ...summarize([row]),
  })).sort((a, b) => b.revenue - a.revenue);
  const geographyMap = new Map<string, AnalyticsRow & { countryCode: string; regionCode: string }>();
  for (const row of geographyRows) {
    const key = `${row.countryCode}:${row.regionCode}`;
    const aggregate = geographyMap.get(key) ?? {
      date: row.date,
      countryCode: row.countryCode,
      regionCode: row.regionCode,
      spend: 0,
      revenue: 0,
      ltvRevenue: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      newCustomers: 0,
      operatingCost: 0,
    };
    aggregate.spend += Number(row.spend);
    aggregate.revenue += Number(row.revenue);
    // Regional facts currently measure same-day revenue only; LTV stays at the campaign fact layer.
    aggregate.ltvRevenue += Number(row.revenue);
    aggregate.clicks += row.clicks;
    aggregate.conversions += Number(row.conversions);
    geographyMap.set(key, aggregate);
  }
  const geographicRevenue = [...geographyMap.values()].reduce((sum, row) => sum + row.revenue, 0);
  const geography = [...geographyMap.values()]
    .map(({ countryCode, regionCode, ...row }) => ({
      countryCode,
      regionCode,
      ...summarize([row]),
      revenueShare: geographicRevenue > 0 ? row.revenue / geographicRevenue : null,
    }))
    .sort((a, b) => b.netContribution - a.netContribution);
  const latestDataDate = facts.reduce<string | null>((latest, fact) => !latest || fact.date > latest ? fact.date : latest, null);

  return {
    range: { start: filter.start, end: filter.end, days: inclusiveDays(filter.start, filter.end) },
    previousRange: previous,
    totals,
    previousTotals,
    series,
    campaigns: campaignMetrics,
    owners: ownerMetrics,
    channels: channelMetrics,
    geography,
    latestDataDate,
    hasSampleData: performanceRows.some((row) => row.source === "demo")
      || revenueRows.some((row) => row.source === "demo")
      || costRows.some((row) => row.source === "demo")
      || geographyRows.some((row) => row.source === "demo"),
    performanceRows: performanceRows.filter((row) => row.date >= filter.start && row.date <= filter.end).length,
    revenueRows: revenueRows.filter((row) => row.date >= filter.start && row.date <= filter.end).length,
    costRows: costRows.filter((row) => row.date >= filter.start && row.date <= filter.end).length,
  };
}

export type AnalyticsResult = Awaited<ReturnType<typeof getAnalytics>>;
export type MetricSummary = Metrics;
