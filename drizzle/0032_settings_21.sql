-- Settings 2.1: quiet hours, email (SMTP), webhooks, off-site backup copy.
-- Secrets are AES-GCM JSON ({ciphertext, iv, tag}) like the other tokens.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "quiet_hours_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "smtp_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "smtp_password_secret" text;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "webhooks_secret" text;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "offsite_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "offsite_password_secret" text;
