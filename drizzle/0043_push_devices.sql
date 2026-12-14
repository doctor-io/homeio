-- Phones that get Premium push alerts (sealed JSON list: FCM token, name, showContent).
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "push_devices_secret" text;
