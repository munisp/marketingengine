import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { campaigns, costEvents, performanceDaily, unallocatedCostEvents } from "@db/pg-schema";
import * as schema from "@db/pg-schema";
import { setPostgresTenantContext, type PostgresTenant } from "./queries/postgres";

const client = new PGlite();
const db = drizzle(client, { schema });
const tenantOne: PostgresTenant = { workspaceId: 101, userId: 1 };
const tenantTwo: PostgresTenant = { workspaceId: 202, userId: 2 };

type TestTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function asTenant<T>(tenant: PostgresTenant, work: (tx: TestTransaction) => Promise<T>) {
  return db.transaction(async (tx) => {
    await setPostgresTenantContext(tx, tenant);
    return work(tx);
  });
}

beforeAll(async () => {
  for (const file of readdirSync("deploy/postgres/migrations").sort()) {
    await client.exec(readFileSync(`deploy/postgres/migrations/${file}`, "utf8"));
  }
  await client.exec(`
    CREATE ROLE marketing_runtime NOLOGIN;
    GRANT USAGE ON SCHEMA public TO marketing_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO marketing_runtime;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO marketing_runtime;
    INSERT INTO users (id, union_id, email) VALUES
      (1, 'tenant-one-owner', 'one@example.com'),
      (2, 'tenant-two-owner', 'two@example.com');
    INSERT INTO workspaces (id, name, slug) VALUES
      (101, 'Tenant One', 'tenant-one'),
      (202, 'Tenant Two', 'tenant-two');
    INSERT INTO memberships (workspace_id, user_id, role) VALUES
      (101, 1, 'owner'), (202, 2, 'owner');
    INSERT INTO campaigns (id, workspace_id, owner_id, name, channel) VALUES
      (1002, 202, 2, 'Tenant Two Campaign', 'meta');
    SET ROLE marketing_runtime;
  `);
});

afterAll(async () => {
  await client.close();
});

describe("production PostgreSQL CRUD adapter", () => {
  it("matches every Drizzle table and physical column to the PostgreSQL migrations", async () => {
    const tables = (Object.values(schema) as unknown[]).filter(
      (value): value is PgTable => is(value, PgTable),
    );
    expect(tables).toHaveLength(22);

    const result = await client.query<{ table_name: string; column_name: string }>(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `);
    const migratedColumns = new Map<string, string[]>();
    for (const row of result.rows) {
      const columns = migratedColumns.get(row.table_name) ?? [];
      columns.push(row.column_name);
      migratedColumns.set(row.table_name, columns);
    }

    expect([...migratedColumns.keys()].sort()).toEqual(
      tables.map((table) => getTableConfig(table).name).sort(),
    );
    for (const table of tables) {
      const config = getTableConfig(table);
      expect(migratedColumns.get(config.name)?.sort(), config.name).toEqual(
        config.columns.map((column) => column.name).sort(),
      );
    }
  });

  it("performs tenant-scoped inserts, reads, upserts, and shared-cost accounting", async () => {
    await asTenant(tenantOne, async (tx) => {
      const [campaign] = await tx.insert(campaigns).values({
        id: 1001,
        workspaceId: 101,
        ownerId: 1,
        name: "Tenant One Campaign",
        channel: "google",
      }).returning();
      expect(campaign.id).toBe(1001);

      await tx.insert(performanceDaily).values({
        workspaceId: 101,
        campaignId: 1001,
        ownerId: 1,
        date: "2026-11-01",
        spend: "10.00",
        source: "api",
      });
      await tx.insert(performanceDaily).values({
        workspaceId: 101,
        campaignId: 1001,
        ownerId: 1,
        date: "2026-11-01",
        spend: "12.50",
        source: "api",
      }).onConflictDoUpdate({
        target: [performanceDaily.workspaceId, performanceDaily.campaignId, performanceDaily.date, performanceDaily.source],
        set: { spend: "12.50" },
      });
      await tx.insert(costEvents).values([
        { workspaceId: 101, campaignId: 1001, ownerId: 1, externalEventId: "assigned-cost", date: "2026-11-01", category: "ai_tool", provider: "kimi", amount: "2.50" },
        { workspaceId: 101, campaignId: null, ownerId: null, externalEventId: "shared-cost", date: "2026-11-01", category: "infrastructure", provider: "kubecost", amount: "3.50" },
      ]);
    });

    await asTenant(tenantOne, async (tx) => {
      const visibleCampaigns = await tx.select().from(campaigns);
      expect(visibleCampaigns.map((row) => row.id)).toEqual([1001]);
      const facts = await tx.select().from(performanceDaily);
      expect(facts).toHaveLength(1);
      expect(facts[0].spend).toBe("12.50");
      const costs = await tx.select().from(costEvents).where(eq(costEvents.workspaceId, 101));
      expect(costs).toHaveLength(2);
      expect(costs.find((row) => row.externalEventId === "shared-cost")?.campaignId).toBeNull();
      expect(costs.find((row) => row.externalEventId === "shared-cost")?.ownerId).toBeNull();
    });
  });

  it("blocks cross-tenant writes and makes cross-tenant updates affect zero rows", async () => {
    await expect(asTenant(tenantOne, async (tx) => {
      await tx.insert(campaigns).values({ workspaceId: 202, ownerId: 2, name: "Invalid", channel: "meta" });
    })).rejects.toThrow();

    await asTenant(tenantOne, async (tx) => {
      const result = await tx.update(campaigns).set({ name: "Unauthorized" }).where(eq(campaigns.id, 1002));
      expect(result.rowCount).toBe(0);
    });

    await asTenant(tenantTwo, async (tx) => {
      const visible = await tx.select().from(campaigns);
      expect(visible.map((row) => row.id)).toEqual([1002]);
      expect(visible[0].name).toBe("Tenant Two Campaign");
      expect(await tx.select().from(costEvents)).toHaveLength(0);
    });
  });

  it("requires explicit allocator privilege for quarantine writes", async () => {
    await expect(asTenant(tenantOne, async (tx) => {
      await tx.insert(unallocatedCostEvents).values({
        externalEventId: "unlabeled-cost",
        allocationKey: "namespace/shared",
        date: "2026-11-01",
        provider: "kubecost",
        amount: "4.00",
        payload: { namespace: "shared" },
      });
    })).rejects.toThrow();

    await asTenant({ ...tenantOne, costAllocator: true }, async (tx) => {
      await tx.insert(unallocatedCostEvents).values({
        externalEventId: "unlabeled-cost",
        allocationKey: "namespace/shared",
        date: "2026-11-01",
        provider: "kubecost",
        amount: "4.00",
        payload: { namespace: "shared" },
      });
      expect(await tx.select().from(unallocatedCostEvents)).toHaveLength(1);
    });
  });

  it("rejects invalid tenant context before executing CRUD", async () => {
    await expect(setPostgresTenantContext(db, { workspaceId: 0, userId: 1 })).rejects.toThrow("workspaceId");
    await expect(setPostgresTenantContext(db, { workspaceId: 101, userId: -1 })).rejects.toThrow("userId");
    await expect(setPostgresTenantContext(db, { workspaceId: Number.MAX_SAFE_INTEGER + 1, userId: 1 })).rejects.toThrow("workspaceId");
  });
});
