-- homeio.me account token (sealed). Kept when remote access is turned off, so turning it on again needs no new code.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "remote_access_account_secret" text;
