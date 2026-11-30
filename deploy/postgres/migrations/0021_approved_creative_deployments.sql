BEGIN;

-- Existing approvals did not record an independent reviewer. Return those rows to
-- review rather than inventing authorship or treating historical approval as sufficient.
ALTER TABLE creatives ADD COLUMN reviewed_by BIGINT REFERENCES users(id);
ALTER TABLE creatives ADD COLUMN reviewed_at TIMESTAMPTZ;
UPDATE creatives SET status = 'in_review'
WHERE status IN ('approved','published');
ALTER TABLE creatives
  ADD CONSTRAINT creative_independent_approval CHECK (
    status NOT IN ('approved','published') OR
    (rights_status = 'cleared' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND reviewed_by <> owner_id)
  );

ALTER TABLE campaign_deployments ADD COLUMN creative_id BIGINT;
ALTER TABLE campaign_deployments ADD COLUMN creative_hash CHAR(64);
ALTER TABLE campaign_deployments ADD COLUMN creative_snapshot JSONB;
ALTER TABLE campaign_deployments ADD COLUMN provider_resources JSONB;
ALTER TABLE campaign_deployments ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE campaign_deployments DROP CONSTRAINT IF EXISTS campaign_deployments_status_check;
ALTER TABLE campaign_deployments DROP CONSTRAINT IF EXISTS campaign_deployments_check1;
ALTER TABLE campaign_deployments ADD CONSTRAINT campaign_deployments_status_check
  CHECK (status IN ('waiting_review','executing','accepted','failed','blocked','verified','cancelled'));
ALTER TABLE campaign_deployments
  ADD CONSTRAINT campaign_deployment_workspace_creative
    FOREIGN KEY (workspace_id, creative_id) REFERENCES creatives(workspace_id, id),
  ADD CONSTRAINT campaign_deployment_creative_evidence CHECK (
    (creative_id IS NULL AND creative_hash IS NULL AND creative_snapshot IS NULL) OR
    (creative_id IS NOT NULL AND creative_hash ~ '^[0-9a-f]{64}$' AND jsonb_typeof(creative_snapshot) = 'object')
  ),
  ADD CONSTRAINT campaign_deployment_provider_resources CHECK (
    provider_resources IS NULL OR jsonb_typeof(provider_resources) = 'object'
  ),
  ADD CONSTRAINT campaign_deployment_attempt_count CHECK (attempt_count BETWEEN 0 AND 1),
  ADD CONSTRAINT campaign_deployment_external_identity_state CHECK (
    status IN ('accepted','verified') OR external_campaign_id IS NULL
  ),
  ADD CONSTRAINT campaign_deployment_acceptance_evidence CHECK (
    status NOT IN ('accepted','verified') OR
    (external_campaign_id IS NOT NULL AND external_call_made = true AND attempt_count = 1 AND
      (creative_id IS NULL OR (
        provider_resources->>'chainComplete' = 'true' AND
        NULLIF(provider_resources->>'externalAdId', '') IS NOT NULL
      )))
  ),
  ADD CONSTRAINT campaign_deployment_blocked_before_request CHECK (
    status <> 'blocked' OR (external_call_made = false AND external_campaign_id IS NULL)
  );
CREATE INDEX campaign_deployment_workspace_creative ON campaign_deployments(workspace_id, creative_id);

COMMIT;
