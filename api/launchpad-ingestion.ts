import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  campaigns,
  marketProfiles,
  offlineSales,
  paymentSettlements,
} from "@db/pg-schema";
import type { MarketProfile } from "@db/pg-schema";
import type { LaunchpadSaleInput, LaunchpadSettlementInput } from "@contracts/launchpad";
import { toDateString } from "@contracts/analytics";
import { getDomainBlueprint } from "@contracts/market-catalog";
import { getDb } from "./queries/connection";

export async function requireMarketProfile(workspaceId: number, profileId: number): Promise<MarketProfile> {
  const profile = await getDb().query.marketProfiles.findFirst({
    where: and(eq(marketProfiles.workspaceId, workspaceId), eq(marketProfiles.id, profileId)),
  });
  if (!profile) throw new TRPCError({ code: "NOT_FOUND", message: "Market playbook activation not found in this workspace" });
  if (!getDomainBlueprint(profile.countryCode, profile.domainId)) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This activated catalog version is no longer available" });
  }
  if (profile.status !== "active") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Reactivate this market playbook before changing its ledger" });
  return profile;
}

async function requireCampaign(workspaceId: number, campaignId: number | null) {
  if (campaignId === null) return;
  const campaign = await getDb().query.campaigns.findFirst({
    where: and(eq(campaigns.workspaceId, workspaceId), eq(campaigns.id, campaignId)),
  });
  if (!campaign) throw new TRPCError({ code: "BAD_REQUEST", message: `Campaign ${campaignId} does not belong to this workspace` });
}

function ensureNotFuture(date: string) {
  if (date > toDateString(new Date())) throw new TRPCError({ code: "BAD_REQUEST", message: "Future-dated sales and settlements are not accepted" });
}

function sameSale(existing: typeof offlineSales.$inferSelect, input: LaunchpadSaleInput, profile: MarketProfile, source: "manual" | "csv" | "stripe") {
  return existing.saleDate === input.saleDate
    && existing.amountMinor === input.amountMinor
    && existing.currency === profile.currency
    && existing.paymentMethod === input.paymentMethod
    && existing.paymentReference === input.paymentReference
    && existing.customerReference === input.customerReference
    && existing.campaignId === input.campaignId
    && existing.description === input.description
    && existing.source === source;
}

export async function insertLaunchpadSale(
  profile: MarketProfile,
  input: LaunchpadSaleInput,
  source: "manual" | "csv" | "stripe",
): Promise<{ id: number; reused: boolean }> {
  ensureNotFuture(input.saleDate);
  if (input.currency !== profile.currency) throw new TRPCError({ code: "BAD_REQUEST", message: `Sales for this playbook must be ${profile.currency}; no FX conversion is performed` });
  await requireCampaign(profile.workspaceId, input.campaignId);
  const db = getDb();
  if (input.paymentReference) {
    const paymentOwner = await db.query.offlineSales.findFirst({
      where: and(eq(offlineSales.workspaceId, profile.workspaceId), eq(offlineSales.marketProfileId, profile.id), eq(offlineSales.paymentReference, input.paymentReference)),
    });
    if (paymentOwner && paymentOwner.saleReference !== input.saleReference) {
      throw new TRPCError({ code: "CONFLICT", message: `Payment reference ${input.paymentReference} is already attached to sale ${paymentOwner.saleReference}` });
    }
  }
  const inserted = await db.insert(offlineSales).values({
    workspaceId: profile.workspaceId,
    marketProfileId: profile.id,
    campaignId: input.campaignId,
    saleReference: input.saleReference,
    saleDate: input.saleDate,
    amountMinor: input.amountMinor,
    currency: profile.currency,
    paymentMethod: input.paymentMethod,
    paymentReference: input.paymentReference,
    customerReference: input.customerReference,
    description: input.description,
    source,
    settlementStatus: input.paymentMethod === "cash" ? "not_required" : "pending",
  }).onConflictDoNothing({
    target: [offlineSales.workspaceId, offlineSales.marketProfileId, offlineSales.saleReference],
  }).returning();
  if (inserted[0]) return { id: inserted[0].id, reused: false };
  const existing = await db.query.offlineSales.findFirst({
    where: and(eq(offlineSales.workspaceId, profile.workspaceId), eq(offlineSales.marketProfileId, profile.id), eq(offlineSales.saleReference, input.saleReference)),
  });
  if (!existing) throw new TRPCError({ code: "CONFLICT", message: `Sale ${input.saleReference} conflicts with another ledger row` });
  if (!sameSale(existing, input, profile, source)) throw new TRPCError({ code: "CONFLICT", message: `Sale reference ${input.saleReference} already exists with different details` });
  return { id: existing.id, reused: true };
}

function sameSettlement(existing: typeof paymentSettlements.$inferSelect, input: LaunchpadSettlementInput, profile: MarketProfile, source: "csv" | "seed" | "stripe") {
  return existing.settlementDate === input.settlementDate
    && existing.amountMinor === input.amountMinor
    && existing.feeMinor === input.feeMinor
    && existing.currency === profile.currency
    && existing.provider === input.provider
    && existing.paymentReference === input.paymentReference
    && existing.source === source;
}

export async function insertLaunchpadSettlement(
  profile: MarketProfile,
  input: LaunchpadSettlementInput,
  source: "csv" | "seed" | "stripe" = "csv",
): Promise<{ id: number; reused: boolean }> {
  ensureNotFuture(input.settlementDate);
  if (input.currency !== profile.currency) throw new TRPCError({ code: "BAD_REQUEST", message: `Settlements for this playbook must be ${profile.currency}; no FX conversion is performed` });
  const db = getDb();
  const paymentOwner = await db.query.paymentSettlements.findFirst({
    where: and(eq(paymentSettlements.workspaceId, profile.workspaceId), eq(paymentSettlements.marketProfileId, profile.id), eq(paymentSettlements.paymentReference, input.paymentReference)),
  });
  if (paymentOwner && paymentOwner.settlementReference !== input.settlementReference) {
    throw new TRPCError({ code: "CONFLICT", message: `Payment reference ${input.paymentReference} is already attached to settlement ${paymentOwner.settlementReference}` });
  }
  const inserted = await db.insert(paymentSettlements).values({
    workspaceId: profile.workspaceId,
    marketProfileId: profile.id,
    settlementReference: input.settlementReference,
    settlementDate: input.settlementDate,
    amountMinor: input.amountMinor,
    feeMinor: input.feeMinor,
    currency: profile.currency,
    provider: input.provider,
    paymentReference: input.paymentReference,
    source,
    status: "unmatched",
  }).onConflictDoNothing({
    target: [paymentSettlements.workspaceId, paymentSettlements.marketProfileId, paymentSettlements.settlementReference],
  }).returning();
  if (inserted[0]) return { id: inserted[0].id, reused: false };
  const existing = await db.query.paymentSettlements.findFirst({
    where: and(eq(paymentSettlements.workspaceId, profile.workspaceId), eq(paymentSettlements.marketProfileId, profile.id), eq(paymentSettlements.settlementReference, input.settlementReference)),
  });
  if (!existing) throw new TRPCError({ code: "CONFLICT", message: `Settlement ${input.settlementReference} conflicts with another ledger row` });
  if (!sameSettlement(existing, input, profile, source)) throw new TRPCError({ code: "CONFLICT", message: `Settlement reference ${input.settlementReference} already exists with different details` });
  return { id: existing.id, reused: true };
}

/** Deterministic, code-owned matching: one profile, one currency, one payment reference. */
export async function reconcileMarketProfile(profile: MarketProfile) {
  const db = getDb();
  const [sales, settlements] = await Promise.all([
    db.select().from(offlineSales).where(and(eq(offlineSales.workspaceId, profile.workspaceId), eq(offlineSales.marketProfileId, profile.id))),
    db.select().from(paymentSettlements).where(and(eq(paymentSettlements.workspaceId, profile.workspaceId), eq(paymentSettlements.marketProfileId, profile.id))),
  ]);
  const settlementsByReference = new Map(settlements.map((settlement) => [settlement.paymentReference, settlement]));
  const salesByReference = new Map(sales.filter((sale) => sale.paymentReference).map((sale) => [sale.paymentReference!, sale]));
  const linkedSettlementIds = new Set<number>();
  let matched = 0;
  let mismatched = 0;
  let pending = 0;

  for (const sale of sales) {
    if (sale.paymentMethod === "cash") {
      if (sale.settlementStatus !== "not_required") {
        await db.update(offlineSales).set({ settlementStatus: "not_required", updatedAt: new Date() }).where(eq(offlineSales.id, sale.id));
      }
      continue;
    }
    const settlement = sale.paymentReference ? settlementsByReference.get(sale.paymentReference) : undefined;
    if (!settlement) {
      pending += 1;
      if (sale.settlementStatus !== "pending") await db.update(offlineSales).set({ settlementStatus: "pending", updatedAt: new Date() }).where(eq(offlineSales.id, sale.id));
      continue;
    }
    linkedSettlementIds.add(settlement.id);
    const arithmeticMatches = sale.amountMinor === settlement.amountMinor + settlement.feeMinor && sale.currency === settlement.currency;
    const nextSaleStatus = arithmeticMatches ? "matched" : "mismatch";
    const reason = arithmeticMatches
      ? `Payment reference matched; ${settlement.amountMinor} net minor units + ${settlement.feeMinor} fee = ${sale.amountMinor} gross.`
      : `Payment reference matched, but ${settlement.amountMinor} net minor units + ${settlement.feeMinor} fee does not equal ${sale.amountMinor} gross.`;
    if (arithmeticMatches) matched += 1; else mismatched += 1;
    if (sale.settlementStatus !== nextSaleStatus) {
      await db.update(offlineSales).set({ settlementStatus: nextSaleStatus, updatedAt: new Date() }).where(eq(offlineSales.id, sale.id));
    }
    if (settlement.status !== nextSaleStatus || settlement.saleId !== sale.id || settlement.matchReason !== reason) {
      await db.update(paymentSettlements).set({ status: nextSaleStatus, saleId: sale.id, matchReason: reason, updatedAt: new Date() }).where(eq(paymentSettlements.id, settlement.id));
    }
  }

  let unmatched = 0;
  for (const settlement of settlements) {
    if (linkedSettlementIds.has(settlement.id)) continue;
    const sale = salesByReference.get(settlement.paymentReference);
    // Cash rows cannot carry payment references. Any non-cash sale with this
    // reference was handled above; reaching this branch means no eligible sale.
    if (sale) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Reconciliation encountered an inconsistent payment-reference index" });
    unmatched += 1;
    const reason = "No sale with this payment reference exists in this market profile.";
    if (settlement.status !== "unmatched" || settlement.saleId !== null || settlement.matchReason !== reason) {
      await db.update(paymentSettlements).set({ status: "unmatched", saleId: null, matchReason: reason, updatedAt: new Date() }).where(eq(paymentSettlements.id, settlement.id));
    }
  }
  return { matched, mismatched, pending, unmatched };
}
