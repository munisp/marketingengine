import { Hono } from "hono";
import { z } from "zod";
import { PUBLIC_API_VERSION, type PublicApiSection } from "@contracts/runtime-catalog";
import { authenticateBearer } from "../token-auth";
import { withPublicApiTransaction } from "../public-v1";

const sections = ["capabilities", "connections", "syncs", "observations", "memory", "analytics", "postiz_channels", "social_posts", "social_metrics"] as const;
const params = z.object({ workspaceId: z.coerce.number().int().positive(), section: z.enum(sections) });

export const publicV1Routes = new Hono();

publicV1Routes.get("/workspaces/:workspaceId/:section", async c => {
  const parsed = params.safeParse(c.req.param());
  if (!parsed.success) return c.json({ apiVersion: PUBLIC_API_VERSION, error: "A positive workspaceId and supported v1 section are required" }, 400);
  const token = await authenticateBearer(c.req.header("authorization"), parsed.data.workspaceId, "analytics:read");
  if (!token) return c.json({ apiVersion: PUBLIC_API_VERSION, error: "A valid workspace token with analytics:read scope is required" }, 401);
  const kind = c.req.query("kind");
  if (kind && !["competitor_ad", "ai_visibility", "competitive_seo"].includes(kind)) return c.json({ apiVersion: PUBLIC_API_VERSION, error: "Unsupported observation kind" }, 400);
  const rawLimit = c.req.query("limit");
  const limit = rawLimit ? Number(rawLimit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) return c.json({ apiVersion: PUBLIC_API_VERSION, error: "limit must be an integer from 1 to 100" }, 400);
  try {
    const result = await withPublicApiTransaction({
      workspaceId: parsed.data.workspaceId,
      section: parsed.data.section as PublicApiSection,
      userId: token.userId,
      tokenId: token.id,
      kind: kind as "competitor_ad" | "ai_visibility" | "competitive_seo" | undefined,
      start: c.req.query("start"),
      end: c.req.query("end"),
      limit,
    }, data => data);
    return c.json(result, 200, { "cache-control": "no-store", "x-marketing-api-version": PUBLIC_API_VERSION });
  } catch (error) {
    return c.json({ apiVersion: PUBLIC_API_VERSION, error: error instanceof Error ? error.message : "The read request could not be completed" }, 400);
  }
});
