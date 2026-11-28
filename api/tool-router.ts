import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { dashboards, toolRuns } from "@db/schema";
import { toolCatalog, warehouseSchema } from "@contracts/catalog";
import { addUtcDays, toDateString } from "@contracts/analytics";
import { createRouter, authedQuery, publicQuery } from "./middleware";
import { assertWorkspaceRead, assertWorkspaceWrite } from "./access";
import { getAnalytics } from "./analytics";
import { getDb } from "./queries/connection";
import { recordAudit } from "./audit";

export const toolRouter = createRouter({
  catalog: publicQuery.query(() => ({ tools: toolCatalog })),

  runs: publicQuery.input(z.object({ workspaceId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    await assertWorkspaceRead(ctx, input.workspaceId);
    return getDb().select().from(toolRuns)
      .where(eq(toolRuns.workspaceId, input.workspaceId))
      .orderBy(desc(toolRuns.createdAt))
      .limit(100);
  }),

  execute: authedQuery.input(z.object({
    workspaceId: z.number().int().positive(),
    toolName: z.string().min(3).max(140),
    input: z.record(z.string(), z.unknown()).default({}),
  })).mutation(async ({ ctx, input }) => {
    const definition = toolCatalog.find((tool) => tool.name === input.toolName);
    if (!definition) throw new TRPCError({ code: "NOT_FOUND", message: "Unknown tool" });
    if (definition.writes) await assertWorkspaceWrite(ctx, input.workspaceId);
    else await assertWorkspaceRead(ctx, input.workspaceId);

    let status: "completed" | "blocked" = "completed";
    let output: Record<string, unknown>;
    if (definition.availability === "credentials_required") {
      status = "blocked";
      output = {
        reason: "provider_credentials_and_adapter_required",
        message: `No ${definition.provider} request was made. Configure a production connector adapter and credentials before using this tool.`,
        externalCallMade: false,
      };
    } else if (input.toolName === "warehouse.explore_schema") {
      output = { tables: warehouseSchema, arbitrarySql: false };
    } else if (input.toolName === "warehouse.query") {
      const end = addUtcDays(toDateString(new Date()), -1);
      const start = addUtcDays(end, -29);
      const campaignId = typeof input.input.campaignId === "number" ? input.input.campaignId : undefined;
      output = { analytics: await getAnalytics({ workspaceId: input.workspaceId, start, end, campaignId }) };
    } else if (input.toolName === "warehouse.publish_query") {
      const title = typeof input.input.title === "string" ? input.input.title.trim() : "";
      if (title.length < 2 || title.length > 180) throw new TRPCError({ code: "BAD_REQUEST", message: "input.title must contain 2–180 characters" });
      const [{ id }] = await getDb().insert(dashboards).values({
        workspaceId: input.workspaceId,
        ownerId: ctx.user.id,
        title,
        description: "Saved structured warehouse query. No arbitrary SQL was executed.",
        config: { range: 30, query: input.input, charts: ["area", "columns"] },
      }).$returningId();
      output = { dashboardId: id, published: false, message: "Structured query saved as a workspace dashboard. Use Publish dashboard to create an embed token." };
    } else {
      status = "blocked";
      const destinations: Record<string, string> = {
        "kimi.performance_analysis": "agent.run with kind=performance_analysis",
        "kimi.static_concepts": "agent.run with kind=static_concepts",
        "kimi.creative_director": "agent.run with kind=creative_director",
        "csv.import_metrics": "data.importCsv",
        "storage.put_asset": "storage.upload",
        "storage.get_asset": "storage.url",
        "runtime.schedule": "data.createJob",
      };
      output = {
        reason: "dedicated_workflow_required",
        message: `Use ${destinations[input.toolName] ?? "the dedicated product workflow"}. No external call was made by this generic runner.`,
        externalCallMade: false,
      };
    }

    const [{ id }] = await getDb().insert(toolRuns).values({
      workspaceId: input.workspaceId,
      userId: ctx.user.id,
      provider: definition.provider,
      toolName: input.toolName,
      status,
      input: input.input,
      output,
      cost: "0",
      completedAt: new Date(),
    }).$returningId();
    await recordAudit({ workspaceId: input.workspaceId, actorId: ctx.user.id, action: `tool.${status}`, entityType: "tool_run", entityId: id, metadata: { toolName: input.toolName, externalCallMade: false } });
    return { id, status, output };
  }),
});
