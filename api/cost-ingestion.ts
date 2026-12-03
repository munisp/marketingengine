import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { campaigns, costEvents } from "@db/pg-schema";
import type { CostInputRow } from "@contracts/costs";
import { toDateString, toUtcDate } from "@contracts/analytics";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";

export async function ingestCostRows(input: {
  workspaceId: number;
  campaignId?: number;
  actorId: number | null;
  source: "api" | "csv" | "kubecost";
  rows: CostInputRow[];
}) {
  if (input.rows.length === 0 || input.rows.length > 5000) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Provide between 1 and 5,000 cost rows" });
  }
  const db = getDb();
  const campaign = input.campaignId
    ? await db.query.campaigns.findFirst({
      where: and(eq(campaigns.id, input.campaignId), eq(campaigns.workspaceId, input.workspaceId)),
    })
    : undefined;
  if (input.campaignId && !campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found in this workspace" });
  const tomorrow = toDateString(new Date(Date.now() + 86_400_000));
  for (const row of input.rows) {
    if (toUtcDate(row.date).toISOString().slice(0, 10) !== row.date) {
      throw new TRPCError({ code: "BAD_REQUEST", message: `Invalid calendar date: ${row.date}` });
    }
    if (row.date > tomorrow) throw new TRPCError({ code: "BAD_REQUEST", message: "Future-dated cost rows are not accepted" });
  }
  // Already inside the request's tenant transaction (getDb() requires one). A nested db.transaction()
  // issued a second BEGIN, and its COMMIT ended the outer transaction early: the RLS context was lost and the
  // audit-log insert that follows failed with a row-level-security error (HTTP 400 on /api/ingest).
  await (async (tx: typeof db) => {
    for (const row of input.rows) {
      await tx.insert(costEvents).values({
        workspaceId: input.workspaceId,
        campaignId: campaign?.id ?? null,
        ownerId: campaign?.ownerId ?? null,
        externalEventId: row.externalEventId,
        date: row.date,
        category: row.category,
        provider: row.provider,
        amount: row.amount.toFixed(2),
        source: input.source,
      }).onConflictDoUpdate({
        target: [costEvents.workspaceId, costEvents.externalEventId],
        set: {
          campaignId: campaign?.id ?? null,
          ownerId: campaign?.ownerId ?? null,
          date: row.date,
          category: row.category,
          provider: row.provider,
          amount: row.amount.toFixed(2),
          source: input.source,
        },
      });
    }
  })(db);
  await recordAudit({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: "ingestion.costs_completed",
    entityType: campaign ? "campaign" : "workspace",
    entityId: campaign?.id ?? input.workspaceId,
    metadata: {
      rows: input.rows.length,
      source: input.source,
      allocation: campaign ? "campaign" : "workspace_unallocated",
    },
  });
  return { ok: true, rows: input.rows.length, campaignId: campaign?.id ?? null };
}
