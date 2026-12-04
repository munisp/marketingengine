import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isSuperAdmin, mustBeSomeoneElse } from "./lib/super-admin";

// Migration 0029: super admins (users.role = 'admin') may approve their own work; the database computes
// self_approved itself, so nobody else can claim it, and workspace offboard/purge keeps the two-person rule.
const db = new PGlite();
let member: number;
let superAdmin: number;
let other: number;
let workspace: number;
let connection: number;

async function id(query: string, params: unknown[] = []): Promise<number> {
  const result = await db.query<{ id: number }>(query, params);
  return Number(result.rows[0].id);
}

async function post(author: number): Promise<number> {
  return id(
    `INSERT INTO social_posts (workspace_id, connection_id, created_by, body, content_hash, idempotency_key)
     VALUES ($1, $2, $3, 'Self-approval test post', repeat('a', 64), gen_random_uuid()::text) RETURNING id`,
    [workspace, connection, author],
  );
}

async function approve(postId: number, approver: number) {
  return db.query<{ self_approved: boolean }>(
    `UPDATE social_posts SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1 RETURNING self_approved`,
    [postId, approver],
  );
}

beforeAll(async () => {
  for (const file of readdirSync("deploy/postgres/migrations").sort()) {
    await db.exec(readFileSync(`deploy/postgres/migrations/${file}`, "utf8"));
  }
  member = await id(`INSERT INTO users (union_id, role) VALUES ('member', 'user') RETURNING id`);
  superAdmin = await id(`INSERT INTO users (union_id, role) VALUES ('super', 'admin') RETURNING id`);
  other = await id(`INSERT INTO users (union_id, role) VALUES ('other', 'user') RETURNING id`);
  workspace = await id(`INSERT INTO workspaces (name, slug) VALUES ('Self approval', 'self-approval') RETURNING id`);
  connection = await id(
    `INSERT INTO connections (workspace_id, provider, account_name) VALUES ($1, 'meta_page', 'Test page') RETURNING id`,
    [workspace],
  );
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("super admin self-approval", () => {
  it("only lets users with the admin role skip the second-person check in the application", () => {
    expect(isSuperAdmin({ role: "admin" })).toBe(true);
    expect(isSuperAdmin({ role: "user" })).toBe(false);
    expect(isSuperAdmin(null)).toBe(false);
    expect(mustBeSomeoneElse(7, { id: 7, role: "user" })).toBe(true);
    expect(mustBeSomeoneElse(7, { id: 7, role: "admin" })).toBe(false);
    expect(mustBeSomeoneElse(7, { id: 8, role: "user" })).toBe(false);
  });

  it("still refuses a normal member approving their own post in the database", async () => {
    const postId = await post(member);
    await expect(approve(postId, member)).rejects.toThrow(/check constraint/);
  });

  it("ignores a forged self_approved flag from a normal member", async () => {
    const postId = await post(member);
    await expect(
      db.query(
        `UPDATE social_posts SET status = 'approved', approved_by = $2, approved_at = now(), self_approved = true WHERE id = $1`,
        [postId, member],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it("accepts a super admin approving their own post and records it as self-approved", async () => {
    const postId = await post(superAdmin);
    const result = await approve(postId, superAdmin);
    expect(result.rows[0].self_approved).toBe(true);
  });

  it("does not mark an ordinary second-person approval as self-approved", async () => {
    const postId = await post(member);
    const result = await approve(postId, other);
    expect(result.rows[0].self_approved).toBe(false);
  });

  it("keeps an earlier self-approval valid after the approver loses the role", async () => {
    const formerAdmin = await id(`INSERT INTO users (union_id, role) VALUES ('former', 'admin') RETURNING id`);
    const postId = await post(formerAdmin);
    await approve(postId, formerAdmin);
    await db.query(`UPDATE users SET role = 'user' WHERE id = $1`, [formerAdmin]);
    const later = await db.query<{ self_approved: boolean }>(
      `UPDATE social_posts SET body = 'Edited after approval' WHERE id = $1 RETURNING self_approved`,
      [postId],
    );
    expect(later.rows[0].self_approved).toBe(true);
  });

  it("guards all ten approval tables and leaves workspace offboard/purge on the two-person rule", async () => {
    const triggers = await db.query<{ table: string }>(
      `SELECT tgrelid::regclass::text AS table FROM pg_trigger WHERE tgname LIKE '%\\_self\\_approval' ORDER BY 1`,
    );
    expect(triggers.rows.map(row => row.table)).toEqual([
      "approvals", "campaign_deployments", "creatives", "messaging_campaigns", "messaging_sequences",
      "outbound_messages", "seo_deployments", "seo_projects", "social_posts", "video_projects",
    ]);
    const lifecycle = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'workspace_lifecycle_requests'::regclass AND contype = 'c'`,
    );
    expect(lifecycle.rows.some(row => row.def.includes("approved_by <> requested_by") && !row.def.includes("self_approved"))).toBe(true);
  });
});
