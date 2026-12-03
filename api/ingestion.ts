import { and, eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { campaigns, performanceDaily, revenueEvents, syncRuns, workspaces } from "@db/pg-schema";
import type { CsvMetricRow } from "@contracts/csv";
import { toDateString } from "@contracts/analytics";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";

export async function ingestMetricRows(input: {
  workspaceId: number;
  campaignId: number;
  actorId: number | null;
  source: "csv" | "api";
  rows: CsvMetricRow[];
}) {
  if (input.rows.length === 0 || input.rows.length > 5000) throw new TRPCError({ code: "BAD_REQUEST", message: "Provide between 1 and 5,000 rows" });
  const db = getDb();
  const workspace = await db.query.workspaces.findFirst({ where: eq(workspaces.id, input.workspaceId) });
  const campaign = await db.query.campaigns.findFirst({
    where: and(eq(campaigns.id, input.campaignId), eq(campaigns.workspaceId, input.workspaceId)),
  });
  if (!workspace || !campaign) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found in this workspace" });
  const tomorrow = toDateString(new Date(Date.now() + 86_400_000));
  if (input.rows.some((row) => row.date > tomorrow)) throw new TRPCError({ code: "BAD_REQUEST", message: "Future-dated performance rows are not accepted" });

  // Already inside the request's tenant transaction (getDb() requires one). A nested db.transaction()
  // issued a second BEGIN, and its COMMIT ended the outer transaction early: the RLS context was lost and the
  // audit-log insert that follows failed with a row-level-security error (HTTP 400 on /api/ingest).
  await (async (tx: typeof db) => {
    for (const row of input.rows) {
      await tx.insert(performanceDaily).values({
        workspaceId: input.workspaceId,
        campaignId: campaign.id,
        ownerId: campaign.ownerId,
        date: row.date,
        spend: row.spend.toFixed(2),
        platformRevenue: row.revenue.toFixed(2),
        impressions: row.impressions,
        clicks: row.clicks,
        conversions: row.conversions.toFixed(2),
        source: input.source,
      }).onConflictDoUpdate({
        target: [performanceDaily.workspaceId, performanceDaily.campaignId, performanceDaily.date, performanceDaily.source],
        set: {
          ownerId: campaign.ownerId,
          spend: row.spend.toFixed(2),
          platformRevenue: row.revenue.toFixed(2),
          impressions: row.impressions,
          clicks: row.clicks,
          conversions: row.conversions.toFixed(2),
        },
      });
      // A day with no sales is not a sale: remove any earlier aggregate event for it (a refund can zero a day)
      // instead of writing a zero-value event, which the overview counted as a "new customer".
      if (row.revenue === 0 && row.conversions === 0) {
        await tx.delete(revenueEvents).where(and(
          eq(revenueEvents.workspaceId, input.workspaceId),
          eq(revenueEvents.externalOrderId, `${input.source}-${input.workspaceId}-${campaign.id}-${row.date}`),
          eq(revenueEvents.campaignId, campaign.id),
        ));
        continue;
      }
      await tx.insert(revenueEvents).values({
        workspaceId: input.workspaceId,
        campaignId: campaign.id,
        ownerId: campaign.ownerId,
        externalOrderId: `${input.source}-${input.workspaceId}-${campaign.id}-${row.date}`,
        customerKey: `aggregate-${input.source}-${campaign.id}-${row.date}`,
        date: row.date,
        revenue: row.revenue.toFixed(2),
        ltvRevenue: row.ltvRevenue.toFixed(2),
        isNewCustomer: true,
        attributionModel: workspace.attributionModel,
        attributionWeight: "1",
        source: input.source,
      }).onConflictDoUpdate({
        target: [revenueEvents.workspaceId, revenueEvents.externalOrderId, revenueEvents.campaignId, revenueEvents.attributionModel],
        set: {
          ownerId: campaign.ownerId,
          revenue: row.revenue.toFixed(2),
          ltvRevenue: row.ltvRevenue.toFixed(2),
          attributionModel: workspace.attributionModel,
        },
      });
    }
    await tx.insert(syncRuns).values({
      workspaceId: input.workspaceId,
      connectionId: campaign.connectionId,
      status: "completed",
      rowsRead: input.rows.length,
      rowsWritten: input.rows.length * 2,
      message: `${input.source.toUpperCase()} import validated and committed`,
      completedAt: new Date(),
    });
  })(db);
  await recordAudit({
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: `ingestion.${input.source}_completed`,
    entityType: "campaign",
    entityId: campaign.id,
    metadata: { rows: input.rows.length, firstDate: input.rows[0]!.date, lastDate: input.rows.at(-1)!.date },
  });
  return { ok: true, rows: input.rows.length, campaignId: campaign.id };
}
