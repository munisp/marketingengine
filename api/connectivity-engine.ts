import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  automationRuns,
  connectorDeadLetters,
  connectorRecords,
  connections,
  creatives,
  notifications,
  scheduledJobs,
  syncRuns,
} from "@db/pg-schema";
import { getAnalytics } from "./analytics";
import { synchronizeHubSpotContacts } from "./crm-synchronization";
import {
  ProviderConfigurationError,
  ProviderRequestError,
  requestProviderJson,
} from "./providers/http";
import { requireTenantSecret } from "./providers/tenant";
import { getDb } from "./queries/connection";
import { generatePerformanceReport, ReportConfigurationError, type ReportStorage } from "./reporting-engine";
import { executeIntelligenceObservation } from "./intelligence-jobs";
import { stripeApiBase } from "./providers/stripe-endpoint";

const MAX_SYNC_PAGES = 5;

type StripeIntent = {
  id?: unknown;
  status?: unknown;
  amount?: unknown;
  amount_received?: unknown;
  currency?: unknown;
  created?: unknown;
  livemode?: unknown;
  metadata?: unknown;
};
type StripeBalance = {
  id?: unknown;
  status?: unknown;
  amount?: unknown;
  net?: unknown;
  fee?: unknown;
  currency?: unknown;
  created?: unknown;
  type?: unknown;
  source?: unknown;
  available_on?: unknown;
};
type StripeCharge = {
  id?: unknown;
  status?: unknown;
  paid?: unknown;
  payment_intent?: unknown;
  amount?: unknown;
  amount_captured?: unknown;
  currency?: unknown;
  created?: unknown;
  livemode?: unknown;
  metadata?: unknown;
};
type StripeList<T> = { data?: T[]; has_more?: boolean };

function payloadHash(payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function stripeMetadata(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const allowed = new Set([
    "statement_id",
    "statement_reference",
    "workspace_id",
    "market_profile_id",
    "sale_reference",
    "customer_reference",
    "enquiry_id",
    "campaign_id",
  ]);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key, item]) => allowed.has(key) && typeof item === "string")
      .map(([key, item]) => [key, String(item).slice(0, 255)])
  );
}

function normalizeStripeIntent(row: StripeIntent) {
  if (
    typeof row.id !== "string" ||
    !/^pi_[A-Za-z0-9_]+$/.test(row.id) ||
    typeof row.status !== "string" ||
    !Number.isSafeInteger(row.amount) ||
    Number(row.amount) < 0 ||
    typeof row.currency !== "string" ||
    !/^[a-z]{3}$/.test(row.currency) ||
    !Number.isSafeInteger(row.created)
  )
    return null;
  return {
    externalId: row.id,
    payload: {
      status: row.status.slice(0, 40),
      amount: row.amount,
      amountReceived: Number.isSafeInteger(row.amount_received)
        ? row.amount_received
        : 0,
      currency: row.currency.toUpperCase(),
      livemode: row.livemode === true,
      // The NewWave Integration Hub marks its objects simulation: true (never real money).
      simulated: (row as { simulation?: unknown }).simulation === true,
      metadata: stripeMetadata(row.metadata),
    } satisfies Record<string, unknown>,
    sourceCreatedAt: new Date(Number(row.created) * 1000),
  };
}

function normalizeStripeCharge(row: StripeCharge) {
  if (
    typeof row.id !== "string" ||
    !/^ch_[A-Za-z0-9_]+$/.test(row.id) ||
    typeof row.payment_intent !== "string" ||
    !/^pi_[A-Za-z0-9_]+$/.test(row.payment_intent) ||
    row.status !== "succeeded" ||
    row.paid !== true ||
    !Number.isSafeInteger(row.amount) ||
    !Number.isSafeInteger(row.amount_captured) ||
    Number(row.amount) < 0 ||
    Number(row.amount_captured) < 0 ||
    typeof row.currency !== "string" ||
    !/^[a-z]{3}$/.test(row.currency) ||
    !Number.isSafeInteger(row.created)
  )
    return null;
  return {
    externalId: row.id,
    payload: {
      status: row.status,
      paid: true,
      paymentIntent: row.payment_intent,
      amount: row.amount,
      amountCaptured: row.amount_captured,
      currency: row.currency.toUpperCase(),
      livemode: row.livemode === true,
      // The NewWave Integration Hub marks its objects simulation: true (never real money).
      simulated: (row as { simulation?: unknown }).simulation === true,
      metadata: stripeMetadata(row.metadata),
    } satisfies Record<string, unknown>,
    sourceCreatedAt: new Date(Number(row.created) * 1000),
  };
}

function normalizeStripeBalance(row: StripeBalance) {
  if (
    typeof row.id !== "string" ||
    !/^txn_[A-Za-z0-9_]+$/.test(row.id) ||
    !Number.isSafeInteger(row.amount) ||
    !Number.isSafeInteger(row.net) ||
    !Number.isSafeInteger(row.fee) ||
    typeof row.currency !== "string" ||
    !/^[a-z]{3}$/.test(row.currency) ||
    !Number.isSafeInteger(row.created) ||
    typeof row.type !== "string"
  )
    return null;
  return {
    externalId: row.id,
    payload: {
      status:
        typeof row.status === "string" ? row.status.slice(0, 30) : "unknown",
      amount: row.amount,
      net: row.net,
      fee: row.fee,
      currency: row.currency.toUpperCase(),
      type: row.type.slice(0, 60),
      source: typeof row.source === "string" ? row.source.slice(0, 255) : null,
      availableOn: Number.isSafeInteger(row.available_on)
        ? Number(row.available_on)
        : null,
    } satisfies Record<string, unknown>,
    sourceCreatedAt: new Date(Number(row.created) * 1000),
  };
}

async function latestCursor(
  workspaceId: number,
  connectionId: number
): Promise<Record<string, unknown>> {
  const latest = await getDb().query.syncRuns.findFirst({
    where: and(
      eq(syncRuns.workspaceId, workspaceId),
      eq(syncRuns.connectionId, connectionId),
      eq(syncRuns.status, "completed")
    ),
    orderBy: desc(syncRuns.completedAt),
  });
  return latest?.cursor ?? {};
}

export type NormalizedConnectorRecord = {
  externalId: string;
  payload: Record<string, unknown>;
  sourceCreatedAt: Date;
};

async function writeConnectorRecord(input: {
  workspaceId: number;
  connectionId: number;
  runId: number;
  recordKind: string;
  normalized: NormalizedConnectorRecord;
}): Promise<boolean> {
  const db = getDb();
  const hash = payloadHash(input.normalized.payload);
  const previousRecord = await db.query.connectorRecords.findFirst({
    where: and(
      eq(connectorRecords.workspaceId, input.workspaceId),
      eq(connectorRecords.connectionId, input.connectionId),
      eq(connectorRecords.recordKind, input.recordKind),
      eq(connectorRecords.externalId, input.normalized.externalId)
    ),
  });
  await db.insert(connectorRecords).values({
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    syncRunId: input.runId,
    recordKind: input.recordKind,
    externalId: input.normalized.externalId,
    payloadHash: hash,
    payload: input.normalized.payload,
    sourceCreatedAt: input.normalized.sourceCreatedAt,
  }).onConflictDoUpdate({
    target: [connectorRecords.workspaceId, connectorRecords.connectionId, connectorRecords.recordKind, connectorRecords.externalId],
    set: { syncRunId: input.runId, payloadHash: hash, payload: input.normalized.payload, sourceCreatedAt: input.normalized.sourceCreatedAt, updatedAt: new Date() },
  });
  return !previousRecord || previousRecord.payloadHash !== hash;
}

function finiteMetric(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function normalizeGa4Row(kind: string, row: unknown): NormalizedConnectorRecord | null {
  if (!row || typeof row !== "object") return null;
  const value = row as { dimensionValues?: Array<{ value?: unknown }>; metricValues?: Array<{ value?: unknown }> };
  const dimensions = value.dimensionValues?.map(item => typeof item.value === "string" ? item.value.slice(0, 2000) : "") ?? [];
  const metrics = value.metricValues?.map(item => finiteMetric(item.value)) ?? [];
  if (!/^\d{8}$/.test(dimensions[0] ?? "") || dimensions.length !== 2 || metrics.length !== 3 || metrics.some(item => item === null)) return null;
  const date = `${dimensions[0].slice(0, 4)}-${dimensions[0].slice(4, 6)}-${dimensions[0].slice(6, 8)}`;
  const sourceCreatedAt = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(sourceCreatedAt.getTime()) || sourceCreatedAt.toISOString().slice(0, 10) !== date) return null;
  const payload = {
    date,
    [kind === "ga4_channel_daily" ? "sourceMedium" : "landingPage"]: dimensions[1],
    sessions: metrics[0], totalUsers: metrics[1], conversions: metrics[2],
  };
  return {
    externalId: createHash("sha256").update(JSON.stringify([kind, ...dimensions])).digest("hex"),
    payload,
    sourceCreatedAt,
  };
}

export function normalizeShopifyOrder(row: unknown): NormalizedConnectorRecord[] {
  if (!row || typeof row !== "object") return [];
  const order = row as Record<string, unknown>;
  if ((typeof order.id !== "number" && typeof order.id !== "string") || typeof order.created_at !== "string" || typeof order.currency !== "string" || !/^[A-Za-z]{3}$/.test(order.currency)) return [];
  const customer = order.customer && typeof order.customer === "object" ? order.customer as Record<string, unknown> : {};
  const base = {
    externalId: String(order.id),
    payload: {
      financialStatus: typeof order.financial_status === "string" ? order.financial_status.slice(0, 40) : null,
      fulfilmentStatus: typeof order.fulfillment_status === "string" ? order.fulfillment_status.slice(0, 40) : null,
      total: typeof order.total_price === "string" ? order.total_price : null,
      subtotal: typeof order.subtotal_price === "string" ? order.subtotal_price : null,
      currency: order.currency.toUpperCase(),
      test: order.test === true,
      cancelledAt: typeof order.cancelled_at === "string" ? order.cancelled_at : null,
      customerId: typeof customer.id === "number" || typeof customer.id === "string" ? String(customer.id) : null,
      updatedAt: typeof order.updated_at === "string" ? order.updated_at : null,
    },
    sourceCreatedAt: new Date(order.created_at),
  };
  if (Number.isNaN(base.sourceCreatedAt.getTime())) return [];
  const refunds = Array.isArray(order.refunds) ? order.refunds.flatMap(refund => {
    if (!refund || typeof refund !== "object") return [];
    const item = refund as Record<string, unknown>;
    if ((typeof item.id !== "number" && typeof item.id !== "string") || typeof item.created_at !== "string") return [];
    const createdAt = new Date(item.created_at);
    if (Number.isNaN(createdAt.getTime())) return [];
    return [{
      externalId: String(item.id),
      payload: { orderId: String(order.id), currency: base.payload.currency, note: typeof item.note === "string" ? item.note.slice(0, 500) : null },
      sourceCreatedAt: createdAt,
    }];
  }) : [];
  return [base, ...refunds];
}

export function ga4IncrementalStart(previous: Record<string, unknown>, now = new Date()): string {
  const priorThrough = typeof previous.ga4Through === "string" && /^\d{4}-\d{2}-\d{2}$/.test(previous.ga4Through) ? previous.ga4Through : null;
  return priorThrough
    ? new Date(Date.parse(`${priorThrough}T00:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10)
    : new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
}

export function shopifyNextPage(link: string, shop: string, status: number): string | null {
  const match = /<([^>]+)>;\s*rel="next"/.exec(link);
  const candidate = match?.[1] ?? null;
  if (!candidate) return null;
  let parsed: URL;
  try { parsed = new URL(candidate); }
  catch { throw new ProviderRequestError("shopify", status, "Shopify returned an invalid pagination link; sync stopped."); }
  if (parsed.protocol !== "https:" || parsed.hostname !== shop.toLowerCase() || parsed.port || !parsed.searchParams.has("page_info"))
    throw new ProviderRequestError("shopify", status, "Shopify returned an unsafe or invalid pagination link; sync stopped.");
  return candidate;
}

export async function synchronizeConnection(input: {
  workspaceId: number;
  connectionId: number;
  mode: "incremental" | "backfill" | "manual";
  idempotencyKey: string;
}) {
  const db = getDb();
  const existing = await db.query.syncRuns.findFirst({
    where: and(
      eq(syncRuns.workspaceId, input.workspaceId),
      eq(syncRuns.idempotencyKey, input.idempotencyKey)
    ),
  });
  if (existing)
    return {
      runId: existing.id,
      status: existing.status,
      rowsRead: existing.rowsRead,
      rowsWritten: existing.rowsWritten,
      externalCallMade: existing.externalCallMade,
      message: existing.message,
      idempotent: true,
    };
  const [run] = await db
    .insert(syncRuns)
    .values({
      workspaceId: input.workspaceId,
      connectionId: input.connectionId,
      status: "running",
      mode: input.mode,
      idempotencyKey: input.idempotencyKey,
    })
    .returning();
  const connection = await db.query.connections.findFirst({
    where: and(
      eq(connections.workspaceId, input.workspaceId),
      eq(connections.id, input.connectionId)
    ),
  });
  if (!connection)
    throw new TRPCError({ code: "NOT_FOUND", message: "Connection not found" });
  let externalCallMade = false;
  try {
    if (!(["stripe", "hubspot", "ga4", "shopify"] as string[]).includes(connection.provider)) {
      const message = `${connection.provider} has no tenant-owned normalization pipeline in this release. No synchronization request was made.`;
      await db
        .update(syncRuns)
        .set({
          status: "blocked",
          message,
          completedAt: new Date(),
          errorCode: "connector_not_implemented",
          externalCallMade: false,
        })
        .where(eq(syncRuns.id, run.id));
      return {
        runId: run.id,
        status: "blocked" as const,
        rowsRead: 0,
        rowsWritten: 0,
        externalCallMade: false,
        message,
        idempotent: false,
      };
    }
    const { secret } = await requireTenantSecret(
      input.workspaceId,
      input.connectionId
    );
    if (connection.provider === "hubspot") {
      if (!secret.accessToken)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "HubSpot requires a tenant-owned access token",
        });
      const result = await synchronizeHubSpotContacts({
        workspaceId: input.workspaceId,
        connection,
        accessToken: secret.accessToken,
        runId: run.id,
        onExternalCall: () => {
          externalCallMade = true;
        },
      });
      await db
        .update(syncRuns)
        .set({
          status: "completed",
          rowsRead: result.rowsRead,
          rowsWritten: result.rowsWritten,
          pagesRead: result.pagesRead,
          sourceRows: null,
          cursor: { hubspotBackfillRemaining: result.backfillRemaining },
          externalCallMade,
          message: result.message,
          completedAt: new Date(),
        })
        .where(eq(syncRuns.id, run.id));
      await db
        .update(connections)
        .set({ status: "connected", lastSyncAt: new Date() })
        .where(
          and(
            eq(connections.workspaceId, input.workspaceId),
            eq(connections.id, input.connectionId)
          )
        );
      return {
        runId: run.id,
        status: "completed" as const,
        rowsRead: result.rowsRead,
        rowsWritten: result.rowsWritten,
        externalCallMade,
        message: result.message,
        idempotent: false,
      };
    }
    if (connection.provider === "ga4" || connection.provider === "shopify") {
      const previous = input.mode === "backfill" ? {} : await latestCursor(input.workspaceId, input.connectionId);
      let rowsRead = 0;
      let rowsWritten = 0;
      let pagesRead = 0;
      let sourceRows: number | null = null;
      let backfillRemaining = false;
      const nextCursor: Record<string, unknown> = {};

      if (connection.provider === "ga4") {
        if (!secret.accessToken || !connection.externalAccountId || !/^\d{1,20}$/.test(connection.externalAccountId))
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "GA4 requires an access token and numeric property ID" });
        const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        const start = ga4IncrementalStart(previous);
        const reports = [
          { kind: "ga4_channel_daily", secondDimension: "sessionSourceMedium" },
          { kind: "ga4_landing_page_daily", secondDimension: "landingPagePlusQueryString" },
        ];
        for (const report of reports) {
          let offset = 0;
          for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
            const result = await requestProviderJson<{
              rows?: unknown[]; rowCount?: number;
            }>({
              provider: "ga4",
              onExternalCall: () => { externalCallMade = true; },
              url: `https://analyticsdata.googleapis.com/v1beta/properties/${connection.externalAccountId}:runReport`,
              method: "POST",
              headers: { authorization: `Bearer ${secret.accessToken}` },
              body: {
                dateRanges: [{ startDate: start, endDate: end }],
                dimensions: [{ name: "date" }, { name: report.secondDimension }],
                metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "conversions" }],
                limit: 1000, offset,
              },
              maxBytes: 8_000_000,
            });
            const rows = Array.isArray(result.rows) ? result.rows : [];
            rowsRead += rows.length;
            pagesRead += 1;
            if (page === 0 && typeof result.rowCount === "number" && Number.isSafeInteger(result.rowCount)) sourceRows = (sourceRows ?? 0) + result.rowCount;
            for (const row of rows) {
              const normalized = normalizeGa4Row(report.kind, row);
              if (!normalized) {
                await db.insert(connectorDeadLetters).values({ workspaceId: input.workspaceId, connectionId: input.connectionId, syncRunId: run.id, payload: { resource: report.kind }, reason: "GA4 schema drift or invalid dimensions/metrics; the source row was quarantined" });
                continue;
              }
              if (await writeConnectorRecord({ workspaceId: input.workspaceId, connectionId: input.connectionId, runId: run.id, recordKind: report.kind, normalized })) rowsWritten += 1;
            }
            if (rows.length < 1000) break;
            offset += rows.length;
            if (page === MAX_SYNC_PAGES - 1) backfillRemaining = true;
          }
        }
        nextCursor.ga4Through = end;
      } else {
        const shop = typeof connection.config?.shop === "string" ? connection.config.shop : "";
        if (!secret.accessToken || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop))
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Shopify requires an access token and validated myshopify.com shop domain" });
        const through = new Date().toISOString();
        const since = typeof previous.shopifyThrough === "string" ? previous.shopifyThrough : new Date(Date.now() - 30 * 86_400_000).toISOString();
        const version = process.env.SHOPIFY_API_VERSION?.trim() || "2026-10";
        let nextUrl: string | null = `https://${shop}/admin/api/${version}/orders.json?${new URLSearchParams({ status: "any", limit: "250", updated_at_min: since, updated_at_max: through })}`;
        for (let page = 0; page < MAX_SYNC_PAGES && nextUrl; page += 1) {
          let response: Response;
          externalCallMade = true;
          try {
            response = await fetch(nextUrl, { headers: { accept: "application/json", "x-shopify-access-token": secret.accessToken }, signal: AbortSignal.timeout(30_000), redirect: "error" });
          } catch {
            throw new ProviderRequestError("shopify", null, "Shopify could not be reached or timed out. The request was not automatically repeated.");
          }
          const text = await response.text();
          if (text.length > 12_000_000) throw new ProviderRequestError("shopify", response.status, "Shopify returned an oversized response; no additional rows were read.");
          if (!response.ok) throw new ProviderRequestError("shopify", response.status, `Shopify rejected the order sync with HTTP ${response.status}. Check read_orders permission before retrying deliberately.`);
          let result: { orders?: unknown[] };
          try { result = JSON.parse(text) as { orders?: unknown[] }; }
          catch { throw new ProviderRequestError("shopify", response.status, "Shopify returned invalid JSON."); }
          const orders = Array.isArray(result.orders) ? result.orders : [];
          rowsRead += orders.length;
          pagesRead += 1;
          for (const order of orders) {
            const normalizedRows = normalizeShopifyOrder(order);
            if (!normalizedRows.length) {
              await db.insert(connectorDeadLetters).values({ workspaceId: input.workspaceId, connectionId: input.connectionId, syncRunId: run.id, payload: { resource: "shopify_order" }, reason: "Shopify order schema drift or invalid required fields; the source row was quarantined" });
              continue;
            }
            for (const normalized of normalizedRows) {
              const kind = normalized === normalizedRows[0] ? "shopify_order" : "shopify_refund";
              if (await writeConnectorRecord({ workspaceId: input.workspaceId, connectionId: input.connectionId, runId: run.id, recordKind: kind, normalized })) rowsWritten += 1;
            }
          }
          nextUrl = shopifyNextPage(response.headers.get("link") ?? "", shop, response.status);
          if (!nextUrl && orders.length === 250) backfillRemaining = true;
        }
        if (nextUrl) backfillRemaining = true;
        nextCursor.shopifyThrough = through;
      }
      nextCursor.backfillRemaining = backfillRemaining;
      const providerName = connection.provider === "ga4" ? "GA4" : "Shopify";
      const message = `${providerName} returned ${rowsRead} source rows across ${pagesRead} bounded pages; ${rowsWritten} normalized records were inserted or changed.${backfillRemaining ? " More pages remain for a deliberate follow-up sync." : ""}`;
      await db.update(syncRuns).set({ status: "completed", rowsRead, rowsWritten, pagesRead, sourceRows, cursor: nextCursor, externalCallMade, message, completedAt: new Date() }).where(eq(syncRuns.id, run.id));
      await db.update(connections).set({ status: "connected", lastSyncAt: new Date() }).where(and(eq(connections.workspaceId, input.workspaceId), eq(connections.id, input.connectionId)));
      return { runId: run.id, status: "completed" as const, rowsRead, rowsWritten, externalCallMade, message, idempotent: false };
    }
    if (!secret.apiKey)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Stripe requires a tenant-owned restricted API key",
      });
    const previous =
      input.mode === "backfill"
        ? {}
        : await latestCursor(input.workspaceId, input.connectionId);
    let rowsRead = 0;
    let rowsWritten = 0;
    let pagesRead = 0;
    const nextCursor: Record<string, unknown> = {};
    const resources = [
      {
        key: "paymentIntents",
        kind: "stripe_payment_intent",
        path: "payment_intents",
        normalize: normalizeStripeIntent,
      },
      {
        key: "charges",
        kind: "stripe_charge",
        path: "charges",
        normalize: normalizeStripeCharge,
      },
      {
        key: "balanceTransactions",
        kind: "stripe_balance_transaction",
        path: "balance_transactions",
        normalize: normalizeStripeBalance,
      },
    ] as const;
    for (const resource of resources) {
      // Stripe lists are newest first. A full sync walks down from the top with starting_after. An incremental sync
      // starts at the newest id seen last time and walks UP with ending_before (starting_after from that id would
      // return older rows and miss every new payment).
      const since =
        typeof previous[resource.key] === "string"
          ? String(previous[resource.key])
          : undefined;
      let endingBefore = since;
      let startingAfter: string | undefined;
      if (since) nextCursor[resource.key] = since;
      for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
        const query = new URLSearchParams({ limit: "100" });
        if (since && endingBefore) query.set("ending_before", endingBefore);
        else if (startingAfter) query.set("starting_after", startingAfter);
        externalCallMade = true;
        const result = await requestProviderJson<
          StripeList<StripeIntent & StripeBalance & StripeCharge>
        >({
          provider: "stripe",
          url: `${stripeApiBase()}/v1/${resource.path}?${query}`,
          headers: { authorization: `Bearer ${secret.apiKey}` },
          maxBytes: 5_000_000,
        });
        const rows = Array.isArray(result.data) ? result.data : [];
        // The newest id read so far becomes the next incremental starting point.
        if (rows[0] && typeof rows[0].id === "string" && (since || page === 0))
          nextCursor[resource.key] = rows[0].id;
        pagesRead += 1;
        for (const row of rows) {
          rowsRead += 1;
          const normalized = resource.normalize(row);
          if (!normalized) {
            await db
              .insert(connectorDeadLetters)
              .values({
                workspaceId: input.workspaceId,
                connectionId: input.connectionId,
                syncRunId: run.id,
                externalReference:
                  typeof row.id === "string" ? row.id.slice(0, 255) : null,
                payload: { resource: resource.kind },
                reason:
                  "Schema drift or required-field validation failed; the source row was not written to normalized records",
              });
            continue;
          }
          const hash = payloadHash(normalized.payload);
          const previousRecord = await db.query.connectorRecords.findFirst({
            where: and(
              eq(connectorRecords.workspaceId, input.workspaceId),
              eq(connectorRecords.connectionId, input.connectionId),
              eq(connectorRecords.recordKind, resource.kind),
              eq(connectorRecords.externalId, normalized.externalId)
            ),
          });
          await db
            .insert(connectorRecords)
            .values({
              workspaceId: input.workspaceId,
              connectionId: input.connectionId,
              syncRunId: run.id,
              recordKind: resource.kind,
              externalId: normalized.externalId,
              payloadHash: hash,
              payload: normalized.payload,
              sourceCreatedAt: normalized.sourceCreatedAt,
            })
            .onConflictDoUpdate({
              target: [
                connectorRecords.workspaceId,
                connectorRecords.connectionId,
                connectorRecords.recordKind,
                connectorRecords.externalId,
              ],
              set: {
                syncRunId: run.id,
                payloadHash: hash,
                payload: normalized.payload,
                sourceCreatedAt: normalized.sourceCreatedAt,
                updatedAt: new Date(),
              },
            });
          if (!previousRecord || previousRecord.payloadHash !== hash)
            rowsWritten += 1;
        }
        if (!result.has_more || rows.length === 0) break;
        const edge = since ? rows[0] : rows.at(-1);
        const current = since ? endingBefore : startingAfter;
        if (!edge || typeof edge.id !== "string" || edge.id === current)
          throw new ProviderRequestError(
            "stripe",
            null,
            "Stripe pagination did not advance; the sync stopped instead of looping"
          );
        if (since) endingBefore = edge.id;
        else startingAfter = edge.id;
        if (page === MAX_SYNC_PAGES - 1 && result.has_more)
          nextCursor[`${resource.key}BackfillRemaining`] = true;
      }
    }
    const message = `Stripe returned ${rowsRead} records across ${pagesRead} bounded pages; ${rowsWritten} normalized records were inserted or changed. Provider totals are not exposed by these list endpoints.`;
    await db
      .update(syncRuns)
      .set({
        status: "completed",
        rowsRead,
        rowsWritten,
        pagesRead,
        sourceRows: null,
        cursor: nextCursor,
        externalCallMade,
        message,
        completedAt: new Date(),
      })
      .where(eq(syncRuns.id, run.id));
    await db
      .update(connections)
      .set({ status: "connected", lastSyncAt: new Date() })
      .where(
        and(
          eq(connections.workspaceId, input.workspaceId),
          eq(connections.id, input.connectionId)
        )
      );
    return {
      runId: run.id,
      status: "completed" as const,
      rowsRead,
      rowsWritten,
      externalCallMade,
      message,
      idempotent: false,
    };
  } catch (error) {
    const blocked =
      error instanceof ProviderConfigurationError ||
      (error instanceof TRPCError && error.code === "PRECONDITION_FAILED");
    const message =
      error instanceof Error ? error.message : "The synchronization failed";
    await db
      .update(syncRuns)
      .set({
        status: blocked ? "blocked" : "failed",
        externalCallMade,
        errorCode: blocked
          ? "configuration_required"
          : "provider_or_validation_failure",
        message: message.slice(0, 2000),
        completedAt: new Date(),
      })
      .where(eq(syncRuns.id, run.id));
    await db
      .update(connections)
      .set({ status: blocked ? "action_required" : "error" })
      .where(
        and(
          eq(connections.workspaceId, input.workspaceId),
          eq(connections.id, input.connectionId)
        )
      );
    await db
      .insert(notifications)
      .values({
        workspaceId: input.workspaceId,
        severity: blocked ? "warning" : "error",
        category: "connector_sync",
        title: `${connection.accountName} sync ${blocked ? "blocked" : "failed"}`,
        body: message.slice(0, 2000),
      });
    return {
      runId: run.id,
      status: blocked ? ("blocked" as const) : ("failed" as const),
      rowsRead: 0,
      rowsWritten: 0,
      externalCallMade,
      message,
      idempotent: false,
    };
  }
}

export async function executeAutomationRun(runId: number, workspaceId: number, actorId: number | null = null, reportStorage?: ReportStorage) {
  const db = getDb();
  const run = await db.query.automationRuns.findFirst({
    where: and(
      eq(automationRuns.workspaceId, workspaceId),
      eq(automationRuns.id, runId)
    ),
  });
  if (!run)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Automation run not found",
    });
  if (run.status !== "running") return run;
  const job = await db.query.scheduledJobs.findFirst({
    where: and(
      eq(scheduledJobs.workspaceId, workspaceId),
      eq(scheduledJobs.id, run.jobId)
    ),
  });
  if (!job)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Scheduled job not found",
    });
  try {
    if (run.kind === "intelligence_observation") {
      const result = await executeIntelligenceObservation({ workspaceId, automationRunId: run.id, actorId, config: job.config ?? {} });
      const [completed] = await db.update(automationRuns).set({ status: result.status === "completed" ? "completed" : "failed", output: result, message: "message" in result ? result.message : null, errorCode: result.status === "completed" ? null : "OBSERVATION_PROVIDER_REQUIRED", externalCallMade: result.externalCallMade, completedAt: new Date() }).where(eq(automationRuns.id, run.id)).returning();
      return completed;
    }
    if (run.kind === "performance_snapshot") {
      const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
      const startDate = new Date(Date.now() - 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const analytics = await getAnalytics({
        workspaceId,
        start: startDate,
        end,
      });
      const output = {
        start: startDate,
        end,
        totals: analytics.totals,
        generatedAt: new Date().toISOString(),
        evidence: "PostgreSQL control-plane facts; no external call",
      };
      await db
        .update(automationRuns)
        .set({
          status: "completed",
          output,
          message:
            "Performance snapshot calculated from persisted workspace facts",
          completedAt: new Date(),
        })
        .where(eq(automationRuns.id, run.id));
    } else if (run.kind === "performance_report") {
      const result = await generatePerformanceReport(run, job, actorId, reportStorage);
      await db.update(automationRuns).set({
        status: result.status === "ready" ? "completed" : "failed",
        output: {
          reportRunId: result.reportRunId,
          reportStatus: result.status,
          freshnessStatus: result.freshnessStatus,
          storageCallMade: result.storageCallMade,
          ...(result.status === "ready" ? { bytes: result.bytes } : {}),
        },
        externalCallMade: result.externalCallMade,
        message: result.message,
        errorCode: result.status === "ready" ? null : "REPORT_GENERATION_FAILED",
        completedAt: new Date(),
      }).where(eq(automationRuns.id, run.id));
    } else if (run.kind === "creative_review") {
      const rows = await db
        .select()
        .from(creatives)
        .where(eq(creatives.workspaceId, workspaceId));
      const output = {
        total: rows.length,
        cleared: rows.filter(row => row.rightsStatus === "cleared").length,
        reviewRequired: rows.filter(row => row.rightsStatus !== "cleared")
          .length,
        generatedAt: new Date().toISOString(),
        evidence:
          "Persisted creative rights and review state; no external call",
      };
      await db
        .update(automationRuns)
        .set({
          status: "completed",
          output,
          message: "Creative rights review queue reconciled",
          completedAt: new Date(),
        })
        .where(eq(automationRuns.id, run.id));
      if (Number(output.reviewRequired) > 0)
        await db
          .insert(notifications)
          .values({
            workspaceId,
            severity: "info",
            category: "creative_review",
            title: "Creative review requires attention",
            body: `${output.reviewRequired} creative records are not rights-cleared. No approval or publication state was changed.`,
          });
    } else if (run.kind === "warehouse_sync") {
      const connectionId = Number(job.config?.connectionId);
      if (!Number.isSafeInteger(connectionId) || connectionId <= 0) {
        await db
          .update(automationRuns)
          .set({
            status: "blocked",
            errorCode: "connection_required",
            message:
              "Choose a connection in the warehouse_sync job configuration",
            completedAt: new Date(),
          })
          .where(eq(automationRuns.id, run.id));
      } else {
        const result = await synchronizeConnection({
          workspaceId,
          connectionId,
          mode: "incremental",
          idempotencyKey: `automation:${run.id}:sync`,
        });
        const status = result.status as
          "running" | "completed" | "blocked" | "failed";
        const syncEvidence = await db.query.syncRuns.findFirst({
          where: and(
            eq(syncRuns.workspaceId, workspaceId),
            eq(syncRuns.id, result.runId)
          ),
        });
        await db
          .update(automationRuns)
          .set({
            status,
            output: {
              syncRunId: result.runId,
              rowsRead: result.rowsRead,
              rowsWritten: result.rowsWritten,
            },
            externalCallMade: syncEvidence?.externalCallMade ?? false,
            message: result.message,
            errorCode: status === "completed" ? null : "sync_not_completed",
            completedAt: new Date(),
          })
          .where(eq(automationRuns.id, run.id));
      }
    } else {
      await db
        .update(automationRuns)
        .set({
          status: "blocked",
          errorCode: "executor_not_implemented",
          message: "This job kind is dispatched by its dedicated scheduler",
          completedAt: new Date(),
        })
        .where(eq(automationRuns.id, run.id));
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Automation failed";
    await db
      .update(automationRuns)
      .set({
        status: error instanceof ReportConfigurationError ? "blocked" : "failed",
        errorCode: error instanceof ReportConfigurationError ? "report_configuration_invalid" : "executor_failure",
        message: message.slice(0, 2000),
        completedAt: new Date(),
      })
      .where(eq(automationRuns.id, run.id));
    await db
      .insert(notifications)
      .values({
        workspaceId,
        severity: "error",
        category: "automation",
        title: `${run.kind} failed`,
        body: message.slice(0, 2000),
      });
  }
  return db.query.automationRuns.findFirst({
    where: eq(automationRuns.id, run.id),
  });
}
