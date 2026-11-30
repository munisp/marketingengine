-- Versioned, human-labeled Jev evaluation without autonomous execution.
BEGIN;
ALTER TABLE decision_runs ADD COLUMN question_order JSONB
  CHECK (question_order IS NULL OR jsonb_typeof(question_order) = 'object');
ALTER TABLE decision_runs ADD COLUMN question_order_hash VARCHAR(64)
  CHECK (question_order_hash IS NULL OR question_order_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE decision_runs ADD CONSTRAINT decision_run_workspace_id_unique UNIQUE (workspace_id, id);
ALTER TABLE decision_runs ADD CONSTRAINT decision_run_question_order_evidence CHECK (
  (question_order IS NULL AND question_order_hash IS NULL)
  OR (question_order IS NOT NULL AND question_order_hash IS NOT NULL)
);

CREATE TABLE evaluation_datasets (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL,
  use_case VARCHAR(40) NOT NULL CHECK (use_case IN (
    'engager_triage','seo_workflow','video_moments','creative_qa','approval_triage','kimi_routing','local_service'
  )),
  description TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, name)
);
CREATE INDEX evaluation_dataset_workspace_use_case ON evaluation_datasets(workspace_id, use_case, status);
ALTER TABLE evaluation_datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_datasets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON evaluation_datasets USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON evaluation_datasets FROM PUBLIC;

CREATE TABLE evaluation_cases (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  dataset_id BIGINT NOT NULL,
  case_key VARCHAR(120) NOT NULL,
  decision_run_id BIGINT NOT NULL,
  comparison_decision_run_id BIGINT,
  comparison_type VARCHAR(30) CHECK (comparison_type IN ('model','option_order')),
  expected_route VARCHAR(80) NOT NULL,
  review_disposition VARCHAR(20) NOT NULL CHECK (review_disposition IN ('accepted','overridden')),
  labeled_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  labeled_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, dataset_id, case_key),
  UNIQUE (workspace_id, dataset_id, decision_run_id),
  FOREIGN KEY (workspace_id, dataset_id) REFERENCES evaluation_datasets(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, decision_run_id) REFERENCES decision_runs(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, comparison_decision_run_id) REFERENCES decision_runs(workspace_id, id) ON DELETE RESTRICT,
  CHECK (comparison_decision_run_id IS NULL OR comparison_decision_run_id <> decision_run_id),
  CHECK ((comparison_decision_run_id IS NULL) = (comparison_type IS NULL))
);
CREATE INDEX evaluation_case_workspace_dataset ON evaluation_cases(workspace_id, dataset_id, id);
ALTER TABLE evaluation_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_cases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON evaluation_cases USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON evaluation_cases FROM PUBLIC;

CREATE TABLE evaluation_runs (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  dataset_id BIGINT NOT NULL,
  dataset_version INTEGER NOT NULL,
  dataset_fingerprint VARCHAR(64) NOT NULL CHECK (dataset_fingerprint ~ '^[0-9a-f]{64}$'),
  case_count INTEGER NOT NULL CHECK (case_count > 0),
  correct_count INTEGER NOT NULL CHECK (correct_count >= 0 AND correct_count <= case_count),
  accuracy NUMERIC(8,7) NOT NULL CHECK (accuracy BETWEEN 0 AND 1),
  brier_score NUMERIC(10,9) NOT NULL CHECK (brier_score BETWEEN 0 AND 1),
  expected_calibration_error NUMERIC(10,9) NOT NULL CHECK (expected_calibration_error BETWEEN 0 AND 1),
  log_loss NUMERIC(20,12) NOT NULL CHECK (log_loss >= 0),
  reviewed_count INTEGER NOT NULL CHECK (reviewed_count = case_count),
  override_count INTEGER NOT NULL CHECK (override_count >= 0 AND override_count <= case_count),
  override_rate NUMERIC(8,7) NOT NULL CHECK (override_rate BETWEEN 0 AND 1),
  comparison_case_count INTEGER NOT NULL DEFAULT 0 CHECK (comparison_case_count >= 0 AND comparison_case_count <= case_count),
  comparison_correct_count INTEGER CHECK (comparison_correct_count >= 0),
  comparison_accuracy NUMERIC(8,7) CHECK (comparison_accuracy BETWEEN 0 AND 1),
  accuracy_delta NUMERIC(9,7),
  route_flip_count INTEGER NOT NULL DEFAULT 0 CHECK (route_flip_count >= 0),
  route_flip_rate NUMERIC(8,7) CHECK (route_flip_rate BETWEEN 0 AND 1),
  mean_confidence_drift NUMERIC(10,9),
  model_changed_count INTEGER NOT NULL DEFAULT 0 CHECK (model_changed_count >= 0),
  option_order_changed_count INTEGER NOT NULL DEFAULT 0 CHECK (option_order_changed_count >= 0),
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, dataset_id, dataset_version),
  FOREIGN KEY (workspace_id, dataset_id) REFERENCES evaluation_datasets(workspace_id, id) ON DELETE CASCADE,
  CHECK ((comparison_case_count = 0 AND comparison_correct_count IS NULL AND comparison_accuracy IS NULL
    AND accuracy_delta IS NULL AND route_flip_rate IS NULL AND mean_confidence_drift IS NULL)
    OR (comparison_case_count > 0 AND comparison_correct_count IS NOT NULL AND comparison_accuracy IS NOT NULL
    AND accuracy_delta IS NOT NULL AND route_flip_rate IS NOT NULL AND mean_confidence_drift IS NOT NULL)),
  CHECK (comparison_correct_count IS NULL OR comparison_correct_count <= comparison_case_count),
  CHECK (route_flip_count <= comparison_case_count),
  CHECK (model_changed_count <= comparison_case_count),
  CHECK (option_order_changed_count <= comparison_case_count)
);
CREATE INDEX evaluation_run_workspace_created ON evaluation_runs(workspace_id, created_at DESC);
ALTER TABLE evaluation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON evaluation_runs USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON evaluation_runs FROM PUBLIC;

CREATE TABLE evaluation_results (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  evaluation_run_id BIGINT NOT NULL,
  case_id BIGINT NOT NULL,
  decision_run_id BIGINT NOT NULL,
  expected_route VARCHAR(80) NOT NULL,
  observed_route VARCHAR(80) NOT NULL,
  confidence NUMERIC(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  correct BOOLEAN NOT NULL,
  brier_score NUMERIC(10,9) NOT NULL CHECK (brier_score BETWEEN 0 AND 1),
  log_loss NUMERIC(20,12) NOT NULL CHECK (log_loss >= 0),
  calibration_bin INTEGER NOT NULL CHECK (calibration_bin BETWEEN 0 AND 9),
  review_disposition VARCHAR(20) NOT NULL CHECK (review_disposition IN ('accepted','overridden')),
  comparison_decision_run_id BIGINT,
  comparison_route VARCHAR(80),
  comparison_confidence NUMERIC(5,4) CHECK (comparison_confidence BETWEEN 0 AND 1),
  comparison_correct BOOLEAN,
  route_flipped BOOLEAN,
  model_changed BOOLEAN,
  option_order_changed BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, evaluation_run_id, case_id),
  FOREIGN KEY (workspace_id, evaluation_run_id) REFERENCES evaluation_runs(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, case_id) REFERENCES evaluation_cases(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, decision_run_id) REFERENCES decision_runs(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, comparison_decision_run_id) REFERENCES decision_runs(workspace_id, id) ON DELETE RESTRICT,
  CHECK ((comparison_decision_run_id IS NULL AND comparison_route IS NULL AND comparison_confidence IS NULL
    AND comparison_correct IS NULL AND route_flipped IS NULL AND model_changed IS NULL AND option_order_changed IS NULL)
    OR (comparison_decision_run_id IS NOT NULL AND comparison_route IS NOT NULL AND comparison_confidence IS NOT NULL
    AND comparison_correct IS NOT NULL AND route_flipped IS NOT NULL AND model_changed IS NOT NULL AND option_order_changed IS NOT NULL))
);
CREATE INDEX evaluation_result_workspace_run ON evaluation_results(workspace_id, evaluation_run_id, calibration_bin, id);
ALTER TABLE evaluation_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_results FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON evaluation_results USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON evaluation_results FROM PUBLIC;

CREATE TABLE evaluation_outcomes (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL,
  evaluation_result_id BIGINT NOT NULL,
  enquiry_id BIGINT,
  revenue_assessment_id BIGINT,
  enquiry_stage VARCHAR(20),
  assessment_state VARCHAR(30),
  evidence_tier VARCHAR(30),
  eligible_minor BIGINT CHECK (eligible_minor IS NULL OR eligible_minor >= 0),
  currency VARCHAR(3),
  linkage_note TEXT NOT NULL,
  source_updated_at TIMESTAMPTZ NOT NULL,
  linked_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, evaluation_result_id),
  FOREIGN KEY (workspace_id, evaluation_result_id) REFERENCES evaluation_results(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, enquiry_id) REFERENCES revenue_enquiries(workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, revenue_assessment_id) REFERENCES revenue_assessments(workspace_id, id) ON DELETE RESTRICT,
  CHECK (enquiry_id IS NOT NULL OR revenue_assessment_id IS NOT NULL),
  CHECK (length(btrim(linkage_note)) BETWEEN 10 AND 2000),
  CHECK ((revenue_assessment_id IS NULL AND assessment_state IS NULL AND evidence_tier IS NULL
    AND eligible_minor IS NULL AND currency IS NULL)
    OR (revenue_assessment_id IS NOT NULL AND assessment_state IS NOT NULL AND evidence_tier IS NOT NULL
    AND eligible_minor IS NOT NULL AND currency IS NOT NULL))
);
CREATE INDEX evaluation_outcome_workspace_result ON evaluation_outcomes(workspace_id, evaluation_result_id);
ALTER TABLE evaluation_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_outcomes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON evaluation_outcomes USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
REVOKE ALL ON evaluation_outcomes FROM PUBLIC;

CREATE OR REPLACE FUNCTION protect_evaluation_evidence() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Evaluation cases, run metrics, results, and outcome snapshots are immutable; create a new dataset version or evaluation run';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER protect_evaluation_case_update BEFORE UPDATE ON evaluation_cases FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_case_delete BEFORE DELETE ON evaluation_cases FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_run_update BEFORE UPDATE ON evaluation_runs FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_run_delete BEFORE DELETE ON evaluation_runs FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_result_update BEFORE UPDATE ON evaluation_results FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_result_delete BEFORE DELETE ON evaluation_results FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_outcome_update BEFORE UPDATE ON evaluation_outcomes FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();
CREATE TRIGGER protect_evaluation_outcome_delete BEFORE DELETE ON evaluation_outcomes FOR EACH ROW EXECUTE FUNCTION protect_evaluation_evidence();

COMMIT;
