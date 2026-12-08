import { createHash } from "node:crypto";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  campaigns,
  customerHandoffs,
  marketProfiles,
  offlineSales,
  offlineSyncReceipts,
  paymentSettlements,
} from "@db/pg-schema";
import {
  amountToMinor,
  fillHandoffTemplate,
  handoffPlaceholders,
  unknownHandoffPlaceholders,
  normalizePhone,
  parseSalesCsv,
  parseSettlementsCsv,
  paymentMethods,
  whatsappHandoffUrl,
  type LaunchpadListView,
  type LaunchpadSummary,
} from "@contracts/launchpad";
import { getDomainBlueprint, getMarketBlueprint } from "@contracts/market-catalog";
import {
  advertisingPlatforms,
  draftPlanView,
  getGrowthStep,
  mailingListGuide,
  recommendedAdvertisingGuides,
  recommendedGrowthGuides,
  type DraftAdPlan,
} from "@contracts/growth-catalog";
import { authedQuery, createRouter, publicQuery } from "./middleware";
import { assertUser, assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";
import {
  insertLaunchpadSale,
  insertLaunchpadSettlement,
  reconcileMarketProfile,
  requireMarketProfile,
} from "./launchpad-ingestion";

const workspaceInput = z.object({ workspaceId: z.number().int().positive() });
const countryCode = z.string().regex(/^[A-Za-z]{2}$/).transform((value) => value.toUpperCase());
const domainId = z.string().regex(/^[a-z][a-z0-9_]*$/).max(64);
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const profileInput = workspaceInput.extend({ profileId: z.number().int().positive() });
const selectorInput = workspaceInput.extend({ countryCode, domainId });

function requireDomain(country: string, domain: string) {
  const market = getMarketBlueprint(country);
  const blueprint = getDomainBlueprint(country, domain);
  if (!market || !blueprint) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a supported country and business category from the catalog" });
  return { market, blueprint };
}

function emptySummary(currency: string, checklistTotal: number): LaunchpadSummary {
  return {
    currency,
    saleCount: 0,
    recordedSalesMinor: 0,
    campaignSalesMinor: 0,
    matchedSettlementMinor: 0,
    providerFeesMinor: 0,
    pendingSalesMinor: 0,
    mismatchSalesMinor: 0,
    exceptionCount: 0,
    handoffsPrepared: 0,
    handoffLinksClicked: 0,
    checklistCompleted: 0,
    checklistTotal,
    roas: null,
  };
}

function handoffView(handoff: typeof customerHandoffs.$inferSelect) {
  return { ...handoff, handoffUrl: whatsappHandoffUrl(handoff.phoneE164, handoff.message) };
}

const externalBoundaries = {
  livePaymentSync: false,
  whatsappDelivery: false,
  fxConversion: false,
  externalAccountsConnected: false,
  externalCampaignsCreated: false,
  performanceGuaranteed: false,
} as const;

function growthCatalog(blueprint: ReturnType<typeof requireDomain>["blueprint"]) {
  return {
    guides: recommendedGrowthGuides(blueprint),
    advertising: recommendedAdvertisingGuides(blueprint),
    mailingList: mailingListGuide,
  };
}

export const launchpadRouter = createRouter({
  list: publicQuery.input(selectorInput.extend({
    start: calendarDate,
    end: calendarDate,
    lite: z.boolean().optional(),
  })).query(async ({ ctx, input }): Promise<LaunchpadListView> => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    if (input.start > input.end) throw new TRPCError({ code: "BAD_REQUEST", message: "The reporting start date must not be after the end date" });
    const { market, blueprint } = requireDomain(input.countryCode, input.domainId);
    const db = getDb();
    const [profiles, campaignRows] = await Promise.all([
      db.select().from(marketProfiles).where(eq(marketProfiles.workspaceId, input.workspaceId)).orderBy(marketProfiles.countryCode, marketProfiles.domainId),
      db.select({ id: campaigns.id, name: campaigns.name, channel: campaigns.channel }).from(campaigns).where(eq(campaigns.workspaceId, input.workspaceId)).orderBy(campaigns.name).limit(100),
    ]);
    const profile = profiles.find((row) => row.countryCode === input.countryCode && row.domainId === input.domainId) ?? null;
    if (!profile) {
      return {
        profile: null,
        profiles,
        campaigns: campaignRows,
        sales: [],
        settlements: [],
        handoffs: [],
        summary: emptySummary(market.currency, blueprint.setup.length),
        liteMode: input.lite ?? false,
        growth: { ...growthCatalog(blueprint), plans: [] },
        external: externalBoundaries,
      };
    }
    const liteMode = input.lite ?? profile.liteMode;
    const saleFilter = and(
      eq(offlineSales.workspaceId, input.workspaceId),
      eq(offlineSales.marketProfileId, profile.id),
      gte(offlineSales.saleDate, input.start),
      lte(offlineSales.saleDate, input.end),
    );
    const settlementFilter = and(
      eq(paymentSettlements.workspaceId, input.workspaceId),
      eq(paymentSettlements.marketProfileId, profile.id),
      gte(paymentSettlements.settlementDate, input.start),
      lte(paymentSettlements.settlementDate, input.end),
    );
    const [sales, settlements, handoffs] = await Promise.all([
      db.select().from(offlineSales).where(saleFilter).orderBy(desc(offlineSales.saleDate), desc(offlineSales.id)),
      db.select().from(paymentSettlements).where(settlementFilter).orderBy(desc(paymentSettlements.settlementDate), desc(paymentSettlements.id)),
      db.select().from(customerHandoffs).where(and(eq(customerHandoffs.workspaceId, input.workspaceId), eq(customerHandoffs.marketProfileId, profile.id))).orderBy(desc(customerHandoffs.createdAt)),
    ]);
    const validStepIds = new Set(blueprint.setup.map((step) => step.id));
    const summary: LaunchpadSummary = {
      ...emptySummary(profile.currency, blueprint.setup.length),
      saleCount: sales.length,
      recordedSalesMinor: sales.reduce((total, sale) => total + sale.amountMinor, 0),
      campaignSalesMinor: sales.filter((sale) => sale.campaignId !== null).reduce((total, sale) => total + sale.amountMinor, 0),
      matchedSettlementMinor: settlements.filter((row) => row.status === "matched").reduce((total, row) => total + row.amountMinor, 0),
      providerFeesMinor: settlements.reduce((total, row) => total + row.feeMinor, 0),
      pendingSalesMinor: sales.filter((row) => row.settlementStatus === "pending").reduce((total, row) => total + row.amountMinor, 0),
      mismatchSalesMinor: sales.filter((row) => row.settlementStatus === "mismatch").reduce((total, row) => total + row.amountMinor, 0),
      exceptionCount: sales.filter((row) => row.settlementStatus === "mismatch").length + settlements.filter((row) => row.status !== "matched").length,
      handoffsPrepared: handoffs.length,
      handoffLinksClicked: handoffs.filter((row) => row.status === "link_clicked").length,
      checklistCompleted: Object.entries(profile.checklist).filter(([key, complete]) => validStepIds.has(key) && complete).length,
    };
    const growth = growthCatalog(blueprint);
    const plans = growth.advertising.flatMap((guide) => {
      const plan = profile.growthPlans[guide.platform];
      return plan ? [draftPlanView(plan)] : [];
    });
    return {
      profile,
      profiles,
      campaigns: campaignRows.slice(0, liteMode ? 10 : 100),
      sales: sales.slice(0, liteMode ? 5 : 25),
      settlements: settlements.slice(0, liteMode ? 5 : 25),
      handoffs: handoffs.slice(0, liteMode ? 5 : 25).map(handoffView),
      summary,
      liteMode,
      growth: { ...growth, plans },
      external: externalBoundaries,
    };
  }),

  activate: authedQuery.input(selectorInput.extend({
    businessName: z.string().trim().min(2).max(160),
    location: z.string().trim().min(2).max(160),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const { market, blueprint } = requireDomain(input.countryCode, input.domainId);
    const [profile] = await getDb().insert(marketProfiles).values({
      workspaceId: input.workspaceId,
      countryCode: market.code,
      domainId: blueprint.id,
      currency: market.currency,
      businessName: input.businessName,
      location: input.location,
    }).onConflictDoUpdate({
      target: [marketProfiles.workspaceId, marketProfiles.countryCode, marketProfiles.domainId],
      set: { businessName: input.businessName, location: input.location, status: "active", updatedAt: new Date() },
    }).returning();
    if (!profile) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The playbook could not be activated" });
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.activated", entityType: "market_profile", entityId: profile.id, metadata: { countryCode: market.code, domainId: blueprint.id, currency: market.currency } });
    return { id: profile.id, currency: profile.currency };
  }),

  setChecklistStep: authedQuery.input(profileInput.extend({
    stepId: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100),
    completed: z.boolean(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const blueprint = getDomainBlueprint(profile.countryCode, profile.domainId)!;
    const isCoreStep = blueprint.setup.some((step) => step.id === input.stepId);
    if (!isCoreStep && !getGrowthStep(input.stepId, blueprint)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Checklist step is not part of this business or recommended growth playbook" });
    }
    const checklist = { ...profile.checklist, [input.stepId]: input.completed };
    await getDb().update(marketProfiles).set({ checklist, updatedAt: new Date() }).where(and(eq(marketProfiles.workspaceId, input.workspaceId), eq(marketProfiles.id, profile.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.checklist_updated", entityType: "market_profile", entityId: profile.id, metadata: { stepId: input.stepId, completed: input.completed } });
    return { checklist };
  }),

  setHandoffTemplate: authedQuery.input(profileInput.extend({
    // null goes back to the category's default message
    template: z.string().trim().min(20).max(1000).nullable(),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    if (input.template !== null) {
      const unknown = unknownHandoffPlaceholders(input.template);
      if (unknown.length) throw new TRPCError({ code: "BAD_REQUEST", message: `The message uses ${unknown.map((key) => `{{${key}}}`).join(", ")}, which the app can't fill in. Use only ${handoffPlaceholders.map((key) => `{{${key}}}`).join(", ")}.` });
    }
    await getDb().update(marketProfiles).set({ handoffTemplate: input.template, updatedAt: new Date() }).where(and(eq(marketProfiles.workspaceId, input.workspaceId), eq(marketProfiles.id, profile.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.handoff_template_updated", entityType: "market_profile", entityId: profile.id, metadata: { customised: input.template !== null } });
    return { handoffTemplate: input.template };
  }),

  setLiteMode: authedQuery.input(profileInput.extend({ enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    await getDb().update(marketProfiles).set({ liteMode: input.enabled, updatedAt: new Date() }).where(and(eq(marketProfiles.workspaceId, input.workspaceId), eq(marketProfiles.id, profile.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.lite_mode_updated", entityType: "market_profile", entityId: profile.id, metadata: { enabled: input.enabled } });
    return { enabled: input.enabled };
  }),

  saveAdPlan: authedQuery.input(profileInput.extend({
    platform: z.enum(advertisingPlatforms),
    objective: z.enum(["enquiries", "website_visits", "sales", "awareness"]),
    offer: z.string().trim().min(10).max(1000),
    audience: z.string().trim().min(10).max(1000),
    locations: z.string().trim().min(2).max(500),
    startDate: calendarDate,
    schedule: z.string().trim().min(10).max(500),
    responseCapacity: z.string().trim().min(10).max(500),
    creative: z.string().trim().min(20).max(2000),
    callToAction: z.string().trim().min(2).max(120),
    destinationUrl: z.string().trim().url().max(1000).optional().or(z.literal("")),
    dailyBudget: z.string().trim().max(40),
    durationDays: z.number().int().min(1).max(90),
    contributionPerSale: z.string().trim().max(40).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const blueprint = getDomainBlueprint(profile.countryCode, profile.domainId)!;
    if (!recommendedAdvertisingGuides(blueprint).some((guide) => guide.platform === input.platform)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "This advertising channel is not recommended for the active category" });
    }
    let dailyBudgetMinor: number;
    let contributionPerSaleMinor: number | null = null;
    try {
      dailyBudgetMinor = amountToMinor(input.dailyBudget, "daily budget");
      if (dailyBudgetMinor > 100_000_000_000) throw new Error("daily budget is outside the supported planning range");
      if (input.contributionPerSale) contributionPerSaleMinor = amountToMinor(input.contributionPerSale, "contribution per completed sale");
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid planning amount" });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) || Number.isNaN(Date.parse(`${input.startDate}T00:00:00.000Z`)) || new Date(`${input.startDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== input.startDate) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Start date must be a valid calendar date" });
    }
    const plan: DraftAdPlan = {
      platform: input.platform,
      objective: input.objective,
      offer: input.offer,
      audience: input.audience,
      locations: input.locations,
      startDate: input.startDate,
      schedule: input.schedule,
      responseCapacity: input.responseCapacity,
      creative: input.creative,
      callToAction: input.callToAction,
      destinationUrl: input.destinationUrl || null,
      dailyBudgetMinor,
      durationDays: input.durationDays,
      contributionPerSaleMinor,
      currency: profile.currency,
      status: "draft",
      externalCampaignCreated: false,
      updatedAt: new Date().toISOString(),
    };
    const growthPlans = { ...profile.growthPlans, [input.platform]: plan };
    await getDb().update(marketProfiles).set({ growthPlans, updatedAt: new Date() }).where(and(eq(marketProfiles.workspaceId, input.workspaceId), eq(marketProfiles.id, profile.id)));
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.ad_draft_saved", entityType: "market_profile", entityId: profile.id, metadata: { platform: input.platform, currency: profile.currency, dailyBudgetMinor, durationDays: input.durationDays, externalCampaignCreated: false } });
    return { plan: draftPlanView(plan), externalCampaignCreated: false as const };
  }),

  recordSale: authedQuery.input(profileInput.extend({
    saleReference: z.string().trim().min(1).max(120),
    saleDate: calendarDate,
    amount: z.string().trim().max(40),
    paymentMethod: z.enum(paymentMethods),
    paymentReference: z.string().trim().max(160).optional().or(z.literal("")),
    customerReference: z.string().trim().max(120).optional().or(z.literal("")),
    campaignId: z.number().int().positive().nullable().default(null),
    description: z.string().trim().max(500).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const market = getMarketBlueprint(profile.countryCode)!;
    if (!market.paymentMethods.includes(input.paymentMethod)) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.paymentMethod} is not configured for ${market.name}` });
    if (input.paymentMethod === "cash" && input.paymentReference) throw new TRPCError({ code: "BAD_REQUEST", message: "Cash sales must not have a payment reference" });
    let amountMinor: number;
    try { amountMinor = amountToMinor(input.amount); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid sale amount" }); }
    const result = await insertLaunchpadSale(profile, {
      saleReference: input.saleReference,
      saleDate: input.saleDate,
      amountMinor,
      currency: profile.currency,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference || null,
      customerReference: input.customerReference || "not_recorded",
      campaignId: input.campaignId,
      description: input.description,
    }, "manual");
    await reconcileMarketProfile(profile);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.sale_recorded", entityType: "offline_sale", entityId: result.id, metadata: { reused: result.reused, source: "manual", currency: profile.currency } });
    return result;
  }),

  offlineReceipts: publicQuery.input(profileInput).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    await requireMarketProfile(input.workspaceId, input.profileId);
    return getDb().select().from(offlineSyncReceipts).where(and(
      eq(offlineSyncReceipts.workspaceId, input.workspaceId),
      eq(offlineSyncReceipts.marketProfileId, input.profileId),
    )).orderBy(desc(offlineSyncReceipts.createdAt), desc(offlineSyncReceipts.id)).limit(50);
  }),

  syncOfflineSale: authedQuery.input(profileInput.extend({
    clientDraftId: z.string().uuid(),
    saleReference: z.string().trim().min(1).max(120),
    saleDate: calendarDate,
    amount: z.string().trim().max(40),
    paymentMethod: z.enum(paymentMethods),
    paymentReference: z.string().trim().max(160).optional().or(z.literal("")),
    customerReference: z.string().trim().max(120).optional().or(z.literal("")),
    campaignId: z.number().int().positive().nullable().default(null),
    description: z.string().trim().max(500).default(""),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const db = getDb();
    await db.execute(sql`SELECT pg_advisory_xact_lock(${input.workspaceId}, hashtext(${input.clientDraftId}))`);
    const payloadHash = createHash("sha256").update(JSON.stringify({
      profileId: input.profileId,
      saleReference: input.saleReference,
      saleDate: input.saleDate,
      amount: input.amount,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference || null,
      customerReference: input.customerReference || "not_recorded",
      campaignId: input.campaignId,
      description: input.description,
    })).digest("hex");
    const prior = await db.query.offlineSyncReceipts.findFirst({ where: and(
      eq(offlineSyncReceipts.workspaceId, input.workspaceId),
      eq(offlineSyncReceipts.clientDraftId, input.clientDraftId),
    ) });
    if (prior) {
      if (prior.payloadHash !== payloadHash || prior.marketProfileId !== input.profileId) {
        await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.offline_sync_rejected", entityType: "offline_sync_receipt", entityId: prior.id, metadata: { reason: "client_draft_payload_changed", originalPayloadHash: prior.payloadHash, attemptedPayloadHash: payloadHash } });
        return { outcome: "conflict" as const, saleId: null, receiptId: prior.id, detail: "This device draft ID was already used for different content. Keep the draft unresolved and assign a new draft ID after human review." };
      }
      return { outcome: prior.outcome, saleId: prior.saleId, receiptId: prior.id, detail: prior.detail };
    }
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const market = getMarketBlueprint(profile.countryCode)!;
    if (!market.paymentMethods.includes(input.paymentMethod)) throw new TRPCError({ code: "BAD_REQUEST", message: `${input.paymentMethod} is not configured for ${market.name}` });
    if (input.paymentMethod === "cash" && input.paymentReference) throw new TRPCError({ code: "BAD_REQUEST", message: "Cash sales must not have a payment reference" });
    let amountMinor: number;
    try { amountMinor = amountToMinor(input.amount); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid sale amount" }); }
    const saleInput = {
      saleReference: input.saleReference,
      saleDate: input.saleDate,
      amountMinor,
      currency: profile.currency,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference || null,
      customerReference: input.customerReference || "not_recorded",
      campaignId: input.campaignId,
      description: input.description,
    };
    let result: { id: number; reused: boolean } | null = null;
    let conflict: string | null = null;
    try {
      result = await insertLaunchpadSale(profile, saleInput, "manual");
    } catch (error) {
      if (error instanceof TRPCError && error.code === "CONFLICT") conflict = error.message.slice(0, 500);
      else throw error;
    }
    const outcome = conflict ? "conflict" as const : result!.reused ? "reused" as const : "synced" as const;
    const detail = conflict ?? (result!.reused
      ? "The identical server sale already existed; the offline retry did not create a duplicate."
      : "The device draft was synchronized to the server sales ledger.");
    const [receipt] = await db.insert(offlineSyncReceipts).values({
      workspaceId: input.workspaceId,
      marketProfileId: input.profileId,
      clientDraftId: input.clientDraftId,
      payloadHash,
      saleId: result?.id ?? null,
      outcome,
      detail,
      createdBy: ctx.user!.id,
    }).returning();
    if (result) await reconcileMarketProfile(profile);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: conflict ? "launchpad.offline_sync_rejected" : "launchpad.offline_sale_synchronized", entityType: "offline_sync_receipt", entityId: receipt.id, metadata: { outcome, payloadHash, saleId: result?.id ?? null, serverPersisted: Boolean(result) } });
    return { outcome, saleId: result?.id ?? null, receiptId: receipt.id, detail };
  }),

  importSales: authedQuery.input(profileInput.extend({ csv: z.string().min(1).max(5_000_000) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    let rows: ReturnType<typeof parseSalesCsv>;
    try { rows = parseSalesCsv(input.csv, profile.currency); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid sales CSV" }); }
    const market = getMarketBlueprint(profile.countryCode)!;
    let inserted = 0;
    let reused = 0;
    for (const row of rows) {
      if (!market.paymentMethods.includes(row.paymentMethod)) throw new TRPCError({ code: "BAD_REQUEST", message: `${row.paymentMethod} is not configured for ${market.name}` });
      const result = await insertLaunchpadSale(profile, row, "csv");
      if (result.reused) reused += 1; else inserted += 1;
    }
    const reconciliation = await reconcileMarketProfile(profile);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.sales_imported", entityType: "market_profile", entityId: profile.id, metadata: { rows: rows.length, inserted, reused, currency: profile.currency } });
    return { rows: rows.length, inserted, reused, reconciliation };
  }),

  importSettlements: authedQuery.input(profileInput.extend({ csv: z.string().min(1).max(5_000_000) })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    let rows: ReturnType<typeof parseSettlementsCsv>;
    try { rows = parseSettlementsCsv(input.csv, profile.currency); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid settlements CSV" }); }
    let inserted = 0;
    let reused = 0;
    for (const row of rows) {
      const result = await insertLaunchpadSettlement(profile, row);
      if (result.reused) reused += 1; else inserted += 1;
    }
    const reconciliation = await reconcileMarketProfile(profile);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.settlements_imported", entityType: "market_profile", entityId: profile.id, metadata: { rows: rows.length, inserted, reused, currency: profile.currency, reconciliation } });
    return { rows: rows.length, inserted, reused, reconciliation };
  }),

  reconcile: authedQuery.input(profileInput).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const reconciliation = await reconcileMarketProfile(profile);
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.reconciled", entityType: "market_profile", entityId: profile.id, metadata: reconciliation });
    return reconciliation;
  }),

  prepareHandoff: authedQuery.input(profileInput.extend({
    customerName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(8).max(24),
    enquiryContext: z.string().trim().min(2).max(1000),
    contactPermissionConfirmed: z.literal(true),
    idempotencyKey: z.string().trim().min(16).max(255),
  })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const user = assertUser(ctx);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const blueprint = getDomainBlueprint(profile.countryCode, profile.domainId)!;
    let phone: string;
    try { phone = normalizePhone(input.phone); } catch (error) { throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Invalid phone number" }); }
    const message = fillHandoffTemplate(profile.handoffTemplate ?? blueprint.handoffTemplate, {
      customer_name: input.customerName,
      business_name: profile.businessName,
      location: profile.location,
      enquiry: input.enquiryContext,
    });
    const db = getDb();
    const inserted = await db.insert(customerHandoffs).values({
      workspaceId: input.workspaceId,
      marketProfileId: profile.id,
      createdBy: user.id,
      customerName: input.customerName,
      phoneE164: phone,
      enquiryContext: input.enquiryContext,
      message,
      idempotencyKey: input.idempotencyKey,
      externalCallMade: false,
      status: "prepared",
    }).onConflictDoNothing({ target: [customerHandoffs.workspaceId, customerHandoffs.idempotencyKey] }).returning();
    let handoff: typeof customerHandoffs.$inferSelect | undefined = inserted[0];
    if (!handoff) {
      handoff = await db.query.customerHandoffs.findFirst({ where: and(eq(customerHandoffs.workspaceId, input.workspaceId), eq(customerHandoffs.idempotencyKey, input.idempotencyKey)) });
      if (!handoff || handoff.marketProfileId !== profile.id || handoff.phoneE164 !== phone || handoff.message !== message) throw new TRPCError({ code: "CONFLICT", message: "This idempotency key already belongs to a different handoff" });
    }
    if (!handoff) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "The handoff could not be persisted" });
    const savedHandoff = handoff;
    await recordAudit({ workspaceId: input.workspaceId, actorId: user.id, action: "launchpad.handoff_prepared", entityType: "customer_handoff", entityId: savedHandoff.id, metadata: { channel: "whatsapp", externalCallMade: false, reused: !inserted[0] } });
    return { handoff: handoffView(savedHandoff), reused: !inserted[0], externalCallMade: false as const };
  }),

  markLinkClicked: authedQuery.input(profileInput.extend({ handoffId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    await assertWorkspaceWrite(ctx, input.workspaceId);
    const profile = await requireMarketProfile(input.workspaceId, input.profileId);
    const db = getDb();
    const handoff = await db.query.customerHandoffs.findFirst({ where: and(eq(customerHandoffs.workspaceId, input.workspaceId), eq(customerHandoffs.id, input.handoffId), eq(customerHandoffs.marketProfileId, profile.id)) });
    if (!handoff) throw new TRPCError({ code: "NOT_FOUND", message: "Handoff not found in this market playbook" });
    if (handoff.status === "prepared") {
      await db.update(customerHandoffs).set({ status: "link_clicked", linkClickedAt: new Date() }).where(and(eq(customerHandoffs.workspaceId, input.workspaceId), eq(customerHandoffs.id, handoff.id)));
    }
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user!.id, action: "launchpad.handoff_link_clicked", entityType: "customer_handoff", entityId: handoff.id, metadata: { externalCallMade: false, deliveryClaimed: false } });
    return { ok: true, deliveryClaimed: false as const };
  }),
});
