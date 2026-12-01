import { createHash, timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { postizWebhookEvents, postizWebhookTokens } from "@db/pg-schema";
import { postizWebhookExternalPostId, reconcilePostizWebhookEvent } from "../postiz-engine";
import { dispatchSocialPost } from "../social-engine";
import { getDb, withSystemTransaction, withTenantTransaction } from "../queries/connection";

export const socialRoutes = new Hono();

function authorized(header: string | undefined, expected: string) {
  if (!header?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const required = Buffer.from(expected);
  return supplied.length === required.length && timingSafeEqual(supplied, required);
}

socialRoutes.post(
  "/postiz/webhooks/:token",
  bodyLimit({ maxSize: 256 * 1024, onError: c => c.body(null, 413) }),
  async c => {
    const token = c.req.param("token");
    if (!/^[A-Za-z0-9_-]{40,100}$/.test(token) || !c.req.header("content-type")?.toLowerCase().includes("application/json")) {
      return c.json({ status: "ignored" }, 202);
    }
    const raw = await c.req.text();
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return c.json({ status: "ignored" }, 202);
      payload = parsed as Record<string, unknown>;
    } catch {
      return c.json({ status: "ignored" }, 202);
    }
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const payloadHash = createHash("sha256").update(raw).digest("hex");
    const binding = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(sql`SELECT workspace_id, connection_id, token_id FROM discover_postiz_webhook_token(${tokenHash})`);
      return result.rows[0] as { workspace_id: number; connection_id: number; token_id: number } | undefined;
    });
    if (!binding) return c.json({ status: "ignored" }, 202);
    const receipt = await withTenantTransaction({ workspaceId: Number(binding.workspace_id), userId: null }, async () => {
      const inserted = await getDb().insert(postizWebhookEvents).values({
        workspaceId: Number(binding.workspace_id),
        connectionId: Number(binding.connection_id),
        tokenId: Number(binding.token_id),
        externalPostId: postizWebhookExternalPostId(payload),
        payload,
        payloadHash,
      }).onConflictDoNothing().returning({ id: postizWebhookEvents.id });
      await getDb().update(postizWebhookTokens).set({ lastReceivedAt: new Date() }).where(and(
        eq(postizWebhookTokens.workspaceId, Number(binding.workspace_id)),
        eq(postizWebhookTokens.id, Number(binding.token_id)),
      ));
      return inserted[0];
    });
    // A secret-path receipt is only a hint. Publication requires a separate
    // Postiz API read in reconcilePostizPost before local evidence can change.
    return c.json({ status: "received", duplicate: !receipt }, 202);
  },
);

socialRoutes.post(
  "/internal/run-due",
  bodyLimit({ maxSize: 1024, onError: c => c.body(null, 413) }),
  async c => {
    const token = process.env.AUTOMATION_INTERNAL_TOKEN?.trim();
    if (!token) return c.json({ status: "blocked", message: "AUTOMATION_INTERNAL_TOKEN is not configured" }, 503);
    if (!authorized(c.req.header("authorization"), token)) return c.json({ status: "unauthorized" }, 401);

    const receipts = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(sql`SELECT workspace_id, id FROM discover_unprocessed_postiz_webhook_events()`);
      return result.rows.map(row => ({ workspaceId: Number(row.workspace_id), id: Number(row.id) }));
    });
    const receiptOutcomes: Array<Record<string, unknown>> = [];
    for (const receipt of receipts) {
      try {
        const result = await withTenantTransaction(
          { workspaceId: receipt.workspaceId, userId: null },
          () => reconcilePostizWebhookEvent(receipt.workspaceId, receipt.id, null),
        );
        receiptOutcomes.push({ workspaceId: receipt.workspaceId, id: receipt.id, status: result.status, published: "published" in result ? result.published : false });
      } catch (error) {
        receiptOutcomes.push({ workspaceId: receipt.workspaceId, id: receipt.id, status: "failed", message: error instanceof Error ? error.message.slice(0, 500) : "Receipt reconciliation failed" });
      }
    }

    const due = await withSystemTransaction(null, async () => {
      const result = await getDb().execute(sql`SELECT workspace_id, id FROM discover_due_social_posts()`);
      return result.rows.map(row => ({ workspaceId: Number(row.workspace_id), id: Number(row.id) }));
    });

    const outcomes: Array<Record<string, unknown>> = [];
    for (const post of due) {
      try {
        const result = await withTenantTransaction(
          { workspaceId: post.workspaceId, userId: null },
          () => dispatchSocialPost(post.workspaceId, post.id, null),
        );
        outcomes.push({ workspaceId: post.workspaceId, id: post.id, status: result.status, idempotent: result.idempotent });
      } catch (error) {
        outcomes.push({
          workspaceId: post.workspaceId,
          id: post.id,
          status: "failed",
          message: error instanceof Error ? error.message.slice(0, 500) : "Social dispatch failed",
        });
      }
    }
    return c.json({ status: "completed", claimed: due.length, receiptsClaimed: receipts.length, automaticProviderRetries: 0, receiptOutcomes, outcomes });
  },
);
