BEGIN;

ALTER TABLE workspaces
  ADD COLUMN lifecycle_status VARCHAR(30) NOT NULL DEFAULT 'active' CHECK (lifecycle_status IN ('active','closure_pending','offboarded','retention_hold','purged')),
  ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 365 CHECK (retention_days BETWEEN 30 AND 3650),
  ADD COLUMN legal_hold BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN offboarded_at TIMESTAMPTZ,
  ADD COLUMN purge_after TIMESTAMPTZ;

CREATE TABLE workspace_lifecycle_requests (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  action VARCHAR(20) NOT NULL CHECK (action IN ('export','offboard','purge')),
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','blocked','failed','cancelled')),
  reason TEXT NOT NULL,
  retention_days INTEGER CHECK (retention_days BETWEEN 30 AND 3650),
  object_key VARCHAR(512),
  sha256 CHAR(64),
  size_bytes BIGINT CHECK (size_bytes IS NULL OR size_bytes >= 0),
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  approved_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT,
  CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  CHECK (approved_by IS NULL OR requested_by IS NULL OR approved_by <> requested_by),
  CHECK ((action = 'export' AND approved_by IS NULL AND approved_at IS NULL) OR action IN ('offboard','purge')),
  CHECK (jsonb_typeof(result) = 'object')
);
CREATE INDEX workspace_lifecycle_workspace_created ON workspace_lifecycle_requests(workspace_id, created_at DESC, id DESC);
ALTER TABLE workspace_lifecycle_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_lifecycle_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON workspace_lifecycle_requests USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON workspace_lifecycle_requests FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_workspace_lifecycle_request() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Workspace lifecycle evidence is retained';
  END IF;
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.action <> OLD.action
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Workspace lifecycle request identity is immutable';
  END IF;
  IF NEW.approved_by IS NOT NULL AND NEW.approved_by = NEW.requested_by THEN
    RAISE EXCEPTION 'Workspace lifecycle approval requires a second person';
  END IF;
  IF OLD.status IN ('completed','cancelled') THEN
    RAISE EXCEPTION 'Completed lifecycle evidence is immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_workspace_lifecycle_request_update BEFORE UPDATE ON workspace_lifecycle_requests FOR EACH ROW EXECUTE FUNCTION protect_workspace_lifecycle_request();
CREATE TRIGGER protect_workspace_lifecycle_request_delete BEFORE DELETE ON workspace_lifecycle_requests FOR EACH ROW EXECUTE FUNCTION protect_workspace_lifecycle_request();

CREATE OR REPLACE FUNCTION purge_workspace_eligible(target_workspace_id BIGINT) RETURNS jsonb AS $$
DECLARE
  table_name TEXT;
  deleted_rows BIGINT := 0;
  pass_rows BIGINT;
  pass_count INTEGER;
  blocked_tables TEXT[] := ARRAY[]::TEXT[];
  retained_tables TEXT[] := ARRAY[]::TEXT[];
  preserved CONSTANT TEXT[] := ARRAY[
    'commercial_agreements','campaigns','market_profiles','offline_sales','payment_settlements',
    'revenue_enquiries','revenue_assessments','revenue_adjustments','revenue_statements','revenue_statement_lines',
    'statement_payment_links','statement_deliveries','statement_collections',
    'scheduled_jobs','automation_runs','notifications','memberships','report_runs','report_deliveries',
    'decision_policies','decision_runs','evaluation_datasets','evaluation_cases',
    'evaluation_runs','evaluation_results','evaluation_outcomes','offline_sync_receipts'
  ];
  excluded CONSTANT TEXT[] := ARRAY[
    'audit_logs','workspace_lifecycle_requests',
    'commercial_agreements','campaigns','market_profiles','offline_sales','payment_settlements',
    'revenue_enquiries','revenue_assessments','revenue_adjustments','revenue_statements','revenue_statement_lines',
    'statement_payment_links','statement_deliveries','statement_collections',
    'scheduled_jobs','automation_runs','notifications','memberships','report_runs','report_deliveries',
    'decision_policies','decision_runs','evaluation_datasets','evaluation_cases',
    'evaluation_runs','evaluation_results','evaluation_outcomes','offline_sync_receipts'
  ];
  workspace_row workspaces%ROWTYPE;
  approved_purge BOOLEAN;
  row_count BIGINT;
BEGIN
  IF target_workspace_id IS NULL OR target_workspace_id <> current_workspace_id() THEN
    RAISE EXCEPTION 'Purge tenant must match the transaction workspace';
  END IF;
  SELECT * INTO workspace_row FROM workspaces WHERE id = target_workspace_id FOR UPDATE;
  IF NOT FOUND OR workspace_row.lifecycle_status NOT IN ('offboarded','retention_hold') THEN
    RAISE EXCEPTION 'Workspace must be offboarded before eligible-record purge';
  END IF;
  IF workspace_row.legal_hold OR workspace_row.purge_after IS NULL OR workspace_row.purge_after > now() THEN
    RAISE EXCEPTION 'Workspace retention date or legal hold blocks purge';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM workspace_lifecycle_requests
    WHERE workspace_id = target_workspace_id AND action = 'purge' AND status = 'pending'
      AND approved_by IS NOT NULL AND approved_by <> requested_by
  ) INTO approved_purge;
  IF NOT approved_purge THEN
    RAISE EXCEPTION 'A second-person-approved purge request is required';
  END IF;

  FOR pass_count IN 1..8 LOOP
    pass_rows := 0;
    FOR table_name IN
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relname = ANY(excluded)
      ORDER BY c.relname
    LOOP
      BEGIN
        EXECUTE format('DELETE FROM %I WHERE workspace_id = $1', table_name) USING target_workspace_id;
        GET DIAGNOSTICS row_count = ROW_COUNT;
        pass_rows := pass_rows + row_count;
        deleted_rows := deleted_rows + row_count;
      EXCEPTION WHEN foreign_key_violation OR restrict_violation OR raise_exception THEN
        IF NOT table_name = ANY(blocked_tables) THEN blocked_tables := array_append(blocked_tables, table_name); END IF;
      END;
    END LOOP;
    EXIT WHEN pass_rows = 0;
  END LOOP;

  blocked_tables := ARRAY[]::TEXT[];
  FOR table_name IN
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relname = ANY(excluded)
    ORDER BY c.relname
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE workspace_id = $1', table_name) INTO row_count USING target_workspace_id;
    IF row_count > 0 THEN blocked_tables := array_append(blocked_tables, table_name); END IF;
  END LOOP;

  FOREACH table_name IN ARRAY preserved LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM %I WHERE workspace_id = $1', table_name) INTO row_count USING target_workspace_id;
      IF row_count > 0 THEN retained_tables := array_append(retained_tables, table_name); END IF;
    END IF;
  END LOOP;

  UPDATE workspaces SET lifecycle_status = CASE WHEN cardinality(retained_tables) = 0 THEN 'purged' ELSE 'retention_hold' END,
    updated_at = now() WHERE id = target_workspace_id;
  RETURN jsonb_build_object(
    'eligibleDeletionComplete', cardinality(blocked_tables) = 0,
    'deletedRows', deleted_rows,
    'blockedTables', to_jsonb(blocked_tables),
    'retainedEvidenceTables', to_jsonb(retained_tables),
    'auditRetained', true,
    'workspaceTombstoneRetained', true
  );
END;
$$ LANGUAGE plpgsql;
REVOKE ALL ON FUNCTION purge_workspace_eligible(BIGINT) FROM PUBLIC;

COMMIT;
