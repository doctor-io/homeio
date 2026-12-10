-- Computers Homeio can wake with a Wake-on-LAN packet: [{ id, name, mac }].
ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "wake_devices_json" jsonb DEFAULT '[]'::jsonb NOT NULL;
