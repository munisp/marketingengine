BEGIN;

ALTER TABLE market_profiles
  ADD COLUMN growth_plans JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT market_profile_growth_plans_object CHECK (jsonb_typeof(growth_plans) = 'object');

COMMENT ON COLUMN market_profiles.growth_plans IS 'Tenant-owned draft advertising plans. No external account connection or campaign creation state.';

COMMIT;
