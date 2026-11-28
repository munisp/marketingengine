import { eq } from "drizzle-orm";
import {
  agentRuns,
  approvals,
  auditLogs,
  campaigns,
  connections,
  costEvents,
  creatives,
  dashboards,
  geoMetrics,
  ledgerTransfers,
  memberships,
  performanceDaily,
  revenueEvents,
  scheduledJobs,
  swipeItems,
  users,
  workspaces,
} from "@db/schema";
import type { User, Workspace } from "@db/schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { getDb } from "./queries/connection";

async function ensureUser(unionId: string, name: string, email: string): Promise<User> {
  const db = getDb();
  await db.insert(users).values({ unionId, name, email }).onDuplicateKeyUpdate({ set: { name, email } });
  const user = await db.query.users.findFirst({ where: eq(users.unionId, unionId) });
  if (!user) throw new Error(`Unable to provision ${unionId}`);
  return user;
}

async function ensureMembership(workspaceId: number, userId: number, role: "owner" | "admin" | "marketer" | "analyst" | "viewer") {
  await getDb().insert(memberships).values({ workspaceId, userId, role }).onDuplicateKeyUpdate({ set: { role } });
}

export async function ensureDemoWorkspace(): Promise<Workspace> {
  const db = getDb();
  let workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.slug, "northstar-demo") });
  if (!workspace) {
    const [{ id }] = await db.insert(workspaces).values({
      name: "Northstar Demo",
      slug: "northstar-demo",
      brandUrl: "https://example.com",
      monthlySpendCap: "25000",
      isDemo: true,
    }).$returningId();
    workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, id) });
  }
  if (!workspace) throw new Error("Unable to provision demo workspace");
  const owner = await ensureUser("demo-owner", "Maya Chen", "maya@example.test");
  const growth = await ensureUser("demo-growth", "Theo Martins", "theo@example.test");
  const creative = await ensureUser("demo-creative", "Zara Okafor", "zara@example.test");
  await ensureMembership(workspace.id, owner.id, "owner");
  await ensureMembership(workspace.id, growth.id, "marketer");
  await ensureMembership(workspace.id, creative.id, "marketer");
  await seedWorkspace(workspace.id, [owner, growth, creative]);
  return workspace;
}

export async function ensureUserWorkspace(user: User): Promise<Workspace[]> {
  const db = getDb();
  const existing = await db.select({ workspace: workspaces })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(eq(memberships.userId, user.id));
  if (existing.length > 0) return existing.map((row) => row.workspace);
  const slug = `workspace-${user.id}`;
  const [{ id }] = await db.insert(workspaces).values({
    name: `${user.name?.split(" ")[0] ?? "My"} Marketing Cloud`,
    slug,
    monthlySpendCap: "10000",
    isDemo: false,
  }).$returningId();
  await ensureMembership(id, user.id, "owner");
  const growth = await ensureUser("demo-growth", "Theo Martins", "theo@example.test");
  const creative = await ensureUser("demo-creative", "Zara Okafor", "zara@example.test");
  await ensureMembership(id, growth.id, "analyst");
  await ensureMembership(id, creative.id, "marketer");
  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, id) });
  if (!workspace) throw new Error("Unable to provision workspace");
  await seedWorkspace(id, [user, growth, creative]);
  return [workspace];
}

async function seedWorkspace(workspaceId: number, people: User[]) {
  const db = getDb();
  const existing = await db.query.campaigns.findFirst({ where: eq(campaigns.workspaceId, workspaceId) });
  if (existing) return;
  const owner = people[0]!;
  const growth = people[1] ?? owner;
  const creative = people[2] ?? owner;
  const connectionRows = await db.insert(connections).values([
    { workspaceId, provider: "csv", accountName: "Manual performance imports", status: "connected", access: "write", lastSyncAt: new Date() },
    { workspaceId, provider: "rest", accountName: "Normalized ingestion API", status: "connected", access: "write", lastSyncAt: new Date() },
    { workspaceId, provider: "meta", accountName: "Meta Ads — credentials required", status: "action_required", access: "write" },
    { workspaceId, provider: "ga4", accountName: "GA4 — credentials required", status: "action_required", access: "read" },
    { workspaceId, provider: "stripe", accountName: "Stripe — credentials required", status: "action_required", access: "read" },
  ]).$returningId();
  const csvConnectionId = connectionRows[0]?.id ?? null;
  const campaignInput = [
    { name: "Prospecting · Broad", channel: "meta" as const, ownerId: owner.id, dailyBudget: "420", base: 420, roas: 2.35, aov: 160, ctr: 0.011, cvr: 0.032, status: "active" as const },
    { name: "Search · High intent", channel: "google" as const, ownerId: growth.id, dailyBudget: "310", base: 310, roas: 3.65, aov: 125, ctr: 0.046, cvr: 0.061, status: "active" as const },
    { name: "Brand · Search (read only)", channel: "google" as const, ownerId: growth.id, dailyBudget: "90", base: 90, roas: 5.4, aov: 110, ctr: 0.062, cvr: 0.082, status: "active" as const, isBrand: true },
    { name: "UGC · Problem aware", channel: "meta" as const, ownerId: creative.id, dailyBudget: "245", base: 245, roas: 2.85, aov: 145, ctr: 0.015, cvr: 0.039, status: "active" as const },
    { name: "Lifecycle · Winback", channel: "email" as const, ownerId: owner.id, dailyBudget: "58", base: 58, roas: 4.25, aov: 130, ctr: 0.028, cvr: 0.07, status: "active" as const },
    { name: "LinkedIn · B2B demo", channel: "linkedin" as const, ownerId: growth.id, dailyBudget: "150", base: 150, roas: 1.72, aov: 480, ctr: 0.009, cvr: 0.014, status: "paused" as const },
  ];
  const campaignIds: number[] = [];
  for (const input of campaignInput) {
    const [{ id }] = await db.insert(campaigns).values({
      workspaceId,
      connectionId: csvConnectionId,
      ownerId: input.ownerId,
      externalId: `sample-${campaignIds.length + 1}`,
      name: input.name,
      channel: input.channel,
      objective: "warehouse_revenue",
      status: input.status,
      dailyBudget: input.dailyBudget,
      isBrand: input.isBrand ?? false,
    }).$returningId();
    campaignIds.push(id);
  }

  const performanceRows: (typeof performanceDaily.$inferInsert)[] = [];
  const revenueRows: (typeof revenueEvents.$inferInsert)[] = [];
  const operatingCostRows: (typeof costEvents.$inferInsert)[] = [];
  const geographyRows: (typeof geoMetrics.$inferInsert)[] = [];
  const costCategories = ["ai_tool", "media", "infrastructure", "payment", "creator"] as const;
  const costProviders = { ai_tool: "Kimi", media: "Media provider", infrastructure: "Kubecost allocation", payment: "Payment rail", creator: "Creator budget" };
  const regions = [
    { countryCode: "NG", regionCode: "LA", share: 0.46 },
    { countryCode: "US", regionCode: "CA", share: 0.34 },
    { countryCode: "GB", regionCode: "ENG", share: 0.20 },
  ];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const end = addUtcDays(toDateString(today), -1);
  for (let day = 119; day >= 0; day -= 1) {
    const date = addUtcDays(end, -day);
    const index = 119 - day;
    campaignInput.forEach((input, campaignIndex) => {
      const campaignId = campaignIds[campaignIndex]!;
      const wave = 0.84 + 0.13 * Math.sin((index + campaignIndex * 5) / 6) + 0.07 * Math.cos(index / 3 + campaignIndex);
      const spend = Math.max(8, input.base * wave);
      const roas = Math.max(0.65, input.roas * (0.91 + 0.16 * Math.sin(index / 9 + campaignIndex * 0.8)));
      const revenue = spend * roas;
      const conversions = revenue / input.aov;
      const clicks = Math.round(conversions / input.cvr);
      const impressions = Math.round(clicks / input.ctr);
      performanceRows.push({
        workspaceId,
        campaignId,
        ownerId: input.ownerId,
        date,
        spend: spend.toFixed(2),
        platformRevenue: (revenue * 0.91).toFixed(2),
        impressions,
        clicks,
        conversions: conversions.toFixed(2),
        source: "demo",
      });
      for (let order = 0; order < 2; order += 1) {
        const share = order === 0 ? 0.62 : 0.38;
        revenueRows.push({
          workspaceId,
          campaignId,
          ownerId: input.ownerId,
          externalOrderId: `sample-${workspaceId}-${campaignId}-${date}-${order}`,
          customerKey: `customer-${workspaceId}-${(index * 7 + campaignIndex * 3 + order) % 211}`,
          date,
          revenue: (revenue * share).toFixed(2),
          ltvRevenue: (revenue * share * (1.18 + campaignIndex * 0.035)).toFixed(2),
          isNewCustomer: (index + campaignIndex + order) % 4 !== 0,
          attributionModel: "last_click",
          attributionWeight: "1",
          source: "demo",
        });
      }
      const category = costCategories[(index + campaignIndex) % costCategories.length]!;
      operatingCostRows.push({
        workspaceId,
        campaignId,
        ownerId: input.ownerId,
        externalEventId: `sample-cost-${workspaceId}-${campaignId}-${date}`,
        date,
        category,
        provider: costProviders[category],
        amount: (spend * (0.035 + campaignIndex * 0.006)).toFixed(2),
        source: "demo",
      });
      for (const region of regions) {
        geographyRows.push({
          workspaceId,
          campaignId,
          ownerId: input.ownerId,
          date,
          countryCode: region.countryCode,
          regionCode: region.regionCode,
          spend: (spend * region.share).toFixed(2),
          revenue: (revenue * region.share).toFixed(2),
          clicks: Math.round(clicks * region.share),
          conversions: (conversions * region.share).toFixed(2),
          source: "demo",
        });
      }
    });
  }
  for (let index = 0; index < performanceRows.length; index += 240) {
    await db.insert(performanceDaily).values(performanceRows.slice(index, index + 240));
  }
  for (let index = 0; index < revenueRows.length; index += 240) {
    await db.insert(revenueEvents).values(revenueRows.slice(index, index + 240));
  }
  for (let index = 0; index < operatingCostRows.length; index += 240) {
    await db.insert(costEvents).values(operatingCostRows.slice(index, index + 240));
  }
  for (let index = 0; index < geographyRows.length; index += 240) {
    await db.insert(geoMetrics).values(geographyRows.slice(index, index + 240));
  }
  await db.insert(ledgerTransfers).values([
    { workspaceId, campaignId: campaignIds[0], externalEventId: `sample-ledger-${workspaceId}-1`, debitAccount: "sample:clearing", creditAccount: "sample:revenue", amountMinor: 125000, currency: "USD", status: "posted", rail: "internal" },
    { workspaceId, campaignId: campaignIds[1], externalEventId: `sample-ledger-${workspaceId}-2`, debitAccount: "sample:clearing", creditAccount: "sample:revenue", amountMinor: 86000, currency: "USD", status: "posted", rail: "manual" },
    { workspaceId, campaignId: campaignIds[3], externalEventId: `sample-ledger-${workspaceId}-3`, debitAccount: "sample:mojaloop:pending", creditAccount: "sample:revenue", amountMinor: 42000, currency: "USD", status: "pending", rail: "mojaloop" },
  ]);

  await db.insert(creatives).values([
    { workspaceId, campaignId: campaignIds[3], ownerId: creative.id, title: "The 12-minute reporting rescue", format: "static", status: "approved", prompt: "Founder pain: fragmented reporting; restrained editorial layout.", concept: { hook: "Your Monday report should not take Monday.", angle: "time recovery", evidence: "Warehouse metric inputs supplied by the workspace" }, rightsStatus: "cleared", clarityScore: 92, evidenceScore: 81, distinctivenessScore: 86, brandScore: 90, landingMatchScore: 88, reviewNotes: "Strong single-minded promise. Keep the evidence qualifier." },
    { workspaceId, campaignId: campaignIds[3], ownerId: creative.id, title: "Five tabs become one answer", format: "ugc", status: "in_review", prompt: "UGC talking-head workflow; transcription verification pending.", concept: { scenes: ["Fragmented tabs", "Warehouse join", "Owner-level return"], productionStatus: "script_ready" }, rightsStatus: "unknown", clarityScore: 86, evidenceScore: 76, distinctivenessScore: 82, brandScore: 88, landingMatchScore: 84, reviewNotes: "Do not publish until narration and rights checks pass." },
    { workspaceId, campaignId: campaignIds[0], ownerId: creative.id, title: "Clicks were not the goal", format: "static", status: "published", prompt: "Contrast click volume with warehouse contribution.", concept: { hook: "The winning ad was not the one with the cheapest click.", angle: "measurement literacy" }, rightsStatus: "cleared", clarityScore: 94, evidenceScore: 89, distinctivenessScore: 91, brandScore: 87, landingMatchScore: 91, reviewNotes: "Approved sample concept; source data is synthetic." },
    { workspaceId, campaignId: campaignIds[1], ownerId: growth.id, title: "High-intent search, answered", format: "landing_page", status: "draft", prompt: "Search intent to landing-page message match.", concept: { queryCluster: "marketing roi by campaign", promise: "See spend and warehouse revenue by owner" }, rightsStatus: "cleared", clarityScore: 88, evidenceScore: 84, distinctivenessScore: 75, brandScore: 86, landingMatchScore: 93 },
  ]);

  await db.insert(swipeItems).values([
    { workspaceId, createdBy: creative.id, title: "Before / after operational complexity", platform: "Meta reference", sourceUrl: "https://www.facebook.com/ads/library/", tags: ["before-after", "saas", "problem-aware"], notes: "Use the contrast to clarify the workflow, not to copy the execution.", performanceNote: "No performance claim recorded.", rightsNote: "Reference only. Obtain asset rights before reuse." },
    { workspaceId, createdBy: creative.id, title: "One sharp metric as the headline", platform: "LinkedIn reference", sourceUrl: "https://www.linkedin.com/ad-library/home", tags: ["metric", "b2b", "clarity"], notes: "Lead with a verifiable customer outcome; keep source notes attached.", performanceNote: "No performance claim recorded.", rightsNote: "Reference only; no logo or customer-mark reuse." },
    { workspaceId, createdBy: owner.id, title: "Founder-led UGC opening", platform: "TikTok reference", sourceUrl: "https://www.tiktok.com/business/en/inspiration", tags: ["ugc", "hook", "founder"], notes: "First scene names the operational pain in plain language.", performanceNote: "Test against static control; no lift assumed.", rightsNote: "Creator release and voice consent required." },
    { workspaceId, createdBy: growth.id, title: "Search-ad message match", platform: "Google reference", sourceUrl: "https://ads.google.com/", tags: ["search", "message-match", "intent"], notes: "Mirror the confirmed query intent without unsupported superlatives.", performanceNote: "Pair with query-level warehouse data.", rightsNote: "Original execution required." },
  ]);

  await db.insert(agentRuns).values([
    { workspaceId, createdBy: owner.id, kind: "performance_analysis", status: "completed", input: { range: "Last 30 days", seeded: true }, output: { title: "Seeded analysis example", summary: "This is a sample run record, not an AI-generated finding. Run Kimi Analysis for a live grounded result.", evidence: ["performance_daily", "revenue_events"] }, idempotencyKey: `seed-${workspaceId}-analysis`, completedAt: new Date() },
    { workspaceId, createdBy: creative.id, kind: "static_ads", status: "waiting_review", input: { brandEvidence: "Supplied sample brief", concepts: 5 }, output: { title: "Seeded creative workflow", summary: "Five-concept workflow shell. No media was generated and no external provider was called." }, idempotencyKey: `seed-${workspaceId}-creative`, completedAt: new Date() },
  ]);

  await db.insert(approvals).values([
    { workspaceId, campaignId: campaignIds[0], requestedBy: owner.id, title: "Shift prospecting budget toward warehouse contribution", actionType: "budget_change", rationale: "Sample proposal for testing the approval flow. Review against the latest complete warehouse period before executing.", payload: { dailyBudget: 475 }, riskLevel: "medium", status: "pending", currentValue: "$420/day", proposedValue: "$475/day", spendImpact: "55", validateOnly: true },
    { workspaceId, campaignId: campaignIds[5], requestedBy: growth.id, title: "Keep the low-return LinkedIn campaign paused", actionType: "campaign_pause", rationale: "Sample governance item. The campaign is already paused, so this proposal is for review only.", payload: { status: "paused" }, riskLevel: "low", status: "pending", currentValue: "Paused", proposedValue: "Paused", spendImpact: "0", validateOnly: true },
  ]);

  await db.insert(dashboards).values({
    workspaceId,
    ownerId: owner.id,
    title: "Executive growth ledger",
    description: "Spend, warehouse revenue, contribution and owner-level return.",
    config: { range: 30, charts: ["area", "columns", "horizontal_bars", "donut"], attribution: "last_click" },
    visibility: "workspace",
  });
  const nextRun = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.insert(scheduledJobs).values({ workspaceId, createdBy: owner.id, name: "Daily measurement snapshot", kind: "performance_snapshot", frequency: "daily", nextRunAt: nextRun, enabled: true });
  await db.insert(auditLogs).values({ workspaceId, actorId: owner.id, action: "workspace.seeded", entityType: "workspace", entityId: String(workspaceId), metadata: { sampleData: true, rows: performanceRows.length } });
}
