BEGIN;

-- Creative review scores are percentages throughout the application and API.
-- Keep existing installations aligned with the seeded records and 0-100 inputs.
ALTER TABLE creatives
  DROP CONSTRAINT creatives_clarity_score_check,
  DROP CONSTRAINT creatives_evidence_score_check,
  DROP CONSTRAINT creatives_distinctiveness_score_check,
  DROP CONSTRAINT creatives_brand_score_check,
  DROP CONSTRAINT creatives_landing_match_score_check,
  ADD CONSTRAINT creatives_clarity_score_check CHECK (clarity_score BETWEEN 0 AND 100),
  ADD CONSTRAINT creatives_evidence_score_check CHECK (evidence_score BETWEEN 0 AND 100),
  ADD CONSTRAINT creatives_distinctiveness_score_check CHECK (distinctiveness_score BETWEEN 0 AND 100),
  ADD CONSTRAINT creatives_brand_score_check CHECK (brand_score BETWEEN 0 AND 100),
  ADD CONSTRAINT creatives_landing_match_score_check CHECK (landing_match_score BETWEEN 0 AND 100);

COMMIT;
