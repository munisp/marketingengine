import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { collaborationQueries } from "@db/pg-schema";
import { answerWorkspaceQuestion } from "../public-v1";
import { getDb, withSystemTransaction, withTenantTransaction } from "../queries/connection";

export const collaborationRoutes = new Hono();

export function validSlackSignature(rawBody: string, timestamp: string | undefined, signature: string | undefined, secret: string): boolean {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  return left.length === right.length && timingSafeEqual(left, right);
}

collaborationRoutes.post(
  "/slack/commands",
  bodyLimit({ maxSize: 64 * 1024, onError: c => c.body(null, 413) }),
  async c => {
    const secret = process.env.SLACK_SIGNING_SECRET?.trim();
    if (!secret) return c.json({ response_type: "ephemeral", text: "Slack read-only collaboration is not configured on this server." }, 503);
    const rawBody = await c.req.text();
    if (!validSlackSignature(rawBody, c.req.header("x-slack-request-timestamp"), c.req.header("x-slack-signature"), secret))
      return c.json({ error: "Invalid or expired Slack signature" }, 401);
    const form = new URLSearchParams(rawBody);
    const teamId = form.get("team_id")?.trim() ?? "";
    const userId = form.get("user_id")?.trim() ?? "";
    const query = (form.get("text")?.trim() || "performance").slice(0, 4000);
    if (!/^T[A-Z0-9]{2,100}$/.test(teamId) || !/^[A-Z0-9]{2,100}$/.test(userId)) return c.json({ error: "Invalid Slack identity" }, 400);

    // The binding lookup is system-scoped only by the unique public Slack team ID;
    // all subsequent data access runs under the bound tenant's forced RLS context.
    const binding = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(sql`SELECT * FROM find_slack_binding(${teamId})`);
      const row = result.rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      const workspaceId = Number(row.workspace_id);
      const installedBy = Number(row.installed_by);
      return Number.isSafeInteger(workspaceId) && workspaceId > 0 && Number.isSafeInteger(installedBy) && installedBy > 0
        ? { workspaceId, installedBy }
        : null;
    });
    if (!binding) return c.json({ response_type: "ephemeral", text: "This Slack team is not bound to an active Marketing Engine workspace." }, 403);
    try {
      const result = await withTenantTransaction({ workspaceId: binding.workspaceId, userId: binding.installedBy }, async () => {
        const answer = await answerWorkspaceQuestion(binding.workspaceId, query, binding.installedBy);
        await getDb().insert(collaborationQueries).values({
          workspaceId: binding.workspaceId,
          channel: "slack",
          externalActorHash: createHash("sha256").update(`${teamId}:${userId}`).digest("hex"),
          query,
          response: answer.response,
          evidence: { ...answer.evidence, signatureVerified: true, readOnly: true },
        });
        return answer;
      });
      return c.json({ response_type: "ephemeral", text: result.response.slice(0, 3500) });
    } catch {
      return c.json({ response_type: "ephemeral", text: "The read-only workspace query could not be completed. No provider action was attempted." }, 500);
    }
  },
);
