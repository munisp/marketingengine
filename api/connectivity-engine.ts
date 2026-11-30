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
    if (!(["stripe", "hubspot"] as string[]).includes(connection.provider)) {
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
      let startingAfter =
        typeof previous[resource.key] === "string"
          ? String(previous[resource.key])
          : undefined;
      for (let page = 0; page < MAX_SYNC_PAGES; page += 1) {
        const query = new URLSearchParams({ limit: "100" });
        if (startingAfter) query.set("starting_after", startingAfter);
        externalCallMade = true;
        const result = await requestProviderJson<
          StripeList<StripeIntent & StripeBalance & StripeCharge>
        >({
          provider: "stripe",
          url: `https://api.stripe.com/v1/${resource.path}?${query}`,
          headers: { authorization: `Bearer ${secret.apiKey}` },
          maxBytes: 5_000_000,
        });
        const rows = Array.isArray(result.data) ? result.data : [];
        if (page === 0 && rows[0] && typeof rows[0].id === "string")
          nextCursor[resource.key] = rows[0].id;
        else if (!nextCursor[resource.key] && startingAfter)
          nextCursor[resource.key] = startingAfter;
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
        const last = rows.at(-1);
        if (!last || typeof last.id !== "string" || last.id === startingAfter)
          throw new ProviderRequestError(
            "stripe",
            null,
            "Stripe pagination did not advance; the sync stopped instead of looping"
          );
        startingAfter = last.id;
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
