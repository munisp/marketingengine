BEGIN;

-- 2026-12-08 app bug fixes.
-- 1. Each activated guide can carry the business's own WhatsApp hand-off message. NULL = the category's default
--    message. The category texts are written for one kind of business (the retail one speaks to shoppers), so a
--    business whose customers are sellers, campus reps or partners needs its own words.
ALTER TABLE market_profiles ADD COLUMN IF NOT EXISTS handoff_template text;
ALTER TABLE market_profiles DROP CONSTRAINT IF EXISTS market_profiles_handoff_template_length;
ALTER TABLE market_profiles ADD CONSTRAINT market_profiles_handoff_template_length
  CHECK (handoff_template IS NULL OR char_length(handoff_template) BETWEEN 20 AND 1000);

-- 2. Storyboards generated before this change carried the AI run's token usage inside the editable storyboard.
--    The usage stays on the agent run record; remove the copy from the storyboard.
UPDATE video_projects SET storyboard = storyboard - 'usage'
WHERE storyboard IS NOT NULL AND jsonb_typeof(storyboard) = 'object' AND storyboard ? 'usage';

COMMIT;
