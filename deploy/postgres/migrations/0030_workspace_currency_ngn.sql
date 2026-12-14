BEGIN;

-- New workspaces report in Nigerian naira by default (most clients are Nigerian; black-box test 2026-12-04, F7).
-- Existing workspaces keep their currency; owners can change it in Settings → General.
ALTER TABLE workspaces ALTER COLUMN currency SET DEFAULT 'NGN';

COMMIT;
