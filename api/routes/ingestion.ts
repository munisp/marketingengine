import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { apiTokens } from "@db/pg-schema";
import { costRowSchema } from "@contracts/costs";
import { toUtcDate } from "@contracts/analytics";
import { withPublicApiTransaction } from "../public-v1";
import type { PublicApiSection } from "@contracts/runtime-catalog";
import { ingestMetricRows } from "../ingestion";
import { ingestCostRows } from "../cost-ingestion";
import { authenticateBearer } from "../token-auth";
import { getDb, withTenantTransaction } from "../queries/connection";

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = toUtcDate(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");
const metricRow = z.object({
  date: calendarDate,
  spend: z.number().nonnegative().max(1_000_000_000_000),
  impressions: z.number().int().nonnegative().max(1_000_000_000_000),
  clicks: z.number().int().nonnegative().max(1_000_000_000_000),
  conversions: z.number().nonnegative().max(1_000_000_000_000),
  revenue: z.number().nonnegative().max(1_000_000_000_000),
  ltvRevenue: z.number().nonnegative().max(1_000_000_000_000).optional(),
});
const metricBody = z.object({
  workspaceId: z.number().int().positive(),
  campaignId: z.number().int().positive(),
  rows: z.array(metricRow).min(1).max(5000),
});
const costBody = z.object({
  workspaceId: z.number().int().positive(),
  // Omit campaignId for shared costs (for example Kubecost) that must stay unallocated.
  campaignId: z.number().int().positive().optional(),
  rows: z.array(costRowSchema).min(1).max(5000),
});

function httpError(error: unknown): { status: 400 | 401 | 403 | 404; message: string } {
  if (error instanceof TRPCError) {
    return {
      status: error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : error.code === "UNAUTHORIZED" ? 401 : 400,
      message: error.message,
    };
  }
  return { status: 400, message: "The ingestion request could not be validated" };
}

export const ingestionRoutes = new Hono();

ingestionRoutes.post("/metrics", bodyLimit({ maxSize: 5 * 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
  const parsed = metricBody.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: "Invalid metric payload", issues: parsed.error.issues.slice(0, 10) }, 400);
  const token = await authenticateBearer(c.req.header("authorization"), parsed.data.workspaceId, "metrics:write");
  if (!token) return c.json({ error: "A valid workspace token with metrics:write scope is required" }, 401);
  try {
    const result = await withTenantTransaction(
      { workspaceId: parsed.data.workspaceId, userId: token.userId },
      async () => {
        const ingestion = await ingestMetricRows({
          workspaceId: parsed.data.workspaceId,
          campaignId: parsed.data.campaignId,
          actorId: token.userId,
          source: "api",
          rows: parsed.data.rows.map((row) => ({ ...row, ltvRevenue: row.ltvRevenue ?? row.revenue })),
        });
        await getDb().update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
        return ingestion;
      },
    );
    return c.json(result, 200);
  } catch (error) {
    const failure = httpError(error);
    return c.json({ error: failure.message }, failure.status);
  }
});

ingestionRoutes.post("/costs", bodyLimit({ maxSize: 5 * 1024 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
  const parsed = costBody.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ error: "Invalid cost payload", issues: parsed.error.issues.slice(0, 10) }, 400);
  const token = await authenticateBearer(c.req.header("authorization"), parsed.data.workspaceId, "costs:write");
  if (!token) return c.json({ error: "A valid workspace token with costs:write scope is required" }, 401);
  try {
    const result = await withTenantTransaction(
      { workspaceId: parsed.data.workspaceId, userId: token.userId },
      async () => {
        const ingestion = await ingestCostRows({
          workspaceId: parsed.data.workspaceId,
          campaignId: parsed.data.campaignId,
          actorId: token.userId,
          source: "api",
          rows: parsed.data.rows,
        });
        await getDb().update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
        return ingestion;
      },
    );
    return c.json(result, 200);
  } catch (error) {
    const failure = httpError(error);
    return c.json({ error: failure.message }, failure.status);
  }
});

const rpcBody = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  method: z.string().max(100),
  params: z.record(z.string(), z.unknown()).default({}),
});

ingestionRoutes.post("/mcp", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.body(null, 413) }), async (c) => {
  const parsed = rpcBody.safeParse(await c.req.json());
  if (!parsed.success) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request" } }, 400);
  const request = parsed.data;
  const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "initialize") {
    return reply({ protocolVersion: "2025-03-26", serverInfo: { name: "marketing-engine", version: "1.1.0" }, capabilities: { tools: {} } });
  }
  if (request.method === "tools/list") {
    return reply({ tools: [
      { name: "warehouse.explore_schema", description: "List normalized warehouse tables and columns", inputSchema: { type: "object", properties: { workspaceId: { type: "number" } }, required: ["workspaceId"] } },
      { name: "warehouse.query", description: "Run a structured read-only analytics query", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, start: { type: "string" }, end: { type: "string" } }, required: ["workspaceId", "start", "end"] } },
      { name: "warehouse.list_sync_runs", description: "List bounded connector sync evidence", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, limit: { type: "number" } }, required: ["workspaceId"] } },
      { name: "warehouse.list_connections", description: "List redacted connection state and freshness", inputSchema: { type: "object", properties: { workspaceId: { type: "number" } }, required: ["workspaceId"] } },
      { name: "platform.list_capabilities", description: "List implemented sync entities and stable public contracts", inputSchema: { type: "object", properties: { workspaceId: { type: "number" } }, required: ["workspaceId"] } },
      { name: "intelligence.list_observations", description: "List dated competitor-ad, AI-visibility or competitive-SEO evidence", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, kind: { type: "string", enum: ["competitor_ad", "ai_visibility", "competitive_seo"] }, limit: { type: "number" } }, required: ["workspaceId"] } },
      { name: "workspace.recall", description: "Read inspectable workspace memory without implicit writes", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, limit: { type: "number" } }, required: ["workspaceId"] } },
      { name: "postiz.list_channels", description: "List discovered Postiz channels and provider schemas without provider writes", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, limit: { type: "number" } }, required: ["workspaceId"] } },
      { name: "social.list_posts", description: "List local approval, scheduling and reconciled publication states", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, limit: { type: "number" } }, required: ["workspaceId"] } },
      { name: "social.list_metrics", description: "List dated Postiz-labelled observations, never revenue facts", inputSchema: { type: "object", properties: { workspaceId: { type: "number" }, limit: { type: "number" } }, required: ["workspaceId"] } },
    ] });
  }
  if (request.method !== "tools/call") {
    return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } }, 404);
  }
  const rawArguments = request.params.arguments;
  const toolArguments = typeof rawArguments === "object" && rawArguments !== null && !Array.isArray(rawArguments)
    ? rawArguments as Record<string, unknown>
    : request.params;
  const workspaceId = typeof toolArguments.workspaceId === "number" ? toolArguments.workspaceId : 0;
  const token = await authenticateBearer(c.req.header("authorization"), workspaceId, "analytics:read");
  if (!token) return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32001, message: "Valid analytics:read token required" } }, 401);
  const toolSections: Record<string, PublicApiSection> = {
    "warehouse.explore_schema": "capabilities",
    "warehouse.query": "analytics",
    "warehouse.list_sync_runs": "syncs",
    "warehouse.list_connections": "connections",
    "platform.list_capabilities": "capabilities",
    "intelligence.list_observations": "observations",
    "workspace.recall": "memory",
    "postiz.list_channels": "postiz_channels",
    "social.list_posts": "social_posts",
    "social.list_metrics": "social_metrics",
  };
  const toolName = typeof request.params.name === "string" ? request.params.name : "";
  const section = toolSections[toolName];
  if (!section) return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Unknown tool" } }, 404);
  if (toolArguments.kind !== undefined && (typeof toolArguments.kind !== "string" || !["competitor_ad", "ai_visibility", "competitive_seo"].includes(toolArguments.kind)))
    return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "Unsupported observation kind" } }, 400);
  if (toolArguments.limit !== undefined && (typeof toolArguments.limit !== "number" || !Number.isInteger(toolArguments.limit) || toolArguments.limit < 1 || toolArguments.limit > 100))
    return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: "limit must be an integer from 1 to 100" } }, 400);
  const kind = toolArguments.kind as "competitor_ad" | "ai_visibility" | "competitive_seo" | undefined;
  const limit = toolArguments.limit as number | undefined;
  try {
    return await withPublicApiTransaction({
      workspaceId, userId: token.userId, tokenId: token.id, section, kind, limit,
      start: typeof toolArguments.start === "string" ? toolArguments.start : undefined,
      end: typeof toolArguments.end === "string" ? toolArguments.end : undefined,
    }, result => reply({ content: [{ type: "text", text: JSON.stringify(result) }] }));
  } catch (error) {
    return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message: error instanceof Error ? error.message : "Invalid tool arguments" } }, 400);
  }
});
