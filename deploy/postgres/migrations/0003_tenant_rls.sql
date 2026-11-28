BEGIN;

DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'memberships', 'connections', 'campaigns', 'performance_daily',
    'revenue_events', 'cost_events', 'geo_metrics', 'creatives', 'swipe_items',
    'agent_runs', 'approvals', 'audit_logs', 'tool_runs', 'dashboards',
    'scheduled_jobs', 'api_tokens', 'sync_runs', 'ledger_transfers', 'stored_files'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id())',
      table_name
    );
  END LOOP;
END
$$;

ALTER TABLE unallocated_cost_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE unallocated_cost_events FORCE ROW LEVEL SECURITY;
CREATE POLICY cost_allocator_only ON unallocated_cost_events
  USING (current_setting('app.cost_allocator', true) = 'on')
  WITH CHECK (current_setting('app.cost_allocator', true) = 'on');

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;

COMMIT;
