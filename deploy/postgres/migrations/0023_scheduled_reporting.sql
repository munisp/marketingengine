-- Scheduled, object-backed performance reports and explicit notification evidence.
BEGIN;
ALTER TABLE scheduled_jobs DROP CONSTRAINT scheduled_jobs_kind_check;
ALTER TABLE scheduled_jobs ADD CONSTRAINT scheduled_jobs_kind_check
  CHECK (kind IN ('performance_snapshot','warehouse_sync','creative_review','seo_audit','performance_report'));
ALTER TABLE automation_runs DROP CONSTRAINT automation_runs_kind_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_kind_check
  CHECK (kind IN ('performance_snapshot','warehouse_sync','creative_review','seo_audit','performance_report'));

CREATE TABLE report_runs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  job_id BIGINT NOT NULL,
  automation_run_id BIGINT,
  report_type VARCHAR(40) NOT NULL DEFAULT 'performance_revenue'
    CHECK (report_type IN ('performance_revenue')),
  status VARCHAR(20) NOT NULL DEFAULT 'generating'
    CHECK (status IN ('generating','ready','failed')),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  freshness_status VARCHAR(30) NOT NULL DEFAULT 'no_source_data'
    CHECK (freshness_status IN ('no_source_data','current','stale')),
  freshness_cutoff_at TIMESTAMPTZ NOT NULL,
  source_summary JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(source_summary) = 'object'),
  object_key VARCHAR(512),
  file_name VARCHAR(240),
  sha256 VARCHAR(64),
  size_bytes BIGINT,
  content_type VARCHAR(80),
  storage_call_made BOOLEAN NOT NULL DEFAULT false,
  storage_verified BOOLEAN NOT NULL DEFAULT false,
  generated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  error_code VARCHAR(80),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, job_id, id),
  UNIQUE (workspace_id, automation_run_id),
  FOREIGN KEY (workspace_id, job_id) REFERENCES scheduled_jobs(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, automation_run_id) REFERENCES automation_runs(workspace_id, id) ON DELETE CASCADE,
  CHECK (period_end > period_start),
  CHECK (size_bytes IS NULL OR size_bytes > 0),
  CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  CHECK (
    (status = 'generating' AND completed_at IS NULL AND object_key IS NULL AND NOT storage_verified)
    OR
    (status = 'ready' AND completed_at IS NOT NULL AND object_key IS NOT NULL
      AND file_name IS NOT NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL
      AND content_type = 'text/markdown' AND storage_call_made AND storage_verified
      AND error_code IS NULL AND error_message IS NULL)
    OR
    (status = 'failed' AND completed_at IS NOT NULL AND error_code IS NOT NULL
      AND error_message IS NOT NULL AND NOT storage_verified)
  )
);
CREATE INDEX report_run_workspace_created ON report_runs(workspace_id, created_at DESC);
CREATE INDEX report_run_workspace_freshness ON report_runs(workspace_id, freshness_status, created_at DESC);
ALTER TABLE report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_runs USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON report_runs FROM PUBLIC;

CREATE TABLE notification_preferences (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  report_ready_in_app BOOLEAN NOT NULL DEFAULT true,
  report_ready_email BOOLEAN NOT NULL DEFAULT false,
  freshness_in_app BOOLEAN NOT NULL DEFAULT true,
  delivery_failure_in_app BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
);
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_preferences USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON notification_preferences FROM PUBLIC;

CREATE TABLE report_deliveries (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  report_run_id BIGINT NOT NULL,
  recipient_user_id BIGINT NOT NULL,
  channel VARCHAR(20) NOT NULL CHECK (channel IN ('in_app','email')),
  provider VARCHAR(20) NOT NULL CHECK (provider IN ('local','resend')),
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','recorded','blocked','accepted','failed')),
  notification_id BIGINT,
  external_call_made BOOLEAN NOT NULL DEFAULT false,
  external_id VARCHAR(255),
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (workspace_id, report_run_id, recipient_user_id, channel),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, report_run_id) REFERENCES report_runs(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, recipient_user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, notification_id) REFERENCES notifications(workspace_id, id) ON DELETE CASCADE,
  CHECK (completed_at IS NULL OR completed_at >= created_at),
  CHECK (provider = CASE WHEN channel = 'in_app' THEN 'local' ELSE 'resend' END),
  CHECK (channel <> 'in_app' OR (NOT external_call_made AND external_id IS NULL)),
  CHECK (status <> 'blocked' OR (NOT external_call_made AND completed_at IS NOT NULL)),
  CHECK (status <> 'recorded' OR (channel = 'in_app' AND notification_id IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (status <> 'accepted' OR (channel = 'email' AND external_call_made AND external_id IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (status <> 'pending' OR completed_at IS NULL),
  CHECK (status NOT IN ('recorded','blocked','accepted','failed') OR completed_at IS NOT NULL)
);
CREATE INDEX report_delivery_workspace_created ON report_deliveries(workspace_id, created_at DESC);
ALTER TABLE report_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_deliveries USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON report_deliveries FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_report_run_output() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('ready','failed') THEN
    RAISE EXCEPTION 'Completed report outputs are immutable';
  END IF;
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.job_id <> OLD.job_id
    OR NEW.automation_run_id IS DISTINCT FROM OLD.automation_run_id
    OR NEW.report_type <> OLD.report_type OR NEW.period_start <> OLD.period_start
    OR NEW.period_end <> OLD.period_end OR NEW.freshness_cutoff_at <> OLD.freshness_cutoff_at
    OR NEW.source_summary <> OLD.source_summary OR NEW.generated_by IS DISTINCT FROM OLD.generated_by
    OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Report generation evidence is immutable';
  END IF;
  IF NEW.status = 'generating' THEN
    RAISE EXCEPTION 'A started report cannot return to generating';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_report_run_output BEFORE UPDATE ON report_runs
FOR EACH ROW EXECUTE FUNCTION protect_report_run_output();

CREATE OR REPLACE FUNCTION protect_report_delivery() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('recorded','blocked','accepted','failed') THEN
    RAISE EXCEPTION 'Completed report delivery evidence is immutable';
  END IF;
  IF NEW.workspace_id <> OLD.workspace_id OR NEW.report_run_id <> OLD.report_run_id
    OR NEW.recipient_user_id <> OLD.recipient_user_id OR NEW.channel <> OLD.channel
    OR NEW.provider <> OLD.provider OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Report delivery identity is immutable';
  END IF;
  IF NEW.status = 'pending' THEN
    RAISE EXCEPTION 'A started delivery cannot return to pending';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_report_delivery BEFORE UPDATE ON report_deliveries
FOR EACH ROW EXECUTE FUNCTION protect_report_delivery();

CREATE OR REPLACE FUNCTION prevent_report_output_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Report evidence is retained; delete the underlying object through an audited retention workflow';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER prevent_report_output_delete BEFORE DELETE ON report_runs
FOR EACH ROW EXECUTE FUNCTION prevent_report_output_delete();
CREATE TRIGGER prevent_report_delivery_delete BEFORE DELETE ON report_deliveries
FOR EACH ROW EXECUTE FUNCTION prevent_report_output_delete();

COMMIT;
