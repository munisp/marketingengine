BEGIN;

ALTER TABLE social_posts DROP CONSTRAINT social_posts_status_check;
ALTER TABLE social_posts
  ADD COLUMN postiz_channel_id BIGINT,
  ADD COLUMN provider_settings JSONB CHECK (provider_settings IS NULL OR jsonb_typeof(provider_settings) = 'object'),
  ADD COLUMN publication_url VARCHAR(2048),
  ADD COLUMN last_reconciled_at TIMESTAMPTZ,
  ADD CONSTRAINT social_posts_status_check CHECK (status IN (
    'waiting_review','approved','publishing','accepted','verified','scheduled','published','blocked','failed','cancelled'
  )),
  ADD CONSTRAINT social_post_scheduled_evidence CHECK (
    status <> 'scheduled' OR (
      external_call_made AND attempt_count = 1 AND external_post_id IS NOT NULL
      AND published_at IS NULL AND verified_at IS NULL AND postiz_channel_id IS NOT NULL
    )
  ),
  ADD CONSTRAINT social_post_published_evidence CHECK (
    status <> 'published' OR (
      external_call_made AND attempt_count = 1 AND external_post_id IS NOT NULL
      AND published_at IS NOT NULL AND verified_at IS NOT NULL AND last_reconciled_at IS NOT NULL
      AND postiz_channel_id IS NOT NULL
    )
  ),
  ADD CONSTRAINT social_post_publication_url_https CHECK (
    publication_url IS NULL OR publication_url ~ '^https://[^[:space:]]+$'
  );

CREATE TABLE postiz_channels (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id BIGINT NOT NULL,
  external_integration_id VARCHAR(255) NOT NULL,
  identifier VARCHAR(80) NOT NULL,
  display_name VARCHAR(240) NOT NULL,
  profile VARCHAR(240),
  disabled BOOLEAN NOT NULL DEFAULT false,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  rules JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(rules) = 'object'),
  max_length INTEGER CHECK (max_length IS NULL OR max_length BETWEEN 1 AND 100000),
  payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  last_synced_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES connections(workspace_id, id) ON DELETE CASCADE,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, connection_id, external_integration_id)
);
CREATE INDEX postiz_channel_workspace_active ON postiz_channels(workspace_id, connection_id, disabled, identifier);

ALTER TABLE social_posts
  ADD CONSTRAINT social_post_postiz_channel_tenant FOREIGN KEY (workspace_id, postiz_channel_id)
    REFERENCES postiz_channels(workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT social_post_postiz_channel_shape CHECK (
    (postiz_channel_id IS NULL AND provider_settings IS NULL)
    OR (postiz_channel_id IS NOT NULL AND provider_settings IS NOT NULL)
  );
CREATE INDEX social_post_postiz_channel ON social_posts(workspace_id, postiz_channel_id, created_at DESC);

CREATE TABLE postiz_webhook_tokens (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id BIGINT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix VARCHAR(16) NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  last_received_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES connections(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX postiz_webhook_token_workspace ON postiz_webhook_tokens(workspace_id, connection_id, revoked_at, created_at DESC);

CREATE TABLE postiz_webhook_events (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id BIGINT NOT NULL,
  token_id BIGINT NOT NULL,
  external_post_id VARCHAR(255),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  status VARCHAR(20) NOT NULL DEFAULT 'received' CHECK (status IN ('received','reconciled','ignored','failed')),
  error VARCHAR(1000),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, connection_id, payload_hash),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES connections(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, token_id) REFERENCES postiz_webhook_tokens(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX postiz_webhook_event_workspace_status ON postiz_webhook_events(workspace_id, status, received_at, id);
CREATE INDEX postiz_webhook_event_external_post ON postiz_webhook_events(workspace_id, connection_id, external_post_id);

CREATE TABLE social_metric_observations (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connection_id BIGINT NOT NULL,
  channel_id BIGINT,
  social_post_id BIGINT,
  scope_type VARCHAR(20) NOT NULL CHECK (scope_type IN ('channel','post')),
  scope_id VARCHAR(255) NOT NULL,
  metric_date DATE NOT NULL,
  metric_key VARCHAR(240) NOT NULL,
  metric_value NUMERIC(30,8) NOT NULL,
  aggregation VARCHAR(20) NOT NULL DEFAULT 'sum' CHECK (aggregation IN ('sum','average','latest')),
  ratio BOOLEAN NOT NULL DEFAULT false,
  not_daily BOOLEAN NOT NULL DEFAULT false,
  payload_hash CHAR(64) NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  observed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, connection_id, scope_type, scope_id, metric_date, metric_key),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES connections(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES postiz_channels(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, social_post_id) REFERENCES social_posts(workspace_id, id) ON DELETE CASCADE,
  CHECK ((scope_type = 'channel' AND channel_id IS NOT NULL AND social_post_id IS NULL)
    OR (scope_type = 'post' AND social_post_id IS NOT NULL))
);
CREATE INDEX social_metric_workspace_date ON social_metric_observations(workspace_id, metric_date DESC, scope_type, scope_id);
CREATE INDEX social_metric_workspace_post ON social_metric_observations(workspace_id, social_post_id, metric_date DESC);

DO $$
DECLARE
  table_name TEXT;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'postiz_channels', 'postiz_webhook_tokens', 'postiz_webhook_events', 'social_metric_observations'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id())',
      table_name
    );
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', table_name);
  END LOOP;
END $$;

-- Token discovery is the only unauthenticated database operation. It returns
-- routing identifiers only; receipt persistence and reconciliation then run in
-- the mapped tenant's forced-RLS transaction. Token plaintext is never stored.
CREATE OR REPLACE FUNCTION discover_postiz_webhook_token(supplied_hash CHAR(64))
RETURNS TABLE(workspace_id BIGINT, connection_id BIGINT, token_id BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.workspace_id, p.connection_id, p.id
  FROM postiz_webhook_tokens p
  WHERE p.token_hash = supplied_hash AND p.revoked_at IS NULL
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION discover_postiz_webhook_token(CHAR(64)) FROM PUBLIC;

-- The private scheduler discovers routing identifiers only. Actual receipt
-- reconciliation and post dispatch re-enter each tenant's forced-RLS transaction.
CREATE OR REPLACE FUNCTION discover_unprocessed_postiz_webhook_events()
RETURNS TABLE(workspace_id BIGINT, id BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT e.workspace_id, e.id
  FROM postiz_webhook_events e
  WHERE e.status = 'received'
  ORDER BY e.received_at, e.id
  LIMIT 25
$$;
REVOKE ALL ON FUNCTION discover_unprocessed_postiz_webhook_events() FROM PUBLIC;

CREATE OR REPLACE FUNCTION discover_due_social_posts()
RETURNS TABLE(workspace_id BIGINT, id BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.workspace_id, s.id
  FROM social_posts s
  JOIN connections c ON c.workspace_id = s.workspace_id AND c.id = s.connection_id
  WHERE s.status = 'approved'
    AND s.attempt_count = 0
    AND s.approved_by IS NOT NULL
    AND (
      (c.provider = 'postiz' AND s.scheduled_for IS NOT NULL AND s.scheduled_for > now())
      OR (c.provider <> 'postiz' AND (s.scheduled_for IS NULL OR s.scheduled_for <= now()))
    )
  ORDER BY s.scheduled_for, s.id
  LIMIT 25
$$;
REVOKE ALL ON FUNCTION discover_due_social_posts() FROM PUBLIC;

COMMIT;
