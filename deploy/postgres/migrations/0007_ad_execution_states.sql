BEGIN;

ALTER TABLE approvals DROP CONSTRAINT approvals_status_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_status_check
  CHECK (status IN ('pending','approved','rejected','executing','validated','executed','failed','blocked','rolled_back'));

COMMIT;
