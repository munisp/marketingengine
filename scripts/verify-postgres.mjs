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
  results.push("revenue agreements, evidence, money, immutable statements, feedback and experiment constraints");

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
  const revenueTables = ["commercial_agreements", "revenue_readiness", "revenue_enquiries", "revenue_assessments", "revenue_adjustments", "revenue_statements", "revenue_statement_lines", "conversion_feedback", "revenue_experiments"];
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
  results.push("all nine revenue-assurance tables enforce tenant reads and writes");

  const tables = await db.query(`SELECT tablename, rowsecurity FROM pg_tables
    WHERE schemaname = 'public' ORDER BY tablename`);
  assert.equal(tables.rows.length, 52);
  assert.ok(tables.rows.every((table) => table.rowsecurity));
  const forced = await db.query(`SELECT relname FROM pg_class
    WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relforcerowsecurity`);
  assert.deepEqual(forced.rows, []);
  results.push("52 tables with RLS enabled and forced");

  console.log(`PostgreSQL verification passed (${results.length} checks)`);
  for (const result of results) console.log(`  ✓ ${result}`);
} finally {
  await db.close();
}
