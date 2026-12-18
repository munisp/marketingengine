import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "@db/pg-schema";
import { env } from "../lib/env";
import {
  setPostgresTenantContext,
  withPostgresTenant,
  type PostgresTenant,
  type ProductionPostgresDb,
} from "./postgres";

type TransactionContext = {
  db: ProductionPostgresDb;
  tenant?: PostgresTenant;
  userId: number | null;
};

const transactionStorage = new AsyncLocalStorage<TransactionContext>();
let pool: Pool | undefined;
let savepointSequence = 0;

export function getPostgresPool(): Pool {
  if (!/^postgres(?:ql)?:\/\//.test(env.databaseUrl)) {
    throw new Error("DATABASE_URL must be a PostgreSQL connection URL (postgresql://...)");
  }
  if (!pool) {
    pool = new Pool({
      connectionString: env.databaseUrl,
      max: 10,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
    });
  }
  return pool;
}

/** Returns only the transaction-bound connection for the active request. */
export function getDb(): ProductionPostgresDb {
  const context = transactionStorage.getStore();
  if (!context) {
    throw new Error("No active PostgreSQL transaction; use withTenantTransaction or withSystemTransaction");
  }
  return context.db;
}

async function setPostgresSystemContext(db: ProductionPostgresDb, userId: number | null) {
  if (userId !== null && (!Number.isSafeInteger(userId) || userId <= 0)) {
    throw new Error("userId must be null or a positive safe integer");
  }
  await db.execute(sql`SELECT set_config('app.workspace_id', '', true)`);
  await db.execute(sql`SELECT set_config('app.user_id', ${userId === null ? "" : String(userId)}, true)`);
  await db.execute(sql`SELECT set_config('app.cost_allocator', '', true)`);
}

/**
 * Nested onboarding and tenant work uses a savepoint on the existing connection.
 * This keeps newly provisioned rows visible without committing the outer request,
 * and restores the previous RLS context before the outer procedure continues.
 */
async function withNestedContext<T>(
  outer: TransactionContext,
  tenant: PostgresTenant | undefined,
  userId: number | null,
  work: () => Promise<T>,
): Promise<T> {
  const savepoint = `marketing_context_${++savepointSequence}`;
  await outer.db.execute(sql.raw(`SAVEPOINT ${savepoint}`));
  try {
    if (tenant) await setPostgresTenantContext(outer.db, tenant);
    else await setPostgresSystemContext(outer.db, userId);
    const result = await transactionStorage.run({ db: outer.db, tenant, userId: tenant?.userId ?? userId }, work);
    if (outer.tenant) await setPostgresTenantContext(outer.db, outer.tenant);
    else await setPostgresSystemContext(outer.db, outer.userId);
    await outer.db.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
    return result;
  } catch (error) {
    try {
      await outer.db.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`));
      await outer.db.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
    } catch {
      // Preserve the operation error; the outer transaction will roll back if needed.
    }
    throw error;
  }
}

/**
 * Runs one step inside a savepoint of the current request transaction. If the step fails, only its own statements are
 * rolled back, so the request can still record the failure (a failed statement would otherwise abort the whole
 * transaction and every later query, including the failure record, would be refused).
 */
export async function withSavepoint<T>(work: () => Promise<T>): Promise<T> {
  const context = transactionStorage.getStore();
  if (!context) throw new Error("No active PostgreSQL transaction; use withTenantTransaction or withSystemTransaction");
  const savepoint = `marketing_step_${++savepointSequence}`;
  await context.db.execute(sql.raw(`SAVEPOINT ${savepoint}`));
  try {
    const result = await work();
    await context.db.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
    return result;
  } catch (error) {
    try {
      await context.db.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`));
      await context.db.execute(sql.raw(`RELEASE SAVEPOINT ${savepoint}`));
    } catch {
      // Preserve the step's error; the outer transaction will roll back if it cannot continue.
    }
    throw error;
  }
}

export async function withTenantTransaction<T>(
  tenant: PostgresTenant,
  work: () => Promise<T>,
): Promise<T> {
  const outer = transactionStorage.getStore();
  if (outer) return withNestedContext(outer, tenant, outer.userId, work);
  return withPostgresTenant(getPostgresPool(), tenant, (db) => (
    transactionStorage.run({ db, tenant, userId: tenant.userId }, work)
  ));
}

/**
 * System transactions do not bypass RLS. They are used only for narrowly scoped
 * SECURITY DEFINER identity/onboarding lookups and tenant discovery functions.
 */
export async function withSystemTransaction<T>(
  userId: number | null,
  work: () => Promise<T>,
): Promise<T> {
  const outer = transactionStorage.getStore();
  if (outer) return withNestedContext(outer, undefined, userId, work);

  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    const db = drizzle(client, { schema });
    await setPostgresSystemContext(db, userId);
    const result = await transactionStorage.run({ db, userId }, work);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original failure; the connection is released below.
    }
    throw error;
  } finally {
    client.release();
  }
}
