-- Simulated receipts (NewWave Integration Hub) as statement collection evidence, on databases that opt in.
-- Live Stripe PaymentIntents are always accepted, as before. A PaymentIntent normalized with simulated = true is accepted
-- only when the database setting marketing.accept_simulated_receipts is 'on' (dev:
--   ALTER DATABASE marketing SET marketing.accept_simulated_receipts = 'on';
-- never set in production). This mirrors the application switch MARKETING_ACCEPT_SIMULATED_RECEIPTS.
BEGIN;
CREATE OR REPLACE FUNCTION validate_statement_collection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  source_payload JSONB;
  statement_record RECORD;
BEGIN
  SELECT currency, fee_minor INTO statement_record FROM revenue_statements
    WHERE workspace_id = NEW.workspace_id AND id = NEW.statement_id;
  IF NOT FOUND OR statement_record.fee_minor <= 0 OR NEW.currency <> statement_record.currency THEN
    RAISE EXCEPTION 'Collection currency or statement amount is invalid';
  END IF;
  SELECT payload INTO source_payload FROM connector_records
    WHERE workspace_id = NEW.workspace_id AND id = NEW.connector_record_id
      AND record_kind = 'stripe_payment_intent' AND external_id = NEW.external_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'A normalized Stripe PaymentIntent is required'; END IF;
  IF source_payload->>'status' <> 'succeeded'
    OR NOT ((source_payload->>'livemode')::boolean IS TRUE
            OR ((source_payload->>'simulated')::boolean IS TRUE
                AND coalesce(current_setting('marketing.accept_simulated_receipts', true), 'off') = 'on'))
    OR (source_payload->>'amountReceived')::bigint <> NEW.amount_minor
    OR source_payload->>'currency' <> NEW.currency
    OR source_payload->'metadata'->>'statement_id' <> NEW.statement_id::text
    OR source_payload->'metadata'->>'workspace_id' <> NEW.workspace_id::text THEN
    RAISE EXCEPTION 'Stripe status, live mode, amount, currency, or statement metadata does not match';
  END IF;
  RETURN NEW;
END;
$$;
COMMIT;
