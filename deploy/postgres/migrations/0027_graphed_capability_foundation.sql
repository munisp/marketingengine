BEGIN;

ALTER TABLE scheduled_jobs DROP CONSTRAINT scheduled_jobs_kind_check;
ALTER TABLE scheduled_jobs ADD CONSTRAINT scheduled_jobs_kind_check
  CHECK (kind IN ('performance_snapshot','warehouse_sync','creative_review','seo_audit','performance_report','intelligence_observation'));
ALTER TABLE automation_runs DROP CONSTRAINT automation_runs_kind_check;
ALTER TABLE automation_runs ADD CONSTRAINT automation_runs_kind_check
  CHECK (kind IN ('performance_snapshot','warehouse_sync','creative_review','seo_audit','performance_report','intelligence_observation'));

ALTER TABLE tool_runs
  ADD COLUMN cost_semantics VARCHAR(30) NOT NULL DEFAULT 'unpriced' CHECK (cost_semantics IN ('unpriced','estimated','provider_reported','platform_charge','mixed')),
  ADD COLUMN estimated_cost NUMERIC(20,8) CHECK (estimated_cost IS NULL OR estimated_cost >= 0),
  ADD COLUMN provider_reported_cost NUMERIC(20,8) CHECK (provider_reported_cost IS NULL OR provider_reported_cost >= 0),
  ADD COLUMN platform_charge NUMERIC(20,8) CHECK (platform_charge IS NULL OR platform_charge >= 0),
  ADD COLUMN cost_currency CHAR(3),
  ADD COLUMN pricing_evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(pricing_evidence) = 'object'),
  ADD COLUMN evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  ADD COLUMN request_hash CHAR(64),
  ADD COLUMN idempotency_key VARCHAR(255);
UPDATE tool_runs SET cost = NULL WHERE cost = 0;
ALTER TABLE tool_runs ALTER COLUMN cost DROP DEFAULT;
ALTER TABLE tool_runs ALTER COLUMN cost DROP NOT NULL;
CREATE UNIQUE INDEX tool_run_workspace_idempotency ON tool_runs(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE tool_runs ADD CONSTRAINT tool_run_cost_provenance CHECK (
  (cost_semantics = 'unpriced' AND estimated_cost IS NULL AND provider_reported_cost IS NULL AND platform_charge IS NULL AND cost IS NULL)
  OR (cost_semantics = 'estimated' AND estimated_cost IS NOT NULL AND provider_reported_cost IS NULL AND platform_charge IS NULL)
  OR (cost_semantics = 'provider_reported' AND provider_reported_cost IS NOT NULL)
  OR (cost_semantics = 'platform_charge' AND platform_charge IS NOT NULL)
  OR cost_semantics = 'mixed'
);
ALTER TABLE tool_runs ADD CONSTRAINT tool_run_cost_currency CHECK (
  (cost_currency IS NULL AND estimated_cost IS NULL AND provider_reported_cost IS NULL AND platform_charge IS NULL AND cost IS NULL)
  OR (cost_currency IS NOT NULL AND cost_currency = upper(cost_currency))
);

CREATE TABLE intelligence_observations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  kind VARCHAR(30) NOT NULL CHECK (kind IN ('competitor_ad','ai_visibility','competitive_seo')),
  subject VARCHAR(500) NOT NULL,
  source VARCHAR(80) NOT NULL,
  source_reference VARCHAR(500) NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  query TEXT,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metrics) = 'object'),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  evidence_hash CHAR(64) NOT NULL CHECK (evidence_hash ~ '^[0-9a-f]{64}$'),
  external_call_made BOOLEAN NOT NULL DEFAULT false,
  imported_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, kind, source, source_reference)
);
CREATE INDEX intelligence_observation_workspace_kind_observed ON intelligence_observations(workspace_id, kind, observed_at DESC, id DESC);
CREATE INDEX intelligence_observation_workspace_subject ON intelligence_observations(workspace_id, subject, observed_at DESC);

CREATE TABLE enrichment_grids (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  name VARCHAR(180) NOT NULL,
  columns JSONB NOT NULL CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) BETWEEN 1 AND 30),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, name)
);

CREATE TABLE enrichment_values (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  grid_id BIGINT NOT NULL,
  prospect_id BIGINT NOT NULL,
  column_key VARCHAR(80) NOT NULL,
  value JSONB,
  status VARCHAR(20) NOT NULL DEFAULT 'empty' CHECK (status IN ('empty','queued','completed','blocked','failed','suppressed')),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, grid_id, prospect_id, column_key),
  FOREIGN KEY (workspace_id, grid_id) REFERENCES enrichment_grids(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, prospect_id) REFERENCES prospects(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX enrichment_value_workspace_grid ON enrichment_values(workspace_id, grid_id, prospect_id, column_key);

CREATE TABLE workspace_memories (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  memory_key VARCHAR(120) NOT NULL,
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
  source VARCHAR(40) NOT NULL CHECK (source IN ('manual','slack','mcp','observation','workflow')),
  source_reference VARCHAR(500),
  visibility VARCHAR(20) NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('workspace','private')),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, memory_key)
);
CREATE INDEX workspace_memory_workspace_updated ON workspace_memories(workspace_id, updated_at DESC, id DESC);

CREATE TABLE creative_batches (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  name VARCHAR(180) NOT NULL,
  source_asset_keys JSONB NOT NULL CHECK (jsonb_typeof(source_asset_keys) = 'array' AND jsonb_array_length(source_asset_keys) BETWEEN 1 AND 25),
  variations INTEGER NOT NULL CHECK (variations BETWEEN 1 AND 20),
  status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','blocked','completed')),
  transcript TEXT,
  qa_result JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(qa_result) = 'object'),
  external_call_made BOOLEAN NOT NULL DEFAULT false,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX creative_batch_workspace_created ON creative_batches(workspace_id, created_at DESC, id DESC);

CREATE TABLE plugin_installations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  plugin_key VARCHAR(80) NOT NULL,
  version VARCHAR(30) NOT NULL,
  manifest_hash CHAR(64) NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  scopes JSONB NOT NULL CHECK (jsonb_typeof(scopes) = 'array'),
  status VARCHAR(20) NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled','disabled')),
  installed_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  installed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, plugin_key)
);

ALTER TABLE plugin_installations ADD COLUMN external_account_id VARCHAR(255);
CREATE UNIQUE INDEX plugin_installation_external_account ON plugin_installations(external_account_id) WHERE external_account_id IS NOT NULL;

CREATE TABLE runtime_deployments (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  template_key VARCHAR(80) NOT NULL,
  version VARCHAR(30) NOT NULL,
  manifest_hash CHAR(64) NOT NULL CHECK (manifest_hash ~ '^[0-9a-f]{64}$'),
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(configuration) = 'object'),
  status VARCHAR(30) NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','blocked','ready','failed','stopped')),
  sandbox_policy JSONB NOT NULL CHECK (jsonb_typeof(sandbox_policy) = 'object'),
  external_call_made BOOLEAN NOT NULL DEFAULT false,
  requested_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX runtime_deployment_workspace_created ON runtime_deployments(workspace_id, created_at DESC, id DESC);

CREATE TABLE managed_resources (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  kind VARCHAR(30) NOT NULL CHECK (kind IN ('postgres','object_storage','runtime','warehouse')),
  name VARCHAR(120) NOT NULL,
  desired_state JSONB NOT NULL CHECK (jsonb_typeof(desired_state) = 'object'),
  observed_state JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(observed_state) = 'object'),
  status VARCHAR(30) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','provisioning','ready','action_required','failed','decommissioned')),
  external_reference VARCHAR(255),
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, kind, name)
);

CREATE TABLE collaboration_queries (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  channel VARCHAR(20) NOT NULL CHECK (channel IN ('slack','mcp','cli')),
  external_actor_hash CHAR(64) NOT NULL CHECK (external_actor_hash ~ '^[0-9a-f]{64}$'),
  query TEXT NOT NULL CHECK (length(query) BETWEEN 1 AND 4000),
  response TEXT NOT NULL CHECK (length(response) BETWEEN 1 AND 20000),
  evidence JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX collaboration_query_workspace_created ON collaboration_queries(workspace_id, created_at DESC, id DESC);

DO $$
DECLARE table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'intelligence_observations','enrichment_grids','enrichment_values','workspace_memories',
    'creative_batches','plugin_installations','runtime_deployments','managed_resources','collaboration_queries'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id())', table_name);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', table_name);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION find_slack_binding(p_team_id VARCHAR)
RETURNS plugin_installations
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM plugin_installations
  WHERE plugin_key = 'slack-readonly' AND external_account_id = p_team_id AND status = 'enabled'
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION find_slack_binding(VARCHAR) FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_intelligence_observation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Dated intelligence evidence is immutable; record a new observation instead';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_intelligence_observation_update BEFORE UPDATE ON intelligence_observations FOR EACH ROW EXECUTE FUNCTION protect_intelligence_observation();
CREATE TRIGGER protect_intelligence_observation_delete BEFORE DELETE ON intelligence_observations FOR EACH ROW EXECUTE FUNCTION protect_intelligence_observation();

CREATE OR REPLACE FUNCTION protect_collaboration_query() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Collaboration query evidence is immutable';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_collaboration_query_update BEFORE UPDATE ON collaboration_queries FOR EACH ROW EXECUTE FUNCTION protect_collaboration_query();
CREATE TRIGGER protect_collaboration_query_delete BEFORE DELETE ON collaboration_queries FOR EACH ROW EXECUTE FUNCTION protect_collaboration_query();

COMMIT;
