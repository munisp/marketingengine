-- 2026-12-14: send website-form leads on to Concierge Engine (the operator's CRM for bookings).
-- A workspace stores one Concierge API key (sealed with TENANT_CREDENTIAL_KEY; only a short hint is readable). The
-- Concierge address itself is a platform setting (CONCIERGE_BASE_URL), never tenant input, so a workspace cannot point
-- the server at another host. Each lead records whether it reached Concierge, Concierge's lead id, and the last error.
BEGIN;
CREATE TABLE concierge_links (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  api_key_ciphertext TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  key_hint VARCHAR(16) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id)
);
ALTER TABLE concierge_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE concierge_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON concierge_links USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON concierge_links FROM PUBLIC;

ALTER TABLE crm_leads
  ADD COLUMN concierge_status VARCHAR(12) NOT NULL DEFAULT 'not_sent' CHECK (concierge_status IN ('not_sent', 'sent', 'failed')),
  ADD COLUMN concierge_lead_id VARCHAR(80),
  ADD COLUMN concierge_error VARCHAR(300),
  ADD COLUMN concierge_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN concierge_sent_at TIMESTAMPTZ,
  ADD CONSTRAINT crm_lead_concierge_sent_evidence CHECK (concierge_status <> 'sent' OR (concierge_lead_id IS NOT NULL AND concierge_sent_at IS NOT NULL));
-- the runtime role gets access when deploy/postgres/runtime-grants.sql is re-run after migrating
COMMIT;
