BEGIN;

ALTER TABLE video_production_runs DROP CONSTRAINT video_production_runs_stage_check;
ALTER TABLE video_production_runs ADD CONSTRAINT video_production_runs_stage_check
  CHECK (stage IN ('image','avatar','voice','transcription','motion_edit','final_render'));

ALTER TABLE video_projects
  ADD COLUMN final_storage_key VARCHAR(512),
  ADD COLUMN final_checksum_sha256 VARCHAR(64),
  ADD COLUMN final_content_type VARCHAR(120),
  ADD COLUMN final_size_bytes BIGINT,
  ADD COLUMN final_duration_seconds NUMERIC(10,3),
  ADD COLUMN final_render_spec JSONB,
  ADD COLUMN final_completed_by BIGINT REFERENCES users(id),
  ADD COLUMN final_completed_at TIMESTAMPTZ;

ALTER TABLE video_projects ADD CONSTRAINT video_project_final_checksum_check
  CHECK (final_checksum_sha256 IS NULL OR final_checksum_sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE video_projects ADD CONSTRAINT video_project_final_size_check
  CHECK (final_size_bytes IS NULL OR final_size_bytes > 0);
ALTER TABLE video_projects ADD CONSTRAINT video_project_final_duration_check
  CHECK (final_duration_seconds IS NULL OR final_duration_seconds > 0);
ALTER TABLE video_projects ADD CONSTRAINT video_project_final_artifact_check
  CHECK (
    (final_storage_key IS NULL AND final_checksum_sha256 IS NULL AND final_content_type IS NULL
      AND final_size_bytes IS NULL AND final_duration_seconds IS NULL AND final_render_spec IS NULL
      AND final_completed_by IS NULL AND final_completed_at IS NULL)
    OR
    (final_storage_key IS NOT NULL AND final_checksum_sha256 IS NOT NULL AND final_content_type LIKE 'video/%'
      AND final_size_bytes IS NOT NULL AND final_duration_seconds IS NOT NULL AND final_render_spec IS NOT NULL
      AND final_completed_by IS NOT NULL AND final_completed_at IS NOT NULL)
  );
ALTER TABLE video_projects ADD CONSTRAINT video_project_completed_artifact_check
  CHECK (status <> 'completed' OR final_storage_key IS NOT NULL);

CREATE INDEX video_run_final_artifact ON video_production_runs(workspace_id, project_id, stage, status)
  WHERE stage = 'final_render';

COMMIT;
