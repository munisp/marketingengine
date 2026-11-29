import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { withSystemTransaction, withTenantTransaction, getDb } from "../queries/connection";
import { runSeoAudit } from "../seo/service";

export const seoSchedulerRoutes = new Hono();

function authorized(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const required = Buffer.from(expected);
  return supplied.length === required.length && timingSafeEqual(supplied, required);
}

type DueAudit = { job_id: number; workspace_id: number; site_id: number; actor_id: number };

seoSchedulerRoutes.post("/run-due", async (c) => {
  const token = process.env.SEO_INTERNAL_TOKEN?.trim();
  if (!token) return c.json({ status: "blocked", message: "SEO_INTERNAL_TOKEN is not configured" }, 503);
  if (!authorized(c.req.header("authorization"), token)) return c.json({ status: "unauthorized" }, 401);
  const result = await withSystemTransaction(null, async () => {
    const claimed = await getDb().execute(sql`SELECT * FROM claim_due_seo_audits()`);
    const due = claimed.rows as unknown as DueAudit[];
    const outcomes = [];
    for (const job of due.slice(0, 5)) {
      const outcome = await withTenantTransaction({ workspaceId: job.workspace_id, userId: job.actor_id }, () => runSeoAudit({ workspaceId: job.workspace_id, siteId: job.site_id, actorId: job.actor_id, trigger: "scheduled" }));
      outcomes.push({ jobId: job.job_id, siteId: job.site_id, ...outcome });
    }
    return outcomes;
  });
  return c.json({ status: "completed", claimed: result.length, outcomes: result });
});
