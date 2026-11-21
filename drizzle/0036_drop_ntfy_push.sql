-- ntfy push is gone: phone alerts come back later through the Homeio relay
-- (premium). It never shipped in a release, so only v2 test installs have
-- these columns.
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_enabled";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_ntfy_url";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_ntfy_topic";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_ntfy_token_ciphertext";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_ntfy_token_iv";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_ntfy_token_tag";--> statement-breakpoint
ALTER TABLE "settings" DROP COLUMN IF EXISTS "push_include_content";
