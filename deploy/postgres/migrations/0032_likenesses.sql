-- 2026-12-08: cloned voices and real people's faces ("likenesses") for the Video page, with recorded consent.
-- A likeness is added with the uploader's statement of who the person is and that it is them or that the person gave
-- written permission (and where that permission is kept). A second workspace administrator approves it before first
-- use. Withdrawing deletes the recording or photo; the row stays as the consent record.
BEGIN;
CREATE TABLE likenesses (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('voice', 'face')),
  name VARCHAR(120) NOT NULL CHECK (char_length(name) >= 2),
  person_name VARCHAR(160) NOT NULL CHECK (char_length(person_name) >= 2),
  relationship VARCHAR(20) NOT NULL CHECK (relationship IN ('self', 'permission')),
  consent_note TEXT NOT NULL CHECK (char_length(consent_note) BETWEEN 10 AND 2000),
  storage_key VARCHAR(512),
  content_type VARCHAR(160),
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'withdrawn')),
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  withdrawn_by BIGINT REFERENCES users(id) ON DELETE RESTRICT,
  withdrawn_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT likeness_approved_evidence CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND storage_key IS NOT NULL)),
  CONSTRAINT likeness_withdrawn_evidence CHECK (status <> 'withdrawn' OR (withdrawn_by IS NOT NULL AND withdrawn_at IS NOT NULL AND storage_key IS NULL)),
  CONSTRAINT likeness_live_has_file CHECK (status = 'withdrawn' OR storage_key IS NOT NULL)
);
CREATE INDEX likeness_workspace ON likenesses(workspace_id, kind, status, created_at DESC);
ALTER TABLE likenesses ENABLE ROW LEVEL SECURITY;
ALTER TABLE likenesses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON likenesses USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON likenesses FROM PUBLIC;
-- the runtime role gets access when deploy/postgres/runtime-grants.sql is re-run after migrating
COMMIT;
