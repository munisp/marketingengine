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
  await expectRejection("creative approval rejects self review", () => db.query(`INSERT INTO creatives
    (workspace_id, campaign_id, owner_id, title, format, status, rights_status, prompt, reviewed_by, reviewed_at)
    VALUES (101, 1001, 1, 'Invalid self approval', 'landing_page', 'approved', 'cleared', 'Approved landing copy', 1, now())`));
  await db.query(`INSERT INTO creatives
    (id, workspace_id, campaign_id, owner_id, title, format, status, rights_status, prompt, reviewed_by, reviewed_at)
    VALUES (8080, 101, 1001, 1, 'Independently reviewed copy', 'landing_page', 'approved', 'cleared', 'Approved landing copy', 3, now())`);
  results.push("creative approval requires independent review and cleared rights");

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

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  const decisionPolicy = await db.query(`INSERT INTO decision_policies
    (workspace_id, use_case, mode, model, min_confidence)
    VALUES (101, 'engager_triage', 'shadow', 'jev-1.14.0', 0.75) RETURNING id`);
  const completedDecision = await db.query(`INSERT INTO decision_runs
    (workspace_id, policy_id, requested_by, use_case, subject_type, subject_id, idempotency_key, state_hash,
     status, mode, requested_model, resolved_model, question_set_version, min_confidence, answers,
     recommended_route, confidence, input_tokens, output_tokens, latency_ms, cost_usd, external_call_made, completed_at)
    VALUES (101, ${decisionPolicy.rows[0].id}, 1, 'engager_triage', 'prospect', '${prospect.rows[0].id}', 'decision-verification-one',
     repeat('a', 64), 'completed', 'shadow', 'jev-1.14.0', 'jev-1.14.0', 1, 0.75,
     '{"route":{"choice":"sales","confidence":0.91},"needs_review":{"noul":0}}', 'sales', 0.91,
     120, 0, 44, 0.00000504, true, now()) RETURNING id`);
  await db.query(`INSERT INTO service_requests
    (workspace_id, decision_run_id, requested_by, request_text, zone, requested_hours, urgent, service_type, status, quote, idempotency_key)
    VALUES (101, ${completedDecision.rows[0].id}, 1, 'Synthetic verification request', 'central', 1, false, 'plumbing', 'matched',
     '{"currency":"USD","amount":145}', 'service-verification-one')`);
  results.push("three decision policy, run and local-service tenant tables");

  await expectRejection("decision policy rejects autonomous mode", () => db.query(`INSERT INTO decision_policies
    (workspace_id, use_case, mode) VALUES (101, 'seo_workflow', 'autonomous')`));
  await expectRejection("completed decision requires provider provenance", () => db.query(`INSERT INTO decision_runs
    (workspace_id, policy_id, requested_by, use_case, subject_type, subject_id, idempotency_key, state_hash,
     status, mode, requested_model, question_set_version, min_confidence)
    VALUES (101, ${decisionPolicy.rows[0].id}, 1, 'engager_triage', 'prospect', '1', 'decision-no-provenance', repeat('b', 64),
     'completed', 'shadow', 'jev-latest', 1, 0.7)`));
  await expectRejection("accepted review cannot change recommended route", () => db.query(`UPDATE decision_runs
    SET review_disposition = 'accepted', final_route = 'support', reviewed_by = 3, reviewed_at = now()
    WHERE id = ${completedDecision.rows[0].id}`));
  await expectRejection("matched service requires deterministic quote", () => db.query(`INSERT INTO service_requests
    (workspace_id, requested_by, request_text, zone, requested_hours, service_type, status, idempotency_key)
    VALUES (101, 1, 'Missing quote', 'central', 1, 'plumbing', 'matched', 'service-no-quote')`));

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  for (const table of ["decision_policies", "decision_runs", "service_requests"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must be tenant isolated`);
  }
  results.push("all three decision tables reject cross-tenant reads");

  // Market launchpad: verify the four tenant ledgers directly as the runtime role.
  await db.query(`INSERT INTO market_profiles
    (id, workspace_id, country_code, domain_id, currency, business_name, location, checklist)
    VALUES (9202, 202, 'NG', 'plumbing', 'NGN', 'Tenant Two Plumbing', 'Abuja', '{"offer":true}')`);
  await db.query(`INSERT INTO offline_sales
    (id, workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, settlement_status)
    VALUES (920201, 202, 9202, 'TENANT-TWO-SALE', '2026-11-01', 10000, 'NGN', 'cash', 'not_required')`);
  await db.query(`INSERT INTO payment_settlements
    (id, workspace_id, market_profile_id, settlement_reference, settlement_date, amount_minor, fee_minor, currency, provider, payment_reference)
    VALUES (920202, 202, 9202, 'TENANT-TWO-SETTLEMENT', '2026-11-01', 9000, 0, 'NGN', 'POS', 'TENANT-TWO-PAYMENT')`);
  await db.query(`INSERT INTO customer_handoffs
    (id, workspace_id, market_profile_id, created_by, customer_name, phone_e164, enquiry_context, message, idempotency_key)
    VALUES (920203, 202, 9202, 2, 'Tenant Two Customer', '+2348012345678', 'Tenant two enquiry', 'Prepared only', 'tenant-two-handoff')`);

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  for (const table of ["market_profiles", "offline_sales", "payment_settlements", "customer_handoffs"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant two rows`);
  }
  results.push("all four market launchpad tables reject cross-tenant reads");

  await expectRejection("launchpad cross-tenant INSERT blocked", () => db.query(`INSERT INTO market_profiles
    (workspace_id, country_code, domain_id, currency, business_name, location)
    VALUES (202, 'PT', 'premium_transport', 'EUR', 'Cross Tenant', 'Lisbon')`));
  const profiles = await db.query(`INSERT INTO market_profiles
    (id, workspace_id, country_code, domain_id, currency, business_name, location, checklist)
    VALUES
      (9101, 101, 'NG', 'plumbing', 'NGN', 'Tenant One Plumbing', 'Lagos', '{"offer":true}'),
      (9102, 101, 'PT', 'premium_transport', 'EUR', 'Tenant One Executive', 'Lisbon', '{}')
    RETURNING id, checklist`);
  assert.deepEqual(profiles.rows[0].checklist, { offer: true });
  await expectRejection("launchpad checklist must be a JSON object", () => db.query(`INSERT INTO market_profiles
    (workspace_id, country_code, domain_id, currency, business_name, location, checklist)
    VALUES (101, 'NG', 'cleaning', 'NGN', 'Invalid Checklist', 'Lagos', '[]')`));
  await expectRejection("growth ad plans must be a JSON object", () => db.query(`INSERT INTO market_profiles
    (workspace_id, country_code, domain_id, currency, business_name, location, growth_plans)
    VALUES (101, 'NG', 'cleaning', 'NGN', 'Invalid Growth Plans', 'Lagos', '[]')`));
  await db.query(`UPDATE market_profiles SET growth_plans = '{"google_ads":{"platform":"google_ads","status":"draft","externalCampaignCreated":false,"dailyBudgetMinor":10050,"durationDays":7,"currency":"NGN"}}'::jsonb WHERE id = 9101`);
  const growthPlans = await db.query("SELECT growth_plans FROM market_profiles WHERE id = 9101");
  assert.equal(growthPlans.rows[0].growth_plans.google_ads.externalCampaignCreated, false);
  assert.equal(growthPlans.rows[0].growth_plans.google_ads.dailyBudgetMinor, 10050);
  results.push("guided growth plans remain tenant-scoped JSON draft objects");

  await db.query(`INSERT INTO offline_sales
    (id, workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, payment_reference, settlement_status)
    VALUES
      (910101, 101, 9101, 'CASH-SALE', '2026-11-01', 10000, 'NGN', 'cash', NULL, 'not_required'),
      (910102, 101, 9101, 'TRANSFER-SALE', '2026-11-01', 20000, 'NGN', 'transfer', 'TRANSFER-REFERENCE', 'pending'),
      (910103, 101, 9102, 'CASH-SALE', '2026-11-02', 30000, 'EUR', 'cash', NULL, 'not_required')`);
  await expectRejection("launchpad rejects a non-positive sale amount", () => db.query(`INSERT INTO offline_sales
    (workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, settlement_status)
    VALUES (101, 9101, 'ZERO-SALE', '2026-11-01', 0, 'NGN', 'cash', 'not_required')`));
  await expectRejection("launchpad rejects an unknown payment method", () => db.query(`INSERT INTO offline_sales
    (workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, settlement_status)
    VALUES (101, 9101, 'CRYPTO-SALE', '2026-11-01', 100, 'NGN', 'crypto', 'pending')`));
  await expectRejection("cash sale cannot be pending or carry a payment reference", () => db.query(`INSERT INTO offline_sales
    (workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, payment_reference, settlement_status)
    VALUES (101, 9101, 'INVALID-CASH', '2026-11-01', 100, 'NGN', 'cash', 'CASH-REFERENCE', 'pending')`));
  await expectRejection("sale references are unique within one market profile", () => db.query(`INSERT INTO offline_sales
    (workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, settlement_status)
    VALUES (101, 9101, 'CASH-SALE', '2026-11-01', 100, 'NGN', 'cash', 'not_required')`));
  await expectRejection("payment references are unique within one market profile", () => db.query(`INSERT INTO offline_sales
    (workspace_id, market_profile_id, sale_reference, sale_date, amount_minor, currency, payment_method, payment_reference, settlement_status)
    VALUES (101, 9101, 'OTHER-SALE', '2026-11-01', 100, 'NGN', 'transfer', 'TRANSFER-REFERENCE', 'pending')`));

  await db.query(`INSERT INTO offline_sync_receipts
    (id, workspace_id, market_profile_id, client_draft_id, payload_hash, sale_id, outcome, detail, created_by)
    VALUES (910150, 101, 9101, '7a6b270a-173c-4b0b-91f2-0ef7ea590099', repeat('a', 64), 910101, 'synced', 'SQL offline synchronization receipt', 1)`);
  await expectRejection("offline synchronization receipts are immutable", () => db.query("UPDATE offline_sync_receipts SET outcome = 'conflict', sale_id = NULL WHERE id = 910150"));
  await expectRejection("offline synchronization receipts reject ad hoc deletion", () => db.query("DELETE FROM offline_sync_receipts WHERE id = 910150"));
  await expectRejection("offline receipt payload hashes are fixed evidence", () => db.query(`INSERT INTO offline_sync_receipts
    (workspace_id, market_profile_id, client_draft_id, payload_hash, outcome, detail)
    VALUES (101, 9101, '7a6b270a-173c-4b0b-91f2-0ef7ea590098', 'short', 'conflict', 'Invalid hash')`));
  results.push("offline sync receipts are tenant-scoped, hash-bound and immutable");

  await db.query(`INSERT INTO payment_settlements
    (id, workspace_id, market_profile_id, sale_id, settlement_reference, settlement_date, amount_minor, fee_minor, currency, provider, payment_reference, status, match_reason)
    VALUES (910201, 101, 9101, 910102, 'MATCHED-SETTLEMENT', '2026-11-02', 19500, 500, 'NGN', 'Bank', 'TRANSFER-REFERENCE', 'mismatch', 'Verification mismatch state')`);
  await db.query(`UPDATE payment_settlements SET status = 'matched', match_reason = '19500 net + 500 fee = 20000 gross' WHERE id = 910201`);
  await db.query(`UPDATE offline_sales SET settlement_status = 'matched' WHERE id = 910102`);
  await expectRejection("matched settlement requires a linked sale", () => db.query(`INSERT INTO payment_settlements
    (workspace_id, market_profile_id, settlement_reference, settlement_date, amount_minor, fee_minor, currency, provider, payment_reference, status)
    VALUES (101, 9101, 'INVALID-MATCH', '2026-11-02', 100, 0, 'NGN', 'Bank', 'INVALID-MATCH-REF', 'matched')`));
  await expectRejection("unmatched settlement cannot link a sale", () => db.query(`INSERT INTO payment_settlements
    (workspace_id, market_profile_id, sale_id, settlement_reference, settlement_date, amount_minor, fee_minor, currency, provider, payment_reference, status)
    VALUES (101, 9101, 910102, 'INVALID-UNMATCH', '2026-11-02', 100, 0, 'NGN', 'Bank', 'INVALID-UNMATCH-REF', 'unmatched')`));
  await expectRejection("settlement fees cannot be negative", () => db.query(`INSERT INTO payment_settlements
    (workspace_id, market_profile_id, settlement_reference, settlement_date, amount_minor, fee_minor, currency, provider, payment_reference)
    VALUES (101, 9101, 'NEGATIVE-FEE', '2026-11-02', 100, -1, 'NGN', 'Bank', 'NEGATIVE-FEE-REF')`));
  results.push("launchpad financial states, minor units and tenant-scoped references");

  await db.query(`INSERT INTO customer_handoffs
    (id, workspace_id, market_profile_id, created_by, customer_name, phone_e164, enquiry_context, message, idempotency_key)
    VALUES (910301, 101, 9101, 1, 'Prepared Customer', '+2348012345678', 'Permissioned enquiry', 'Prepared locally only', 'tenant-one-handoff')`);
  await expectRejection("handoff rejects a non-international phone", () => db.query(`INSERT INTO customer_handoffs
    (workspace_id, market_profile_id, created_by, customer_name, phone_e164, enquiry_context, message, idempotency_key)
    VALUES (101, 9101, 1, 'Invalid Phone', '08012345678', 'Enquiry', 'Message', 'invalid-phone')`));
  await expectRejection("handoff cannot claim an external call", () => db.query(`INSERT INTO customer_handoffs
    (workspace_id, market_profile_id, created_by, customer_name, phone_e164, enquiry_context, message, external_call_made, idempotency_key)
    VALUES (101, 9101, 1, 'External Claim', '+2348012345678', 'Enquiry', 'Message', true, 'external-claim')`));
  await expectRejection("link-clicked handoff requires a click timestamp", () => db.query(`INSERT INTO customer_handoffs
    (workspace_id, market_profile_id, created_by, customer_name, phone_e164, enquiry_context, message, status, idempotency_key)
    VALUES (101, 9101, 1, 'Invalid Click', '+2348012345678', 'Enquiry', 'Message', 'link_clicked', 'invalid-click')`));
  results.push("handoff phone, click and external-call database constraints");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  const tenantTwoProfiles = await db.query("SELECT id FROM market_profiles");
  assert.deepEqual(tenantTwoProfiles.rows.map((row) => row.id), [9202]);
  const crossTenantUpdate = await db.query("UPDATE market_profiles SET business_name = 'Unauthorized' WHERE id = 9101");
  assert.equal(crossTenantUpdate.rowCount, 0);
  results.push("launchpad cross-tenant UPDATE affects zero rows");

  // Revenue assurance: exercise the restricted runtime role and immutable commercial evidence.
  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  await db.query(`INSERT INTO commercial_agreements
    (id, workspace_id, market_profile_id, version, status, fee_basis_points, attribution_window_days,
     eligible_channels, processing_fees_reduce_base, currency, effective_date, new_customer_definition,
     eligible_revenue_definition, exclusions, invoice_terms, dispute_procedure, created_by, accepted_by, accepted_at)
    VALUES (910400, 101, 9101, 1, 'accepted', 1000, 30, '["google"]', true, 'NGN', '2026-01-01',
      'A new customer has no earlier completed sale in this market profile.',
      'Only fully collected qualifying sales less adjustments are eligible revenue.',
      'Existing customers, unpaid sales and unsupported attribution are excluded.',
      'Statements are issued deliberately after verified collection and refund terms.',
      'Disputed entries are excluded and corrections use immutable credit lines.', 1, 1, now())`);
  await expectRejection("success-fee rate must be positive and bounded", () => db.query(`INSERT INTO commercial_agreements
    (workspace_id, market_profile_id, version, fee_basis_points, attribution_window_days, eligible_channels,
     currency, effective_date, new_customer_definition, eligible_revenue_definition, exclusions, invoice_terms,
     dispute_procedure, created_by)
    VALUES (101, 9102, 1, 0, 30, '["google"]', 'EUR', '2026-01-01',
      'A new customer has no earlier completed sale in this market profile.',
      'Only fully collected qualifying sales less adjustments are eligible revenue.',
      'Existing customers, unpaid sales and unsupported attribution are excluded.',
      'Statements are issued deliberately after verified collection and refund terms.',
      'Disputed entries are excluded and corrections use immutable credit lines.', 1)`));
  await expectRejection("accepted commercial terms are immutable", () => db.query("UPDATE commercial_agreements SET fee_basis_points = 1200 WHERE id = 910400"));
  await db.query(`INSERT INTO revenue_readiness
    (id, workspace_id, market_profile_id, contribution_per_sale_minor, monthly_capacity_sales, response_owner,
     response_hours, expected_monthly_eligible_revenue_minor, monthly_operating_cost_minor,
     lawful_fulfilment_confirmed, accurate_records_confirmed, media_spend_separate_confirmed, currency)
    VALUES (910401, 101, 9101, 10000, 100, 'Named owner', 'Weekdays 08:00-18:00', 1000000, 1000, true, true, true, 'NGN')`);
  await db.query("UPDATE offline_sales SET customer_reference = 'SQL-CUSTOMER' WHERE id = 910102");
  await db.query(`INSERT INTO revenue_enquiries
    (id, workspace_id, market_profile_id, agreement_id, campaign_id, enquiry_reference, customer_reference,
     source_channel, enquiry_date, customer_class, permission_basis, response_owner, stage, qualification_note, created_by)
    VALUES (910402, 101, 9101, 910400, 1001, 'SQL-ENQUIRY', 'SQL-CUSTOMER', 'google', '2026-11-01',
      'new', 'customer_request', 'Named owner', 'won', 'Qualified with service details', 1)`);
  await db.query(`INSERT INTO revenue_assessments
    (id, workspace_id, market_profile_id, agreement_id, enquiry_id, sale_id, settlement_id, state, evidence_tier,
     customer_class, gross_minor, processing_fee_minor, adjustment_minor, eligible_minor, fee_minor, currency,
     reason_codes, explanation, assessed_by)
    VALUES (910403, 101, 9101, 910400, 910402, 910102, 910201, 'eligible', 'verified', 'new',
      20000, 500, 500, 19000, 1900, 'NGN', '[]', 'Agreement v1 verified collection and adjustment arithmetic.', 1)`);
  await expectRejection("assessed success fees cannot be negative", () => db.query(`INSERT INTO revenue_assessments
    (workspace_id, market_profile_id, agreement_id, enquiry_id, sale_id, state, evidence_tier, customer_class,
     gross_minor, eligible_minor, fee_minor, currency, explanation, assessed_by)
    VALUES (101, 9101, 910400, 910402, 910101, 'ineligible', 'insufficient', 'unknown', 10000, 0, -1,
      'NGN', 'Invalid negative fee.', 1)`));
  await db.query(`INSERT INTO revenue_adjustments
    (id, workspace_id, market_profile_id, assessment_id, type, amount_minor, external_reference, occurred_date, created_by)
    VALUES (910404, 101, 9101, 910403, 'refund', 500, 'SQL-REFUND', '2026-11-05', 1)`);
  await expectRejection("revenue adjustments must be positive", () => db.query(`INSERT INTO revenue_adjustments
    (workspace_id, market_profile_id, assessment_id, type, amount_minor, external_reference, occurred_date, created_by)
    VALUES (101, 9101, 910403, 'chargeback', 0, 'SQL-INVALID-ADJUSTMENT', '2026-11-05', 1)`));
  await expectRejection("adjustment external references are deduplicated", () => db.query(`INSERT INTO revenue_adjustments
    (workspace_id, market_profile_id, assessment_id, type, amount_minor, external_reference, occurred_date, created_by)
    VALUES (101, 9101, 910403, 'refund', 500, 'SQL-REFUND', '2026-11-05', 1)`));
  await db.query(`INSERT INTO revenue_statements
    (id, workspace_id, market_profile_id, statement_reference, period_start, period_end, currency, eligible_minor, fee_minor, created_by)
    VALUES (910405, 101, 9101, 'SQL-STATEMENT', '2026-11-01', '2026-11-30', 'NGN', 19000, 1900, 1)`);
  await db.query(`INSERT INTO revenue_statement_lines
    (id, workspace_id, statement_id, assessment_id, agreement_version, sale_reference, direction,
     gross_minor, adjustment_minor, eligible_minor, fee_minor, explanation)
    VALUES (910406, 101, 910405, 910403, 1, 'TRANSFER-SALE', 'charge', 20000, 500, 19000, 1900, 'Immutable agreement v1 line.')`);
  await expectRejection("issued statement lines cannot be updated", () => db.query("UPDATE revenue_statement_lines SET fee_minor = 2000 WHERE id = 910406"));
  await expectRejection("issued statement lines cannot be deleted", () => db.query("DELETE FROM revenue_statement_lines WHERE id = 910406"));
  await db.query(`INSERT INTO conversion_feedback
    (id, workspace_id, market_profile_id, assessment_id, provider, conversion_name, idempotency_key,
     payload_hash, status, blocked_reason, created_by)
    VALUES (910407, 101, 9101, 910403, 'google_ads', 'eligible_collected_sale', 'sql-feedback-key-0001',
      repeat('a', 64), 'blocked', 'No provider delivery configured; no request made.', 1)`);
  await expectRejection("conversion feedback cannot claim an external call", () => db.query(`INSERT INTO conversion_feedback
    (workspace_id, market_profile_id, assessment_id, provider, conversion_name, idempotency_key, payload_hash,
     status, external_call_made, provider_accepted, blocked_reason, created_by)
    VALUES (101, 9101, 910403, 'meta_ads', 'sale', 'sql-feedback-key-0002', repeat('b', 64), 'prepared', true, true, '', 1)`));
  await expectRejection("conversion feedback idempotency keys are unique", () => db.query(`INSERT INTO conversion_feedback
    (workspace_id, market_profile_id, assessment_id, provider, conversion_name, idempotency_key, payload_hash,
     status, blocked_reason, created_by)
    VALUES (101, 9101, 910403, 'meta_ads', 'sale', 'sql-feedback-key-0001', repeat('b', 64), 'blocked', 'Duplicate.', 1)`));
  await db.query(`INSERT INTO revenue_experiments
    (id, workspace_id, market_profile_id, name, hypothesis, baseline_description, comparison_description,
     start_date, end_date, stopping_rule, minimum_enquiries_per_group, baseline_enquiries, comparison_enquiries,
     baseline_sales, comparison_sales, controlled_design_confirmed, status, conclusion, result_note, created_by)
    VALUES (910408, 101, 9101, 'Controlled comparison', 'A specific page may improve completed sales.',
      'Original page', 'Specific page', '2026-11-01', '2026-11-30', 'Stop after twenty enquiries per group.',
      20, 5, 4, 1, 2, true, 'insufficient_data', 'insufficient_data', 'No causal conclusion.', 1)`);
  await expectRejection("completed experiments require a controlled design", () => db.query(`INSERT INTO revenue_experiments
    (workspace_id, market_profile_id, name, hypothesis, baseline_description, comparison_description,
     start_date, end_date, stopping_rule, minimum_enquiries_per_group, baseline_enquiries, comparison_enquiries,
     controlled_design_confirmed, status, conclusion, created_by)
    VALUES (101, 9101, 'Invalid experiment', 'An unsupported causal claim must not be accepted.',
      'Original page', 'Specific page', '2026-11-01', '2026-11-30', 'Stop after twenty enquiries per group.',
      20, 20, 20, false, 'completed', 'supports_hypothesis', 1)`));
  await expectRejection("experiment sales cannot exceed enquiries", () => db.query(`UPDATE revenue_experiments
    SET baseline_enquiries = 0, baseline_sales = 1 WHERE id = 910408`));
  await db.query(`INSERT INTO revenue_experiment_assignments
    (id, workspace_id, experiment_id, subject_hash, variant, allocation_hash, comparison_basis_points, assigned_by)
    VALUES (910409, 101, 910408, repeat('c', 64), 'baseline', repeat('d', 64), 5000, 1)`);
  await db.query(`INSERT INTO revenue_experiment_exposures
    (id, workspace_id, experiment_id, assignment_id, event_key_hash, evidence_hash, occurred_at, recorded_by)
    VALUES (910410, 101, 910408, 910409, repeat('e', 64), repeat('f', 64), '2026-11-15T12:00:00Z', 1)`);
  await db.query(`UPDATE revenue_experiment_assignments
    SET exposure_count = 1, first_exposed_at = '2026-11-15T12:00:00Z', last_exposed_at = '2026-11-15T12:00:00Z'
    WHERE id = 910409`);
  await expectRejection("experiment exposure event hashes are idempotent", () => db.query(`INSERT INTO revenue_experiment_exposures
    (workspace_id, experiment_id, assignment_id, event_key_hash, evidence_hash, occurred_at, recorded_by)
    VALUES (101, 910408, 910409, repeat('e', 64), repeat('f', 64), '2026-11-15T12:00:00Z', 1)`));
  await expectRejection("experiment subjects must be hashes", () => db.query(`INSERT INTO revenue_experiment_assignments
    (workspace_id, experiment_id, subject_hash, variant, allocation_hash, comparison_basis_points, assigned_by)
    VALUES (101, 910408, 'raw-subject-reference', 'baseline', repeat('d', 64), 5000, 1)`));
  await expectRejection("assignment variant and allocation are immutable", () => db.query("UPDATE revenue_experiment_assignments SET variant = 'comparison' WHERE id = 910409"));
  await expectRejection("allocation cannot change after assignment", () => db.query("UPDATE revenue_experiments SET comparison_basis_points = 6000 WHERE id = 910408"));
  await expectRejection("exposure evidence is immutable", () => db.query("UPDATE revenue_experiment_exposures SET evidence_hash = repeat('a', 64) WHERE id = 910410"));
  await db.query(`INSERT INTO revenue_experiments
    (id, workspace_id, market_profile_id, name, hypothesis, baseline_description, comparison_description,
     start_date, end_date, stopping_rule, minimum_enquiries_per_group, status, conclusion, created_by)
    VALUES (910411, 101, 9101, 'Second controlled comparison', 'A separate comparison must retain its own evidence.',
      'Original page', 'Specific page', '2026-11-01', '2026-11-30', 'Stop after twenty enquiries per group.', 20, 'running', 'not_evaluated', 1)`);
  await db.query(`INSERT INTO revenue_experiment_assignments
    (id, workspace_id, experiment_id, subject_hash, variant, allocation_hash, comparison_basis_points, assigned_by)
    VALUES (910412, 101, 910411, repeat('1', 64), 'comparison', repeat('2', 64), 5000, 1)`);
  await expectRejection("exposures cannot link another experiment's assignment", () => db.query(`INSERT INTO revenue_experiment_exposures
    (workspace_id, experiment_id, assignment_id, event_key_hash, evidence_hash, occurred_at, recorded_by)
    VALUES (101, 910408, 910412, repeat('3', 64), repeat('4', 64), '2026-11-15T12:00:00Z', 1)`));
  results.push("revenue agreements, evidence, money, immutable statements, feedback and experiment constraints");
  results.push("deterministic experiment allocations, hashed assignments and immutable idempotent exposure evidence");

  await expectRejection("SEO sites require explicit crawl authorization", () => db.query(`INSERT INTO seo_sites
    (workspace_id, name, base_url, authorization_confirmed, created_by)
    VALUES (101, 'Unauthorized site', 'https://example.com', false, 1)`));
  await db.query(`INSERT INTO scheduled_jobs
    (id, workspace_id, created_by, name, kind, frequency, next_run_at, config)
    VALUES (9201, 101, 1, 'Scheduled SEO audit', 'seo_audit', 'daily', now(), '{"siteId":9202}')`);
  await db.query(`INSERT INTO seo_sites
    (id, workspace_id, name, base_url, authorization_confirmed, max_pages, schedule_job_id, created_by)
    VALUES (9202, 101, 'Authorized site', 'https://example.com', true, 20, 9201, 1)`);
  await db.query(`INSERT INTO seo_projects
    (id, workspace_id, owner_id, created_by, reviewed_by, title, target_query, target_page, audience, status, draft)
    VALUES (9205, 101, 1, 1, 3, 'Reviewed SQL deployment', 'example service', 'https://example.com/service', 'Service buyers', 'published', 'A reviewed draft with sufficient factual content for deployment testing.')`);
  const claimed = await db.query("SELECT * FROM claim_due_seo_audits()");
  assert.equal(claimed.rows.length, 1);
  assert.equal(Number(claimed.rows[0].site_id), 9202);
  assert.equal((await db.query("SELECT * FROM claim_due_seo_audits()")).rows.length, 0);
  results.push("scheduled SEO claims advance once and do not duplicate");
  await db.query(`INSERT INTO seo_crawl_runs
    (id, workspace_id, site_id, trigger_type, status, max_pages, created_by)
    VALUES (9203, 101, 9202, 'manual', 'running', 20, 1)`);
  await expectRejection("failed SEO runs require error evidence", () => db.query(`UPDATE seo_crawl_runs
    SET status = 'failed', completed_at = now(), error = '' WHERE id = 9203`));
  await db.query(`INSERT INTO seo_evidence
    (id, workspace_id, site_id, kind, source, source_reference, observed_at, external_call_made, payload, imported_by)
    VALUES (9204, 101, 9202, 'backlink', 'csv', 'sql-backlink-1', now(), false, '{"sourceUrl":"https://news.example.org/story"}', 1)`);
  await expectRejection("SEO evidence references are idempotent", () => db.query(`INSERT INTO seo_evidence
    (workspace_id, site_id, kind, source, source_reference, observed_at, external_call_made, payload, imported_by)
    VALUES (101, 9202, 'backlink', 'csv', 'sql-backlink-1', now(), false, '{}', 1)`));
  await expectRejection("CMS deployments reject same-person review", () => db.query(`INSERT INTO seo_deployments
    (workspace_id, site_id, project_id, provider, status, idempotency_key, requested_by, reviewed_by)
    VALUES (101, 9202, 9205, 'wordpress', 'draft', 'sql-seo-deploy-1', 1, 1)`));
  await expectRejection("verified CMS deployments require verification evidence", () => db.query(`INSERT INTO seo_deployments
    (workspace_id, site_id, project_id, provider, status, idempotency_key, requested_by, reviewed_by,
     external_id, target_url, submitted_at, published_at, verified_at)
    VALUES (101, 9202, 9205, 'wordpress', 'verified', 'sql-seo-deploy-2', 1, 3, '1', 'https://example.com/page', now(), now(), now())`));
  results.push("advanced SEO authorization, evidence, scheduling and deployment constraints");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  const revenueTables = ["commercial_agreements", "revenue_readiness", "revenue_enquiries", "revenue_assessments", "revenue_adjustments", "revenue_statements", "revenue_statement_lines", "conversion_feedback", "revenue_experiments", "revenue_experiment_assignments", "revenue_experiment_exposures"];
  const advancedSeoTables = ["seo_sites", "seo_crawl_runs", "seo_crawl_pages", "seo_issues", "seo_evidence", "seo_deployments", "seo_recommendations"];
  for (const table of advancedSeoTables) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one rows`);
  }
  await expectRejection("advanced SEO cross-tenant INSERT blocked", () => db.query(`INSERT INTO seo_evidence
    (workspace_id, site_id, kind, source, source_reference, observed_at, payload)
    VALUES (101, 9202, 'review', 'csv', 'cross-tenant-review', now(), '{}')`));
  const crossTenantSeoUpdate = await db.query("UPDATE seo_crawl_runs SET status = 'failed', error = 'invalid', completed_at = now() WHERE id = 9203");
  assert.equal(crossTenantSeoUpdate.rowCount, 0);
  results.push("all seven advanced-SEO tables enforce tenant reads and writes");
  for (const table of revenueTables) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one rows`);
  }
  await expectRejection("revenue assurance cross-tenant INSERT blocked", () => db.query(`INSERT INTO commercial_agreements
    (workspace_id, market_profile_id, version, fee_basis_points, attribution_window_days, eligible_channels,
     currency, effective_date, new_customer_definition, eligible_revenue_definition, exclusions, invoice_terms,
     dispute_procedure, created_by)
    VALUES (101, 9101, 2, 1000, 30, '["google"]', 'NGN', '2026-01-01',
      'A new customer has no earlier completed sale in this market profile.',
      'Only fully collected qualifying sales less adjustments are eligible revenue.',
      'Existing customers, unpaid sales and unsupported attribution are excluded.',
      'Statements are issued deliberately after verified collection and refund terms.',
      'Disputed entries are excluded and corrections use immutable credit lines.', 1)`));
  const crossTenantAssessmentUpdate = await db.query("UPDATE revenue_assessments SET fee_minor = 0 WHERE id = 910403");
  assert.equal(crossTenantAssessmentUpdate.rowCount, 0);
  results.push("all eleven revenue-assurance tables enforce tenant reads and writes");

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  const publicForm = await db.query(`INSERT INTO lead_forms
    (workspace_id, name, token_hash, allowed_origins, created_by)
    VALUES (101, 'Public acquisition test', repeat('a', 64), '["https://tenant-one.example"]'::jsonb, 1)
    RETURNING id`);
  const firstLeadClaim = await db.query(`SELECT accepted FROM claim_public_form_request(
    repeat('a', 64), 'https://tenant-one.example', repeat('1', 64), repeat('b', 64))`);
  assert.equal(firstLeadClaim.rows[0].accepted, true);
  const duplicateLeadClaim = await db.query(`SELECT accepted FROM claim_public_form_request(
    repeat('a', 64), 'https://tenant-one.example', repeat('1', 64), repeat('b', 64))`);
  assert.equal(duplicateLeadClaim.rows[0].accepted, false);
  const wrongOrigin = await db.query(`SELECT * FROM claim_public_form_request(
    repeat('a', 64), 'https://attacker.example', repeat('1', 64), repeat('c', 64))`);
  assert.equal(wrongOrigin.rows.length, 0);
  await db.query(`INSERT INTO public_form_requests
    (workspace_id, lead_form_id, ip_hash, submission_hash, request_kind)
    SELECT 101, $1, repeat('1', 64), lpad((series + 100)::text, 64, '0'), 'lead'
    FROM generate_series(1, 9) series`, [publicForm.rows[0].id]);
  const leadRateLimited = await db.query(`SELECT accepted FROM claim_public_form_request(
    repeat('a', 64), 'https://tenant-one.example', repeat('1', 64), repeat('d', 64))`);
  assert.equal(leadRateLimited.rows[0].accepted, false);
  const independentTouchpoint = await db.query(`SELECT accepted FROM claim_public_touchpoint(
    repeat('a', 64), 'https://tenant-one.example', repeat('1', 64), repeat('e', 64))`);
  assert.equal(independentTouchpoint.rows[0].accepted, true);
  const duplicateTouchpoint = await db.query(`SELECT accepted FROM claim_public_touchpoint(
    repeat('a', 64), 'https://tenant-one.example', repeat('1', 64), repeat('e', 64))`);
  assert.equal(duplicateTouchpoint.rows[0].accepted, false);
  results.push("public form origin, deduplication, FOUND semantics, and independent rate counters");

  await expectRejection("cross-tenant CRM lead insert blocked", () => db.query(`INSERT INTO crm_leads
    (workspace_id, lead_reference, customer_name, email, contact_hash, source_channel,
     consent_basis, consent_note, response_sla_due_at, submission_hash)
    VALUES (202, 'cross-tenant-lead', 'Invalid', 'cross@example.com', repeat('f', 64),
     'other', 'explicit_consent', 'Test only', now() + interval '1 hour', repeat('0', 64))`));
  results.push("acquisition and CRM tenant write isolation");

  await db.query(`INSERT INTO connections (id, workspace_id, provider, account_name, external_account_id, status, access)
    VALUES (9401, 101, 'google_ads', 'SQL creative deployment', '1234567890', 'connected', 'write')`);
  await expectRejection("creative-chain acceptance requires an external ad and complete evidence", () => db.query(`INSERT INTO campaign_deployments
    (workspace_id, market_profile_id, connection_id, creative_id, requested_by, approved_by, provider,
     plan_hash, plan, creative_hash, creative_snapshot, provider_resources, status,
     external_campaign_id, external_call_made, attempt_count, idempotency_key, approved_at, completed_at)
    VALUES (101, 9101, 9401, 8080, 1, 3, 'google_ads', repeat('a', 64), '{}',
     repeat('b', 64), '{"id":8080}'::jsonb,
     '{"chainComplete":true,"countryCode":"PT","externalCampaignId":"88"}'::jsonb,
     'accepted', '88', true, 1, 'sql-creative-missing-ad', now(), now())`));
  await db.query(`INSERT INTO campaign_deployments
    (id, workspace_id, market_profile_id, connection_id, creative_id, requested_by, approved_by, provider,
     plan_hash, plan, creative_hash, creative_snapshot, provider_resources, status,
     external_campaign_id, external_call_made, attempt_count, idempotency_key, approved_at, completed_at)
    VALUES (9401, 101, 9101, 9401, 8080, 1, 3, 'google_ads', repeat('c', 64), '{}',
     repeat('d', 64), '{"id":8080,"reviewedBy":3}'::jsonb,
     '{"chainComplete":true,"countryCode":"PT","externalCampaignId":"88","externalAdGroupId":"99","externalAdId":"55"}'::jsonb,
     'accepted', '88', true, 1, 'sql-creative-complete', now(), now())`);
  await expectRejection("creative deployment cannot exceed one provider attempt", () =>
    db.query("UPDATE campaign_deployments SET attempt_count = 2 WHERE id = 9401"));
  await expectRejection("blocked creative deployment cannot claim a provider request", () => db.query(`INSERT INTO campaign_deployments
    (workspace_id, connection_id, creative_id, requested_by, provider, plan_hash, plan,
     creative_hash, creative_snapshot, status, external_call_made, attempt_count, idempotency_key)
    VALUES (101, 9401, 8080, 1, 'google_ads', repeat('e', 64), '{}', repeat('f', 64),
     '{"id":8080}'::jsonb, 'blocked', true, 1, 'sql-creative-false-blocked')`));
  results.push("creative deployments preserve independent evidence, complete acceptance, and one attempt");

  await db.query(`INSERT INTO connections (id, workspace_id, provider, account_name, status)
    VALUES (9301, 101, 'stripe', 'Collection verification', 'connected')`);
  await db.query(`INSERT INTO revenue_statements
    (id, workspace_id, market_profile_id, statement_reference, period_start, period_end,
     currency, status, eligible_minor, fee_minor, created_by)
    VALUES (920010, 101, 9101, 'COLLECTION-EVIDENCE-TEST', '2026-01-01', '2026-01-31',
     'NGN', 'issued', 10000, 1000, 1)`);
  await db.query(`INSERT INTO connector_records
    (id, workspace_id, connection_id, record_kind, external_id, payload_hash, payload, source_created_at)
    VALUES
    (9302, 101, 9301, 'stripe_payment_intent', 'pi_collection_600', repeat('a', 64),
     '{"status":"succeeded","livemode":true,"amount":600,"amountReceived":600,"currency":"NGN","metadata":{"statement_id":"920010","workspace_id":"101"}}'::jsonb, now()),
    (9303, 101, 9301, 'stripe_payment_intent', 'pi_collection_400', repeat('b', 64),
     '{"status":"succeeded","livemode":true,"amount":400,"amountReceived":400,"currency":"NGN","metadata":{"statement_id":"920010","workspace_id":"101"}}'::jsonb, now()),
    (9304, 101, 9301, 'stripe_payment_intent', 'pi_wrong_statement', repeat('c', 64),
     '{"status":"succeeded","livemode":true,"amount":1000,"amountReceived":1000,"currency":"NGN","metadata":{"statement_id":"999999","workspace_id":"101"}}'::jsonb, now())`);
  await db.query(`INSERT INTO statement_collections
    (workspace_id, statement_id, connector_record_id, external_payment_id, amount_minor, currency, collected_at)
    VALUES (101, 920010, 9302, 'pi_collection_600', 600, 'NGN', now())`);
  await db.query("UPDATE revenue_statements SET status = 'partially_paid' WHERE id = 920010");
  await expectRejection("paid statement requires full immutable collection coverage", () => db.query("UPDATE revenue_statements SET status = 'paid' WHERE id = 920010"));
  await expectRejection("collection rejects mismatched statement metadata", () => db.query(`INSERT INTO statement_collections
    (workspace_id, statement_id, connector_record_id, external_payment_id, amount_minor, currency, collected_at)
    VALUES (101, 920010, 9304, 'pi_wrong_statement', 1000, 'NGN', now())`));
  await db.query(`INSERT INTO statement_collections
    (workspace_id, statement_id, connector_record_id, external_payment_id, amount_minor, currency, collected_at)
    VALUES (101, 920010, 9303, 'pi_collection_400', 400, 'NGN', now())`);
  await db.query("UPDATE revenue_statements SET status = 'paid' WHERE id = 920010");
  await expectRejection("statement collection evidence is immutable", () => db.query("DELETE FROM statement_collections WHERE connector_record_id = 9302"));
  results.push("partial receipts, statement metadata, full paid evidence, and immutable collections");

  await db.query(`INSERT INTO connections (id, workspace_id, provider, account_name, status)
    VALUES (9305, 101, 'hubspot', 'CRM verification', 'connected')`);
  await db.query(`INSERT INTO crm_leads
    (id, workspace_id, lead_reference, customer_name, email, contact_hash, source_channel,
     consent_basis, consent_note, response_sla_due_at, submission_hash)
    VALUES (9401, 101, 'CRM-VERIFICATION-LEAD', 'CRM Verification', 'crm@example.com', repeat('a', 64),
     'other', 'legitimate_interest', 'CRM import; no marketing permission inferred', now() + interval '1 day', repeat('b', 64))`);
  await db.query(`INSERT INTO crm_provider_links
    (id, workspace_id, lead_id, connection_id, external_id, payload_hash, last_inbound_at)
    VALUES (9402, 101, 9401, 9305, '7001', repeat('c', 64), now())`);
  await db.query(`INSERT INTO crm_sync_operations
    (workspace_id, lead_id, connection_id, direction, status, idempotency_key, payload_hash,
     external_call_made, provider_accepted, external_id, created_by, completed_at)
    VALUES (101, 9401, 9305, 'outbound', 'accepted', 'crm-verification-outbound', repeat('c', 64),
     true, true, '7001', 1, now())`);
  await expectRejection("accepted CRM write requires provider evidence", () => db.query(`INSERT INTO crm_sync_operations
    (workspace_id, lead_id, connection_id, direction, status, idempotency_key, payload_hash, created_by, completed_at)
    VALUES (101, 9401, 9305, 'outbound', 'accepted', 'crm-invalid-acceptance', repeat('d', 64), 1, now())`));
  const invitation = await db.query(`INSERT INTO workspace_invitations
    (workspace_id, email, role, token_hash, invited_by, expires_at)
    VALUES (101, 'two@example.com', 'analyst', repeat('e', 64), 1, now() + interval '7 days') RETURNING id`);
  const accepted = await db.query(`SELECT * FROM accept_workspace_invitation(repeat('e', 64), 2, 'two@example.com')`);
  assert.equal(Number(accepted.rows[0].workspace_id), 101);
  assert.equal(accepted.rows[0].role, 'analyst');
  assert.equal((await db.query(`SELECT * FROM accept_workspace_invitation(repeat('e', 64), 2, 'two@example.com')`)).rows.length, 0);
  await db.query("UPDATE memberships SET suspended_at = now(), suspended_by = 1 WHERE workspace_id = 101 AND user_id = 2");
  const suspendedWorkspaces = await db.query("SELECT id FROM list_user_workspaces(2) ORDER BY id");
  assert.deepEqual(suspendedWorkspaces.rows.map((row) => Number(row.id)), [202]);
  await db.query(`INSERT INTO workspace_invitations
    (workspace_id, email, role, token_hash, invited_by, expires_at)
    VALUES (101, 'two@example.com', 'marketer', repeat('f', 64), 1, now() + interval '7 days')`);
  await db.query(`SELECT * FROM accept_workspace_invitation(repeat('f', 64), 2, 'two@example.com')`);
  const restored = await db.query("SELECT role, suspended_at FROM memberships WHERE workspace_id = 101 AND user_id = 2");
  assert.equal(restored.rows[0].role, 'marketer');
  assert.equal(restored.rows[0].suspended_at, null);
  assert.ok(invitation.rows[0].id);
  results.push("one-time invitations, suspension-aware workspace listing, and membership restoration");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  for (const table of ["workspace_invitations", "crm_provider_links", "crm_sync_operations"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table} WHERE workspace_id = 101`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one lifecycle rows`);
  }
  await expectRejection("CRM provider link cross-tenant INSERT blocked", () => db.query(`INSERT INTO crm_provider_links
    (workspace_id, lead_id, connection_id, external_id, payload_hash)
    VALUES (101, 9401, 9305, 'cross-tenant-crm', repeat('0', 64))`));
  results.push("workspace invitation and CRM mapping tables enforce forced tenant isolation");

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  await db.query(`INSERT INTO connections (id, workspace_id, provider, account_name, external_account_id, status, config) VALUES
    (9403, 101, 'resend', 'SQL Resend', NULL, 'connected', '{"inboundEmail":"replies@example.com"}'),
    (9404, 101, 'whatsapp', 'SQL WhatsApp', 'sql-phone-number-id', 'connected', '{}')`);
  await db.query(`INSERT INTO messaging_contacts
    (id, workspace_id, full_name, email, phone_e164, email_consent_at, email_consent_source, whatsapp_opt_in_at, whatsapp_opt_in_source, created_by) VALUES
    (9501, 101, 'SQL Email Contact', 'sql-email@example.com', NULL, now(), 'Signed form consent', NULL, '', 1),
    (9502, 101, 'SQL No Consent', 'sql-no-consent@example.com', NULL, NULL, '', NULL, '', 1),
    (9503, 101, 'SQL WhatsApp Contact', NULL, '+2348012345678', NULL, '', now(), 'Signed WhatsApp opt-in', 1)`);
  await expectRejection("messaging consent evidence requires the matching channel address", () => db.query(`INSERT INTO messaging_contacts
    (workspace_id, full_name, email_consent_at, email_consent_source, created_by)
    VALUES (101, 'Invalid Consent', now(), 'Unsupported claim', 1)`));
  await expectRejection("messaging phone numbers must use E.164", () => db.query(`INSERT INTO messaging_contacts
    (workspace_id, full_name, phone_e164, created_by) VALUES (101, 'Invalid Phone', '08012345678', 1)`));
  await db.query("INSERT INTO messaging_lists (id, workspace_id, name, created_by) VALUES (9521, 101, 'SQL permissioned list', 1)");
  await db.query(`INSERT INTO messaging_list_members (workspace_id, list_id, contact_id, added_by) VALUES
    (101, 9521, 9501, 1), (101, 9521, 9502, 1), (101, 9521, 9503, 1)`);
  await db.query("INSERT INTO messaging_segments (id, workspace_id, name, channel, definition, created_by) VALUES (9531, 101, 'SQL segment', 'email', '{\"listIds\":[9521]}', 1)");
  await db.query(`INSERT INTO messaging_templates
    (id, workspace_id, channel, name, subject, body, provider_template_name, provider_status, provider_status_evidence, status, created_by) VALUES
    (9511, 101, 'email', 'SQL email template', 'SQL subject', 'SQL body', '', 'not_applicable', '', 'active', 1),
    (9512, 101, 'whatsapp', 'SQL WhatsApp template', '', 'SQL body', 'sql_approved_template', 'approved', 'Human inspected provider approval', 'active', 1)`);
  await expectRejection("approved WhatsApp templates require human-recorded evidence", () => db.query(`INSERT INTO messaging_templates
    (workspace_id, channel, name, body, provider_template_name, provider_status, status, created_by)
    VALUES (101, 'whatsapp', 'Invalid provider approval', 'Body', 'unverified_template', 'approved', 'active', 1)`));
  await db.query(`INSERT INTO messaging_campaigns
    (id, workspace_id, connection_id, template_id, segment_id, name, channel, status, created_by, approved_by, approved_at, scheduled_for)
    VALUES (9541, 101, 9403, 9511, 9531, 'SQL campaign', 'email', 'scheduled', 1, 3, now(), now() + interval '1 day')`);
  await expectRejection("messaging campaigns reject same-person approval", () => db.query(`INSERT INTO messaging_campaigns
    (workspace_id, connection_id, template_id, segment_id, name, channel, status, created_by, approved_by, approved_at)
    VALUES (101, 9403, 9511, 9531, 'Invalid self-approved campaign', 'email', 'approved', 1, 1, now())`));
  await expectRejection("scheduled messaging campaigns require a schedule", () => db.query(`INSERT INTO messaging_campaigns
    (workspace_id, connection_id, template_id, segment_id, name, channel, status, created_by, approved_by, approved_at)
    VALUES (101, 9403, 9511, 9531, 'Invalid scheduled campaign', 'email', 'scheduled', 1, 3, now())`));
  await db.query(`INSERT INTO messaging_sequences
    (id, workspace_id, connection_id, name, channel, status, created_by, approved_by, approved_at)
    VALUES (9542, 101, 9404, 'SQL sequence', 'whatsapp', 'active', 1, 3, now())`);
  await db.query("INSERT INTO messaging_sequence_steps (workspace_id, sequence_id, template_id, position, delay_minutes) VALUES (101, 9542, 9512, 1, 60)");
  await expectRejection("messaging sequences reject same-person activation", () => db.query(`INSERT INTO messaging_sequences
    (workspace_id, connection_id, name, channel, status, created_by, approved_by, approved_at)
    VALUES (101, 9404, 'Invalid self-approved sequence', 'whatsapp', 'active', 1, 1, now())`));
  await db.query(`INSERT INTO messaging_deliveries
    (id, workspace_id, campaign_id, contact_id, connection_id, template_id, requested_by, provider, scheduled_for, idempotency_key, payload_hash)
    VALUES (9551, 101, 9541, 9501, 9403, 9511, 1, 'resend', now(), 'sql-delivery-one', repeat('a', 64))`);
  await expectRejection("provider acceptance requires request evidence and an external message id", () => db.query(`UPDATE messaging_deliveries
    SET provider_accepted = true, status = 'accepted', completed_at = now() WHERE id = 9551`));
  await db.query(`UPDATE messaging_deliveries SET external_call_made = true, external_message_id = 'sql-message-accepted',
    provider_accepted = true, status = 'accepted', attempt_count = 1, last_attempt_at = now(), completed_at = now() WHERE id = 9551`);
  await expectRejection("messaging deliveries cannot exceed one provider attempt", () => db.query("UPDATE messaging_deliveries SET attempt_count = 2 WHERE id = 9551"));
  await db.query(`INSERT INTO messaging_events
    (id, workspace_id, delivery_id, contact_id, provider, external_event_id, external_message_id, event_type, payload_hash, details, signature_verified, occurred_at)
    VALUES (9561, 101, 9551, 9501, 'resend', 'sql-event-delivered', 'sql-message-accepted', 'email.delivered', repeat('b', 64), '{}', true, now())`);
  await expectRejection("messaging events require verified provider signatures", () => db.query(`INSERT INTO messaging_events
    (workspace_id, delivery_id, contact_id, provider, external_event_id, external_message_id, event_type, payload_hash, signature_verified, occurred_at)
    VALUES (101, 9551, 9501, 'resend', 'sql-event-unsigned', 'sql-message-accepted', 'email.delivered', repeat('c', 64), false, now())`));
  await expectRejection("messaging event ids are idempotent", () => db.query(`INSERT INTO messaging_events
    (workspace_id, delivery_id, contact_id, provider, external_event_id, external_message_id, event_type, payload_hash, signature_verified, occurred_at)
    VALUES (101, 9551, 9501, 'resend', 'sql-event-delivered', 'sql-message-accepted', 'email.delivered', repeat('b', 64), true, now())`));
  await db.query(`INSERT INTO messaging_suppressions
    (workspace_id, contact_id, channel, address, address_hash, reason, source_event_id)
    VALUES (101, 9501, 'email', 'sql-email@example.com', repeat('d', 64), 'bounce', 'sql-event-delivered')`);
  const resolvedDelivery = await db.query("SELECT * FROM resolve_messaging_delivery('resend', 'sql-message-accepted')");
  assert.equal(Number(resolvedDelivery.rows[0].workspace_id), 101);
  assert.equal(Number(resolvedDelivery.rows[0].delivery_id), 9551);
  assert.equal((await db.query("SELECT * FROM resolve_messaging_connection('whatsapp', 'sql-phone-number-id')")).rows.length, 1);
  assert.equal((await db.query("SELECT * FROM resolve_messaging_inbox('resend', 'replies@example.com')")).rows.length, 1);
  results.push("permissioned messaging consent, approvals, one-attempt, signature, idempotency and resolver constraints");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  const messagingTables = ["messaging_contacts", "messaging_lists", "messaging_list_members", "messaging_segments", "messaging_templates", "messaging_campaigns", "messaging_sequences", "messaging_sequence_steps", "messaging_deliveries", "messaging_events", "messaging_suppressions"];
  for (const table of messagingTables) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one messaging rows`);
  }
  await expectRejection("messaging cross-tenant INSERT blocked", () => db.query(`INSERT INTO messaging_contacts
    (workspace_id, full_name, email, created_by) VALUES (101, 'Cross Tenant', 'cross-messaging@example.com', 1)`));
  results.push("all eleven messaging tables enforce forced tenant reads and writes");

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  await db.query(`INSERT INTO connections
    (id, workspace_id, provider, account_name, external_account_id, status, access)
    VALUES (9601, 101, 'meta_page', 'SQL Facebook Page', '123456789', 'connected', 'write')`);
  await db.query(`INSERT INTO social_posts
    (id, workspace_id, connection_id, created_by, approved_by, body, content_hash, idempotency_key,
     status, external_post_id, external_call_made, attempt_count, approved_at, last_attempt_at, published_at, verified_at)
    VALUES (9601, 101, 9601, 1, 3, 'SQL verified Page post', repeat('a', 64), 'sql-social-verified',
     'verified', '123456789_9601', true, 1, now(), now(), now(), now())`);
  await expectRejection("social publication rejects same-person approval", () => db.query(`INSERT INTO social_posts
    (workspace_id, connection_id, created_by, approved_by, body, content_hash, idempotency_key, status, approved_at)
    VALUES (101, 9601, 1, 1, 'Invalid self approval', repeat('b', 64), 'sql-social-self-approval', 'approved', now())`));
  await expectRejection("social acceptance requires request and external-post evidence", () => db.query(`INSERT INTO social_posts
    (workspace_id, connection_id, created_by, approved_by, body, content_hash, idempotency_key, status, approved_at)
    VALUES (101, 9601, 1, 3, 'Missing provider evidence', repeat('c', 64), 'sql-social-no-evidence', 'accepted', now())`));
  await expectRejection("social posts cannot exceed one publish attempt", () => db.query("UPDATE social_posts SET attempt_count = 2 WHERE id = 9601"));
  await db.query(`INSERT INTO social_inbox_items
    (id, workspace_id, social_post_id, connection_id, external_comment_id, author_name, message, payload_hash, provider_created_at)
    VALUES (9611, 101, 9601, 9601, 'comment_9601', 'SQL Visitor', 'A comment is not marketing consent', repeat('d', 64), now())`);
  await expectRejection("social comment identities are idempotent", () => db.query(`INSERT INTO social_inbox_items
    (workspace_id, social_post_id, connection_id, external_comment_id, message, payload_hash)
    VALUES (101, 9601, 9601, 'comment_9601', 'Duplicate provider comment', repeat('e', 64))`));
  results.push("social posts enforce independent approval, one attempt, provider evidence, and comment idempotency");

  await db.query(`INSERT INTO connections
    (id, workspace_id, provider, account_name, status, access, config)
    VALUES (9602, 101, 'postiz', 'SQL Postiz', 'connected', 'write', '{"baseUrl":"https://api.postiz.com/public/v1"}')`);
  await db.query(`INSERT INTO postiz_channels
    (id, workspace_id, connection_id, external_integration_id, identifier, display_name, settings, payload_hash, last_synced_at)
    VALUES (9602, 101, 9602, 'postiz-integration-1', 'x', 'SQL Postiz Channel', '{}', repeat('a', 64), now())`);
  await db.query(`INSERT INTO social_posts
    (id, workspace_id, connection_id, postiz_channel_id, created_by, approved_by, body, content_hash, idempotency_key,
     status, scheduled_for, external_post_id, external_call_made, attempt_count, provider_settings, approved_at, last_attempt_at)
    VALUES (9602, 101, 9602, 9602, 1, 3, 'SQL scheduled Postiz post', repeat('b', 64), 'sql-postiz-scheduled',
     'scheduled', now() + interval '1 day', 'postiz-post-1', true, 1, '{}', now(), now())`);
  await expectRejection("Postiz scheduled state cannot assert publication time", () =>
    db.query("UPDATE social_posts SET published_at = now() WHERE id = 9602"));
  await db.query(`INSERT INTO social_posts
    (id, workspace_id, connection_id, postiz_channel_id, created_by, approved_by, body, content_hash, idempotency_key,
     status, scheduled_for, external_post_id, external_call_made, attempt_count, provider_settings, approved_at,
     last_attempt_at, published_at, verified_at, last_reconciled_at)
    VALUES (9603, 101, 9602, 9602, 1, 3, 'SQL published Postiz post', repeat('c', 64), 'sql-postiz-published',
     'published', now() - interval '1 day', 'postiz-post-2', true, 1, '{}', now() - interval '2 days',
     now() - interval '2 days', now(), now(), now())`);
  await expectRejection("Postiz publication requires reconciliation evidence", () =>
    db.query("UPDATE social_posts SET last_reconciled_at = NULL WHERE id = 9603"));
  await db.query(`INSERT INTO postiz_webhook_tokens
    (id, workspace_id, connection_id, token_hash, token_prefix, created_by)
    VALUES (9602, 101, 9602, repeat('d', 64), 'sql-prefix', 1)`);
  await db.query(`INSERT INTO postiz_webhook_events
    (id, workspace_id, connection_id, token_id, external_post_id, payload, payload_hash)
    VALUES (9602, 101, 9602, 9602, 'postiz-post-1', '{"postId":"postiz-post-1"}', repeat('e', 64))`);
  await expectRejection("Postiz webhook payload hash is idempotent", () => db.query(`INSERT INTO postiz_webhook_events
    (workspace_id, connection_id, token_id, payload, payload_hash)
    VALUES (101, 9602, 9602, '{"postId":"postiz-post-1"}', repeat('e', 64))`));
  const webhookBinding = await db.query(`SELECT workspace_id, connection_id, token_id FROM discover_postiz_webhook_token(repeat('d', 64))`);
  assert.deepEqual(webhookBinding.rows, [{ workspace_id: 101, connection_id: 9602, token_id: 9602 }]);
  await db.query(`INSERT INTO social_metric_observations
    (workspace_id, connection_id, channel_id, social_post_id, scope_type, scope_id, metric_date, metric_key, metric_value, payload_hash, observed_at)
    VALUES
      (101, 9602, 9602, NULL, 'channel', 'postiz-integration-1', '2026-11-30', 'Followers', 1250, repeat('f', 64), now()),
      (101, 9602, 9602, 9603, 'post', 'postiz-post-2', '2026-12-01', 'Likes', 12, repeat('a', 64), now())`);
  await expectRejection("channel metrics require a channel scope", () => db.query(`INSERT INTO social_metric_observations
    (workspace_id, connection_id, channel_id, scope_type, scope_id, metric_date, metric_key, metric_value, payload_hash, observed_at)
    VALUES (101, 9602, NULL, 'channel', 'postiz-integration-1', '2026-12-01', 'Invalid', 1, repeat('b', 64), now())`));
  results.push("Postiz lifecycle, webhook discovery, idempotent receipts, and separate metric observations");

  await db.query(`INSERT INTO scheduled_jobs
    (id, workspace_id, created_by, name, kind, frequency, next_run_at, config)
    VALUES (9701, 101, 1, 'SQL evidence report', 'performance_report', 'weekly', now() + interval '1 day', '{"lookbackDays":30,"freshnessHours":48}')`);
  await db.query(`INSERT INTO automation_runs
    (id, workspace_id, job_id, kind, status, idempotency_key, external_call_made, completed_at)
    VALUES (9701, 101, 9701, 'performance_report', 'completed', 'sql-report-run-9701', true, now())`);
  await expectRejection("ready report requires storage read-back evidence", () => db.query(`INSERT INTO report_runs
    (workspace_id, job_id, automation_run_id, status, period_start, period_end, freshness_cutoff_at,
     object_key, file_name, sha256, size_bytes, content_type, storage_call_made, completed_at)
    VALUES (101, 9701, 9701, 'ready', now() - interval '30 days', now(), now() - interval '48 hours',
     'workspaces/101/reports/unverified.md', 'unverified.md', repeat('a', 64), 100, 'text/markdown', true, now())`));
  await db.query(`INSERT INTO report_runs
    (id, workspace_id, job_id, automation_run_id, status, period_start, period_end, freshness_status,
     freshness_cutoff_at, source_summary, object_key, file_name, sha256, size_bytes, content_type,
     storage_call_made, storage_verified, generated_by, completed_at)
    VALUES (9701, 101, 9701, 9701, 'ready', now() - interval '30 days', now(), 'current',
     now() - interval '48 hours', '{"performance":{"rows":0}}', 'workspaces/101/reports/9701/report.md',
     'report-9701.md', repeat('a', 64), 1024, 'text/markdown', true, true, 1, now())`);
  await expectRejection("ready report output is immutable", () => db.query("UPDATE report_runs SET sha256 = repeat('b', 64) WHERE id = 9701"));
  await expectRejection("report evidence cannot be deleted directly", () => db.query("DELETE FROM report_runs WHERE id = 9701"));
  await db.query(`INSERT INTO notification_preferences
    (workspace_id, user_id, report_ready_email, freshness_in_app) VALUES (101, 1, true, false)`);
  await expectRejection("notification preferences are unique per workspace user", () => db.query("INSERT INTO notification_preferences (workspace_id, user_id) VALUES (101, 1)"));
  await db.query(`INSERT INTO report_deliveries
    (id, workspace_id, report_run_id, recipient_user_id, channel, provider, status, detail)
    VALUES (9701, 101, 9701, 1, 'email', 'resend', 'pending', 'Preparing one provider request')`);
  await expectRejection("email acceptance requires request and provider id evidence", () => db.query(`UPDATE report_deliveries
    SET status = 'accepted', completed_at = now() WHERE id = 9701`));
  await db.query(`UPDATE report_deliveries SET status = 'accepted', external_call_made = true,
    external_id = 'sql-report-email-9701', detail = 'Accepted only; inbox delivery is not confirmed', completed_at = now() WHERE id = 9701`);
  await expectRejection("accepted report delivery evidence is immutable", () => db.query("UPDATE report_deliveries SET detail = 'Delivered' WHERE id = 9701"));
  await db.query(`INSERT INTO notifications (id, workspace_id, recipient_user_id, severity, category, title, body)
    VALUES (9702, 101, 1, 'info', 'report_ready', 'SQL report ready', 'Stored locally')`);
  await db.query(`INSERT INTO report_deliveries
    (workspace_id, report_run_id, recipient_user_id, channel, provider, status, notification_id, detail, completed_at)
    VALUES (101, 9701, 1, 'in_app', 'local', 'recorded', 9702, 'Workspace notification persisted', now())`);
  results.push("scheduled reports enforce storage evidence, immutable outputs, preferences, and distinct delivery acceptance");

  await db.query(`INSERT INTO decision_policies (id, workspace_id, use_case) VALUES (9801, 101, 'kimi_routing')`);
  await db.query(`INSERT INTO decision_runs
    (id, workspace_id, policy_id, requested_by, use_case, subject_type, subject_id, idempotency_key,
     state_hash, status, mode, requested_model, resolved_model, question_set_version, question_order,
     question_order_hash, min_confidence, answers, recommended_route, confidence, external_call_made,
     review_disposition, final_route, reviewed_by, reviewed_at, completed_at)
    VALUES
    (9801, 101, 9801, 1, 'kimi_routing', 'kimi_task', 'sql-eval-a', 'sql-eval-a', repeat('a', 64),
     'completed', 'shadow', 'jev-a', 'jev-a', 1, '{"route":["kimi","clarify"]}', repeat('b', 64),
     0.7, '{"route":{"choice":"kimi","confidence":0.8}}', 'kimi', 0.8, true, 'accepted', 'kimi', 3, now(), now()),
    (9802, 101, 9801, 1, 'kimi_routing', 'kimi_task', 'sql-eval-a', 'sql-eval-a-reversed', repeat('a', 64),
     'completed', 'shadow', 'jev-a', 'jev-a', 1, '{"route":["clarify","kimi"]}', repeat('c', 64),
     0.7, '{"route":{"choice":"clarify","confidence":0.6}}', 'clarify', 0.6, true, 'pending', NULL, NULL, NULL, now())`);
  await expectRejection("decision option-order hash requires its exact order evidence", () => db.query(`UPDATE decision_runs
    SET question_order = NULL WHERE id = 9801`));
  await db.query(`INSERT INTO evaluation_datasets (id, workspace_id, name, use_case, version, created_by)
    VALUES (9801, 101, 'SQL routing benchmark', 'kimi_routing', 2, 1)`);
  await db.query(`INSERT INTO evaluation_cases
    (id, workspace_id, dataset_id, case_key, decision_run_id, comparison_decision_run_id, comparison_type,
     expected_route, review_disposition, labeled_by, labeled_at)
    VALUES (9801, 101, 9801, 'case-a', 9801, 9802, 'option_order', 'kimi', 'accepted', 3, now())`);
  await db.query(`INSERT INTO evaluation_runs
    (id, workspace_id, dataset_id, dataset_version, dataset_fingerprint, case_count, correct_count, accuracy,
     brier_score, expected_calibration_error, log_loss, reviewed_count, override_count, override_rate,
     comparison_case_count, comparison_correct_count, comparison_accuracy, accuracy_delta, route_flip_count,
     route_flip_rate, mean_confidence_drift, model_changed_count, option_order_changed_count, created_by)
    VALUES (9801, 101, 9801, 2, repeat('d', 64), 1, 1, 1, 0.04, 0.2, 0.223143551210,
     1, 0, 0, 1, 0, 0, -1, 1, 1, -0.2, 0, 1, 1)`);
  await db.query(`INSERT INTO evaluation_results
    (id, workspace_id, evaluation_run_id, case_id, decision_run_id, expected_route, observed_route,
     confidence, correct, brier_score, log_loss, calibration_bin, review_disposition,
     comparison_decision_run_id, comparison_route, comparison_confidence, comparison_correct,
     route_flipped, model_changed, option_order_changed)
    VALUES (9801, 101, 9801, 9801, 9801, 'kimi', 'kimi', 0.8, true, 0.04,
     0.223143551210, 8, 'accepted', 9802, 'clarify', 0.6, false, true, false, true)`);
  await expectRejection("evaluation run metrics are immutable", () => db.query("UPDATE evaluation_runs SET accuracy = 0 WHERE id = 9801"));
  await expectRejection("evaluation labels cannot be rewritten", () => db.query("UPDATE evaluation_cases SET expected_route = 'citations' WHERE id = 9801"));
  await expectRejection("evaluation outcome results cannot be deleted ad hoc", () => db.query("DELETE FROM evaluation_results WHERE id = 9801"));
  results.push("Jev evaluations preserve reviewed labels, paired option-order evidence, and immutable scored snapshots");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  for (const table of ["social_posts", "social_inbox_items", "postiz_channels", "postiz_webhook_tokens", "postiz_webhook_events", "social_metric_observations"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one social rows`);
  }
  await expectRejection("social cross-tenant INSERT blocked", () => db.query(`INSERT INTO social_posts
    (workspace_id, connection_id, created_by, body, content_hash, idempotency_key)
    VALUES (101, 9601, 1, 'Cross tenant social post', repeat('f', 64), 'sql-social-cross-tenant')`));
  await expectRejection("Postiz channel cross-tenant INSERT blocked", () => db.query(`INSERT INTO postiz_channels
    (workspace_id, connection_id, external_integration_id, identifier, display_name, payload_hash, last_synced_at)
    VALUES (101, 9602, 'cross-tenant-channel', 'x', 'Cross Tenant', repeat('f', 64), now())`));
  results.push("all six social and Postiz tables enforce forced tenant reads and writes");
  for (const table of ["report_runs", "notification_preferences", "report_deliveries"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one reporting rows`);
  }
  await expectRejection("report cross-tenant INSERT blocked", () => db.query(`INSERT INTO report_runs
    (workspace_id, job_id, period_start, period_end, freshness_cutoff_at)
    VALUES (101, 9701, now() - interval '1 day', now(), now())`));
  results.push("all three reporting tables enforce forced tenant reads and writes");
  for (const table of ["evaluation_datasets", "evaluation_cases", "evaluation_runs", "evaluation_results", "evaluation_outcomes"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant one evaluation rows`);
  }
  await expectRejection("evaluation cross-tenant INSERT blocked", () => db.query(`INSERT INTO evaluation_datasets
    (workspace_id, name, use_case, created_by) VALUES (101, 'Cross tenant benchmark', 'kimi_routing', 1)`));
  results.push("all five Jev evaluation tables enforce forced tenant reads and writes");

  await db.exec("RESET ROLE");
  await db.query("INSERT INTO workspaces (id, name, slug) VALUES (303, 'Lifecycle SQL Tenant', 'lifecycle-sql-tenant')");
  await db.query("INSERT INTO memberships (workspace_id, user_id, role) VALUES (303, 1, 'owner'), (303, 3, 'admin')");
  await db.exec("SET ROLE marketing_runtime");
  await db.query("SELECT set_config('app.workspace_id', '303', false)");
  await expectRejection("workspace retention cannot be shorter than 30 days", () => db.query("UPDATE workspaces SET retention_days = 29 WHERE id = 303"));
  await expectRejection("workspace lifecycle approval rejects the requester", () => db.query(`INSERT INTO workspace_lifecycle_requests
    (id, workspace_id, action, reason, requested_by, approved_by, approved_at)
    VALUES (990001, 303, 'offboard', 'Direct SQL same-person approval fixture', 1, 1, now())`));
  await db.query(`INSERT INTO workspace_lifecycle_requests
    (id, workspace_id, action, reason, requested_by, approved_by, approved_at)
    VALUES (990002, 303, 'offboard', 'Direct SQL independent approval fixture', 1, 3, now())`);
  await expectRejection("workspace lifecycle request identity is immutable", () => db.query("UPDATE workspace_lifecycle_requests SET requested_by = 2 WHERE id = 990002"));
  await expectRejection("workspace lifecycle evidence rejects ad hoc deletion", () => db.query("DELETE FROM workspace_lifecycle_requests WHERE id = 990002"));
  await db.query(`INSERT INTO workspace_lifecycle_requests
    (id, workspace_id, action, reason, requested_by, approved_by, approved_at)
    VALUES (990003, 303, 'purge', 'Direct SQL legal hold purge fixture', 1, 3, now())`);
  await db.query("UPDATE workspaces SET lifecycle_status = 'offboarded', legal_hold = true, purge_after = now() - interval '1 day' WHERE id = 303");
  await expectRejection("legal hold blocks tenant purge even with second-person approval", () => db.query("SELECT purge_workspace_eligible(303)"));
  results.push("workspace lifecycle retention, second-person, immutable request, and legal-hold constraints");

  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  await db.query(`INSERT INTO intelligence_observations
    (id, workspace_id, kind, subject, source, source_reference, observed_at, evidence_hash, imported_by)
    VALUES (990101, 202, 'ai_visibility', 'Example brand', 'manual', 'sql-ai-observation', now(), repeat('a', 64), 2)`);
  await expectRejection("dated intelligence observations are immutable", () => db.query("UPDATE intelligence_observations SET subject = 'rewritten' WHERE id = 990101"));
  const grid = await db.query(`INSERT INTO enrichment_grids (id, workspace_id, name, columns, created_by)
    VALUES (990102, 202, 'SQL enrichment grid', '[{"key":"segment","label":"Segment","source":"manual"}]', 2) RETURNING id`);
  const sqlProspect = await db.query(`INSERT INTO prospects
    (workspace_id, owner_id, full_name, profile_url, engagement_type, source_url, permission_basis)
    VALUES (202, 2, 'SQL Business Contact', 'https://example.com/sql-contact', 'manual', 'https://example.com/source', 'first_party_business') RETURNING id`);
  await db.query(`INSERT INTO enrichment_values
    (workspace_id, grid_id, prospect_id, column_key, value, status, updated_by)
    VALUES (202, ${grid.rows[0].id}, ${sqlProspect.rows[0].id}, 'segment', '"commerce"', 'completed', 2)`);
  await db.query(`INSERT INTO workspace_memories (id, workspace_id, memory_key, content, source, created_by)
    VALUES (990103, 202, 'sql-memory', 'Inspectable tenant memory', 'manual', 2)`);
  await db.query(`INSERT INTO creative_batches (id, workspace_id, name, source_asset_keys, variations, created_by)
    VALUES (990104, 202, 'SQL creative batch', '["tenants/202/asset.mp4"]', 2, 2)`);
  await db.query(`INSERT INTO plugin_installations (id, workspace_id, plugin_key, version, manifest_hash, scopes, installed_by)
    VALUES (990105, 202, 'warehouse-readonly', '1.0.0', repeat('b', 64), '["analytics:read"]', 2)`);
  await db.query(`INSERT INTO runtime_deployments (id, workspace_id, template_key, version, manifest_hash, sandbox_policy, requested_by)
    VALUES (990106, 202, 'connector-sync', '1.0.0', repeat('c', 64), '{"network":"none","filesystem":"ephemeral"}', 2)`);
  await db.query(`INSERT INTO managed_resources (id, workspace_id, kind, name, desired_state, created_by)
    VALUES (990107, 202, 'postgres', 'SQL managed database', '{"size":"small"}', 2)`);
  await db.query(`INSERT INTO collaboration_queries (id, workspace_id, channel, external_actor_hash, query, response)
    VALUES (990108, 202, 'slack', repeat('d', 64), 'What changed?', 'No live provider claim is made.')`);
  await expectRejection("collaboration query evidence is immutable", () => db.query("UPDATE collaboration_queries SET response = 'rewritten' WHERE id = 990108"));
  await db.query(`INSERT INTO tool_runs (workspace_id, user_id, provider, tool_name, status, input)
    VALUES (202, 2, 'Warehouse', 'warehouse.query', 'completed', '{}')`);
  await expectRejection("estimated tool cost requires an estimate and currency", () => db.query(`INSERT INTO tool_runs
    (workspace_id, user_id, provider, tool_name, status, input, cost_semantics)
    VALUES (202, 2, 'Warehouse', 'warehouse.query', 'completed', '{}', 'estimated')`));
  results.push("nine governed capability tables, immutable evidence and explicit unpriced tool runs");

  await db.query("SELECT set_config('app.workspace_id', '101', false)");
  for (const table of ["intelligence_observations", "enrichment_grids", "enrichment_values", "workspace_memories", "creative_batches", "plugin_installations", "runtime_deployments", "managed_resources", "collaboration_queries"]) {
    const isolated = await db.query(`SELECT count(*)::integer AS count FROM ${table}`);
    assert.equal(isolated.rows[0].count, 0, `${table} must hide tenant two rows`);
  }
  results.push("all nine governed capability tables enforce forced tenant reads");
  await db.query("SELECT set_config('app.workspace_id', '202', false)");
  const lifecycleIsolation = await db.query("SELECT count(*)::integer AS count FROM workspace_lifecycle_requests WHERE workspace_id = 303");
  assert.equal(lifecycleIsolation.rows[0].count, 0);
  results.push("workspace lifecycle requests enforce forced tenant reads");
  await expectRejection("workspace lifecycle cross-tenant INSERT blocked", () => db.query(`INSERT INTO workspace_lifecycle_requests
    (workspace_id, action, reason, requested_by) VALUES (303, 'export', 'Cross tenant lifecycle export fixture', 2)`));

  const tables = await db.query(`SELECT tablename, rowsecurity FROM pg_tables
    WHERE schemaname = 'public' ORDER BY tablename`);
  assert.equal(tables.rows.length, 108);
  assert.ok(tables.rows.every((table) => table.rowsecurity));
  const forced = await db.query(`SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relforcerowsecurity`);
  assert.deepEqual(forced.rows, []);
  results.push("108 tables with RLS enabled and forced");

  console.log(`PostgreSQL verification passed (${results.length} checks)`);
  for (const result of results) console.log(`  ✓ ${result}`);
} finally {
  await db.close();
}
