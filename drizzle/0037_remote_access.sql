-- Remote access (beta): the claimed <name>.homeio.me, its relay token (sealed) and the apps opened from outside.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "remote_access_json" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "remote_access_token_secret" text;
