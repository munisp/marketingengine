import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const migrations = "deploy/postgres/migrations";
const results = [];

async function expectRejection(label, operation) {
  await assert.rejects(operation, label);
  results.push(label);
}

try {
  for (const file of readdirSync(migrations).sort()) {
    await db.exec(readFileSync(`${migrations}/${file}`, "utf8"));
    results.push(`migration ${file}`);
  }

  await db.exec("CREATE ROLE marketing_runtime NOLOGIN");
  await db.exec(readFileSync("deploy/postgres/runtime-grants.sql", "utf8"));
  results.push("runtime table, sequence, and function grants");

  await db.query(`INSERT INTO users (id, union_id, email) VALUES
    (1, 'tenant-one-owner', 'one@example.com'),
    (2, 'tenant-two-owner', 'two@example.com'),
    (3, 'tenant-one-reviewer', 'reviewer@example.com')`);
  await db.query(`INSERT INTO workspaces (id, name, slug) VALUES
    (101, 'Tenant One', 'tenant-one'),
    (202, 'Tenant Two', 'tenant-two')`);
  await db.query(`INSERT INTO memberships (workspace_id, user_id, role) VALUES
    (101, 1, 'owner'), (101, 3, 'admin'), (202, 2, 'owner')`);
  await db.query(`INSERT INTO campaigns
    (id, workspace_id, owner_id, name, channel) VALUES
    (1001, 101, 1, 'Tenant One Campaign', 'google'),
    (1002, 202, 2, 'Tenant Two Campaign', 'meta')`);
  await db.query(`INSERT INTO cost_events
    (workspace_id, campaign_id, owner_id, external_event_id, date, category, provider, amount)
    VALUES (202, 1002, 2, 'tenant-two-cost', '2026-11-01', 'infrastructure', 'kubecost', 20)`);

  await db.exec("SET ROLE marketing_runtime");
  await db.query("SELECT set_config('app.workspace_id', '101', false)");

  const visibleCosts = await db.query("SELECT external_event_id FROM cost_events ORDER BY external_event_id");
  assert.equal(visibleCosts.rows.length, 0, "tenant one cannot read tenant two costs");
  results.push("cross-tenant SELECT isolation");

  await db.query(`INSERT INTO cost_events
    (workspace_id, campaign_id, owner_id, external_event_id, date, category, provider, amount)
    VALUES (101, 1001, 1, 'tenant-one-campaign-cost', '2026-11-01', 'ai_tool', 'kimi', 12.50)`);
  await db.query(`INSERT INTO cost_events
    (workspace_id, campaign_id, owner_id, external_event_id, date, category, provider, amount)
    VALUES (101, NULL, NULL, 'tenant-one-shared-cost', '2026-11-01', 'infrastructure', 'kubecost', 7.50)`);
  const ownCosts = await db.query("SELECT campaign_id, amount FROM cost_events ORDER BY external_event_id");
  assert.equal(ownCosts.rows.length, 2);
  assert.equal(ownCosts.rows.find((row) => row.campaign_id === null).amount, "7.50");
  results.push("campaign and shared workspace costs");

  await expectRejection("cross-tenant INSERT blocked", () => db.query(`INSERT INTO cost_events
    (workspace_id, campaign_id, owner_id, external_event_id, date, category, provider, amount)
    VALUES (202, 1002, 2, 'cross-tenant-write', '2026-11-01', 'infrastructure', 'kubecost', 1)`));

  await expectRejection("shared cost cannot have an owner", () => db.query(`INSERT INTO cost_events
    (workspace_id, campaign_id, owner_id, external_event_id, date, category, provider, amount)
    VALUES (101, NULL, 1, 'invalid-shared-cost', '2026-11-01', 'creator', 'creator', 1)`));

  await expectRejection("precise H3 geography rejected", () => db.query(`INSERT INTO geo_metrics
    (workspace_id, campaign_id, owner_id, date, country_code, region_code, h3_index)
    VALUES (101, 1001, 1, '2026-11-01', 'NG', 'LA', '88754e6499fffff')`));

  await expectRejection("same-person approval rejected", () => db.query(`INSERT INTO approvals
    (workspace_id, requested_by, reviewed_by, title, action_type, rationale, payload, status)
    VALUES (101, 1, 1, 'Increase budget', 'budget_change', 'test', '{}', 'approved')`));

  await db.query(`INSERT INTO creatives
    (workspace_id, campaign_id, owner_id, title, format, clarity_score, evidence_score)
    VALUES (101, 1001, 1, 'Score boundary check', 'static', 0, 100)`);
  await assert.rejects(db.query(`INSERT INTO creatives
    (workspace_id, campaign_id, owner_id, title, format, clarity_score)
    VALUES (101, 1001, 1, 'Invalid score check', 'static', 101)`));
  results.push("creative review scores enforce the 0-100 scale");

  await expectRejection("quarantine requires allocator privilege", () => db.query(`INSERT INTO unallocated_cost_events
    (external_event_id, allocation_key, date, provider, amount, payload)
    VALUES ('unknown-cost', 'namespace/shared', '2026-11-01', 'kubecost', 5, '{}')`));

  await db.query("SELECT set_config('app.cost_allocator', 'on', false)");
  await db.query(`INSERT INTO unallocated_cost_events
    (external_event_id, allocation_key, date, provider, amount, payload)
    VALUES ('unknown-cost', 'namespace/shared', '2026-11-01', 'kubecost', 5, '{}')`);
  const quarantined = await db.query("SELECT external_event_id FROM unallocated_cost_events");
  assert.equal(quarantined.rows.length, 1);
  results.push("allocator-only unallocated cost quarantine");

  await db.query(`INSERT INTO seo_metrics_daily
    (workspace_id, date, query, page, impressions, clicks, position, conversions, revenue, source)
    VALUES (101, '2026-11-01', 'warehouse roi', 'https://example.com/roi', 100, 4, 8.25, 1, 120, 'search_console')`);
  const seoProject = await db.query(`INSERT INTO seo_projects
    (workspace_id, owner_id, created_by, reviewed_by, title, target_query, target_page, audience, status)
    VALUES (101, 1, 1, 3, 'SEO governance', 'warehouse roi', 'https://example.com/roi', 'Operators', 'published') RETURNING id`);
  await db.query(`INSERT INTO seo_cost_events
    (workspace_id, project_id, external_event_id, date, provider, amount)
    VALUES (101, ${seoProject.rows[0].id}, 'seo-cost-one', '2026-11-01', 'Editorial', 30)`);
  const videoProject = await db.query(`INSERT INTO video_projects
    (workspace_id, owner_id, created_by, reviewed_by, title, source_content, status, rights_status)
    VALUES (101, 1, 1, 3, 'Video governance', 'Approved source', 'approved', 'cleared') RETURNING id`);
  await db.query(`INSERT INTO video_production_runs
    (workspace_id, project_id, requested_by, stage, provider, status, input, idempotency_key)
    VALUES (101, ${videoProject.rows[0].id}, 1, 'image', 'kie', 'blocked', '{}', 'video-run-one')`);
  const prospect = await db.query(`INSERT INTO prospects
    (workspace_id, owner_id, full_name, profile_url, engagement_type, source_url, permission_basis)
    VALUES (101, 1, 'Permissioned Business Contact', 'https://example.com/contact', 'manual', 'https://example.com/source', 'first_party_business') RETURNING id`);
  await db.query(`INSERT INTO outbound_messages
    (workspace_id, prospect_id, requested_by, reviewed_by, subject, body, status)
    VALUES (101, ${prospect.rows[0].id}, 1, 3, 'Approved sample', 'Opt out by replying unsubscribe.', 'approved')`);
  results.push("seven SEO, video, engager and outbound tenant tables");

  await expectRejection("SEO publication requires independent review", () => db.query(`INSERT INTO seo_projects
    (workspace_id, owner_id, created_by, reviewed_by, title, target_query, target_page, audience, status)
    VALUES (101, 1, 1, 1, 'Invalid SEO review', 'query', 'https://example.com/invalid', 'Operators', 'published')`));
  await expectRejection("video production requires cleared rights", () => db.query(`INSERT INTO video_projects
    (workspace_id, owner_id, created_by, reviewed_by, title, source_content, status, rights_status)
    VALUES (101, 1, 1, 3, 'Invalid video rights', 'Source', 'approved', 'unknown')`));
  await expectRejection("outbound approval requires independent review", () => db.query(`INSERT INTO outbound_messages
    (workspace_id, prospect_id, requested_by, reviewed_by, subject, body, status)
    VALUES (101, ${prospect.rows[0].id}, 1, 1, 'Invalid self approval', 'Body', 'approved')`));

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  for (const table of ["seo_metrics_daily", "seo_projects", "seo_cost_events", "video_projects", "video_production_runs", "prospects", "outbound_messages"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must be tenant isolated`);
  }
  results.push("all seven growth tables reject cross-tenant reads");

  const tables = await db.query(`SELECT tablename, rowsecurity FROM pg_tables
    WHERE schemaname = 'public' ORDER BY tablename`);
  assert.equal(tables.rows.length, 29);
  assert.ok(tables.rows.every((table) => table.rowsecurity));
  const forced = await db.query(`SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relforcerowsecurity`);
  assert.deepEqual(forced.rows, []);
  results.push("29 tables with RLS enabled and forced");

  console.log(`PostgreSQL verification passed (${results.length} checks)`);
  for (const result of results) console.log(`  ✓ ${result}`);
} finally {
  await db.close();
}
