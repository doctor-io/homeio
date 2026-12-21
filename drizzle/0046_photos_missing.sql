-- When a photo's file stopped being found: hidden, but kept for a while, since its drive may only be unplugged.
ALTER TABLE "photos" ADD COLUMN IF NOT EXISTS "missing_since" timestamp with time zone;
