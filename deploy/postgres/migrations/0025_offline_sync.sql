BEGIN;

ALTER TABLE offline_sales ADD CONSTRAINT offline_sale_workspace_id_unique UNIQUE (workspace_id, id);

CREATE TABLE offline_sync_receipts (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  market_profile_id BIGINT NOT NULL,
  client_draft_id UUID NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  sale_id BIGINT,
  outcome VARCHAR(20) NOT NULL CHECK (outcome IN ('synced','reused','conflict')),
  detail TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, client_draft_id),
  FOREIGN KEY (workspace_id, market_profile_id) REFERENCES market_profiles(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, sale_id) REFERENCES offline_sales(workspace_id, id) ON DELETE RESTRICT,
  CHECK (length(payload_hash) = 64),
  CHECK (length(btrim(detail)) BETWEEN 1 AND 500),
  CHECK ((outcome = 'conflict' AND sale_id IS NULL) OR (outcome IN ('synced','reused') AND sale_id IS NOT NULL))
);
CREATE INDEX offline_sync_workspace_profile_created ON offline_sync_receipts(workspace_id, market_profile_id, created_at DESC, id DESC);
ALTER TABLE offline_sync_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE offline_sync_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offline_sync_receipts USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON offline_sync_receipts FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_offline_sync_receipt() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Offline synchronization receipts are immutable; use a new client draft ID for a corrected draft';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_offline_sync_receipt_update BEFORE UPDATE ON offline_sync_receipts FOR EACH ROW EXECUTE FUNCTION protect_offline_sync_receipt();
CREATE TRIGGER protect_offline_sync_receipt_delete BEFORE DELETE ON offline_sync_receipts FOR EACH ROW EXECUTE FUNCTION protect_offline_sync_receipt();

COMMIT;
