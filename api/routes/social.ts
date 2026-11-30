import { timingSafeEqual } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { socialPosts } from "@db/pg-schema";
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
  "/internal/run-due",
  bodyLimit({ maxSize: 1024, onError: c => c.body(null, 413) }),
  async c => {
    const token = process.env.AUTOMATION_INTERNAL_TOKEN?.trim();
    if (!token) return c.json({ status: "blocked", message: "AUTOMATION_INTERNAL_TOKEN is not configured" }, 503);
    if (!authorized(c.req.header("authorization"), token)) return c.json({ status: "unauthorized" }, 401);

    const due = await withSystemTransaction(null, () =>
      getDb()
        .select({ workspaceId: socialPosts.workspaceId, id: socialPosts.id })
        .from(socialPosts)
        .where(and(
          eq(socialPosts.status, "approved"),
          eq(socialPosts.attemptCount, 0),
          sql`${socialPosts.approvedBy} IS NOT NULL`,
          or(isNull(socialPosts.scheduledFor), sql`${socialPosts.scheduledFor} <= now()`),
        ))
        .orderBy(socialPosts.scheduledFor, socialPosts.id)
        .limit(25)
    );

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
    return c.json({ status: "completed", claimed: due.length, automaticProviderRetries: 0, outcomes });
  },
);
