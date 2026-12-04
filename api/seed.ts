import { and, eq } from "drizzle-orm";
import {
  agentRuns,
  approvals,
  auditLogs,
  campaigns,
  connections,
  costEvents,
  creatives,
  decisionPolicies,
  decisionRuns,
  dashboards,
  geoMetrics,
  ledgerTransfers,
  marketProfiles,
  offlineSales,
  paymentSettlements,
  customerHandoffs,
  performanceDaily,
  prospects,
  outboundMessages,
  revenueEvents,
  scheduledJobs,
  seoCostEvents,
  seoMetricsDaily,
  seoProjects,
  serviceRequests,
  swipeItems,
  videoProjects,
  videoProductionRuns,
} from "@db/pg-schema";
import type { User, Workspace } from "@db/pg-schema";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { decisionUseCases } from "@contracts/decisions";
import { getDb, withTenantTransaction } from "./queries/connection";
import { reconcileMarketProfile } from "./launchpad-ingestion";
import {
  listUserWorkspaceRecords,
  provisionDemoMembershipRecord,
  provisionUserRecord,
  provisionWorkspaceRecord,
} from "./queries/identity";

async function ensureUser(unionId: string, name: string, email: string): Promise<User> {
  const user = await provisionUserRecord({ unionId, name, email });
  if (!user) throw new Error(`Unable to provision ${unionId}`);
  return user;
}

export async function ensureDemoWorkspace(): Promise<Workspace> {
  const owner = await ensureUser("demo-owner", "Maya Chen", "maya@example.test");
  const growth = await ensureUser("demo-growth", "Theo Martins", "theo@example.test");
  const creative = await ensureUser("demo-creative", "Zara Okafor", "zara@example.test");
  const workspace = await provisionWorkspaceRecord({
    userId: owner.id,
    name: "Northstar Demo",
    slug: "northstar-demo",
    brandUrl: "https://example.com",
    monthlySpendCap: "25000",
    isDemo: true,
  });
  if (!workspace) throw new Error("Unable to provision demo workspace");
  await provisionDemoMembershipRecord(workspace.id, growth.id, "marketer");
  await provisionDemoMembershipRecord(workspace.id, creative.id, "marketer");
  await withTenantTransaction({ workspaceId: workspace.id, userId: owner.id }, async () => {
    await seedWorkspace(workspace.id, [owner, growth, creative]);
    await seedMarketLaunchpad(workspace.id, owner.id);
  });
  return workspace;
}

export async function ensureUserWorkspace(user: User): Promise<Workspace[]> {
  const existing = await listUserWorkspaceRecords(user.id);
  if (existing.length > 0) return existing;
  const workspace = await provisionWorkspaceRecord({
    userId: user.id,
    name: `${user.name?.split(" ")[0] ?? "My"} Marketing Cloud`,
    slug: `workspace-${user.id}`,
    monthlySpendCap: "10000",
    isDemo: false,
  });
  if (!workspace) throw new Error("Unable to provision workspace");
  // A client's own workspace starts empty: demo figures under the client's own name were easy to mistake for
  // real results (black-box test 2026-12-04, F4). The Northstar Demo workspace still shows a full example.
  return [workspace];
}

async function seedMarketLaunchpad(workspaceId: number, ownerId: number) {
  const db = getDb();
  const existing = await db.query.marketProfiles.findFirst({ where: eq(marketProfiles.workspaceId, workspaceId) });
  if (existing) return;
  const campaign = await db.query.campaigns.findFirst({
    where: and(eq(campaigns.workspaceId, workspaceId), eq(campaigns.name, "Prospecting · Broad")),
  });
  const date = addUtcDays(toDateString(new Date()), -1);
  const [nigeria] = await db.insert(marketProfiles).values({
    workspaceId,
    countryCode: "NG",
    domainId: "fashion_beauty",
    currency: "NGN",
    businessName: "Adaeze Studio (synthetic demo)",
    location: "Lagos",
    checklist: { offer: true, catalogue: true, booking: true },
    liteMode: true,
  }).returning();
  const [portugal] = await db.insert(marketProfiles).values({
    workspaceId,
    countryCode: "PT",
    domainId: "premium_transport",
    currency: "EUR",
    businessName: "Lisboa Executive Drive (synthetic demo)",
    location: "Lisbon",
    checklist: { service: true, offer: true, proof: true },
    liteMode: false,
  }).returning();
  if (!nigeria || !portugal) throw new Error("Unable to seed market launchpad profiles");
  await db.insert(offlineSales).values([
    { workspaceId, marketProfileId: nigeria.id, campaignId: campaign?.id ?? null, saleReference: "NG-DEMO-001", saleDate: date, amountMinor: 2_500_000, currency: "NGN", paymentMethod: "paystack", paymentReference: "NG-DEMO-PAY-001", customerReference: "synthetic-customer-1", description: "Synthetic completed styling appointment; no external sale occurred.", source: "seed", settlementStatus: "pending" },
    { workspaceId, marketProfileId: nigeria.id, campaignId: null, saleReference: "NG-DEMO-002", saleDate: date, amountMinor: 1_800_000, currency: "NGN", paymentMethod: "cash", paymentReference: null, customerReference: "synthetic-customer-2", description: "Synthetic cash appointment; no external sale occurred.", source: "seed", settlementStatus: "not_required" },
    { workspaceId, marketProfileId: portugal.id, campaignId: campaign?.id ?? null, saleReference: "PT-DEMO-001", saleDate: date, amountMinor: 48_000, currency: "EUR", paymentMethod: "stripe", paymentReference: "PT-DEMO-PAY-001", customerReference: "synthetic-booking-1", description: "Synthetic completed airport transfer; no passenger or external booking exists.", source: "seed", settlementStatus: "pending" },
    { workspaceId, marketProfileId: portugal.id, campaignId: null, saleReference: "PT-DEMO-002", saleDate: date, amountMinor: 125_000, currency: "EUR", paymentMethod: "transfer", paymentReference: "PT-DEMO-PAY-002", customerReference: "synthetic-booking-2", description: "Synthetic completed roadshow pending imported bank settlement.", source: "seed", settlementStatus: "pending" },
  ]);
  await db.insert(paymentSettlements).values([
    { workspaceId, marketProfileId: nigeria.id, settlementReference: "NG-DEMO-SET-001", settlementDate: date, amountMinor: 2_462_500, feeMinor: 37_500, currency: "NGN", provider: "Synthetic Paystack CSV", paymentReference: "NG-DEMO-PAY-001", source: "seed", status: "unmatched" },
    { workspaceId, marketProfileId: nigeria.id, settlementReference: "NG-DEMO-SET-002", settlementDate: date, amountMinor: 500_000, feeMinor: 0, currency: "NGN", provider: "Synthetic POS CSV", paymentReference: "NG-DEMO-ORPHAN", source: "seed", status: "unmatched" },
    { workspaceId, marketProfileId: portugal.id, settlementReference: "PT-DEMO-SET-001", settlementDate: date, amountMinor: 46_608, feeMinor: 1_392, currency: "EUR", provider: "Synthetic Stripe CSV", paymentReference: "PT-DEMO-PAY-001", source: "seed", status: "unmatched" },
  ]);
  await db.insert(customerHandoffs).values([
    { workspaceId, marketProfileId: nigeria.id, createdBy: ownerId, customerName: "Synthetic Customer", phoneE164: "+2348012345678", enquiryContext: "A demonstration appointment enquiry; no real person is associated.", message: "Synthetic demo handoff. No WhatsApp request was sent.", idempotencyKey: `seed-${workspaceId}-ng-handoff`, status: "prepared", externalCallMade: false },
    { workspaceId, marketProfileId: portugal.id, createdBy: ownerId, customerName: "Synthetic Booker", phoneE164: "+351912345678", enquiryContext: "A demonstration airport-transfer enquiry; no real passenger is associated.", message: "Synthetic demo handoff. No WhatsApp request was sent.", idempotencyKey: `seed-${workspaceId}-pt-handoff`, status: "prepared", externalCallMade: false },
  ]);
  await reconcileMarketProfile(nigeria);
  await reconcileMarketProfile(portugal);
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
    { workspaceId, provider: "search_console", accountName: "Sample Search Console property — credentials required", externalAccountId: "https://example.com/", status: "action_required", access: "read" },
  ]).returning();
  const csvConnectionId = connectionRows[0]?.id ?? null;
  const searchConsoleConnectionId = connectionRows[5]?.id ?? null;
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
    }).returning();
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

  const hasIndependentCreativeReviewer = owner.id !== creative.id;
  await db.insert(creatives).values([
    { workspaceId, campaignId: campaignIds[3], ownerId: creative.id, title: "The 12-minute reporting rescue", format: "static", status: hasIndependentCreativeReviewer ? "approved" : "in_review", prompt: "Founder pain: fragmented reporting; restrained editorial layout.", concept: { hook: "Your Monday report should not take Monday.", angle: "time recovery", evidence: "Warehouse metric inputs supplied by the workspace" }, rightsStatus: "cleared", clarityScore: 92, evidenceScore: 81, distinctivenessScore: 86, brandScore: 90, landingMatchScore: 88, reviewNotes: hasIndependentCreativeReviewer ? "Synthetic demonstration review by the demo owner; no external publication occurred." : "Sample creative awaits review by a second workspace member; no approval or publication is claimed.", reviewedBy: hasIndependentCreativeReviewer ? owner.id : null, reviewedAt: hasIndependentCreativeReviewer ? new Date() : null },
    { workspaceId, campaignId: campaignIds[3], ownerId: creative.id, title: "Five tabs become one answer", format: "ugc", status: "in_review", prompt: "UGC talking-head workflow; transcription verification pending.", concept: { scenes: ["Fragmented tabs", "Warehouse join", "Owner-level return"], productionStatus: "script_ready" }, rightsStatus: "unknown", clarityScore: 86, evidenceScore: 76, distinctivenessScore: 82, brandScore: 88, landingMatchScore: 84, reviewNotes: "Do not publish until narration and rights checks pass." },
    { workspaceId, campaignId: campaignIds[0], ownerId: creative.id, title: "Clicks were not the goal", format: "static", status: hasIndependentCreativeReviewer ? "published" : "in_review", prompt: "Contrast click volume with warehouse contribution.", concept: { hook: "The winning ad was not the one with the cheapest click.", angle: "measurement literacy" }, rightsStatus: "cleared", clarityScore: 94, evidenceScore: 89, distinctivenessScore: 91, brandScore: 87, landingMatchScore: 91, reviewNotes: hasIndependentCreativeReviewer ? "Synthetic demonstration review by the demo owner; source data is synthetic and no external publication occurred." : "Sample creative awaits independent review. No publication or external delivery occurred.", reviewedBy: hasIndependentCreativeReviewer ? owner.id : null, reviewedAt: hasIndependentCreativeReviewer ? new Date() : null },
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

  const seoMetricRows: (typeof seoMetricsDaily.$inferInsert)[] = [];
  const seoTopics = [
    { query: "marketing roi by campaign", page: "https://example.com/marketing-roi", impressions: 920, clicks: 31, position: 8.4 },
    { query: "warehouse marketing analytics", page: "https://example.com/warehouse-analytics", impressions: 680, clicks: 18, position: 12.7 },
    { query: "seo content roi measurement", page: "https://example.com/seo-roi", impressions: 410, clicks: 24, position: 5.9 },
  ];
  for (let day = 29; day >= 0; day -= 1) {
    const date = addUtcDays(end, -day);
    seoTopics.forEach((topic, index) => {
      const wave = 0.88 + 0.16 * Math.sin((day + index * 4) / 5);
      const impressions = Math.round(topic.impressions * wave);
      const clicks = Math.max(1, Math.round(topic.clicks * wave));
      seoMetricRows.push({
        workspaceId,
        connectionId: searchConsoleConnectionId,
        date,
        query: topic.query,
        page: topic.page,
        country: "ALL",
        device: "ALL",
        impressions,
        clicks,
        position: (topic.position + 0.5 * Math.cos(day / 4 + index)).toFixed(3),
        conversions: index === 2 ? Math.max(0, Math.round(clicks * 0.08)).toFixed(2) : "0",
        revenue: index === 2 ? (clicks * 3.2).toFixed(2) : "0",
        source: "demo",
      });
    });
  }
  await db.insert(seoMetricsDaily).values(seoMetricRows);
  const hasIndependentSeoReviewer = owner.id !== growth.id;
  const [seoProject] = await db.insert(seoProjects).values([
    {
      workspaceId,
      ownerId: growth.id,
      createdBy: growth.id,
      reviewedBy: hasIndependentSeoReviewer ? owner.id : null,
      title: "Synthetic sample · Measure SEO content ROI without guessing",
      targetQuery: "seo content roi measurement",
      targetPage: "https://example.com/seo-roi",
      audience: "Marketing operators who need to connect search content to warehouse revenue and production cost.",
      searchIntent: "informational",
      status: hasIndependentSeoReviewer ? "published" : "in_review",
      brief: { seeded: true, notice: "Synthetic demonstration brief; no Kimi or Firecrawl call was made.", sections: ["Search Console facts", "Warehouse outcomes", "Content cost and return"] },
      draft: "Synthetic demonstration draft. Use Search Console for impressions, clicks and impression-weighted position; use warehouse outcomes for conversions and revenue. Content ROI is (revenue − cost) / cost, with a null result when cost is zero.",
      publishedAt: hasIndependentSeoReviewer ? new Date() : null,
    },
    {
      workspaceId,
      ownerId: growth.id,
      createdBy: growth.id,
      title: "Synthetic sample · Warehouse-backed marketing analytics",
      targetQuery: "warehouse marketing analytics",
      targetPage: "https://example.com/warehouse-analytics",
      audience: "Growth teams comparing platform reports with finance-ready outcomes.",
      searchIntent: "commercial",
      status: "draft",
      brief: { seeded: true, notice: "Synthetic demonstration project; no external research or AI generation has run." },
      draft: "A human-editable sample draft. Generate a fresh Kimi brief in an authenticated workspace to create real provider-backed output.",
    },
  ]).returning();
  if (seoProject) {
    await db.insert(seoCostEvents).values({
      workspaceId,
      projectId: seoProject.id,
      externalEventId: `sample-seo-cost-${workspaceId}`,
      date: addUtcDays(end, -1),
      provider: "Synthetic editorial allocation",
      category: "content",
      amount: "180",
    });
  }

  const [videoProject] = await db.insert(videoProjects).values([
    {
      workspaceId,
      ownerId: creative.id,
      createdBy: creative.id,
      reviewedBy: hasIndependentCreativeReviewer ? owner.id : null,
      title: "Synthetic sample · From reporting rescue post to video",
      sourceContent: "Your Monday report should not take Monday. Bring spend, warehouse revenue, owner contribution and content cost into one review.",
      aspectRatio: "9:16",
      status: hasIndependentCreativeReviewer ? "approved" : "in_review",
      rightsStatus: "cleared",
      storyboard: { seeded: true, notice: "Synthetic storyboard; no media provider was called.", scenes: [{ narration: "Your Monday report should not take Monday.", visual: "Original animated calendar and reporting ledger", onScreenText: "One review. Real return." }], rightsNotes: "Original sample copy and abstract visuals only." },
    },
    {
      workspaceId,
      ownerId: creative.id,
      createdBy: creative.id,
      title: "Synthetic sample · UGC transcription checklist",
      sourceContent: "A draft source concept for checking narration, captions, creator rights and source-asset provenance before production.",
      aspectRatio: "9:16",
      status: "draft",
      rightsStatus: "unknown",
      storyboard: { seeded: true, scenes: [] },
    },
  ]).returning();
  if (videoProject) {
    await db.insert(videoProductionRuns).values({
      workspaceId,
      projectId: videoProject.id,
      requestedBy: creative.id,
      stage: "image",
      provider: "kie",
      status: "blocked",
      input: { seeded: true, prompt: "Original abstract reporting ledger" },
      output: { message: "Synthetic blocked-run example. Configure credentials and start a deliberate run; no provider request was made." },
      externalCallMade: false,
      error: "Sample only — provider not configured.",
      idempotencyKey: `sample-video-run-${workspaceId}`,
    });
  }

  const prospectRows = await db.insert(prospects).values([
    { workspaceId, ownerId: growth.id, fullName: "Sample Alex Morgan", headline: "Synthetic operations lead record", profileUrl: "https://example.com/profiles/alex-morgan", company: "Example Retail Co", businessEmail: "alex@example.com", engagementType: "comment", sourceUrl: "https://example.com/engagements/sample-1", permissionBasis: "legitimate_interest", status: "researched", enrichment: { seeded: true, notice: "Synthetic business record; Apollo was not called." } },
    { workspaceId, ownerId: growth.id, fullName: "Sample Priya Shah", headline: "Synthetic ecommerce lead record", profileUrl: "https://example.com/profiles/priya-shah", company: "Example Commerce Ltd", businessEmail: "priya@example.com", engagementType: "manual", sourceUrl: "https://example.com/engagements/sample-2", permissionBasis: "consent", status: "enriched", provider: "manual_sample", enrichment: { seeded: true, companySize: "20–50", notice: "Synthetic demonstration data, not provider enrichment." }, enrichedAt: new Date() },
    { workspaceId, ownerId: growth.id, fullName: "Sample Unsubscribed Contact", headline: "Synthetic suppression example", profileUrl: "https://example.com/profiles/unsubscribed", company: "Example Opt Out", businessEmail: "unsubscribed@example.com", engagementType: "manual", sourceUrl: "https://example.com/engagements/sample-3", permissionBasis: "first_party_business", status: "unsubscribed" },
  ]).returning();
  if (prospectRows[0] && prospectRows[1]) {
    await db.insert(outboundMessages).values([
      { workspaceId, prospectId: prospectRows[0].id, requestedBy: growth.id, subject: "Synthetic sample · Reporting workflow question", body: "This is a seeded draft and has not been sent. Would a warehouse-backed reporting review be useful?\n\nTo opt out, reply unsubscribe.", status: "pending", externalCallMade: false },
      { workspaceId, prospectId: prospectRows[1].id, requestedBy: owner.id, subject: "Synthetic sample · Demo follow-up draft", body: "This seeded draft records no external send. It is editable until submitted for independent review.\n\nTo opt out, reply unsubscribe.", status: "draft", externalCallMade: false },
    ]);
  }

  const seededPolicies = await db.insert(decisionPolicies).values(decisionUseCases.map((useCase) => ({
    workspaceId,
    useCase,
    mode: "shadow",
    model: "jev-latest",
    minConfidence: "0.7000",
    config: { seeded: true, notice: "Synthetic shadow policy. No TypeSafe request has been made." },
  }))).returning();
  const engagerPolicy = seededPolicies.find((policy) => policy.useCase === "engager_triage");
  const localServicePolicy = seededPolicies.find((policy) => policy.useCase === "local_service");
  if (engagerPolicy && prospectRows[2]) {
    await db.insert(decisionRuns).values({
      workspaceId,
      policyId: engagerPolicy.id,
      requestedBy: growth.id,
      useCase: "engager_triage",
      subjectType: "prospect",
      subjectId: String(prospectRows[2].id),
      idempotencyKey: `sample-suppressed-decision-${workspaceId}`,
      stateHash: "0".repeat(64),
      status: "blocked",
      mode: "shadow",
      requestedModel: "jev-latest",
      questionSetVersion: 1,
      minConfidence: "0.7000",
      externalCallMade: false,
      deterministicResult: { seeded: true, route: "suppressed", suppressionChecked: true, actionExecuted: false },
      error: "Synthetic blocked example: suppression matched before TypeSafe. No provider request was made and no tokens were consumed.",
      completedAt: new Date(),
    });
  }
  if (localServicePolicy) {
    const [sampleServiceRun] = await db.insert(decisionRuns).values({
      workspaceId,
      policyId: localServicePolicy.id,
      requestedBy: growth.id,
      useCase: "local_service",
      subjectType: "service_request",
      subjectId: `sample-service-${workspaceId}`,
      idempotencyKey: `sample-service-decision-${workspaceId}`,
      stateHash: "1".repeat(64),
      status: "blocked",
      mode: "shadow",
      requestedModel: "jev-latest",
      questionSetVersion: 1,
      minConfidence: "0.7000",
      externalCallMade: false,
      deterministicResult: { seeded: true, quote: null, actionExecuted: false },
      error: "Synthetic blocked example: configure TypeSafe and run deliberately. No quote or provider response is claimed.",
      completedAt: new Date(),
    }).returning();
    if (sampleServiceRun) await db.insert(serviceRequests).values({
      workspaceId,
      decisionRunId: sampleServiceRun.id,
      requestedBy: growth.id,
      requestText: "Synthetic sample service request; no external decision was made.",
      zone: "central",
      requestedHours: "1.00",
      urgent: false,
      status: "blocked",
      idempotencyKey: `sample-service-request-${workspaceId}`,
    });
  }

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
