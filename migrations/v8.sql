-- Run once with v7 writers stopped and the application's schema on search_path.
-- The existing apiKey column now contains only SHA-256 digests.
UPDATE user_api_key
SET "apiKey" = encode(sha256(convert_to("apiKey", 'UTF8')), 'hex')
WHERE "apiKey" !~ '^[0-9a-f]{64}$';

ALTER TABLE stripe_checkout_attempt ADD COLUMN IF NOT EXISTS "stripePaymentIntentId" varchar(255);
CREATE UNIQUE INDEX IF NOT EXISTS "IDX_d858b2200e0f09894567eca1cd"
    ON stripe_checkout_attempt ("stripePaymentIntentId");
ALTER TABLE stripe_payment_event ADD COLUMN IF NOT EXISTS "lastReplayedAt" timestamptz;
ALTER TABLE stripe_payment_event ADD COLUMN IF NOT EXISTS "lastReplayedBy" uuid;
