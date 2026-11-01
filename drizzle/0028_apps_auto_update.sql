-- Settings › Updates › Install app updates by themselves.
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "apps_auto_update" boolean DEFAULT false NOT NULL;
