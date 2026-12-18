-- Statement checkout links may come from a configured checkout host, not only checkout.stripe.com.
-- The exact host is enforced by the application (api/providers/stripe-endpoint.ts isAllowedCheckoutUrl: default
-- https://checkout.stripe.com only; STRIPE_CHECKOUT_HOSTS adds hosts, e.g. the NewWave Integration Hub simulation on dev).
-- The database keeps the structural rules: accepted links need a session id, an https URL and a made provider call.
BEGIN;
ALTER TABLE statement_payment_links DROP CONSTRAINT IF EXISTS statement_payment_links_check;
ALTER TABLE statement_payment_links ADD CONSTRAINT statement_payment_links_check CHECK (
  (status = 'failed' AND external_session_id IS NULL AND payment_url IS NULL AND char_length(failure_reason) > 0)
  OR (status IN ('accepted','completed') AND external_session_id IS NOT NULL AND payment_url ~ '^https://[A-Za-z0-9.-]+/' AND external_call_made = true)
);
COMMIT;
