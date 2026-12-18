import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Migration 0032: cloned voices and real faces keep their consent record; the database refuses an approval without an
// approver, a live entry without its file, and a withdrawal that keeps the file.
const db = new PGlite();
let user: number;
let workspace: number;

async function id(query: string, params: unknown[] = []): Promise<number> {
  const result = await db.query<{ id: number }>(query, params);
  return Number(result.rows[0].id);
}

async function add(kind = "voice") {
  return id(
    `INSERT INTO likenesses (workspace_id, kind, name, person_name, relationship, consent_note, storage_key, created_by)
     VALUES ($1, $2, 'Ada voice', 'Ada Obi', 'permission', 'Signed release in the client folder', 'k/original.wav', $3) RETURNING id`,
    [workspace, kind, user],
  );
}

beforeAll(async () => {
  for (const file of readdirSync("deploy/postgres/migrations").sort()) {
    await db.exec(readFileSync(`deploy/postgres/migrations/${file}`, "utf8"));
  }
  user = await id(`INSERT INTO users (union_id, role) VALUES ('likeness-user', 'user') RETURNING id`);
  workspace = await id(`INSERT INTO workspaces (name, slug) VALUES ('Likeness', 'likeness') RETURNING id`);
}, 120_000);

afterAll(async () => {
  await db.close();
});

describe("likeness consent record", () => {
  it("starts pending and needs an approver to be approved", async () => {
    const row = await add();
    expect((await db.query<{ status: string }>("SELECT status FROM likenesses WHERE id = $1", [row])).rows[0]!.status).toBe("pending");
    await expect(db.query("UPDATE likenesses SET status = 'approved' WHERE id = $1", [row])).rejects.toThrow(/likeness_approved_evidence/);
    await db.query("UPDATE likenesses SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1", [row, user]);
  });

  it("deletes the file on withdrawal but keeps the record", async () => {
    const row = await add("face");
    await expect(db.query("UPDATE likenesses SET status = 'withdrawn', withdrawn_by = $2, withdrawn_at = now() WHERE id = $1", [row, user])).rejects.toThrow(/likeness_withdrawn_evidence/);
    await db.query("UPDATE likenesses SET status = 'withdrawn', storage_key = NULL, withdrawn_by = $2, withdrawn_at = now() WHERE id = $1", [row, user]);
    const kept = await db.query<{ person_name: string; consent_note: string }>("SELECT person_name, consent_note FROM likenesses WHERE id = $1", [row]);
    expect(kept.rows[0]).toEqual({ person_name: "Ada Obi", consent_note: "Signed release in the client folder" });
  });

  it("refuses a live entry without its file, an unknown kind and a short consent note", async () => {
    const row = await add();
    await expect(db.query("UPDATE likenesses SET storage_key = NULL WHERE id = $1", [row])).rejects.toThrow(/likeness_live_has_file/);
    await expect(db.query(
      `INSERT INTO likenesses (workspace_id, kind, name, person_name, relationship, consent_note, storage_key, created_by)
       VALUES ($1, 'video', 'x', 'Ada Obi', 'self', 'my own voice ok', 'k', $2)`, [workspace, user])).rejects.toThrow();
    await expect(db.query(
      `INSERT INTO likenesses (workspace_id, kind, name, person_name, relationship, consent_note, storage_key, created_by)
       VALUES ($1, 'voice', 'Ada', 'Ada Obi', 'self', 'short', 'k', $2)`, [workspace, user])).rejects.toThrow();
  });

  it("keeps every tenant's rows apart (forced row-level security)", async () => {
    const result = await db.query<{ relforcerowsecurity: boolean }>("SELECT relforcerowsecurity FROM pg_class WHERE relname = 'likenesses'");
    expect(result.rows[0]!.relforcerowsecurity).toBe(true);
  });
});
