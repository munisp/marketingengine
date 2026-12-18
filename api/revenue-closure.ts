import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  connectorRecords,
  revenueStatements,
  statementCollections,
  statementDeliveries,
  statementPaymentLinks,
  type ConnectorRecord,
  type MarketProfile,
} from "@db/pg-schema";
import { toDateString } from "@contracts/analytics";
import { recordAudit } from "./audit";
import { insertLaunchpadSale, insertLaunchpadSettlement, reconcileMarketProfile } from "./launchpad-ingestion";
import { openSecret } from "./credential-vault";
import { requireTenantSecret } from "./providers/tenant";
import { createStripeStatementCheckout, sendStatementEmail } from "./providers/revenue-closure";
import { getDb, withSavepoint } from "./queries/connection";
import { acceptedAgreement, recalculateSaleAssessment, requireReadyProfile } from "./revenue-engine";

type Metadata = Record<string, string>;
type IntentPayload = { status: string; amount: number; amountReceived: number; currency: string; livemode: boolean; simulated: boolean; metadata: Metadata };
type ChargePayload = { status: string; paid: boolean; paymentIntent: string; amount: number; amountCaptured: number; currency: string; livemode: boolean };
type BalancePayload = { status: string; amount: number; net: number; fee: number; currency: string; type: string; source: string | null };

function objectPayload(row: ConnectorRecord): Record<string, unknown> {
  return row.payload && typeof row.payload === "object" ? row.payload : {};
}
function metadata(payload: Record<string, unknown>): Metadata {
  return payload.metadata && typeof payload.metadata === "object" ? payload.metadata as Metadata : {};
}
function integer(value: unknown): value is number { return Number.isSafeInteger(value); }
function positiveMetadataId(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
/**
 * Live Stripe money only, unless MARKETING_ACCEPT_SIMULATED_RECEIPTS=true (dev): then receipts the NewWave Integration
 * Hub marks as simulated also count, and every sale, settlement and collection made from them is labelled SIMULATED.
 * Stripe test-mode objects (livemode false, not simulated) are never accepted.
 */
export function acceptsReceipt(payload: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): boolean {
  return payload.livemode === true || (env.MARKETING_ACCEPT_SIMULATED_RECEIPTS === "true" && payload.simulated === true);
}
const SIMULATED = "SIMULATED (Integration Hub, no real money): ";
function intentPayload(row: ConnectorRecord): IntentPayload | null {
  const payload = objectPayload(row);
  return payload.status === "succeeded" && acceptsReceipt(payload) && integer(payload.amount) && payload.amount > 0 && integer(payload.amountReceived) && payload.amountReceived > 0 && typeof payload.currency === "string"
    ? { status: payload.status, amount: payload.amount, amountReceived: payload.amountReceived, currency: payload.currency, livemode: payload.livemode === true, simulated: payload.simulated === true, metadata: metadata(payload) } : null;
}
function chargePayload(row: ConnectorRecord): ChargePayload | null {
  const payload = objectPayload(row);
  return payload.status === "succeeded" && payload.paid === true && acceptsReceipt(payload) && typeof payload.paymentIntent === "string" && integer(payload.amount) && integer(payload.amountCaptured) && typeof payload.currency === "string"
    ? { status: payload.status, paid: true, paymentIntent: payload.paymentIntent, amount: payload.amount, amountCaptured: payload.amountCaptured, currency: payload.currency, livemode: payload.livemode === true } : null;
}
function balancePayload(row: ConnectorRecord): BalancePayload | null {
  const payload = objectPayload(row);
  return payload.status === "available" && integer(payload.amount) && integer(payload.net) && integer(payload.fee) && payload.fee >= 0 && typeof payload.currency === "string" && typeof payload.type === "string" && (typeof payload.source === "string" || payload.source === null)
    ? { status: payload.status, amount: payload.amount, net: payload.net, fee: payload.fee, currency: payload.currency, type: payload.type, source: payload.source } : null;
}

async function connectorKind(workspaceId: number, kind: string): Promise<ConnectorRecord[]> {
  return getDb().select().from(connectorRecords).where(and(eq(connectorRecords.workspaceId, workspaceId), eq(connectorRecords.recordKind, kind))).orderBy(desc(connectorRecords.sourceCreatedAt)).limit(2000);
}

export async function synchronizeStripeRevenue(profile: MarketProfile, actorId: number) {
  const agreement = await acceptedAgreement(profile.workspaceId, profile.id);
  await requireReadyProfile(profile.workspaceId, profile.id, agreement);
  const intents = await connectorKind(profile.workspaceId, "stripe_payment_intent");
  const charges = await connectorKind(profile.workspaceId, "stripe_charge");
  const balances = await connectorKind(profile.workspaceId, "stripe_balance_transaction");
  const chargeByIntent = new Map<string, { row: ConnectorRecord; payload: ChargePayload }>();
  for (const row of charges) {
    const payload = chargePayload(row);
    if (payload) chargeByIntent.set(payload.paymentIntent, { row, payload });
  }
  const balanceByCharge = new Map<string, { row: ConnectorRecord; payload: BalancePayload }>();
  for (const row of balances) {
    const payload = balancePayload(row);
    if (payload?.source) balanceByCharge.set(payload.source, { row, payload });
  }
  let linked = 0;
  let reused = 0;
  let skipped = 0;
  const reasons = new Set<string>();
  for (const intentRow of intents) {
    const intent = intentPayload(intentRow);
    if (!intent) { skipped += 1; continue; }
    const meta = intent.metadata;
    if (meta.workspace_id !== String(profile.workspaceId) || meta.market_profile_id !== String(profile.id) || !meta.sale_reference || !meta.customer_reference || meta.sale_reference.length > 120 || meta.customer_reference.length > 120 || meta.customer_reference === "not_recorded" || intent.amount !== intent.amountReceived || intent.currency !== profile.currency) {
      skipped += 1; reasons.add("missing_metadata_partial_payment_or_currency_mismatch"); continue;
    }
    const chargeEntry = chargeByIntent.get(intentRow.externalId);
    const charge = chargeEntry?.payload;
    if (!chargeEntry || !charge || charge.amountCaptured !== intent.amountReceived || charge.amount !== intent.amountReceived || charge.currency !== intent.currency) {
      skipped += 1; reasons.add("full_succeeded_charge_required"); continue;
    }
    const balanceEntry = balanceByCharge.get(chargeEntry.row.externalId);
    const balance = balanceEntry?.payload;
    if (!balanceEntry || !balance || balance.type !== "charge" || balance.amount <= 0 || balance.currency !== intent.currency) {
      skipped += 1; reasons.add("available_balance_transaction_required"); continue;
    }
    const campaignId = positiveMetadataId(meta.campaign_id);
    const sale = await insertLaunchpadSale(profile, {
      saleReference: meta.sale_reference,
      saleDate: toDateString(intentRow.sourceCreatedAt ?? new Date()),
      amountMinor: intent.amountReceived,
      currency: intent.currency,
      paymentMethod: "stripe",
      paymentReference: chargeEntry.row.externalId,
      customerReference: meta.customer_reference,
      campaignId,
      description: `${intent.simulated ? SIMULATED : ""}Stripe PaymentIntent ${intentRow.externalId}; source-normalized and fully captured`,
    }, "stripe");
    const settlement = await insertLaunchpadSettlement(profile, {
      settlementReference: balanceEntry.row.externalId,
      settlementDate: toDateString(balanceEntry.row.sourceCreatedAt ?? new Date()),
      amountMinor: balance.net,
      feeMinor: balance.fee,
      currency: balance.currency,
      provider: "stripe",
      paymentReference: chargeEntry.row.externalId,
    }, "stripe");
    await reconcileMarketProfile(profile);
    const enquiryId = positiveMetadataId(meta.enquiry_id);
    await recalculateSaleAssessment({ profile, saleId: sale.id, actorId, enquiryId });
    linked += 1;
    if (sale.reused && settlement.reused) reused += 1;
  }
  await recordAudit({ workspaceId: profile.workspaceId, actorId, action: "revenue.stripe_sales_reconciled", entityType: "market_profile", entityId: profile.id, metadata: { linked, reused, skipped, reasons: [...reasons], eligibleRevenueNotAssumed: true } });
  return { linked, reused, skipped, reasons: [...reasons], message: "Normalized Stripe rows were reconciled without double-counting. Eligibility still depends on the linked enquiry, agreement, attribution window, and full-collection arithmetic." };
}

export async function statementClosureOverview(workspaceId: number, profileId: number) {
  const db = getDb();
  const statements = await db.select().from(revenueStatements).where(and(eq(revenueStatements.workspaceId, workspaceId), eq(revenueStatements.marketProfileId, profileId))).orderBy(desc(revenueStatements.issuedAt)).limit(100);
  const collections = await db.select().from(statementCollections).where(eq(statementCollections.workspaceId, workspaceId));
  const links = await db.select().from(statementPaymentLinks).where(eq(statementPaymentLinks.workspaceId, workspaceId));
  const deliveries = await db.select().from(statementDeliveries).where(eq(statementDeliveries.workspaceId, workspaceId));
  const statementIds = new Set(statements.map((statement) => statement.id));
  const rows = statements.map((statement) => {
    const receipts = collections.filter((row) => row.statementId === statement.id);
    const collectedMinor = receipts.reduce((sum, row) => sum + row.amountMinor, 0);
    const outstandingMinor = Math.max(0, statement.feeMinor - collectedMinor);
    return {
      ...statement,
      collectedMinor,
      outstandingMinor,
      overdue: statement.dueAt !== null && statement.dueAt < new Date() && outstandingMinor > 0 && statement.status !== "void",
      receipts,
      paymentLinks: links.filter((row) => row.statementId === statement.id),
      deliveries: deliveries.filter((row) => row.statementId === statement.id),
    };
  });
  return { statements: rows, ignoredRelatedRows: collections.filter((row) => !statementIds.has(row.statementId)).length };
}

export async function reconcileStatementCollections(workspaceId: number, statementId: number, actorId: number) {
  const db = getDb();
  const statement = await db.query.revenueStatements.findFirst({ where: and(eq(revenueStatements.workspaceId, workspaceId), eq(revenueStatements.id, statementId)) });
  if (!statement) throw new TRPCError({ code: "NOT_FOUND", message: "Statement not found" });
  const intents = await connectorKind(workspaceId, "stripe_payment_intent");
  let added = 0;
  let rejected = 0;
  for (const row of intents) {
    const intent = intentPayload(row);
    if (!intent || intent.metadata.statement_id !== String(statement.id) || intent.metadata.workspace_id !== String(workspaceId) || intent.currency !== statement.currency) continue;
    try {
      const inserted = await db.insert(statementCollections).values({ workspaceId, statementId: statement.id, connectorRecordId: row.id, externalPaymentId: row.externalId, amountMinor: intent.amountReceived, currency: intent.currency, collectedAt: row.sourceCreatedAt ?? new Date() }).onConflictDoNothing({ target: [statementCollections.workspaceId, statementCollections.connectorRecordId] }).returning();
      if (inserted.length) added += 1;
    } catch { rejected += 1; }
  }
  const receipts = await db.select().from(statementCollections).where(and(eq(statementCollections.workspaceId, workspaceId), eq(statementCollections.statementId, statement.id)));
  const collectedMinor = receipts.reduce((sum, row) => sum + row.amountMinor, 0);
  const status = statement.status === "void" || statement.status === "disputed" ? statement.status : statement.feeMinor > 0 && collectedMinor >= statement.feeMinor ? "paid" : collectedMinor > 0 ? "partially_paid" : "issued";
  const updated = (await db.update(revenueStatements).set({ status, collectionUpdatedAt: new Date() }).where(and(eq(revenueStatements.workspaceId, workspaceId), eq(revenueStatements.id, statement.id))).returning())[0];
  if (status === "paid") await db.update(statementPaymentLinks).set({ status: "completed", completedAt: new Date() }).where(and(eq(statementPaymentLinks.workspaceId, workspaceId), eq(statementPaymentLinks.statementId, statement.id), eq(statementPaymentLinks.status, "accepted")));
  const simulatedReceipts = intents.filter((row) => { const i = intentPayload(row); return i?.simulated && i.metadata.statement_id === String(statement.id); }).length;
  await recordAudit({ workspaceId, actorId, action: "revenue.statement_collections_reconciled", entityType: "revenue_statement", entityId: statement.id, metadata: { added, rejected, collectedMinor, feeMinor: statement.feeMinor, status, manuallyMarkedPaid: false, simulatedReceipts } });
  const what = simulatedReceipts ? `${SIMULATED}Normalized Integration Hub receipts` : "Normalized live Stripe receipts";
  return { statement: updated, collectedMinor, outstandingMinor: Math.max(0, statement.feeMinor - collectedMinor), added, rejected, simulatedReceipts, message: status === "paid" ? `${what} cover the full statement fee.` : "Collection evidence was reconciled; the statement remains outstanding until full coverage." };
}

async function ownedConnection(workspaceId: number, connectionId: number, provider: string) {
  const bundle = await requireTenantSecret(workspaceId, connectionId);
  if (bundle.connection.provider !== provider) throw new TRPCError({ code: "BAD_REQUEST", message: `Choose a ${provider} connection` });
  return { ...bundle, secret: openSecret(bundle.credential.ciphertext, workspaceId, connectionId, bundle.credential.keyVersion) };
}

export async function createStatementPaymentLink(input: { workspaceId: number; statementId: number; connectionId: number; successUrl: string; cancelUrl: string; idempotencyKey: string; actorId: number }) {
  const db = getDb();
  const statement = await db.query.revenueStatements.findFirst({ where: and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.id, input.statementId)) });
  if (!statement || !["issued", "partially_paid"].includes(statement.status)) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Only an issued or partially paid statement can receive a checkout link" });
  const keyed = await db.query.statementPaymentLinks.findFirst({ where: and(eq(statementPaymentLinks.workspaceId, input.workspaceId), eq(statementPaymentLinks.idempotencyKey, input.idempotencyKey)) });
  if (keyed) {
    if (keyed.statementId !== statement.id || keyed.connectionId !== input.connectionId) throw new TRPCError({ code: "CONFLICT", message: "Payment-link idempotency key belongs to another request" });
    return keyed;
  }
  const existing = await db.query.statementPaymentLinks.findFirst({ where: and(eq(statementPaymentLinks.workspaceId, input.workspaceId), eq(statementPaymentLinks.statementId, statement.id), eq(statementPaymentLinks.status, "accepted")) });
  if (existing) return existing;
  const receipts = await db.select().from(statementCollections).where(and(eq(statementCollections.workspaceId, input.workspaceId), eq(statementCollections.statementId, statement.id)));
  const outstanding = statement.feeMinor - receipts.reduce((sum, row) => sum + row.amountMinor, 0);
  if (outstanding <= 0) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The statement has no positive outstanding fee" });
  let externalCallMade = false;
  try {
    const { connection, secret } = await ownedConnection(input.workspaceId, input.connectionId, "stripe");
    const created = await createStripeStatementCheckout({ connection, secret, statement: { ...statement, feeMinor: outstanding }, successUrl: input.successUrl, cancelUrl: input.cancelUrl, onExternalCall: () => { externalCallMade = true; } });
    // In a savepoint: if the database refuses the link, the catch below can still record the failure.
    return await withSavepoint(async () => {
      const saved = (await db.insert(statementPaymentLinks).values({ workspaceId: input.workspaceId, statementId: statement.id, connectionId: connection.id, externalSessionId: created.externalSessionId, paymentUrl: created.paymentUrl, status: "accepted", externalCallMade: true, idempotencyKey: input.idempotencyKey, createdBy: input.actorId }).returning())[0];
      await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "revenue.statement_checkout_accepted", entityType: "revenue_statement", entityId: statement.id, metadata: { externalSessionId: created.externalSessionId, outstandingMinor: outstanding, paymentCompleted: false } });
      return saved;
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Stripe checkout creation failed";
    const saved = (await db.insert(statementPaymentLinks).values({ workspaceId: input.workspaceId, statementId: statement.id, connectionId: input.connectionId, status: "failed", externalCallMade, failureReason: reason.slice(0, 2000), idempotencyKey: input.idempotencyKey, createdBy: input.actorId }).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "revenue.statement_checkout_failed", entityType: "revenue_statement", entityId: statement.id, metadata: { externalCallMade, reason: reason.slice(0, 1000) } });
    return saved;
  }
}

export async function deliverStatement(input: { workspaceId: number; statementId: number; connectionId: number; recipient: string; from: string; kind: "invoice" | "dunning" | "receipt"; idempotencyKey: string; actorId: number }) {
  const db = getDb();
  const statement = await db.query.revenueStatements.findFirst({ where: and(eq(revenueStatements.workspaceId, input.workspaceId), eq(revenueStatements.id, input.statementId)) });
  if (!statement || statement.status === "void") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A void statement cannot be delivered" });
  if (input.kind === "receipt" && statement.status !== "paid") throw new TRPCError({ code: "PRECONDITION_FAILED", message: "A receipt requires verified full collection" });
  if (input.kind === "dunning" && (!statement.dueAt || statement.dueAt >= new Date() || statement.status === "paid")) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Dunning is available only for an overdue unpaid statement" });
  const keyed = await db.query.statementDeliveries.findFirst({ where: and(eq(statementDeliveries.workspaceId, input.workspaceId), eq(statementDeliveries.idempotencyKey, input.idempotencyKey)) });
  if (keyed) {
    if (keyed.statementId !== statement.id || keyed.recipient !== input.recipient || keyed.kind !== input.kind) throw new TRPCError({ code: "CONFLICT", message: "Delivery idempotency key belongs to another request" });
    return keyed;
  }
  const link = await db.query.statementPaymentLinks.findFirst({ where: and(eq(statementPaymentLinks.workspaceId, input.workspaceId), eq(statementPaymentLinks.statementId, statement.id), eq(statementPaymentLinks.status, "accepted")) });
  let externalCallMade = false;
  try {
    const { connection, secret } = await ownedConnection(input.workspaceId, input.connectionId, "resend");
    const sent = await sendStatementEmail({ secret, from: input.from, recipient: input.recipient, statementReference: statement.statementReference, feeMinor: statement.feeMinor, currency: statement.currency, kind: input.kind, paymentUrl: link?.paymentUrl ?? undefined, onExternalCall: () => { externalCallMade = true; } });
    const saved = (await db.insert(statementDeliveries).values({ workspaceId: input.workspaceId, statementId: statement.id, connectionId: connection.id, kind: input.kind, recipient: input.recipient, providerMessageId: sent.providerMessageId, status: "accepted", externalCallMade: true, idempotencyKey: input.idempotencyKey, createdBy: input.actorId }).returning())[0];
    await recordAudit({ workspaceId: input.workspaceId, actorId: input.actorId, action: "revenue.statement_delivery_accepted", entityType: "revenue_statement", entityId: statement.id, metadata: { kind: input.kind, providerMessageId: sent.providerMessageId, delivered: false, opened: false } });
    return saved;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Statement delivery failed";
    const saved = (await db.insert(statementDeliveries).values({ workspaceId: input.workspaceId, statementId: statement.id, connectionId: input.connectionId, kind: input.kind, recipient: input.recipient, status: "failed", externalCallMade, failureReason: reason.slice(0, 2000), idempotencyKey: input.idempotencyKey, createdBy: input.actorId }).returning())[0];
    return saved;
  }
}
