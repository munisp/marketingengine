BEGIN;

ALTER TABLE revenue_events DROP CONSTRAINT revenue_events_source_check;
ALTER TABLE revenue_events ADD CONSTRAINT revenue_events_source_check
  CHECK (source IN ('demo','csv','api','warehouse','revenue_assurance'));

COMMIT;
