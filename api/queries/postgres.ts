import { sql, type SQLWrapper } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import * as schema from "@db/pg-schema";

export type PostgresTenant = {
  workspaceId: number;
  userId: number | null;
  costAllocator?: boolean;
};

export type ProductionPostgresDb = NodePgDatabase<typeof schema>;

type ContextExecutor = {
  execute(query: SQLWrapper): Promise<unknown>;
};

function assertTenant(tenant: PostgresTenant) {
  if (!Number.isSafeInteger(tenant.workspaceId) || tenant.workspaceId <= 0) {
    throw new Error("workspaceId must be a positive safe integer");
  }
  if (tenant.userId !== null && (!Number.isSafeInteger(tenant.userId) || tenant.userId <= 0)) {
    throw new Error("userId must be null or a positive safe integer");
  }
}

/** Sets RLS context inside the caller's transaction using bound parameters. */
export async function setPostgresTenantContext(db: ContextExecutor, tenant: PostgresTenant) {
  assertTenant(tenant);
  await db.execute(sql`SELECT set_config('app.workspace_id', ${String(tenant.workspaceId)}, true)`);
  await db.execute(sql`SELECT set_config('app.user_id', ${tenant.userId === null ? "" : String(tenant.userId)}, true)`);
  await db.execute(sql`SELECT set_config('app.cost_allocator', ${tenant.costAllocator ? "on" : ""}, true)`);
}

async function rollbackQuietly(client: PoolClient) {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original failure; the connection is still released below.
  }
}

/**
 * Runs production CRUD on one connection and one transaction. This prevents
 * tenant settings from leaking between pooled requests and guarantees rollback
 * on every failed operation. No RLS policy is bypassed or weakened.
 */
export async function withPostgresTenant<T>(
  pool: Pool,
  tenant: PostgresTenant,
  work: (db: ProductionPostgresDb) => Promise<T>,
): Promise<T> {
  assertTenant(tenant);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const db = drizzle(client, { schema });
    await setPostgresTenantContext(db, tenant);
    const result = await work(db);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}
