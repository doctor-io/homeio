-- The Linux account the Terminal opens as (#103). Null keeps the account Homeio runs as.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "terminal_account" text;
