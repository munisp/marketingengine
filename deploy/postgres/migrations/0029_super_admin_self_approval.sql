-- Super admins may approve their own work (newwave dev decision, 2026-12-04).
--
-- Before this migration every approval table refused a row whose approver equals its author. Platform super
-- admins (users.role = 'admin') may now approve their own social posts, budget/campaign proposals, campaign
-- deployments, creatives, SEO drafts and publications, video storyboards, outbound messages, and messaging
-- campaigns/sequences. Everyone else still needs a second person.
-- Workspace offboard/purge (workspace_lifecycle_requests) deliberately keeps the two-person rule.
--
-- The database stays the enforcer: a trigger computes self_approved from the row itself, so the application
-- cannot claim it. It is true only when approver = author AND that user is a super admin at the time of writing.
-- The independence checks become "approver <> author OR self_approved".

BEGIN;

CREATE OR REPLACE FUNCTION mark_super_admin_self_approval() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  approver_id bigint := NULLIF(to_jsonb(NEW) ->> TG_ARGV[0], '')::bigint;
  author_id bigint := NULLIF(to_jsonb(NEW) ->> TG_ARGV[1], '')::bigint;
BEGIN
  -- An approval recorded earlier stays valid while the approver is unchanged, even if the role changes later.
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) ->> 'self_approved')::boolean
     AND NULLIF(to_jsonb(OLD) ->> TG_ARGV[0], '')::bigint IS NOT DISTINCT FROM approver_id
     AND approver_id IS NOT NULL THEN
    NEW.self_approved := true;
    RETURN NEW;
  END IF;
  NEW.self_approved := approver_id IS NOT NULL
    AND author_id IS NOT NULL
    AND approver_id = author_id
    AND EXISTS (SELECT 1 FROM users WHERE users.id = approver_id AND users.role = 'admin');
  RETURN NEW;
END;
$$;

-- Remove the old "approver <> author" checks (their generated names differ per table).
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    WHERE c.contype = 'c'
      AND c.conrelid::regclass::text IN (
        'approvals', 'seo_projects', 'video_projects', 'outbound_messages', 'seo_deployments',
        'campaign_deployments', 'messaging_campaigns', 'messaging_sequences', 'social_posts', 'creatives')
      AND pg_get_constraintdef(c.oid) ~ '(approved_by|reviewed_by) <> (created_by|requested_by|owner_id)'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END;
$$;

DO $$
DECLARE
  spec text[];
  specs text[][] := ARRAY[
    ARRAY['approvals', 'reviewed_by', 'requested_by'],
    ARRAY['seo_projects', 'reviewed_by', 'created_by'],
    ARRAY['video_projects', 'reviewed_by', 'created_by'],
    ARRAY['outbound_messages', 'reviewed_by', 'requested_by'],
    ARRAY['seo_deployments', 'reviewed_by', 'requested_by'],
    ARRAY['campaign_deployments', 'approved_by', 'requested_by'],
    ARRAY['messaging_campaigns', 'approved_by', 'created_by'],
    ARRAY['messaging_sequences', 'approved_by', 'created_by'],
    ARRAY['social_posts', 'approved_by', 'created_by'],
    ARRAY['creatives', 'reviewed_by', 'owner_id']
  ];
BEGIN
  FOREACH spec SLICE 1 IN ARRAY specs LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS self_approved boolean NOT NULL DEFAULT false', spec[1]);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', spec[1] || '_self_approval', spec[1]);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION mark_super_admin_self_approval(%L, %L)',
      spec[1] || '_self_approval', spec[1], spec[2], spec[3]);
    IF spec[1] <> 'creatives' THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK (%I IS NULL OR %I <> %I OR self_approved)',
        spec[1], spec[1] || '_independent_or_super_admin', spec[2], spec[2], spec[3]);
    END IF;
  END LOOP;
END;
$$;

ALTER TABLE creatives ADD CONSTRAINT creative_independent_approval CHECK (
  status NOT IN ('approved', 'published')
  OR (
    rights_status = 'cleared'
    AND reviewed_by IS NOT NULL
    AND reviewed_at IS NOT NULL
    AND (reviewed_by <> owner_id OR self_approved)
  )
);

COMMIT;
